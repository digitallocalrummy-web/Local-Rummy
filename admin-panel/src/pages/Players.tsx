import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ago, api, fmt, MODE_NAMES, signed } from '../api';
import { useNavigate } from 'react-router';
import { useAuth, useCanEdit } from '../auth';
import { CreateDialog } from './CodeTables';
import { PageHeader } from '../components/Shell';
import { Avatar, Button, Card, Chips, Empty, Field, Label, Pill, Table, Toast, cx, inputCls } from '../components/ui';

type Filter = 'all' | 'active' | 'new' | 'blocked';

export default function Players() {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  // the player whose details are open (a side panel on desktop, full screen on phones)
  const [sel, setSel] = useState<string | null>(null);
  const open = (id: string) => setSel(id);
  // ticked players for a scheduled game (kept across pages and searches)
  const canEdit = useCanEdit();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [ticked, setTicked] = useState<Map<string, any>>(new Map());
  const [scheduling, setScheduling] = useState(false);
  const MAX = 6;
  const toggle = (u: any) => setTicked((m) => {
    const n = new Map(m);
    if (n.has(u.id)) n.delete(u.id); else if (n.size < MAX) n.set(u.id, u);
    return n;
  });
  useEffect(() => { const t = setTimeout(() => { setSearch(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const list = useQuery({ queryKey: ['players', filter, search, page], queryFn: () => api(`/api/admin/players?filter=${filter}&page=${page}&q=${encodeURIComponent(search)}`) });
  const rows: any[] = list.data?.rows ?? [];
  const selected = sel;
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / 25));
  const pageAll = rows.length > 0 && rows.every((u) => ticked.has(u.id));
  const tickPage = () => setTicked((m) => {
    const n = new Map(m);
    if (pageAll) rows.forEach((u) => n.delete(u.id));
    else for (const u of rows) { if (n.size >= MAX) break; if (u.status !== 'blocked') n.set(u.id, u); }
    return n;
  });
  const exportCsv = () => {
    const head = 'Player ID,Name,Level,Chips,Games,Win rate,Status,Last active';
    const body = rows.map((r) => [r.code, `"${r.name}"`, r.level, r.chips, r.gamesPlayed, r.winRate + '%', r.status, new Date(r.lastActiveAt).toISOString()].join(','));
    const url = URL.createObjectURL(new Blob([[head, ...body].join('\n')], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = 'local-rummy-players.csv'; a.click(); URL.revokeObjectURL(url);
  };
  return (
    <>
      <PageHeader title="Players" sub={`${fmt(list.data?.registered)} registered · ${fmt(list.data?.online)} online now`}>
        <Button onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>
      </PageHeader>
      <section className="flex flex-wrap items-center gap-2.5">
        <label htmlFor="ps" className="flex h-[42px] max-w-[420px] min-w-0 flex-[1_1_280px] items-center gap-2 rounded-[10px] border border-line bg-panel px-3.5">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8E988F" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
          <input id="ps" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, player ID or phone" className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-text outline-0" />
        </label>
        <Chips label="Filter players" value={filter} onChange={(v) => { setFilter(v); setPage(1); }} options={[{ value: 'all', label: 'All players' }, { value: 'active', label: 'Active' }, { value: 'new', label: 'New this week' }, { value: 'blocked', label: 'Blocked' }]} />
      </section>
      <section className="flex flex-wrap items-start gap-4">
        <Card className="min-w-0 flex-1 !p-2">
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 md:hidden">
            {rows.map((u) => (
              <li key={u.id} className="flex items-center gap-1">
                {canEdit && <input type="checkbox" aria-label={`Select ${u.name}`} checked={ticked.has(u.id)} disabled={!ticked.has(u.id) && ticked.size >= MAX} onChange={() => toggle(u)} className="h-5 w-5 flex-none cursor-pointer accent-[#C9A54A]" />}
                <button onClick={() => open(u.id)} className={cx('flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl border p-3 text-left text-text', u.id === selected ? 'border-gold/45 bg-raised' : 'border-transparent bg-transparent')}>
                  <Avatar name={u.name} color={u.color} emoji={u.avatar} photo={u.photoUrl} size={38} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <b className="truncate text-sm">{u.name}</b>
                    <span className="text-xs text-mute">{u.code} · Lv {u.level} · {u.gamesPlayed} games · {ago(u.lastActiveAt)}</span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <b className="text-sm text-gold2">{fmt(u.chips)}</b>
                    {u.status === 'blocked' ? <Pill tone="bad">Blocked</Pill> : u.isNew ? <Pill tone="info">New</Pill> : <Pill tone="ok">Active</Pill>}
                  </span>
                </button>
              </li>
            ))}
            {!rows.length && <Empty>{list.isLoading ? 'Loading…' : 'No players match.'}</Empty>}
          </ul>
          <div className="hidden md:block">
          <Table head={[...(canEdit ? [<input key="all" type="checkbox" aria-label="Select all players on this page" checked={pageAll} onChange={tickPage} className="h-4 w-4 cursor-pointer accent-[#C9A54A]" />] : []), 'Player', 'Player ID', 'Level', 'Chips', 'Games', 'Win rate', 'Last active', 'Status']} empty={!rows.length && <Empty>{list.isLoading ? 'Loading…' : 'No players match.'}</Empty>}>
            {rows.map((u) => (
              <tr key={u.id} onClick={() => open(u.id)} title={`Open ${u.name}`} className={cx('cursor-pointer hover:[&_td]:bg-raised', u.id === selected && '[&_td]:bg-gold/7')}>
                {canEdit && <td onClick={(e) => e.stopPropagation()} className="w-10"><input type="checkbox" aria-label={`Select ${u.name}`} checked={ticked.has(u.id)} disabled={!ticked.has(u.id) && ticked.size >= MAX} onChange={() => toggle(u)} className="h-4 w-4 cursor-pointer accent-[#C9A54A]" /></td>}
                <td><button onClick={(e) => { e.stopPropagation(); open(u.id); }} aria-label={`Open ${u.name}`} className="flex cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-[13px] font-bold text-text hover:text-gold2"><Avatar name={u.name} color={u.color} emoji={u.avatar} photo={u.photoUrl} />{u.name}</button></td>
                <td className="text-mute">{u.code}</td><td>{u.level}</td><td className="font-bold text-gold2">{fmt(u.chips)}</td><td>{u.gamesPlayed}</td><td>{u.winRate}%</td><td className="text-mute">{ago(u.lastActiveAt)}</td>
                <td>{u.status === 'blocked' ? <Pill tone="bad">Blocked</Pill> : u.isNew ? <Pill tone="info">New</Pill> : <Pill tone="ok">Active</Pill>}</td>
              </tr>
            ))}
          </Table>
          </div>
          <div className="flex items-center justify-between p-3 text-xs text-mute">
            <span>Showing {rows.length} of {fmt(list.data?.total)}</span>
            <span className="flex items-center gap-2"><Button className="!h-8" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</Button>Page {page} of {pages}<Button className="!h-8" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page">›</Button></span>
          </div>
        </Card>
        {selected && <PlayerDrawer id={selected} onClose={() => setSel(null)} />}
      </section>
      {ticked.size > 0 && (
        // selection bar: schedule a game for the ticked players
        <div role="region" aria-label="Selected players" className="sticky bottom-20 z-30 flex flex-wrap items-center gap-3 rounded-2xl border border-gold/50 bg-panel p-3 shadow-2xl md:bottom-4">
          <div className="flex -space-x-2">{[...ticked.values()].slice(0, 6).map((u) => <Avatar key={u.id} name={u.name} color={u.color} emoji={u.avatar} photo={u.photoUrl} size={30} ring />)}</div>
          <span className="min-w-0 flex-1 text-sm"><b>{ticked.size} selected</b><span className="block truncate text-xs text-mute">{[...ticked.values()].map((u) => u.name).join(', ')}{ticked.size >= MAX ? ` · max ${MAX} per game` : ''}</span></span>
          <Button onClick={() => setTicked(new Map())}>Clear</Button>
          <Button variant="gold" disabled={ticked.size < 2} onClick={() => setScheduling(true)}>{ticked.size < 2 ? 'Tick 2 or more' : 'Schedule game'}</Button>
        </div>
      )}
      {scheduling && (
        <CreateDialog preset={[...ticked.values()]} schedule onClose={() => setScheduling(false)}
          onCreated={() => { setScheduling(false); setTicked(new Map()); qc.invalidateQueries({ queryKey: ['code-tables'] }); nav('/code-tables'); }} />
      )}
    </>
  );
}

/** Player details over the page: a panel on the right on desktop, full screen on phones. */
function PlayerDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // the page behind does not scroll
    return () => { window.removeEventListener('keydown', esc); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/55" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Player details"
        className="flex h-full w-full flex-col overflow-hidden bg-panel shadow-2xl outline-0 md:max-w-[460px] md:border-l md:border-line">
        <div className="flex h-14 flex-none items-center justify-between border-b border-line px-4">
          <span className="text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Player details</span>
          <button onClick={onClose} aria-label="Close" className="h-9 w-9 cursor-pointer rounded-lg border-0 bg-transparent text-2xl text-mute hover:bg-raised">×</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><PlayerPanel id={id} onDeleted={onClose} /></div>
      </div>
    </div>
  );
}

function PlayerPanel({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const qc = useQueryClient();
  const canEdit = useCanEdit();
  const p = useQuery({ queryKey: ['player', id], queryFn: () => api(`/api/admin/players/${id}`) });
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['player', id] }); qc.invalidateQueries({ queryKey: ['players'] }); };
  const block = useMutation({ mutationFn: (blocked: boolean) => api(`/api/admin/players/${id}/block`, { body: { blocked } }), onSuccess: refresh });
  const { admin } = useAuth();
  const [ask, setAsk] = useState(false);
  const del = useMutation({
    mutationFn: () => api(`/api/admin/players/${id}/delete`, { body: {} }),
    onSuccess: () => { setAsk(false); qc.invalidateQueries({ queryKey: ['players'] }); onDeleted(); },
    onError: (e) => setMsg({ tone: 'bad', text: (e as Error).message }),
  });
  const chips = useMutation({
    mutationFn: () => api(`/api/admin/players/${id}/chips`, { body: { amount: Number(amount), reason } }),
    onSuccess: (r) => { setMsg({ tone: 'ok', text: `Done. Balance is now ${fmt(r.chips)}.` }); setAmount(''); setReason(''); refresh(); },
    onError: (e) => setMsg({ tone: 'bad', text: (e as Error).message }),
  });
  useEffect(() => setMsg(null), [id]);
  const d = p.data;
  if (!d) return <div className="p-5 text-mute">Loading…</div>;
  return (
    <aside className="flex min-w-0 flex-col gap-4 p-5">
      <div className="flex items-center gap-3.5"><Avatar name={d.name} color={d.color} emoji={d.avatar} photo={d.photoUrl} size={56} ring /><div className="min-w-0 flex-1"><b className="block text-lg">{d.name}</b><span className="text-xs text-mute">{d.code} · joined {new Date(d.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}</span></div></div>
      <div className="grid grid-cols-2 gap-2.5">
        {[['Chips', fmt(d.chips), true], ['Level', d.level], ['Games', d.gamesPlayed], ['Win rate', d.winRate + '%']].map(([l, v, g]) => (
          <div key={String(l)} className="rounded-[10px] bg-raised p-3"><Label>{l}</Label><b className={cx('mt-1 block text-xl', g && 'text-gold2')}>{v}</b></div>
        ))}
      </div>
      <div className="flex flex-col gap-2 text-[13px]">
        {[['Phone', d.phone ?? '—'], ['Device', d.device ?? '—'], ['App version', d.appVersion ?? '—'], ['Favourite mode', d.favouriteMode ? MODE_NAMES[d.favouriteMode] : '—'], ['Last active', ago(d.lastActiveAt)], ['Daily bonus', d.bonus.available ? `Day ${d.bonus.day} ready` : 'Collected today']].map(([l, v]) => (
          <div key={l} className="flex justify-between gap-3"><span className="text-mute">{l}</span><b className="truncate">{v}</b></div>
        ))}
      </div>
      <Label>Recent games</Label>
      <div className="flex flex-col gap-2 text-[13px]">
        {d.recentGames.map((g: any, i: number) => <div key={i} className="flex justify-between rounded-[10px] bg-raised px-3 py-2.5"><span>{MODE_NAMES[g.mode]} · {g.players} players</span><b className={g.chips >= 0 ? 'text-ok' : 'text-bad'}>{signed(g.chips)}</b></div>)}
        {!d.recentGames.length && <span className="text-mute">No games yet.</span>}
      </div>
      {canEdit && (
        <form className="flex flex-col gap-2.5 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); chips.mutate(); }}>
          <Label>Give or remove chips</Label>
          <div className="flex gap-2"><Field label="Amount (use − to remove)" id="amt"><input id="amt" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d-]/g, ''))} className={inputCls} placeholder="500" /></Field></div>
          <Field label="Reason (saved in the log)" id="rsn"><input id="rsn" value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} placeholder="Compensation for a stuck table" /></Field>
          {msg && <Toast tone={msg.tone}>{msg.text}</Toast>}
          <Button variant="gold" disabled={!Number(amount) || reason.trim().length < 3 || chips.isPending}>Apply {amount && Number(amount) ? signed(Number(amount)) : ''} chips</Button>
        </form>
      )}
      {canEdit && <Button variant="danger" onClick={() => block.mutate(d.status !== 'blocked')} disabled={block.isPending}>{d.status === 'blocked' ? 'Unblock player' : 'Block player'}</Button>}
      {admin?.role === 'super' && (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <Label>Delete player</Label>
          <span className="text-xs text-mute">Removes this account with its chips, games and chip history. This cannot be undone. If they open the app again they start as a new player; use Block to keep them out.</span>
          <Button variant="danger" disabled={del.isPending} onClick={() => setAsk(true)}>Delete player</Button>
        </div>
      )}
      {ask && (
        // our own confirmation, instead of the browser's plain box
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" onClick={(e) => { if (e.target === e.currentTarget && !del.isPending) setAsk(false); }}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="del-title" aria-describedby="del-desc"
            className="flex w-full max-w-[420px] flex-col gap-4 rounded-2xl border border-bad/50 bg-panel p-6 shadow-2xl">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-bad/15 text-bad" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6M14 11v6" /></svg>
              </div>
              <h2 id="del-title" className="m-0 text-lg font-extrabold">Delete this player?</h2>
            </div>
            <div className="flex items-center gap-3 rounded-xl bg-raised p-3">
              <Avatar name={d.name} color={d.color} emoji={d.avatar} photo={d.photoUrl} size={40} />
              <div className="min-w-0"><b className="block truncate">{d.name}</b><span className="text-xs text-mute">{d.code} · {fmt(d.chips)} chips · {d.gamesPlayed} games</span></div>
            </div>
            <p id="del-desc" className="m-0 text-sm text-mute">Their account, chips, games and chip history will be removed. <b className="text-text">This cannot be undone.</b></p>
            {msg?.tone === 'bad' && <Toast tone="bad">{msg.text}</Toast>}
            <div className="flex gap-2">
              <Button className="flex-1" autoFocus disabled={del.isPending} onClick={() => setAsk(false)}>Cancel</Button>
              <Button variant="danger" className="flex-1 !border-badbg !bg-badbg !text-white" disabled={del.isPending} onClick={() => del.mutate()}>{del.isPending ? 'Deleting…' : 'Yes, delete'}</Button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
