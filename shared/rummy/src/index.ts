export * from './cards';
export * from './melds';

import { cardPoints, isWild, rankNumber, type Card, type Rank } from './cards';
import { arrange } from './melds';

/** Bot helper: should the bot take the open card instead of drawing blind? */
export function botWantsOpenCard(hand: Card[], open: Card | null, wildRank: Rank | null): boolean {
  if (!open) return false;
  if (isWild(open, wildRank)) return true;
  const before = arrange(hand, wildRank, 8000).points;
  const withIt = bestDiscard([...hand, open], wildRank);
  return withIt.pointsAfter < before - 1 && withIt.card.id !== open.id;
}

/** Bot helper: which card to throw so the remaining 13 cards score lowest. Never throws a wild card. */
export function bestDiscard(hand14: Card[], wildRank: Rank | null): { card: Card; pointsAfter: number } {
  let best: { card: Card; pointsAfter: number } | null = null;
  const seen = new Set<string>();
  for (const c of hand14) {
    const key = c.rank + c.suit;
    if (seen.has(key) || isWild(c, wildRank)) continue;
    seen.add(key);
    const rest = hand14.filter((x) => x.id !== c.id);
    const p = arrange(rest, wildRank, 8000).points;
    if (!best || p < best.pointsAfter || (p === best.pointsAfter && cardPoints(c, wildRank) > cardPoints(best.card, wildRank))) {
      best = { card: c, pointsAfter: p };
    }
  }
  return best ?? { card: hand14[hand14.length - 1], pointsAfter: arrange(hand14.slice(0, -1), wildRank).points };
}

// ---------------------------------------------------------------- hard bots


const near = (a: Card, b: Card) => {
  if (a.suit !== b.suit) return false;
  const d = Math.abs(rankNumber(a.rank) - rankNumber(b.rank));
  // A also sits next to K (Q-K-A)
  return d === 1 || d === 2 || (a.rank === 'A' && (b.rank === 'K' || b.rank === 'Q')) || (b.rank === 'A' && (a.rank === 'K' || a.rank === 'Q'));
};

/**
 * How far a 13-card hand is from a show, for a strong player (lower is better). Counts the cards
 * still needed: leftovers that already pair up or nearly run need one more card, loose ones two,
 * a loose wild fills a gap, and a missing pure / second sequence costs extra. Leftover points
 * only break ties, so the bot races to declare and sheds high cards on the way.
 */
export function evaluateHand(hand: Card[], wildRank: Rank | null): number {
  const r = arrange(hand, wildRank, 6000);
  if (r.valid) return -1000;
  const wilds = r.deadwood.filter((c) => isWild(c, wildRank)).length;
  const dead = r.deadwood.filter((c) => !isWild(c, wildRank));
  // pair leftovers into partial melds, preferring same-suit runs (they can become pure)
  const used = new Set<string>();
  let runPairs = 0, setPairs = 0, gapPairs = 0;
  for (const c of dead) {
    if (used.has(c.id)) continue;
    // a touching pair (5-6) has two ways to finish, a gapped one (5-7) only one
    const o = dead.find((x) => x.id !== c.id && !used.has(x.id) && near(x, c) && Math.abs(rankNumber(x.rank) - rankNumber(c.rank)) === 1)
      ?? dead.find((x) => x.id !== c.id && !used.has(x.id) && near(x, c));
    if (o) { used.add(c.id); used.add(o.id); runPairs++; if (Math.abs(rankNumber(o.rank) - rankNumber(c.rank)) !== 1) gapPairs++; }
  }
  for (const c of dead) {
    if (used.has(c.id)) continue;
    const o = dead.find((x) => x.id !== c.id && !used.has(x.id) && x.rank === c.rank && x.suit !== c.suit);
    if (o) { used.add(c.id); used.add(o.id); setPairs++; }
  }
  const singles = dead.length - used.size;
  let needs = runPairs + setPairs + singles * 2 - wilds + gapPairs * 0.3;
  const pure = r.melds.filter((m) => m.type === 'pure').length;
  const seqs = r.melds.filter((m) => m.type !== 'set').length;
  if (pure === 0) needs += runPairs > 0 ? 1 : 3;
  if (seqs < 2) needs += runPairs + (pure ? 0 : -1) > 0 ? 0.5 : 1.5;
  const pts = dead.reduce((n, c) => n + cardPoints(c, wildRank), 0);
  return Math.max(0, needs) * 10 + pts * 0.12;
}

/** Hard bot: which card to throw. Avoids feeding cards the next player has been collecting. */
export function hardDiscard(hand14: Card[], wildRank: Rank | null, avoid: Card[] = []): Card {
  let best: { card: Card; s: number } | null = null;
  const seen = new Set<string>();
  for (const c of hand14) {
    const key = c.rank + c.suit;
    if (seen.has(key) || isWild(c, wildRank)) continue;
    seen.add(key);
    let s = evaluateHand(hand14.filter((x) => x.id !== c.id), wildRank);
    // don't hand the next player what they are picking up
    if (avoid.some((a) => a.rank === c.rank || near(a, c))) s += 4;
    if (!best || s < best.s || (s === best.s && cardPoints(c, wildRank) > cardPoints(best.card, wildRank))) best = { card: c, s };
  }
  return best?.card ?? hand14[hand14.length - 1];
}

/** Hard bot: take the open card when it makes the hand better than a blind draw is likely to. */
export function hardWantsOpen(hand13: Card[], open: Card | null, wildRank: Rank | null): boolean {
  if (!open) return false;
  if (isWild(open, wildRank)) return true;
  const now = evaluateHand(hand13, wildRank);
  const withIt = [...hand13, open];
  const throwAway = hardDiscard(withIt, wildRank);
  if (throwAway.id === open.id) return false;
  return evaluateHand(withIt.filter((c) => c.id !== throwAway.id), wildRank) < now - 4;
}

/** Hard bot: give up a hopeless hand on the first turn (cheaper than a full loss). */
export function hardWantsDrop(hand13: Card[], wildRank: Rank | null): boolean {
  if (hand13.some((c) => isWild(c, wildRank))) return false;
  // any pure sequence, or two cards that could become one?
  for (const a of hand13) for (const b of hand13) if (a.id !== b.id && near(a, b)) return false;
  return true;
}
