import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Card } from '../types';
import { MiniCard, useStage } from '../game/Stage';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeInRight,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { formatChips } from '../components/ChipBalance';
import { Crown, RadialFill } from '../components/Decor';
import { GameButton } from '../components/GameButton';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { MODE_LABEL } from '../components/TableSetup';
import { initialsOf, useSession, photoUri } from '../net/session';
import { useLayout } from '../hooks/useLayout';
import { useSettings } from '../state/settings';
import { colors, fonts } from '../theme';

/** Points tables: seconds before the next game starts by itself. */
const AUTO_NEXT_SECONDS = 10;

const confettiColors = [colors.gold, colors.goldBright, colors.danger, colors.success, '#FFFFFF'];

/** One falling confetti strip, looping from above the screen. */
function Confetto({ x, delay, color, w, h, H, duration, sway }: { x: number; delay: number; color: string; w: number; h: number; H: number; duration: number; sway: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withRepeat(withTiming(1, { duration, easing: Easing.linear }), -1));
  }, [t, delay, duration]);
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: -30 + t.value * (H + 60) },
      { translateX: Math.sin(t.value * Math.PI * 4) * sway },
      { rotate: `${t.value * 720}deg` },
    ],
  }));
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: x, top: 0, width: w, height: h, backgroundColor: color, borderRadius: 1 }, style]} />;
}

export default function Result() {
  const L = useLayout();
  const { s, W, H } = L;
  const st = useStage(L);
  const { animations: anim, tap, sfx } = useSettings();
  const { lastResult, me, seat } = useSession();
  const result = lastResult?.result;
  const t = lastResult?.table;
  const you = t?.you ?? -1;
  const won = !!result && result.winnerIdx === you;
  const resultRows = (result?.seats ?? [])
    .slice()
    .sort((a, b) => Number(b.won) - Number(a.won) || a.points - b.points)
    .map((r) => ({ player: { id: String(r.idx), name: r.name, initials: r.code || initialsOf(r.name), color: r.color, chips: 0, avatar: r.avatar ?? null, photo: photoUri(r.photo) }, points: r.points, chips: r.chips, isYou: r.idx === you, groups: r.groups ?? [], status: r.status }));
  const mine = result?.seats.find((r) => r.idx === you);
  // games the admin runs: a code table, or a deal the admin cancelled
  const adminRun = !!t?.official || result?.reason === 'cancelled';
  const small = resultRows.length > 5;
  // Points at an open lobby table: the next game starts by itself after a short countdown
  // (like the big rummy apps); Back to Lobby or Stop cancels it
  const autoNext = !adminRun && !!t && t.mode === 'points' && !t.privateCode && !result?.match && t.size > 1;
  const [left, setLeft] = useState(AUTO_NEXT_SECONDS);
  const [stopped, setStopped] = useState(false);
  const [seatError, setSeatError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const playAgain = useCallback(async () => {
    if (!t) { router.replace('/lobby'); return; }
    setJoining(true);
    const r = await seat(t.mode, t.size, t.entry);
    if (r.ok) { router.replace('/game'); return; }
    setJoining(false);
    setSeatError(r.error ?? 'Could not start the next game.');
  }, [t, seat]);
  const counting = autoNext && !stopped && !seatError && !joining;
  useEffect(() => {
    if (!counting) return;
    const id = setTimeout(() => { if (left <= 1) playAgain(); else setLeft(left - 1); }, 1000);
    return () => clearTimeout(id);
  }, [counting, left, playAgain]);
  // with a platform fee: show the prize pool, the fee and what the winner really got
  const fee = result?.fee ?? 0, pot = result?.pot ?? 0;
  const resultStats = fee > 0 ? [
    { label: 'Prize pool', value: formatChips(pot) },
    { label: `Platform fee (${result?.feePercent ?? 0}%)`, value: `−${formatChips(fee)}` },
    { label: 'Winner gets', value: formatChips(pot - fee) },
    { label: 'Balance', value: formatChips(me?.chips ?? 0) },
  ] : [
    { label: 'Players', value: String(t?.size ?? '—') },
    { label: 'Your points', value: String(mine?.points ?? '—') },
    { label: 'Balance', value: formatChips(me?.chips ?? 0) },
  ];
  // why the game ended, in words (a wrong show also ends the game as "others dropped" on the server)
  const endWhy = (iWon: boolean) => {
    if (!result) return '';
    if (result.reason === 'declared') return 'VALID DECLARATION';
    if (result.reason === 'others_left') return iWon ? 'ALL OTHERS LEFT' : 'YOU LEFT THE GAME';
    const bad = result.seats.find((r) => r.status === 'invalid');
    if (bad) return bad.idx === you ? 'YOU MADE A WRONG SHOW' : `${bad.name.toUpperCase()} MADE A WRONG SHOW`;
    if (result.reason === 'others_dropped') return iWon ? 'ALL OTHERS DROPPED' : mine?.status === 'dropped' ? 'YOU DROPPED' : 'OTHERS DROPPED';
    return '';
  };
  const winnerName = result?.seats.find((r) => r.won)?.name ?? (result?.winnerIdx != null ? t?.seats[result.winnerIdx]?.name : undefined);
  const title = !result ? 'DEAL OVER' : result.reason === 'cancelled' ? 'DEAL CANCELLED' : won ? (t?.size === 1 ? 'HAND COMPLETE' : result.match ? 'YOU WIN THE MATCH' : 'YOU WIN')
    : winnerName ? `${winnerName.toUpperCase()} ${result.match ? 'WON THE MATCH' : 'WON THE GAME'}` : 'DEAL OVER';
  const sub = !result ? '' : result.reason === 'cancelled' ? 'ENDED BY LOCAL RUMMY · ENTRIES REFUNDED'
    : result.match?.kind === 'pool' ? `POOL 101 · ${won ? 'YOU ARE' : `${result.seats.find((r) => r.won)?.name?.toUpperCase() ?? 'NOBODY'} IS`} THE LAST PLAYER LEFT · ${result.match.played} DEALS`
    : result.match?.kind === 'deals' ? `DEALS · ${won ? 'YOU' : result.seats.find((r) => r.won)?.name?.toUpperCase() ?? 'NOBODY'} WON WITH ${formatChips(result.match.chips?.[result.winnerIdx ?? -1] ?? 0)} CHIPS AFTER ${result.match.played} DEALS`
    : result.match ? `BEST OF ${result.match.of} · ${won ? 'YOU' : result.seats.find((r) => r.won)?.name?.toUpperCase() ?? 'NOBODY'} WON ${result.match.wins[result.winnerIdx ?? -1] ?? 0} OF ${result.match.played} GAMES`
    : `${won ? endWhy(true) : endWhy(false)} · ${t ? MODE_LABEL[t.mode] : ''}`;
  const animations = anim && won;
  const crown = useSharedValue(0);
  const shine = useSharedValue(0.4);

  useEffect(() => {
    // fanfare when you win, a soft falling phrase otherwise (nothing for a cancelled deal)
    if (result && result.reason !== 'cancelled') sfx(won ? 'win' : 'lose');
    tap('success');
    crown.value = withSpring(1, { damping: 9, stiffness: 140 });
    shine.value = withRepeat(withSequence(withTiming(1, { duration: 1100 }), withTiming(0.4, { duration: 1100 })), -1);
    // once, when the result screen opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crown, shine, tap]);

  const crownStyle = useAnimatedStyle(() => ({
    opacity: crown.value,
    transform: [{ scale: 0.4 + crown.value * 0.6 }, { rotate: `${(1 - crown.value) * -25}deg` }],
  }));
  const titleGlow = useAnimatedStyle(() => ({ opacity: 0.85 + shine.value * 0.15 }));

  const confetti = useMemo(
    () =>
      Array.from({ length: animations ? 36 : 0 }, (_, i) => ({
        x: i % 2 === 0 ? ((i * 37) % 180) * s : W - ((i * 29) % 180) * s - 10,
        delay: (i * 137) % 2400,
        color: confettiColors[i % confettiColors.length],
        w: (4 + (i % 3) * 2) * s,
        h: (8 + (i % 4) * 2) * s,
        duration: 2600 + ((i * 211) % 1800),
        sway: (8 + (i % 5) * 4) * s,
      })),
    [W, s, animations],
  );

  const panelW = 660 * s;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bgDeep, overflow: 'hidden' }}>
      <RadialFill inner="#1D3A2A" mid="#0A1510" outer="#040705" cy="30%" id="result-bg" />
      {confetti.map((c, i) => (
        <Confetto key={i} {...c} H={H} />
      ))}

      <View style={{ position: 'absolute', left: 0, right: 0, top: st.y(20), alignItems: 'center', gap: 4 * s }}>
        <Animated.View style={crownStyle}>
          <Crown width={56 * s} />
        </Animated.View>
        <View>
          <Animated.Text
            entering={FadeIn.delay(150).duration(400)}
            accessibilityRole="header"
            numberOfLines={1}
            style={[{ fontFamily: fonts.display, fontSize: Math.max(22, 40 * Math.min(1, 17 / title.length)) * s, letterSpacing: (title.length > 17 ? 3 : 6) * s, textAlign: 'center', color: '#F2D27E', textShadowColor: 'rgba(242,210,126,0.45)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 26 }, titleGlow]}
          >
            {title}
          </Animated.Text>
        </View>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: 12 * s, letterSpacing: 3 * s, color: colors.textWarm }}>{sub}</Text>
      </View>

      <Animated.View
        entering={FadeInDown.delay(250).springify().damping(18)}
        style={[styles.panel, { position: 'absolute', left: st.x(150), top: st.y(134), width: panelW, height: 206 * s, borderRadius: 18 * s }]}
      >
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16 * s, paddingVertical: 12 * s, gap: 4 * s }} showsVerticalScrollIndicator={false}>
          <View style={[styles.row, { paddingHorizontal: 8 * s, paddingBottom: 4 * s }]}>
            <Text style={[styles.th, { width: 112 * s, fontSize: 9 * s }]}>PLAYER</Text>
            <Text style={[styles.th, { flex: 1, fontSize: 9 * s }]}>CARDS AT THE END</Text>
            <Text style={[styles.th, { width: 40 * s, fontSize: 9 * s, textAlign: 'right' }]}>PTS</Text>
            <Text style={[styles.th, { width: 58 * s, fontSize: 9 * s, textAlign: 'right' }]}>CHIPS</Text>
          </View>
          {resultRows.map((r, i) => (
            <Animated.View
              key={r.player.id}
              entering={FadeInRight.delay(400 + i * 90).springify().damping(18)}
              accessible
              accessibilityLabel={`${r.player.name}, ${r.points} points, ${r.chips > 0 ? 'won' : 'lost'} ${formatChips(Math.abs(r.chips))} chips`}
              style={[styles.row, { height: (small ? 32 : 40) * s, paddingHorizontal: 8 * s, borderRadius: 10 * s, backgroundColor: r.isYou ? 'rgba(232,198,106,0.16)' : 'rgba(255,255,255,0.04)' }]}
            >
              <View style={{ width: 112 * s, flexDirection: 'row', alignItems: 'center', gap: 6 * s }}>
                <PlayerAvatar player={r.player} size={(small ? 22 : 28) * s} />
                <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: fonts.uiBold, fontSize: (small ? 12 : 13) * s, color: colors.textWhite }}>
                  {r.player.name}
                  {r.isYou ? ' (You)' : ''}
                </Text>
              </View>
              <HandStrip groups={r.groups} wildRank={result?.wild?.rank ?? null} w={(small ? 15 : 19) * s} dropped={r.status === 'dropped'} s={s} />
              <Text style={{ width: 40 * s, textAlign: 'right', fontFamily: fonts.uiBold, fontSize: 13 * s, color: '#DCE9E0' }}>{r.points}</Text>
              <Text style={{ width: 58 * s, textAlign: 'right', fontFamily: fonts.uiHeavy, fontSize: 13 * s, color: r.chips > 0 ? colors.goldBright : r.chips < 0 ? colors.loss : '#DCE9E0' }}>
                {r.chips > 0 ? '+' : r.chips < 0 ? '−' : ''}
                {formatChips(Math.abs(r.chips))}
              </Text>
            </Animated.View>
          ))}
        </ScrollView>
        <View style={{ width: 132 * s, borderLeftWidth: 1, borderLeftColor: 'rgba(232,198,106,0.2)', padding: 14 * s, paddingHorizontal: 16 * s, gap: (fee > 0 ? 6 : 10) * s }}>
          <Text style={[styles.th, { fontSize: 9 * s }]}>GAME STATS</Text>
          {resultStats.map((st) => (
            <View key={st.label}>
              <Text style={{ fontFamily: fonts.ui, fontSize: 10 * s, color: colors.textMutedGreen }}>{st.label}</Text>
              <Text style={{ fontFamily: fonts.display, fontSize: 18 * s, color: colors.goldBright }}>{st.value}</Text>
            </View>
          ))}
        </View>
      </Animated.View>

      <Animated.View entering={FadeInDown.delay(700)} style={{ position: 'absolute', left: 0, right: 0, top: st.y(358), flexDirection: 'row', justifyContent: 'center', gap: 14 * s }}>
        <GameButton s={s} variant={adminRun ? 'gold' : 'outline'} label="Back to Lobby" width={adminRun ? 220 : 180} height={46} onPress={() => { setStopped(true); router.replace('/lobby'); }} />
        {/* code tables (and cancelled deals) are started by the admin, so no Play Again here */}
        {!adminRun ? (
          <GameButton s={s} label={joining ? 'Joining…' : counting ? `Play Again (${left})` : 'Play Again'} width={180} height={46} disabled={joining} onPress={playAgain} />
        ) : null}
      </Animated.View>
      {!adminRun && (counting || seatError) ? (
        <Animated.View entering={FadeInDown.delay(800)} style={{ position: 'absolute', left: 0, right: 0, top: st.y(408), flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10 * s }}>
          {seatError ? (
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 12 * s, color: colors.loss, textAlign: 'center' }}>{seatError}</Text>
          ) : (<>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 12 * s, color: colors.textMuted }}>{`Next game starts in ${left} s`}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Stop the next game from starting" onPress={() => setStopped(true)} hitSlop={10}
              style={{ paddingHorizontal: 10 * s, paddingVertical: 3 * s, borderRadius: 10 * s, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' }}>
              <Text style={{ fontFamily: fonts.uiBold, fontSize: 11 * s, color: colors.textWhite }}>STOP</Text>
            </Pressable>
          </>)}
        </Animated.View>
      ) : null}
      {adminRun ? (
        <Animated.Text entering={FadeInDown.delay(800)} style={{ position: 'absolute', left: 0, right: 0, top: st.y(410), textAlign: 'center', fontFamily: fonts.uiBold, fontSize: 12 * s, color: colors.textMuted }}>
          {'The next game starts when the organiser starts it. You will get an invitation.'}
        </Animated.Text>
      ) : null}
    </View>
  );
}

/** A player's final cards, in their groups: green underline = pure sequence, blue = sequence/set, none = leftover. */
function HandStrip({ groups, wildRank, w, dropped, s }: { groups: { type: string; cards: Card[] }[]; wildRank: string | null; w: number; dropped: boolean; s: number }) {
  if (!groups.length) return <View style={{ flex: 1 }} />;
  const step = w * 0.62;
  const tone = (t: string) => (t === 'pure' ? '#3FCB7E' : t === 'none' ? 'transparent' : '#6FA8FF');
  return (
    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4 * s, opacity: dropped ? 0.55 : 1, overflow: 'hidden' }}
      accessibilityLabel={groups.map((g) => `${g.type === 'pure' ? 'pure sequence' : g.type === 'impure' ? 'sequence' : g.type === 'set' ? 'set' : 'leftover'}: ${g.cards.map((c) => (c.rank === 'JK' ? 'joker' : `${c.rank}${c.suit}`)).join(' ')}`).join('; ')}>
      {groups.map((g, gi) => (
        <View key={gi} style={{ flexDirection: 'row', paddingBottom: 2 * s, borderBottomWidth: 2 * s, borderBottomColor: tone(g.type) }}>
          {g.cards.map((c, i) => (
            <View key={c.id} style={{ marginLeft: i ? step - w : 0, borderRadius: w * 0.16, borderWidth: c.rank === 'JK' || c.rank === wildRank ? 1.5 : 0, borderColor: colors.gold }}>
              <MiniCard card={c} w={w} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    flexDirection: 'row',
    overflow: 'hidden',
    backgroundColor: 'rgba(8,40,24,0.88)',
    borderWidth: 1.5,
    borderColor: 'rgba(201,162,74,0.6)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 20 },
    shadowOpacity: 0.5,
    shadowRadius: 30,
    elevation: 14,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  th: { fontFamily: 'Manrope_800ExtraBold', letterSpacing: 1.6, color: colors.textMutedGreen },
});
