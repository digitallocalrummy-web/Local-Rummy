import { router, usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn } from 'react-native-reanimated';
import { useLayout } from '../hooks/useLayout';
import { useSession } from '../net/session';
import { useSettings } from '../state/settings';
import { colors, fonts } from '../theme';
import { Crown } from './Decor';
import { Pill } from './LobbyPanes';
import { MODE_LABEL } from './TableSetup';

const FALLBACK_MS = 90_000;
/** Rejoin deadline per table id, fixed the first time the popup shows for it. */
const deadlines = new Map<string, number>();

/**
 * The app was closed or restarted while a game was running (for example between the games
 * of a best-of match). Offers "Back to game" with a countdown; once it runs out the player
 * leaves the table and can't get back in.
 */
export function RejoinPopup() {
  const { table, rejoinUntil, leave, me } = useSession();
  const { tap } = useSettings();
  const path = usePathname();
  const { s } = useLayout();
  const z = (n: number) => n * s;
  const live = !!table && table.phase === 'playing' && table.seats[table.you]?.status !== 'left';
  const show = live && !!me?.profileDone && path !== '/game' && path !== '/' && path !== '/profile';

  const [now, setNow] = useState(() => Date.now());
  const [expired, setExpired] = useState<string | null>(null);
  const tableId = table?.id ?? null;

  useEffect(() => {
    if (!show || !tableId) return;
    // the deadline is fixed when the popup first appears for this table
    const prev = deadlines.get(tableId);
    if (prev == null || (rejoinUntil != null && rejoinUntil > prev)) deadlines.set(tableId, rejoinUntil ?? Date.now() + FALLBACK_MS);
    const tick = () => {
      const n = Date.now();
      setNow(n);
      if (n >= (deadlines.get(tableId) ?? 0)) { clearInterval(t); setExpired(tableId); leave().catch(() => {}); }
    };
    const t = setInterval(tick, 250);
    const first = setTimeout(tick, 0);
    return () => { clearInterval(t); clearTimeout(first); };
  }, [show, tableId, rejoinUntil, leave]);

  const at = tableId ? deadlines.get(tableId) : undefined;
  const left = show && at ? Math.max(0, at - now) : 0;

  if (expired !== null && !show) {
    return (
      <Shell z={z}>
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(18), color: '#fff', textAlign: 'center' }}>Time to rejoin is over</Text>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: z(12), color: '#CFE3D6', textAlign: 'center' }}>
          You were away for more than 1.5 minutes, so you are out of that game.
        </Text>
        <Pill z={z} h={42} label="OK" onPress={() => { tap(); setExpired(null); }} style={{ alignSelf: 'stretch' }} />
      </Shell>
    );
  }
  if (!show || !table || left <= 0) return null;

  const secs = Math.ceil(left / 1000);
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const m = table.match;
  const sub = [MODE_LABEL[table.mode] ?? 'RUMMY', m && m.of > 1 ? `game ${m.deal} of ${m.of}` : null, table.privateCode ? `table ${table.privateCode}` : null].filter(Boolean).join(' · ');

  return (
    <Shell z={z}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: z(8) }}>
        <Crown width={z(22)} />
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(11), letterSpacing: z(2), color: colors.goldBright }}>YOUR GAME IS STILL ON</Text>
      </View>
      <Text accessibilityLiveRegion="polite" style={{ fontFamily: fonts.uiHeavy, fontSize: z(40), color: secs <= 15 ? colors.loss : '#fff', fontVariant: ['tabular-nums'] }}>{clock}</Text>
      <Text style={{ fontFamily: fonts.uiBold, fontSize: z(12), color: '#CFE3D6', textAlign: 'center' }}>{sub}</Text>
      <Text style={{ fontFamily: fonts.ui, fontSize: z(11), color: '#B5BFD3', textAlign: 'center' }}>Rejoin before the timer ends, or you will be out of the game.</Text>
      <View style={{ flexDirection: 'row', gap: z(10), alignSelf: 'stretch', marginTop: z(4) }}>
        <Pill z={z} line h={42} label="Leave game" onPress={() => { tap(); leave().catch(() => {}); }} style={{ flex: 1 }} fs={14} />
        <Pill z={z} h={42} label="REJOIN GAME" onPress={() => { tap('success'); router.push('/game'); }} style={{ flex: 1.4 }} />
      </View>
    </Shell>
  );
}

function Shell({ z, children }: { z: (n: number) => number; children: React.ReactNode }) {
  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)}
      style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', zIndex: 110 }}>
      <Animated.View entering={ZoomIn.springify().damping(16)} accessibilityViewIsModal accessibilityLiveRegion="assertive"
        style={{ width: z(420), borderRadius: z(20), borderWidth: 1.5, borderColor: colors.gold, backgroundColor: '#0B1A12', paddingVertical: z(18), paddingHorizontal: z(22), gap: z(8), alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.6, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 20 }}>
        {children}
      </Animated.View>
    </Animated.View>
  );
}
