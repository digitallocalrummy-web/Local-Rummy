import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgEnum, pgTable, serial, text, timestamp, uuid, doublePrecision } from 'drizzle-orm/pg-core';

export const playerStatus = pgEnum('player_status', ['active', 'blocked']);
export const adminRole = pgEnum('admin_role', ['super', 'moderator', 'support']);
export const chipTxType = pgEnum('chip_tx_type', [
  'welcome', 'daily_bonus', 'refill', 'entry', 'refund', 'win', 'admin_grant', 'admin_remove',
]);
export const ticketKind = pgEnum('ticket_kind', ['ticket', 'report']);
export const ticketStatus = pgEnum('ticket_status', ['open', 'solved']);
export const bannerStatus = pgEnum('banner_status', ['live', 'scheduled', 'ended']);

export const players = pgTable('players', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Short public id shown in the app and admin, e.g. LR-10482 */
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  /** Emoji avatar chosen by the player (used when there is no photo). */
  avatar: text('avatar'),
  /** Profile photo: small JPEG, base64. Served at /api/avatars/:id. */
  photo: text('photo'),
  photoVersion: integer('photo_version').notNull().default(0),
  /** False until the player has set their name on the first-time profile screen. */
  profileDone: boolean('profile_done').notNull().default(false),
  deviceId: text('device_id').unique(),
  phone: text('phone'),
  device: text('device'),
  appVersion: text('app_version'),
  pushToken: text('push_token'),
  status: playerStatus('status').notNull().default('active'),
  chips: integer('chips').notNull().default(0),
  level: integer('level').notNull().default(1),
  xp: integer('xp').notNull().default(0),
  gamesPlayed: integer('games_played').notNull().default(0),
  gamesWon: integer('games_won').notNull().default(0),
  bonusStreak: integer('bonus_streak').notNull().default(0),
  lastBonusAt: timestamp('last_bonus_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }).notNull().defaultNow(),
});

export const admins = pgTable('admins', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: adminRole('role').notNull().default('support'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const chipTxs = pgTable('chip_txs', {
  id: serial('id').primaryKey(),
  playerId: uuid('player_id').notNull().references(() => players.id),
  amount: integer('amount').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  type: chipTxType('type').notNull(),
  note: text('note'),
  adminId: uuid('admin_id').references(() => admins.id),
  tableCode: text('table_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('chip_txs_player_idx').on(t.playerId), index('chip_txs_created_idx').on(t.createdAt)]);

/** One row per finished deal. `results` keeps every seat, bots included. */
export const games = pgTable('games', {
  id: serial('id').primaryKey(),
  tableCode: text('table_code').notNull(),
  mode: text('mode').notNull(),
  players: integer('players').notNull(),
  entry: integer('entry').notNull(),
  winnerName: text('winner_name'),
  winnerPlayerId: uuid('winner_player_id').references(() => players.id),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }).notNull().defaultNow(),
  endReason: text('end_reason').notNull(),
  results: jsonb('results').notNull(),
  /** Chips the losers paid in total, and the platform fee kept from it. */
  pot: integer('pot').notNull().default(0),
  fee: integer('fee').notNull().default(0),
}, (t) => [index('games_ended_idx').on(t.endedAt)]);

export const gamePlayers = pgTable('game_players', {
  id: serial('id').primaryKey(),
  gameId: integer('game_id').notNull().references(() => games.id),
  playerId: uuid('player_id').notNull().references(() => players.id),
  points: integer('points').notNull(),
  chips: integer('chips').notNull(),
  won: boolean('won').notNull(),
}, (t) => [index('game_players_player_idx').on(t.playerId)]);

/** Single row (id = 1) holding the game settings JSON the app reads. */
export const appConfig = pgTable('app_config', {
  id: integer('id').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text('updated_by'),
});

export const banners = pgTable('banners', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  subtitle: text('subtitle').notNull().default(''),
  color: text('color').notNull().default('#0F4A2E'),
  target: text('target').notNull().default('lobby'),
  status: bannerStatus('status').notNull().default('live'),
  sort: integer('sort').notNull().default(0),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  taps: integer('taps').notNull().default(0),
  views: integer('views').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pushMessages = pgTable('push_messages', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  audience: text('audience').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  delivered: integer('delivered').notNull().default(0),
  adminId: uuid('admin_id').references(() => admins.id),
});

export const tickets = pgTable('tickets', {
  id: serial('id').primaryKey(),
  kind: ticketKind('kind').notNull().default('ticket'),
  playerId: uuid('player_id').notNull().references(() => players.id),
  subject: text('subject').notNull(),
  tag: text('tag').notNull().default('GENERAL'),
  urgent: boolean('urgent').notNull().default(false),
  status: ticketStatus('status').notNull().default('open'),
  againstPlayerId: uuid('against_player_id').references(() => players.id),
  tableCode: text('table_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`now()`),
});

export const ticketMessages = pgTable('ticket_messages', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id').notNull().references(() => tickets.id),
  fromAdminId: uuid('from_admin_id').references(() => admins.id),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Code tables: an admin creates a table and shares its code; players join with the code.
 * The live table exists while status is 'open' or 'playing'; the report is kept after it ends.
 */
export const codeTableStatus = pgEnum('code_table_status', ['open', 'playing', 'finished', 'cancelled', 'expired', 'scheduled']);

export const codeTables = pgTable('code_tables', {
  id: serial('id').primaryKey(),
  /** Shown as LR-XXXXX; stored without the prefix, upper case. */
  code: text('code').notNull().unique(),
  title: text('title'),
  mode: text('mode').notNull(),
  players: integer('players').notNull(),
  entry: integer('entry').notNull().default(0),
  /** Player IDs (LR-xxxxx) allowed to join; empty = anyone with the code. */
  allow: jsonb('allow').$type<string[]>().notNull().default([]),
  autoStart: boolean('auto_start').notNull().default(true),
  /** 'open': wild joker shown to all; 'closed': shown to a player once they have a pure sequence. */
  jokerMode: text('joker_mode').notNull().default('open'),
  /** How many games (deals) the table plays as one match: 1 = a single game, 2–4 = best of N. */
  games: integer('games').notNull().default(1),
  /** Platform fee for this table, % of what the losers pay (null = the Game Setup default). */
  feePercent: integer('fee_percent'),
  /** Points tables: chips per point (e.g. 0.5); the entry (min balance) is 80 x this. Null = fixed entry. */
  pointValue: doublePrecision('point_value'),
  /** Scheduled game: when the table opens (status 'scheduled' until then), and when the 10-minute reminder went out. */
  startsAt: timestamp('starts_at', { withTimezone: true }),
  remindedAt: timestamp('reminded_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  status: codeTableStatus('status').notNull().default('open'),
  /** Id of the live table (T-…) while open or playing, and of the finished game. */
  tableCode: text('table_code'),
  createdBy: uuid('created_by').references(() => admins.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  /** Final report: winner, every seat's points and chips, duration. */
  report: jsonb('report'),
}, (t) => [index('code_tables_status_idx').on(t.status)]);

/** A player asking the admin for chips (from the app's TOP UP button), shown to admins as a popup. */
export const topupRequests = pgTable('topup_requests', {
  id: serial('id').primaryKey(),
  playerId: uuid('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
  /** Chips they need for the table (entry minus what they have), or 0 when not for a table. */
  amount: integer('amount').notNull().default(0),
  /** The table they wanted to join, e.g. "POOL 101 · 2 players · entry 500 · LR-MF67Y". */
  context: text('context'),
  status: text('status').notNull().default('pending'), // pending | done | dismissed
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  handledBy: uuid('handled_by').references(() => admins.id),
}, (t) => [index('topup_status_idx').on(t.status)]);
