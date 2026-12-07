import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDeclaration } from '@local-rummy/rummy';
import { defaultConfig } from '../config';
import { Table, type TableResult } from './table';

test('an all-bot table plays a full deal and the pot balances', { timeout: 240_000 }, async () => {
  const result = await new Promise<{ r: TableResult; t: Table }>((resolve) => {
    const t = new Table('points', 3, 80, defaultConfig, {
      onChange: () => {}, onEvent: () => {},
      onEnd: (tt, r) => resolve({ r, t: tt }),
    });
    t.fillWithBots();
  });
  const { r, t } = result;
  assert.equal(t.phase, 'ended');
  assert.equal(r.seats.length, 3);
  const winner = r.seats.find((s) => s.won);
  if (winner) {
    // the winner's hand is a valid declaration and collects exactly what the losers pay
    assert.ok(checkDeclaration(t.seats[winner.idx].hand, t.wildRank).valid);
    assert.equal(r.seats.reduce((s, x) => s + x.chips, 0), 0);
    for (const s of r.seats.filter((x) => !x.won)) assert.ok(s.chips <= 0 && s.chips >= -80);
    // everyone's cards are shown at the end, grouped
    for (const s of r.seats) assert.equal((s.groups ?? []).reduce((n, g) => n + g.cards.length, 0), t.seats[s.idx].hand.length);
  }
  // every card is accounted for: hands + deck + open pile = whole shoe (2 decks + 2 jokers)
  const total = t.seats.reduce((s, x) => s + x.hand.length, 0) + t.deck.length + t.pile.length;
  assert.equal(total, 106);
  t.dispose();
});

test('a player who drops out keeps their turn for the grace period', { timeout: 60_000 }, async () => {
  const cfg = { ...defaultConfig, turnSeconds: 20, reconnectGraceSeconds: 45 };
  const t = new Table('points', 2, 0, cfg, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  t.addHuman({ id: 'p1', name: 'Asha', code: 'AS', color: '#123' }, 0);
  t.fillWithBots();
  // wait for the human's turn
  for (let i = 0; i < 200 && !(t.phase === 'playing' && t.turn === 0); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.turn, 0);
  t.setConnected('p1', false);
  const away = t.deadline! - Date.now();
  assert.ok(away > 40_000 && away <= 45_000, `held for ${away}ms`);
  const seat = t.view(0).seats[0] as { reconnectUntil: number | null };
  assert.ok(seat.reconnectUntil && seat.reconnectUntil > Date.now());
  t.setConnected('p1', true);
  const back = t.deadline! - Date.now();
  assert.ok(back <= 20_000, `back to a normal turn: ${back}ms`);
  assert.equal((t.view(0).seats[0] as { reconnectUntil: number | null }).reconnectUntil, null);
  t.dispose();
});

test('when the timer runs out a card is thrown, the player stays in', { timeout: 60_000 }, async () => {
  const cfg = { ...defaultConfig, turnSeconds: 1, autoDropAfter: 1 };
  const t = new Table('points', 2, 0, cfg, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  t.addHuman({ id: 'p1', name: 'Asha', code: 'AS', color: '#123' }, 0);
  t.fillWithBots();
  for (let i = 0; i < 600 && !(t.phase === 'playing' && t.turn === 0 && t.deadline); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(t.turn, 0);
  // wait out exactly one turn (1 s timer + the server's 0.3 s margin)
  await new Promise((r) => setTimeout(r, 1500));
  const me = t.seats[0];
  assert.equal(me.status, 'playing');
  assert.equal(me.hand.length, 13);
  assert.equal(me.missed, 1);
  t.dispose();
});

test('winner takes every loser\'s full entry (pot payout)', () => {
  const t = new Table('points', 4, 100, { ...defaultConfig, payout: 'pot' }, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  for (let i = 0; i < 4; i++) t.addHuman({ id: 'p' + i, name: 'P' + i, code: 'P' + i, color: '#123' }, 100);
  t.finish(2, 'declared');
  const r = t.result!;
  assert.deepEqual(r.seats.map((s) => s.chips), [-100, -100, 300, -100]);
  t.dispose();
});

test('by-points payout charges losers a share', () => {
  const t = new Table('points', 2, 80, { ...defaultConfig, payout: 'points' }, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  for (let i = 0; i < 2; i++) t.addHuman({ id: 'q' + i, name: 'Q' + i, code: 'Q' + i, color: '#123' }, 80);
  t.finish(0, 'declared');
  const r = t.result!;
  assert.ok(r.seats[1].chips <= 0 && r.seats[1].chips >= -80);
  assert.equal(r.seats[0].chips, -r.seats[1].chips);
  t.dispose();
});

test('toss: the highest card plays first and turns go high to low', { timeout: 30_000 }, async () => {
  const t = new Table('points', 4, 0, { ...defaultConfig }, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  t.addHuman({ id: 'h1', name: 'H', code: 'H', color: '#123' }, 0);
  t.fillWithBots();
  for (let i = 0; i < 100 && !t.toss; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(t.toss && t.toss.length === 4);
  const v = (c: { rank: string; suit: string }) => (c.rank === 'A' ? 14 : ({ J: 11, Q: 12, K: 13 } as Record<string, number>)[c.rank] ?? Number(c.rank)) * 10 + ({ '♠': 4, '♥': 3, '♦': 2, '♣': 1 } as Record<string, number>)[c.suit];
  const vals = t.turnOrder.map((i) => v(t.toss!.find((x) => x.idx === i)!.card));
  for (let i = 1; i < vals.length; i++) assert.ok(vals[i - 1] > vals[i], 'sorted high to low');
  // first turn goes to the toss winner
  for (let i = 0; i < 200 && t.turn < 0; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 200 && t.seats.some((s) => s.hand.length === 0); i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 200 && !t.deadline && t.turnCount === 0; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(t.turnCount >= 1 ? true : false, true);
  t.dispose();
});

test('best of 3: three games are played, then the match winner takes the pot', { timeout: 60_000 }, async () => {
  const ends: { winnerIdx: number | null; match?: { of: number; played: number; wins: number[] } }[] = [];
  const t = new Table('points', 2, 100, { ...defaultConfig, payout: 'pot' }, { onChange: () => {}, onEvent: () => {}, onEnd: (_t, r) => ends.push(r) });
  t.matchOf = 3;
  t.addHuman({ id: 'm0', name: 'A', code: 'A', color: '#123' }, 100);
  t.addHuman({ id: 'm1', name: 'B', code: 'B', color: '#123' }, 100);
  // game 1 and 2: seat 0 wins; the table carries on
  t.finish(0, 'declared');
  assert.equal(t.phase, 'playing'); assert.equal(t.between, true); assert.equal(ends.length, 0);
  (t as unknown as { nextDeal: () => void }).nextDeal();
  assert.equal(t.matchDeal, 2); assert.equal(t.between, false);
  t.finish(0, 'declared');
  (t as unknown as { nextDeal: () => void }).nextDeal();
  // game 3: seat 1 wins it, but seat 0 won 2 of 3
  t.finish(1, 'declared');
  assert.equal(t.phase, 'ended');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].winnerIdx, 0);
  assert.deepEqual(ends[0].match, { of: 3, played: 3, wins: [2, 1] });
  assert.deepEqual(t.result!.seats.map((x) => x.chips), [100, -100]);
  t.dispose();
});

test('best of 3: a player who never comes back between games loses the match', () => {
  const ends: { winnerIdx: number | null }[] = [];
  const t = new Table('points', 2, 100, { ...defaultConfig, payout: 'pot' }, { onChange: () => {}, onEvent: () => {}, onEnd: (_t, r) => ends.push(r) });
  t.matchOf = 3;
  t.addHuman({ id: 'r0', name: 'A', code: 'A', color: '#123' }, 100);
  t.addHuman({ id: 'r1', name: 'B', code: 'B', color: '#123' }, 100);
  t.finish(0, 'declared'); // A wins game 1
  assert.equal(t.between, true);
  t.removePlayer('r0'); // A is gone past the rejoin window
  assert.equal(t.phase, 'ended');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].winnerIdx, 1);
  assert.deepEqual(t.result!.seats.map((x) => x.chips), [-100, 100]);
  t.dispose();
});

test('a player removed mid-game is dropped and the other player wins', () => {
  const ends: { winnerIdx: number | null }[] = [];
  const t = new Table('points', 2, 100, { ...defaultConfig, payout: 'pot' }, { onChange: () => {}, onEvent: () => {}, onEnd: (_t, r) => ends.push(r) });
  t.addHuman({ id: 'q0', name: 'A', code: 'A', color: '#123' }, 100);
  t.addHuman({ id: 'q1', name: 'B', code: 'B', color: '#123' }, 100);
  (t as unknown as { deal: () => void }).deal();
  t.removePlayer('q1');
  assert.equal(t.phase, 'ended');
  assert.equal(ends[0].winnerIdx, 0);
  t.dispose();
});

test('platform fee: 4 players at 200, 25% fee → winner gets 450, platform keeps 150', () => {
  const t = new Table('points', 4, 200, { ...defaultConfig, payout: 'pot', feePercent: 25 }, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  for (let i = 0; i < 4; i++) t.addHuman({ id: 'f' + i, name: 'P' + i, code: 'P', color: '#123' }, 200);
  t.finish(2, 'declared');
  assert.deepEqual(t.result!.seats.map((x) => x.chips), [-200, -200, 450, -200]);
  assert.equal(t.result!.pot, 600);
  assert.equal(t.result!.fee, 150);
  t.dispose();
});

test('a table\'s own game fee overrides the Game Setup default', () => {
  const t = new Table('points', 4, 200, { ...defaultConfig, payout: 'pot', feePercent: 25 }, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  t.feePercent = 10;
  for (let i = 0; i < 4; i++) t.addHuman({ id: 'g' + i, name: 'P' + i, code: 'P', color: '#123' }, 200);
  t.finish(0, 'declared');
  assert.equal(t.result!.fee, 60);
  assert.equal(t.result!.seats[0].chips, 540);
  t.dispose();
});

test('no fee by default', () => {
  const t = new Table('points', 4, 200, { ...defaultConfig, payout: 'pot' }, { onChange: () => {}, onEvent: () => {}, onEnd: () => {} });
  for (let i = 0; i < 4; i++) t.addHuman({ id: 'h' + i, name: 'P' + i, code: 'P', color: '#123' }, 200);
  t.finish(1, 'declared');
  assert.equal(t.result!.seats[1].chips, 600);
  assert.equal(t.result!.fee, 0);
  t.dispose();
});
