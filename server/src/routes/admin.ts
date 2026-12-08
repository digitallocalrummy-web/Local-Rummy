/** Routes the admin panel calls. Everything here needs an admin token. */
import bcrypt from 'bcryptjs';
import { and, asc, count, desc, eq, gte, ilike, inArray, lt, or, sql, sum } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, signAdmin } from '../auth';
import { configSchema, fixModes, getConfig, getConfigMeta, saveConfig } from '../config';
import { db, schema } from '../db';
import { photoPath } from './player';
import { cancelCodeTable, cancelTable, codeTableLive, emitToPlayer, notifyEdited, notifyScheduled, isOnline, kickPlayer, liveTables, messageTable, newTableCode, onlineCount, onlinePlayerIds, openCodeTable, playerWhere, pushWallet, removeFromCodeTable, renotifyCodeTable, skipTurn, startCodeTable } from '../game/manager';
import { pushToPlayers, sendPush } from '../push';
import { InsufficientChips, moveChips } from '../wallet';
import { bonusState, istDay } from './player';

const P = schema.players;
const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const startOfIstDay = (d = new Date()) => new Date(`${istDay(d)}T00:00:00+05:30`);

const playerRow = (p: typeof P.$inferSelect) => ({
  id: p.id, code: p.code, name: p.name, color: p.color, avatar: p.avatar, photoUrl: photoPath(p), chips: p.chips, level: p.level, status: p.status,
  gamesPlayed: p.gamesPlayed, gamesWon: p.gamesWon, winRate: p.gamesPlayed ? Math.round((p.gamesWon / p.gamesPlayed) * 100) : 0,
  phone: p.phone, device: p.device, appVersion: p.appVersion, createdAt: p.createdAt, lastActiveAt: p.lastActiveAt,
  isNew: p.createdAt > dayAgo(7),
});

export async function adminRoutes(app: FastifyInstance) {
  app.post('/api/admin/login', async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Enter your email and password.' });
    const a = await db.query.admins.findFirst({ where: eq(schema.admins.email, body.data.email.toLowerCase()) });
    if (!a || !(await bcrypt.compare(body.data.password, a.passwordHash))) return reply.code(401).send({ error: 'Wrong email or password.' });
    return { token: signAdmin({ sub: a.id, role: a.role, name: a.name }), admin: { id: a.id, name: a.name, email: a.email, role: a.role } };
  });

  app.register(async (r) => {
    r.addHook('preHandler', requireAdmin());
    const canEdit = { preHandler: requireAdmin('moderator') };
    const superOnly = { preHandler: requireAdmin('super') };

    r.get('/api/admin/me', async (req) => req.admin);

    // ---------- overview ----------
    r.get('/api/admin/overview', async () => {
      const today = startOfIstDay();
      const yesterday = startOfIstDay(dayAgo(1));
      const [[dau], [dauY], [signups], [signupsY], [gamesToday], [gamesY]] = await Promise.all([
        db.select({ n: count() }).from(P).where(gte(P.lastActiveAt, today)),
        db.select({ n: count() }).from(P).where(and(gte(P.lastActiveAt, yesterday), lt(P.lastActiveAt, today))),
        db.select({ n: count() }).from(P).where(gte(P.createdAt, today)),
        db.select({ n: count() }).from(P).where(and(gte(P.createdAt, yesterday), lt(P.createdAt, today))),
        db.select({ n: count() }).from(schema.games).where(gte(schema.games.endedAt, today)),
        db.select({ n: count() }).from(schema.games).where(and(gte(schema.games.endedAt, yesterday), lt(schema.games.endedAt, today))),
      ]);
      const series = await db.execute(sql`
        select to_char(d, 'YYYY-MM-DD') as day,
          (select count(distinct gp.player_id) from game_players gp join games g on g.id = gp.game_id
             where (g.ended_at at time zone 'Asia/Kolkata')::date = d)::int as players
        from generate_series((now() at time zone 'Asia/Kolkata')::date - 13, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d`);
      const modes = await db.select({ mode: schema.games.mode, n: count(), avgPlayers: sql<number>`avg(${schema.games.players})::float`, avgSecs: sql<number>`avg(extract(epoch from ${schema.games.endedAt} - ${schema.games.startedAt}))::float` })
        .from(schema.games).where(gte(schema.games.endedAt, today)).groupBy(schema.games.mode);
      const [reports] = await db.select({ n: count() }).from(schema.tickets).where(and(eq(schema.tickets.kind, 'report'), eq(schema.tickets.status, 'open')));
      const [openTickets] = await db.select({ n: count() }).from(schema.tickets).where(and(eq(schema.tickets.kind, 'ticket'), eq(schema.tickets.status, 'open')));
      const [urgent] = await db.select({ n: count() }).from(schema.tickets).where(and(eq(schema.tickets.status, 'open'), eq(schema.tickets.urgent, true)));
      const activity = await db.select({ tx: schema.chipTxs, name: P.name, color: P.color }).from(schema.chipTxs).innerJoin(P, eq(P.id, schema.chipTxs.playerId)).orderBy(desc(schema.chipTxs.createdAt)).limit(6);
      const tables = liveTables().map((t) => t.adminView());
      return {
        online: onlineCount(),
        dau: dau.n, dauYesterday: dauY.n, signups: signups.n, signupsYesterday: signupsY.n, gamesToday: gamesToday.n, gamesYesterday: gamesY.n,
        series: series.rows, modes,
        tables: { running: tables.filter((t) => t.phase !== 'ended').length, stuck: tables.filter((t) => t.status === 'stuck').length, top: tables.slice(0, 6) },
        alerts: { reports: reports.n, tickets: openTickets.n, urgent: urgent.n },
        activity: activity.map((a) => ({ name: a.name, color: a.color, type: a.tx.type, amount: a.tx.amount, at: a.tx.createdAt, table: a.tx.tableCode })),
      };
    });

    // ---------- players ----------
    r.get('/api/admin/players', async (req) => {
      const q = z.object({ filter: z.enum(['all', 'active', 'new', 'blocked']).default('all'), q: z.string().optional(), page: z.coerce.number().int().min(1).default(1) }).parse(req.query);
      const where = and(
        q.filter === 'blocked' ? eq(P.status, 'blocked') : q.filter === 'active' ? eq(P.status, 'active') : undefined,
        q.filter === 'new' ? gte(P.createdAt, dayAgo(7)) : undefined,
        q.q ? or(ilike(P.name, `%${q.q}%`), ilike(P.code, `%${q.q}%`), ilike(P.phone, `%${q.q}%`)) : undefined,
      );
      const [rows, [total], [all]] = await Promise.all([
        db.select().from(P).where(where).orderBy(desc(P.lastActiveAt)).limit(25).offset((q.page - 1) * 25),
        db.select({ n: count() }).from(P).where(where),
        db.select({ n: count() }).from(P),
      ]);
      return { rows: rows.map(playerRow), total: total.n, registered: all.n, online: onlineCount(), page: q.page, pageSize: 25 };
    });

    r.get('/api/admin/players/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      const p = await db.query.players.findFirst({ where: eq(P.id, id) });
      if (!p) return reply.code(404).send({ error: 'Player not found.' });
      const games = await db.select({ g: schema.games, me: schema.gamePlayers }).from(schema.gamePlayers)
        .innerJoin(schema.games, eq(schema.games.id, schema.gamePlayers.gameId)).where(eq(schema.gamePlayers.playerId, id))
        .orderBy(desc(schema.games.endedAt)).limit(5);
      const fav = await db.select({ mode: schema.games.mode, n: count() }).from(schema.gamePlayers)
        .innerJoin(schema.games, eq(schema.games.id, schema.gamePlayers.gameId)).where(eq(schema.gamePlayers.playerId, id))
        .groupBy(schema.games.mode).orderBy(desc(count())).limit(1);
      return {
        ...playerRow(p), favouriteMode: fav[0]?.mode ?? null, bonus: bonusState(p),
        recentGames: games.map((x) => ({ mode: x.g.mode, players: x.g.players, chips: x.me.chips, won: x.me.won, at: x.g.endedAt })),
      };
    });

    r.post('/api/admin/players/:id/block', canEdit, async (req, reply) => {
      const { id } = req.params as { id: string };
      const { blocked } = z.object({ blocked: z.boolean() }).parse(req.body);
      const [p] = await db.update(P).set({ status: blocked ? 'blocked' : 'active' }).where(eq(P.id, id)).returning();
      if (!p) return reply.code(404).send({ error: 'Player not found.' });
      if (blocked) kickPlayer(id);
      return playerRow(p);
    });

    // Delete a player and everything that is theirs (super admin only). Not while they are at a table.
    r.post('/api/admin/players/:id/delete', superOnly, async (req, reply) => {
      const { id } = req.params as { id: string };
      const p = await db.query.players.findFirst({ where: eq(P.id, id) });
      if (!p) return reply.code(404).send({ error: 'Player not found.' });
      const at = playerWhere(id);
      if (at && at.phase === 'playing') return reply.code(409).send({ error: 'This player is in a game right now. Wait for it to end, or cancel that table first.' });
      kickPlayer(id); // leaves a waiting table (entry refunded) and closes the app's connection
      await db.transaction(async (tx) => {
        const own = await tx.select({ id: schema.tickets.id }).from(schema.tickets).where(eq(schema.tickets.playerId, id));
        if (own.length) await tx.delete(schema.ticketMessages).where(inArray(schema.ticketMessages.ticketId, own.map((t) => t.id)));
        await tx.delete(schema.tickets).where(eq(schema.tickets.playerId, id));
        await tx.update(schema.tickets).set({ againstPlayerId: null }).where(eq(schema.tickets.againstPlayerId, id));
        await tx.update(schema.games).set({ winnerPlayerId: null }).where(eq(schema.games.winnerPlayerId, id));
        await tx.delete(schema.gamePlayers).where(eq(schema.gamePlayers.playerId, id));
        await tx.delete(schema.chipTxs).where(eq(schema.chipTxs.playerId, id));
        await tx.delete(schema.topupRequests).where(eq(schema.topupRequests.playerId, id));
        await tx.delete(P).where(eq(P.id, id));
      });
      req.log.info({ player: p.code, by: req.admin!.name }, 'player deleted');
      return { ok: true, name: p.name, code: p.code };
    });

    r.post('/api/admin/players/:id/chips', canEdit, async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = z.object({ amount: z.number().int().refine((n) => n !== 0), reason: z.string().trim().min(3).max(120) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Enter an amount and a reason.' });
      const { amount, reason } = body.data;
      // big grants need a super admin (stand-in for the two-person approval in the design)
      if (Math.abs(amount) > 50_000 && req.admin!.role !== 'super') return reply.code(403).send({ error: 'Changes over 50,000 chips need a super admin.' });
      try {
        const chips = await moveChips(id, amount, amount > 0 ? 'admin_grant' : 'admin_remove', { note: reason, adminId: req.admin!.sub });
        await pushWallet(id);
        // chips added by hand also answer the player's open top-up request
        if (amount > 0) await closeTopups(id, 'done', req.admin!.sub, chips, amount);
        return { chips };
      } catch (e) {
        if (e instanceof InsufficientChips) return reply.code(409).send({ error: 'The player does not have that many chips.' });
        throw e;
      }
    });

    // ---------- top-up requests (players asking for chips) ----------
    const closeTopups = async (playerId: string, status: 'done' | 'dismissed', adminId: string, chips?: number, amount?: number) => {
      const rows = await db.update(schema.topupRequests).set({ status, handledAt: new Date(), handledBy: adminId })
        .where(and(eq(schema.topupRequests.playerId, playerId), eq(schema.topupRequests.status, 'pending'))).returning({ id: schema.topupRequests.id });
      if (rows.length) emitToPlayer(playerId, 'topup', { status, chips, amount });
      return rows.length;
    };
    r.get('/api/admin/topups', async (req) => {
      const history = (req.query as { status?: string }).status === 'history';
      const T = schema.topupRequests, P = schema.players;
      const rows = await db.select({
        id: T.id, amount: T.amount, context: T.context, createdAt: T.createdAt,
        playerId: P.id, name: P.name, code: P.code, chips: P.chips, color: P.color, avatar: P.avatar, photo: P.photo, photoVersion: P.photoVersion,
        status: T.status, handledAt: T.handledAt, handledBy: schema.admins.name,
      }).from(T).innerJoin(P, eq(P.id, T.playerId)).leftJoin(schema.admins, eq(schema.admins.id, T.handledBy))
        .where(history ? inArray(T.status, ['done', 'dismissed']) : eq(T.status, 'pending'))
        .orderBy(history ? desc(T.handledAt) : asc(T.createdAt)).limit(history ? 40 : 50);
      return { rows: rows.map(({ photo, photoVersion, ...r }) => ({ ...r, photoUrl: photoPath({ id: r.playerId, photo, photoVersion }), online: isOnline(r.playerId) })) };
    });
    r.post('/api/admin/topups/:id/add', canEdit, async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const b = z.object({ amount: z.number().int().min(1).max(10_000_000) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'Enter how many chips to add.' });
      const row = await db.query.topupRequests.findFirst({ where: eq(schema.topupRequests.id, id) });
      if (!row || row.status === 'done') return reply.code(409).send({ error: 'Chips were already added for this request.' });
      if (b.data.amount > 50_000 && req.admin!.role !== 'super') return reply.code(403).send({ error: 'Changes over 50,000 chips need a super admin.' });
      const chips = await moveChips(row.playerId, b.data.amount, 'admin_grant', { note: `Top-up request${row.context ? ` · ${row.context}` : ''}`, adminId: req.admin!.sub });
      await pushWallet(row.playerId);
      await closeTopups(row.playerId, 'done', req.admin!.sub, chips, b.data.amount);
      // a declined request approved later: mark that one done too, and tell the player
      if (row.status === 'dismissed') {
        await db.update(schema.topupRequests).set({ status: 'done', handledAt: new Date(), handledBy: req.admin!.sub }).where(eq(schema.topupRequests.id, row.id));
        emitToPlayer(row.playerId, 'topup', { status: 'done', chips, amount: b.data.amount });
      }
      pushToPlayers([row.playerId], `${b.data.amount.toLocaleString('en-IN')} chips added`, 'Your top-up is ready. Tap to join your table.', { kind: 'topup' }).catch(() => {});
      return { ok: true, chips };
    });
    r.post('/api/admin/topups/:id/dismiss', canEdit, async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const row = await db.query.topupRequests.findFirst({ where: eq(schema.topupRequests.id, id) });
      if (!row || row.status !== 'pending') return reply.code(409).send({ error: 'This request was already handled.' });
      await closeTopups(row.playerId, 'dismissed', req.admin!.sub);
      return { ok: true };
    });

    // ---------- game settings ----------
    r.get('/api/admin/config', async () => ({ config: getConfig(), ...getConfigMeta() }));
    r.put('/api/admin/config', canEdit, async (req, reply) => {
      const parsed = configSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Some settings are out of range.', issues: parsed.error.issues });
      const config = await saveConfig(fixModes(parsed.data), req.admin!.name);
      return { config, ...getConfigMeta() };
    });

    // ---------- live tables ----------
    r.get('/api/admin/tables', async () => {
      const tables = liveTables().map((t) => t.adminView()).sort((a, b) => b.createdAt - a.createdAt);
      const waiting = tables.filter((t) => t.phase === 'waiting');
      return {
        tables,
        running: tables.filter((t) => t.phase !== 'ended').length,
        seated: tables.filter((t) => t.phase !== 'ended').reduce((s, t) => s + t.humans, 0),
        stuck: tables.filter((t) => t.status === 'stuck').length,
        avgWaitSecs: waiting.length ? Math.round(waiting.reduce((s, t) => s + (Date.now() - t.createdAt), 0) / waiting.length / 1000) : 0,
      };
    });
    r.post('/api/admin/tables/:id/cancel', canEdit, async (req, reply) => (cancelTable((req.params as { id: string }).id) ? { ok: true } : reply.code(404).send({ error: 'Table not running.' })));
    r.post('/api/admin/tables/:id/skip', canEdit, async (req, reply) => (skipTurn((req.params as { id: string }).id) ? { ok: true } : reply.code(404).send({ error: 'Table not running.' })));
    // ---------------------------------------------------------------- code tables
    const codeView = (row: typeof schema.codeTables.$inferSelect) => {
      const t = codeTableLive(row.id);
      return {
        ...row, displayCode: `LR-${row.code}`,
        seated: t ? t.humans.length : 0,
        live: t ? { id: t.id, phase: t.phase } : null,
      };
    };

    r.get('/api/admin/code-tables', async (req) => {
      const q = req.query as { status?: string };
      const where = q.status === 'active' ? inArray(schema.codeTables.status, ['open', 'playing', 'scheduled'])
        : q.status === 'ended' ? inArray(schema.codeTables.status, ['finished', 'cancelled', 'expired']) : undefined;
      const rows = await db.select().from(schema.codeTables).where(where).orderBy(desc(schema.codeTables.createdAt)).limit(200);
      return { rows: rows.map(codeView) };
    });

    r.get('/api/admin/code-tables/:id', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const row = await db.query.codeTables.findFirst({ where: eq(schema.codeTables.id, id) });
      if (!row) return reply.code(404).send({ error: 'Code table not found.' });
      const t = codeTableLive(id);
      const ids = t ? t.humans.map((s) => s.playerId!).filter(Boolean) : [];
      const ps = ids.length ? await db.query.players.findMany({ where: inArray(schema.players.id, ids) }) : [];
      const byId = new Map(ps.map((p) => [p.id, p]));
      const joined = t ? t.humans.map((s) => {
        const p = byId.get(s.playerId!);
        return {
          playerId: s.playerId, name: s.name, code: p?.code ?? null, color: s.color, avatar: p?.avatar ?? null, photoUrl: p ? photoPath(p) : null,
          chips: p?.chips ?? 0, phone: p?.phone ?? null, device: p?.device ?? null, appVersion: p?.appVersion ?? null,
          joinedAt: s.joinedAt ?? null, connected: s.connected,
        };
      }) : [];
      const creator = row.createdBy ? await db.query.admins.findFirst({ where: eq(schema.admins.id, row.createdBy), columns: { name: true } }) : null;
      // invited players and where each one is: joined, declined, waiting (online) or offline
      const invited = t ? t.invitees.map((i) => ({
        playerId: i.playerId, code: i.code, name: i.name, avatar: i.avatar, photoUrl: i.photo,
        state: t.seatOf(i.playerId) ? 'joined' : i.declined ? 'declined' : isOnline(i.playerId) ? 'online' : 'offline',
      })) : row.status === 'scheduled' && row.allow.length
        ? (await db.query.players.findMany({ where: inArray(schema.players.code, row.allow) })).map((p) => ({
          playerId: p.id, code: p.code, name: p.name, avatar: p.avatar, photoUrl: photoPath(p), chips: p.chips,
          state: p.chips < row.entry ? 'short' : 'scheduled',
        }))
        : [];
      return { ...codeView(row), createdByName: creator?.name ?? null, joined, invited, table: t && t.phase !== 'waiting' ? t.adminView() : null };
    });

    // checks for a code table's details, shared by create and edit; returns the row values or an error message
    const checkTable = async (raw: unknown, log: { warn: (o: object, m: string) => void }) => {
      const fail = (error: string) => ({ error } as const);
      const body = z.object({
        title: z.string().trim().max(60).optional(),
        mode: z.enum(['points', 'pool', 'deals']),
        players: z.number().int().min(2).max(10),
        entry: z.number().int().min(0),
        allow: z.array(z.string().trim().toUpperCase()).max(10).default([]),
        autoStart: z.boolean().default(false),
        jokerMode: z.enum(['open', 'closed']).default('open'),
        /** Games in the match: 1 = a single game, 2–4 = best of N; Deals rummy: the number of deals (2–6). Pool 101 ignores it. */
        games: z.number().int().min(1).max(6).default(1),
        /** Platform fee for this table (% of what the losers pay); left out = the Game Setup default. */
        feePercent: z.number().int().min(0).max(50).optional(),
        /** Points only: chips per point (0.05–125); the entry becomes 80 x this and losers pay their points x this. */
        pointValue: z.number().min(0.05).max(125).optional(),
        expiresInMinutes: z.number().int().min(5).max(7 * 24 * 60).optional(),
        expiresAt: z.string().datetime({ offset: true }).optional(),
        /** Scheduled game: when the table opens. Left out = open now. */
        startsAt: z.string().datetime({ offset: true }).optional(),
      }).safeParse(raw);
      if (!body.success) {
        // say which detail is wrong, so it can be fixed
        const i = body.error.issues[0];
        const field = ({ players: 'Players', entry: 'Entry', allow: 'Player IDs', expiresInMinutes: 'Code expires after', expiresAt: 'Expiry time', title: 'Table name', mode: 'Game', jokerMode: 'Joker', games: 'Games', feePercent: 'Game fee', startsAt: 'Start time' } as Record<string, string>)[String(i?.path[0])] ?? String(i?.path.join('.') || 'details');
        log.warn({ issues: body.error.issues, body: raw }, 'code table rejected');
        return fail(`Check the table details: ${field} – ${i?.message ?? 'not valid'}.`);
      }
      const b = body.data;
      const m = getConfig().modes[b.mode];
      if (!m) return fail('Unknown game.');
      if (b.mode === 'deals' && b.games < 2) return fail('Deals rummy needs at least 2 deals.');
      if (b.mode === 'points' && b.games > 4) return fail('Best of goes up to 4 games.');
      if (b.players > m.maxPlayers) return fail(`This game allows up to ${m.maxPlayers} players.`);
      // point value (Points only): the entry is the most a player can lose, 80 points
      const pointValue = b.mode === 'points' && b.pointValue ? Math.round(b.pointValue * 100) / 100 : null;
      if (pointValue) b.entry = Math.round(80 * pointValue);
      else if (b.entry !== 0 && !m.entries.includes(b.entry)) return fail('Pick one of the entry amounts in Game setup, or free.');
      // allow list: player IDs like LR-12345, checked against real players
      const allow = [...new Set(b.allow.map((c) => (c.startsWith('LR-') ? c : `LR-${c}`)))];
      if (allow.length) {
        const found = await db.query.players.findMany({ where: inArray(schema.players.code, allow), columns: { code: true } });
        const missing = allow.filter((c) => !found.some((f) => f.code === c));
        if (missing.length) return fail(`No player with ID ${missing.join(', ')}.`);
        if (allow.length < 2) return fail('Invite at least 2 players, or leave the list empty for anyone with the code.');
        if (allow.length > b.players) return fail(`You invited ${allow.length} players but the table has ${b.players} seats.`);
      }
      // scheduled: the table opens at startsAt; the code then lasts the chosen time from that moment
      const startsAt = b.startsAt ? new Date(b.startsAt) : null;
      if (startsAt && startsAt.getTime() < Date.now() + 60_000) return fail('Choose a start time at least 1 minute from now.');
      if (startsAt && startsAt.getTime() > Date.now() + 7 * 24 * 3600_000) return fail('Games can be scheduled up to 7 days ahead.');
      const from = startsAt?.getTime() ?? Date.now();
      const expiresAt = b.expiresAt ? new Date(b.expiresAt) : new Date(from + (b.expiresInMinutes ?? 60) * 60_000);
      if (expiresAt.getTime() < from + 60_000) return fail(startsAt ? 'The code must stay open after the start time.' : 'Choose an expiry time in the future.');
      if (expiresAt.getTime() > from + 7 * 24 * 3600_000) return fail('Codes can last at most 7 days.');
      return {
        values: {
          // scheduled for invited players: one seat each, and it starts by itself once all of them have joined
          title: b.title || null, mode: b.mode, players: startsAt && allow.length ? allow.length : b.players, entry: b.entry,
          allow, autoStart: startsAt ? true : b.autoStart, jokerMode: b.jokerMode, games: b.games, feePercent: b.feePercent ?? getConfig().feePercent ?? 0, expiresAt, pointValue,
          startsAt,
        },
      } as const;
    };

    r.post('/api/admin/code-tables', canEdit, async (req, reply) => {
      const c = await checkTable(req.body, req.log);
      if ('error' in c) return reply.code(400).send({ error: c.error });
      const { startsAt, ...v } = c.values;
      const [row] = await db.insert(schema.codeTables).values({
        ...v, code: newTableCode(), createdBy: req.admin!.sub,
        ...(startsAt ? { startsAt, status: 'scheduled' as const } : {}),
      }).returning();
      if (startsAt) await notifyScheduled(row); // opens later, by the scheduler
      else openCodeTable(row, true); // invited players get the invitation in the app right away
      return codeView(row);
    });

    // edit a scheduled game (before it opens); choosing "open now" opens it straight away
    r.put('/api/admin/code-tables/:id', canEdit, async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const before = await db.query.codeTables.findFirst({ where: eq(schema.codeTables.id, id) });
      if (!before) return reply.code(404).send({ error: 'Code table not found.' });
      if (before.status !== 'scheduled') return reply.code(409).send({ error: 'Only scheduled games can be edited. This one has already opened.' });
      const c = await checkTable(req.body, req.log);
      if ('error' in c) return reply.code(400).send({ error: c.error });
      const { startsAt, ...v } = c.values;
      const moved = !!startsAt && startsAt.getTime() !== before.startsAt?.getTime();
      const [row] = await db.update(schema.codeTables).set({
        ...v, startsAt, status: startsAt ? 'scheduled' : 'open', ...(moved ? { remindedAt: null } : {}),
      }).where(and(eq(schema.codeTables.id, id), eq(schema.codeTables.status, 'scheduled'))).returning();
      if (!row) return reply.code(409).send({ error: 'This game just opened, so it can no longer be edited.' });
      if (startsAt) await notifyEdited(before, row);
      else openCodeTable(row, true);
      return codeView(row);
    });

    r.post('/api/admin/code-tables/:id/notify', canEdit, async (req, reply) => {
      const n = renotifyCodeTable(Number((req.params as { id: string }).id));
      return n ? { ok: true, sent: n } : reply.code(400).send({ error: 'Nobody left to notify.' });
    });

    /** Players with the app open right now, for picking who to invite. */
    r.get('/api/admin/online-players', async () => {
      const ids = onlinePlayerIds();
      const ps = ids.length ? await db.query.players.findMany({ where: inArray(schema.players.id, ids) }) : [];
      return {
        rows: ps.filter((p) => p.status !== 'blocked').map((p) => {
          const w = playerWhere(p.id);
          return {
            id: p.id, code: p.code, name: p.name, color: p.color, avatar: p.avatar, photoUrl: photoPath(p), chips: p.chips, level: p.level,
            device: p.device, phone: p.phone,
            where: w ? (w.phase === 'playing' ? 'playing' : 'waiting') : 'lobby',
            // which table they are at, so the admin can show each table's players together
            table: w ? { id: w.tableId, code: w.code ? (w.official ? `LR-${w.code}` : w.code) : null, codeTableId: w.codeTableId, mode: w.mode } : null,
            whereLabel: w ? (w.phase === 'playing' ? 'Playing a game' : w.official ? `Waiting at LR-${w.code}` : 'Waiting at a table') : 'In the lobby',
          };
        }).sort((a, b) => (a.where === 'lobby' ? 0 : 1) - (b.where === 'lobby' ? 0 : 1) || a.name.localeCompare(b.name)),
      };
    });

    r.post('/api/admin/code-tables/:id/games', canEdit, async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const b = z.object({ games: z.number().int().min(1).max(6) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'Choose how many games.' });
      const cur = await db.query.codeTables.findFirst({ where: eq(schema.codeTables.id, id), columns: { mode: true } });
      if (cur?.mode === 'deals' && b.data.games < 2) return reply.code(400).send({ error: 'Deals rummy needs at least 2 deals.' });
      if (cur?.mode === 'points' && b.data.games > 4) return reply.code(400).send({ error: 'Best of goes up to 4 games.' });
      const [row] = await db.update(schema.codeTables).set({ games: b.data.games }).where(and(eq(schema.codeTables.id, id), eq(schema.codeTables.status, 'open'))).returning();
      if (!row) return reply.code(400).send({ error: 'Games can only be changed before the table starts.' });
      const t = codeTableLive(id);
      if (t && t.phase === 'waiting') t.matchOf = b.data.games;
      return { ok: true, games: row.games };
    });

    r.post('/api/admin/code-tables/:id/start', canEdit, async (req, reply) => {
      const err = startCodeTable(Number((req.params as { id: string }).id));
      return err ? reply.code(400).send({ error: err }) : { ok: true };
    });
    r.post('/api/admin/code-tables/:id/remove', canEdit, async (req, reply) => {
      const { playerId } = (req.body ?? {}) as { playerId?: string };
      const err = await removeFromCodeTable(Number((req.params as { id: string }).id), String(playerId ?? ''));
      return err ? reply.code(400).send({ error: err }) : { ok: true };
    });
    r.post('/api/admin/code-tables/:id/cancel', canEdit, async (req, reply) => {
      const err = await cancelCodeTable(Number((req.params as { id: string }).id));
      return err ? reply.code(400).send({ error: err }) : { ok: true };
    });

    r.post('/api/admin/tables/:id/message', async (req, reply) => {
      const { text } = z.object({ text: z.string().trim().min(1).max(120) }).parse(req.body);
      return messageTable((req.params as { id: string }).id, text) ? { ok: true } : reply.code(404).send({ error: 'Table not running.' });
    });

    // ---------- chips ----------
    r.get('/api/admin/chips', async () => {
      const today = startOfIstDay();
      const [[wallets], [zero], byType, log, [feeToday], [feeAll]] = await Promise.all([
        db.select({ total: sum(P.chips) }).from(P),
        db.select({ n: count() }).from(P).where(lt(P.chips, 50)),
        db.select({ type: schema.chipTxs.type, total: sum(schema.chipTxs.amount) }).from(schema.chipTxs).where(gte(schema.chipTxs.createdAt, today)).groupBy(schema.chipTxs.type),
        db.select({ tx: schema.chipTxs, name: P.name, code: P.code, admin: schema.admins.name }).from(schema.chipTxs)
          .innerJoin(P, eq(P.id, schema.chipTxs.playerId)).leftJoin(schema.admins, eq(schema.admins.id, schema.chipTxs.adminId))
          .orderBy(desc(schema.chipTxs.createdAt)).limit(30),
        db.select({ fee: sum(schema.games.fee), pot: sum(schema.games.pot), n: count() }).from(schema.games).where(and(gte(schema.games.endedAt, today), sql`${schema.games.fee} > 0`)),
        db.select({ fee: sum(schema.games.fee) }).from(schema.games),
      ]);
      const t = (k: string) => Number(byType.find((b) => b.type === k)?.total ?? 0);
      return {
        inWallets: Number(wallets.total ?? 0), zeroChips: zero.n,
        feeToday: Number(feeToday?.fee ?? 0), feeGamesToday: feeToday?.n ?? 0, potToday: Number(feeToday?.pot ?? 0), feeAllTime: Number(feeAll?.fee ?? 0),
        bonusToday: t('daily_bonus') + t('welcome') + t('refill'), entriesToday: -t('entry'), grantsToday: t('admin_grant') + t('admin_remove'),
        log: log.map((l) => ({ id: l.tx.id, at: l.tx.createdAt, player: l.name, code: l.code, type: l.tx.type, amount: l.tx.amount, note: l.tx.note, by: l.admin ?? (l.tx.tableCode ? 'Game' : 'System'), table: l.tx.tableCode })),
      };
    });

    // ---------- reports ----------
    r.get('/api/admin/reports', async (req) => {
      const { range } = z.object({ range: z.coerce.number().int().refine((n) => [7, 30, 90].includes(n)).default(30) }).parse(req.query);
      const series = await db.execute(sql`
        select to_char(d, 'YYYY-MM-DD') as day,
          (select count(distinct gp.player_id) from game_players gp join games g on g.id = gp.game_id where (g.ended_at at time zone 'Asia/Kolkata')::date = d)::int as players,
          (select count(*) from players p where (p.created_at at time zone 'Asia/Kolkata')::date = d)::int as signups,
          (select count(*) from games g where (g.ended_at at time zone 'Asia/Kolkata')::date = d)::int as games
        from generate_series((now() at time zone 'Asia/Kolkata')::date - ${range - 1}::int, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d`);
      const retention = await db.execute(sql`
        with cohort as (
          select id, (date_trunc('week', created_at at time zone 'Asia/Kolkata'))::date as wk, (created_at at time zone 'Asia/Kolkata')::date as d0 from players
          where created_at > now() - interval '8 weeks'),
        act as (select distinct gp.player_id, (g.ended_at at time zone 'Asia/Kolkata')::date as d from game_players gp join games g on g.id = gp.game_id)
        select to_char(wk, 'DD Mon') as week, count(*)::int as size,
          round(100.0 * count(*) filter (where exists (select 1 from act where act.player_id = cohort.id and act.d = d0 + 1)) / count(*))::int as d1,
          round(100.0 * count(*) filter (where exists (select 1 from act where act.player_id = cohort.id and act.d = d0 + 7)) / count(*))::int as d7,
          round(100.0 * count(*) filter (where exists (select 1 from act where act.player_id = cohort.id and act.d = d0 + 14)) / count(*))::int as d14,
          round(100.0 * count(*) filter (where exists (select 1 from act where act.player_id = cohort.id and act.d = d0 + 30)) / count(*))::int as d30,
          (current_date - wk) as age
        from cohort group by wk order by wk desc limit 4`);
      const hours = await db.execute(sql`
        select extract(hour from ended_at at time zone 'Asia/Kolkata')::int as hour, count(*)::int as games
        from games where ended_at > now() - (${range}::int * interval '1 day') group by 1 order by 1`);
      const top = await db.execute(sql`
        select p.name, p.code, count(*)::int as games, count(*) filter (where gp.won)::int as wins, sum(gp.chips)::int as chips,
          mode() within group (order by g.mode) as fav
        from game_players gp join games g on g.id = gp.game_id join players p on p.id = gp.player_id
        where g.ended_at > now() - (${range}::int * interval '1 day') group by p.id order by chips desc limit 5`);
      const sessions = await db.execute(sql`
        select coalesce(avg(extract(epoch from g.ended_at - g.started_at)), 0)::float as avg_secs,
          coalesce(count(*)::float / nullif(count(distinct gp.player_id), 0), 0)::float as games_per_player
        from game_players gp join games g on g.id = gp.game_id where g.ended_at > now() - (${range}::int * interval '1 day')`);
      return { range, series: series.rows, retention: retention.rows, hours: hours.rows, top: top.rows, sessions: sessions.rows[0] };
    });

    // ---------- banners ----------
    const bannerBody = z.object({
      title: z.string().trim().min(2).max(40), subtitle: z.string().trim().max(60).default(''),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0F4A2E'), target: z.string().max(40).default('lobby'),
      status: z.enum(['live', 'scheduled', 'ended']).default('live'),
    });
    r.get('/api/admin/banners', async () => db.select().from(schema.banners).orderBy(asc(schema.banners.sort), asc(schema.banners.id)));
    r.post('/api/admin/banners', canEdit, async (req) => {
      const b = bannerBody.parse(req.body);
      const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${schema.banners.sort}), 0)` }).from(schema.banners);
      const [row] = await db.insert(schema.banners).values({ ...b, sort: Number(max) + 1 }).returning();
      return row;
    });
    r.patch('/api/admin/banners/:id', canEdit, async (req) => {
      const [row] = await db.update(schema.banners).set(bannerBody.partial().parse(req.body)).where(eq(schema.banners.id, Number((req.params as { id: string }).id))).returning();
      return row;
    });
    r.delete('/api/admin/banners/:id', canEdit, async (req) => {
      await db.delete(schema.banners).where(eq(schema.banners.id, Number((req.params as { id: string }).id)));
      return { ok: true };
    });
    r.post('/api/admin/banners/reorder', canEdit, async (req) => {
      const { ids } = z.object({ ids: z.array(z.number().int()) }).parse(req.body);
      await Promise.all(ids.map((id, i) => db.update(schema.banners).set({ sort: i }).where(eq(schema.banners.id, id))));
      return { ok: true };
    });

    // ---------- push ----------
    const audiences = {
      all: undefined,
      inactive7: lt(P.lastActiveAt, dayAgo(7)),
      new7: gte(P.createdAt, dayAgo(7)),
      zero: lt(P.chips, 50),
    } as const;
    r.get('/api/admin/push', async () => {
      const counts = Object.fromEntries(await Promise.all(Object.entries(audiences).map(async ([k, w]) => {
        // only phones that turned notifications on can receive them
        const [c] = await db.select({ n: count() }).from(P).where(and(w, eq(P.status, 'active'), sql`${P.pushToken} is not null`));
        return [k, c.n];
      })));
      const history = await db.select().from(schema.pushMessages).orderBy(desc(schema.pushMessages.sentAt)).limit(20);
      return { counts, history };
    });
    r.post('/api/admin/push', canEdit, async (req, reply) => {
      const body = z.object({ title: z.string().trim().min(2).max(40), body: z.string().trim().min(2).max(120), audience: z.enum(['all', 'inactive7', 'new7', 'zero']) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Add a title (40 max) and message (120 max).' });
      const where = and(audiences[body.data.audience], eq(P.status, 'active'), sql`${P.pushToken} is not null`);
      const tokens = (await db.select({ t: P.pushToken }).from(P).where(where)).map((x) => x.t!);
      const delivered = await sendPush(tokens, body.data.title, body.data.body);
      const [row] = await db.insert(schema.pushMessages).values({ ...body.data, delivered, adminId: req.admin!.sub }).returning();
      return row;
    });

    // ---------- support ----------
    r.get('/api/admin/tickets', async (req) => {
      const q = z.object({ kind: z.enum(['ticket', 'report']).default('ticket'), status: z.enum(['open', 'solved', 'all']).default('open') }).parse(req.query);
      const rows = await db.select({ t: schema.tickets, name: P.name, code: P.code, color: P.color }).from(schema.tickets)
        .innerJoin(P, eq(P.id, schema.tickets.playerId))
        .where(and(eq(schema.tickets.kind, q.kind), q.status === 'all' ? undefined : eq(schema.tickets.status, q.status)))
        .orderBy(desc(schema.tickets.urgent), desc(schema.tickets.createdAt)).limit(50);
      const ids = rows.map((r2) => r2.t.id);
      const first = ids.length ? await db.query.ticketMessages.findMany({ where: inArray(schema.ticketMessages.ticketId, ids), orderBy: asc(schema.ticketMessages.createdAt) }) : [];
      const [[openT], [openR]] = await Promise.all([
        db.select({ n: count() }).from(schema.tickets).where(and(eq(schema.tickets.kind, 'ticket'), eq(schema.tickets.status, 'open'))),
        db.select({ n: count() }).from(schema.tickets).where(and(eq(schema.tickets.kind, 'report'), eq(schema.tickets.status, 'open'))),
      ]);
      return {
        counts: { tickets: openT.n, reports: openR.n },
        rows: rows.map((x) => ({ ...x.t, player: { name: x.name, code: x.code, color: x.color }, preview: first.find((m) => m.ticketId === x.t.id)?.body ?? '' })),
      };
    });
    r.get('/api/admin/tickets/:id', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const t = await db.query.tickets.findFirst({ where: eq(schema.tickets.id, id) });
      if (!t) return reply.code(404).send({ error: 'Ticket not found.' });
      const [player, against, messages] = await Promise.all([
        db.query.players.findFirst({ where: eq(P.id, t.playerId) }),
        t.againstPlayerId ? db.query.players.findFirst({ where: eq(P.id, t.againstPlayerId) }) : Promise.resolve(undefined),
        db.select({ m: schema.ticketMessages, admin: schema.admins.name }).from(schema.ticketMessages)
          .leftJoin(schema.admins, eq(schema.admins.id, schema.ticketMessages.fromAdminId)).where(eq(schema.ticketMessages.ticketId, id)).orderBy(asc(schema.ticketMessages.createdAt)),
      ]);
      let together: number | null = null;
      if (against) {
        const res = await db.execute(sql`select count(*)::int as n from game_players a join game_players b on a.game_id = b.game_id
          where a.player_id = ${t.playerId} and b.player_id = ${against.id}`);
        together = Number((res.rows[0] as { n: number }).n);
      }
      return {
        ...t, player: player && playerRow(player), against: against && playerRow(against), together,
        messages: messages.map((x) => ({ id: x.m.id, body: x.m.body, at: x.m.createdAt, admin: x.admin })),
      };
    });
    r.post('/api/admin/tickets/:id/reply', async (req) => {
      const id = Number((req.params as { id: string }).id);
      const { body } = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
      await db.insert(schema.ticketMessages).values({ ticketId: id, body, fromAdminId: req.admin!.sub });
      await db.update(schema.tickets).set({ updatedAt: new Date() }).where(eq(schema.tickets.id, id));
      return { ok: true };
    });
    r.post('/api/admin/tickets/:id/status', async (req) => {
      const id = Number((req.params as { id: string }).id);
      const { status } = z.object({ status: z.enum(['open', 'solved']) }).parse(req.body);
      await db.update(schema.tickets).set({ status, updatedAt: new Date() }).where(eq(schema.tickets.id, id));
      return { ok: true };
    });

    // ---------- admin accounts ----------
    r.get('/api/admin/admins', superOnly, async () => db.select({ id: schema.admins.id, email: schema.admins.email, name: schema.admins.name, role: schema.admins.role, createdAt: schema.admins.createdAt }).from(schema.admins));
    r.post('/api/admin/admins', superOnly, async (req, reply) => {
      const body = z.object({ email: z.string().email(), name: z.string().trim().min(2).max(40), password: z.string().min(10), role: z.enum(['super', 'moderator', 'support']) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Email, name, a 10+ character password and a role are required.' });
      const exists = await db.query.admins.findFirst({ where: eq(schema.admins.email, body.data.email.toLowerCase()) });
      if (exists) return reply.code(409).send({ error: 'That email already has an admin account.' });
      const [a] = await db.insert(schema.admins).values({ email: body.data.email.toLowerCase(), name: body.data.name, role: body.data.role, passwordHash: await bcrypt.hash(body.data.password, 12) }).returning({ id: schema.admins.id });
      return a;
    });
  });
}
