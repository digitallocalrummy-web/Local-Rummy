import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useCanEdit } from '../auth';
import { Avatar, Button, cx, inputCls } from './ui';

interface Topup {
  id: number; amount: number; context: string | null; createdAt: string;
  playerId: string; name: string; code: string; chips: number; color: string; avatar: string | null; photoUrl: string | null; online: boolean;
}

const fmt = (n: number) => n.toLocaleString('en-IN');
const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`;
};

/**
 * Players who tapped TOP UP in the app (not enough chips for a table). Shows a popup on every
 * admin page so the admin can add chips right away; "Later" hides it until the player asks again.
 */
export function TopupAlerts() {
  const canEdit = useCanEdit();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['topups'], queryFn: () => api<{ rows: Topup[] }>('/api/admin/topups'), refetchInterval: 4_000 });
  const rows = q.data?.rows ?? [];
  // "Later": hidden for this browser tab until that request is sent again (its time changes)
  const [later, setLater] = useState<Record<number, string>>({});
  const waiting = rows.filter((r) => later[r.id] !== r.createdAt);
  const cur = waiting[0];
  const [amount, setAmount] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const shownId = useRef<number | null>(null);

  // new request on screen: fill in what they need, and say so in the tab title
  useEffect(() => {
    if (cur && shownId.current !== cur.id) { shownId.current = cur.id; setAmount(String(cur.amount || 500)); setMsg(null); }
    if (!cur) shownId.current = null;
  }, [cur]);
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, '');
    document.title = rows.length ? `(${rows.length}) ${base}` : base;
  }, [rows.length]);

  const done = () => { qc.invalidateQueries({ queryKey: ['topups'] }); qc.invalidateQueries({ queryKey: ['players'] }); qc.invalidateQueries({ queryKey: ['chips'] }); };
  const add = useMutation({
    mutationFn: (r: Topup) => api(`/api/admin/topups/${r.id}/add`, { body: { amount: Number(amount) } }),
    onSuccess: (res: any, r) => { setMsg({ tone: 'ok', text: `Added ${fmt(Number(amount))} chips to ${r.name}. New balance ${fmt(res.chips)}.` }); setTimeout(done, 1200); },
    onError: (e: Error) => setMsg({ tone: 'bad', text: e.message }),
  });
  const decline = useMutation({
    mutationFn: (r: Topup) => api(`/api/admin/topups/${r.id}/dismiss`, { body: {} }),
    onSuccess: done,
    onError: (e: Error) => setMsg({ tone: 'bad', text: e.message }),
  });

  if (!cur) return null;
  const n = Number(amount);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation">
      <div role="alertdialog" aria-modal="true" aria-labelledby="topup-title" aria-describedby="topup-desc"
        className="flex w-full max-w-[440px] flex-col gap-4 rounded-2xl border border-gold/50 bg-panel p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-extrabold tracking-[1.4px] text-gold2 uppercase">Chips top-up request</span>
          {waiting.length > 1 && <span className="rounded-full bg-raised px-2.5 py-0.5 text-xs font-bold text-mute">1 of {waiting.length}</span>}
        </div>
        <div className="flex items-center gap-3">
          <Avatar name={cur.name} color={cur.color} emoji={cur.avatar} photo={cur.photoUrl} size={48} />
          <div className="min-w-0">
            <h2 id="topup-title" className="m-0 text-lg font-extrabold">{cur.name} needs chips</h2>
            <span className="text-xs text-mute"><span className="font-mono text-gold2">{cur.code}</span> · {cur.online ? 'online now' : 'offline'} · asked {ago(cur.createdAt)}</span>
          </div>
        </div>
        <p id="topup-desc" className="m-0 rounded-xl bg-raised p-3 text-sm">
          Has <b>{fmt(cur.chips)}</b> chips{cur.amount ? <> and needs <b className="text-gold2">{fmt(cur.amount)}</b> more</> : ''}.
          {cur.context && <span className="mt-1 block text-xs text-mute">Wants to join: {cur.context}</span>}
        </p>
        {canEdit ? (
          <>
            <div className="flex flex-col gap-2">
              <label htmlFor="topup-amt" className="text-[11px] font-extrabold tracking-[1.4px] text-mute uppercase">Chips to add</label>
              <div className="flex flex-wrap items-center gap-2">
                <input id="topup-amt" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} className={cx(inputCls, '!w-[130px]')} />
                {[...new Set([cur.amount, 500, 1000, 2000].filter((v) => v > 0))].map((v) => (
                  <button key={v} type="button" onClick={() => setAmount(String(v))} aria-pressed={n === v}
                    className={cx('h-9 cursor-pointer rounded-full border px-3 text-xs font-bold', n === v ? 'border-gold/60 bg-gold/15 text-gold2' : 'border-line2 bg-raised text-text')}>{fmt(v)}</button>
                ))}
              </div>
            </div>
<span className="-mt-1 text-xs text-mute">Later hides this popup; the request stays in <b className="text-text">Top-up requests</b> in the menu until you add chips or decline.</span>
            {msg && <p role="status" className={cx('m-0 text-sm font-bold', msg.tone === 'ok' ? 'text-ok' : 'text-bad')}>{msg.text}</p>}
            <div className="flex flex-wrap gap-2">
              <Button variant="gold" className="flex-[2_1_180px]" disabled={!n || add.isPending || add.isSuccess} onClick={() => add.mutate(cur)}>
                {add.isPending ? 'Adding…' : `Add ${n ? fmt(n) : ''} chips`}
              </Button>
              <Button className="flex-[1_1_80px]" title="Hide for now. It stays in Top-up requests." onClick={() => setLater((l) => ({ ...l, [cur.id]: cur.createdAt }))}>Later</Button>
              <Button variant="danger" className="flex-[1_1_80px]" disabled={decline.isPending} onClick={() => decline.mutate(cur)}>Decline</Button>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-sm text-mute">Ask a super admin or moderator to add chips.</p>
            <Button onClick={() => setLater((l) => ({ ...l, [cur.id]: cur.createdAt }))}>OK</Button>
          </div>
        )}
      </div>
    </div>
  );
}
