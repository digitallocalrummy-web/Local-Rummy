
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, Pressable, Text, View } from 'react-native';
import Animated, { FadeIn, FadeInUp, FadeOut, FadeOutUp, SlideInLeft, SlideOutLeft, ZoomIn } from 'react-native-reanimated';
import { AnimatedModal } from '../components/AnimatedModal';
import { HowToPlayContent, Slider, Toggle } from '../components/Controls';
import { formatChips } from '../components/ChipBalance';
import { GameButton } from '../components/GameButton';
import { MODE_LABEL } from '../components/TableSetup';
import { CARD_RATIO } from '../components/PlayingCard';
import { HandCard } from '../game/HandCard';
import {
  FlyCard, Riffle, useStage, type Flight,
} from '../game/Stage';
import { WaitingRoom } from '../game/WaitingRoom';
import { BottomBar, C, ClassicDeck, TossCard, ClassicOpen, ClassicSeat, ClassicTable, classicSeats, DiscardHistory, FinishSlot, GroupLabel, Icons, POS, RoundBtn, TopBar, WinnerBanner } from '../game/Classic';
import { arrangedPoints, declareAdvice, groupInfo, segmentHand, smartGroups, type GroupKind } from '../game/hand';
import { useLayout } from '../hooks/useLayout';
import { initialsOf, useSession, type SeatView, type TableEvent, photoUri } from '../net/session';
import { useSettings } from '../state/settings';
import { setMusic } from '../state/sound';
import { colors, fonts } from '../theme';
import type { Card } from '../types';

const suitOrder: Record<string, number> = { '♠': 0, '♥': 1, '♣': 2, '♦': 3, '★': 4 };
const rankOrder = (r: string) => ({ A: 1, J: 11, Q: 12, K: 13, JK: 14 } as Record<string, number>)[r] ?? parseInt(r, 10);
const sortCards = (cards: Card[]) => [...cards].sort((a, b) => suitOrder[a.suit] - suitOrder[b.suit] || rankOrder(a.rank) - rankOrder(b.rank));
const emotes = ['Good luck!', 'Well played', 'Nice move', 'Hurry up!'];
const label = (c?: Card | null) => (!c ? 'a card' : c.rank === 'JK' ? 'Joker' : c.rank + c.suit);

/** Deal animation timing, the same as the web version (the server waits for it before the first turn). */
const RIFFLE_MS = 960;
const FLY_MS = 260;
const dealGap = (total: number) => Math.max(16, Math.min(80, Math.round(2200 / total)));
function dealTimeline(size: number) {
  const total = 13 * size, gap = dealGap(total);
  const lastLand = RIFFLE_MS + (total - 1) * gap + FLY_MS;
  const jokerAt = lastLand + 150;
  const openAt = jokerAt + 500;
  return { total, gap, lastLand, jokerAt, openAt, openLand: openAt + 300, end: openAt + 1300 };
}

/** Card width in stage units for the hand (both rows). */
const HAND_W = POS.handW;
const HAND_X0 = POS.handX0, HAND_AREA = POS.handArea;
/** Rows: your whole hand on top, finished melds shown again underneath. */
const ROW_TOP = POS.handY;

/**
 * Hand positions in stage units (left edge of each card) and the card width. `groupOf[i]` is
 * the group of card i; a new group starts after the previous group's last card, fully visible,
 * plus a small gap. With many groups the cards get a little smaller instead of hiding their corners.
 */
function handXs(n: number, groupOf: number[] | null, maxStep = 44, gap = 10) {
  let breaks = 0;
  if (groupOf) for (let i = 1; i < n; i++) if (groupOf[i] !== groupOf[i - 1]) breaks++;
  const inner = Math.max(0, n - 1 - breaks); // card-to-card steps inside groups
  // widest card (up to the normal size) that still shows at least 36% of each card in a group
  const MIN_W = 62, SHOW = 0.36;
  const fit = (HAND_AREA - breaks * gap) / (breaks + 1 + SHOW * inner);
  const w = Math.max(MIN_W, Math.min(HAND_W, fit));
  const fixed = (breaks + 1) * w + breaks * gap;
  let step = inner ? Math.min(maxStep * (w / HAND_W), (HAND_AREA - fixed) / inner) : maxStep;
  let jump = w + gap;
  const minStep = w * 0.3;
  if (step < minStep) {
    // still too many groups: squeeze the jumps between groups too
    step = minStep;
    jump = Math.max(step + 4, (HAND_AREA - w - inner * step) / Math.max(1, breaks));
  }
  const total = inner * step + breaks * jump + w;
  let x = HAND_X0 + Math.max(0, (HAND_AREA - total) / 2);
  const xs: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i > 0) x += groupOf && groupOf[i] !== groupOf[i - 1] ? jump : step;
    xs.push(x);
  }
  return { xs, w };
}


function seatStatus(seat: SeatView, active: boolean) {
  // lost connection: their seat is held for a while, then the game plays for them
  if (!seat.connected) return seat.reconnectUntil && seat.reconnectUntil > Date.now() ? 'RECONNECTING…' : 'AWAY · AUTO-PLAY';
  if (seat.status === 'dropped') return 'DROPPED';
  if (seat.status === 'invalid') return 'WRONG SHOW';
  if (active) return 'THINKING…';
  if (seat.lastThrown) return `THREW ${label(seat.lastThrown)}`;
  return seat.isBot ? 'WAITING · AI' : 'WAITING';
}

export default function GameScreen() {
  const screen = useLayout();
  const st = useStage(screen);
  const settings = useSettings();
  const { animations, tap, sfx } = settings;
  const { table, notice, me, config, connected, draw, discard, declare, drop, leave, seat, chat, onEvent, refresh } = useSession();
  const z = st.z;
  const cardW = z(POS.pileW);
  const deckTL = useMemo(() => ({ x: st.x(POS.deck.x), y: st.y(POS.deck.y) }), [st.x, st.y]); // eslint-disable-line react-hooks/exhaustive-deps
  const finishRect = useMemo(() => ({ x: st.x(POS.finish.x), y: st.y(POS.finish.y), w: z(POS.pileW), h: z(POS.pileW * 1.45) }), [st.x, st.y, z]); // eslint-disable-line react-hooks/exhaustive-deps
  const openTL = useMemo(() => ({ x: st.x(POS.open.x), y: st.y(POS.open.y) }), [st.x, st.y, z]); // eslint-disable-line react-hooks/exhaustive-deps

  // the player's own arrangement of their cards; the server only knows which cards they hold
  const [order, setOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  // GROUP: the player's card groups (ids); null = one plain row
  const [groups, setGroups] = useState<string[][] | null>(null);
  // AUTO SORT: while on, the hand is arranged into its best groups after the deal and every
  // pick. It is on at the start of every deal; moving cards yourself switches it off for that deal.
  const [dealGen, setDealGen] = useState(0);
  const [autoOffGen, setAutoOffGen] = useState(-1);
  const autoSort = autoOffGen !== dealGen;
  // the card you just picked up (shows a NEW tag until your next pick or throw)
  const [newId, setNewId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [hintOn, setHintOn] = useState(true);
  const [dropOpen, setDropOpen] = useState(false);
  const [entering, setEntering] = useState<Record<string, { from: { x: number; y: number }; delay: number }>>({});
  const [discardingId, setDiscardingId] = useState<string | null>(null);
  const [declareOpen, setDeclareOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  // ☰ menu (slides in from the left) and the panels it opens
  const [menuOpen, setMenuOpen] = useState(false);
  const [panel, setPanel] = useState<'settings' | 'info' | 'rules' | null>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [emoteOpen, setEmoteOpen] = useState(false);
  const [bubble, setBubble] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flights, setFlights] = useState<Flight[]>([]);
  const [deal, setDeal] = useState<{ at: number; order: number[]; size: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const lastFrom = useRef<'deck' | 'open' | null>(null);
  const dealRef = useRef<{ at: number; order: number[]; size: number } | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = useCallback((ms: number, fn: () => void) => { timers.current.push(setTimeout(fn, ms)); }, []);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // Android back button: never close the game straight away; close an open panel, else ask first
  const backState = useRef({ any: false, close: () => {} });
  useEffect(() => {
    backState.current = {
      any: leaveOpen || dropOpen || declareOpen || emoteOpen || historyOpen || menuOpen || !!panel || switchOpen,
      close: () => { setLeaveOpen(false); setDropOpen(false); setDeclareOpen(false); setEmoteOpen(false); setHistoryOpen(false); setMenuOpen(false); setPanel(null); setSwitchOpen(false); },
    };
  });
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (backState.current.any) backState.current.close();
      else setMenuOpen(true);
      return true;
    });
    return () => sub.remove();
  }, []);
  // which table this screen shows right now (read by timers that fire later)
  const tableIdRef = useRef<string | null>(table?.id ?? null);
  useEffect(() => { tableIdRef.current = table?.id ?? null; }, [table?.id]);
  // soft table music while this screen is open (Settings → Music)
  useEffect(() => { setMusic(settings.music); }, [settings.music]);
  useEffect(() => () => setMusic(false), []);
  const flash = useCallback((msg: string, ms = 2600) => { setToast(msg); later(ms, () => setToast((t) => (t === msg ? null : t))); }, [later]);

  const tl = useMemo(() => (deal ? dealTimeline(deal.size) : null), [deal]);
  const elapsed = deal ? now - deal.at : Infinity;
  const dealing = !!tl && animations && elapsed < tl.end;

  // tick while the deal animation runs, to reveal the deck, joker and open card on time
  useEffect(() => {
    if (!deal || !tl) return;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t - deal.at > tl.end) clearInterval(id);
    }, 80);
    return () => clearInterval(id);
  }, [deal, tl]);

  // ---------- seats ----------
  const opps = useMemo(() => {
    if (!table) return [] as { seat: SeatView; at: { x: number; y: number } }[];
    const n = table.seats.length;
    const layout = classicSeats(n - 1);
    const list: { seat: SeatView; at: { x: number; y: number } }[] = [];
    for (let k = 1; k < n; k++) list.push({ seat: table.seats[(table.you + k) % n], at: layout[k - 1] ?? { x: 415, y: 46 } });
    return list;
  }, [table]);
  const seatCentre = useCallback((idx: number) => {
    const o = opps.find((x) => x.seat.idx === idx);
    return o ? { x: st.x(o.at.x), y: st.y(o.at.y) } : { x: st.x(POS.me.x), y: st.y(POS.me.y) };
  }, [opps, st]);
  const seatRef = useRef(seatCentre);
  useEffect(() => { seatRef.current = seatCentre; }, [seatCentre]);

  // ---------- hand ----------
  const serverHand = table?.hand;
  const orderRef = useRef<string[]>([]);
  useEffect(() => { orderRef.current = order; }, [order]);
  const posRef = useRef({ deckTL, openTL });
  useEffect(() => { posRef.current = { deckTL, openTL }; }, [deckTL, openTL]);
  const youRef = useRef(table?.you ?? 0);
  useEffect(() => { youRef.current = table?.you ?? 0; }, [table?.you]);
  useEffect(() => {
    if (!serverHand) return;
    const prev = orderRef.current;
    const ids = new Set(serverHand.map((c) => c.id));
    const kept = prev.filter((id) => ids.has(id));
    const added = serverHand.filter((c) => !kept.includes(c.id));
    if (!added.length && kept.length === prev.length) return; // nothing changed
    const { deckTL: deck, openTL: open } = posRef.current;
    let next: string[];
    if (!kept.length && added.length >= 13) {
      // first deal: each card flies from the deck in its dealing round, then the hand is sorted
      next = sortCards(added).map((c) => c.id);
      const d = dealRef.current;
      const t = Date.now();
      const fresh = !!d && t - d.at < 4000;
      const pos = d && fresh ? Math.max(0, d.order.indexOf(youRef.current)) : 0;
      const gap = d && fresh ? dealGap(13 * d.size) : 0;
      const base = d && fresh ? RIFFLE_MS - (t - d.at) : 0;
      const size = d?.size ?? 1;
      setEntering(Object.fromEntries(next.map((id, i) => [id, { from: deck, delay: Math.max(0, fresh ? base + (i * size + pos) * gap : 120 + i * 40) }])));
      // a new deal: auto sort is on again and nothing is marked new
      setDealGen((g) => g + 1);
      setNewId(null);
    } else {
      next = [...kept, ...added.map((c) => c.id)];
      if (added.length) {
        const from = lastFrom.current === 'open' ? open : deck;
        setEntering((e) => ({ ...e, ...Object.fromEntries(added.map((c) => [c.id, { from, delay: 0 }])) }));
        // (the new card isn't pre-selected: you pick the card to throw, or several to group)
        setNewId(added.length === 1 ? added[0].id : null);
      } else setNewId(null);
    }
    orderRef.current = next;
    setOrder(next);
  }, [serverHand, deal?.at]);

  // a game of the match is over: clear the picked cards and any open declare panel
  const between = !!table?.match?.between;
  useEffect(() => {
    if (!between) return;
    const t = setTimeout(() => { setSelected([]); setDeclareOpen(false); setDropOpen(false); }, 0);
    return () => clearTimeout(t);
  }, [between]);

  // ---------- table events: deal animation, opponents' draws and throws, chat ----------
  useEffect(() => onEvent((e: TableEvent) => {
    const name = (i: number) => (i < 0 ? 'Local Rummy' : table?.seats[i]?.name ?? 'Player');
    const you = table?.you ?? -1;
    if (e.type === 'dealt') {
      const d = { at: Date.now(), order: (e as { order?: number[] }).order ?? [], size: ((e as { order?: number[] }).order ?? []).length || 1 };
      dealRef.current = d;
      orderRef.current = []; setOrder([]); setSelected([]); setGroups(null);
      setDeal(d); setNow(d.at);
      // riffle, then one flick per card as it flies out (same timing as the animation)
      sfx('shuffle');
      if (animations) {
        const tlx = dealTimeline(d.size);
        for (let n = 0; n < tlx.total; n += 1) later(RIFFLE_MS + n * tlx.gap, () => sfx('deal'));
      }
    }
    if (e.type === 'drew' && e.seat !== you) sfx('pick');
    if (e.type === 'discarded') sfx('card');
    if (e.type === 'drew' && e.seat !== you && animations) {
      const to = seatRef.current(e.seat);
      const from = e.from === 'open' ? openTL : deckTL;
      setFlights((f) => [...f, { id: `d${Date.now()}${e.seat}`, card: e.card ?? null, from, to: { x: to.x - cardW / 2, y: to.y - cardW * 0.725 }, delay: 0, dur: 340, s1: 0.4 }]);
    }
    if (e.type === 'discarded' && e.seat !== you && animations) {
      const fromC = seatRef.current(e.seat);
      setFlights((f) => [...f, { id: `t${Date.now()}${e.seat}`, card: e.card, from: { x: fromC.x - cardW / 2, y: fromC.y - cardW * 0.725 }, to: openTL, delay: 0, dur: 420, s0: 0.4, s1: 0.94, r0: fromC.x > st.x(600) ? 20 : -20 }]);
    }
    if (e.type === 'chat') flash(`${name(e.seat)}: ${e.text}`);
    if (e.type === 'dropped' && e.seat !== you) flash(`${name(e.seat)} dropped (${e.points} pts)`);
    if (e.type === 'declared' && e.seat !== you) flash(e.valid ? `${name(e.seat)} declared!` : `${name(e.seat)} made a wrong show`);
    if (e.type === 'timeout' && e.seat === you) flash('Time’s up · a card was played for you');
    // the WINNER badge shows on the table for a moment, then the results; only if you are
    // still at that table (after Switch Table, the old table's end must not open its results)
    if (e.type === 'ended') {
      const endedId = tableIdRef.current;
      tap('success');
      later(3000, () => { if (endedId && tableIdRef.current === endedId) router.replace('/result'); });
    }
  }), [onEvent, flash, later, tap, sfx, table?.seats, table?.you, animations, deckTL, openTL, cardW, st]);

  // remove finished flights
  useEffect(() => {
    if (!flights.length) return;
    const t = setTimeout(() => setFlights([]), 700); // every flight is over by then
    return () => clearTimeout(t);
  }, [flights]);

  // deal flights to every opponent (your own cards fly in as hand cards)
  const dealFlights = useMemo<Flight[]>(() => {
    if (!deal || !tl || !table || !animations) return [];
    const out: Flight[] = [];
    const ord = deal.order.length ? deal.order : table.seats.map((s) => s.idx);
    for (let n = 0; n < tl.total; n++) {
      const who = ord[n % ord.length];
      if (who === table.you) continue;
      const c = seatCentre(who);
      const delay = RIFFLE_MS + n * tl.gap - (now - deal.at);
      if (delay + FLY_MS < 0) continue;
      out.push({ id: `deal${deal.at}-${n}-${opps.length}`, card: null, from: deckTL, to: { x: c.x - cardW / 2, y: c.y - cardW * 0.725 }, delay: Math.max(0, delay), dur: FLY_MS, s1: 0.4, r1: c.x > st.x(600) ? 22 : c.x < st.x(200) ? -22 : 12 });
    }
    return out;
    // rebuilt only when a deal starts or the seats fill in, not on every tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal?.at, opps.length]);

  const byId = useMemo(() => new Map((table?.hand ?? []).map((c) => [c.id, c])), [table?.hand]);
  const wildRank = table?.wildRank ?? null;
  // AUTO SORT: the best groups for the cards you hold (worked out again only when they change)
  const serverKey = (table?.hand ?? []).map((c) => c.id).sort().join(',');
  const autoGroups = useMemo(() => {
    const cards = table?.hand ?? [];
    return autoSort && !dealing && cards.length >= 13 ? smartGroups(cards, wildRank) : null;
    // depends on which cards you hold, not on each table update
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSort, serverKey, wildRank, dealing]);
  // groups that still match the hand: thrown cards drop out, new cards form their own group at the end
  // `groups` holds only the groups the player made; every other card is "loose" and sits,
  // in your order, as the last block on the right
  const userGroups = useMemo(() => {
    const src = autoGroups ?? groups;
    if (!src) return [] as string[][];
    const have = new Set(order.filter((id) => byId.has(id)));
    return src.map((x) => x.filter((id) => have.has(id))).filter((x) => x.length);
  }, [autoGroups, groups, order, byId]);
  const loose = useMemo(() => {
    const placed = new Set(userGroups.flat());
    return order.filter((id) => byId.has(id) && !placed.has(id));
  }, [userGroups, order, byId]);
  const liveGroups = useMemo(() => (userGroups.length ? (loose.length ? [...userGroups, loose] : userGroups) : null), [userGroups, loose]);
  // blocks under the hand: your groups, or (plain row) any neighbouring cards that make a meld
  const segments = useMemo(() => segmentHand(liveGroups, order.filter((id) => byId.has(id)), byId, wildRank), [liveGroups, order, byId, wildRank]);
  const layout = useMemo(() => {
    const ids = segments.flatMap((g) => g.ids);
    const gof = segments.flatMap((g, gi) => g.ids.map(() => gi));
    const { xs, w } = handXs(ids.length, gof);
    const cw = z(w);
    // smaller cards keep their bottom edge in place, just above the group labels
    const top = ROW_TOP + (HAND_W - w) * CARD_RATIO;
    const pos = ids.map((_, k) => ({ x: st.x(xs[k]), y: st.y(top) }));
    const blocks: { key: string; x1: number; x2: number; kind: GroupKind | null; ids: string[] }[] = [];
    let i = 0;
    for (const g of segments) {
      blocks.push({ key: g.ids.join('-'), x1: pos[i].x, x2: pos[i + g.ids.length - 1].x + cw, kind: g.kind, ids: g.ids });
      i += g.ids.length;
    }
    return { ids, pos, blocks, cw };
  }, [segments, st, z]);
  const shownOrder = layout.ids;
  const hand = useMemo(() => shownOrder.map((id) => byId.get(id)).filter(Boolean) as Card[], [shownOrder, byId]);
  const isWild = (c: Card) => c.rank === 'JK' || (!!wildRank && c.rank === wildRank);

  const handKey = hand.map((c) => c.id).sort().join(',');
  // points as YOU have arranged the cards: only your valid groups are safe
  const myPoints = useMemo(() => (hand.length >= 13 ? arrangedPoints(segments, byId, wildRank) : null), [segments, byId, wildRank, hand.length]);
  // declare hint: would these cards make a valid show? (worked out just after the cards settle)
  const [declareHint, setDeclareHint] = useState<{ ok: boolean; text: string } | null>(null);
  const selKey = selected.join(',');
  const canShow = !!table?.canDiscard && hand.length === 14;
  useEffect(() => {
    const t = setTimeout(() => setDeclareHint(canShow ? declareAdvice(hand, selected, wildRank) : null), 80);
    return () => clearTimeout(t);
    // depends on which cards you hold and which one is selected, not their order
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handKey, selKey, wildRank, canShow]);

  const groupLabels = useMemo(() => (!liveGroups ? [] : layout.blocks).map((b) => {
    const info = groupInfo(b.ids.map((id) => byId.get(id)).filter(Boolean) as Card[], wildRank);
    const ok = info.kind !== 'invalid';
    // not a meld yet: its points, as "Invalid (18)" (or just "18" under two cards; one card shows only ✗)
    const bad = b.ids.length >= 3 ? `Invalid (${info.points})` : b.ids.length === 2 ? String(info.points) : '';
    return { ...b, ok, text: ok ? (info.kind === 'pure' ? 'Pure Sequence' : info.kind === 'impure' ? 'Sequence' : 'Set') : bad, points: info.points };
  }), [layout.blocks, liveGroups, byId, wildRank]);

  const myTurn = !!table && table.turn === table.you && table.phase === 'playing';
  const mySeat = table?.seats[table.you];
  const out = !!mySeat && mySeat.status !== 'playing';
  const canDraw = !!table?.canDraw && !busy && !dealing;
  const canPickDiscard = !!table?.canDiscard && !discardingId && !busy;
  const canDiscard = canPickDiscard && selected.length === 1;

  // closed joker: tell the player when making a pure sequence reveals the joker
  const wasLocked = useRef(false);
  useEffect(() => {
    if (!table) return;
    if (table.jokerLocked) { wasLocked.current = true; return; }
    if (wasLocked.current && table.wild && table.phase === 'playing') {
      wasLocked.current = false;
      sfx('chip');
      flash(`Pure sequence made · the joker is ${table.wild.rank === 'JK' ? 'A' : table.wild.rank}${table.wild.rank === 'JK' ? '' : table.wild.suit}`, 3500);
    }
  }, [table, sfx, flash]);

  // chime when your turn starts, and a soft tick for the last 5 seconds
  const turnKey = myTurn && !dealing ? table?.deadline ?? 0 : null;
  useEffect(() => {
    if (turnKey == null) return;
    sfx('turn');
    if (!turnKey) return;
    let last = -1;
    const id = setInterval(() => {
      const left = Math.ceil((turnKey - Date.now()) / 1000);
      if (left <= 5 && left > 0 && left !== last) { last = left; sfx('tick'); }
    }, 200);
    return () => clearInterval(id);
  }, [turnKey, sfx]);

  const toggleSelect = useCallback((id: string) => {
    tap('light');
    // tap to pick cards: one card → Discard / Finish, two or more → Group
    setSelected((sel) => (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]));
  }, [tap]);

  // moving cards yourself switches AUTO SORT off for this deal (your arrangement stays)
  const autoOff = useCallback(() => {
    if (!autoSort) return;
    setAutoOffGen(dealGen);
    flash('Auto sort is off · tick AUTO SORT to arrange your cards again', 3500);
  }, [autoSort, dealGen, flash]);

  const onDrop = useCallback((id: string, finalX: number) => {
    const { ids, pos } = layout;
    const from = ids.indexOf(id);
    if (from < 0) return;
    // nearest card in the row (the meld row below is only a view)
    let to = -1, best = Infinity;
    pos.forEach((p, i) => { const d = Math.abs(p.x - finalX); if (d < best) { best = d; to = i; } });
    if (to < 0 || to === from) return;
    const target = ids[to];
    const after = finalX > pos[to].x;
    tap('light');
    autoOff();
    if (userGroups.length) {
      const next = userGroups.map((g) => g.filter((x) => x !== id));
      const gi = next.findIndex((g) => g.includes(target));
      if (gi >= 0) {
        // dropped on one of your groups: the card joins it at that spot
        next[gi].splice(next[gi].indexOf(target) + (after ? 1 : 0), 0, id);
        setGroups(next.filter((g) => g.length));
        return;
      }
      // dropped among the loose cards: it leaves its group and becomes loose there
      setGroups(next.filter((g) => g.length));
    }
    setOrder((o) => {
      const next = o.filter((x) => x !== id);
      const t = next.indexOf(target);
      if (t < 0) return o;
      next.splice(t + (after ? 1 : 0), 0, id);
      return next;
    });
  }, [layout, tap, userGroups, autoOff]);

  const doDraw = useCallback(async (from: 'deck' | 'open') => {
    if (!canDraw) return;
    setBusy(true);
    lastFrom.current = from;
    tap('medium');
    const r = await draw(from);
    setBusy(false);
    if (!r.ok) flash(r.error ?? 'Could not draw');
    else sfx('pick');
  }, [canDraw, draw, flash, tap, sfx]);

  const onDiscarded = useCallback(async (id: string) => {
    const r = await discard(id);
    setDiscardingId(null);
    setSelected([]);
    if (!r.ok) flash(r.error ?? 'Could not discard');
  }, [discard, flash]);

  // a card dragged onto the Finish slot: pick it as the card to throw and ask to declare
  const onFinishDrop = useCallback((id: string) => {
    if (!table?.canDiscard || busy) { flash(table?.turn === table?.you ? 'Draw a card first, then finish.' : 'Wait for your turn to finish.'); return; }
    tap('medium');
    setSelected([id]);
    setDeclareOpen(true);
  }, [table?.canDiscard, table?.turn, table?.you, busy, flash, tap]);

  const doDeclare = async () => {
    setDeclareOpen(false);
    if (selected.length !== 1) { flash('Select the one card you want to throw, then Declare.'); return; }
    setBusy(true);
    const r = await declare(selected[0]);
    setBusy(false);
    if (!r.ok) flash(r.error ?? 'That is not a valid declaration yet.', 4000);
  };

  const exit = async () => {
    setLeaveOpen(false);
    await leave();
    router.replace('/lobby');
  };

  // Switch Table: leave this table and sit at another one of the same kind (never this one again)
  const switchTable = async () => {
    if (!table) return;
    setSwitchOpen(false);
    const { mode: m, size, entry, id } = table;
    setSwitchError(null);
    await leave();
    const r = await seat(m, size, entry, id);
    if (!r.ok) setSwitchError(r.error ?? 'Could not find another table.');
  };

  if (!table) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bgTable, alignItems: 'center', justifyContent: 'center', gap: 14 * st.k }}>
        {notice || switchError ? null : <ActivityIndicator color={colors.gold} />}
        <Text style={{ fontFamily: fonts.uiBold, fontSize: 14 * st.k, color: colors.textWhite, textAlign: 'center', maxWidth: 420 * st.k }}>{switchError ?? notice ?? (connected ? 'Finding a seat…' : 'Connecting…')}</Text>
        <GameButton s={st.k} variant="outline" label="Back to lobby" width={180} onPress={() => router.replace('/lobby')} />
      </View>
    );
  }

  // ---------- what to show ----------
  const turnSeat = table.turn >= 0 ? table.seats[table.turn] : null;
  const wildLabel = table.wild ? (table.wild.rank === 'JK' ? 'A' : table.wild.rank) : '';
  const meName = me?.name ?? 'You';
  const meCode = initialsOf(meName);
  let status: string;
  if (table.phase === 'waiting') status = table.privateCode ? `Table code ${table.official ? `LR-${table.privateCode}` : table.privateCode} · ${table.seats.length}/${table.size} joined` : `Waiting for players · ${table.seats.length}/${table.size}`;
  else if (dealing && tl && elapsed < RIFFLE_MS) status = 'Shuffling the deck…';
  else if (dealing && tl && elapsed < tl.jokerAt) status = table.size === 1 ? 'Dealing your 13 cards…' : `Dealing 13 cards to each of ${table.size} players…`;
  else if (dealing && tl && elapsed < tl.openLand + 600) status = `Wild joker is ${wildLabel}${table.wild && table.wild.rank !== 'JK' ? table.wild.suit : ''} · every ${wildLabel} is wild`;
  else if (table.phase === 'ended') status = table.result?.winnerIdx != null ? `${table.result.winnerIdx === table.you ? 'You win' : `${table.seats[table.result.winnerIdx]?.name ?? 'Player'} won the game`} · results coming…` : 'Deal over';
  else if (mySeat?.status === 'out') status = 'You reached 101 points and are out · watching';
  else if (table.match?.between) status = table.match.kind === 'pool' || table.match.kind === 'deals' ? `Deal ${table.match.last?.deal ?? table.match.deal} over · next deal starting…` : `Game ${table.match.last?.deal ?? table.match.deal} over · next game starting…`;
  else if (out) status = 'You are out of this deal · watching';
  else if (table.turn < 0) status = table.toss && hand.length === 0 && !dealing ? 'Toss · highest card plays first' : 'Dealing cards…';
  else if (myTurn) status = table.canDraw ? 'Your turn · draw from the deck or open pile' : selected.length === 1 ? 'Tap Discard, or drag the card up onto the table' : 'Select one card to discard';
  else status = `${turnSeat?.name ?? 'Opponent'}’s turn · thinking…`;
  const hot = !dealing && !!turnSeat && !myTurn && table.phase === 'playing';

  // during the deal the seat counters climb as cards land
  const dealtTo = (idx: number) => {
    if (!dealing || !tl || !deal) return null;
    const pos = Math.max(0, deal.order.indexOf(idx));
    const landed = Math.floor((elapsed - RIFFLE_MS - FLY_MS - pos * tl.gap) / (deal.size * tl.gap)) + 1;
    return Math.max(0, Math.min(13, landed));
  };

  const showDeck = !(dealing && elapsed < RIFFLE_MS);
  const showJoker = !dealing || (!!tl && elapsed >= tl.jokerAt);
  const showOpen = !dealing || (!!tl && elapsed >= tl.openLand);
  const mode = MODE_LABEL[table.mode];
  const modeTitle = mode.charAt(0) + mode.slice(1).toLowerCase();
  // several deals: Pool 101 (points towards 101), Deals (match chips) or best of N (games won)
  const mk = table.match?.kind ?? (table.match ? 'best' : null);
  const matchTitle = !table.match ? `${modeTitle} Rummy` : mk === 'pool' ? `Pool 101 · Deal ${table.match.deal}` : mk === 'deals' ? `Deals · Deal ${table.match.deal}/${table.match.of}` : `${modeTitle} · Game ${table.match.deal}/${table.match.of}`;
  const scoreOf = (idx: number) => !table.match ? undefined
    : mk === 'pool' ? (table.match.out?.[idx] ? 'OUT' : `${table.match.points[idx] ?? 0}/${table.match.limit ?? 101}`)
    : mk === 'deals' ? `${formatChips(table.match.chips?.[idx] ?? 0)} chips` : undefined;
  const selIdx = selected.length === 1 ? layout.ids.indexOf(selected[0]) : -1;
  const selPos = selIdx >= 0 ? layout.pos[selIdx] : null;
  const makeGroup = () => {
    tap('light');
    const picked = shownOrder.filter((id) => selected.includes(id));
    const rest = userGroups.map((g) => g.filter((id) => !selected.includes(id))).filter((g) => g.length);
    // new group goes after your other groups, before the loose cards
    setGroups([...rest, picked]);
    setSelected([]);
    autoOff();
  };
  // drop costs less before you have drawn your first card
  const dropPts = mySeat && (mySeat as { drawn?: number }).drawn ? 40 : 20;
  // the game just ended (or a deal of a match): who won, for the WINNER badge on the table
  const winnerIdx = table.phase === 'ended' ? table.result?.winnerIdx ?? null : table.match?.between ? table.match.last?.winnerIdx ?? null : null;
  const winnerAt = winnerIdx == null ? null : winnerIdx === table.you ? POS.me : opps.find((o) => o.seat.idx === winnerIdx)?.at ?? null;
  // what leaving now costs, in chips (the server works out the exact amount)
  const inMatch = !!table.match && mySeat?.status !== 'out';
  const leaveCost = table.phase !== 'playing' || out ? 0
    : !table.entry ? 0
    : inMatch ? table.entry
    : table.pointValue ? Math.min(table.entry, Math.round(dropPts * table.pointValue))
    : table.entry;
  const leaveText = table.phase === 'waiting' ? (table.entry ? `You can leave now. Your ${formatChips(table.entry)} chip entry is given back.` : 'You can leave this table now.')
    : table.phase !== 'playing' ? 'You can leave this table now.'
    : out ? 'You are already out of this deal. Leaving now costs nothing more.'
    : !table.entry ? (inMatch ? 'Free table: you lose no chips, but you will be out of this match.' : 'Free table: leaving now counts as a drop but costs no chips.')
    : inMatch ? `You will lose your entry of ${formatChips(table.entry)} chips and be out of this ${table.match?.kind === 'pool' ? 'Pool 101 game' : table.match?.kind === 'deals' ? 'Deals game' : 'match'}.`
    : table.pointValue ? `You will lose up to ${formatChips(leaveCost)} chips if you leave now (${dropPts} drop points × ${table.pointValue}).`
    : `You will lose up to ${formatChips(leaveCost)} chips if you leave now (it counts as a drop).`;
  // Switch Table: only at open lobby tables with other players
  const canSwitch = !table.privateCode && !table.official && table.size > 1 && table.phase !== 'ended';

  return (
    <View style={{ flex: 1, backgroundColor: C.room }}>
      <ClassicTable st={st} />
      <TopBar st={st} id={table.privateCode ? (table.official ? `LR-${table.privateCode}` : table.privateCode) : `#${table.id.slice(-8).toUpperCase()}`} mode={matchTitle} value={table.pointValue ? `Point value ${table.pointValue} · Min ${formatChips(table.entry)}` : table.entry ? `Value: ${formatChips(table.entry)}` : 'Free table'} />
      <RoundBtn st={st} x={74} y={26} label="Menu" onPress={() => { tap(); setMenuOpen(true); }}><Icons.Menu size={z(18)} color="#fff" /></RoundBtn>
      <RoundBtn st={st} x={114} y={26} label="Table info" onPress={() => { tap(); setPanel('info'); }}><Icons.FileText size={z(17)} color="#fff" /></RoundBtn>
      <RoundBtn st={st} x={886} y={26} label="Refresh the table" onPress={() => { tap(); refresh(); }}><Icons.RefreshCw size={z(17)} color="#fff" /></RoundBtn>
      <RoundBtn st={st} x={886} y={150} size={32} label={hintOn ? 'Hide declare hint' : 'Show declare hint'} active={hintOn} onPress={() => { tap(); setHintOn((v) => !v); }}><Icons.Lightbulb size={z(16)} color="#fff" /></RoundBtn>
      <RoundBtn st={st} x={886} y={198} size={32} label="Quick chat" onPress={() => setEmoteOpen(true)}><Icons.MessageSquare size={z(16)} color="#fff" /></RoundBtn>

      {opps.map(({ seat, at }) => {
        const active = seat.idx === table.turn && table.phase === 'playing' && !dealing;
        const dealt = dealtTo(seat.idx);
        return (
          <ClassicSeat key={seat.idx} st={st} at={at} seat={seat} cards={dealt ?? seat.cards} active={active} score={scoreOf(seat.idx)}
            status={!seat.connected || seat.status === 'invalid' ? seatStatus(seat, active) : ''} turnSeconds={active && table.deadline ? config?.turnSeconds ?? 30 : undefined} />
        );
      })}

      {winnerAt && winnerIdx != null && !dealing ? (
        <Animated.View key={`win${winnerIdx}-${table.match?.deal ?? 0}`} entering={ZoomIn.springify().damping(12)} exiting={FadeOut} pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, zIndex: 60, elevation: 30 }}>
          <WinnerBanner st={st} x={winnerAt.x} y={winnerAt.y} name={winnerIdx === table.you ? 'You' : table.seats[winnerIdx]?.name ?? 'Player'} />
        </Animated.View>
      ) : null}

      {/* status line between the players and the piles */}
      <View pointerEvents="none" accessibilityLiveRegion="polite" style={{ position: 'absolute', left: 0, right: 0, top: st.y(104), alignItems: 'center' }}>
        <Text numberOfLines={1} style={{ overflow: 'hidden', maxWidth: z(420), paddingHorizontal: z(12), paddingVertical: z(2), borderRadius: z(10), backgroundColor: hot || myTurn ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.28)', fontFamily: fonts.uiBold, fontSize: z(10.5), color: myTurn ? C.yellow : '#E9F5EC' }}>
          {hintOn && declareHint && myTurn ? `${declareHint.ok ? '✓' : '✗'} ${declareHint.text}` : status}
        </Text>
      </View>

      {table.phase === 'waiting' && !table.privateCode ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: st.x(352), top: st.y(170), width: z(256), alignItems: 'center', gap: z(8) }}>
          <ActivityIndicator color="#fff" />
          <Text style={{ fontFamily: fonts.uiBold, fontSize: z(11), color: '#E9F5EC' }}>AI players fill the empty seats soon</Text>
        </View>
      ) : (<>
      <ClassicDeck st={st} joker={table.wild} closed={!!table.jokerLocked && table.phase === 'playing'} showJoker={showJoker} showDeck={showDeck} can={canDraw} onDraw={() => doDraw('deck')} />
      <FinishSlot st={st} can={!!table.canDiscard && !busy} hint={declareHint} onPress={() => { if (!table.canDiscard) { flash('Draw a card first, then finish.'); return; } setDeclareOpen(true); }} />
      <ClassicOpen st={st} card={showOpen ? table.open?.card ?? null : null} wild={!!table.open && isWild(table.open.card)} can={canDraw && !!table.open} onDraw={() => doDraw('open')} onHistory={() => { tap(); setHistoryOpen((v) => !v); }} />
      </>)}
      {historyOpen ? <DiscardHistory st={st} recent={table.recent ?? []} seats={table.seats} onClose={() => setHistoryOpen(false)} /> : null}

      <BottomBar st={st} modeName={mk === 'pool' || mk === 'deals' ? `You ${scoreOf(table.you)}` : modeTitle} value={table.pointValue ? `${table.pointValue}/pt` : table.entry ? formatChips(table.entry) : 'Free'} chips={formatChips(me?.chips ?? 0)}
        score={myPoints == null || dealing || hand.length < 13 ? '–' : String(myPoints)}
        me={{ name: meName, initials: meCode, color: me?.color ?? '#1F6B4A', avatar: me?.avatar ?? null, photo: photoUri(me?.photoUrl), turnSeconds: myTurn && table.deadline && !dealing ? config?.turnSeconds ?? 30 : undefined }}
        dropLabel={table.entry ? `${dropPts} pts` : `${dropPts} pts`} canDrop={table.phase === 'playing' && !out && table.size > 1 && !dealing}
        onDrop={() => setDropOpen(true)}
        autoSort={autoSort}
        onAutoSort={() => {
          tap();
          if (autoSort) {
            // switching off keeps the cards where they are now
            setGroups(userGroups.length ? userGroups : null);
            setAutoOffGen(dealGen);
          } else {
            setSelected([]);
            setAutoOffGen(-1);
          }
        }}
        canGroup={selected.length >= 2}
        onGroup={() => { if (selected.length < 2) { flash('Tap 2 or more cards, then GROUP.'); return; } makeGroup(); }} />
      {bubble ? (
        <Animated.View entering={FadeInUp.springify()} exiting={FadeOutUp} pointerEvents="none"
          style={{ position: 'absolute', left: st.x(POS.me.x + 40), top: st.y(330), paddingHorizontal: z(12), paddingVertical: z(6), borderRadius: z(14), backgroundColor: '#fff' }}>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(12), color: '#222' }}>{bubble}</Text>
        </Animated.View>
      ) : null}

      {/* labels under each group: ✓ Pure Sequence / Sequence / Set, or a red ✗ */}
      {!dealing && groupLabels.map((g) => <GroupLabel key={`l${g.key}`} st={st} x1={g.x1} x2={g.x2} ok={g.ok} text={g.text} points={g.points} />)}

      {hand.map((card, i) => (
        <HandCard
          key={card.id}
          card={card}
          index={i}
          x={layout.pos[i]?.x ?? st.x(150)}
          y={layout.pos[i]?.y ?? st.y(ROW_TOP)}
          width={layout.cw}
          lift={z(16)}
          selected={selected.includes(card.id)}
          wild={isWild(card)}
          tag={newId === card.id && !dealing ? 'NEW' : undefined}
          from={entering[card.id]?.from}
          delay={entering[card.id]?.delay}
          discardTo={openTL}
          discarding={discardingId === card.id}
          canDiscard={canPickDiscard}
          animate={animations}
          onTap={toggleSelect}
          onDrop={onDrop}
          finishTo={finishRect}
          onFinish={onFinishDrop}
          onDiscarded={onDiscarded}
        />
      ))}

      {/* actions over the selected card */}
      {selPos && table.canDiscard && !discardingId ? (
        <Animated.View entering={FadeIn.duration(150)} style={{ position: 'absolute', left: selPos.x + layout.cw / 2 - z(64), top: selPos.y - z(16) - z(30), width: z(128), flexDirection: 'row', justifyContent: 'center', gap: z(6), zIndex: 80, elevation: 30 }}>
          <Pressable onPress={() => { if (canDiscard) setDiscardingId(selected[0]); }} accessibilityRole="button" accessibilityLabel="Discard the selected card"
            style={({ pressed }) => ({ paddingHorizontal: z(10), height: z(24), borderRadius: z(12), backgroundColor: '#E8452C', borderWidth: 1, borderColor: '#fff', justifyContent: 'center', transform: [{ scale: pressed ? 0.94 : 1 }] })}>
            <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(10.5), color: '#fff' }}>DISCARD</Text>
          </Pressable>
          <Pressable onPress={() => setDeclareOpen(true)} accessibilityRole="button" accessibilityLabel="Finish: declare with this card"
            style={({ pressed }) => ({ paddingHorizontal: z(10), height: z(24), borderRadius: z(12), backgroundColor: declareHint?.ok ? '#2BB34A' : '#3A3A55', borderWidth: 1, borderColor: '#fff', justifyContent: 'center', transform: [{ scale: pressed ? 0.94 : 1 }] })}>
            <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(10.5), color: '#fff' }}>FINISH</Text>
          </Pressable>
        </Animated.View>
      ) : null}

      {/* best of N: the last game's winner and the score, while the next game starts */}
      {table.match?.between && table.match.last ? (
        <Animated.View key={`between-${table.match.deal}`} entering={FadeIn.duration(250)} accessibilityLiveRegion="polite"
          style={{ position: 'absolute', left: st.x(250), top: st.y(140), width: z(460), paddingVertical: z(12), paddingHorizontal: z(16), borderRadius: z(14), backgroundColor: 'rgba(10,8,20,0.9)', borderWidth: 1, borderColor: 'rgba(247,231,51,0.5)', alignItems: 'center', gap: z(8), zIndex: 60 }}>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(11), letterSpacing: z(1.5), color: 'rgba(255,255,255,0.7)' }}>
            {mk === 'pool' ? `POOL 101 · DEAL ${table.match.last.deal}` : mk === 'deals' ? `DEAL ${table.match.last.deal} OF ${table.match.of}` : `GAME ${table.match.last.deal} OF ${table.match.of}`}
          </Text>
          <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(18), color: C.yellow }}>
            {table.match.last.winnerIdx === table.you ? `You won this ${mk === 'best' ? 'game' : 'deal'}!` : table.match.last.winnerName ? `${table.match.last.winnerName} won this ${mk === 'best' ? 'game' : 'deal'}` : 'Deal over'}
          </Text>
          {/* Pool 101: who was knocked out by this deal */}
          {table.match.last.knocked?.length ? (
            <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(12), color: '#FF8A7A' }}>
              {table.match.last.knocked.map((i) => (i === table.you ? 'You are' : `${table.seats[i]?.name ?? 'A player'} is`)).join(', ')} out (101 points)
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: z(12) }}>
            {table.seats.map((s) => (
              <Text key={s.idx} style={{ fontFamily: fonts.uiBold, fontSize: z(11), color: table.match!.out?.[s.idx] ? 'rgba(255,255,255,0.45)' : '#fff' }}>
                {s.idx === table.you ? 'You' : s.name}: {mk === 'pool' ? (table.match!.out?.[s.idx] ? 'out' : `${table.match!.points[s.idx] ?? 0}/${table.match!.limit ?? 101}`)
                  : mk === 'deals' ? `${formatChips(table.match!.chips?.[s.idx] ?? 0)} chips`
                  : `${table.match!.wins[s.idx] ?? 0} won · ${table.match!.points[s.idx] ?? 0} pts`}
              </Text>
            ))}
          </View>
          <Text style={{ fontFamily: fonts.ui, fontSize: z(10.5), color: 'rgba(255,255,255,0.6)' }}>
            {mk === 'pool' ? 'Reach 101 points and you are out. Next deal starts in a moment…' : mk === 'deals' ? 'Most chips after the last deal wins. Next deal starts in a moment…' : 'Next game starts in a moment…'}
          </Text>
        </Animated.View>
      ) : null}
      {/* toss before the deal: one card dealt face down to each player, then all flip; highest plays first */}
      {table.toss && table.phase === 'playing' && hand.length === 0 && !dealing ? (
        <View key={`toss-${table.id}`} pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
          {table.toss.map((tc, k) => {
            const order = table.turnOrder?.length ? table.turnOrder : table.toss!.map((t) => t.idx);
            const tw = z(44);
            const c = seatCentre(tc.idx);
            // land just beside each player's avatar; yours sits above your avatar
            const to = tc.idx === table.you ? { x: c.x - tw / 2, y: st.y(POS.me.y - 120) } : { x: c.x + z(36), y: c.y - z(10) };
            return <TossCard key={tc.idx} st={st} card={tc.card} from={deckTL} to={to} delay={300 + k * 220} flipAt={600 + table.toss!.length * 220 + 250} place={order.indexOf(tc.idx)} w={tw} />;
          })}
        </View>
      ) : null}
      {dealing && elapsed < RIFFLE_MS ? <Riffle st={st} ms={RIFFLE_MS} /> : null}
      {dealFlights.map((f) => <FlyCard key={f.id} f={f} w={z(62)} />)}
      {dealing && tl && table.open ? (
        <FlyCard key={`open${deal?.at}`} f={{ id: 'open', card: table.open.card, from: deckTL, to: openTL, delay: Math.max(0, tl.openAt - elapsed), dur: 300, r0: -10, s1: 0.94 }} w={cardW} />
      ) : null}
      {flights.map((f) => <FlyCard key={f.id} f={f} w={cardW} />)}

      {/* ☰ menu: slides in from the left */}
      {menuOpen ? (
        <View style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, zIndex: 200, elevation: 50 }}>
          <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)' }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close the menu" onPress={() => setMenuOpen(false)} style={{ flex: 1 }} />
          </Animated.View>
          <Animated.View entering={SlideInLeft.duration(220)} exiting={SlideOutLeft.duration(160)} accessibilityViewIsModal
            style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: z(220), backgroundColor: '#15121F', borderRightWidth: 1, borderColor: 'rgba(255,255,255,0.12)', paddingTop: z(14), paddingHorizontal: z(10), gap: z(6) }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: z(6), paddingLeft: z(6) }}>
              <Text style={{ fontFamily: fonts.uiHeavy, fontSize: z(14), letterSpacing: 1, color: colors.goldBright }}>MENU</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close the menu" onPress={() => setMenuOpen(false)} hitSlop={10} style={{ padding: z(4) }}>
                <Icons.X size={z(18)} color="#fff" />
              </Pressable>
            </View>
            {([
              { key: 'leave', label: 'Leave Table', Icon: Icons.LogOut, color: '#FF8A80', show: true, run: () => setLeaveOpen(true) },
              { key: 'switch', label: 'Switch Table', Icon: Icons.Shuffle, color: '#fff', show: canSwitch, run: () => setSwitchOpen(true) },
              { key: 'settings', label: 'Settings', Icon: Icons.Settings, color: '#fff', show: true, run: () => setPanel('settings') },
              { key: 'info', label: 'Table Info', Icon: Icons.Info, color: '#fff', show: true, run: () => setPanel('info') },
              { key: 'rules', label: 'How to Play', Icon: Icons.HelpCircle, color: '#fff', show: true, run: () => setPanel('rules') },
            ]).filter((m) => m.show).map((m) => (
              <Pressable key={m.key} accessibilityRole="button" accessibilityLabel={m.label} onPress={() => { tap(); setMenuOpen(false); m.run(); }}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: z(10), height: z(40), paddingHorizontal: z(10), borderRadius: z(8), backgroundColor: pressed ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)' })}>
                <m.Icon size={z(17)} color={m.color} />
                <Text style={{ fontFamily: fonts.uiBold, fontSize: z(13.5), color: m.color }}>{m.label}</Text>
              </Pressable>
            ))}
          </Animated.View>
        </View>
      ) : null}

      {toast ? (
        <Animated.View entering={FadeIn} pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: st.y(96), alignItems: 'center' }}>
          <Text style={{ overflow: 'hidden', paddingHorizontal: z(14), paddingVertical: z(6), borderRadius: z(14), backgroundColor: 'rgba(12,10,20,0.96)', fontFamily: fonts.uiBold, fontSize: z(12), color: colors.goldBright }}>{toast}</Text>
        </Animated.View>
      ) : null}

      {table.phase === 'waiting' && !!table.privateCode && <WaitingRoom table={table} rect={{ x: st.x(14), y: st.y(12), w: z(806), h: z(408) }} s={st.k} />}
      {!connected && (
        <View pointerEvents="none" style={{ position: 'absolute', top: st.y(4), left: 0, right: 0, alignItems: 'center' }}>
          <Text style={{ paddingHorizontal: z(14), paddingVertical: z(5), borderRadius: z(12), backgroundColor: 'rgba(200,52,59,0.9)', fontFamily: fonts.uiBold, fontSize: z(11), color: '#fff', overflow: 'hidden' }}>Reconnecting… your turns are auto-played until you are back</Text>
        </View>
      )}

      <AnimatedModal visible={declareOpen} title="DECLARE HAND?" onClose={() => setDeclareOpen(false)} width={460}>
        <Text style={{ fontFamily: fonts.ui, fontSize: 13 * st.k, lineHeight: 19 * st.k, color: colors.text, marginBottom: 16 * st.k }}>
          {selected.length === 1 && hand.some((c) => c.id === selected[0])
            ? `You will throw ${label(hand.find((c) => c.id === selected[0])!)} and show your other 13 cards. ${declareHint?.ok ? 'Your cards look valid.' : `Careful: ${declareHint?.text ?? 'they may not be valid.'}`} A wrong show costs 80 points.`
            : 'First select the one card you want to throw. Your other 13 cards are then checked.'}
        </Text>
        <View style={{ flexDirection: 'row', gap: 12 * st.k }}>
          <GameButton s={st.k} variant="outline" label="Keep playing" style={{ flex: 1 }} onPress={() => setDeclareOpen(false)} />
          <GameButton s={st.k} label="Declare" style={{ flex: 1 }} disabled={selected.length !== 1} onPress={doDeclare} />
        </View>
      </AnimatedModal>

      <AnimatedModal visible={leaveOpen} title={table.phase === 'playing' ? 'EXIT GAME?' : 'LEAVE TABLE?'} onClose={() => setLeaveOpen(false)} width={440}>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: 14 * st.k, lineHeight: 20 * st.k, color: leaveCost > 0 ? '#FF8A80' : colors.text, marginBottom: 16 * st.k }}>
          {leaveText}
        </Text>
        <View style={{ flexDirection: 'row', gap: 12 * st.k }}>
          <GameButton s={st.k} variant="outline" label="Stay" style={{ flex: 1 }} onPress={() => setLeaveOpen(false)} />
          {table.phase === 'playing' && !out && table.size > 1 ? (
            <GameButton s={st.k} variant="outline" label="Drop, keep watching" style={{ flex: 1.3 }} onPress={async () => { setLeaveOpen(false); const r = await drop(); if (!r.ok) flash(r.error ?? 'Could not drop'); }} />
          ) : null}
          <GameButton s={st.k} variant="danger" label={table.phase === 'playing' ? 'Exit game' : 'Leave'} style={{ flex: 1 }} onPress={exit} />
        </View>
      </AnimatedModal>

      <AnimatedModal visible={switchOpen} title="SWITCH TABLE?" onClose={() => setSwitchOpen(false)} width={440}>
        <Text style={{ fontFamily: fonts.uiBold, fontSize: 14 * st.k, lineHeight: 20 * st.k, color: leaveCost > 0 ? '#FF8A80' : colors.text, marginBottom: 8 * st.k }}>
          {leaveText}
        </Text>
        <Text style={{ fontFamily: fonts.ui, fontSize: 13 * st.k, lineHeight: 19 * st.k, color: colors.text, marginBottom: 16 * st.k }}>
          {`You then join another ${modeTitle} table for ${table.size} players${table.entry ? ` (${formatChips(table.entry)} chips entry)` : ''}.`}
        </Text>
        <View style={{ flexDirection: 'row', gap: 12 * st.k }}>
          <GameButton s={st.k} variant="outline" label="Stay" style={{ flex: 1 }} onPress={() => setSwitchOpen(false)} />
          <GameButton s={st.k} label="Switch table" style={{ flex: 1 }} onPress={switchTable} />
        </View>
      </AnimatedModal>

      <AnimatedModal visible={panel === 'settings'} title="SETTINGS" onClose={() => setPanel(null)} width={420}>
        <View style={{ gap: 10 * st.k }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 * st.k }}>
            <Text style={{ width: 120 * st.k, fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.textWhite }}>Sound</Text>
            <Slider value={settings.sound} onChange={(v) => settings.update({ sound: v })} label="Sound volume" s={st.k} />
            <Text style={{ width: 34 * st.k, textAlign: 'right', fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.goldBright }}>{settings.sound}</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.textWhite }}>Background music</Text>
            <Toggle value={settings.music} onChange={(v) => settings.update({ music: v })} label="Background music" s={st.k} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.textWhite }}>Vibration</Text>
            <Toggle value={settings.haptics} onChange={(v) => settings.update({ haptics: v })} label="Vibration" s={st.k} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}>
            <Text style={{ fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.textWhite }}>Card animations</Text>
            <Toggle value={settings.animations} onChange={(v) => settings.update({ animations: v })} label="Card animations" s={st.k} />
          </View>
        </View>
      </AnimatedModal>

      <AnimatedModal visible={panel === 'info'} title="TABLE INFO" onClose={() => setPanel(null)} width={420}>
        <View style={{ gap: 6 * st.k }}>
          {([
            ['Table', table.privateCode ? (table.official ? `LR-${table.privateCode}` : table.privateCode) : `#${table.id.slice(-8).toUpperCase()}`],
            ['Game', matchTitle],
            ['Players', `${table.seats.length} of ${table.size}`],
            [table.pointValue ? 'Point value' : 'Entry', table.pointValue ? `${table.pointValue} per point · min ${formatChips(table.entry)} chips` : table.entry ? `${formatChips(table.entry)} chips` : 'Free'],
            ['Joker', `${table.jokerMode === 'closed' ? 'Closed joker' : 'Open joker'}${table.wild && !(table.jokerLocked && table.phase === 'playing') ? ` · wild ${wildLabel}` : ''}`],
            ['Drop', 'First drop 20 · middle drop 40 · wrong show 80 points'],
            ['Turn time', `${config?.turnSeconds ?? 30} seconds`],
          ] as const).map(([k, v]) => (
            <View key={k} style={{ flexDirection: 'row', gap: 10 * st.k }}>
              <Text style={{ width: 92 * st.k, fontFamily: fonts.ui, fontSize: 13 * st.k, color: colors.textMuted }}>{k}</Text>
              <Text style={{ flex: 1, fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.textWhite }}>{v}</Text>
            </View>
          ))}
        </View>
      </AnimatedModal>

      <AnimatedModal visible={panel === 'rules'} title="HOW TO PLAY" onClose={() => setPanel(null)}>
        <HowToPlayContent s={st.k} />
      </AnimatedModal>

      <AnimatedModal visible={dropOpen} title="DROP THIS DEAL?" onClose={() => setDropOpen(false)} width={440}>
        <Text style={{ fontFamily: fonts.ui, fontSize: 13 * st.k, lineHeight: 19 * st.k, color: colors.text, marginBottom: 16 * st.k }}>
          You give up this deal and take the drop points ({dropPts} before your first draw is the usual rule; the server works out the exact amount). You keep watching the table.
        </Text>
        <View style={{ flexDirection: 'row', gap: 12 * st.k }}>
          <GameButton s={st.k} variant="outline" label="Keep playing" style={{ flex: 1 }} onPress={() => setDropOpen(false)} />
          <GameButton s={st.k} variant="danger" label="Drop" style={{ flex: 1 }} onPress={async () => { setDropOpen(false); const r = await drop(); if (!r.ok) flash(r.error ?? 'Could not drop'); }} />
        </View>
      </AnimatedModal>

      <AnimatedModal visible={emoteOpen} title="QUICK CHAT" onClose={() => setEmoteOpen(false)} width={420}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 * st.k }}>
          {(config?.quickChat === false ? [] : emotes).map((e) => (
            <Pressable key={e} accessibilityRole="button"
              onPress={() => { setEmoteOpen(false); setBubble(e); chat(e); later(2200, () => setBubble(null)); }}
              style={{ minHeight: 44, paddingHorizontal: 16 * st.k, justifyContent: 'center', borderRadius: 22 * st.k, borderWidth: 1, borderColor: colors.goldLine, backgroundColor: 'rgba(232,198,106,0.08)' }}>
              <Text style={{ fontFamily: fonts.uiBold, fontSize: 13 * st.k, color: colors.goldBright }}>{e}</Text>
            </Pressable>
          ))}
          {config?.quickChat === false && <Text style={{ fontFamily: fonts.ui, fontSize: 13 * st.k, color: colors.text }}>Quick chat is turned off right now.</Text>}
        </View>
      </AnimatedModal>
    </View>
  );
}
