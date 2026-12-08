/**
 * One rummy table: seats, cards, turns and timers. Pure game logic, no database or sockets.
 * The manager wires it to Socket.io and the wallet through the callbacks in `TableHooks`.
 */
import { randomInt } from 'node:crypto';
import {
  arrange, bestDiscard, rankNumber, botWantsOpenCard, hardDiscard, hardWantsDrop, hardWantsOpen, buildShoe, checkDeclaration, decksFor, hasPureSequence, label, shuffle, sortHand,
  type Card, type Rank,
} from '@local-rummy/rummy';
import type { GameConfig, ModeId } from '../config';

/** 'out': knocked out of a Pool 101 match (101 points or more); 'left': left the table or the match. */
export type SeatStatus = 'playing' | 'dropped' | 'invalid' | 'left' | 'out';

export interface Seat {
  idx: number;
  kind: 'human' | 'bot';
  playerId?: string;
  name: string;
  code: string;
  color: string;
  /** Emoji avatar, or a photo path (/api/avatars/…); null shows initials. */
  avatar?: string | null;
  photo?: string | null;
  /** When a person sat down (ms). */
  joinedAt?: number;
  hand: Card[];
  status: SeatStatus;
  drawn: boolean;
  /** Closed-joker tables: this player has had a pure sequence, so they may see the wild joker. */
  sawJoker?: boolean;
  missed: number;
  moves: number;
  dropPoints?: number;
  lastThrown?: Card;
  connected: boolean;
  /** When this player's connection dropped (ms); cleared when they come back. */
  awaySince?: number;
  /** When they last went away (kept after they come back, for the rejoin countdown). */
  lastAwaySince?: number;
  /** Cards this player took from the open pile (hard bots avoid feeding them). */
  openPicks?: Card[];
  /** Turns this player has started in this deal. */
  turnsTaken?: number;
  escrow: number;
}

export interface SeatResult {
  idx: number; name: string; code: string; color: string; avatar?: string | null; photo?: string | null; kind: Seat['kind']; playerId?: string;
  points: number; chips: number; won: boolean; status: SeatStatus; melds?: Card[][];
  /** Every card the player held at the end, grouped: melds first, then the cards left over. */
  groups?: { type: 'pure' | 'impure' | 'set' | 'none'; cards: Card[] }[];
}
export interface TableResult {
  winnerIdx: number | null; reason: string; seats: SeatResult[]; wild: Card | null;
  /** Best-of-N match: games played and games won per seat (points are then match totals). */
  /** kind: 'best' (best of N), 'pool' (Pool 101, of = 0) or 'deals'. points: totals (Pool: towards 101); chips: Deals match chips. */
  match?: { kind: 'best' | 'pool' | 'deals'; of: number; played: number; wins: number[]; points: number[]; limit?: number; out?: boolean[]; chips?: number[] };
  /** What the losers paid in total, and the platform fee kept from it (the winner gets pot - fee). */
  pot?: number; fee?: number; feePercent?: number;
}
/** Pool 101: a player with this many points or more is out. */
export const POOL_LIMIT = 101;

/** Short summary of one game inside a match, shown between games. */
export interface DealSummary { deal: number; winnerIdx: number | null; winnerName: string | null; points: { idx: number; points: number }[]; /** Pool 101: seats knocked out by this deal. */ knocked?: number[] }

export type TableEvent =
  | { type: 'dealt'; order: number[]; perSeat: number }
  | { type: 'toss'; cards: { idx: number; card: Card }[]; order: number[] }
  | { type: 'wild'; card: Card | null }
  | { type: 'turn'; seat: number; deadline: number | null }
  | { type: 'drew'; seat: number; from: 'deck' | 'open'; card?: Card }
  | { type: 'discarded'; seat: number; card: Card }
  | { type: 'dropped'; seat: number; points: number }
  | { type: 'declared'; seat: number; valid: boolean; reason?: string }
  | { type: 'timeout'; seat: number }
  | { type: 'chat'; seat: number; text: string }
  | { type: 'dealOver'; summary: DealSummary }
  | { type: 'ended'; result: TableResult };

export interface TableHooks {
  /** Something changed: send each human their own view. */
  onChange(t: Table): void;
  onEvent(t: Table, e: TableEvent): void;
  /** The deal is over; settle chips and save history. */
  onEnd(t: Table, r: TableResult): void;
}

const BOT_NAMES = [
  ['Arjun', 'AR', '#8C3B2E'], ['Meera', 'ME', '#3B5E8C'], ['Kabir', 'KB', '#5C3B7A'], ['Sana', 'SN', '#2E6E8C'],
  ['Dev', 'DV', '#8C6A2E'], ['Priya', 'PR', '#7A3B5C'], ['Tejas', 'TJ', '#4A7A3B'], ['Ananya', 'AN', '#8C2E4A'],
  ['Vikram', 'VK', '#3B4A8C'], ['Isha', 'IS', '#6B4A1F'], ['Rahul', 'RH', '#2E5E4A'], ['Neel', 'NL', '#5E2E6B'],
] as const;

const cryptoRng = () => randomInt(0, 2 ** 32) / 2 ** 32;

/** How long the toss cards stay on screen before the deal. */
const TOSS_MS = 4800;
/** Best of N: how long the last game's result shows before the next game. */
const NEXT_GAME_MS = 6000;

export class Table {
  /** Short unique code, e.g. T-7K3QZ, shown in the app and admin and stored with chip moves. */
  readonly id = `T-${randomInt(36 ** 4, 36 ** 5).toString(36).toUpperCase()}`;
  phase: 'waiting' | 'playing' | 'ended' = 'waiting';
  seats: Seat[] = [];
  deck: Card[] = [];
  /** Open pile; the last card is the one players can pick. */
  pile: { card: Card; by: number }[] = [];
  wild: Card | null = null;
  wildRank: Rank | null = null;
  turn = -1;
  deadline: number | null = null;
  turnCount = 0;
  readonly createdAt = Date.now();
  startedAt = 0;
  lastActionAt = Date.now();
  result: TableResult | null = null;
  /** Best of N: how many games this table plays, which one is on, and the running score. */
  matchOf = 1;
  /** Deals rummy: the chips each player has in the match (they start equal; losers pay their points to the deal winner). */
  matchChips: number[] = [];
  /** Platform fee for this table (set by the admin when creating it); otherwise the Game Setup default. */
  feePercent: number | null = null;
  /** Points tables with a point value: losers pay their points x this (the entry is 80 x this). */
  pointValue: number | null = null;
  matchDeal = 1;
  matchWins: number[] = [];
  matchPoints: number[] = [];
  /** Between two games of a match (the last game's summary is on screen). */
  between = false;
  lastDeal: DealSummary | null = null;
  /** Set for Play with Friends tables: the code friends type to join. Never matched by quick seating. */
  privateCode: string | null = null;
  /** Player who created a private table; only they can start it. */
  hostId: string | null = null;
  /** Set for admin code tables (code_tables.id). */
  codeTableId: number | null = null;
  /** 'closed': the wild joker stays hidden from a player until their hand has a pure sequence. */
  jokerMode: 'open' | 'closed' = 'open';
  /** Admin code tables with auto-start off: wait for the admin even when every seat is filled. */
  holdStart = false;
  /** Players the admin invited to this code table (and whether they declined). */
  invitees: { playerId: string; code: string; name: string; avatar: string | null; photo: string | null; declined?: boolean }[] = [];
  private timers = new Set<NodeJS.Timeout>();
  /** True while the server plays a turn for a timed-out player. */
  private autoPlaying = false;
  private turnTimer: NodeJS.Timeout | null = null;

  constructor(
    readonly mode: ModeId,
    /** Seats at the table. A private table can shrink to the players present when the host starts early. */
    public size: number,
    readonly entry: number,
    readonly cfg: GameConfig,
    private hooks: TableHooks,
  ) {}

  get humans() { return this.seats.filter((s) => s.kind === 'human'); }
  get active() { return this.seats.filter((s) => s.status === 'playing'); }
  get isFull() { return this.seats.length >= this.size; }
  get solo() { return this.size === 1; }
  /** Pool 101: deals go on until one player is left under 101 points. */
  get pool() { return this.mode === 'pool' && !this.solo; }
  /** Deals rummy: a fixed number of deals (matchOf, at least 2); the most chips at the end wins. */
  get deals() { return this.mode === 'deals' && !this.solo; }
  /** Several deals with the same players: best of N, Pool 101 or Deals. */
  get isMatch() { return this.pool || this.deals || this.matchOf > 1; }
  /** Out of the match for good (left, or knocked out in Pool 101). */
  private gone(s: Seat) { return s.status === 'left' || s.status === 'out'; }

  seatOf(playerId: string) { return this.seats.find((s) => s.playerId === playerId && s.kind === 'human'); }

  addHuman(p: { id: string; name: string; code: string; color: string; avatar?: string | null; photo?: string | null }, escrow: number): Seat {
    if (this.phase !== 'waiting' || this.isFull) throw new Error('Table is not open');
    const seat: Seat = { idx: this.seats.length, kind: 'human', playerId: p.id, name: p.name, code: p.code, color: p.color, avatar: p.avatar ?? null, photo: p.photo ?? null, joinedAt: Date.now(), hand: [], status: 'playing', drawn: false, missed: 0, moves: 0, connected: true, escrow };
    this.seats.push(seat);
    this.touch();
    if (this.isFull && !this.holdStart) this.start();
    return seat;
  }

  /** Removes a seat before the deal starts. Returns the seat so its escrow can be refunded. */
  removeWaiting(playerId: string): Seat | undefined {
    if (this.phase !== 'waiting') return undefined;
    const s = this.seatOf(playerId);
    if (!s) return undefined;
    this.seats = this.seats.filter((x) => x !== s).map((x, i) => ({ ...x, idx: i }));
    this.touch();
    return s;
  }

  fillWithBots() {
    if (this.phase !== 'waiting') return;
    const used = new Set(this.seats.map((s) => s.code));
    for (const [name, code, color] of BOT_NAMES) {
      if (this.isFull) break;
      if (used.has(code)) continue;
      this.seats.push({ idx: this.seats.length, kind: 'bot', name, code, color, hand: [], status: 'playing', drawn: false, missed: 0, moves: 0, connected: true, escrow: 0 });
    }
    if (this.isFull) this.start();
  }

  /**
   * Private tables: the host starts the deal. With fillAi the empty seats get AI players;
   * otherwise the table shrinks to the people already seated (at least 2).
   */
  startNow(fillAi: boolean): string | null {
    if (this.phase !== 'waiting') return 'The game has already started.';
    if (fillAi) { this.fillWithBots(); return null; }
    if (this.seats.length < 2) return this.codeTableId ? 'At least 2 players must join before the game can start.' : 'Wait for at least one friend, or start with AI players.';
    this.size = this.seats.length;
    this.start();
    return null;
  }

  /** Toss before the deal: one face-up card each; the highest plays first and turns go high → low. */
  toss: { idx: number; card: Card }[] | null = null;
  /** Seat indexes in playing order (from the toss). */
  turnOrder: number[] = [];

  private start() {
    if (this.deals && this.matchOf < 2) this.matchOf = 2;
    if (this.deals && !this.matchChips.length) this.matchChips = this.seats.map(() => 80 * this.seats.length);
    this.phase = 'playing';
    this.startedAt = Date.now();
    // toss: a fresh deck, one card each (no printed jokers); A is high, ties go ♠ > ♥ > ♦ > ♣
    const tossDeck = shuffle(buildShoe(1, false), cryptoRng);
    const SUIT_RANK: Record<string, number> = { '♠': 4, '♥': 3, '♦': 2, '♣': 1 };
    const value = (c: Card) => (c.rank === 'A' ? 14 : rankNumber(c.rank)) * 10 + (SUIT_RANK[c.suit] ?? 0);
    this.toss = this.seats.map((s) => ({ idx: s.idx, card: tossDeck.pop()! }));
    this.turnOrder = [...this.toss].sort((a, b) => value(b.card) - value(a.card)).map((t) => t.idx);
    this.hooks.onEvent(this, { type: 'toss', cards: this.toss, order: this.turnOrder });
    this.hooks.onChange(this);
    // let everyone see the toss, then deal
    this.later(this.solo ? 0 : TOSS_MS, () => this.deal());
  }

  private deal() {
    if (this.phase !== 'playing') return;
    this.deck = shuffle(buildShoe(decksFor(this.size), this.cfg.printedJokers), cryptoRng);
    for (let r = 0; r < 13; r++) for (const s of this.seats) if (s.status === 'playing') s.hand.push(this.deck.pop()!);
    this.seats.forEach((s) => { s.hand = sortHand(s.hand); });
    // the card under the deck decides the wild rank; a printed joker means aces are wild
    // it stays face up at the bottom of the deck (index 0 is drawn last)
    this.wild = this.deck[0];
    this.wildRank = this.wild.rank === 'JK' ? 'A' : this.wild.rank;
    const first = this.drawFromDeck();
    this.pile.push({ card: first, by: -1 });
    const order = this.seats.filter((s) => s.status === 'playing').map((s) => s.idx);
    this.hooks.onEvent(this, { type: 'dealt', order, perSeat: 13 });
    // closed joker: nobody is shown the card now; each player sees it in their own view once unlocked
    this.hooks.onEvent(this, { type: 'wild', card: this.jokerMode === 'closed' ? null : this.wild });
    this.hooks.onChange(this);
    // give the apps time to play the shuffle and deal animation
    const total = 13 * this.size;
    const gap = Math.max(16, Math.min(80, Math.round(2200 / total)));
    const dealMs = 2500 + total * gap; // matches the riffle + deal animation in the app
    const opener = this.turnOrder.find((i) => this.seats[i]?.status === 'playing');
    this.later(dealMs, () => this.beginTurn(opener ?? randomInt(0, this.size)));
  }

  private drawFromDeck(): Card {
    if (this.deck.length <= 1) {
      // reshuffle the open pile, keeping its top card
      const top = this.pile.pop();
      const rest = this.pile.map((p) => p.card);
      this.pile = top ? [top] : [];
      this.deck = [...this.deck, ...shuffle(rest, cryptoRng)];
    }
    return this.deck.pop()!;
  }

  private beginTurn(idx: number) {
    if (this.phase !== 'playing') return;
    const s = this.seats[idx];
    this.turn = idx;
    s.drawn = false;
    this.turnCount++;
    // a player who just lost connection keeps their turn for the rest of the grace period
    const ms = Math.max(this.cfg.turnSeconds * 1000, s.kind === 'human' && !s.connected ? this.graceLeft(s) : 0);
    this.deadline = this.solo ? null : Date.now() + ms;
    this.hooks.onEvent(this, { type: 'turn', seat: idx, deadline: this.deadline });
    this.hooks.onChange(this);
    this.clearTurnTimer();
    s.turnsTaken = (s.turnsTaken ?? 0) + 1;
    if (s.kind === 'bot') this.later(550 + randomInt(0, 650), () => this.botPlay(idx));
    else if (this.deadline) this.armTurnTimer(idx);
  }

  private armTurnTimer(idx: number) {
    this.clearTurnTimer();
    if (this.deadline) this.turnTimer = setTimeout(() => this.onTimeout(idx), Math.max(0, this.deadline - Date.now()) + 300);
  }

  /** Milliseconds left of a disconnected player's grace period. */
  private graceLeft(s: Seat) {
    if (s.connected || !s.awaySince) return 0;
    return Math.max(0, (this.cfg.reconnectGraceSeconds ?? 90) * 1000 - (Date.now() - s.awaySince));
  }

  private nextTurn() {
    if (this.phase !== 'playing') return;
    if (this.active.length <= 1 && !this.solo) { this.finish(this.active[0]?.idx ?? null, 'others_dropped'); return; }
    // turns follow the toss order (highest card first, then down)
    const order = this.turnOrder.length === this.size ? this.turnOrder : this.seats.map((s) => s.idx);
    const pos = order.indexOf(this.turn);
    for (let k = 1; k <= this.size; k++) {
      const i = order[(pos + k) % this.size];
      if (this.seats[i].status === 'playing') { this.later(this.seats[i].kind === 'bot' ? 200 : 100, () => this.beginTurn(i)); return; }
    }
  }

  private onTimeout(idx: number) {
    if (this.turn !== idx || this.phase !== 'playing') return;
    const s = this.seats[idx];
    // counts missed turns in a row; playing a turn yourself resets it
    s.missed++;
    this.hooks.onEvent(this, { type: 'timeout', seat: idx });
    // only drop after several timeouts in a row (never on the first one)
    if (s.missed >= Math.max(3, this.cfg.autoDropAfter)) { this.drop(idx); return; }
    // time's up: draw if needed, then throw a card for them so the game goes on
    this.autoPlaying = true;
    try {
      if (!s.drawn) this.draw(idx, 'deck');
      // throw the highest-value non-wild card so the timed-out player loses the least
      const pick = bestDiscard(s.hand, this.wildRank).card;
      this.discard(idx, pick.id);
    } finally { this.autoPlaying = false; }
  }

  // ---------- player actions (each returns an error message or null) ----------

  private check(idx: number): string | null {
    if (this.phase !== 'playing') return 'The deal is not running.';
    if (this.turn !== idx) return 'It is not your turn.';
    if (this.seats[idx]?.status !== 'playing') return 'You are out of this deal.';
    return null;
  }

  draw(idx: number, from: 'deck' | 'open'): string | null {
    const err = this.check(idx);
    if (err) return err;
    const s = this.seats[idx];
    if (s.drawn) return 'You already drew a card.';
    let card: Card;
    if (from === 'open') {
      const top = this.pile[this.pile.length - 1];
      if (!top) return 'The open pile is empty.';
      card = this.pile.pop()!.card;
    } else card = this.drawFromDeck();
    s.hand.push(card);
    s.drawn = true;
    if (!this.autoPlaying) s.missed = 0;
    if (from === 'open') (s.openPicks ??= []).push(card);
    this.touch();
    // others only learn which card was taken from the open pile
    this.hooks.onEvent(this, { type: 'drew', seat: idx, from, card: from === 'open' ? card : undefined });
    this.hooks.onChange(this);
    return null;
  }

  discard(idx: number, cardId: string): string | null {
    const err = this.check(idx);
    if (err) return err;
    const s = this.seats[idx];
    if (!s.drawn) return 'Draw a card first.';
    const k = s.hand.findIndex((c) => c.id === cardId);
    if (k < 0) return 'That card is not in your hand.';
    const [card] = s.hand.splice(k, 1);
    s.drawn = false;
    s.moves++;
    s.lastThrown = card;
    this.pile.push({ card, by: idx });
    this.touch();
    this.hooks.onEvent(this, { type: 'discarded', seat: idx, card });
    this.hooks.onChange(this);
    this.clearTurnTimer();
    this.nextTurn();
    return null;
  }

  /** Throws `cardId` to finish and shows the remaining 13 cards. */
  declare(idx: number, cardId: string): string | null {
    const err = this.check(idx);
    if (err) return err;
    const s = this.seats[idx];
    if (!s.drawn) return 'Draw a card first.';
    const k = s.hand.findIndex((c) => c.id === cardId);
    if (k < 0) return 'That card is not in your hand.';
    const rest = s.hand.filter((c) => c.id !== cardId);
    const check = checkDeclaration(rest, this.wildRank);
    this.hooks.onEvent(this, { type: 'declared', seat: idx, valid: check.valid, reason: check.reason });
    if (check.valid) {
      const [card] = s.hand.splice(k, 1);
      this.pile.push({ card, by: idx });
      this.finish(idx, 'declared');
      return null;
    }
    if (this.solo) return check.reason ?? 'That is not a valid declaration yet.';
    // wrong declaration: full penalty and out of the deal
    s.status = 'invalid';
    s.dropPoints = this.cfg.drops.full;
    s.drawn = false;
    this.hooks.onChange(this);
    this.clearTurnTimer();
    this.nextTurn();
    return null;
  }

  drop(idx: number): string | null {
    if (this.phase !== 'playing') return 'The deal is not running.';
    const s = this.seats[idx];
    if (!s || s.status !== 'playing') return 'You are out of this deal.';
    if (this.solo) { this.finish(null, 'left'); return null; }
    const points = s.moves === 0 && !s.drawn ? this.cfg.drops.first : this.cfg.drops.middle;
    s.status = 'dropped';
    s.dropPoints = points;
    // a drawn card goes back on the open pile
    if (s.drawn && s.hand.length === 14) { const c = s.hand.pop()!; this.pile.push({ card: c, by: idx }); }
    s.drawn = false;
    this.touch();
    this.hooks.onEvent(this, { type: 'dropped', seat: idx, points });
    this.hooks.onChange(this);
    if (this.turn === idx) { this.clearTurnTimer(); this.nextTurn(); }
    else if (this.active.length <= 1) this.finish(this.active[0]?.idx ?? null, 'others_dropped');
    return null;
  }

  /** Milliseconds a returning player has left to get back into the game. */
  rejoinLeftMs(playerId: string) {
    const s = this.seatOf(playerId);
    const since = s?.awaySince ?? s?.lastAwaySince ?? Date.now();
    return Math.max(0, (this.cfg.reconnectGraceSeconds ?? 90) * 1000 - (Date.now() - since));
  }

  /** Set while a match ends early between games (its last game is already scored). */
  private closing = false;

  /**
   * A player who left, or stayed away past the rejoin window: out of this game and the
   * rest of the match. Ends the match if fewer than two players are left.
   */
  removePlayer(playerId: string) {
    const s = this.seatOf(playerId);
    if (!s || this.gone(s) || this.phase !== 'playing') return;
    if (this.solo) { this.finish(null, 'left'); return; }
    if (!this.between && s.status === 'playing') this.drop(s.idx);
    s.status = 'left';
    if (this.phase === 'playing' && this.between) {
      const stillIn = this.seats.filter((x) => !this.gone(x));
      if (stillIn.length < 2) {
        this.closing = true;
        this.between = false;
        this.finish(stillIn[0]?.idx ?? null, 'others_left');
        return;
      }
    }
    this.hooks.onChange(this);
  }

  chat(idx: number, text: string) {
    if (!this.cfg.quickChat) return;
    this.hooks.onEvent(this, { type: 'chat', seat: idx, text: text.slice(0, 40) });
  }

  setConnected(playerId: string, on: boolean) {
    const s = this.seatOf(playerId);
    if (!s || s.connected === on) { if (s) this.hooks.onChange(this); return; }
    s.connected = on;
    if (on) s.lastAwaySince = s.awaySince;
    s.awaySince = on ? undefined : Date.now();
    // their turn right now: hold it for the grace period, or back to a normal turn once they return
    if (this.phase === 'playing' && this.turn === s.idx && this.deadline) {
      const now = Date.now();
      const next = on ? Math.min(this.deadline, now + this.cfg.turnSeconds * 1000) : Math.max(this.deadline, now + this.graceLeft(s));
      if (next !== this.deadline) {
        this.deadline = next;
        this.hooks.onEvent(this, { type: 'turn', seat: s.idx, deadline: this.deadline });
        this.armTurnTimer(s.idx);
      }
    }
    this.hooks.onChange(this);
  }

  // ---------- bots ----------

  private botPlay(idx: number) {
    if (this.turn !== idx || this.phase !== 'playing') return;
    const s = this.seats[idx];
    const hard = (this.cfg.botLevel ?? 'hard') === 'hard';
    const top = this.pile[this.pile.length - 1]?.card ?? null;
    // hard bots give up a hopeless opening hand instead of losing the full 80
    if (hard && s.turnsTaken === 1 && this.active.length > 2 && hardWantsDrop(s.hand, this.wildRank)) { this.drop(idx); return; }
    const takeOpen = hard ? hardWantsOpen(s.hand, top, this.wildRank) : botWantsOpenCard(s.hand, top, this.wildRank);
    this.draw(idx, takeOpen ? 'open' : 'deck');
    this.later(300 + randomInt(0, 400), () => {
      if (this.turn !== idx || this.phase !== 'playing') return;
      // the next player's open-pile pickups show what they collect
      let next = null as Seat | null;
      const ord = this.turnOrder.length === this.size ? this.turnOrder : this.seats.map((x) => x.idx);
      for (let k = 1; k < this.size && !next; k++) { const o = this.seats[ord[(ord.indexOf(idx) + k) % this.size]]; if (o.status === 'playing') next = o; }
      const card = hard ? hardDiscard(s.hand, this.wildRank, next?.openPicks ?? []) : bestDiscard(s.hand, this.wildRank).card;
      const rest = s.hand.filter((c) => c.id !== card.id);
      if (arrange(rest, this.wildRank).valid) this.declare(idx, card.id);
      else this.discard(idx, card.id);
    });
  }

  // ---------- ending ----------

  finish(winnerIdx: number | null, reason: string) {
    if (this.phase === 'ended' || (this.between && reason !== 'cancelled')) return;
    this.clearAll();
    this.between = false;
    // this game: everyone's points and their final cards, arranged the best way
    const game = this.seats.map((s) => {
      const won = s.idx === winnerIdx;
      const a = arrange(s.hand, this.wildRank);
      const groups: SeatResult['groups'] = [
        ...a.melds.map((m) => ({ type: m.type, cards: m.cards })),
        ...(a.deadwood.length ? [{ type: 'none' as const, cards: sortHand(a.deadwood) }] : []),
      ];
      const points = won ? 0 : s.dropPoints != null ? s.dropPoints : a.points;
      const melds = won || s.dropPoints == null ? a.melds.map((m) => m.cards) : undefined;
      return { s, won, points, groups, melds };
    });

    // several deals (best of N, Pool 101, Deals): keep score and play the next deal, unless the match is over
    const match = this.isMatch && reason !== 'cancelled';
    if (match && !this.closing) {
      const dealWinnerGain = game.reduce((sum, g) => sum + (g.won ? 0 : g.points), 0);
      for (const g of game) {
        if (this.gone(g.s)) continue;
        this.matchPoints[g.s.idx] = (this.matchPoints[g.s.idx] ?? 0) + g.points;
        this.matchWins[g.s.idx] = (this.matchWins[g.s.idx] ?? 0) + (g.won ? 1 : 0);
        // Deals: losers pay their points in match chips to the deal winner
        if (this.deals) this.matchChips[g.s.idx] = (this.matchChips[g.s.idx] ?? 0) + (g.won ? dealWinnerGain : -g.points);
      }
      // Pool 101: 101 points or more and you are out
      const knocked: number[] = [];
      if (this.pool) for (const x of this.seats) if (!this.gone(x) && (this.matchPoints[x.idx] ?? 0) >= POOL_LIMIT) { x.status = 'out'; knocked.push(x.idx); }
      const stillIn = this.seats.filter((x) => !this.gone(x)).length;
      const more = this.pool ? stillIn >= 2 : this.matchDeal < this.matchOf && stillIn >= 2;
      if (more) {
        this.between = true;
        this.turn = -1;
        this.deadline = null;
        this.toss = null;
        this.lastDeal = {
          deal: this.matchDeal, winnerIdx, winnerName: winnerIdx != null ? this.seats[winnerIdx]?.name ?? null : null,
          points: game.map((g) => ({ idx: g.s.idx, points: g.points })),
          ...(knocked.length ? { knocked } : {}),
        };
        this.hooks.onEvent(this, { type: 'dealOver', summary: this.lastDeal });
        this.hooks.onChange(this);
        this.later(NEXT_GAME_MS, () => this.nextDeal());
        return;
      }
    }

    this.phase = 'ended';
    // the match winner: Pool 101 = the last player left; Deals = most chips; best of N = most games won;
    // ties go to fewer points, then to the last deal's winner
    let finalWinner = winnerIdx;
    if (match) {
      const lastWin = (p: number, q: number) => Number(q === winnerIdx) - Number(p === winnerIdx);
      const left = this.seats.filter((x) => !this.gone(x)).map((x) => x.idx);
      const ranked = this.pool ? left.sort((p, q) => (this.matchPoints[p] ?? 0) - (this.matchPoints[q] ?? 0) || lastWin(p, q))
        : this.deals ? left.sort((p, q) => (this.matchChips[q] ?? 0) - (this.matchChips[p] ?? 0) || (this.matchWins[q] ?? 0) - (this.matchWins[p] ?? 0) || lastWin(p, q))
        : left.sort((p, q) => (this.matchWins[q] ?? 0) - (this.matchWins[p] ?? 0) || (this.matchPoints[p] ?? 0) - (this.matchPoints[q] ?? 0) || lastWin(p, q));
      finalWinner = ranked[0] ?? winnerIdx;
    }
    const seats: SeatResult[] = game.map(({ s, groups, melds, points: gamePoints }) => {
      const won = s.idx === finalWinner;
      const points = match ? (won ? 0 : this.matchPoints[s.idx] ?? 0) : gamePoints;
      // losers pay the winner: their whole entry ('pot'), or a share by points ('points')
      const pay = !this.entry || reason === 'cancelled' || won ? 0
        : this.pointValue && !this.pool && !this.deals ? Math.min(this.entry, Math.round((points * this.pointValue) / (match ? this.matchDeal : 1)))
        : (this.cfg.payout ?? 'pot') === 'pot' || this.pool || this.deals ? this.entry
        : Math.min(this.entry, Math.round((points * this.entry) / (80 * (match ? this.matchDeal : 1))));
      return { idx: s.idx, name: s.name, code: s.code, color: s.color, avatar: s.avatar ?? null, photo: s.photo ?? null, kind: s.kind, playerId: s.playerId, points, chips: -pay, won, status: s.status, melds, groups };
    });
    const winnerSeat = seats.find((r) => r.won);
    const pot = seats.reduce((sum, r) => sum + (r.won ? 0 : -r.chips), 0);
    // the platform keeps its fee from the losers' chips; the winner gets the rest
    const feePercent = this.feePercent ?? this.cfg.feePercent ?? 0;
    const fee = winnerSeat && pot > 0 ? Math.min(pot, Math.round((pot * feePercent) / 100)) : 0;
    if (winnerSeat) winnerSeat.chips = pot - fee;
    this.result = {
      winnerIdx: finalWinner, reason, seats, wild: this.wild,
      ...(pot > 0 && winnerSeat ? { pot, fee, feePercent } : {}),
      ...(this.isMatch ? { match: this.matchSummary() } : {}),
    };
    this.hooks.onEvent(this, { type: 'ended', result: this.result });
    this.hooks.onChange(this);
    this.hooks.onEnd(this, this.result);
  }

  /** Best of N: clear the table and play the next game with the same players. */
  private nextDeal() {
    if (this.phase !== 'playing' || !this.between) return;
    for (const s of this.seats) {
      s.hand = []; s.drawn = false; s.moves = 0; s.missed = 0;
      s.dropPoints = undefined; s.lastThrown = undefined; s.sawJoker = false; s.openPicks = []; s.turnsTaken = 0;
      if (!this.gone(s)) s.status = 'playing';
    }
    this.pile = []; this.deck = [];
    this.wild = null; this.wildRank = null;
    this.between = false;
    this.matchDeal++;
    this.start();
  }

  /** The match so far, for views and results: kind, deals, wins, points (Pool: towards 101), chips (Deals). */
  private matchSummary() {
    const kind = this.pool ? 'pool' as const : this.deals ? 'deals' as const : 'best' as const;
    return {
      kind, of: this.pool ? 0 : this.matchOf, played: this.matchDeal,
      wins: this.seats.map((x) => this.matchWins[x.idx] ?? 0),
      points: this.seats.map((x) => this.matchPoints[x.idx] ?? 0),
      ...(this.pool ? { limit: POOL_LIMIT, out: this.seats.map((x) => x.status === 'out') } : {}),
      ...(this.deals ? { chips: this.seats.map((x) => this.matchChips[x.idx] ?? 0) } : {}),
    };
  }

  /** Admin action: stop the deal and give every human their entry back. */
  cancel() { this.finish(null, 'cancelled'); }

  // ---------- views ----------

  /** What one seat (or a spectator, seat = -1) is allowed to see. */
  /** Closed joker: may this seat see the wild card? Sticky once their hand has had a pure sequence. */
  seesJoker(s: Seat | undefined) {
    if (this.jokerMode === 'open' || this.phase === 'ended' || !s || s.kind === 'bot') return true;
    if (!s.sawJoker && hasPureSequence(s.hand)) s.sawJoker = true;
    return !!s.sawJoker;
  }

  view(forSeat: number) {
    const me = this.seats[forSeat];
    const sees = this.seesJoker(me);
    return {
      id: this.id,
      mode: this.mode,
      size: this.size,
      privateCode: this.privateCode,
      /** Admin code table: shows as an official table; autoStart tells players what to expect. */
      official: this.codeTableId != null,
      /** The toss before the deal (one card each) and the playing order it gave. */
      toss: this.toss,
      /** Best of N: game number, games won and points so far, and the last game while waiting for the next. */
      match: this.isMatch ? { ...this.matchSummary(), deal: this.matchDeal, between: this.between, last: this.between ? this.lastDeal : null } : null,
      turnOrder: this.turnOrder,
      autoStart: !this.holdStart,
      invitees: this.invitees.map((i) => ({ name: i.name, avatar: i.avatar, photo: i.photo, joined: !!this.seatOf(i.playerId), declined: !!i.declined })),
      host: this.hostId ? this.seats.findIndex((x) => x.playerId === this.hostId) : -1,
      entry: this.entry, pointValue: this.pointValue,
      phase: this.phase,
      you: forSeat,
      hand: me ? me.hand : [],
      canDraw: !!me && this.turn === forSeat && me.status === 'playing' && !me.drawn && this.phase === 'playing',
      canDiscard: !!me && this.turn === forSeat && me.drawn && this.phase === 'playing',
      seats: this.seats.map((s) => ({
        idx: s.idx, name: s.name, code: s.code, color: s.color, avatar: s.avatar ?? null, photo: s.photo ?? null, isBot: s.kind === 'bot',
        cards: s.hand.length, status: s.status, lastThrown: s.lastThrown ?? null, connected: s.connected,
        /** While disconnected: until when their seat is held (ms). */
        reconnectUntil: s.connected || !s.awaySince ? null : s.awaySince + (this.cfg.reconnectGraceSeconds ?? 90) * 1000,
      })),
      open: this.pile[this.pile.length - 1] ?? null,
      recent: this.pile.slice(-4).map((p) => ({ card: p.card, by: p.by })),
      deckCount: this.deck.length,
      // closed joker: hidden until this player has made a pure sequence (and always once the deal ends)
      wild: sees ? this.wild : null,
      wildRank: sees ? this.wildRank : null,
      jokerMode: this.jokerMode,
      jokerLocked: !sees,
      turn: this.turn,
      deadline: this.deadline,
      result: this.result,
    };
  }

  /** Admin view: everything, including hands. */
  adminView() {
    const stuck = this.phase === 'playing' && Date.now() - this.lastActionAt > 5 * 60_000;
    return {
      id: this.id, mode: this.mode, size: this.size, entry: this.entry, pointValue: this.pointValue, phase: this.phase, privateCode: this.privateCode,
      status: this.phase === 'waiting' ? 'waiting' : stuck ? 'stuck' : this.phase,
      seated: this.seats.length, humans: this.humans.length,
      startedAt: this.startedAt || null, createdAt: this.createdAt, lastActionAt: this.lastActionAt,
      turnCount: this.turnCount, deckCount: this.deck.length, open: this.pile[this.pile.length - 1]?.card ?? null,
      wild: this.wild, turn: this.turn,
      codeTableId: this.codeTableId,
      match: this.isMatch ? { ...this.matchSummary(), deal: this.matchDeal, between: this.between } : null,
      seats: this.seats.map((s) => ({ idx: s.idx, name: s.name, code: s.code, color: s.color, avatar: s.avatar ?? null, photo: s.photo ?? null, isBot: s.kind === 'bot', playerId: s.playerId ?? null, joinedAt: s.joinedAt ?? null, cards: s.hand.length, status: s.status, connected: s.connected, points: s.status === 'playing' ? arrange(s.hand.slice(0, 13), this.wildRank, 4000).points : s.dropPoints ?? null })),
    };
  }

  describe() { return `${this.id} ${this.mode} ${this.seats.length}/${this.size} entry ${this.entry}`; }

  // ---------- timers ----------

  private touch() { this.lastActionAt = Date.now(); }
  private later(ms: number, fn: () => void) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
  }
  private clearTurnTimer() { if (this.turnTimer) clearTimeout(this.turnTimer); this.turnTimer = null; }
  private clearAll() { this.clearTurnTimer(); this.timers.forEach(clearTimeout); this.timers.clear(); }
  dispose() { this.clearAll(); }
}

export { label };
