import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './ui';

/** What the admin is asked: a title, an explanation, and the wording of the two buttons. */
export interface Ask { title: string; body?: ReactNode; ok?: string; cancel?: string; danger?: boolean }

let show: ((a: Ask, done: (yes: boolean) => void) => void) | null = null;

/**
 * Our own "Are you sure?" popup, instead of the browser's plain confirm box.
 * Usage: `if (await ask({ title: 'Cancel this game?', ok: 'Yes, cancel', danger: true })) …`
 */
export function ask(a: Ask): Promise<boolean> {
  return new Promise((resolve) => { if (show) show(a, resolve); else resolve(window.confirm(a.title)); });
}

/** Mounted once (in the admin shell); shows the popup that ask() opens. */
export function ConfirmHost() {
  const [cur, setCur] = useState<{ a: Ask; done: (yes: boolean) => void } | null>(null);
  const okBtn = useRef<HTMLButtonElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    show = (a, done) => setCur({ a, done });
    return () => { show = null; };
  }, []);
  useEffect(() => {
    if (!cur) return;
    (cur.a.danger ? cancelBtn : okBtn).current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') answer(false); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const answer = (yes: boolean) => { cur?.done(yes); setCur(null); };
  if (!cur) return null;
  const { a } = cur;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) answer(false); }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby={a.body ? 'ask-body' : undefined}
        className={`flex w-full max-w-[420px] flex-col gap-4 rounded-2xl border bg-panel p-6 shadow-2xl ${a.danger ? 'border-bad/50' : 'border-gold/50'}`}>
        <div className="flex items-center gap-3">
          <div className={`flex h-11 w-11 flex-none items-center justify-center rounded-full ${a.danger ? 'bg-bad/15 text-bad' : 'bg-gold/15 text-gold2'}`} aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              {a.danger ? <><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></> : <><circle cx="12" cy="12" r="9" /><path d="M12 8v4" /><path d="M12 16h.01" /></>}
            </svg>
          </div>
          <h2 id="ask-title" className="m-0 text-lg font-extrabold">{a.title}</h2>
        </div>
        {a.body && <div id="ask-body" className="text-sm text-mute">{a.body}</div>}
        <div className="flex gap-2">
          <Button ref={cancelBtn} className="flex-1" onClick={() => answer(false)}>{a.cancel ?? 'Go back'}</Button>
          <Button ref={okBtn} variant={a.danger ? 'danger' : 'gold'} className={`flex-1 ${a.danger ? '!border-badbg !bg-badbg !text-white' : ''}`} onClick={() => answer(true)}>{a.ok ?? 'Yes'}</Button>
        </div>
      </div>
    </div>
  );
}
