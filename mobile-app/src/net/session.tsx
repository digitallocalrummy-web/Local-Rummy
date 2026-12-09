/**
 * Connection to the Local Rummy server: guest sign-in, wallet, game settings, banners and the live table.
 * Everything the screens show about chips, modes and games comes from here.
 */
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import type { Card } from '../types';
import { registerForPush } from './push';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
export const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0';

export type ModeId = 'points' | 'pool' | 'deals';
export interface ModeConfig { enabled: boolean; maxPlayers: number; entries: number[] }
export interface PublicConfig {
  modes: Record<ModeId, ModeConfig>;
  turnSeconds: number; quickChat: boolean; maintenance: boolean; minAppVersion: string; friendsTables?: boolean;
  bonus: { day1: number; multipliers: number[] };
  /** Free refill amount for players out of chips; 0 = off (chips only come from the admin). */
  refill?: number;
}
export interface Me {
  id: string; code: string; name: string; color: string; chips: number; level: number;
  gamesPlayed: number; gamesWon: number; bonus: { available: boolean; day: number; amount: number };
  /** Emoji avatar; photoUrl (a server path) wins when set. */
  avatar: string | null; photoUrl: string | null;
  /** False until the player has finished the first-time profile screen. */
  profileDone: boolean;
}

/** Profile changes: a photo is a base64 JPEG (already resized). */
export interface ProfilePatch { name?: string; avatar?: string; photo?: string; removePhoto?: boolean; profileDone?: boolean }

/** Full URL for a photo path from the server, or null. */
export const photoUri = (path: string | null | undefined) => (path ? `${API_URL}${path}` : null);
/** An admin invitation to a code table. */
export interface Invite {
  id: number; code: string; title: string | null; mode: ModeId; players: number; entry: number; expiresAt: string;
  /** Points tables with a point value: chips per point (entry = 80 x this). */
  pointValue?: number | null;
  joined: { name: string; avatar: string | null; photo: string | null }[];
}
/** A game the organiser scheduled for this player (opens at startsAt). */
export interface Upcoming { id: number; title: string | null; mode: ModeId; players: number; entry: number; pointValue?: number | null; games: number; startsAt: string }
export interface Banner { id: number; title: string; subtitle: string; color: string; target: string }

export interface SeatView {
  idx: number; name: string; code: string; color: string; avatar?: string | null; photo?: string | null; isBot: boolean; cards: number;
  status: 'playing' | 'dropped' | 'invalid' | 'left' | 'out'; lastThrown: Card | null; connected: boolean;
  /** While disconnected: until when their seat is held (ms). */
  reconnectUntil?: number | null;
}
export interface SeatResult { idx: number; name: string; code: string; color: string; avatar?: string | null; photo?: string | null; kind: 'human' | 'bot'; points: number; chips: number; won: boolean; status: string; melds?: Card[][];
  /** The player's whole hand at the end, grouped: melds, then leftover cards (type 'none'). */
  groups?: { type: 'pure' | 'impure' | 'set' | 'none'; cards: Card[] }[] }
export interface TableResult { winnerIdx: number | null; reason: string; seats: SeatResult[]; wild?: Card | null; match?: { kind?: 'best' | 'pool' | 'deals'; of: number; played: number; wins: number[]; points?: number[]; limit?: number; out?: boolean[]; chips?: number[] };
  /** What the losers paid in total and the platform fee kept from it (the winner gets pot - fee). */
  pot?: number; fee?: number; feePercent?: number }
export interface TableView {
  id: string; mode: ModeId; size: number; entry: number; phase: 'waiting' | 'playing' | 'ended'; you: number;
  /** Points tables with a point value: chips per point; the entry is the min balance (80 x this). */
  pointValue?: number | null;
  /** Play with Friends: the code to share, and which seat is the host (-1 for public tables). */
  privateCode: string | null; host: number;
  invitees?: { name: string; avatar: string | null; photo: string | null; joined: boolean; declined: boolean }[];
  /** Admin code table: shown as an official table; autoStart false = the organiser presses Start. */
  official?: boolean; autoStart?: boolean;
  /** Toss before the deal: one card each; turnOrder = seats from highest card to lowest. */
  toss?: { idx: number; card: Card }[] | null; turnOrder?: number[];
  /** Best of N: game number, games won / total points per seat, and the last game while the next one starts. */
  /** Several deals: kind 'best' (best of N), 'pool' (Pool 101: points towards 101, of = 0) or 'deals' (fixed deals, match chips). */
  match?: { kind?: 'best' | 'pool' | 'deals'; deal: number; of: number; wins: number[]; points: number[]; limit?: number; out?: boolean[]; chips?: number[]; between: boolean; last: { deal: number; winnerIdx: number | null; winnerName: string | null; knocked?: number[] } | null } | null;
  hand: Card[]; canDraw: boolean; canDiscard: boolean; seats: SeatView[];
  open: { card: Card; by: number } | null; recent: { card: Card; by: number }[]; deckCount: number;
  wild: Card | null; wildRank: string | null;
  /** Closed joker: the wild card stays hidden (wild = null) until you make a pure sequence. */
  jokerMode?: 'open' | 'closed'; jokerLocked?: boolean;
  turn: number; deadline: number | null; result: TableResult | null;
}
export type TableEvent =
  | { type: 'dealt' } | { type: 'wild'; card: Card } | { type: 'turn'; seat: number; deadline: number | null }
  | { type: 'drew'; seat: number; from: 'deck' | 'open'; card?: Card } | { type: 'discarded'; seat: number; card: Card }
  | { type: 'dropped'; seat: number; points: number } | { type: 'declared'; seat: number; valid: boolean; reason?: string }
  | { type: 'timeout'; seat: number } | { type: 'chat'; seat: number; text: string } | { type: 'ended'; result: TableResult };

type Ack = { ok: boolean; error?: string; [k: string]: unknown };
type Status = 'starting' | 'ready' | 'offline' | 'blocked';

interface SessionValue {
  status: Status;
  error: string | null;
  me: Me | null;
  config: PublicConfig | null;
  banners: Banner[];
  connected: boolean;
  table: TableView | null;
  /** Why we were sent away from a table (removed, cancelled, expired), until the next table. */
  notice: string | null;
  /** Open invitations from the admin, newest first. */
  invites: Invite[];
  joinInvite: (inv: Invite) => Promise<Ack>;
  declineInvite: (inv: Invite) => void;
  /** The last finished deal, kept for the result screen. */
  lastResult: { result: TableResult; table: TableView } | null;
  /** After the app restarts mid-game: until when (local ms) the player can still get back in. */
  rejoinUntil: number | null;
  /** The player's chip top-up request to the admin: 'sent' while waiting, then 'done' or 'dismissed'. */
  topup: 'idle' | 'sent' | 'done' | 'dismissed';
  requestTopup: (amount: number, context?: string) => Promise<void>;
  /** When the open top-up request was last sent (local ms), for the "Remind organiser" button. */
  topupAt: number | null;
  /** The admin's answer to a top-up request, shown as an alert until the player closes it. */
  topupResult: { status: 'done' | 'dismissed'; amount: number; chips: number } | null;
  /** Scheduled games this player is invited to, soonest first. */
  upcoming: Upcoming[];
  clearTopupResult: () => void;
  retry: () => void;
  refreshMe: () => Promise<void>;
  claimBonus: () => Promise<{ amount: number; chips: number }>;
  refill: () => Promise<{ amount: number; chips: number }>;
  rename: (name: string) => Promise<void>;
  /** Save name / emoji / photo. Resolves with an error message, or null when saved. */
  saveProfile: (patch: ProfilePatch) => Promise<string | null>;
  /** `avoid`: a table id not to be seated at again (Switch Table). */
  seat: (mode: ModeId, players: number, entry: number, avoid?: string) => Promise<Ack>;
  createPrivate: (mode: ModeId, players: number, entry: number) => Promise<Ack>;
  joinPrivate: (code: string) => Promise<Ack>;
  startPrivate: (fillAi: boolean) => Promise<Ack>;
  draw: (from: 'deck' | 'open') => Promise<Ack>;
  discard: (cardId: string) => Promise<Ack>;
  declare: (cardId: string) => Promise<Ack>;
  drop: () => Promise<Ack>;
  /** Ask the server for the table again (the refresh button). */
  refresh: () => Promise<void>;
  leave: () => Promise<Ack>;
  chat: (text: string) => Promise<Ack>;
  onEvent: (fn: (e: TableEvent) => void) => () => void;
  sendTicket: (t: { subject: string; body: string; kind?: 'ticket' | 'report'; tableCode?: string }) => Promise<void>;
  tickets: () => Promise<any[]>;
}

const Ctx = createContext<SessionValue | null>(null);
const TOKEN_KEY = 'lr_token';
const DEVICE_KEY = 'lr_device';

async function store(key: string, value?: string | null) {
  if (Platform.OS === 'web') {
    try { if (value === undefined) return localStorage.getItem(key); if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* ignore */ }
    return null;
  }
  if (value === undefined) return SecureStore.getItemAsync(key);
  if (value === null) await SecureStore.deleteItemAsync(key); else await SecureStore.setItemAsync(key, value);
  return null;
}

const newDeviceId = () => 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

export class ApiError extends Error { constructor(msg: string, readonly status: number) { super(msg); } }

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('starting');
  const [error, setError] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [banners, setBanners] = useState<Banner[]>([]);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [table, setTable] = useState<TableView | null>(null);
  const [lastResult, setLastResult] = useState<SessionValue['lastResult']>(null);
  const [rejoinUntil, setRejoinUntil] = useState<number | null>(null);
  const [topup, setTopup] = useState<SessionValue['topup']>('idle');
  const [topupAt, setTopupAt] = useState<number | null>(null);
  const [topupResult, setTopupResult] = useState<SessionValue['topupResult']>(null);
  const [upcoming, setUpcoming] = useState<Upcoming[]>([]);
  const token = useRef<string | null>(null);
  const socket = useRef<Socket | null>(null);
  const listeners = useRef(new Set<(e: TableEvent) => void>());
  const tableRef = useRef<TableView | null>(null);
  const [attempt, setAttempt] = useState(0);

  const call = useCallback(async <T,>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
    const res = await fetch(API_URL + path, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', ...(token.current ? { authorization: `Bearer ${token.current}` } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(json.error ?? 'Could not reach Local Rummy.', res.status);
    return json as T;
  }, []);

  // sign in, then open the live connection
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setStatus('starting'); setError(null);
        let deviceId = await store(DEVICE_KEY);
        if (!deviceId) { deviceId = newDeviceId(); await store(DEVICE_KEY, deviceId); }
        const auth = await call<{ token: string; player: Me }>('/api/auth/guest', {
          body: { deviceId, device: `${Platform.OS} ${Platform.Version}`.slice(0, 80), appVersion: APP_VERSION },
        });
        if (cancelled) return;
        token.current = auth.token;
        await store(TOKEN_KEY, auth.token);
        setMe(auth.player);
        const [cfg, ban] = await Promise.all([call<PublicConfig>('/api/config'), call<Banner[]>('/api/banners').catch(() => [])]);
        if (cancelled) return;
        setConfig(cfg); setBanners(ban);

        const s = io(API_URL, { auth: { token: auth.token }, transports: ['websocket'], reconnectionDelayMax: 5000 });
        socket.current = s;
        s.on('connect', () => {
          setConnected(true);
          // back to a running table after a dropped connection
          s.emit('rejoin', {}, (r: Ack & { table?: TableView; rejoinLeftMs?: number }) => {
            if (r.ok && r.table) { tableRef.current = r.table; setTable(r.table); setRejoinUntil(Date.now() + (r.rejoinLeftMs ?? 90_000)); }
          });
        });
        s.on('disconnect', () => setConnected(false));
        s.on('connect_error', () => setConnected(false));
        s.on('config', (c: PublicConfig) => setConfig(c));
        s.on('wallet', (w: { chips: number }) => setMe((m) => (m ? { ...m, chips: w.chips } : m)));
        s.on('topup', (t: { status: 'done' | 'dismissed'; chips?: number; amount?: number }) => {
          setTopup(t.status);
          if (t.chips != null) setMe((m) => (m ? { ...m, chips: t.chips! } : m));
          setTopupResult({ status: t.status, amount: t.amount ?? 0, chips: t.chips ?? 0 });
        });
        s.on('table', (v: TableView) => {
          // a late update from a table you already left: ignore it (older servers still send these)
          if (v.seats[v.you]?.status === 'left') { if (tableRef.current?.id === v.id) { tableRef.current = null; setTable(null); } return; }
          tableRef.current = v; setTable(v); setNotice(null);
        });
        // the organiser removed us, or cancelled / expired the table before it started
        s.on('removed', (m: { message: string }) => { tableRef.current = null; setTable(null); setNotice(m.message); });
        s.on('invites', (list: Invite[]) => setInvites(list));
        s.on('invite', (inv: Invite) => setInvites((l) => [inv, ...l.filter((x) => x.id !== inv.id)]));
        s.on('invite:closed', (m: { id: number }) => setInvites((l) => l.filter((x) => x.id !== m.id)));
        s.on('event', (e: TableEvent) => {
          if (e.type === 'ended' && tableRef.current) setLastResult({ result: e.result, table: tableRef.current });
          listeners.current.forEach((fn) => fn(e));
        });
        setStatus('ready');
      } catch (e) {
        if (cancelled) return;
        const err = e as ApiError;
        setStatus(err.status === 403 ? 'blocked' : 'offline');
        setError(err.message || 'Could not reach Local Rummy.');
      }
    })();
    return () => { cancelled = true; socket.current?.removeAllListeners(); socket.current?.close(); socket.current = null; };
  }, [call, attempt]);

  const emit = useCallback((ev: string, data: object = {}) => new Promise<Ack>((resolve) => {
    const s = socket.current;
    if (!s?.connected) { resolve({ ok: false, error: 'No connection. Check your internet.' }); return; }
    const t = setTimeout(() => resolve({ ok: false, error: 'The server did not answer. Try again.' }), 8000);
    s.emit(ev, data, (r: Ack) => { clearTimeout(t); resolve(r); });
  }), []);

  const refreshMe = useCallback(async () => { setMe(await call<Me>('/api/me')); }, [call]);

  const meId = me?.id ?? null, profileDone = !!me?.profileDone;
  // a top-up request still open from before (e.g. the app was restarted): show "Requesting chips…" again
  useEffect(() => {
    if (!meId || !profileDone) return;
    call<{ pending: boolean; at: string | null }>('/api/me/topup').then((r) => {
      if (r.pending) { setTopup('sent'); setTopupAt(r.at ? new Date(r.at).getTime() : Date.now()); }
    }).catch(() => {});
  }, [meId, profileDone, call]);

  // scheduled games: refresh every minute and whenever an invitation arrives (a scheduled game opening sends one)
  const inviteCount = invites.length;
  useEffect(() => {
    if (!meId || !profileDone) return;
    let alive = true;
    const load = () => call<{ games: Upcoming[] }>('/api/me/upcoming').then((r) => { if (alive) setUpcoming(r.games); }).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [meId, profileDone, inviteCount, call]);

  // phone notifications (invitations, admin messages): register once per account after setup
  const pushFor = useRef<string | null>(null);
  useEffect(() => {
    if (!meId || !profileDone || pushFor.current === meId) return;
    pushFor.current = meId;
    registerForPush().then((token) => { if (token) call('/api/me', { method: 'PATCH', body: { pushToken: token } }).catch(() => {}); });
  }, [meId, profileDone, call]);

  const value = useMemo<SessionValue>(() => ({
    status, error, me, config, banners, connected, table, notice, invites, lastResult, rejoinUntil, topup, topupAt, topupResult, upcoming,
    retry: () => setAttempt((a) => a + 1),
    refreshMe,
    claimBonus: async () => {
      const r = await call<{ amount: number; chips: number }>('/api/me/bonus', { body: {} });
      await refreshMe();
      return r;
    },
    clearTopupResult: () => setTopupResult(null),
    requestTopup: async (amount: number, context?: string) => {
      await call('/api/me/topup', { body: { amount: Math.max(0, Math.round(amount)), context } });
      setTopup('sent');
      setTopupAt(Date.now());
    },
    refill: async () => {
      const r = await call<{ amount: number; chips: number }>('/api/me/refill', { body: {} });
      await refreshMe();
      return r;
    },
    rename: async (name: string) => { setMe(await call<Me>('/api/me', { method: 'PATCH', body: { name } })); },
    saveProfile: async (patch) => {
      try { setMe(await call<Me>('/api/me', { method: 'PATCH', body: patch })); return null; }
      catch (e) { return (e as Error).message || 'Could not save your profile.'; }
    },
    seat: async (mode, players, entry, avoid) => {
      setTable(null); tableRef.current = null; setLastResult(null);
      return emit('seat', { mode, players, entry, ...(avoid ? { avoid } : {}) });
    },
    createPrivate: async (mode, players, entry) => {
      setTable(null); tableRef.current = null; setLastResult(null);
      return emit('private:create', { mode, players, entry });
    },
    joinPrivate: async (code) => {
      setTable(null); tableRef.current = null; setLastResult(null);
      const r = await emit('private:join', { code });
      if (r.ok) setTopup('idle');
      return r;
    },
    joinInvite: async (inv) => {
      setTable(null); tableRef.current = null; setLastResult(null);
      const r = await emit('private:join', { code: inv.code });
      // keep the invitation when joining failed (e.g. not enough chips: the player can TOP UP and try again)
      if (r.ok) { setInvites((l) => l.filter((x) => x.id !== inv.id)); setTopup('idle'); }
      return r;
    },
    declineInvite: (inv) => {
      setInvites((l) => l.filter((x) => x.id !== inv.id));
      emit('invite:decline', { id: inv.id }).catch(() => {});
    },
    startPrivate: (fillAi) => emit('private:start', { fillAi }),
    draw: (from) => emit('draw', { from }),
    discard: (cardId) => emit('discard', { cardId }),
    declare: (cardId) => emit('declare', { cardId }),
    drop: () => emit('drop'),
    refresh: async () => {
      const r = (await emit('rejoin', {})) as Ack & { table?: TableView };
      if (r.ok && r.table) { tableRef.current = r.table; setTable(r.table); }
    },
    leave: async () => { const r = await emit('leave'); setTable(null); tableRef.current = null; return r; },
    chat: (text) => emit('chat', { text }),
    onEvent: (fn) => { listeners.current.add(fn); return () => { listeners.current.delete(fn); }; },
    sendTicket: async (t) => { await call('/api/tickets', { body: t }); },
    tickets: () => call<any[]>('/api/tickets'),
  }), [status, error, me, config, banners, connected, table, notice, invites, lastResult, rejoinUntil, topup, topupAt, topupResult, upcoming, call, emit, refreshMe]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useSession must be used inside SessionProvider');
  return c;
}

/** True when this app is older than the minimum version the admin set. */
export function needsUpdate(min: string | undefined) {
  if (!min) return false;
  const a = APP_VERSION.split('.').map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) > (b[i] ?? 0)) return false; if ((a[i] ?? 0) < (b[i] ?? 0)) return true; }
  return false;
}

export const initialsOf = (name: string) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'LR';
