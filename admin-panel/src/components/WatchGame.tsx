import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, fmt, MODE_NAMES } from '../api';
import { Avatar, Button, Pill, cx } from './ui';

type C = { id?: string; rank: string; suit: string };
const SUIT_ORDER: Record<string, number> = { '♠': 0, '♥': 1, '♣': 2, '♦': 3, '★': 4 };
const RANK_ORDER = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'JK'];
const sortHand = (h: C[]) => [...h].sort((a, b) => SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit] || RANK_ORDER.indexOf(a.rank) - RANK_ORDER.indexOf(b.rank));
const red = (c: C) => c.suit === '♥' || c.suit === '♦';

/** One small playing card. Jokers (printed, or the wild joker's rank) get a gold border. */
function MiniCard({ c, joker, size = 'md' }: { c: C; joker?: boolean; size?: 'sm' | 'md' }) {
  const w = size === 'sm' ? 'w-[30px] h-[42px] text-[11px]' : 'w-[38px] h-[54px] text-[13px]';
  return (
    <span aria-label={c.rank === 'JK' ? 'Joker' : `${c.rank}${c.suit}`}
      className={cx('flex flex-none flex-col items-center justify-center rounded-[6px] bg-white font-extrabold leading-none shadow-[0_2px_4px_rgba(0,0,0,0.35)]', w,
        joker ? 'ring-2 ring-[#E8C66A]' : 'ring-1 ring-black/15', red(c) ? 'text-[#C62828]' : 'text-[#111]')}>
      {c.rank === 'JK' ? <><span>J</span><span className="text-[10px]">★</span></> : <><span>{c.rank}</span><span className="text-[1.15em]">{c.suit}</span></>}
    </span>
  );
}

/**
 * Live view of a running game for the admin: every player's cards, the open card, the wild joker,
 * the last discards and whose turn it is. Refreshes every 1.5 seconds; players don't see the admin.
 */
export function WatchGame({ tableId, title, onClose }: { tableId: string; title?: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['tables'], queryFn: () => api('/api/admin/tables'), refetchInterval: 1_500 });
  const t = (q.data?.tables ?? []).find((x: any) => x.id === tableId);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(i); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', esc); document.body.style.overflow = prev; };
  }, [onClose]);

  const isJoker = (c: C) => c.rank === 'JK' || (!!t?.wild && t.wild.rank !== 'JK' && c.rank === t.wild.rank);
  const secs = t?.deadline ? Math.max(0, Math.ceil((t.deadline - now) / 1000)) : null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#06120C]" role="dialog" aria-modal="true" aria-label="Watch game">
      <header className="flex flex-none flex-wrap items-center gap-3 border-b border-white/10 px-4 py-3">
        <span className="flex items-center gap-2 text-[11px] font-extrabold tracking-[1.4px] text-[#8FD6A8] uppercase"><span className="h-2 w-2 animate-pulse rounded-full bg-[#2FA36B]" />Watching live</span>
        <b className="min-w-0 flex-1 truncate text-white">
          {title ?? (t?.privateCode ? `LR-${t.privateCode}` : 'Table')}{t ? ` · ${MODE_NAMES[t.mode]} · ${t.seated} players${t.entry ? ` · entry ${fmt(t.entry)}` : ''}` : ''}
          {t?.match && <span className="font-semibold text-[#E8C66A]"> · Game {t.match.deal} of {t.match.of}</span>}
        </b>
        <Button onClick={onClose}>Close</Button>
      </header>

      {!t ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-white">
          <b className="text-xl">{q.isLoading ? 'Loading…' : 'This game has ended'}</b>
          {!q.isLoading && <span className="text-sm text-white/60">The result is in the table's report. Close this to see it.</span>}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* the table: deck, open card, wild joker, recent discards */}
          <section className="mx-auto flex max-w-[1100px] flex-wrap items-center justify-center gap-6 p-4"
            style={{ background: 'radial-gradient(ellipse at center, #1E6B45 0%, #0E3A25 70%)', borderRadius: 24, margin: 16 }}>
            <div className="flex flex-col items-center gap-1 text-white">
              <span className="flex h-[54px] w-[38px] items-center justify-center rounded-[6px] border-2 border-[#E8C66A] bg-[#7A1F2B] text-xs font-extrabold">{t.deckCount}</span>
              <span className="text-[11px] text-white/70">Deck</span>
            </div>
            <div className="flex flex-col items-center gap-1 text-white">
              {t.open ? <MiniCard c={t.open} joker={isJoker(t.open)} /> : <span className="h-[54px] w-[38px] rounded-[6px] border border-dashed border-white/40" />}
              <span className="text-[11px] text-white/70">Open card</span>
            </div>
            <div className="flex flex-col items-center gap-1 text-white">
              {t.wild ? <MiniCard c={t.wild} joker /> : <span className="h-[54px] w-[38px]" />}
              <span className="text-[11px] text-white/70">Wild joker</span>
            </div>
            <div className="flex min-w-0 flex-col gap-1 text-white">
              <span className="text-[11px] text-white/70">Last discards (newest last)</span>
              <div className="flex flex-wrap items-end gap-1.5">
                {(t.discards ?? []).map((d: any, i: number) => (
                  <span key={i} className="flex flex-col items-center gap-0.5">
                    <MiniCard c={d.card} size="sm" joker={isJoker(d.card)} />
                    <span className="max-w-[44px] truncate text-[9px] text-white/60">{t.seats.find((s: any) => s.idx === d.by)?.name ?? ''}</span>
                  </span>
                ))}
                {!t.discards?.length && <span className="text-xs text-white/50">None yet</span>}
              </div>
            </div>
            <div className="text-center text-white">
              <b className="block text-2xl">{t.turnCount}</b><span className="text-[11px] text-white/70">turns</span>
            </div>
          </section>

          {t.match?.between && <p className="mx-4 rounded-xl bg-[#E8C66A]/15 p-3 text-center text-sm font-bold text-[#E8C66A]">Game {t.match.deal} finished · the next game starts in a few seconds…</p>}

          {/* every player's hand */}
          <section className="mx-auto flex max-w-[1100px] flex-col gap-2.5 px-4 pb-8">
            {t.seats.map((s: any) => {
              const hand: C[] = sortHand(t.hands?.[s.idx] ?? []);
              const turn = t.turn === s.idx && t.phase === 'playing' && !t.match?.between;
              return (
                <div key={s.idx} className={cx('flex flex-col gap-2 rounded-2xl border p-3', turn ? 'border-[#E8C66A] bg-[#E8C66A]/10' : 'border-white/10 bg-white/[0.04]')}>
                  <div className="flex flex-wrap items-center gap-2.5 text-white">
                    <Avatar name={s.name} color={s.color} emoji={s.avatar} photo={s.photo} size={32} />
                    <b className="text-sm">{s.name}</b>
                    {s.code && <span className="font-mono text-[11px] text-white/50">{s.code}</span>}
                    {s.isBot && <Pill tone="mute">AI</Pill>}
                    {turn && <Pill tone="gold">Turn{secs != null ? ` · ${secs}s` : ''}</Pill>}
                    {s.status === 'dropped' && <Pill tone="bad">Dropped</Pill>}
                    {s.status === 'left' && <Pill tone="bad">Left</Pill>}
                    {!s.isBot && !s.connected && s.status === 'playing' && <Pill tone="warn">Offline</Pill>}
                    <span className="ml-auto text-xs text-white/70">
                      {s.cards} cards{s.points != null ? ` · ${s.points} pts in hand` : ''}{t.match ? ` · won ${t.match.wins[s.idx] ?? 0}` : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {hand.map((c, i) => <MiniCard key={c.id ?? i} c={c} joker={isJoker(c)} />)}
                    {!hand.length && <span className="text-xs text-white/50">No cards</span>}
                  </div>
                </div>
              );
            })}
            <p className="m-0 text-center text-[11px] text-white/50">Cards are shown sorted by suit. Gold border = joker. Players can't see that you are watching.</p>
          </section>
        </div>
      )}
    </div>
  );
}
