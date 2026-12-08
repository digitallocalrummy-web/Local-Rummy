import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, fmt } from '../api';
import { useCanEdit } from '../auth';
import { ask } from '../components/Confirm';
import { PageHeader } from '../components/Shell';
import { Avatar, Button, Card, Empty, Pill, Toast, cx, inputCls } from '../components/ui';

interface Req {
  id: number; amount: number; context: string | null; createdAt: string; status?: 'pending' | 'done' | 'dismissed';
  handledAt?: string | null; handledBy?: string | null;
  playerId: string; name: string; code: string; chips: number; color: string; avatar: string | null; photoUrl: string | null; online?: boolean;
}

const ago = (iso: string | null | undefined) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86_400 ? `${Math.floor(s / 3600)} h ago` : new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

/**
 * Players asking for chips (TOP UP in the app). Requests stay here until chips are added or the
 * request is declined, so "Later" on the popup never loses one; a declined request can still be approved.
 */
export default function Topups() {
  const qc = useQueryClient();
  const pending = useQuery({ queryKey: ['topups'], queryFn: () => api<{ rows: Req[] }>('/api/admin/topups'), refetchInterval: 4_000 });
  const history = useQuery({ queryKey: ['topups', 'history'], queryFn: () => api<{ rows: Req[] }>('/api/admin/topups?status=history'), refetchInterval: 15_000 });
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const done = (text: string) => {
    setMsg({ tone: 'ok', text });
    qc.invalidateQueries({ queryKey: ['topups'] });
    qc.invalidateQueries({ queryKey: ['players'] });
  };
  const rows = pending.data?.rows ?? [];
  const past = history.data?.rows ?? [];

  return (
    <>
      <PageHeader title="Top-up requests" sub={rows.length ? `${rows.length} waiting · players who tapped TOP UP in the app` : 'No one is waiting for chips'} />
      {msg && <div className="mb-3"><Toast tone={msg.tone}>{msg.text}</Toast></div>}

      <h2 className="mt-0 mb-2.5 text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Waiting · {rows.length}</h2>
      {rows.length ? (
        <div className="mb-8 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
          {rows.map((r) => <RequestCard key={r.id} r={r} onDone={done} onError={(t) => setMsg({ tone: 'bad', text: t })} />)}
        </div>
      ) : (
        <Card className="mb-8"><Empty>No requests waiting. When a player taps TOP UP, their request shows here and as a popup on every page.</Empty></Card>
      )}

      <h2 className="mt-0 mb-2.5 text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Recent · added or declined</h2>
      <Card className="!p-2">
        {past.length ? (
          <ul className="m-0 flex list-none flex-col p-0">
            {past.map((r) => <HistoryRow key={r.id} r={r} onDone={done} onError={(t) => setMsg({ tone: 'bad', text: t })} />)}
          </ul>
        ) : <Empty>Requests you add chips for or decline are listed here.</Empty>}
      </Card>
    </>
  );
}

/** Amount box with quick presets, shared by waiting and declined requests. */
function AmountPicker({ value, onChange, need, id }: { value: string; onChange: (v: string) => void; need: number; id: string }) {
  const n = Number(value);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">Chips to add</label>
      <input id={id} inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} className={cx(inputCls, '!h-9 !w-[110px]')} />
      {[...new Set([need, 500, 1000, 2000].filter((v) => v > 0))].map((v) => (
        <button key={v} type="button" onClick={() => onChange(String(v))} aria-pressed={n === v}
          className={cx('h-9 cursor-pointer rounded-full border px-3 text-xs font-bold', n === v ? 'border-gold/60 bg-gold/15 text-gold2' : 'border-line2 bg-raised text-text')}>{fmt(v)}</button>
      ))}
    </div>
  );
}

function RequestCard({ r, onDone, onError }: { r: Req; onDone: (t: string) => void; onError: (t: string) => void }) {
  const canEdit = useCanEdit();
  const [amount, setAmount] = useState(String(r.amount || 500));
  const add = useMutation({
    mutationFn: () => api<{ chips: number }>(`/api/admin/topups/${r.id}/add`, { body: { amount: Number(amount) } }),
    onSuccess: (res) => onDone(`Added ${fmt(Number(amount))} chips to ${r.name}. New balance ${fmt(res.chips)}.`),
    onError: (e: Error) => onError(e.message),
  });
  const decline = useMutation({
    mutationFn: () => api(`/api/admin/topups/${r.id}/dismiss`, { body: {} }),
    onSuccess: () => onDone(`Declined ${r.name}'s request. You can still add chips for it under Recent.`),
    onError: (e: Error) => onError(e.message),
  });
  return (
    <Card className="flex flex-col gap-3 !border-gold/40">
      <div className="flex items-center gap-3">
        <Avatar name={r.name} color={r.color} emoji={r.avatar} photo={r.photoUrl} size={44} />
        <div className="min-w-0 flex-1">
          <b className="block truncate">{r.name}</b>
          <span className="text-xs text-mute"><span className="font-mono text-gold2">{r.code}</span> · {r.online ? 'online' : 'offline'} · asked {ago(r.createdAt)}</span>
        </div>
      </div>
      <p className="m-0 rounded-xl bg-raised p-3 text-sm">
        Has <b>{fmt(r.chips)}</b> chips{r.amount ? <> · needs <b className="text-gold2">{fmt(r.amount)}</b> more</> : ''}
        {r.context && <span className="mt-1 block text-xs text-mute">For: {r.context}</span>}
      </p>
      {canEdit ? (
        <>
          <AmountPicker id={`amt-${r.id}`} value={amount} onChange={setAmount} need={r.amount} />
          <div className="flex gap-2">
            <Button variant="gold" className="flex-[2]" disabled={!Number(amount) || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Adding…' : `Add ${fmt(Number(amount) || 0)} chips`}</Button>
            <Button variant="danger" className="flex-1" disabled={decline.isPending}
              onClick={async () => { if (await ask({ title: `Decline ${r.name}'s request?`, body: 'They see "Top-up declined" in the app. You can still add chips for it later under Recent.', ok: 'Yes, decline', danger: true })) decline.mutate(); }}>Decline</Button>
          </div>
        </>
      ) : <span className="text-xs text-mute">Ask a super admin or moderator to add chips.</span>}
    </Card>
  );
}

function HistoryRow({ r, onDone, onError }: { r: Req; onDone: (t: string) => void; onError: (t: string) => void }) {
  const canEdit = useCanEdit();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(r.amount || 500));
  const add = useMutation({
    mutationFn: () => api<{ chips: number }>(`/api/admin/topups/${r.id}/add`, { body: { amount: Number(amount) } }),
    onSuccess: (res) => { setOpen(false); onDone(`Added ${fmt(Number(amount))} chips to ${r.name}. New balance ${fmt(res.chips)}.`); },
    onError: (e: Error) => onError(e.message),
  });
  return (
    <li className="flex flex-col gap-2 rounded-xl px-3 py-2.5 hover:bg-raised/60">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={r.name} color={r.color} emoji={r.avatar} photo={r.photoUrl} size={32} />
        <span className="min-w-0 flex-1 text-sm">
          <b>{r.name}</b> <span className="font-mono text-xs text-gold2">{r.code}</span>
          <span className="block text-xs text-mute">asked {ago(r.createdAt)}{r.amount ? ` for ${fmt(r.amount)}` : ''}{r.context ? ` · ${r.context}` : ''}</span>
        </span>
        <span className="text-right text-xs text-mute">
          {r.status === 'done' ? <Pill tone="ok">Chips added</Pill> : <Pill tone="bad">Declined</Pill>}
          <span className="mt-1 block">{r.handledBy ? `by ${r.handledBy} · ` : ''}{ago(r.handledAt)}</span>
        </span>
        {r.status === 'dismissed' && canEdit && !open && <Button variant="gold" onClick={() => setOpen(true)}>Add chips now</Button>}
      </div>
      {open && (
        <div className="flex flex-wrap items-center gap-2 pl-11">
          <AmountPicker id={`hamt-${r.id}`} value={amount} onChange={setAmount} need={r.amount} />
          <Button variant="gold" disabled={!Number(amount) || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Adding…' : `Add ${fmt(Number(amount) || 0)}`}</Button>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      )}
    </li>
  );
}
