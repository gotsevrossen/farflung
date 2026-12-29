'use client';
import { useId, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import countries from '@/lib/countries.json';

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const index = countries.map(c => ({ ...c, key: plain(c.name), words: plain(c.name).split(/[\s-]+/), other: c.aliases.map(plain) }));
function search(query: string) {
  const q = plain(query); if (!q) return [];
  const rank = (c: typeof index[number]) => c.key.startsWith(q) ? 0 : c.words.some(w => w.startsWith(q)) ? 1 : c.other.some(a => a === q) ? 1 : q.length > 2 && c.other.some(a => a.startsWith(q)) ? 2 : q.length > 2 && c.key.includes(q) ? 3 : 9;
  return index.map(c => ({ c, r: rank(c) })).filter(x => x.r < 9).sort((a, b) => a.r - b.r).slice(0, 6).map(x => x.c);
}

export default function CountrySearch({ selected, disabled, onSelect }: { selected: string | null; disabled: boolean; onSelect: (code: string) => void }) {
  const [query, setQuery] = useState<string | null>(null), [cursor, setCursor] = useState(0);
  const id = useId(), matches = useMemo(() => search(query ?? ''), [query]), chosen = countries.find(c => c.code === selected);
  const pick = (code: string) => { onSelect(code); setQuery(null); };
  const open = query !== null && query.trim() !== '';
  return <div className="search">
    <span className="search-icon" aria-hidden="true">{chosen && query === null ? chosen.flag : <Search size={20} />}</span>
    <input role="combobox" aria-label="Country" aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-activedescendant={open && matches[cursor] ? `${id}-${cursor}` : undefined}
      placeholder="Pick a country" autoComplete="off" autoCorrect="off" spellCheck={false} disabled={disabled} value={query ?? chosen?.name ?? ''}
      onFocus={e => e.target.select()} onBlur={() => setQuery(null)} onChange={e => { setQuery(e.target.value); setCursor(0); }}
      onKeyDown={e => {
        if (e.key === 'Escape') { setQuery(null); return; }
        if (!open || !matches.length) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((cursor + 1) % matches.length); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((cursor + matches.length - 1) % matches.length); }
        if (e.key === 'Enter') { e.preventDefault(); pick(matches[cursor].code); }
      }} />
    {open && <ul id={id} role="listbox" aria-label="Matching countries">{matches.length ? matches.map((c, i) => <li key={c.code} id={`${id}-${i}`} role="option" aria-selected={i === cursor} onPointerDown={e => { e.preventDefault(); pick(c.code); }} onPointerEnter={() => setCursor(i)}><span aria-hidden="true">{c.flag}</span>{c.name}</li>) : <li className="none">No country matches</li>}</ul>}
  </div>;
}
