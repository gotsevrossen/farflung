'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, CircleHelp, Copy, Flame, LoaderCircle, MapPin, SlidersHorizontal, Sparkles, Trophy, X } from 'lucide-react';
import WorldMap, { type MapHandle, type Pin, type Point } from './world-map';
import CountrySearch from './country-search';
import countries from '@/lib/countries.json';
import { GEM, MAX_SCORE, TIERS, dailyNumber, streak, type PublicGame, type Result } from '@/lib/game';

type Options = { borders: boolean; names: boolean; timed: boolean };
type Stage = 'play' | 'reveal' | 'camp';
type Mode = PublicGame['mode'];
type Saved = { game: PublicGame; stage: Stage; selected: string | null; point: Point | null; points: (Point | null)[]; deadline: number | null; options: Options };
type Entry = { id: string; score: number; correct: number; date: string; mode: Mode };
type Modal = 'help' | 'settings' | 'connect' | 'stats';
type Reply = { token: string; result: Result; completed: boolean; results?: Result[] };

const defaults: Options = { borders: true, names: true, timed: false };
const ROUND_MS = 60000;
const MODE_NAMES: Record<Mode, string> = { daily: 'Daily', practice: 'Practice', ai: 'Purdue AI' };
const byCode = new Map(countries.map(c => [c.code, c]));
const nameOf = (code: string | null) => byCode.get(code ?? '')?.name ?? 'No pin';
const tierOf = (points: number) => TIERS.find(t => t.points === points);
const sum = (results: Result[]) => results.reduce((s, r) => s + r.points, 0);
function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
/* Keys are versioned: saves from the old 25,000 km scoring can't be mixed with these. */
const slot = (mode: Mode) => mode === 'daily' ? `atlas2:daily:${today()}` : 'atlas2:open';
function read<T,>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } }
function write(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage is optional. */ } }
async function post<T,>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({})) as T & { error?: string };
  if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}
/* Closest zoom that still leaves room around a country. */
const closest = (code: string | null) => Math.min(6, Math.max(1.6, 230 / (byCode.get(code ?? '')?.size || 1)));
/* How much of the map is hidden behind cards on each side. */
function insets() {
  const out = { top: 0, right: 0, bottom: 0, left: 0 }, w = innerWidth, h = innerHeight;
  document.querySelectorAll<HTMLElement>('[data-cover]').forEach(el => {
    const r = el.getBoundingClientRect(); if (!r.width) return;
    const side = el.dataset.cover === 'side' ? (r.width > w * 0.6 ? 'bottom' : r.left + r.right < w ? 'left' : 'right') : el.dataset.cover;
    if (side === 'top') out.top = Math.max(out.top, r.bottom); if (side === 'bottom') out.bottom = Math.max(out.bottom, h - r.top);
    if (side === 'left') out.left = Math.max(out.left, r.right); if (side === 'right') out.right = Math.max(out.right, w - r.left);
  });
  return out;
}

export default function Home() {
  const [ready, setReady] = useState(false), [screen, setScreen] = useState<'home' | 'game'>('home');
  const [save, setSave] = useState<Saved | null>(null), [options, setOptions] = useState(defaults), [now, setNow] = useState(0);
  const [modal, setModal] = useState<Modal | null>(null), [status, setStatus] = useState<{ connected: boolean; model: string | null } | null>(null);
  const [busy, setBusy] = useState<Mode | 'pin' | null>(null), [error, setError] = useState(''), [history, setHistory] = useState<Entry[]>([]);
  const [copied, setCopied] = useState(false), [review, setReview] = useState<number | null>(null);
  const map = useRef<MapHandle>(null), submitting = useRef(false), heading = useRef<HTMLHeadingElement>(null);

  /* Browser storage is only readable after mount. */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setOptions({ ...defaults, ...read<Partial<Options>>('atlas:options', {}) }); setHistory(read('atlas2:history', [])); setReady(true);
    fetch('/api/status').then(r => r.json() as Promise<{ connected: boolean; model: string | null }>).then(setStatus).catch(() => setStatus({ connected: false, model: null }));
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const playing = screen === 'game' && !!save, game = save?.game, stage = save?.stage ?? 'play', results = useMemo(() => game?.results ?? [], [game]);
  const round = Math.min(4, stage === 'reveal' ? results.length - 1 : results.length), question = game?.questions[round];
  const result = stage === 'reveal' ? results[round] : null, total = sum(results), deadline = save?.deadline ?? null;
  const remaining = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;

  function commit(next: Saved) {
    setSave(next);
    /* A daily belongs to the day it was started, even past midnight. */
    write(next.game.mode === 'daily' ? `atlas2:daily:${next.game.id.slice(6)}` : 'atlas2:open', next);
  }
  function record(g: PublicGame) {
    setHistory(old => {
      if (old.some(h => h.id === g.id)) return old;
      const next = [{ id: g.id, score: sum(g.results), correct: g.results.filter(r => r.points).length, date: g.mode === 'daily' ? g.id.slice(6) : today(), mode: g.mode }, ...old].slice(0, 400);
      write('atlas2:history', next); return next;
    });
  }
  function open(s: Saved) { setSave(s.deadline && s.deadline < Date.now() ? { ...s, selected: null, point: null } : s); setNow(Date.now()); setReview(null); setError(''); setScreen('game'); }
  async function start(mode: Mode, fresh = false) {
    if (busy) return;
    if (mode === 'ai' && status && !status.connected) { setModal('connect'); return; }
    const saved = read<Saved | null>(slot(mode), null);
    if (saved?.game?.token && !fresh && (mode === 'daily' || (saved.game.mode === mode && saved.stage !== 'camp'))) { open(saved); return; }
    setBusy(mode); setError('');
    try {
      const next = await post<PublicGame>('/api/game', { mode, date: today(), previous: saved?.game?.questions?.map(q => q.prompt) ?? [] });
      const s: Saved = { game: next, stage: 'play', selected: null, point: null, points: [], deadline: options.timed ? Date.now() + ROUND_MS : null, options };
      commit(s); open(s);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start. Please try again.'); } finally { setBusy(null); }
  }
  const submit = useCallback(async () => {
    if (!save || save.stage !== 'play' || submitting.current) return;
    submitting.current = true; setBusy('pin'); setError('');
    try {
      const r = await post<Reply>('/api/answer', { token: save.game.token, country: save.selected });
      commit({ ...save, game: { ...save.game, token: r.token, results: r.results ?? [...save.game.results, r.result] }, stage: 'reveal', points: [...save.points, save.selected ? save.point : null], deadline: null });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not drop your pin.'); setSave({ ...save, deadline: null }); }
    finally { submitting.current = false; setBusy(null); }
  }, [save]);
  function next() {
    if (!save) return;
    if (results.length === 5) { commit({ ...save, stage: 'camp', selected: null, point: null }); record(save.game); return; }
    setNow(Date.now()); commit({ ...save, stage: 'play', selected: null, point: null, deadline: save.options.timed ? Date.now() + ROUND_MS : null });
  }
  const select = (code: string, point: Point | null) => { if (save && stage === 'play' && !busy) { commit({ ...save, selected: code, point }); setError(''); } };

  useEffect(() => {
    if (!playing || !deadline) return;
    const tick = () => { setNow(Date.now()); if (Date.now() >= deadline) submit(); };
    const timer = setInterval(tick, 250); return () => clearInterval(timer);
  }, [playing, deadline, submit]);

  const pins = useMemo<Pin[]>(() => !playing ? [] : results.flatMap((r, i) => {
    const c = byCode.get(r.country ?? ''); if (!c) return [];
    const at = save?.points[i] ?? c; return [{ code: c.code, x: at.x, y: at.y, color: tierOf(r.points)?.color ?? '#4B524F', label: String(i + 1) }];
  }), [playing, results, save?.points]);
  /* The pinned country after each drop, and every accepted answer while reviewing a round at camp. */
  const highlights = useMemo(() => {
    if (!playing || stage === 'play') return null;
    if (stage === 'camp') return review === null ? null : new Map(results[review]?.answers.map(a => [a.country, tierOf(a.points)!.color]));
    const r = results[round]; return r?.country ? new Map([[r.country, tierOf(r.points)?.color ?? '#4B524F']]) : null;
  }, [playing, stage, review, results, round]);
  const shownPins = stage === 'camp' && review !== null ? pins.filter(p => p.label === String(review + 1)) : pins;

  /* Re-frame the map after each change of scene, once the cards have been laid out. */
  const scene = playing ? `${game!.id}:${stage}:${round}:${review}` : 'home', framing = useRef<Point[]>([]), zoom = useRef(6);
  useEffect(() => { framing.current = !playing ? [] : stage === 'camp' && highlights ? [...highlights.keys()].map(c => byCode.get(c)!) : stage === 'camp' ? pins : stage === 'reveal' && results[round]?.country ? pins.slice(-2) : []; zoom.current = stage === 'reveal' ? closest(results[round]?.country ?? null) : 6; });
  useEffect(() => {
    const id = requestAnimationFrame(() => map.current?.focus(framing.current, zoom.current));
    if (scene !== 'home') heading.current?.focus({ preventScroll: true });
    return () => cancelAnimationFrame(id);
  }, [scene]);

  async function share() {
    if (!game) return;
    const squares = results.map(r => ({ 0: '⬛', 40: '⬜', 55: '🟩', 70: '🟦', 85: '🟪', 100: '🟨' })[r.points] ?? '⬛').join('');
    const text = `Atlas Drift ${game.mode === 'daily' ? `#${dailyNumber(game.id.slice(6))}` : MODE_NAMES[game.mode]}\n${squares} ${total}/${MAX_SCORE} km\n${location.origin}`;
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { setError(`Copying is blocked here. Your result: ${text}`); }
  }

  const date = ready ? today() : '', dailies = history.filter(h => h.mode === 'daily'), run = ready ? streak(dailies.map(h => h.date), date) : 0;
  /* Storage is read again whenever the player comes back to the home screen. */
  const saved = useMemo(() => ready && screen === 'home' ? { daily: read<Saved | null>(slot('daily'), null), open: read<Saved | null>(slot('practice'), null) } : null, [ready, screen]);
  const dailyScore = saved?.daily?.stage === 'camp' ? sum(saved.daily.game.results) : null, resume = saved?.open && saved.open.stage !== 'camp' ? saved.open.game.mode : null;

  return <main className="app">
    <WorldMap ref={map} active={playing && stage === 'play' && !busy} selected={playing && stage === 'play' ? save.selected : null} point={save?.point ?? null} pins={shownPins} highlights={highlights}
      showBorders={playing && stage !== 'camp' ? save.options.borders : true} showNames={playing ? save.options.names : true} insets={insets} onSelect={select} />

    <header className="bar" data-cover="top">
      {playing ? <button className="chip" onClick={() => { setScreen('home'); setError(''); }}><ArrowLeft size={18} />Home</button> : <span className="chip brand"><MapPin size={20} strokeWidth={2.6} />Atlas Drift</span>}
      <nav>{!playing && run > 0 && <span className="chip streak" title="Days in a row"><Flame size={18} />{run}<span className="sr">-day streak</span></span>}
        <button className="chip round" aria-label="How to play" onClick={() => setModal('help')}><CircleHelp size={21} /></button>
        <button className="chip round" aria-label="Your stats" onClick={() => setModal('stats')}><Trophy size={20} /></button>
        <button className="chip round" aria-label="Difficulty" onClick={() => setModal('settings')}><SlidersHorizontal size={20} /></button></nav>
    </header>

    {!playing && <section className="panel home" data-cover="side">
      <p className="eyebrow">{ready ? `Daily #${dailyNumber(date)} · ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}` : 'Daily'}</p>
      <h1>{dailyScore !== null ? 'Back at camp' : 'Five prompts. Five pins.'}</h1>
      <p className="lede">{dailyScore !== null ? `You travelled ${dailyScore} of ${MAX_SCORE} km today. The next expedition opens at midnight.` : 'Pin a country that fits each prompt. The fewer people who’d think of it, the further you travel.'}</p>
      <button className="btn dark big" disabled={!ready || !!busy} onClick={() => start('daily')}>{busy === 'daily' ? <LoaderCircle className="spin" size={20} /> : null}{dailyScore !== null ? 'See today’s result' : saved?.daily ? 'Continue today’s expedition' : 'Play today’s expedition'}{busy !== 'daily' && <ArrowRight size={20} />}</button>
      <div className="pair">
        <button className="btn line" disabled={!ready || !!busy} onClick={() => start('practice')}>{busy === 'practice' && <LoaderCircle className="spin" size={18} />}{resume === 'practice' ? 'Continue practice' : 'Practice'}</button>
        <button className="btn line" disabled={!ready || !!busy} onClick={() => start('ai')}>{busy === 'ai' ? <LoaderCircle className="spin" size={18} /> : <Sparkles size={17} />}{resume === 'ai' ? 'Continue AI' : 'Purdue AI'}</button>
      </div>
      {busy === 'ai' && <p className="small" role="status">Writing five new prompts. This can take up to two minutes.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>}

    {playing && stage !== 'camp' && question && <>
      <section className="question" data-cover="top">
        <div className="track"><ol aria-label={`Prompt ${round + 1} of 5`}>{game!.questions.map((q, i) => <li key={q.id} className={i === round ? 'now' : ''} style={results[i] ? { background: tierOf(results[i].points)?.color ?? '#000' } : undefined} />)}</ol>
          {remaining !== null && <span className={`timer ${remaining <= 10 ? 'late' : ''}`} role="timer">{remaining}s</span>}<span className="score"><Count to={total} /> km</span></div>
        <h2 ref={heading} tabIndex={-1}>{question.prompt}</h2>
        <p className="small">{question.rule}</p>
      </section>
      <section className="dock" data-cover="bottom" aria-live="polite">
        {result ? <div className="outcome" key={round}>
          <div className="outcome-head"><strong className={result.points ? '' : 'miss'}>{result.points ? <>+<Count from={0} to={result.points} /> km</> : '0 km'}</strong><span className="tag" style={result.points ? { background: tierOf(result.points)!.color, color: result.points === GEM ? '#000' : '#fff' } : undefined}>{tierOf(result.points)?.name ?? (result.country ? 'Miss' : 'Out of time')}</span></div>
          <p>{!result.fact.includes(nameOf(result.country)) && <b>{nameOf(result.country)}. </b>}{result.fact}</p>
          <button className="btn dark big" onClick={next}>{results.length === 5 ? 'Go to camp' : 'Next prompt'}<ArrowRight size={20} /></button>
        </div> : <div className="picker">
          {save.options.names ? <CountrySearch key={round} selected={save.selected} disabled={!!busy} onSelect={code => { select(code, null); map.current?.focus([byCode.get(code)!], closest(code)); }} /> : <p className="blind">{save.selected ? <><Check size={20} />Pin placed</> : 'Tap a country on the map'}</p>}
          <button className="btn dark big" disabled={!save.selected || !!busy} onClick={submit}>{busy === 'pin' ? <LoaderCircle className="spin" size={20} /> : <MapPin size={20} />}Drop pin</button>
        </div>}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
    </>}

    {playing && stage === 'camp' && <section className="panel camp" data-cover="side">
      <div className="lead"><p className="eyebrow">{game!.mode === 'daily' ? `Daily #${dailyNumber(game!.id.slice(6))}` : MODE_NAMES[game!.mode]}</p><h1 ref={heading} tabIndex={-1}>{total}<small> / {MAX_SCORE} km</small></h1>
        <p>{results.filter(r => r.points).length} of 5 correct{results.some(r => r.points === GEM) && `, ${results.filter(r => r.points === GEM).length} Farflung`}</p></div>
      <ol className="rounds">{results.map((r, i) => <li key={i}>
        <button onClick={() => setReview(review === i ? null : i)} aria-expanded={review === i}><span className="num" style={{ background: tierOf(r.points)?.color ?? '#4B524F', color: r.points === GEM ? '#000' : '#fff' }}>{i + 1}</span><span className="what"><b>{nameOf(r.country)}</b><small>{r.question}</small></span><span className="km">{r.points ? `+${r.points}` : '0'}</span><ChevronDown size={18} /></button>
        {review === i && <Answers result={r} />}</li>)}</ol>
      <div className="actions"><button className="btn dark big" onClick={share}>{copied ? <Check size={20} /> : <Copy size={19} />}{copied ? 'Copied' : 'Copy result'}</button><button className="btn line big" disabled={!!busy} onClick={() => start(game!.mode === 'ai' ? 'ai' : 'practice', game!.mode !== 'daily')}>{busy && <LoaderCircle className="spin" size={18} />}{game!.mode === 'daily' ? 'Practice' : 'Play again'}</button></div>
      {game!.mode === 'ai' && <p className="small">AI wrote these prompts and answers, so some may be wrong.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>}

    {modal && <Dialog onClose={() => setModal(null)}>
      {modal === 'help' && <><h2>How to play</h2>
        <ol className="steps"><li>Read the prompt. Several countries will fit it.</li><li>Tap one on the map, or type its name, then drop your pin. You get one try.</li><li>Less obvious answers travel further. A wrong one travels 0 km.</li><li>After five pins, camp shows every accepted answer.</li></ol>
        <ul className="tiers">{TIERS.map(t => <li key={t.name}><i style={{ background: t.color }} />{t.name}<b>{t.points} km</b></li>)}</ul>
        <p className="small">Territories count for their parent country. Gray areas are disputed and aren’t in play. How rare an answer is reflects our judgement, not player counts.</p></>}
      {modal === 'settings' && <><h2>Difficulty</h2><p className="small">Changes apply from your next expedition.</p>
        <Toggle title="Country names" note="Show the name under your pin and search by name" on={options.names} set={names => change({ names })} />
        <Toggle title="Borders" note="Draw the lines between countries" on={options.borders} set={borders => change({ borders })} />
        <Toggle title="60-second clock" note="When time runs out, the country you’ve picked is submitted" on={options.timed} set={timed => change({ timed })} /></>}
      {modal === 'stats' && <><h2>Your stats</h2>
        <dl className="stats"><div><dd>{run}</dd><dt>day streak</dt></div><div><dd>{dailies.length}</dd><dt>dailies played</dt></div><div><dd>{Math.max(0, ...history.map(h => h.score))}</dd><dt>best km</dt></div><div><dd>{history.length ? Math.round(history.reduce((s, h) => s + h.score, 0) / history.length) : 0}</dd><dt>average km</dt></div></dl>
        {history.length ? <ul className="log">{history.slice(0, 8).map(h => <li key={h.id}><span>{MODE_NAMES[h.mode]}<small>{h.date}</small></span><b>{h.score} km</b></li>)}</ul> : <p>Finish an expedition and it will show up here.</p>}
        <p className="small">Stats are saved in this browser only.</p></>}
      {modal === 'connect' && <><h2>Purdue AI</h2><p>Purdue GenAI Studio can write five new prompts for every game. It needs a key on the server first.</p>
        <pre>GENAI_API_KEY=your_purdue_key{'\n'}GENAI_MODEL=your_model_id{'\n'}GAME_SECRET=a_long_random_secret</pre>
        <p className="small">For local play, put these in <code>.dev.vars</code> and restart. Create a key in GenAI Studio under Settings, Account, API Keys.</p><a href="https://docs.rcac.purdue.edu/services/genai/api/" target="_blank" rel="noreferrer">Purdue’s API guide</a></>}
    </Dialog>}
  </main>;

  function change(patch: Partial<Options>) { const next = { ...options, ...patch }; setOptions(next); write('atlas:options', next); }
}

/* Counts up to a new distance. Starts at the final value unless `from` is given. */
function Count({ to, from }: { to: number; from?: number }) {
  const [shown, setShown] = useState(from ?? to), last = useRef(from ?? to);
  useEffect(() => {
    const start = last.current, began = performance.now(), quick = matchMedia('(prefers-reduced-motion: reduce)').matches; let id = 0;
    const step = (t: number) => { const p = quick ? 1 : Math.min(1, Math.max(0, (t - began) / 700)), v = Math.round(start + (to - start) * (1 - (1 - p) ** 3)); last.current = v; setShown(v); if (p < 1) id = requestAnimationFrame(step); };
    id = requestAnimationFrame(step); return () => cancelAnimationFrame(id);
  }, [to]);
  return <span className="count"><span aria-hidden="true">{shown}</span><span className="sr">{to}</span></span>;
}
function Answers({ result }: { result: Result }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.parentElement?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, []);
  return <div className="answers" ref={ref}><p>{result.fact}</p><h3>All {result.answers.length} answers</h3>
    <ul>{[...result.answers].sort((a, b) => b.points - a.points).map(a => <li key={a.country}><i style={{ background: tierOf(a.points)?.color }} title={tierOf(a.points)?.name} /><span><b>{nameOf(a.country)}{a.country === result.country && ' (your pin)'}</b>{a.country !== result.country && <small>{a.fact}</small>}</span><em>{a.points}</em></li>)}</ul>
    <a href={result.source} target="_blank" rel="noreferrer">Read more</a></div>;
}
function Toggle({ title, note, on, set }: { title: string; note: string; on: boolean; set: (on: boolean) => void }) {
  return <button className="toggle" role="switch" aria-checked={on} onClick={() => set(!on)}><span><b>{title}</b><small>{note}</small></span><i /></button>;
}
function Dialog({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return <dialog ref={ref} aria-label="Atlas Drift" onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}><div><button className="chip round close" aria-label="Close" onClick={onClose}><X size={21} /></button>{children}</div></dialog>;
}
