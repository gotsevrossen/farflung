'use client';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import countries from '@/lib/countries.json';

/* The map is one canvas. The camera lives in a ref and is drawn at most once
   per animation frame, so panning and zooming never re-render React. */

export type Point = { x: number; y: number };
export type Pin = Point & { code: string; color: string; label: string };
export type Insets = { top: number; right: number; bottom: number; left: number };
export type MapHandle = { focus: (points: Point[], maxZoom?: number) => void };
type RawShape = { code: string | null; name: string; rings: number[][]; simple: number[][] };
type Shape = { code: string | null; x0: number; y0: number; x1: number; y1: number; full: Path2D; simple: Path2D };
type Camera = { k: number; x: number; y: number };
type Props = {
  ref?: Ref<MapHandle>;
  active: boolean;
  selected: string | null;
  point: Point | null;
  pins: Pin[];
  highlights: Map<string, string> | null;
  showBorders: boolean;
  showNames: boolean;
  /** Space covered by cards, so the map centres on what is visible. */
  insets: () => Insets;
  onSelect: (code: string, point: Point) => void;
};

const WIDTH = 1080, UNITS = 50;
const TOP = 62, BOTTOM = 668; /* About 83°N to 57°S. */
const MAX_K = 90;
const DOT_BELOW = 5; /* Countries narrower than this on screen get a dot. */
const SEA = '#8CCBEE', WHITE = '#FFFFFF', LAND = '#F0F0EC', LINE = '#A3ABAC', OFF = '#CDD2D2', INK = '#000000', HOVER = '#FFFFFF';
const byCode = new Map(countries.map(c => [c.code, c]));
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const clampTo = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

let request: Promise<Shape[]> | null = null;
function loadShapes() {
  request ??= fetch('/world.json').then(r => { if (!r.ok) throw new Error('map'); return r.json() as Promise<RawShape[]>; }).then(raw => raw.map(s => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const trace = (rings: number[][]) => {
      const path = new Path2D();
      for (const ring of rings) {
        let x = 0, y = 0;
        for (let i = 0; i < ring.length; i += 2) {
          x += ring[i]; y += ring[i + 1];
          const px = x / UNITS, py = y / UNITS;
          if (i) path.lineTo(px, py); else path.moveTo(px, py);
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
        path.closePath();
      }
      return path;
    };
    const full = trace(s.rings), simple = trace(s.simple);
    return { code: s.code, full, simple, x0, y0, x1, y1 };
  })).catch(error => { request = null; throw error; });
  return request;
}

/* The shorter way round the world from a to b. */
export const wrapNear = (x: number, near: number) => x - Math.round((x - near) / WIDTH) * WIDTH;

export default function WorldMap(props: Props) {
  const { active, showBorders, ref } = props;
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ ...props, shapes });
  const cam = useRef<Camera>({ k: 0, x: 540, y: 330 }), goal = useRef<Camera | null>(null);
  const size = useRef({ w: 0, h: 0, dpr: 1 }), frame = useRef(0), hover = useRef<string | null>(null), crosshair = useRef(false);
  const pointers = useRef(new Map<number, Point>()), gesture = useRef({ moved: false, distance: 0 });
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const minZoom = () => Math.max(size.current.w / WIDTH, size.current.h / (BOTTOM - TOP) * 0.6);
  const bound = useCallback((c: Camera): Camera => {
    const { h } = size.current, k = clampTo(c.k, minZoom(), MAX_K), half = h / 2 / k;
    /* Cards cover the edges, so allow a little sea beyond the poles. */
    const slack = Math.min(half * 0.7, 420);
    return { k, x: c.x, y: clampTo(c.y, TOP + half - slack, BOTTOM - half + slack) };
  }, []);

  const again = useRef<() => void>(() => {});
  const draw = useCallback(() => {
    frame.current = 0;
    const ctx = canvas.current?.getContext('2d'); if (!ctx || !size.current.w) return;
    const { shapes, selected, point, pins, highlights, showBorders, showNames, active } = live.current;
    const { w, h, dpr } = size.current;
    if (goal.current) {
      const c = cam.current, g = goal.current, step = 0.18;
      const next = { k: c.k * Math.pow(g.k / c.k, step), x: c.x + (g.x - c.x) * step, y: c.y + (g.y - c.y) * step };
      if (Math.abs(Math.log(g.k / next.k)) < 0.002 && Math.hypot(g.x - next.x, g.y - next.y) * g.k < 0.4) { cam.current = g; goal.current = null; }
      else { cam.current = next; frame.current = requestAnimationFrame(() => again.current()); }
    }
    const { k, x: cx, y: cy } = cam.current;
    const left = cx - w / 2 / k, right = cx + w / 2 / k, top = cy - h / 2 / k, bottom = cy + h / 2 / k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = SEA; ctx.fillRect(0, 0, w * dpr, h * dpr);
    const scale = k * dpr, first = Math.floor(left / WIDTH), last = Math.floor(right / WIDTH);
    const detail = k > 5 ? 'full' : 'simple';
    for (let n = first; n <= last; n++) {
      const shift = n * WIDTH;
      ctx.setTransform(scale, 0, 0, scale, (w / 2 + (shift - cx) * k) * dpr, (h / 2 - cy * k) * dpr);
      ctx.lineJoin = 'round';
      const strong: Shape[] = [];
      for (const s of shapes) {
        if (s.x1 + shift < left || s.x0 + shift > right || s.y1 < top || s.y0 > bottom) continue;
        const marked = !!s.code && (highlights?.has(s.code) || (s.code === selected && showBorders));
        if (marked) { strong.push(s); continue; }
        /* With borders off, nothing may give an outline away: no lines, hover or grey areas. */
        const fill = !showBorders ? LAND : !s.code ? OFF : active && s.code === hover.current ? HOVER : LAND;
        ctx.fillStyle = fill; ctx.fill(s[detail]);
        ctx.strokeStyle = showBorders ? LINE : LAND; ctx.lineWidth = 0.8 / k; ctx.stroke(s[detail]);
      }
      for (const s of strong) {
        ctx.fillStyle = s.code === selected ? INK : highlights!.get(s.code!)!; ctx.fill(s[detail]);
        ctx.strokeStyle = WHITE; ctx.lineWidth = 1 / k; ctx.stroke(s[detail]);
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const toScreen = (p: Point) => ({ x: w / 2 + (wrapNear(p.x, cx) - cx) * k, y: h / 2 + (p.y - cy) * k });
    for (const c of countries) {
      if (c.size * k >= DOT_BELOW) continue;
      const p = toScreen(c); if (p.x < -10 || p.x > w + 10 || p.y < -10 || p.y > h + 10) continue;
      const tier = highlights?.get(c.code), on = c.code === selected || !!tier;
      if (highlights && !on) continue;
      const r = on ? 6 : clampTo(1.6 + k * 0.45, 2, 5);
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fillStyle = c.code === selected ? INK : tier ?? (c.code === hover.current ? INK : WHITE); ctx.fill();
      ctx.lineWidth = on ? 1.5 : 1; ctx.strokeStyle = on ? WHITE : '#5B7482'; ctx.stroke();
    }
    /* The route so far, then the pins, so lines never cross a pin's head. */
    if (pins.length > 1) {
      ctx.setLineDash([2, 7]); ctx.lineCap = 'round'; ctx.lineWidth = 2.5; ctx.strokeStyle = INK;
      for (let i = 1; i < pins.length; i++) {
        const a = pins[i - 1], b = pins[i], dx = (wrapNear(b.x, a.x) - a.x) * k, dy = (b.y - a.y) * k;
        const from = toScreen(a), to = toScreen(b), lift = Math.min(90, Math.hypot(dx, dy) * 0.22);
        const arc = (x: number, y: number, tx: number, ty: number) => { ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo((x + tx) / 2, (y + ty) / 2 - lift, tx, ty); ctx.stroke(); };
        arc(from.x, from.y, from.x + dx, from.y + dy);
        if (Math.abs(from.x + dx - to.x) > 1) arc(to.x - dx, to.y - dy, to.x, to.y);
      }
      ctx.setLineDash([]);
    }
    const drop = (p: Point, color: string, label: string) => {
      const { x, y } = toScreen(p);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.bezierCurveTo(x - 3, y - 8, x - 13, y - 14, x - 13, y - 25); ctx.arc(x, y - 25, 13, Math.PI, 0); ctx.bezierCurveTo(x + 13, y - 14, x + 3, y - 8, x, y); ctx.closePath();
      ctx.fillStyle = color; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = WHITE; ctx.stroke();
      const light = color === '#F5B700'; ctx.fillStyle = light ? INK : WHITE;
      if (label) { ctx.font = '800 14px "Archivo Variable", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, x, y - 24.5); }
      else { ctx.beginPath(); ctx.arc(x, y - 25, 4.5, 0, 7); ctx.fill(); }
    };
    for (const p of pins) drop(p, p.color, p.label);
    const chosen = active && selected ? byCode.get(selected) : null;
    if (chosen) {
      const at = point ?? chosen; drop(at, INK, '');
      if (showNames) {
        const p = toScreen(at); ctx.font = '800 14px "Archivo Variable", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const tw = ctx.measureText(chosen.name).width + 22;
        ctx.beginPath(); ctx.roundRect(p.x - tw / 2, p.y - 75, tw, 28, 14); ctx.fillStyle = INK; ctx.fill(); ctx.fillStyle = WHITE; ctx.fillText(chosen.name, p.x, p.y - 60.5);
      }
    }
    if (crosshair.current && active) {
      ctx.strokeStyle = WHITE; ctx.lineWidth = 5; const cross = () => { ctx.beginPath(); ctx.moveTo(w / 2 - 12, h / 2); ctx.lineTo(w / 2 + 12, h / 2); ctx.moveTo(w / 2, h / 2 - 12); ctx.lineTo(w / 2, h / 2 + 12); ctx.stroke(); };
      cross(); ctx.strokeStyle = INK; ctx.lineWidth = 2; cross();
    }
  }, []);
  const redraw = useCallback(() => { frame.current ||= requestAnimationFrame(draw); }, [draw]);

  const moveTo = useCallback((c: Camera, smooth = true) => {
    const next = bound(c);
    if (smooth && !reducedMotion() && cam.current.k) goal.current = next; else { cam.current = next; goal.current = null; }
    redraw();
  }, [bound, redraw]);
  const focus = useCallback((points: Point[], maxZoom = 9) => {
    const { w, h } = size.current; if (!w) return;
    const i = live.current.insets(), vw = Math.max(120, w - i.left - i.right), vh = Math.max(120, h - i.top - i.bottom);
    let k = Math.max(minZoom(), vh / 560), x = 540, y = 330;
    if (points.length) {
      /* Start the span after the widest empty stretch of longitude, so it never circles the globe needlessly. */
      const xs = points.map(p => ((p.x % WIDTH) + WIDTH) % WIDTH).sort((a, b) => a - b);
      let gap = xs[0] + WIDTH - xs[xs.length - 1], start = xs[0];
      for (let n = 1; n < xs.length; n++) if (xs[n] - xs[n - 1] > gap) { gap = xs[n] - xs[n - 1]; start = xs[n]; }
      const span = WIDTH - gap, ys = points.map(p => p.y), y0 = Math.min(...ys), y1 = Math.max(...ys);
      k = clampTo(Math.min((vw - 80) / Math.max(span, 1), (vh - 110) / Math.max(y1 - y0, 1)), minZoom(), maxZoom);
      x = wrapNear(start + span / 2, cam.current.x); y = (y0 + y1) / 2;
    } else x = wrapNear(x, cam.current.x);
    moveTo({ k, x: x + (i.right - i.left) / 2 / k, y: y + (i.bottom - i.top) / 2 / k });
  }, [moveTo]);
  useImperativeHandle(ref, () => ({ focus }), [focus]);

  const zoomAt = useCallback((x: number, y: number, factor: number, smooth: boolean) => {
    const from = goal.current ?? cam.current, { w, h } = size.current, k = clampTo(from.k * factor, minZoom(), MAX_K);
    const wx = from.x + (x - w / 2) / from.k, wy = from.y + (y - h / 2) / from.k;
    moveTo({ k, x: wx - (x - w / 2) / k, y: wy - (y - h / 2) / k }, smooth);
  }, [moveTo]);

  /* What is under a screen position: a dot first, then land, then the nearest small country. */
  const hit = useCallback((x: number, y: number, reach: number): { code: string | null; land: boolean; at: Point } => {
    const { w, h } = size.current, { k, x: cx, y: cy } = cam.current, ctx = canvas.current!.getContext('2d')!;
    const wx = cx + (x - w / 2) / k, wy = cy + (y - h / 2) / k, at = { x: ((wx % WIDTH) + WIDTH) % WIDTH, y: wy };
    let near: string | null = null, distance = Infinity;
    for (const c of countries) {
      if (c.size * k >= DOT_BELOW * 2.5) continue;
      const d = Math.hypot(wrapNear(c.x, wx) - wx, c.y - wy) * k; if (d < distance) { distance = d; near = c.code; }
    }
    const snapped = () => ({ code: near, land: true, at: { x: byCode.get(near!)!.x, y: byCode.get(near!)!.y } });
    if (distance <= 7) return snapped();
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    let found: Shape | undefined;
    for (const s of live.current.shapes) if (at.x >= s.x0 && at.x <= s.x1 && at.y >= s.y0 && at.y <= s.y1 && ctx.isPointInPath(s.full, at.x, at.y)) { found = s; if (s.code) break; }
    ctx.restore();
    if (found) return { code: found.code, land: true, at };
    return distance <= reach ? snapped() : { code: null, land: false, at };
  }, []);
  const say = useCallback((text: string) => { setNotice(text); clearTimeout(noticeTimer.current); noticeTimer.current = setTimeout(() => setNotice(''), 2600); }, []);
  const choose = useCallback((x: number, y: number, reach: number) => {
    if (!live.current.active) return;
    const h = hit(x, y, reach);
    if (h.code) live.current.onSelect(h.code, h.at); else if (h.land) say('That area isn’t in play');
  }, [hit, say]);

  useEffect(() => { again.current = draw; }, [draw]);
  useEffect(() => { loadShapes().then(setShapes, () => setFailed(true)); return () => clearTimeout(noticeTimer.current); }, []);
  useEffect(() => { live.current = { ...props, shapes }; redraw(); });
  useEffect(() => { document.fonts?.load('800 14px "Archivo Variable"').then(redraw, () => {}); }, [redraw]);
  useEffect(() => {
    const el = box.current!, c = canvas.current!;
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
      if (!w || !h) return;
      const fresh = !size.current.w;
      size.current = { w, h, dpr }; c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      if (fresh) { focus([]); if (goal.current) { cam.current = goal.current; goal.current = null; } } else cam.current = bound(cam.current);
      cancelAnimationFrame(frame.current); draw();
    };
    const observer = new ResizeObserver(resize); observer.observe(el); resize();
    const wheel = (e: WheelEvent) => {
      e.preventDefault(); const r = c.getBoundingClientRect(), unit = e.deltaMode === 1 ? 16 : 1;
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(clampTo(-e.deltaY * unit, -240, 240) * (e.ctrlKey ? 0.01 : 0.0022)), true);
    };
    c.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); c.removeEventListener('wheel', wheel); cancelAnimationFrame(frame.current); frame.current = 0; };
  }, [bound, draw, focus, zoomAt]);

  const local = (e: React.PointerEvent): Point => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const release = (e: React.PointerEvent, click: boolean) => {
    const p = pointers.current.get(e.pointerId); if (!p) return;
    pointers.current.delete(e.pointerId);
    if (click && !pointers.current.size && !gesture.current.moved) choose(p.x, p.y, e.pointerType === 'mouse' ? 12 : 24);
  };
  const button = (factor: number) => zoomAt(size.current.w / 2, size.current.h / 2, factor, true);
  return <div className="world-map" ref={box}>
    <canvas ref={canvas} tabIndex={active ? 0 : -1} role="application" aria-label="World map. Arrow keys move, plus and minus zoom, Enter chooses the country under the crosshair."
      onPointerDown={e => {
        if (e.button) return;
        crosshair.current = false; e.currentTarget.setPointerCapture(e.pointerId);
        if (!pointers.current.size) gesture.current = { moved: false, distance: 0 }; else gesture.current.moved = true;
        pointers.current.set(e.pointerId, local(e)); goal.current = null;
        if (pointers.current.size === 2) { const [a, b] = [...pointers.current.values()]; gesture.current.distance = Math.hypot(a.x - b.x, a.y - b.y); }
      }}
      onPointerMove={e => {
        const p = local(e), old = pointers.current.get(e.pointerId);
        if (!old) {
          if (e.pointerType !== 'mouse' || !active || !showBorders) return;
          const code = hit(p.x, p.y, 12).code; if (code !== hover.current) { hover.current = code; e.currentTarget.style.cursor = code ? 'pointer' : ''; redraw(); }
          return;
        }
        if (!gesture.current.moved && Math.hypot(p.x - old.x, p.y - old.y) < 6) return;
        gesture.current.moved = true; const c = cam.current;
        if (pointers.current.size === 1) { pointers.current.set(e.pointerId, p); moveTo({ k: c.k, x: c.x - (p.x - old.x) / c.k, y: c.y - (p.y - old.y) / c.k }, false); return; }
        const before = [...pointers.current.values()]; pointers.current.set(e.pointerId, p); const [a, b] = [...pointers.current.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, was = { x: (before[0].x + before[1].x) / 2, y: (before[0].y + before[1].y) / 2 };
        moveTo({ k: c.k, x: c.x - (mid.x - was.x) / c.k, y: c.y - (mid.y - was.y) / c.k }, false);
        if (gesture.current.distance) zoomAt(mid.x, mid.y, distance / gesture.current.distance, false);
        gesture.current.distance = distance;
      }}
      onPointerUp={e => release(e, true)} onPointerCancel={e => release(e, false)}
      onPointerLeave={() => { if (hover.current) { hover.current = null; redraw(); } }}
      onBlur={() => { crosshair.current = false; redraw(); }}
      onKeyDown={e => {
        if (!active) return;
        const c = goal.current ?? cam.current, step = 90 / c.k;
        const pan: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (pan[e.key]) moveTo({ k: c.k, x: c.x + pan[e.key][0], y: c.y + pan[e.key][1] });
        else if (e.key === '+' || e.key === '=') button(1.5); else if (e.key === '-') button(1 / 1.5);
        else if (e.key === 'Enter' || e.key === ' ') choose(size.current.w / 2, size.current.h / 2, 24);
        else return;
        crosshair.current = true; e.preventDefault(); redraw();
      }} />
    <div className="map-tools"><button aria-label="Zoom in" onClick={() => button(1.7)}><Plus size={20} /></button><button aria-label="Zoom out" onClick={() => button(1 / 1.7)}><Minus size={20} /></button><button aria-label="Show the whole world" onClick={() => focus([])}><LocateFixed size={19} /></button></div>
    <div className="map-notice" role="status">{failed ? 'The map couldn’t load. Refresh the page to try again.' : notice}</div>
  </div>;
}
