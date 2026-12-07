import { eq } from 'drizzle-orm';
import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { db, schema } from './db';

const modeSchema = z.object({
  enabled: z.boolean(),
  maxPlayers: z.number().int().min(1).max(10),
  entries: z.array(z.number().int().min(0).max(1_000_000)).min(1).max(5),
});

/** Everything the admin "Game setup" and "Chips & rewards" screens control. */
export const configSchema = z.object({
  modes: z.object({ points: modeSchema, pool: modeSchema, deals: modeSchema }),
  turnSeconds: z.number().int().min(10).max(120),
  autoDropAfter: z.number().int().min(1).max(10),
  /** Seconds a disconnected player's seat is held (their turn waits) before auto-play. */
  reconnectGraceSeconds: z.number().int().min(0).max(180).default(90),
  /** How well the AI players play. */
  botLevel: z.enum(['easy', 'hard']).default('hard'),
  /** A player needs at least this many chips to join any table (0 = no minimum). */
  minChips: z.number().int().min(0).max(10_000_000).default(0),
  /** How a deal pays out: 'pot' = the winner takes every loser's full entry; 'points' = losers pay by their points. */
  payout: z.enum(['pot', 'points']).default('pot'),
  /** Platform fee: this percent of what the losers pay is kept by the platform; the winner gets the rest. */
  feePercent: z.number().min(0).max(50).default(0),
  drops: z.object({ first: z.number().int().min(0).max(80), middle: z.number().int().min(0).max(80), full: z.number().int().min(0).max(80) }),
  printedJokers: z.boolean(),
  quickChat: z.boolean(),
  maintenance: z.boolean(),
  minAppVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  bonus: z.object({ day1: z.number().int().min(0).max(100_000), multipliers: z.array(z.number().min(0).max(20)).length(7) }),
  refill: z.number().int().min(0).max(100_000),
  welcome: z.number().int().min(0).max(1_000_000),
  botFillSeconds: z.number().int().min(0).max(120),
  friendsTables: z.boolean(),
});
export type GameConfig = z.infer<typeof configSchema>;
export type ModeId = keyof GameConfig['modes'];
export const MODE_IDS: ModeId[] = ['points', 'pool', 'deals'];

export const defaultConfig: GameConfig = {
  modes: {
    points: { enabled: true, maxPlayers: 10, entries: [50, 200, 500] },
    pool: { enabled: true, maxPlayers: 6, entries: [100, 500, 1000] },
    deals: { enabled: true, maxPlayers: 6, entries: [50, 100, 300] },
  },
  turnSeconds: 30,
  autoDropAfter: 3,
  reconnectGraceSeconds: 90,
  botLevel: 'hard',
  minChips: 0,
  payout: 'pot',
  feePercent: 0,
  drops: { first: 20, middle: 40, full: 80 },
  printedJokers: true,
  quickChat: true,
  maintenance: false,
  minAppVersion: '1.0.0',
  bonus: { day1: 1000, multipliers: [1, 1.2, 1.3, 1.5, 1.8, 2, 3] },
  refill: 500,
  welcome: 2000,
  botFillSeconds: 4,
  friendsTables: true,
};

let current: GameConfig = defaultConfig;
let meta = { updatedAt: new Date(0), updatedBy: null as string | null };
/** Emits 'change' with the new config whenever an admin publishes. */
export const configEvents = new EventEmitter();

/** A table needs at least 2 players: an older "up to 1" setting goes back to the default. */
export function fixModes(c: GameConfig): GameConfig {
  const modes = { ...c.modes };
  for (const k of Object.keys(modes) as ModeId[]) if (modes[k].maxPlayers < 2) modes[k] = { ...modes[k], maxPlayers: defaultConfig.modes[k].maxPlayers };
  return { ...c, modes };
}

export async function loadConfig() {
  const row = await db.query.appConfig.findFirst({ where: eq(schema.appConfig.id, 1) });
  if (!row) {
    await db.insert(schema.appConfig).values({ id: 1, value: defaultConfig, updatedBy: 'system' });
    current = defaultConfig;
  } else {
    // merge so new settings added in later versions get their defaults
    current = fixModes(configSchema.parse({ ...defaultConfig, ...(row.value as object) }));
    meta = { updatedAt: row.updatedAt, updatedBy: row.updatedBy };
  }
  return current;
}

export const getConfig = () => current;
export const getConfigMeta = () => meta;

export async function saveConfig(next: GameConfig, by: string) {
  const value = configSchema.parse(next);
  const updatedAt = new Date();
  await db.update(schema.appConfig).set({ value, updatedAt, updatedBy: by }).where(eq(schema.appConfig.id, 1));
  current = value;
  meta = { updatedAt, updatedBy: by };
  configEvents.emit('change', value);
  return value;
}

/** The part of the config the mobile app needs. */
export function publicConfig(c = current) {
  return {
    modes: c.modes,
    turnSeconds: c.turnSeconds,
    printedJokers: c.printedJokers,
    quickChat: c.quickChat,
    friendsTables: c.friendsTables,
    maintenance: c.maintenance,
    minAppVersion: c.minAppVersion,
    refill: c.refill,
    bonus: c.bonus,
    updatedAt: meta.updatedAt.toISOString(),
  };
}
