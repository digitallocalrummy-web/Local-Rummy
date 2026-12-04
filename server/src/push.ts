import { inArray } from 'drizzle-orm';
import { db, schema } from './db';

/**
 * Sends notifications through Expo's push service (Expo push tokens from the app; on Android
 * Expo delivers them through Firebase). Returns how many were accepted. Tokens of uninstalled
 * apps are cleared so they aren't tried again.
 */
export async function sendPush(tokens: string[], title: string, body: string, data?: Record<string, unknown>): Promise<number> {
  const valid = [...new Set(tokens.filter((t) => /^Expo(nent)?PushToken\[.+\]$/.test(t)))];
  let delivered = 0;
  const dead: string[] = [];
  for (let i = 0; i < valid.length; i += 100) {
    const chunk = valid.slice(i, i + 100);
    const batch = chunk.map((to) => ({ to, title, body, sound: 'default', priority: 'high', channelId: 'default', ...(data ? { data } : {}) }));
    try {
      const res = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(batch),
      });
      const json = (await res.json()) as { data?: { status: string; details?: { error?: string } }[] };
      (json.data ?? []).forEach((d, k) => {
        if (d.status === 'ok') delivered += 1;
        else if (d.details?.error === 'DeviceNotRegistered') dead.push(chunk[k]);
      });
    } catch (e) {
      console.error('push batch failed', (e as Error).message);
    }
  }
  if (dead.length) await db.update(schema.players).set({ pushToken: null }).where(inArray(schema.players.pushToken, dead)).catch(() => {});
  return delivered;
}

/** Push to players by id (only those whose app registered for notifications). */
export async function pushToPlayers(playerIds: string[], title: string, body: string, data?: Record<string, unknown>) {
  if (!playerIds.length) return 0;
  const rows = await db.select({ t: schema.players.pushToken }).from(schema.players).where(inArray(schema.players.id, playerIds));
  return sendPush(rows.map((r) => r.t).filter((t): t is string => !!t), title, body, data);
}
