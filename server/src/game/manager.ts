/**
 * Matchmaking, chip escrow and history for all tables, plus the Socket.io wiring.
 *
 * Socket events (client → server, each with an ack callback `(res: { ok, error?, ... })`):
 *   seat      { mode, players, entry }    find or create a table and sit down
 *   rejoin    {}                          get back to your running table after reconnecting
 *   draw      { from: 'deck' | 'open' }
 *   discard   { cardId }
 *   declare   { cardId }                  throw cardId and show the other 13 cards
 *   drop      {}
 *   leave     {}
 *   chat      { text }
 *   private:create { mode, players, entry }  open a Play with Friends table → { code }
 *   private:join   { code }                  join a friend's table
 *   private:start  { fillAi }                host starts (empty seats get AI, or the table shrinks)
 * Server → client:
 *   table     personal view of the table (hand, seats, open card, turn, result)
 *   event     animation events (dealt, drew, discarded, turn, dropped, declared, ended, chat)
 *   wallet    { chips }
 *   config    public game settings, sent again whenever an admin publishes
 */
import { and, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { photoPath } from '../routes/player';
import { randomInt } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { verifyPlayer } from '../auth';
import { configEvents, getConfig, MODE_IDS, publicConfig, type ModeId } from '../config';
import { db, schema } from '../db';
import { pushToPlayers } from '../push';
import { InsufficientChips, moveChips } from '../wallet';
import { Table, type TableEvent, type TableResult } from './table';

const tables = new Map<string, Table>();
/** playerId → table id */
const playerTable = new Map<string, string>();
let io: Server | null = null;

const room = (t: Table) => `table:${t.id}`;
const playerRoom = (playerId: string) => `player:${playerId}`;

export function liveTables() { return [...tables.values()]; }
export function getTable(id: string) { return tables.get(id); }
export function onlineCount() { return io ? io.of('/').sockets.size : 0; }

const codeStarted = new Set<number>();

const hooks = {
  onChange(t: Table) {
    if (t.codeTableId && t.phase === 'playing' && !codeStarted.has(t.codeTableId)) {
      codeStarted.add(t.codeTableId);
      closeInvites(t);
      db.update(schema.codeTables).set({ status: 'playing', startedAt: new Date() }).where(eq(schema.codeTables.id, t.codeTableId)).catch(() => {});
    }
    if (!io) return;
    // a player who left gets no more updates from this table (they may be at a new one already)
    for (const s of t.humans) if (s.playerId && s.status !== 'left') io.to(playerRoom(s.playerId)).emit('table', t.view(s.idx));
  },
  onEvent(t: Table, e: TableEvent) {
    io?.to(room(t)).emit('event', e);
  },
  onEnd(t: Table, r: TableResult) {
    settle(t, r).catch((err) => console.error('settle failed', t.id, err));
  },
};

async function settle(t: Table, r: TableResult) {
  for (const s of t.seats) if (s.playerId) playerTable.delete(s.playerId);
  const cancelled = r.reason === 'cancelled';
  // pay out: escrow back minus what each loser owes; the winner also collects the pot
  for (const res of r.seats) {
    const seat = t.seats[res.idx];
    if (!seat.playerId) continue;
    const back = cancelled ? seat.escrow : seat.escrow + res.chips;
    try {
      const note = cancelled ? 'Deal cancelled by admin'
        : res.won && r.fee ? `Won ${r.pot} chips, platform fee ${r.fee} (${r.feePercent}%)` : undefined;
      if (back > 0) await moveChips(seat.playerId, back, res.won ? 'win' : 'refund', { tableCode: t.id, note });
      await db.update(schema.players).set({
        gamesPlayed: sql`${schema.players.gamesPlayed} + 1`,
        gamesWon: sql`${schema.players.gamesWon} + ${res.won ? 1 : 0}`,
        xp: sql`${schema.players.xp} + ${res.won ? 30 : 10}`,
        level: sql`1 + (${schema.players.xp} + ${res.won ? 30 : 10}) / 250`,
        lastActiveAt: new Date(),
      }).where(eq(schema.players.id, seat.playerId));
      await pushWallet(seat.playerId);
    } catch (e) { console.error('payout failed', seat.playerId, e); }
  }
  const winner = r.seats.find((s) => s.won);
  const [g] = await db.insert(schema.games).values({
    tableCode: t.id, mode: t.mode, players: t.size, entry: t.entry,
    winnerName: winner?.name ?? null, winnerPlayerId: winner?.playerId ?? null,
    startedAt: new Date(t.startedAt || t.createdAt), endReason: r.reason, pot: r.pot ?? 0, fee: r.fee ?? 0,
    results: r.seats.map(({ melds: _m, ...rest }) => rest),
  }).returning({ id: schema.games.id });
  const humanRows = r.seats.filter((s) => s.playerId).map((s) => ({ gameId: g.id, playerId: s.playerId!, points: s.points, chips: cancelled ? 0 : s.chips, won: s.won }));
  if (humanRows.length) await db.insert(schema.gamePlayers).values(humanRows);
  if (t.codeTableId) await saveCodeReport(t, r, g.id).catch((e) => console.error('code table report failed', e));
  // keep the finished table around briefly so apps can show the result, then forget it
  setTimeout(() => { t.dispose(); tables.delete(t.id); }, 60_000);
}

/** Sends a socket event to every app a player has open. */
export function emitToPlayer(playerId: string, event: string, payload: unknown) {
  io?.to(playerRoom(playerId)).emit(event, payload);
}

async function pushWallet(playerId: string) {
  const p = await db.query.players.findFirst({ where: eq(schema.players.id, playerId), columns: { chips: true } });
  if (p) io?.to(playerRoom(playerId)).emit('wallet', { chips: p.chips });
}

/** Checks shared by quick seating and private tables. */
async function checkSeat(playerId: string, mode: ModeId, size: number, entry: number) {
  const cfg = getConfig();
  if (cfg.maintenance) throw new Error('Local Rummy is under maintenance. Please try again soon.');
  const m = cfg.modes[mode];
  if (!m?.enabled) throw new Error('This game mode is not available right now.');
  if (size < 1 || size > m.maxPlayers) throw new Error(`Choose 1 to ${m.maxPlayers} players.`);
  // entry 0 = free practice table (always allowed); otherwise one of the admin's tiers
  if (size === 1) entry = 0;
  else if (entry !== 0 && !m.entries.includes(entry)) throw new Error('That entry amount is not offered.');
  return { cfg, entry };
}

async function loadPlayer(playerId: string) {
  const existing = playerTable.get(playerId);
  if (existing && tables.get(existing)?.phase !== 'ended') throw new Error('You are already at a table.');
  const p = await db.query.players.findFirst({ where: eq(schema.players.id, playerId) });
  if (!p) throw new Error('Player not found.');
  if (p.status === 'blocked') throw new Error('Your account is blocked. Contact support.');
  return p;
}

/** Takes the entry and sits the player down at `t`. Registers `t` if it is new. */
async function sitDown(p: typeof schema.players.$inferSelect, t: Table, fresh: boolean) {
  const entry = t.entry;
  // the admin's minimum balance to play
  const min = Math.max(t.cfg.minChips ?? 0, entry);
  if (min > 0 && p.chips < min) throw new Error(`You don't have the minimum balance. This table needs ${min.toLocaleString('en-IN')} chips and you have ${p.chips.toLocaleString('en-IN')}.`);
  if (entry > 0) {
    try { await moveChips(p.id, -entry, 'entry', { tableCode: t.id, note: `${t.mode} · ${t.size} players${t.privateCode ? ' · private' : ''}` }); }
    catch (e) { if (e instanceof InsufficientChips) throw new Error(`You don't have the minimum balance. This table needs ${entry.toLocaleString('en-IN')} chips.`); throw e; }
  }
  // the table may have filled up while the chips moved
  if (t.phase !== 'waiting' || t.isFull) {
    if (entry > 0) await moveChips(p.id, entry, 'refund', { tableCode: t.id, note: 'Table filled up' });
    throw new Error('That table just filled up. Please try again.');
  }
  if (fresh) tables.set(t.id, t);
  const initials = p.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'LR';
  playerTable.set(p.id, t.id);
  t.addHuman({ id: p.id, name: p.name, code: initials, color: p.color, avatar: p.avatar, photo: photoPath(p) }, entry);
  if (entry > 0) await pushWallet(p.id);
}

/** Finds an open public table with the same mode, size and entry, or opens a new one. */
async function seat(playerId: string, mode: ModeId, size: number, entryIn: number, avoid?: string) {
  const { cfg, entry } = await checkSeat(playerId, mode, size, entryIn);
  const p = await loadPlayer(playerId);
  // `avoid`: Switch Table never seats you back at the table you just left
  let t = [...tables.values()].find((x) => !x.privateCode && x.phase === 'waiting' && x.mode === mode && x.size === size && x.entry === entry && !x.isFull && x.id !== avoid);
  const fresh = !t;
  if (!t) t = new Table(mode, size, entry, cfg, hooks);
  await sitDown(p, t, fresh);
  // fill the empty seats with bots if no one else turns up soon
  const tt = t;
  if (tt.phase === 'waiting') setTimeout(() => { if (tt.phase === 'waiting') tt.fillWithBots(); }, cfg.botFillSeconds * 1000);
  return t;
}

const PRIVATE_WAIT_MS = 15 * 60_000;

/** Play with Friends: opens a private table and returns it with its 4-digit code. */
async function openPrivate(playerId: string, mode: ModeId, size: number, entryIn: number) {
  if (!getConfig().friendsTables) throw new Error('Private tables are turned off right now.');
  if (size < 2) throw new Error('A table with friends needs at least 2 players.');
  const { cfg, entry } = await checkSeat(playerId, mode, size, entryIn);
  const p = await loadPlayer(playerId);
  const used = new Set([...tables.values()].map((x) => x.privateCode).filter(Boolean));
  let code = '';
  do code = String(randomInt(1000, 10000)); while (used.has(code));
  const t = new Table(mode, size, entry, cfg, hooks);
  t.privateCode = code;
  t.hostId = playerId;
  await sitDown(p, t, true);
  // close a private table nobody started after 15 minutes and give the entries back
  setTimeout(() => {
    if (t.phase !== 'waiting') return;
    for (const s of t.humans) if (s.playerId) leaveWaiting(s.playerId, t).catch(() => {});
  }, PRIVATE_WAIT_MS);
  return t;
}

/** Friend codes are 4 digits; admin codes are 5 letters/digits, typed with or without "LR-". */
export function normaliseCode(codeIn: string) {
  let c = codeIn.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length === 7 && c.startsWith('LR')) c = c.slice(2);
  return c;
}

async function joinPrivate(playerId: string, codeIn: string) {
  const code = normaliseCode(codeIn);
  const t = [...tables.values()].find((x) => x.privateCode === code && x.phase !== 'ended');
  if (!t) throw new Error('No table with that code. Check the code and try again.');
  if (t.phase !== 'waiting') throw new Error('That game has already started.');
  if (t.isFull) throw new Error('That table is full.');
  if (getConfig().maintenance) throw new Error('Local Rummy is under maintenance. Please try again soon.');
  const p = await loadPlayer(playerId);
  if (t.codeTableId) {
    const row = await db.query.codeTables.findFirst({ where: eq(schema.codeTables.id, t.codeTableId) });
    if (!row || row.status !== 'open') throw new Error('This table is closed.');
    if (row.expiresAt.getTime() < Date.now()) throw new Error('This code has expired.');
    if (row.allow.length && !row.allow.includes(p.code)) throw new Error('This table is for invited players only.');
  }
  await sitDown(p, t, false);
  return t;
}

async function leaveWaiting(playerId: string, t: Table) {
  const s = t.removeWaiting(playerId);
  playerTable.delete(playerId);
  if (s?.escrow) { await moveChips(playerId, s.escrow, 'refund', { tableCode: t.id, note: 'Left before the deal' }); await pushWallet(playerId); }
  const left = t.seats.filter((x) => x.kind === 'human');
  if (!left.length && !t.codeTableId) { t.dispose(); tables.delete(t.id); return; }
  // the host left a private table: the next friend becomes host
  if (t.hostId === playerId) t.hostId = left[0].playerId ?? null;
  hooks.onChange(t);
}

type Ack = (res: Record<string, unknown>) => void;
const safeAck = (ack: unknown): Ack => (typeof ack === 'function' ? (ack as Ack) : () => {});

export function attachSockets(server: Server) {
  io = server;

  io.use((socket, next) => {
    const t = verifyPlayer(String(socket.handshake.auth?.token ?? ''));
    if (!t) return next(new Error('unauthorized'));
    socket.data.playerId = t.sub;
    next();
  });

  configEvents.on('change', (c) => io?.emit('config', publicConfig(c)));

  io.on('connection', (socket: Socket) => {
    const playerId: string = socket.data.playerId;
    socket.join(playerRoom(playerId));
    online.set(playerId, (online.get(playerId) ?? 0) + 1);
    socket.emit('config', publicConfig());
    socket.emit('invites', invitesFor(playerId));
    db.update(schema.players).set({ lastActiveAt: new Date() }).where(eq(schema.players.id, playerId)).catch(() => {});

    const current = () => { const id = playerTable.get(playerId); return id ? tables.get(id) : undefined; };
    const mySeat = () => { const t = current(); const s = t?.seatOf(playerId); return t && s ? { t, s } : null; };

    // reconnecting player goes straight back to their table
    const back = mySeat();
    if (back) { socket.join(room(back.t)); back.t.setConnected(playerId, true); }

    socket.on('seat', async (msg: { mode?: string; players?: number; entry?: number; avoid?: string }, ack) => {
      const done = safeAck(ack);
      try {
        const mode = MODE_IDS.includes(msg?.mode as ModeId) ? (msg.mode as ModeId) : null;
        if (!mode) throw new Error('Unknown game mode.');
        const t = await seat(playerId, mode, Math.floor(Number(msg.players)), Math.floor(Number(msg.entry ?? 0)), typeof msg.avoid === 'string' ? msg.avoid.slice(0, 64) : undefined);
        socket.join(room(t));
        hooks.onChange(t);
        done({ ok: true, tableId: t.id });
      } catch (e) { done({ ok: false, error: (e as Error).message }); }
    });

    socket.on('private:create', async (msg: { mode?: string; players?: number; entry?: number }, ack) => {
      const done = safeAck(ack);
      try {
        const mode = MODE_IDS.includes(msg?.mode as ModeId) ? (msg.mode as ModeId) : null;
        if (!mode) throw new Error('Unknown game mode.');
        const t = await openPrivate(playerId, mode, Math.floor(Number(msg.players)), Math.floor(Number(msg.entry ?? 0)));
        socket.join(room(t));
        hooks.onChange(t);
        done({ ok: true, tableId: t.id, code: t.privateCode });
      } catch (e) { done({ ok: false, error: (e as Error).message }); }
    });

    socket.on('private:join', async (msg: { code?: string }, ack) => {
      const done = safeAck(ack);
      try {
        const t = await joinPrivate(playerId, String(msg?.code ?? ''));
        socket.join(room(t));
        hooks.onChange(t);
        done({ ok: true, tableId: t.id });
      } catch (e) { done({ ok: false, error: (e as Error).message }); }
    });

    socket.on('private:start', (msg: { fillAi?: boolean }, ack) => {
      const done = safeAck(ack);
      const t = current();
      if (!t?.privateCode) return done({ ok: false, error: 'You are not at a private table.' });
      if (t.hostId !== playerId) return done({ ok: false, error: 'Only the host can start the game.' });
      const err = t.startNow(!!msg?.fillAi);
      if (!err) hooks.onChange(t);
      done(err ? { ok: false, error: err } : { ok: true });
    });

    socket.on('rejoin', (_m, ack) => {
      const done = safeAck(ack);
      const cur = mySeat();
      if (!cur) return done({ ok: false, error: 'No running table.' });
      socket.join(room(cur.t));
      cur.t.setConnected(playerId, true);
      done({ ok: true, table: cur.t.view(cur.s.idx), rejoinLeftMs: cur.t.rejoinLeftMs(playerId) });
    });

    const act = (name: string, fn: (t: Table, idx: number, msg: any) => string | null) => {
      socket.on(name, (msg, ack) => {
        const done = safeAck(ack);
        const cur = mySeat();
        if (!cur) return done({ ok: false, error: 'You are not at a table.' });
        const err = fn(cur.t, cur.s.idx, msg ?? {});
        done(err ? { ok: false, error: err } : { ok: true });
      });
    };
    act('draw', (t, i, m) => t.draw(i, m.from === 'open' ? 'open' : 'deck'));
    act('discard', (t, i, m) => t.discard(i, String(m.cardId)));
    act('declare', (t, i, m) => t.declare(i, String(m.cardId)));
    act('drop', (t, i) => t.drop(i));
    act('chat', (t, i, m) => { t.chat(i, String(m.text ?? '')); return null; });

    socket.on('leave', async (_m, ack) => {
      const done = safeAck(ack);
      const t = current();
      if (!t) return done({ ok: true });
      // stop this table's events first: leaving can end the game (e.g. 2 players), and the
      // player who left must not get that table's "game over" and results
      socket.leave(room(t));
      if (t.phase === 'waiting') await leaveWaiting(playerId, t);
      else if (t.phase === 'playing') t.removePlayer(playerId);
      if (t.phase !== 'waiting') playerTable.delete(playerId);
      done({ ok: true });
    });

    socket.on('invite:decline', (msg: { id?: number }, ack) => {
      const t = codeTableLive(Number(msg?.id));
      const inv = t?.invitees.find((i) => i.playerId === playerId);
      if (t && inv) { inv.declined = true; hooks.onChange(t); }
      safeAck(ack)({ ok: true });
    });

    socket.on('disconnect', async () => {
      const n = (online.get(playerId) ?? 1) - 1;
      if (n <= 0) online.delete(playerId); else online.set(playerId, n);
      const stillHere = (await io!.in(playerRoom(playerId)).fetchSockets()).length > 0;
      if (stillHere) return;
      const t = current();
      if (!t) return;
      t.setConnected(playerId, false);
      if (t.phase === 'waiting') {
        // hold their seat for the grace period; leave only if they don't come back
        const graceMs = (getConfig().reconnectGraceSeconds ?? 90) * 1000;
        setTimeout(async () => {
          const back = (await io!.in(playerRoom(playerId)).fetchSockets()).length > 0;
          if (!back && t.phase === 'waiting' && t.seatOf(playerId)) await leaveWaiting(playerId, t).catch(() => {});
        }, graceMs);
      }
      else if (t.phase === 'playing') {
        // their turns auto-play meanwhile; past the rejoin window they are out of the game
        const graceMs = (getConfig().reconnectGraceSeconds ?? 90) * 1000;
        setTimeout(async () => {
          const back = (await io!.in(playerRoom(playerId)).fetchSockets()).length > 0;
          const s = t.seatOf(playerId);
          if (back || !s || s.connected || t.phase !== 'playing' || Date.now() - (s.awaySince ?? 0) < graceMs) return;
          t.removePlayer(playerId);
          if (playerTable.get(playerId) === t.id) playerTable.delete(playerId);
        }, graceMs + 500);
      }
    });
  });
}

/**
 * After a restart, running tables are gone. Give back any entry that was never settled
 * (no win or refund for the same player and table).
 */
export async function refundOrphanedEntries() {
  const res = await db.execute(sql`
    select e.player_id, e.table_code, -e.amount as amount from chip_txs e
    where e.type = 'entry' and e.table_code is not null and e.created_at > now() - interval '3 days'
      and not exists (select 1 from chip_txs x where x.player_id = e.player_id and x.table_code = e.table_code and x.type in ('win', 'refund'))`);
  for (const row of res.rows as { player_id: string; table_code: string; amount: number }[]) {
    await moveChips(row.player_id, Number(row.amount), 'refund', { tableCode: row.table_code, note: 'Server restarted during the deal' });
  }
  if (res.rows.length) console.log(`Refunded ${res.rows.length} entries from tables lost in a restart`);
}

/** Admin: stop a table and refund every entry. */
export function cancelTable(id: string): boolean {
  const t = tables.get(id);
  if (!t || t.phase === 'ended') return false;
  if (t.phase === 'waiting') {
    for (const s of t.humans) if (s.playerId) leaveWaiting(s.playerId, t).catch(() => {});
    return true;
  }
  t.cancel();
  return true;
}

/** Admin: skip the current turn of a table (e.g. a stuck player). */
export function skipTurn(id: string): boolean {
  const t = tables.get(id);
  if (!t || t.phase !== 'playing') return false;
  const s = t.seats[t.turn];
  if (!s) return false;
  if (!s.drawn) t.draw(s.idx, 'deck');
  t.discard(s.idx, s.hand[s.hand.length - 1].id);
  return true;
}

/** Admin: message everyone at a table. */
export function messageTable(id: string, text: string): boolean {
  const t = tables.get(id);
  if (!t) return false;
  io?.to(room(t)).emit('event', { type: 'chat', seat: -1, text: text.slice(0, 120) });
  return true;
}

/** Admin blocked a player: drop them from their table and disconnect. */
export function kickPlayer(playerId: string) {
  const id = playerTable.get(playerId);
  const t = id ? tables.get(id) : undefined;
  if (t?.phase === 'playing') { const s = t.seatOf(playerId); if (s) t.drop(s.idx); }
  else if (t?.phase === 'waiting') leaveWaiting(playerId, t).catch(() => {});
  io?.in(playerRoom(playerId)).disconnectSockets(true);
}

// ---------------------------------------------------------------- admin code tables

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const expiryTimers = new Map<number, NodeJS.Timeout>();

export function newTableCode() {
  const used = new Set([...tables.values()].map((x) => x.privateCode));
  let c = '';
  do c = Array.from({ length: 5 }, () => CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]).join(''); while (used.has(c));
  return c;
}

type CodeRow = typeof schema.codeTables.$inferSelect;

/** Opens the live table for a code table row and schedules its expiry. */
export function openCodeTable(row: CodeRow, notify = false): Table {
  const t = new Table(row.mode as ModeId, row.players, row.entry, getConfig(), hooks);
  t.privateCode = row.code;
  t.codeTableId = row.id;
  codeRows.set(row.id, row);
  t.holdStart = !row.autoStart;
  t.jokerMode = row.jokerMode === 'closed' ? 'closed' : 'open';
  // Points: best of N (1–4); Deals: the number of deals (2–6); Pool 101 plays until one player is left
  t.matchOf = row.mode === 'pool' ? 1 : row.mode === 'deals' ? Math.min(6, Math.max(2, row.games ?? 2)) : Math.min(4, Math.max(1, row.games ?? 1));
  if (row.feePercent != null) t.feePercent = row.feePercent;
  t.pointValue = row.mode === 'points' ? row.pointValue ?? null : null;
  tables.set(t.id, t);
  db.update(schema.codeTables).set({ tableCode: t.id }).where(eq(schema.codeTables.id, row.id)).catch(() => {});
  const ms = Math.min(row.expiresAt.getTime() - Date.now(), 2 ** 31 - 1);
  expiryTimers.set(row.id, setTimeout(() => { expireCodeTable(row.id).catch(() => {}); }, Math.max(0, ms)));
  if (row.allow.length) {
    db.query.players.findMany({ where: inArray(schema.players.code, row.allow) }).then((ps) => {
      t.invitees = ps.map((p) => ({ playerId: p.id, code: p.code, name: p.name, avatar: p.avatar, photo: photoPath(p) }));
      if (notify) {
        for (const i of t.invitees) io?.to(playerRoom(i.playerId)).emit('invite', invitePayload(t, row));
        pushInvite(t, row, t.invitees.map((i) => i.playerId));
      }
      hooks.onChange(t);
    }).catch((e) => console.error('invitees failed', e));
  }
  return t;
}

// ---------- invitations

const online = new Map<string, number>();
const codeRows = new Map<number, CodeRow>();

/** Players with the app open right now. */
export function onlinePlayerIds() { return [...online.keys()]; }
export function isOnline(playerId: string) { return online.has(playerId); }
/** Where an online player is: at a table (and which) or in the lobby. */
export function playerWhere(playerId: string) {
  const id = playerTable.get(playerId);
  const t = id ? tables.get(id) : undefined;
  return t && t.phase !== 'ended' ? { tableId: t.id, phase: t.phase, code: t.privateCode, official: t.codeTableId != null, codeTableId: t.codeTableId ?? null, mode: t.mode } : null;
}

function invitePayload(t: Table, row: CodeRow) {
  codeRows.set(row.id, row);
  return {
    id: row.id, code: `LR-${row.code}`, title: row.title, mode: row.mode, players: row.players, entry: row.entry, pointValue: row.pointValue ?? null,
    expiresAt: row.expiresAt, joined: t.humans.map((s) => ({ name: s.name, avatar: s.avatar ?? null, photo: s.photo ?? null })),
  };
}

/** Phone notification for an invitation, so players see it even with the app closed. */
function pushInvite(t: Table, row: CodeRow, playerIds: string[]) {
  const entry = row.pointValue ? `point value ${row.pointValue} · min ${row.entry.toLocaleString('en-IN')} chips` : row.entry ? `${row.entry.toLocaleString('en-IN')} chips entry` : 'free table';
  const games = (row.games ?? 1) > 1 ? ` · best of ${row.games}` : '';
  pushToPlayers(playerIds, row.title ? `You're invited: ${row.title}` : "You're invited to a Local Rummy table",
    `Table LR-${row.code} · ${entry}${games}. Tap to join.`, { kind: 'invite', id: row.id }).catch(() => {});
}

/** Open invitations for a player (sent when their app connects). */
function invitesFor(playerId: string) {
  const out: ReturnType<typeof invitePayload>[] = [];
  for (const t of tables.values()) {
    if (!t.codeTableId || t.phase !== 'waiting' || t.seatOf(playerId)) continue;
    const inv = t.invitees.find((i) => i.playerId === playerId);
    const row = codeRows.get(t.codeTableId);
    if (inv && !inv.declined && row) out.push(invitePayload(t, row));
  }
  return out;
}

/** Tell invited players who haven't joined that the invitation is over. */
function closeInvites(t: Table) {
  for (const i of t.invitees) if (!t.seatOf(i.playerId)) io?.to(playerRoom(i.playerId)).emit('invite:closed', { id: t.codeTableId });
}

/** Admin: send the invitation again to invited players who haven't joined (clears declines). */
export function renotifyCodeTable(id: number): number {
  const t = codeTableLive(id);
  const row = codeRows.get(id);
  if (!t || !row || t.phase !== 'waiting') return 0;
  let n = 0;
  for (const i of t.invitees) {
    if (t.seatOf(i.playerId)) continue;
    i.declined = false;
    io?.to(playerRoom(i.playerId)).emit('invite', invitePayload(t, row));
    n += 1;
  }
  pushInvite(t, row, t.invitees.filter((i) => !t.seatOf(i.playerId)).map((i) => i.playerId));
  hooks.onChange(t);
  return n;
}

export function codeTableLive(id: number) {
  return [...tables.values()].find((x) => x.codeTableId === id);
}

/** Sends a player back to the lobby with a message (removed, cancelled or expired). */
function sendHome(playerId: string, message: string) {
  io?.to(playerRoom(playerId)).emit('removed', { message });
}

async function closeWaiting(t: Table, message: string) {
  closeInvites(t);
  for (const s of [...t.humans]) if (s.playerId) { await leaveWaiting(s.playerId, t).catch(() => {}); sendHome(s.playerId, message); }
  t.dispose(); tables.delete(t.id);
}

async function expireCodeTable(id: number) {
  expiryTimers.delete(id);
  const t = codeTableLive(id);
  if (t && t.phase !== 'waiting') return; // already playing: it finishes normally
  if (t) await closeWaiting(t, 'This table’s code expired before the game started. Your entry was refunded.');
  await db.update(schema.codeTables).set({ status: 'expired', endedAt: new Date() }).where(and(eq(schema.codeTables.id, id), eq(schema.codeTables.status, 'open')));
}

export function startCodeTable(id: number): string | null {
  const t = codeTableLive(id);
  if (!t) return 'This table is not open.';
  const err = t.startNow(false);
  if (!err) hooks.onChange(t);
  return err;
}

export async function removeFromCodeTable(id: number, playerId: string): Promise<string | null> {
  const t = codeTableLive(id);
  if (!t || t.phase !== 'waiting') return 'Players can only be removed before the game starts.';
  if (!t.seatOf(playerId)) return 'That player is not at this table.';
  await leaveWaiting(playerId, t);
  sendHome(playerId, 'The organiser removed you from this table. Your entry was refunded.');
  return null;
}

export async function cancelCodeTable(id: number): Promise<string | null> {
  const row = await db.query.codeTables.findFirst({ where: eq(schema.codeTables.id, id) });
  if (!row || (row.status !== 'open' && row.status !== 'playing' && row.status !== 'scheduled')) return 'This table has already ended.';
  if (row.status === 'scheduled') {
    await db.update(schema.codeTables).set({ status: 'cancelled', endedAt: new Date() }).where(eq(schema.codeTables.id, id));
    pushToPlayers(await allowedIds(row), 'Game cancelled', `The ${istTime(row.startsAt!)} game (${gameLine(row)}) was cancelled by the organiser.`, { kind: 'scheduled' }).catch(() => {});
    return null;
  }
  const t = codeTableLive(id);
  clearTimeout(expiryTimers.get(id)); expiryTimers.delete(id);
  if (t?.phase === 'playing') { t.cancel(); return null; } // settle() writes the report and refunds
  if (t) await closeWaiting(t, 'The organiser cancelled this table. Your entry was refunded.');
  await db.update(schema.codeTables).set({ status: 'cancelled', endedAt: new Date() }).where(eq(schema.codeTables.id, id));
  return null;
}

async function saveCodeReport(t: Table, r: TableResult, gameId: number) {
  const ids = r.seats.map((s) => s.playerId).filter((x): x is string => !!x);
  const ps = ids.length ? await db.query.players.findMany({ where: inArray(schema.players.id, ids), columns: { id: true, code: true } }) : [];
  const codeOf = new Map(ps.map((p) => [p.id, p.code]));
  const started = t.startedAt || t.createdAt;
  const report = {
    gameId,
    reason: r.reason,
    winner: r.seats.find((s) => s.won)?.name ?? null,
    durationSec: Math.round((Date.now() - started) / 1000),
    seats: r.seats.map((s) => ({ name: s.name, playerId: s.playerId ?? null, playerCode: s.playerId ? codeOf.get(s.playerId) ?? null : null, bot: s.kind === 'bot', points: s.points, chips: r.reason === 'cancelled' ? 0 : s.chips, won: s.won, status: s.status })),
  };
  clearTimeout(expiryTimers.get(t.codeTableId!)); expiryTimers.delete(t.codeTableId!);
  codeStarted.delete(t.codeTableId!);
  await db.update(schema.codeTables).set({ status: r.reason === 'cancelled' ? 'cancelled' : 'finished', endedAt: new Date(), report }).where(eq(schema.codeTables.id, t.codeTableId!));
}

// ---------- scheduled games ----------
const modeName = (m: string) => ({ points: 'Points Rummy', pool: 'Pool Rummy', deals: 'Deals Rummy' } as Record<string, string>)[m] ?? 'Rummy';
const istTime = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/** One line about a game for notifications, e.g. "Pool Rummy · entry 500 chips · best of 3". */
export function gameLine(row: CodeRow) {
  return [row.title || modeName(row.mode), row.pointValue ? `point value ${row.pointValue} · min ${row.entry.toLocaleString('en-IN')} chips` : row.entry ? `entry ${row.entry.toLocaleString('en-IN')} chips` : 'free', (row.games ?? 1) > 1 ? `best of ${row.games}` : null].filter(Boolean).join(' · ');
}
async function allowedIds(row: CodeRow) {
  if (!row.allow.length) return [];
  const ps = await db.query.players.findMany({ where: inArray(schema.players.code, row.allow), columns: { id: true } });
  return ps.map((p) => p.id);
}
/** Tells the invited players a game was scheduled (called when the admin creates it). */
export async function notifyScheduled(row: CodeRow) {
  pushToPlayers(await allowedIds(row), `Game scheduled: ${istTime(row.startsAt!)}`, `${gameLine(row)}. We will remind you 10 minutes before.`, { kind: 'scheduled', id: row.id }).catch(() => {});
}

/** After the admin edits a scheduled game: tell new players, removed players, and everyone about a new time or details. */
export async function notifyEdited(before: CodeRow, row: CodeRow) {
  const added = row.allow.filter((c) => !before.allow.includes(c));
  const removed = before.allow.filter((c) => !row.allow.includes(c));
  const ids = async (codes: string[]) => (codes.length ? (await db.query.players.findMany({ where: inArray(schema.players.code, codes), columns: { id: true } })).map((p) => p.id) : []);
  const stay = row.allow.filter((c) => before.allow.includes(c));
  const when = istTime(row.startsAt!);
  const timeMoved = before.startsAt?.getTime() !== row.startsAt?.getTime();
  pushToPlayers(await ids(added), `Game scheduled: ${when}`, `${gameLine(row)}. We will remind you 10 minutes before.`, { kind: 'scheduled', id: row.id }).catch(() => {});
  pushToPlayers(await ids(removed), 'Game cancelled', `You are no longer in the ${istTime(before.startsAt!)} game.`, { kind: 'scheduled' }).catch(() => {});
  pushToPlayers(await ids(stay), timeMoved ? `Game moved to ${when}` : 'Game details changed', `${gameLine(row)} · ${when}.`, { kind: 'scheduled', id: row.id }).catch(() => {});
}

let scheduler: ReturnType<typeof setInterval> | null = null;
/** Every 20 s: send 10-minute reminders, and open scheduled games whose time has come. Survives restarts (it reads the database). */
export function startScheduler() {
  if (scheduler) return;
  const tick = async () => {
    const now = new Date();
    // reminders
    const soon = await db.query.codeTables.findMany({
      where: and(eq(schema.codeTables.status, 'scheduled'), isNull(schema.codeTables.remindedAt), lte(schema.codeTables.startsAt, new Date(now.getTime() + 10 * 60_000)), gt(schema.codeTables.startsAt, now)),
    });
    for (const row of soon) {
      const [claimed] = await db.update(schema.codeTables).set({ remindedAt: now }).where(and(eq(schema.codeTables.id, row.id), isNull(schema.codeTables.remindedAt))).returning({ id: schema.codeTables.id });
      if (!claimed) continue;
      const mins = Math.max(1, Math.round((row.startsAt!.getTime() - now.getTime()) / 60_000));
      pushToPlayers(await allowedIds(row), `Your game starts in ${mins} min`, `${gameLine(row)}. Tap to open Local Rummy.`, { kind: 'scheduled', id: row.id }).catch(() => {});
    }
    // open the ones that are due
    const due = await db.query.codeTables.findMany({ where: and(eq(schema.codeTables.status, 'scheduled'), lte(schema.codeTables.startsAt, now)) });
    for (const row of due) {
      const [opened] = await db.update(schema.codeTables).set({ status: 'open' }).where(and(eq(schema.codeTables.id, row.id), eq(schema.codeTables.status, 'scheduled'))).returning();
      if (!opened) continue;
      if (opened.expiresAt.getTime() <= Date.now()) { await db.update(schema.codeTables).set({ status: 'expired', endedAt: new Date() }).where(eq(schema.codeTables.id, row.id)); continue; }
      openCodeTable(opened, true); // in-app invitation + "You're invited" notification
      pushToPlayers(await allowedIds(opened), 'Your game is open now', `${gameLine(opened)}. Tap to join the table.`, { kind: 'invite', id: opened.id }).catch(() => {});
    }
  };
  scheduler = setInterval(() => { tick().catch((e) => console.error('scheduler', e)); }, 20_000);
  tick().catch((e) => console.error('scheduler', e));
}

/** Upcoming scheduled games a player is invited to (for the app's home screen). */
export async function upcomingFor(playerCode: string) {
  const rows = await db.query.codeTables.findMany({
    where: and(eq(schema.codeTables.status, 'scheduled'), sql`${schema.codeTables.allow} @> ${JSON.stringify([playerCode])}::jsonb`),
    orderBy: (c, { asc: a }) => [a(c.startsAt)], limit: 5,
  });
  return rows.map((r) => ({ id: r.id, title: r.title, mode: r.mode, players: r.players, entry: r.entry, pointValue: r.pointValue ?? null, games: r.games, startsAt: r.startsAt }));
}

/** On start-up: reopen code tables still waiting for players; close the rest. */
export async function restoreCodeTables() {
  const rows = await db.query.codeTables.findMany({ where: inArray(schema.codeTables.status, ['open', 'playing']) });
  for (const row of rows) {
    if (row.status === 'playing') {
      await db.update(schema.codeTables).set({ status: 'cancelled', endedAt: new Date(), report: { reason: 'restart', note: 'The server restarted during the game. Entries were refunded.' } }).where(eq(schema.codeTables.id, row.id));
    } else if (row.expiresAt.getTime() <= Date.now()) {
      await db.update(schema.codeTables).set({ status: 'expired', endedAt: new Date() }).where(eq(schema.codeTables.id, row.id));
    } else openCodeTable(row);
  }
}

export { pushWallet };
