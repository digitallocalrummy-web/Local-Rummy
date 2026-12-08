import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, Fragment } from 'react';
import { ago, api, fmt, MODE_NAMES, signed } from '../api';
import { useCanEdit } from '../auth';
import { ask } from '../components/Confirm';
import { PageHeader } from '../components/Shell';
import { Avatar, Button, Card, Chips, Empty, Field, Label, Pill, SuitCard, Table, Toast, cx, inputCls } from '../components/ui';

type Status = 'open' | 'playing' | 'finished' | 'cancelled' | 'expired' | 'scheduled';
const STATUS: Record<Status, { label: string; tone: 'info' | 'ok' | 'gold' | 'mute' | 'bad' | 'warn' }> = {
  open: { label: 'Waiting for players', tone: 'info' },
  playing: { label: 'Playing', tone: 'ok' },
  finished: { label: 'Finished', tone: 'gold' },
  cancelled: { label: 'Cancelled', tone: 'bad' },
  expired: { label: 'Expired', tone: 'mute' },
  scheduled: { label: 'Scheduled', tone: 'warn' },
};
const StatusPill = ({ s }: { s: Status }) => <Pill tone={STATUS[s].tone}>{STATUS[s].label}</Pill>;

/** Start time of a scheduled game, e.g. "Today 8:00 pm" / "Tomorrow 7:30 pm" / "Fri 12 Dec, 9:00 pm". */
export function startLabel(d: string | null) {
  if (!d) return '—';
  const t = new Date(d), now = new Date();
  const day = (x: Date) => x.toDateString();
  const time = t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (day(t) === day(now)) return `Today ${time}`;
  if (day(t) === day(new Date(now.getTime() + 86_400_000))) return `Tomorrow ${time}`;
  return `${t.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}
/** What "games" means for each format: Points = best of N, Deals = number of deals, Pool 101 = until one player is left. */
export function formatLine(mode: string, games: number | null | undefined) {
  const g = games ?? 1;
  return mode === 'pool' ? 'out at 101 points' : mode === 'deals' ? `${Math.max(2, g)} deals` : g > 1 ? `best of ${g}` : '';
}
const GAME_CHOICES: Record<string, [number, string][]> = {
  points: [[1, '1 game'], [2, 'Best of 2 games'], [3, 'Best of 3 games'], [4, 'Best of 4 games']],
  deals: [[2, '2 deals'], [3, '3 deals'], [4, '4 deals'], [6, '6 deals']],
};
/** Point values for Points tables, like MasterRummy's slider; the min entry is 80 x the value. */
export const POINT_VALUES = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 125];
const when = (d: string | null) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
function left(d: string) {
  const s = Math.round((new Date(d).getTime() - Date.now()) / 1000);
  if (s <= 0) return 'expired';
  if (s < 3600) return `${Math.ceil(s / 60)} min left`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`;
  return `${Math.floor(s / 86400)} days left`;
}
const duration = (sec: number) => (sec < 60 ? `${sec} s` : sec < 3600 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`);

type F = 'active' | 'ended' | 'all';

export default function CodeTables() {
  const qc = useQueryClient();
  const canEdit = useCanEdit();
  const [f, setF] = useState<F>('active');
  const [sel, setSel] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [picked, setPicked] = useState<Map<string, any>>(new Map());
  const panel = useRef<HTMLDivElement>(null);
  const list = useQuery({ queryKey: ['code-tables', f], queryFn: () => api(`/api/admin/code-tables?status=${f}`), refetchInterval: 3_000 });
  const rawRows: any[] = list.data?.rows ?? [];
  // tables in play first, then tables still waiting for players, then the rest; each with a heading
  const groupOf = (x: any) => (x.status === 'playing' ? 0 : x.status === 'open' ? 1 : x.status === 'scheduled' ? 2 : 3);
  // scheduled games: soonest first
  const rows = [...rawRows].sort((a, b) => groupOf(a) - groupOf(b) || (groupOf(a) === 2 ? new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime() : 0));
  const GROUP_NAMES = ['Playing now', 'Waiting for players', 'Scheduled', 'Finished, expired or cancelled'];
  const heading = (i: number) => (i === 0 || groupOf(rows[i]) !== groupOf(rows[i - 1]) ? `${GROUP_NAMES[groupOf(rows[i])]} · ${rows.filter((r) => groupOf(r) === groupOf(rows[i])).length}` : null);
  const selId = sel ?? rows[0]?.id ?? null;
  const pick = (id: number) => {
    setSel(id);
    if (window.innerWidth < 768) setTimeout(() => panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  return (
    <>
      <PageHeader title="Code tables" sub="Create a table, share its code with players, and follow it from the first seat to the final result.">
        {canEdit && <Button variant="gold" onClick={() => setCreating(true)}>+ Create code table</Button>}
      </PageHeader>
      <OnlinePlayers picked={picked} setPicked={setPicked} canEdit={canEdit} onInvite={() => setCreating(true)} onOpen={(cid) => { setF('active'); pick(cid); }} />
      <Chips label="Show" value={f} onChange={(v) => { setF(v); setSel(null); }} options={[{ value: 'active', label: 'Active' }, { value: 'ended', label: 'Ended' }, { value: 'all', label: 'All' }]} />

      <section className="flex flex-wrap items-start gap-4">
        <Card className="flex-[999_1_520px] !p-2">
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 md:hidden">
            {rows.map((x, i) => (
              <li key={x.id}>
                {heading(i) && <h3 className="m-0 px-2 pb-1 pt-3 text-[11px] font-extrabold tracking-[1.4px] text-soft">{heading(i)!.toUpperCase()}</h3>}
                <button onClick={() => pick(x.id)} className={cx('flex w-full cursor-pointer items-center gap-3 rounded-xl border p-3 text-left text-text', x.id === selId ? 'border-gold/45 bg-raised' : 'border-transparent bg-transparent')}>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <b className="font-mono text-sm tracking-wider text-gold2">{x.displayCode}</b>
                    <span className="truncate text-xs text-mute">{x.title ? `${x.title} · ` : ''}{MODE_NAMES[x.mode]} · {x.status === 'open' ? `${x.seated}/${x.players} joined` : x.status === 'scheduled' ? `starts ${startLabel(x.startsAt)}` : `${x.players} players`}</span>
                  </span>
                  <StatusPill s={x.status} />
                </button>
              </li>
            ))}
            {!rows.length && <Empty>{list.isLoading ? 'Loading…' : f === 'active' ? 'No active code tables. Create one to get a code to share.' : 'Nothing here yet.'}</Empty>}
          </ul>
          <div className="hidden md:block">
            <Table head={['Code', 'Game', 'Players', 'Entry', 'Who can join', f === 'active' ? 'Expires' : 'Ended', 'Status']}
              empty={!rows.length && <Empty>{list.isLoading ? 'Loading…' : f === 'active' ? 'No active code tables. Create one to get a code to share.' : 'Nothing here yet.'}</Empty>}>
              {rows.map((x, i) => (
                <Fragment key={x.id}>
                {heading(i) && (
                  <tr><td colSpan={7} className="!border-b-0 !pb-1 !pt-4 text-[11px] font-extrabold tracking-[1.4px] text-soft">{heading(i)!.toUpperCase()}</td></tr>
                )}
                <tr className={cx(x.id === selId && '[&_td]:bg-gold/7')}>
                  <td className="whitespace-nowrap">
                    <button onClick={() => pick(x.id)} aria-label={`Open code table ${x.displayCode}`} className="cursor-pointer border-0 bg-transparent p-0 text-left font-mono text-[13px] font-extrabold tracking-wider text-gold2 underline decoration-line2 underline-offset-[3px]">{x.displayCode}</button>
                    {x.title && <span className="block max-w-[180px] truncate text-[11px] text-mute">{x.title}</span>}
                  </td>
                  <td>{MODE_NAMES[x.mode]}<span className="block text-[11px] text-mute">{x.jokerMode === 'closed' ? 'Closed Joker' : 'Open Joker'}{formatLine(x.mode, x.games) ? ` · ${formatLine(x.mode, x.games)}` : ''}{x.entry && x.feePercent ? ` · fee ${x.feePercent}%` : ''}</span></td>
                  <td>{x.status === 'open' ? `${x.seated} / ${x.players} joined` : x.players}</td>
                  <td className="font-bold text-gold2">{x.pointValue ? <>{x.pointValue}/pt<span className="block text-[11px] font-normal text-mute">min {fmt(x.entry)}</span></> : x.entry ? fmt(x.entry) : 'Free'}</td>
                  <td className="text-mute">{x.allow.length ? `${x.allow.length} invited` : 'Anyone with code'}</td>
                  <td className="text-mute">{x.status === 'scheduled' ? <b className="text-text">Starts {startLabel(x.startsAt)}</b> : x.status === 'open' || x.status === 'playing' ? (x.status === 'playing' ? 'Started' : left(x.expiresAt)) : when(x.endedAt)}</td>
                  <td><StatusPill s={x.status} /></td>
                </tr>
                </Fragment>
              ))}
            </Table>
          </div>
        </Card>
        {selId != null && <div ref={panel} className="flex min-w-0 flex-[1_1_380px] scroll-mt-16"><Detail id={selId} canEdit={canEdit} /></div>}
      </section>

      {creating && <CreateDialog preset={[...picked.values()]} onClose={() => setCreating(false)} onCreated={(row) => { setCreating(false); setPicked(new Map()); setF('active'); setSel(row.id); qc.invalidateQueries({ queryKey: ['code-tables'] }); }} />}
    </>
  );
}

// ---------------------------------------------------------------- online players

function OnlinePlayers({ picked, setPicked, canEdit, onInvite, onOpen }: { picked: Map<string, any>; setPicked: (m: Map<string, any>) => void; canEdit: boolean; onInvite: () => void; onOpen: (codeTableId: number) => void }) {
  const q = useQuery({ queryKey: ['online-players'], queryFn: () => api('/api/admin/online-players'), refetchInterval: 4_000 });
  const rows: any[] = q.data?.rows ?? [];
  const [find, setFind] = useState('');
  const shown = rows.filter((p) => !find.trim() || `${p.name} ${p.code}`.toLowerCase().includes(find.trim().toLowerCase()));
  const toggle = (p: any) => {
    const m = new Map(picked);
    if (m.has(p.id)) m.delete(p.id); else m.set(p.id, p);
    setPicked(m);
  };
  const free = shown.filter((p) => p.where === 'lobby');
  // players at a table, grouped by table (playing tables first)
  const tables = Object.values(shown.filter((p) => p.where !== 'lobby').reduce<Record<string, any>>((acc, p) => {
    const key = p.table?.id ?? p.id;
    acc[key] ??= { key, label: p.table?.code ?? 'Table with AI', codeTableId: p.table?.codeTableId ?? null, mode: p.table?.mode ?? null, playing: p.where === 'playing', players: [] };
    acc[key].players.push(p);
    return acc;
  }, {})).sort((a: any, b: any) => Number(b.playing) - Number(a.playing) || String(a.label).localeCompare(String(b.label)));
  const allOn = free.length > 0 && free.every((p) => picked.has(p.id));
  return (
    <Card title={<span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-ok" aria-hidden="true" />Players online now · {rows.length}</span>}
      action={canEdit && (
        <Button variant="gold" disabled={picked.size < 2} onClick={onInvite}>
          {picked.size < 2 ? 'Tick 2 or more to invite' : `Create table for ${picked.size} selected`}
        </Button>
      )}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <label htmlFor="op-find" className="sr-only">Find an online player</label>
        <input id="op-find" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find by name or Player ID" className={cx(inputCls, 'max-w-[280px]')} />
        {canEdit && free.length > 0 && (
          <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-soft">
            <input type="checkbox" checked={allOn} onChange={() => { const m = new Map(picked); for (const p of free) { if (allOn) m.delete(p.id); else m.set(p.id, p); } setPicked(m); }} className="h-4 w-4 accent-[var(--color-gold)]" />
            Select everyone in the lobby
          </label>
        )}
        {picked.size > 0 && <button onClick={() => setPicked(new Map())} className="cursor-pointer border-0 bg-transparent text-xs font-bold text-mute underline">Clear selection ({picked.size})</button>}
      </div>
      {shown.length ? (
        <div className="flex flex-col gap-4">
          {/* not at any table: these can be invited */}
          <section aria-labelledby="op-free">
            <h3 id="op-free" className="m-0 mb-2 text-[11px] font-extrabold tracking-[1.4px] text-soft">AVAILABLE · {free.length}</h3>
            {free.length ? (
              <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-2 p-0">
                {free.map((p) => {
                  const on = picked.has(p.id);
                  return (
                    <li key={p.id}>
                      <label className={cx('flex cursor-pointer items-center gap-2.5 rounded-xl border px-2.5 py-2', on ? 'border-gold/60 bg-gold/10' : 'border-line bg-raised hover:border-line2', !canEdit && 'cursor-default')}>
                        {canEdit && <input type="checkbox" checked={on} onChange={() => toggle(p)} className="h-4 w-4 flex-none accent-[var(--color-gold)]" aria-label={`Select ${p.name}`} />}
                        <Avatar name={p.name} color={p.color} emoji={p.avatar} photo={p.photoUrl} size={34} />
                        <span className="min-w-0 flex-1 text-[13px]">
                          <b className="block truncate">{p.name}</b>
                          <span className="block truncate text-[11px] text-mute"><span className="font-mono text-gold2">{p.code}</span> · {fmt(p.chips)} chips</span>
                        </span>
                        <Pill tone="ok">Lobby</Pill>
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="m-0 text-xs text-mute">Everyone online is at a table.</p>}
          </section>

          {/* at a table: one box per table code, with its players */}
          {tables.length > 0 && (
            <section aria-labelledby="op-tables">
              <h3 id="op-tables" className="m-0 mb-2 text-[11px] font-extrabold tracking-[1.4px] text-soft">AT TABLES · {tables.length} {tables.length === 1 ? 'table' : 'tables'}</h3>
              <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2 p-0">
                {tables.map((t) => (
                  <li key={t.key} className={cx('rounded-xl border px-3 py-2.5', t.playing ? 'border-warn/40 bg-warn/5' : 'border-info/40 bg-info/5')}>
                    <div className="mb-2 flex items-center gap-2">
                      {t.codeTableId ? (
                        <button onClick={() => onOpen(t.codeTableId)} aria-label={`Open code table ${t.label}`} className="cursor-pointer border-0 bg-transparent p-0 font-mono text-[13px] font-extrabold tracking-wider text-gold2 underline decoration-line2 underline-offset-[3px]">{t.label}</button>
                      ) : <span className="font-mono text-[13px] font-extrabold tracking-wider text-gold2">{t.label}</span>}
                      {t.mode && <span className="text-[11px] text-mute">{MODE_NAMES[t.mode] ?? t.mode}</span>}
                      <span className="ml-auto"><Pill tone={t.playing ? 'warn' : 'info'}>{t.playing ? 'Playing' : 'Waiting'}</Pill></span>
                    </div>
                    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                      {t.players.map((p: any) => (
                        <li key={p.id} className="flex items-center gap-1.5 rounded-full border border-line bg-raised py-1 pl-1 pr-2.5 text-[12px]">
                          <Avatar name={p.name} color={p.color} emoji={p.avatar} photo={p.photoUrl} size={22} />
                          <b>{p.name}</b><span className="font-mono text-[10px] text-mute">{p.code}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : <Empty>{q.isLoading ? 'Loading…' : rows.length ? 'No one matches.' : 'Nobody has the app open right now. Players appear here as soon as they open Local Rummy.'}</Empty>}
    </Card>
  );
}

// ---------------------------------------------------------------- detail

function Detail({ id, canEdit }: { id: number; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['code-table', id], queryFn: () => api(`/api/admin/code-tables/${id}`), refetchInterval: 2_000 });
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const status = q.data?.status;
  useEffect(() => { setMsg(null); }, [id, status]);
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object }) => api(`/api/admin/code-tables/${id}/${path}`, { body: body ?? {} }),
    onSuccess: (_r, v) => {
      setMsg({ tone: 'ok', text: v.path === 'start' ? 'Game started.' : v.path === 'cancel' ? 'Table cancelled. Every entry was refunded.' : 'Player removed and refunded.' });
      qc.invalidateQueries({ queryKey: ['code-table', id] }); qc.invalidateQueries({ queryKey: ['code-tables'] });
    },
    onError: (e: Error) => setMsg({ tone: 'bad', text: e.message }),
  });
  const setGames = useMutation({
    mutationFn: (games: number) => api(`/api/admin/code-tables/${id}/games`, { body: { games } }),
    onSuccess: (r: any) => { setMsg({ tone: 'ok', text: d?.mode === 'deals' ? `This table will play ${r.games} deals.` : r.games > 1 ? `This table will play best of ${r.games} games.` : 'This table will play 1 game.' }); qc.invalidateQueries({ queryKey: ['code-table', id] }); qc.invalidateQueries({ queryKey: ['code-tables'] }); },
    onError: (e: Error) => setMsg({ tone: 'bad', text: e.message }),
  });
  const notify = useMutation({
    mutationFn: () => api(`/api/admin/code-tables/${id}/notify`, { body: {} }),
    onSuccess: (r: any) => setMsg({ tone: 'ok', text: `Invitation sent again to ${r.sent} player${r.sent === 1 ? '' : 's'}.` }),
    onError: (e: Error) => setMsg({ tone: 'bad', text: e.message }),
  });
  const d = q.data;
  if (!d) return <aside className="flex-1 rounded-[14px] border border-line bg-panel p-5 text-sm text-mute">{q.isError ? 'Could not load this table.' : 'Loading…'}</aside>;

  const shareText = `Join my Local Rummy table${d.title ? ` "${d.title}"` : ''}: open the app → Play with Friends → Join with code → ${d.displayCode}`;
  const copy = async () => { try { await navigator.clipboard.writeText(d.displayCode); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* ignore */ } };

  const report = d.report as any;
  const exportCsv = () => {
    if (!report?.seats) return;
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Code', 'Title', 'Game', 'Entry', 'Started', 'Ended', 'Duration (s)', 'Player', 'Player ID', 'AI', 'Points', 'Chips', 'Result'];
    const body = report.seats.map((s: any) => [d.displayCode, d.title ?? '', MODE_NAMES[d.mode], d.entry, d.startedAt ?? '', d.endedAt ?? '', report.durationSec ?? '', s.name, s.playerCode ?? '', s.bot ? 'yes' : 'no', s.points, s.chips, s.won ? 'Winner' : s.status === 'dropped' ? 'Dropped' : 'Lost'].map(esc).join(','));
    const url = URL.createObjectURL(new Blob([[head.join(','), ...body].join('\n')], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `local-rummy-${d.displayCode}.csv`; a.click(); URL.revokeObjectURL(url);
  };

  return (
    <aside aria-label={`Code table ${d.displayCode}`} className="flex min-w-0 flex-1 flex-col gap-3.5 rounded-[14px] border border-line bg-panel p-5">
      {/* code and status */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <Label>Table code</Label>
          <b className="block font-mono text-[30px] leading-tight tracking-[0.14em] text-gold2">{d.displayCode}</b>
          <span className="block text-xs text-mute">{d.title ? `${d.title} · ` : ''}{MODE_NAMES[d.mode]} · {d.jokerMode === 'closed' ? 'Closed Joker' : 'Open Joker'} · {formatLine(d.mode, d.games) ? `${formatLine(d.mode, d.games)} · ` : ''}{d.players} players · {d.pointValue ? `point value ${d.pointValue} · min entry ${fmt(d.entry)} chips · game fee ${d.feePercent ?? 0}%` : d.entry ? `entry ${fmt(d.entry)} chips · game fee ${d.feePercent ?? 0}%` : 'free'}</span>
        </div>
        <StatusPill s={d.status} />
      </div>
      {(d.status === 'open') && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={copy} className="flex-1">{copied ? 'Copied ✓' : 'Copy code'}</Button>
          <a className="inline-flex h-10 flex-1 items-center justify-center rounded-[10px] border border-[#25D366]/60 px-3.5 text-[13px] font-extrabold text-[#25D366] no-underline hover:bg-[#25D366]/10"
            href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
        </div>
      )}

      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
        <div><dt className="text-[11px] text-mute">Who can join</dt><dd className="m-0 font-bold">{d.allow.length ? d.allow.join(', ') : 'Anyone with the code'}</dd></div>
        <div><dt className="text-[11px] text-mute">Start</dt><dd className="m-0 font-bold">{d.autoStart ? 'Automatically when full' : 'When you press Start'}</dd></div>
        <div><dt className="text-[11px] text-mute">Code expires</dt><dd className="m-0 font-bold">{when(d.expiresAt)}{d.status === 'open' && <span className="block text-[11px] font-semibold text-mute">{left(d.expiresAt)}</span>}</dd></div>
        <div><dt className="text-[11px] text-mute">Created</dt><dd className="m-0 font-bold">{when(d.createdAt)}{d.createdByName && <span className="block text-[11px] font-semibold text-mute">by {d.createdByName}</span>}</dd></div>
      </dl>

      {msg && <Toast tone={msg.tone}>{msg.text}</Toast>}

      {/* scheduled: when it opens, who is invited, who is short of chips */}
      {d.status === 'scheduled' && (
        <>
          <div className="rounded-xl border border-warn/40 bg-warn/10 p-3.5">
            <Label>Starts</Label>
            <b className="mt-0.5 block text-xl">{startLabel(d.startsAt)}</b>
            <span className="text-xs text-mute">Players get a reminder 10 minutes before. At this time the table opens and everyone gets an invitation to join.</span>
          </div>
          {d.invited?.length > 0 && (
            <>
              <Label>Invited · {d.invited.length} players</Label>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {d.invited.map((i: any) => (
                  <li key={i.playerId} className="flex items-center gap-2.5 rounded-xl bg-raised px-2.5 py-2">
                    <Avatar name={i.name} color="#1F6B4A" emoji={i.avatar} photo={i.photoUrl} size={28} />
                    <span className="min-w-0 flex-1"><b className="block truncate text-sm">{i.name}</b><span className="text-[11px] text-mute">{i.code} · {fmt(i.chips)} chips</span></span>
                    {i.state === 'short' ? <Pill tone="bad">Needs {fmt(d.entry - i.chips)} more</Pill> : <Pill tone="ok">Has chips</Pill>}
                  </li>
                ))}
              </ul>
              {d.invited.some((i: any) => i.state === 'short') && <span className="text-xs text-mute">Players short of chips can tap TOP UP in the app, or add chips from Players.</span>}
            </>
          )}
          {canEdit && <Button variant="gold" onClick={() => setEditing(true)}>Edit game</Button>}
          {editing && (
            <CreateDialog preset={[]} edit={d} onClose={() => setEditing(false)}
              onCreated={() => { setEditing(false); setMsg({ tone: 'ok', text: 'Saved. Players were told about the change.' }); qc.invalidateQueries({ queryKey: ['code-table', id] }); qc.invalidateQueries({ queryKey: ['code-tables'] }); }} />
          )}
          {canEdit && (
            <Button variant="danger" onClick={async () => { if (await ask({ title: 'Cancel this scheduled game?', body: <>The game at <b className="text-text">{startLabel(d.startsAt)}</b> will be cancelled and the invited players get a notification.</>, ok: 'Yes, cancel game', danger: true })) act.mutate({ path: 'cancel' }); }}>Cancel scheduled game</Button>
          )}
        </>
      )}

      {/* invited players and their answer */}
      {d.status === 'open' && d.invited?.length > 0 && (
        <>
          <div className="flex items-center gap-2">
            <Label className="flex-1">Invited · {d.invited.filter((i: any) => i.state === 'joined').length} of {d.invited.length} joined</Label>
            {canEdit && d.invited.some((i: any) => i.state !== 'joined') && (
              <Button className="!h-8 !px-2.5 !text-xs" onClick={() => notify.mutate()} disabled={notify.isPending}>Notify again</Button>
            )}
          </div>
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {d.invited.map((i: any) => (
              <li key={i.playerId} className="flex items-center gap-2 rounded-full bg-raised py-1 pr-2.5 pl-1">
                <Avatar name={i.name} color="#1F6B4A" emoji={i.avatar} photo={i.photoUrl} size={24} />
                <span className="text-xs font-bold">{i.name}</span>
                {i.state === 'joined' ? <Pill tone="ok">Joined</Pill> : i.state === 'declined' ? <Pill tone="bad">Not now</Pill> : i.state === 'online' ? <Pill tone="info">Invited</Pill> : <Pill tone="warn">Offline</Pill>}
              </li>
            ))}
          </ul>
        </>
      )}

      {/* waiting: who joined */}
      {d.status === 'open' && (
        <>
          <Label>Joined · {d.joined.length} / {d.players}</Label>
          {d.joined.length ? (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {d.joined.map((p: any) => (
                <li key={p.playerId} className="flex items-center gap-2.5 rounded-[10px] bg-raised px-2.5 py-2">
                  <Avatar name={p.name} color={p.color} emoji={p.avatar} photo={p.photoUrl} size={36} />
                  <span className="min-w-0 flex-1 text-[13px]">
                    <b>{p.name}</b> <span className="font-mono text-[11px] text-gold2">{p.code}</span>
                    <span className="block truncate text-[11px] text-mute">{fmt(p.chips)} chips · {p.phone ?? p.device ?? 'device unknown'}{p.appVersion ? ` · app ${p.appVersion}` : ''} · joined {p.joinedAt ? ago(p.joinedAt) : '—'}</span>
                  </span>
                  {!p.connected && <Pill tone="warn">Offline</Pill>}
                  {canEdit && <Button variant="danger" className="!h-8 !px-2.5 !text-xs" onClick={async () => { if (await ask({ title: `Remove ${p.name}?`, body: 'They leave this table and get their entry back.', ok: 'Yes, remove', danger: true })) act.mutate({ path: 'remove', body: { playerId: p.playerId } }); }}>Remove</Button>}
                </li>
              ))}
            </ul>
          ) : <p className="m-0 rounded-[10px] bg-raised px-3 py-4 text-center text-[13px] text-mute">Nobody has joined yet. Share the code: players open <b>Play with Friends → Join with code</b>.</p>}
          {canEdit && d.mode !== 'pool' && (
            <div className="flex items-center gap-2">
              <label htmlFor="dt-games" className="text-[11px] font-extrabold tracking-[1.4px] text-mute">{d.mode === 'deals' ? 'DEALS' : 'GAMES'}</label>
              <select id="dt-games" value={d.mode === 'deals' ? Math.max(2, d.games ?? 2) : d.games ?? 1} onChange={(e) => setGames.mutate(Number(e.target.value))} className={cx(inputCls, '!h-9 max-w-[200px]')}>
                {GAME_CHOICES[d.mode === 'deals' ? 'deals' : 'points'].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          )}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <Button variant="gold" className="flex-[1_1_160px]" disabled={d.joined.length < 2 || act.isPending} onClick={() => act.mutate({ path: 'start' })}>
                {d.joined.length < 2 ? 'Start now (needs 2 players)' : `Start now with ${d.joined.length} players`}
              </Button>
              <Button variant="danger" className="flex-[1_1_160px]" onClick={async () => { if (await ask({ title: `Cancel ${d.displayCode}?`, body: 'The table closes and everyone who joined gets their entry back.', ok: 'Yes, cancel and refund', danger: true })) act.mutate({ path: 'cancel' }); }}>Cancel and refund</Button>
            </div>
          )}
        </>
      )}

      {/* playing: live view */}
      {d.status === 'playing' && d.table && (
        <>
          <div className="flex gap-2.5">
            {[['Wild joker', <SuitCard key="w" c={d.table.wild} />], ['Open card', <SuitCard key="o" c={d.table.open} />], ['Turns', <b key="t" className="text-white">{d.table.turnCount}</b>]].map(([l, v], i) => (
              <div key={i} className="flex-1 rounded-[10px] border border-[#1E6B45] bg-felt px-3 py-2.5"><Label className="!text-[#CFE3D6]">{l}</Label><span className="mt-0.5 block text-lg">{v}</span></div>
            ))}
          </div>
          {d.table.match && (
            <p className="m-0 rounded-[10px] bg-raised px-3 py-2 text-[13px]"><b>{d.table.match.kind === 'pool' ? `Pool 101 · deal ${d.table.match.deal}` : d.table.match.kind === 'deals' ? `Deal ${d.table.match.deal} of ${d.table.match.of}` : `Game ${d.table.match.deal} of ${d.table.match.of}`}</b>{d.table.match.between ? ' · next deal starting…' : ''}</p>
          )}
          <Label>Seats · live</Label>
          <div className="flex flex-col gap-1.5">
            {d.table.seats.map((s: any) => (
              <div key={s.idx} className="flex items-center gap-2.5 rounded-[10px] bg-raised px-2.5 py-2">
                <Avatar name={s.name} color={s.color} emoji={s.avatar} photo={s.photo} />
                <span className="min-w-0 flex-1 text-[13px]"><b>{s.name}</b>{s.isBot && <span className="text-mute"> · AI</span>}<span className="block text-[11px] text-mute">{s.cards} cards{s.points != null ? ` · ${s.points} pts in hand` : ''}{d.table.match ? ` · ${d.table.match.kind === 'pool' ? (d.table.match.out?.[s.idx] ? 'OUT' : `${d.table.match.points[s.idx] ?? 0}/101`) : d.table.match.kind === 'deals' ? `${fmt(d.table.match.chips?.[s.idx] ?? 0)} match chips` : `${d.table.match.wins[s.idx] ?? 0} won · ${d.table.match.points[s.idx] ?? 0} pts total`}` : ''}</span></span>
                {d.table.turn === s.idx && <Pill tone="gold">Turn</Pill>}
                {s.status === 'dropped' && <Pill>Dropped</Pill>}
                {s.status === 'out' && <Pill tone="bad">Out (101)</Pill>}
                {s.status === 'invalid' && <Pill tone="bad">Wrong show</Pill>}
                {!s.connected && <Pill tone="warn">Disconnected</Pill>}
              </div>
            ))}
          </div>
          {canEdit && <Button variant="danger" onClick={async () => { if (await ask({ title: 'End this game now?', body: 'The game stops and every entry is refunded.', ok: 'Yes, end and refund', danger: true })) act.mutate({ path: 'cancel' }); }}>End game and refund entries</Button>}
        </>
      )}
      {d.status === 'playing' && !d.table && <p className="m-0 text-[13px] text-mute">Dealing…</p>}

      {/* ended: report */}
      {(d.status === 'finished' || d.status === 'cancelled' || d.status === 'expired') && (
        report?.seats ? (
          <>
            <div className="flex gap-2.5">
              <div className="flex-1 rounded-[10px] border border-gold/40 bg-gold/10 px-3 py-2.5"><Label>Winner</Label><b className="mt-0.5 block text-lg text-gold2">{report.reason === 'cancelled' ? 'No winner (cancelled)' : report.winner ?? '—'}</b></div>
              <div className="flex-1 rounded-[10px] border border-line bg-raised px-3 py-2.5"><Label>Time played</Label><b className="mt-0.5 block text-lg">{duration(report.durationSec ?? 0)}</b></div>
            </div>
            <Table head={['Player', 'Pts', 'Chips', 'Result']}>
              {report.seats.map((s: any, i: number) => (
                <tr key={i}>
                  <td className="font-bold">{s.name}{s.bot && <span className="font-normal text-mute"> · AI</span>}<span className="block font-mono text-[11px] font-semibold text-gold2">{s.playerCode ?? ''}</span></td>
                  <td>{s.points}</td>
                  <td className={cx('font-bold', s.chips > 0 ? 'text-ok' : s.chips < 0 ? 'text-bad' : 'text-mute')}>{signed(s.chips)}</td>
                  <td>{s.won ? <Pill tone="gold">Winner</Pill> : s.status === 'dropped' ? <Pill>Dropped</Pill> : s.status === 'invalid' ? <Pill tone="bad">Wrong show</Pill> : <Pill>Lost</Pill>}</td>
                </tr>
              ))}
            </Table>
            <span className="text-xs text-mute">Started {when(d.startedAt)} · ended {when(d.endedAt)}</span>
            <Button onClick={exportCsv}>Export report (CSV)</Button>
          </>
        ) : (
          <p className="m-0 rounded-[10px] bg-raised px-3 py-4 text-[13px] text-mute">
            {d.status === 'expired' ? 'The code expired before the game started. Any entries were refunded.' : report?.note ?? 'Cancelled before the game started. Any entries were refunded.'}
          </p>
        )
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- create

const EXPIRY = [{ value: 15, label: '15 min' }, { value: 60, label: '1 hour' }, { value: 180, label: '3 hours' }, { value: 1440, label: '24 hours' }, { value: -1, label: 'Set time' }];

const localInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Create a code table, or (with `edit`) change a scheduled one before it opens. */
export function CreateDialog({ onClose, onCreated, preset, schedule = false, edit }: { onClose: () => void; onCreated: (row: any) => void; preset: any[]; schedule?: boolean; edit?: any }) {
  // editing: how long the code stays open after the start time, as one of the choices if it matches
  const editExp = edit ? Math.round((new Date(edit.expiresAt).getTime() - new Date(edit.startsAt).getTime()) / 60_000) : 60;
  const editExpChoice = EXPIRY.some((x) => x.value === editExp) ? editExp : -1;
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => api('/api/admin/config') });
  const modes = cfg.data?.config?.modes ?? cfg.data?.modes;
  const enabled = (['points', 'pool', 'deals'] as const).filter((m) => modes?.[m]?.enabled);
  const [mode, setMode] = useState<string>(edit?.mode ?? 'points');
  const m = modes?.[mode];
  // seats for this game: at least 2 (a table needs two players)
  const maxSeats = Math.max(2, m?.maxPlayers ?? 10);
  const [players, setPlayers] = useState(edit?.players ?? Math.max(2, preset.length || 4));
  const [entryPicked, setEntry] = useState<number>(edit?.entry ?? 0);
  // Points: a point value (chips per point) instead of a fixed entry; 0 = free table
  const [pv, setPv] = useState<number>(edit ? edit.pointValue ?? (edit.mode === 'points' && !edit.entry ? 0 : 0) : 0.5);
  const usesPv = mode === 'points';
  const entry = usesPv ? Math.round(80 * pv) : entryPicked;
  const [who, setWho] = useState<'anyone' | 'list'>(edit ? (edit.allow.length ? 'list' : 'anyone') : preset.length ? 'list' : 'anyone');
  const [ids, setIds] = useState<string>(edit ? edit.allow.join(', ') : preset.map((p) => p.code).join(', '));
  const [exp, setExp] = useState(edit ? editExpChoice : 60);
  const [at, setAt] = useState(edit && editExpChoice === -1 ? localInput(new Date(edit.expiresAt)) : '');
  // scheduled games start by themselves once every invited player has joined
  const [auto, setAuto] = useState(schedule || !!edit);
  const [joker, setJoker] = useState<'open' | 'closed'>(edit?.jokerMode ?? 'open');
  const [games, setGames] = useState<number>(edit?.games ?? 1);
  // platform fee for this table: starts at the Game Setup default (0% unless the admin changed it)
  const [feeSet, setFee] = useState<number | null>(edit ? edit.feePercent ?? 0 : null);
  const fee = feeSet ?? cfg.data?.config?.feePercent ?? 0;
  const [title, setTitle] = useState<string>(edit?.title ?? '');
  // when the table opens: now, or a scheduled date and time
  const [later, setLater] = useState(schedule || !!edit);
  const [startAt, setStartAt] = useState(() => {
    if (edit?.startsAt) return localInput(new Date(edit.startsAt));
    const d = new Date(Date.now() + 60 * 60_000); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    return localInput(d);
  });
  const [err, setErr] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('input, button')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  useEffect(() => { if (enabled.length && !enabled.includes(mode as never)) setMode(enabled[0]); }, [enabled, mode]);

  const allow = ids.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean).map((x) => (x.startsWith('LR-') ? x : `LR-${x}`));
  const create = useMutation({
    mutationFn: () => api(edit ? `/api/admin/code-tables/${edit.id}` : '/api/admin/code-tables', {
      method: edit ? 'PUT' : 'POST',
      body: {
        title: title.trim() || undefined, mode, players: Math.max(2, Math.min(players, maxSeats)), entry, ...(usesPv && pv ? { pointValue: pv } : {}),
        allow: who === 'list' ? allow : [], autoStart: auto, jokerMode: joker, games: mode === 'pool' ? 1 : mode === 'deals' ? Math.max(2, games) : Math.min(4, games), feePercent: entry ? fee : 0,
        ...(exp === -1 ? { expiresAt: at ? new Date(at).toISOString() : undefined } : { expiresInMinutes: exp }),
        ...(later && startAt ? { startsAt: new Date(startAt).toISOString() } : {}),
      },
    }),
    onSuccess: onCreated,
    onError: (e: Error) => setErr(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (who === 'list' && allow.length < 2) { setErr('Add at least 2 Player IDs, or choose “Anyone with the code”.'); return; }
    if (exp === -1 && !at) { setErr('Pick the date and time the code should expire.'); return; }
    if (later && (!startAt || new Date(startAt).getTime() < Date.now() + 60_000)) { setErr('Pick a start time at least 1 minute from now.'); return; }
    create.mutate();
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-black/60" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex min-h-full items-start justify-center p-4 sm:items-center" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="ct-title" className="w-full max-w-[560px] rounded-2xl border border-line bg-panel p-5 shadow-2xl">
        <div className="mb-3 flex items-center gap-3">
          <h2 id="ct-title" className="m-0 flex-1 text-lg font-extrabold">{edit ? `Edit scheduled game ${edit.displayCode}` : later ? 'Schedule a game' : 'Create code table'}</h2>
          <button onClick={onClose} aria-label="Close" className="h-9 w-9 cursor-pointer rounded-lg border-0 bg-transparent text-xl text-mute hover:bg-raised">×</button>
        </div>
        {!modes ? <p className="text-sm text-mute">Loading game settings…</p> : (
          <form onSubmit={submit} className="flex flex-col gap-3.5">
            <Field label="Name (optional)" id="ct-name" hint="Only you see this, e.g. “Friday night table”.">
              <input id="ct-name" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} className={inputCls} placeholder="Friday night table" />
            </Field>
            <div className="flex flex-col gap-1.5"><Label>Game</Label>
              <Chips label="Game" value={mode} onChange={(v) => { setMode(v); setEntry(0); if (v === 'points' && !pv) setPv(0.5); setGames(v === 'deals' ? 2 : 1); }} options={enabled.map((x) => ({ value: x, label: MODE_NAMES[x] }))} />
            </div>
            <p className="-mt-2 mb-0 text-xs text-mute">{mode === 'pool' ? 'Pool 101: deals go on; each loser adds their points. 101 or more and you are out. The last player left wins.' : mode === 'deals' ? 'Deals: a fixed number of deals. Everyone starts with the same match chips, losers pay their points to the deal winner, most chips at the end wins.' : 'Points: one deal, the first valid declaration wins. Pick best of 2–4 for a longer match.'}</p>
            <Field label={`Players at the table (2–${maxSeats})`} id="ct-players">
              <select id="ct-players" value={Math.max(2, Math.min(players, maxSeats))} onChange={(e) => setPlayers(Number(e.target.value))} className={inputCls}>
                {Array.from({ length: maxSeats - 1 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n} players</option>)}
              </select>
            </Field>
            {usesPv ? (
              // Points: point value slider with the min entry worked out (80 x value), like MasterRummy
              <div className="flex flex-col gap-2 rounded-xl border border-line bg-raised/60 p-3.5">
                <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                  <span className="text-sm font-bold">Point value <b className="text-lg text-gold2">{pv ? `${pv}` : 'Free'}</b>{pv ? ' chips' : ''}</span>
                  <span aria-hidden="true" className="text-mute">›</span>
                  <span className="text-sm font-bold">Min entry <b className="text-lg text-gold2">{pv ? `${fmt(entry)} chips` : '—'}</b></span>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" aria-label="Lower point value" onClick={() => setPv((v) => [0, ...POINT_VALUES][Math.max(0, [0, ...POINT_VALUES].indexOf(v) - 1)])}
                    className="h-9 w-9 flex-none cursor-pointer rounded-full border border-line2 bg-panel text-lg font-bold text-text">−</button>
                  <input type="range" min={0} max={POINT_VALUES.length} step={1} aria-label="Point value" aria-valuetext={pv ? `${pv} chips per point, min entry ${entry}` : 'Free table'}
                    value={[0, ...POINT_VALUES].indexOf(pv)} onChange={(e) => setPv([0, ...POINT_VALUES][Number(e.target.value)])} className="min-w-0 flex-1 accent-[#2FA36B]" />
                  <button type="button" aria-label="Raise point value" onClick={() => setPv((v) => [0, ...POINT_VALUES][Math.min(POINT_VALUES.length, [0, ...POINT_VALUES].indexOf(v) + 1)])}
                    className="h-9 w-9 flex-none cursor-pointer rounded-full border border-line2 bg-panel text-lg font-bold text-text">+</button>
                </div>
                <div className="flex justify-between px-11 text-[10px] text-mute" aria-hidden="true"><span>Free</span><span>0.5</span><span>10</span><span>125</span></div>
                <span className="text-xs text-mute">{pv ? `Losers pay their points × ${pv}. Example: 30 points = ${fmt(Math.round(30 * pv))} chips, full 80 points = ${fmt(entry)} chips. Players need at least ${fmt(entry)} chips to join.` : 'Free table: no chips are won or lost.'}</span>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5"><Label>Entry</Label>
                <Chips label="Entry" value={entryPicked} onChange={setEntry} options={[{ value: 0, label: 'Free' }, ...(m?.entries ?? []).map((e: number) => ({ value: e, label: `${fmt(e)} chips` }))]} />
              </div>
            )}
            {entry > 0 && (() => {
              const seats = Math.max(2, Math.min(players, maxSeats)), pot = entry * (seats - 1), kept = Math.round((pot * fee) / 100);
              const pvNote = usesPv ? ' (if every loser has the full 80 points)' : '';
              return (
                <div className="flex flex-col gap-1.5">
                  <Label>Game fee (platform keeps)</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Chips label="Game fee" value={fee} onChange={setFee} options={[0, 5, 10, 15, 20, 25, 30].map((v) => ({ value: v, label: v ? `${v}%` : 'No fee' }))} />
                    <label className="flex items-center gap-1.5 text-xs text-mute">Other
                      <input type="number" min={0} max={50} value={fee} aria-label="Game fee percent"
                        onChange={(e) => setFee(Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0))))} className={cx(inputCls, '!h-9 !w-[72px] text-center')} />%
                    </label>
                  </div>
                  <span className="text-xs text-mute">
                    {seats} players × {fmt(entry)}: losers pay {fmt(pot)} → winner gets <b className="text-text">{fmt(pot - kept)}</b>, platform keeps <b className="text-gold2">{fmt(kept)}</b>{pvNote}.
                  </span>
                </div>
              );
            })()}
            {mode !== 'pool' && (
              <Field label={mode === 'deals' ? 'Number of deals' : 'Games (best of)'} id="ct-games"
                hint={mode === 'deals' ? 'The same players play this many deals. Most match chips after the last deal wins.' : 'The same players play this many games in a row. Whoever wins the most games wins the table.'}>
                <select id="ct-games" value={mode === 'deals' ? Math.max(2, games) : Math.min(4, games)} onChange={(e) => setGames(Number(e.target.value))} className={inputCls}>
                  {GAME_CHOICES[mode === 'deals' ? 'deals' : 'points'].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
            )}
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1.5 text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Joker</legend>
              <div className="grid grid-cols-2 gap-2">
                {([['open', 'Open Joker', 'The wild joker card is shown to everyone when the cards are dealt.'], ['closed', 'Closed Joker', 'The wild joker stays hidden. A player sees it only after making a pure sequence.']] as const).map(([v, t, d]) => (
                  <label key={v} className={cx('flex cursor-pointer flex-col gap-1 rounded-xl border p-3', joker === v ? 'border-gold/60 bg-gold/10' : 'border-line bg-raised hover:border-line2')}>
                    <span className="flex items-center gap-2 text-sm font-extrabold"><input type="radio" name="joker" checked={joker === v} onChange={() => setJoker(v)} />{t}</span>
                    <span className="text-xs text-mute">{d}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1.5 text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Who can join</legend>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="radio" name="who" checked={who === 'anyone'} onChange={() => setWho('anyone')} /> Anyone with the code</label>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="radio" name="who" checked={who === 'list'} onChange={() => setWho('list')} /> Only invited players (they get a notification in the app)</label>
              {who === 'list' && preset.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {preset.map((p) => (
                    <span key={p.id} className={cx('flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1 text-xs font-bold', entry && p.chips != null && p.chips < entry ? 'bg-bad/15' : 'bg-raised')}>
                      <Avatar name={p.name} color={p.color} emoji={p.avatar} photo={p.photoUrl} size={22} />{p.name} <span className="font-mono text-[10px] text-gold2">{p.code}</span>
                      {entry > 0 && p.chips != null && p.chips < entry && <span className="text-[10px] text-bad">· has {fmt(p.chips)}</span>}
                    </span>
                  ))}
                </div>
              )}
              {who === 'list' && (
                <Field label="Player IDs" id="ct-ids" hint="Ticked players are filled in. Add more by Player ID, separated by commas or spaces. Players see their ID in Profile.">
                  <textarea id="ct-ids" value={ids} onChange={(e) => setIds(e.target.value)} rows={2} className={cx(inputCls, '!h-auto py-2 font-mono')} placeholder="LR-48217, LR-11529" />
                </Field>
              )}
            </fieldset>
            {who === 'list' && entry > 0 && preset.some((p) => p.chips != null && p.chips < entry) && (
              <Toast tone="bad">{preset.filter((p) => p.chips != null && p.chips < entry).map((p) => `${p.name} has ${fmt(p.chips)}`).join(', ')} — the entry is {fmt(entry)} chips. Add chips from Players, or they can tap TOP UP in the app.</Toast>
            )}
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1.5 text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">When</legend>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="radio" name="when" checked={!later} onChange={() => setLater(false)} /> Open the table now</label>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="radio" name="when" checked={later} onChange={() => { setLater(true); setAuto(true); }} /> Schedule for later</label>
              {later && (
                <Field label="Start date and time" id="ct-start" hint="Players get a notification now, a reminder 10 minutes before, and an invitation when the table opens.">
                  <input id="ct-start" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} className={cx(inputCls, 'max-w-[260px]')} />
                </Field>
              )}
            </fieldset>
            <div className="flex flex-col gap-1.5"><Label>{later ? 'Code stays open for (after the start time)' : 'Code expires after'}</Label>
              <Chips label="Code expires after" value={exp} onChange={setExp} options={EXPIRY} />
            </div>
            {exp === -1 && (
              <Field label="Expires at" id="ct-at"><input id="ct-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className={inputCls} /></Field>
            )}
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1.5 text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Start the game</legend>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="radio" name="start" checked={auto} onChange={() => setAuto(true)} /> Automatically when all seats are full</label>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="radio" name="start" checked={!auto} onChange={() => setAuto(false)} /> When I press Start (I can start early with 2 or more)</label>
            </fieldset>
            {err && <Toast tone="bad">{err}</Toast>}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={onClose}>Cancel</Button>
              <Button variant="gold" disabled={create.isPending || !enabled.length}>{create.isPending ? 'Saving…' : edit ? (later ? 'Save changes' : 'Save and open now') : later ? 'Schedule game' : 'Create and get code'}</Button>
            </div>
          </form>
        )}
      </div>
      </div>
    </div>
  );
}
