import { router, usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn } from 'react-native-reanimated';
import { useLayout } from '../hooks/useLayout';
import { useSession } from '../net/session';
import { useSettings } from '../state/settings';
import { colors, fonts } from '../theme';
import { formatChips } from './ChipBalance';
import { Crown } from './Decor';
import { Pill } from './LobbyPanes';

type Z = (n: number) => number;

/** "Requesting chips…" while the player waits for the organiser to answer a TOP UP. */
export function RequestingNote({ z, amount, onRemind }: { z: Z; amount: number; onRemind?: () => Promise<void> }) {
  const { topupAt } = useSession();
  const { tap } = useSettings();
  const [dots, setDots] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  const [reminded, setReminded] = useState(false);
  useEffect(() => {
    const t = setInterval(() => { setDots((d) => (d % 3) + 1); setNow(Date.now()); }, 450);
    return () => clearInterval(t);
  }, []);
  // after a minute the player can nudge the organiser (the admin popup shows the request again)
  const waitLeft = topupAt ? Math.max(0, 60 - Math.floor((now - topupAt) / 1000)) : 60;
  return (
    <View accessibilityLiveRegion="polite" accessibilityLabel="Requesting chips from the organiser"
      style={{ alignSelf: 'stretch', alignItems: 'center', gap: z(6), paddingVertical: z(10), paddingHorizontal: z(12), borderRadius: z(14), backgroundColor: 'rgba(232,198,106,0.08)', borderWidth: 1, borderColor: 'rgba(232,198,106,0.35)' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: z(8) }}>
        <ActivityIndicator color={colors.goldBright} size="small" />
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(14), letterSpacing: z(1.5), color: colors.goldBright, minWidth: z(190) }}>
          REQUESTING CHIPS{'.'.repeat(dots)}
        </Text>
      </View>
      <Text style={{ fontFamily: fonts.ui, fontSize: z(11.5), lineHeight: z(16), color: '#CFE3D6', textAlign: 'center' }}>
        Waiting for the organiser to add {amount > 0 ? `${formatChips(amount)} chips` : 'chips'}. You will get an alert as soon as they are added.
      </Text>
      {onRemind && (
        waitLeft > 0 ? (
          <Text style={{ fontFamily: fonts.ui, fontSize: z(10), color: 'rgba(255,255,255,0.55)' }}>{reminded ? 'Reminder sent. ' : ''}You can remind the organiser in {waitLeft}s</Text>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Remind the organiser" hitSlop={8}
            onPress={async () => { tap(); try { await onRemind(); setReminded(true); } catch { /* try again later */ } }}
            style={({ pressed }) => ({ marginTop: z(2), paddingHorizontal: z(14), height: z(30), borderRadius: z(15), borderWidth: 1, borderColor: colors.goldBright, justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}>
            <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(11), letterSpacing: z(1), color: colors.goldBright }}>REMIND ORGANISER</Text>
          </Pressable>
        )
      )}
    </View>
  );
}

/**
 * The organiser's answer to a TOP UP request: "Chips added" (with JOIN TABLE when an invitation
 * is waiting and the player can now afford it) or "Top-up declined". Shows over any screen.
 */
export function TopupAlert() {
  const { topupResult: r, clearTopupResult, invites, joinInvite, me, table } = useSession();
  const { sfx, tap } = useSettings();
  const path = usePathname();
  const { s } = useLayout();
  const z = (n: number) => n * s;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const show = !!r && !!me?.profileDone && path !== '/' && path !== '/profile';

  useEffect(() => { if (show && r) sfx(r.status === 'done' ? 'win' : 'lose'); }, [show, r, sfx]);
  if (!show || !r) return null;

  const inv = invites[0];
  const seated = !!table && table.phase !== 'ended';
  const canJoin = r.status === 'done' && !!inv && !seated && (me?.chips ?? 0) >= inv.entry;
  const close = () => { tap(); setErr(null); clearTopupResult(); };
  const join = async () => {
    if (!inv) return;
    setBusy(true); setErr(null);
    const res = await joinInvite(inv);
    setBusy(false);
    if (!res.ok) { setErr(res.error ?? 'Could not join this table.'); return; }
    tap('success'); clearTopupResult(); router.push('/game');
  };
  const done = r.status === 'done';

  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)}
      style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.65)', alignItems: 'center', justifyContent: 'center', zIndex: 120 }}>
      <Animated.View entering={ZoomIn.springify().damping(14)} accessibilityViewIsModal accessibilityLiveRegion="assertive"
        style={{ width: z(400), borderRadius: z(20), borderWidth: 1.5, borderColor: done ? colors.gold : colors.loss, backgroundColor: '#0B1A12', paddingVertical: z(20), paddingHorizontal: z(22), gap: z(8), alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.6, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: z(8) }}>
          {done && <Crown width={z(22)} />}
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(12), letterSpacing: z(2), color: done ? colors.goldBright : colors.loss }}>{done ? 'CHIPS ADDED' : 'TOP-UP DECLINED'}</Text>
        </View>
        {done ? (
          <>
            <Text style={{ fontFamily: fonts.display, fontSize: z(44), color: colors.goldBright }}>+{formatChips(r.amount)}</Text>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: z(13), color: '#fff', textAlign: 'center' }}>
              The organiser added {formatChips(r.amount)} chips. Your balance is now {formatChips(r.chips)} chips.
            </Text>
            {canJoin && <Text style={{ fontFamily: fonts.ui, fontSize: z(11.5), color: '#CFE3D6', textAlign: 'center' }}>You can join your table now.</Text>}
          </>
        ) : (
          <Text style={{ fontFamily: fonts.uiBold, fontSize: z(13), lineHeight: z(19), color: '#fff', textAlign: 'center', marginVertical: z(6) }}>
            The organiser could not add chips right now. You can ask again later.
          </Text>
        )}
        {err && <Text style={{ fontFamily: fonts.uiBold, fontSize: z(12), color: colors.loss, textAlign: 'center' }}>{err}</Text>}
        <View style={{ flexDirection: 'row', gap: z(10), alignSelf: 'stretch', marginTop: z(6) }}>
          {canJoin ? (
            <>
              <Pill z={z} line h={42} label="Later" onPress={close} style={{ flex: 1 }} fs={14} />
              <Pill z={z} h={42} label="JOIN TABLE" busy={busy} onPress={join} style={{ flex: 1.4 }} />
            </>
          ) : (
            <Pill z={z} h={42} label="OK" onPress={close} style={{ flex: 1 }} />
          )}
        </View>
      </Animated.View>
    </Animated.View>
  );
}
