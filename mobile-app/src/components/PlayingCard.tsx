import { memo } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSettings } from '../state/settings';
import { colors, fonts } from '../theme';
import type { Card } from '../types';
import { Hatch, MiniCrown, Star } from './Decor';

export const CARD_RATIO = 1.45;
/** Ink colours on the cream card face. */
const CARD_RED = '#D0141E';
const CARD_BLACK = '#111111';
const CARD_CREAM = '#FFFFFF';
/** Wild cards get a yellow face, like most rummy apps. */
const CARD_WILD = '#FFF59A';

export const isRed = (suit: string) => suit === '♥' || suit === '♦';
export const suitColor = (card: Pick<Card, 'rank' | 'suit'>) =>
  card.rank === 'JK' ? colors.joker : isRed(card.suit) ? colors.suitRed : colors.suitBlack;
export const cardLabel = (card: Card) => {
  if (card.rank === 'JK') return 'Joker';
  const names: Record<string, string> = { '♠': 'spades', '♥': 'hearts', '♦': 'diamonds', '♣': 'clubs' };
  const ranks: Record<string, string> = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King' };
  return `${ranks[card.rank] ?? card.rank} of ${names[card.suit]}`;
};

interface Props {
  card: Card;
  width: number;
  /** Gold outline when the card is selected. */
  highlighted?: boolean;
  /** Shows the purple WILD tag (card has the wild joker's rank). */
  wild?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Cream playing card: big serif rank and suit in the corner, a large suit low on the right. Everything scales from `width`. */
export const PlayingCard = memo(function PlayingCard({ card, width, highlighted, wild, style }: Props) {
  const h = width * CARD_RATIO;
  const joker = card.rank === 'JK';
  const color = joker ? colors.joker : isRed(card.suit) ? CARD_RED : CARD_BLACK;
  const u = width / 66; // unit relative to the 66px reference card
  const ten = card.rank === '10';

  return (
    <View
      style={[
        styles.card,
        {
          width,
          height: h,
          borderRadius: 7 * u,
          backgroundColor: wild && !joker ? CARD_WILD : CARD_CREAM,
          borderColor: highlighted ? colors.gold : 'rgba(80,60,30,0.35)',
          borderWidth: highlighted ? 2 : 1,
        },
        style,
      ]}
    >
      {joker ? (
        <>
          <Text style={{ position: 'absolute', left: 6 * u, top: 4 * u, fontFamily: fonts.card, fontSize: 22 * u, color, lineHeight: 26 * u }}>J</Text>
          <View style={[StyleSheet.absoluteFill, styles.center, { paddingTop: 18 * u, gap: 2 * u }]}>
            <Star size={26 * u} />
            <Text style={{ fontFamily: fonts.display, fontSize: 8 * u, letterSpacing: 1, color: colors.joker }}>JOKER</Text>
          </View>
        </>
      ) : (
        <>
          <View style={{ position: 'absolute', left: (ten ? 3 : 6) * u, top: 4 * u, alignItems: 'center', minWidth: 22 * u }}>
            <Text style={{ fontFamily: fonts.uiHeavy, fontSize: (ten ? 24 : 27) * u, color, letterSpacing: ten ? -2 * u : 0, lineHeight: 29 * u }}>{card.rank}</Text>
            <Text style={{ fontSize: 22 * u, color, lineHeight: 24 * u, marginTop: -2 * u }}>{card.suit}</Text>
          </View>
          <Text style={{ position: 'absolute', right: 4 * u, bottom: 2 * u, fontSize: 36 * u, color, lineHeight: 40 * u }}>{card.suit}</Text>
        </>
      )}
      {wild && !joker ? (
        // small joker mark on wild cards
        <View style={{ position: 'absolute', left: 6 * u, top: 54 * u, width: 18 * u, height: 18 * u, borderRadius: 9 * u, backgroundColor: colors.joker, alignItems: 'center', justifyContent: 'center' }}>
          <Star size={11 * u} />
        </View>
      ) : null}
    </View>
  );
});

/** Face-down card in the player's chosen card-back theme. */
export const CardBack = memo(function CardBack({
  width, style, showMark = true,
}: { width: number; style?: StyleProp<ViewStyle>; showMark?: boolean }) {
  const { back } = useSettings();
  const h = width * CARD_RATIO;
  const u = width / 62;
  return (
    <View style={[styles.back, { width, height: h, borderRadius: 6 * u, padding: Math.max(2, 3 * u) }, style]}>
      <View style={{ flex: 1, borderRadius: 4 * u, borderWidth: 1, borderColor: '#E3C27A', overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: back.fill }}>
        {back.id === 'gold' ? (
          <>
            <View style={{ position: 'absolute', left: 3 * u, top: 3 * u, right: 3 * u, bottom: 3 * u, borderRadius: 3 * u, borderWidth: 1.5 * u, borderColor: '#8A5A12' }} />
            <View style={{ width: 30 * u, height: 30 * u, transform: [{ rotate: '45deg' }], borderWidth: 2 * u, borderColor: '#8A5A12', alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 16 * u, height: 16 * u, backgroundColor: '#8A5A12', opacity: 0.85 }} />
            </View>
          </>
        ) : back.id === 'noir' ? (
          // black back with a fine gold inner frame and a gold crown
          <>
            <View style={{ position: 'absolute', left: 3 * u, top: 3 * u, right: 3 * u, bottom: 3 * u, borderRadius: 3 * u, borderWidth: 1, borderColor: 'rgba(214,170,84,0.75)' }} />
            {showMark && width > 30 ? <MiniCrown width={24 * u} color="#D6AA54" /> : null}
          </>
        ) : <Hatch fill={back.fill} id={`hatch-${back.id}`} />}
        {back.id !== 'noir' && back.id !== 'gold' && showMark && width > 30 ? (
          <View
            style={{
              width: 26 * u, height: 26 * u, borderRadius: 13 * u, borderWidth: 1.5, borderColor: colors.gold,
              backgroundColor: back.deep, alignItems: 'center', justifyContent: 'center',
            }}
          >
            <Text style={{ fontFamily: fonts.display, fontSize: 13 * u, color: colors.goldBright }}>R</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    backgroundColor: CARD_CREAM,
    shadowColor: '#000',
    shadowOffset: { width: -2, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 5,
    overflow: 'hidden',
  },
  center: { alignItems: 'center', justifyContent: 'center' },
  back: {
    backgroundColor: CARD_CREAM,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 5,
  },
});
