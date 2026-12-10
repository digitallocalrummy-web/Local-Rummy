/**
 * Classic table layout (stage units, 960 × 432): purple room, oval green felt, players along the
 * top, deck · finish slot · open pile in the middle, a big one-row hand with a label under each
 * group, and a bottom bar with your chips, avatar, score, Drop and Auto sort.
 */
import { Check, ChevronsRight, FileText, HelpCircle, Info, Lightbulb, LogOut, Menu, MessageSquare, RefreshCw, Settings, ShieldCheck, Shuffle, Trophy, X } from 'lucide-react-native';
import { memo, useEffect, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, Path, RadialGradient, Stop } from 'react-native-svg';
import { CardBack, PlayingCard } from '../components/PlayingCard';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { photoUri, type SeatView } from '../net/session';
import { fonts } from '../theme';
import type { Card } from '../types';
import { At, type Stage } from './Stage';

export const C = {
  room: '#2B2545',
  roomDeep: '#1C1830',
  feltLight: '#2E9B4F',
  felt: '#1F7A3D',
  feltDark: '#155A2C',
  rim: '#1A1828',
  bar: 'rgba(14,12,26,0.82)',
  yellow: '#F7E733',
};

/** Where things sit (stage units). */
export const POS = {
  deck: { x: 340, y: 132 },
  finish: { x: 449, y: 132 },
  open: { x: 558, y: 132 },
  pileW: 64,
  handY: 232,
  handW: 92,
  handX0: 84,
  handArea: 792,
  labelY: 363,
  me: { x: 480, y: 398 },
};

// ---------------------------------------------------------------- room and felt

export function ClassicTable({ st }: { st: Stage }) {
  const z = st.z;
  const w = z(880), h = z(420);
  return (
    <>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: C.room }]} />
      {/* soft vignette */}
      <Svg pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Defs>
          <RadialGradient id="room" cx="50%" cy="45%" r="70%">
            <Stop offset="0.55" stopColor={C.room} stopOpacity={0} />
            <Stop offset="1" stopColor={C.roomDeep} stopOpacity={1} />
          </RadialGradient>
        </Defs>
        <Ellipse cx="50%" cy="50%" rx="75%" ry="80%" fill="url(#room)" />
      </Svg>
      {/* rim + felt (the bottom of the oval runs under the bar) */}
      <At st={st} x={40} y={52} w={880} h={420} pointerEvents="none">
        <Svg width={w} height={h}>
          <Defs>
            <RadialGradient id="felt" cx="50%" cy="38%" r="60%">
              <Stop offset="0" stopColor={C.feltLight} />
              <Stop offset="0.65" stopColor={C.felt} />
              <Stop offset="1" stopColor={C.feltDark} />
            </RadialGradient>
          </Defs>
          <Ellipse cx={w / 2} cy={h / 2} rx={w / 2 - 1} ry={h / 2 - 1} fill={C.rim} />
          <Ellipse cx={w / 2} cy={h / 2} rx={w / 2 - z(10)} ry={h / 2 - z(10)} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth={1} strokeDasharray={`${z(3)} ${z(3)}`} />
          <Ellipse cx={w / 2} cy={h / 2} rx={w / 2 - z(16)} ry={h / 2 - z(16)} fill="url(#felt)" />
        </Svg>
      </At>
    </>
  );
}

// ---------------------------------------------------------------- top

export function TopBar({ st, id, mode, value }: { st: Stage; id: string; mode: string; value: string }) {
  const z = st.z;
  const cell = { flex: 1, alignItems: 'center' as const, justifyContent: 'center' as const };
  const txt = { fontFamily: fonts.uiBold, fontSize: z(10.5), color: '#C9C4DA' };
  return (
    <At st={st} x={232} y={0} w={496} h={20} pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center' }}>
      <ShieldCheck size={z(14)} color="#3FCB5E" fill="#1F7A3D" />
      <View style={{ flex: 1, height: z(19), marginLeft: z(6), flexDirection: 'row', borderBottomLeftRadius: z(8), borderBottomRightRadius: z(8), backgroundColor: 'rgba(10,8,20,0.75)' }}>
        <View style={cell}><Text style={txt}>{id}</Text></View>
        <View style={[cell, { borderLeftWidth: 1, borderRightWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }]}><Text style={txt}>{mode}</Text></View>
        <View style={cell}><Text style={txt}>{value}</Text></View>
      </View>
      {/* signal bars */}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: z(1.5), marginLeft: z(6), height: z(12) }}>
        {[4, 6, 8, 10].map((hh) => <View key={hh} style={{ width: z(2.5), height: z(hh), borderRadius: z(1), backgroundColor: '#3FCB5E' }} />)}
      </View>
    </At>
  );
}

export function RoundBtn({ st, x, y, size = 36, label, onPress, children, active }: { st: Stage; x: number; y: number; size?: number; label: string; onPress: () => void; children: ReactNode; active?: boolean }) {
  const z = st.z;
  return (
    <At st={st} x={x - size / 2} y={y - size / 2} w={size} h={size}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={z(6)}
        style={({ pressed }) => ({ flex: 1, borderRadius: z(size / 2), backgroundColor: active ? 'rgba(247,231,51,0.25)' : 'rgba(20,18,34,0.85)', borderWidth: 1, borderColor: active ? C.yellow : 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.92 : 1 }] })}>
        {children}
      </Pressable>
    </At>
  );
}

export const Icons = { Menu, FileText, RefreshCw, Lightbulb, MessageSquare, ChevronsRight, Check, X, LogOut, Shuffle, Settings, Info, HelpCircle, Trophy };

/** Seat centres for 1–9 opponents along the top of the oval. */
export function classicSeats(n: number): { x: number; y: number }[] {
  const arc = (k: number) => {
    if (k === 1) return [{ x: 480, y: 62 }];
    return Array.from({ length: k }, (_, i) => {
      const x = 170 + (620 * i) / (k - 1);
      const t = (x - 480) / 310;
      return { x, y: 62 + 26 * t * t };
    });
  };
  if (n <= 6) return arc(n);
  // more players: one on each side of the felt, the rest along the top
  return [{ x: 92, y: 196 }, ...arc(n - 2), { x: 868, y: 196 }];
}

// ---------------------------------------------------------------- players

export const ClassicSeat = memo(function ClassicSeat({ st, at, seat, cards, active, status, turnSeconds, score }: {
  st: Stage; at: { x: number; y: number }; seat: SeatView; cards: number; active: boolean; status: string; turnSeconds?: number;
  /** Pool 101 score ("52/101") or Deals chips, shown under the name. */
  score?: string;
}) {
  const z = st.z;
  const out = seat.status !== 'playing';
  const AV = 66;
  return (
    <At st={st} x={at.x - 50} y={at.y - AV / 2} w={100} h={AV + 16} style={{ alignItems: 'center', zIndex: 3 }}>
      <View accessible accessibilityLabel={`${seat.name}, ${cards} cards, ${status}`} style={{ alignItems: 'center' }}>
        <View style={{ width: z(AV), height: z(AV), borderRadius: z(AV / 2), backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: z(2), borderColor: active ? C.yellow : '#fff', shadowColor: active ? C.yellow : '#000', shadowOpacity: active ? 0.9 : 0.4, shadowRadius: active ? 10 : 4, elevation: active ? 10 : 4 }}>
          <PlayerAvatar player={{ name: seat.name, initials: seat.code, color: seat.color, avatar: seat.avatar, photo: photoUri(seat.photo) }} size={z(AV - 14)} turnSeconds={turnSeconds} />
          {out ? (
            <View style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, borderRadius: z(AV / 2), backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(12), color: '#fff', textShadowColor: '#000', textShadowRadius: 3 }}>{seat.status === 'left' ? 'Left' : seat.status === 'out' ? 'Out' : 'Dropped'}</Text>
            </View>
          ) : null}
        </View>
        <View style={{ marginTop: -z(8), maxWidth: z(96), paddingHorizontal: z(8), height: z(16), justifyContent: 'center', borderRadius: z(3), backgroundColor: 'rgba(10,10,14,0.85)' }}>
          <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: z(10.5), color: '#fff' }}>{seat.name}</Text>
        </View>
        {/* Pool 101 / Deals score: top-left of the photo (the card count is top-right) */}
        {score ? (
          <View style={{ position: 'absolute', left: z(-2), top: z(2), paddingHorizontal: z(5), height: z(16), justifyContent: 'center', borderRadius: z(8), borderWidth: 1.5, borderColor: '#fff', backgroundColor: seat.status === 'out' ? '#E8452C' : '#F7E733' }}>
            <Text numberOfLines={1} style={{ fontFamily: fonts.uiHeavy, fontSize: z(9), color: seat.status === 'out' ? '#fff' : '#1A1406' }}>{score}</Text>
          </View>
        ) : null}
        {/* small card count */}
        {!out ? (
          <View style={{ position: 'absolute', right: z(14), top: z(2), minWidth: z(18), height: z(18), borderRadius: z(9), backgroundColor: '#E8452C', borderWidth: 1.5, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', paddingHorizontal: z(3) }}>
            <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(9.5), color: '#fff' }}>{cards}</Text>
          </View>
        ) : null}
        {status && !out ? <Text numberOfLines={1} style={{ marginTop: z(1), fontFamily: fonts.uiHeavy, fontSize: z(7.5), letterSpacing: z(0.6), color: active ? C.yellow : 'rgba(255,255,255,0.7)' }}>{status}</Text> : null}
      </View>
    </At>
  );
});

// ---------------------------------------------------------------- centre

/** Bouncing yellow arrow over a pile you can draw from. */
function DrawArrow({ st, x, on }: { st: Stage; x: number; on: boolean }) {
  const z = st.z;
  const p = useSharedValue(0);
  useEffect(() => { p.value = on ? withRepeat(withTiming(1, { duration: 450, easing: Easing.inOut(Easing.quad) }), -1, true) : 0; }, [on, p]);
  const d = z(4);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: interpolate(p.value, [0, 1], [0, d]) }] }));
  if (!on) return null;
  return (
    <At st={st} x={x + POS.pileW / 2 - 7} y={POS.deck.y - 13} w={14} h={11} pointerEvents="none">
      <Animated.View style={style}>
        <Svg width={z(14)} height={z(10.5)} viewBox="0 0 16 12"><Path d="M1 1 H15 L8 11 Z" fill={C.yellow} stroke="#B8A800" strokeWidth={0.8} /></Svg>
      </Animated.View>
    </At>
  );
}

/** Pulsing yellow frame on a pile you can tap. */
function Ring({ on, z }: { on: boolean; z: (n: number) => number }) {
  const p = useSharedValue(0);
  useEffect(() => { p.value = on ? withRepeat(withTiming(1, { duration: 600 }), -1, true) : withTiming(0, { duration: 150 }); }, [on, p]);
  const style = useAnimatedStyle(() => ({ opacity: on ? 0.55 + p.value * 0.45 : 0 }));
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: z(6), borderWidth: Math.max(2, z(2.5)), borderColor: C.yellow }, style]} />;
}

export function ClassicDeck({ st, joker, closed, showJoker, showDeck, can, onDraw }: {
  st: Stage; joker: Card | null; closed?: boolean; showJoker: boolean; showDeck: boolean; can: boolean; onDraw: () => void;
}) {
  const z = st.z;
  const W = POS.pileW;
  return (
    <>
      <DrawArrow st={st} x={POS.deck.x} on={can} />
      <At st={st} x={POS.deck.x} y={POS.deck.y} w={W} h={W * 1.45}>
        {/* wild joker peeking out on the left, turned sideways */}
        {showJoker && joker ? (
          <View accessibilityLabel={`Wild joker ${joker.rank === 'JK' ? 'Joker' : joker.rank + joker.suit}`} style={{ position: 'absolute', left: -z(30), top: z(14), transform: [{ rotate: '-90deg' }] }}>
            <PlayingCard card={joker} width={z(46)} />
          </View>
        ) : closed && showJoker ? (
          <View accessibilityLabel="Closed joker, hidden until you make a pure sequence" style={{ position: 'absolute', left: -z(26), top: z(12), width: z(40), height: z(58), borderRadius: z(5), backgroundColor: '#7A1E2B', borderWidth: 1, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: z(14) }}>🔒</Text>
          </View>
        ) : null}
        {showDeck ? (
          <Pressable onPress={onDraw} disabled={!can} accessibilityRole="button" accessibilityLabel="Draw from the closed deck" accessibilityState={{ disabled: !can }}
            style={({ pressed }) => ({ position: 'absolute', left: 0, top: 0, transform: [{ translateY: pressed ? -z(3) : 0 }] })}>
            {[3, 2, 1].map((d) => <View key={d} style={{ position: 'absolute', left: z(d) * 0.6, top: z(d) * 0.6, width: z(W), height: z(W * 1.45), borderRadius: z(6), backgroundColor: '#B8862C', borderWidth: 1, borderColor: '#7A5A1A' }} />)}
            <CardBack width={z(W)} />
            <Ring on={can} z={z} />
          </Pressable>
        ) : null}
      </At>
    </>
  );
}

export function FinishSlot({ st, can, onPress, hint }: { st: Stage; can: boolean; onPress: () => void; hint?: { ok: boolean } | null }) {
  const z = st.z;
  const W = POS.pileW;
  return (
    <At st={st} x={POS.finish.x} y={POS.finish.y} w={W} h={W * 1.45}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Finish slot: drag a card here, or select a card and tap here, to declare"
        style={({ pressed }) => ({ flex: 1, borderRadius: z(7), backgroundColor: hint?.ok && can ? 'rgba(63,203,94,0.28)' : 'rgba(0,0,0,0.16)', borderWidth: 1, borderColor: hint?.ok && can ? '#7CF29A' : 'rgba(255,255,255,0.10)', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.96 : 1 }] })}>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: z(10), lineHeight: z(13), textAlign: 'center', color: 'rgba(255,255,255,0.45)' }}>FINISH{'\n'}SLOT</Text>
      </Pressable>
    </At>
  );
}

export function ClassicOpen({ st, card, wild, can, onDraw, onHistory }: { st: Stage; card: Card | null; wild: boolean; can: boolean; onDraw: () => void; onHistory: () => void }) {
  const z = st.z;
  const W = POS.pileW;
  return (
    <>
      <DrawArrow st={st} x={POS.open.x} on={can && !!card} />
      <At st={st} x={POS.open.x} y={POS.open.y} w={W} h={W * 1.45}>
        <View style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, borderRadius: z(7), backgroundColor: 'rgba(0,0,0,0.12)' }} />
        {card ? (
          <Pressable onPress={onDraw} disabled={!can} accessibilityRole="button" accessibilityLabel={`Pick up ${card.rank === 'JK' ? 'Joker' : card.rank + card.suit} from the open pile`} style={{ position: 'absolute', left: 0, top: 0 }}>
            <PlayingCard card={card} width={z(W)} wild={wild} />
            <Ring on={can} z={z} />
          </Pressable>
        ) : null}
      </At>
      {/* discard history */}
      <At st={st} x={POS.open.x + W + 2} y={POS.open.y + 26} w={30} h={30}>
        <Pressable onPress={onHistory} accessibilityRole="button" accessibilityLabel="Show discarded cards" hitSlop={z(6)}
          style={({ pressed }) => ({ flex: 1, borderRadius: z(3), backgroundColor: '#1E7BE0', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.92 : 1 }] })}>
          <ChevronsRight size={z(20)} color="#fff" strokeWidth={3} />
        </Pressable>
      </At>
    </>
  );
}

/** Popup list of the last discards with who threw them. */
export function DiscardHistory({ st, recent, seats, onClose }: { st: Stage; recent: { card: Card; by: number }[]; seats: SeatView[]; onClose: () => void }) {
  const z = st.z;
  return (
    <At st={st} x={POS.open.x - 120} y={POS.open.y - 8} w={300} h={104} style={{ zIndex: 50 }}>
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close discarded cards"
        style={{ flex: 1, borderRadius: z(10), backgroundColor: 'rgba(10,8,20,0.94)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)', padding: z(8) }}>
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(9), letterSpacing: z(1), color: '#C9C4DA', marginBottom: z(6) }}>DISCARDED · WHO THREW</Text>
        {recent.length === 0 ? <Text style={{ fontFamily: fonts.ui, fontSize: z(10), color: '#9993B0' }}>No cards thrown yet</Text> : (
          <View style={{ flexDirection: 'row', gap: z(8) }}>
            {recent.slice(-5).map((d, i) => {
              const by = d.by >= 0 ? seats[d.by] : null;
              return (
                <View key={d.card.id + i} style={{ alignItems: 'center', gap: z(2) }}>
                  <PlayingCard card={d.card} width={z(36)} />
                  <Text numberOfLines={1} style={{ maxWidth: z(48), fontFamily: fonts.uiBold, fontSize: z(8), color: '#fff' }}>{by?.name ?? '—'}</Text>
                </View>
              );
            })}
          </View>
        )}
      </Pressable>
    </At>
  );
}

// ---------------------------------------------------------------- bottom bar

export function BottomBar({ st, modeName, value, chips, score, me, dropLabel, canDrop, onDrop, autoSort, onAutoSort, canGroup, onGroup }: {
  st: Stage; modeName: string; value: string; chips: string; score: string;
  me: { name: string; initials: string; color: string; avatar?: string | null; photo?: string | null; turnSeconds?: number };
  dropLabel: string; canDrop: boolean; onDrop: () => void; autoSort: boolean; onAutoSort: () => void; canGroup: boolean; onGroup: () => void;
}) {
  const z = st.z;
  const pill = { height: z(30), borderRadius: z(4), backgroundColor: 'rgba(10,8,20,0.85)', flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'center' as const, gap: z(5) };
  return (
    <>
      <At st={st} x={0} y={378} w={960} h={54} pointerEvents="none" style={{ backgroundColor: C.bar, borderTopWidth: 1, borderColor: 'rgba(255,255,255,0.06)' }} />
      {/* table type */}
      <At st={st} x={50} y={378} w={68} h={54} pointerEvents="none"
        style={{ borderTopLeftRadius: z(6), borderTopRightRadius: z(6), backgroundColor: '#1E9E3E', borderWidth: z(2), borderColor: '#5BE07A', alignItems: 'center', justifyContent: 'center', gap: z(2) }}>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: z(10.5), color: '#fff' }}>{modeName}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: z(3) }}>
          <ChipIcon z={z} />
          <Text style={{ fontFamily: fonts.uiBold, fontSize: z(10), color: '#fff' }}>{value}</Text>
        </View>
      </At>
      {/* chips */}
      <At st={st} x={356} y={386} w={82} h={30} pointerEvents="none" style={pill}>
        <ChipIcon z={z} size={14} />
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(13), color: '#fff' }}>{chips}</Text>
      </At>
      {/* score */}
      <At st={st} x={522} y={386} w={84} h={30} pointerEvents="none" style={pill}>
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(12.5), color: '#fff' }}>Score: {score}</Text>
      </At>
      {/* you */}
      <At st={st} x={POS.me.x - 38} y={POS.me.y - 34} w={76} h={76} style={{ alignItems: 'center', justifyContent: 'center' }}>
        <View accessible accessibilityLabel={`You, ${me.name}`} style={{ width: z(70), height: z(70), borderRadius: z(35), backgroundColor: '#2BB34A', alignItems: 'center', justifyContent: 'center', borderWidth: z(2), borderColor: me.turnSeconds ? C.yellow : '#7CF29A', shadowColor: '#2BB34A', shadowOpacity: 0.8, shadowRadius: 10, elevation: 8 }}>
          <PlayerAvatar player={{ name: me.name, initials: me.initials, color: me.color, avatar: me.avatar, photo: me.photo }} size={z(54)} turnSeconds={me.turnSeconds} />
        </View>
      </At>
      {/* drop */}
      <At st={st} x={624} y={384} w={84} h={40}>
        <Pressable onPress={onDrop} disabled={!canDrop} accessibilityRole="button" accessibilityLabel={`Drop, ${dropLabel}`} accessibilityState={{ disabled: !canDrop }}
          style={({ pressed }) => ({ flex: 1, borderRadius: z(2), backgroundColor: canDrop ? '#C81E1E' : '#6E3434', borderWidth: 1, borderColor: canDrop ? '#FF6B6B' : 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', opacity: canDrop ? 1 : 0.7, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(13), lineHeight: z(15), color: '#fff' }}>DROP</Text>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(11), lineHeight: z(13), color: '#FFE14D' }}>{dropLabel}</Text>
        </Pressable>
      </At>
      {/* auto sort: a tick box; while ticked the hand arranges itself into its best groups */}
      <At st={st} x={716} y={384} w={84} h={40}>
        <Pressable onPress={onAutoSort} accessibilityRole="checkbox" accessibilityLabel="Auto sort: arrange my cards into the best groups" accessibilityState={{ checked: autoSort }} aria-checked={autoSort}
          style={({ pressed }) => ({ flex: 1, flexDirection: 'row', gap: z(5), paddingHorizontal: z(6), borderRadius: z(2), backgroundColor: '#1E6FD9', borderWidth: 1, borderColor: '#6FA8FF', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.96 : 1 }] })}>
          <View style={{ width: z(17), height: z(17), borderRadius: z(3), backgroundColor: autoSort ? '#fff' : 'rgba(0,0,0,0.25)', borderWidth: z(1.5), borderColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
            {autoSort ? <Check size={z(13)} color="#1E6FD9" strokeWidth={4} /> : null}
          </View>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(11), lineHeight: z(12.5), color: '#fff' }}>{'AUTO\nSORT'}</Text>
        </Pressable>
      </At>
      {/* group: the picked cards become a group */}
      <At st={st} x={808} y={384} w={84} h={40}>
        <Pressable onPress={onGroup} accessibilityRole="button" accessibilityLabel="Group the picked cards" accessibilityState={{ disabled: !canGroup }}
          style={({ pressed }) => ({ flex: 1, borderRadius: z(2), backgroundColor: canGroup ? '#E08A12' : '#5A4A2E', borderWidth: 1, borderColor: canGroup ? '#FFC560' : 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', opacity: canGroup ? 1 : 0.75, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(13), color: '#fff' }}>GROUP</Text>
        </Pressable>
      </At>
    </>
  );
}

function ChipIcon({ z, size = 11 }: { z: (n: number) => number; size?: number }) {
  return (
    <View style={{ width: z(size), height: z(size), borderRadius: z(size / 2), borderWidth: z(2), borderColor: '#E9E4F5', alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: z(size / 3), height: z(size / 3), borderRadius: z(size), backgroundColor: '#E9E4F5' }} />
    </View>
  );
}

// ---------------------------------------------------------------- hand group labels

/** WINNER badge over a player's avatar when a game ends (x, y = the avatar's centre, in stage units). */
export function WinnerBanner({ st, x, y, name }: { st: Stage; x: number; y: number; name: string }) {
  const z = st.z;
  return (
    <At st={st} x={x - 70} y={y - 58} w={140} h={34} pointerEvents="none" style={{ alignItems: 'center', justifyContent: 'center', zIndex: 60, elevation: 30 }}>
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={`${name} wins`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: z(5), paddingHorizontal: z(12), height: z(28), borderRadius: z(14), backgroundColor: '#FFD23F', borderWidth: z(2), borderColor: '#fff', shadowColor: '#FFD23F', shadowOpacity: 0.9, shadowRadius: 12, elevation: 12 }}>
        <Trophy size={z(15)} color="#7A3E00" strokeWidth={2.5} />
        <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(14), letterSpacing: 1, color: '#7A3E00' }}>WINNER</Text>
      </View>
    </At>
  );
}

export function GroupLabel({ st, x1, x2, ok, text, points }: { st: Stage; x1: number; x2: number; ok: boolean; text: string; points: number }) {
  const z = st.z;
  return (
    <View pointerEvents="none" accessibilityLabel={ok ? text : `Not a valid group, ${points} points`}
      style={{ position: 'absolute', left: x1, width: x2 - x1, top: st.y(POS.labelY), flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: z(4) }}>
      <View style={{ width: z(15), height: z(15), borderRadius: z(8), backgroundColor: ok ? '#2BB34A' : '#E0352B', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#fff' }}>
        {ok ? <Check size={z(10)} color="#fff" strokeWidth={4} /> : <X size={z(10)} color="#fff" strokeWidth={4} />}
      </View>
      {text ? <Text numberOfLines={1} style={{ fontFamily: fonts.uiBold, fontSize: z(12), color: '#fff' }}>{text}</Text> : null}
    </View>
  );
}


// ---------------------------------------------------------------- toss

/**
 * One toss card: flies face down from the deck to a player (like the deal), then all of them
 * flip over together and the playing order (1st, 2nd…) appears above each card.
 */
export const TossCard = memo(function TossCard({ st, card, from, to, delay, flipAt, place, w }: {
  st: Stage; card: Card; from: { x: number; y: number }; to: { x: number; y: number }; delay: number; flipAt: number; place: number; w: number;
}) {
  const z = st.z;
  const fly = useSharedValue(0);
  const flip = useSharedValue(0);
  useEffect(() => {
    fly.value = withDelay(delay, withTiming(1, { duration: 380, easing: Easing.bezier(0.25, 0.8, 0.3, 1) }));
    flip.value = withDelay(flipAt, withTiming(1, { duration: 420 }));
  }, [delay, flipAt, fly, flip]);
  const pos = useAnimatedStyle(() => ({
    opacity: fly.value <= 0 ? 0 : 1,
    transform: [
      { translateX: from.x + (to.x - from.x) * fly.value },
      { translateY: from.y + (to.y - from.y) * fly.value },
      { rotate: `${(1 - fly.value) * -20}deg` },
    ],
  }));
  // turn over: the back narrows to nothing, then the face opens up
  const back = useAnimatedStyle(() => ({ opacity: flip.value < 0.5 ? 1 : 0, transform: [{ scaleX: flip.value < 0.5 ? 1 - flip.value * 2 : 0 }] }));
  const face = useAnimatedStyle(() => ({ opacity: flip.value >= 0.5 ? 1 : 0, transform: [{ scaleX: flip.value >= 0.5 ? (flip.value - 0.5) * 2 : 0 }] }));
  // worklets can't call z(): work the number out first
  const rise = z(4);
  const badge = useAnimatedStyle(() => ({ opacity: flip.value >= 1 ? 1 : 0, transform: [{ translateY: flip.value >= 1 ? 0 : rise }] }));
  const first = place === 0;
  const name = first ? '1st ★' : `${place + 1}${place === 1 ? 'nd' : place === 2 ? 'rd' : 'th'}`;
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, top: 0, zIndex: 150, elevation: 25 }, pos]}
      accessibilityLabel={`Toss card ${card.rank}${card.suit}, plays ${name}`}>
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, top: -z(19), alignItems: 'center' }, badge]}>
        <View style={{ paddingHorizontal: z(6), height: z(15), borderRadius: z(8), justifyContent: 'center', backgroundColor: first ? C.yellow : 'rgba(10,8,20,0.85)' }}>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(9), color: first ? '#1A1406' : '#fff' }}>{name}</Text>
        </View>
      </Animated.View>
      <View style={{ width: w, height: w * 1.45 }}>
        <Animated.View style={[{ position: 'absolute', left: 0, top: 0 }, back]}><CardBack width={w} /></Animated.View>
        <Animated.View style={[{ position: 'absolute', left: 0, top: 0, borderRadius: z(6), borderWidth: first ? z(2.5) : 0, borderColor: C.yellow }, face]}>
          <PlayingCard card={card} width={w} />
        </Animated.View>
      </View>
    </Animated.View>
  );
});
