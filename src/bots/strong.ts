// Strong bots: Monte Carlo over hidden cards. For each candidate move, deal the unseen cards
// many times consistently with what is known, play the rest out, and pick the best average score.

import { type Card, type Strain, type Suit, cardPoints as cardValue, makeDeck, rankStrength, sameCard, trumpOf } from '../engine/cards';
import { type BazarAction, type BazarState, type Contract, type ContraLevel, MAX_LEVEL, MIN_LEVEL, bazarOptions, teamOf4 } from '../engine/bazar';
import { BLOT_VALUE, compareCombos, resolveCombos } from '../engine/combos';
import type { Declarations } from '../engine/declare';
import { type Deal4, legalCards4, order4, partnerOf4 } from '../engine/deal4';
import { type Deal2, type TrumpAction, legalCards2, trumpOptions2 } from '../engine/deal2';
import { type Rng, shuffle } from '../engine/rng';
import { type DealTally, score2, score4 } from '../engine/scoring';
import { type PlayedCard, winningIndex } from '../engine/tricks';
import { handStrength } from './evaluate';
import { inferVoids, sampleHands, without } from './knowledge';
import { type SimDeal, cloneSim, playOut, simStep } from './sim';

/** How many hidden-card layouts to try per decision; more is slower and stronger. */
export interface Samples {
  play: number;
  bid: number;
  trump: number;
  /** Cards left (all hands) from which play is searched exactly, in 4- and 2-player deals; 0 = never. */
  end4?: number;
  end2?: number;
}
const STRAINS: Strain[] = ['S', 'H', 'D', 'C', 'NT'];

const argmax = (values: number[]): number => values.reduce((best, v, i) => (v > values[best] ? i : best), 0);
const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
const noVoids = (n: number) => Array.from({ length: n }, () => new Set<Suit>());

/**
 * Weight of each raw card point next to the deal's score. The score is rounded to tens (and is
 * all-or-nothing once a contract is decided), so on its own it cannot tell a ten given away from a
 * seven: such moves looked "equal" and one was picked at random. Ten raw points count as one point
 * of score, so cards are not thrown away for nothing, yet a real point of score still decides.
 */
const CARD_POINT_TIEBREAK = 0.1;

/**
 * Drawing trumps: the side that chose trump, on lead, holding the best trump still out while
 * others may hold trumps, plays it first.
 */
function drawTrump(legal: readonly Card[], trickEmpty: boolean, attacking: boolean, trump: Suit | null, unseen: readonly Card[]): Card | null {
  if (!trickEmpty || !attacking || !trump) return null;
  const mine = legal.filter((c) => c.suit === trump);
  const out = unseen.filter((c) => c.suit === trump);
  if (!mine.length || !out.length) return null;
  const top = mine.reduce((a, b) => (rankStrength(b.rank, true) > rankStrength(a.rank, true) ? b : a));
  return out.some((c) => rankStrength(c.rank, true) > rankStrength(top.rank, true)) ? null : top;
}

const unique = (cards: readonly Card[]): Card[] =>
  cards.filter((c, i) => cards.findIndex((o) => sameCard(o, c)) === i);

/**
 * What the bot can rely on about combinations at this point: cards others have shown (still in their hands),
 * the expected combination points (announced ones assumed to be shown) and Բլոտ once it is ours or called.
 */
function knownCombos(
  decl: Declarations,
  seat: number,
  tricksDone: number,
  strain: Strain,
  order: readonly number[],
  teamOf: (s: number) => number,
  played: readonly PlayedCard[],
): { fixed: Card[][]; comboRaw: number[]; blotRaw: number[] } {
  const expected = decl.shown.map((sh, s) => {
    if (tricksDone >= 2 || sh.length) return sh;
    if (decl.leader !== null && decl.sides[s] !== decl.leader) return [];
    return decl.announced[s] ?? [];
  });
  const { comboRaw } = compareCombos(expected, strain, order, teamOf, 2, null);
  const trump = trumpOf(strain);
  const b = decl.blotSeat;
  const called = b !== null && played.some((p) => p.seat === b && p.card.suit === trump && (p.card.rank === 'K' || p.card.rank === 'Q'));
  const blotRaw = [0, 0];
  if (b !== null && (b === seat || called)) blotRaw[teamOf(b)] = BLOT_VALUE;
  const playedCards = played.map((p) => p.card);
  const fixed = decl.shown.map((sh, s) =>
    s === seat ? [] : without(unique(sh.flatMap((c) => c.cards)), playedCards),
  );
  return { fixed, comboRaw, blotRaw };
}

// ---------------------------------------------------------------- 4 players: play

export function strongPlay4(d: Deal4, seat: number, rng: Rng, samples: number, endgame = 0): Card {
  const legal = legalCards4(d, seat);
  if (legal.length === 1) return legal[0];
  const contract = d.contract!;
  const strain = contract.bid.strain;
  const trump = trumpOf(strain);
  const tricks = d.tricks.map((t) => t.cards);
  const played = [...tricks.flat(), ...d.trick].map((p) => p.card);
  const myHand = d.hands[seat];
  const pool = without(without(makeDeck(32), myHand), played);
  const draw = drawTrump(legal, d.trick.length === 0, teamOf4(seat) === contract.team, trump, pool);
  if (draw) return draw;
  const voids = inferVoids(4, [...tricks, d.trick], trump, partnerOf4);
  const { fixed, comboRaw, blotRaw } = knownCombos(d.decl!, seat, d.tricks.length, strain, order4(d.dealer), teamOf4, [
    ...tricks.flat(),
    ...d.trick,
  ]);
  const counts = d.hands.map((h, s) => (s === seat ? 0 : h.length));
  const tally = { cardRaw: [0, 0], tricksWon: [0, 0] };
  for (const t of d.tricks) {
    const side = teamOf4(t.winner);
    tally.tricksWon[side]++;
    tally.cardRaw[side] += t.cards.reduce((s, p) => s + cardValue(p.card, strain), 0);
  }

  // The bazar still tells us something: judge each sampled hand together with what that seat already played.
  const playedBy = [0, 1, 2, 3].map((s) => [...tricks.flat(), ...d.trick].filter((p) => p.seat === s).map((p) => p.card));
  // A raise of the partner's suit shows the J or the 9. If only one of them can still be with the
  // raiser (the other is in our hand or already played elsewhere), it is certainly there.
  for (const [s, suit] of raisesWithHonour(d.bazar)) {
    if (s === seat || playedBy[s].some((c) => c.suit === suit && (c.rank === 'J' || c.rank === '9'))) continue;
    const possible = pool.filter((c) => c.suit === suit && (c.rank === 'J' || c.rank === '9'));
    if (possible.length === 1 && !fixed[s].some((c) => sameCard(c, possible[0]))) fixed[s] = [...fixed[s], possible[0]];
  }
  // Jump bids show trump honours: those cards are certainly with the bidder (if not played or ours).
  for (const [s, cards] of jumpHonours(d.bazar)) {
    if (s === seat) continue;
    const add = cards.filter((c) => pool.some((p) => sameCard(p, c)) && !fixed.some((f) => f.some((x) => sameCard(x, c))));
    if (fixed[s].length + add.length <= counts[s]) fixed[s] = [...fixed[s], ...add];
  }
  const fitsBids = bidsAccept(d.bazar, seat);
  const accept = (hands: Card[][]) => fitsBids(hands.map((h, s) => [...h, ...playedBy[s]]));

  const totals = legal.map(() => 0);
  for (let k = 0; k < samples; k++) {
    const hands = sampleHands(pool, counts, voids, fixed, rng, accept);
    hands[seat] = myHand.slice();
    const base: SimDeal = {
      n: 4,
      strain,
      hands,
      trick: d.trick.slice(),
      turn: seat,
      cardRaw: tally.cardRaw.slice(),
      tricksWon: tally.tricksWon.slice(),
      tricksDone: d.tricks.length,
      sideOf: teamOf4,
      partnerOf: partnerOf4,
      attackingSide: contract.team,
    };
    legal.forEach((card, i) => {
      const s = cloneSim(base);
      simStep(s, card);
      playOut(s, endgame ? { cards: endgame, side: teamOf4(seat) } : undefined);
      const me = teamOf4(seat);
      totals[i] += diff4(contract, s, comboRaw, blotRaw, me) + CARD_POINT_TIEBREAK * (s.cardRaw[me] - s.cardRaw[1 - me]);
    });
  }
  return keepPoints(legal, totals, samples, d.trick, seat, trump, strain, (s) => teamOf4(s) === teamOf4(seat));
}

/** Below this many points per deal on average, the cheaper card is preferred (see `keepPoints`). */
const KEEP_MARGIN = 3;

/**
 * While the other side is winning the trick, give it no points it does not need: if the chosen card
 * does not win, play the cheapest card that also does not, unless that is clearly worse on average
 * (e.g. the partner, still to play, surely takes it). This keeps sampling noise from throwing an ace
 * or a ten under the other side's card.
 */
function keepPoints(
  legal: readonly Card[],
  totals: readonly number[],
  samples: number,
  trick: readonly PlayedCard[],
  seat: number,
  trump: Suit | null,
  strain: Strain,
  ours: (s: number) => boolean,
): Card {
  const i = argmax([...totals]);
  if (!trick.length) return legal[i];
  const wins = (c: Card) => winningIndex([...trick, { seat, card: c }], trump) === trick.length;
  if (ours(trick[winningIndex(trick, trump)].seat) || wins(legal[i])) return legal[i];
  const value = (c: Card) => cardValue(c, strain) + (c.suit === trump ? 1 : 0);
  let pick = i;
  legal.forEach((c, j) => {
    if (wins(c) || value(c) >= value(legal[pick])) return;
    if ((totals[i] - totals[j]) / samples <= KEEP_MARGIN) pick = j;
  });
  return legal[pick];
}

function diff4(contract: Contract, s: SimDeal, comboRaw: number[], blotRaw: number[], side: number): number {
  const t: DealTally = { cardRaw: s.cardRaw, tricksWon: s.tricksWon, comboRaw, blotRaw };
  const p = score4(contract, t).points;
  return p[side] - p[1 - side];
}

// ---------------------------------------------------------------- 4 players: bazar

interface Layout {
  hands: Card[][];
}

const RAISE_HONOURS = ['J', '9', 'A'];

/**
 * Whether `strain` is the partner's suit for `seat`: a suit the partner named before `seat` did
 * (looking at the first `upTo` bazar moves). Bidding it is a raise, even over an opponent's bid.
 */
export function partnerSuit(b: BazarState, seat: number, strain: Strain, upTo = b.history.length): boolean {
  if (strain === 'NT') return false;
  const first = b.history
    .slice(0, upTo)
    .find((h) => (h.seat === seat || h.seat === (seat + 2) % 4) && h.action.type === 'bid' && h.action.bid.strain === strain);
  return first?.seat === (seat + 2) % 4;
}

/**
 * Raises of the partner's trump suit, by seat: the suit and how many times. By convention the
 * first raise shows the J or the 9 of that suit, and each further raise one more of J, 9, A.
 */
export function partnerRaises(b: BazarState): Map<number, { suit: Suit; count: number }> {
  const raised = new Map<number, { suit: Suit; count: number }>();
  b.history.forEach(({ seat, action }, i) => {
    if (action.type !== 'bid' || !partnerSuit(b, seat, action.bid.strain, i)) return;
    const suit = action.bid.strain as Suit;
    const prev = raised.get(seat);
    raised.set(seat, { suit, count: prev?.suit === suit ? prev.count + 1 : 1 });
  });
  return raised;
}

/** Seats that raised their partner's suit (showing the J or the 9), and the suit. */
export function raisesWithHonour(b: BazarState): Map<number, Suit> {
  return new Map([...partnerRaises(b)].map(([s, r]) => [s, r.suit]));
}

/** Whether `hand` may raise its partner's `suit` once more under the J / 9 / A convention. */
export function mayRaise(b: BazarState, seat: number, hand: readonly Card[], suit: Suit): boolean {
  const done = partnerRaises(b).get(seat);
  const count = done?.suit === suit ? done.count : 0;
  const held = hand.filter((c) => c.suit === suit && RAISE_HONOURS.includes(c.rank));
  const jackOrNine = held.some((c) => c.rank === 'J' || c.rank === '9');
  return jackOrNine && held.length > count;
}

const holdsRaise = (hand: readonly Card[], suit: Suit, count: number): boolean => {
  const held = hand.filter((c) => c.suit === suit && RAISE_HONOURS.includes(c.rank));
  return held.some((c) => c.rank === 'J' || c.rank === '9') && held.length >= count;
};

/**
 * Jump bids (RULES: bazar conventions). A bid above the lowest allowed level shows trump honours:
 * one level higher (opening 9, or raising by 2) the J and the 9; two levels higher (opening 10, or
 * raising by 3) the J, the 9 and the A. In Բոյ: 3 aces, then 4 aces. Larger jumps are not made.
 */
export function allowedJump(hand: readonly Card[], strain: Strain): number {
  if (strain === 'NT') {
    const aces = hand.filter((c) => c.rank === 'A').length;
    return aces >= 4 ? 2 : aces >= 3 ? 1 : 0;
  }
  const has = (rank: string) => hand.some((c) => c.suit === strain && c.rank === rank);
  if (!has('J') || !has('9')) return 0;
  return has('A') ? 2 : 1;
}

/** Each bid's jump: how many levels above the lowest it could have been. */
export function bidJumps(b: BazarState): { seat: number; strain: Strain; jump: number }[] {
  const out: { seat: number; strain: Strain; jump: number }[] = [];
  let standing: number | null = null;
  for (const { seat, action } of b.history) {
    if (action.type !== 'bid') continue;
    const lowest = standing === null ? MIN_LEVEL : standing + 1;
    out.push({ seat, strain: action.bid.strain, jump: Math.max(0, action.bid.level - lowest) });
    standing = action.bid.level;
  }
  return out;
}

/** Cards a jump bid shows for certain: J, 9 (and A) of the suit, or all four aces in Բոյ. */
export function jumpHonours(b: BazarState): Map<number, Card[]> {
  const shown = new Map<number, Card[]>();
  for (const { seat, strain, jump } of bidJumps(b)) {
    if (jump < 1) continue;
    const cards: Card[] =
      strain === 'NT'
        ? jump >= 2
          ? (['S', 'H', 'D', 'C'] as Suit[]).map((suit) => ({ suit, rank: 'A' as const }))
          : []
        : (jump >= 2 ? ['J', '9', 'A'] : ['J', '9']).map((rank) => ({ suit: strain, rank }) as Card);
    shown.set(seat, unique([...(shown.get(seat) ?? []), ...cards]));
  }
  return shown;
}

/** Opponents' and partner's bids say something about their hands: reject layouts that contradict them. */
export function bidsAccept(b: BazarState, seat: number) {
  const threeAces = bidJumps(b).filter((j) => j.seat !== seat && j.strain === 'NT' && j.jump === 1).map((j) => j.seat);
  const honours = [...jumpHonours(b)].filter(([s]) => s !== seat);
  const best = new Map<number, { level: number; strain: Strain }>();
  for (const h of b.history) {
    if (h.seat !== seat && h.action.type === 'bid') best.set(h.seat, h.action.bid);
  }
  const raises = [...partnerRaises(b)].filter(([s]) => s !== seat);
  return (hands: Card[][]) =>
    [...best].every(([s, bid]) => raises.some(([r]) => r === s) || handStrength(hands[s], bid.strain) + 25 >= Math.min(bid.level, 16) * 10 - 20) &&
    raises.every(([s, r]) => holdsRaise(hands[s], r.suit, r.count)) &&
    honours.every(([s, cards]) => cards.every((c) => hands[s].some((h) => sameCard(h, c)))) &&
    threeAces.every((s) => hands[s].filter((c) => c.rank === 'A').length >= 3);
}

function sampleLayouts(b: BazarState, seat: number, hand: readonly Card[], rng: Rng, n: number): Layout[] {
  const pool = without(makeDeck(32), hand);
  const counts = [8, 8, 8, 8].map((c, s) => (s === seat ? 0 : c));
  const accept = bidsAccept(b, seat);
  return Array.from({ length: n }, () => {
    const hands = sampleHands(pool, counts, noVoids(4), [[], [], [], []], rng, accept);
    hands[seat] = hand.slice();
    return { hands };
  });
}

interface Outcome {
  tally: DealTally;
}

/** Plays every layout out with the given strain and attacking team. */
function outcomes(layouts: Layout[], dealer: number, strain: Strain, attackingTeam: number): Outcome[] {
  return layouts.map(({ hands }) => {
    const combos = resolveCombos(hands, strain, order4(dealer), teamOf4, 2);
    const s: SimDeal = {
      n: 4,
      strain,
      hands: hands.map((h) => h.slice()),
      trick: [],
      turn: (dealer + 1) % 4,
      cardRaw: [0, 0],
      tricksWon: [0, 0],
      tricksDone: 0,
      sideOf: teamOf4,
      partnerOf: partnerOf4,
      attackingSide: attackingTeam,
    };
    playOut(s);
    return { tally: { cardRaw: s.cardRaw, tricksWon: s.tricksWon, comboRaw: combos.comboRaw, blotRaw: combos.blotRaw } };
  });
}

function contractEV(outs: Outcome[], contract: Contract, side: number): number {
  return mean(
    outs.map((o) => {
      const p = score4(contract, o.tally).points;
      return p[side] - p[1 - side];
    }),
  );
}

export function strongBazar4(b: BazarState, seat: number, hand: readonly Card[], rng: Rng, samples: number): BazarAction | null {
  const o = bazarOptions(b, seat);
  const me = teamOf4(seat);
  const cur = b.current;

  if (b.phase === 'awaitSur') {
    if (!o.sur || seat !== cur!.seat) return null;
    const outs = outcomes(sampleLayouts(b, seat, hand, rng, samples), b.dealer, cur!.bid.strain, me);
    const c = (contra: ContraLevel): Contract => ({ declarer: seat, team: me, bid: cur!.bid, contra });
    return contractEV(outs, c(2), me) > contractEV(outs, c(1), me) + 1 ? { type: 'sur' } : { type: 'pass' };
  }
  if (seat !== b.turn) return null;

  const layouts = sampleLayouts(b, seat, hand, rng, samples);
  const contractOf = (declarer: number, bid = cur!.bid, contra: ContraLevel = 0): Contract => ({
    declarer,
    team: teamOf4(declarer),
    bid,
    contra,
  });
  // EV for us if the standing contract is played.
  let standingEV = 0;
  if (cur) {
    const outs = outcomes(layouts, b.dealer, cur.bid.strain, teamOf4(cur.seat));
    standingEV = contractEV(outs, contractOf(cur.seat), me);
    if (o.contra && cur.bid.level >= 9) {
      const contraEV = contractEV(outs, contractOf(cur.seat, cur.bid, 1), me);
      if (contraEV > standingEV + 3) return { type: 'contra' };
    }
  }
  if (b.phase === 'lastBidderOption' || o.minLevel === null || o.mustKaput) return { type: 'pass' };

  // Bidding a suit the partner named is a raise (also over an opponent's bid), which by convention
  // shows the J or 9 (then the other one, then the A), one level at a time.
  const isRaise = (strain: Strain) => partnerSuit(b, seat, strain);
  const raiseSuit = cur && cur.seat === (seat + 2) % 4 && isRaise(cur.bid.strain) ? cur.bid.strain : null;
  let best: { ev: number; level: number; strain: Strain } | null = null;
  for (const strain of STRAINS) {
    if (isRaise(strain) && !mayRaise(b, seat, hand, strain as Suit)) continue;
    const outs = outcomes(layouts, b.dealer, strain, me);
    // Only the jumps the hand is allowed to make (J+9 → one level, J+9+A → two).
    const top = Math.min(MAX_LEVEL, o.minLevel + allowedJump(hand, strain));
    for (let level = o.minLevel; level <= top; level++) {
      const ev = contractEV(outs, contractOf(seat, { level, strain, kaput: false }), me);
      if (!best || ev > best.ev) best = { ev, level, strain };
    }
  }
  const threshold = !cur ? 0 : teamOf4(cur.seat) === me ? standingEV + 4 : standingEV;
  // A raise also tells the partner about the J / 9 / A, so it is made unless it clearly costs.
  if (best && best.strain === raiseSuit && best.ev > standingEV - 2) {
    return { type: 'bid', bid: { level: best.level, strain: best.strain, kaput: false } };
  }
  if (!best || best.ev <= threshold) return { type: 'pass' };
  return { type: 'bid', bid: { level: best.level, strain: best.strain, kaput: false } };
}

// ---------------------------------------------------------------- 2 players

export function strongTrump2(d: Deal2, seat: number, rng: Rng, samples: number): TrumpAction {
  const o = trumpOptions2(d, seat);
  // Round 1: take the turned suit (with the card). Round 2: every other strain, with or without the card.
  const options: { strain: Strain; takeCard: boolean }[] = o.take
    ? [{ strain: d.turnUp.suit, takeCard: true }]
    : o.name.flatMap((strain) => [false, true].map((takeCard) => ({ strain, takeCard })));
  const first = 1 - d.dealer;
  const pool = without(without(makeDeck(24), d.hands[seat]), [d.turnUp]);
  const totals = options.map(() => 0);
  for (let k = 0; k < samples; k++) {
    const rest = shuffle(pool, rng);
    options.forEach(({ strain, takeCard }, i) => {
      const hands: Card[][] = [[], []];
      hands[seat] = [...d.hands[seat], ...(takeCard ? [d.turnUp] : [])];
      hands[1 - seat] = rest.slice(0, 5);
      let next = 5;
      for (const s of [first, d.dealer]) {
        const n = takeCard && s === seat ? 2 : 3;
        hands[s].push(...rest.slice(next, next + n));
        next += n;
      }
      const combos = resolveCombos(hands, strain, [first, d.dealer], (s) => s, 2);
      const s: SimDeal = {
        n: 2,
        strain,
        hands: hands.map((h) => h.slice()),
        trick: [],
        turn: first,
        cardRaw: [0, 0],
        tricksWon: [0, 0],
        tricksDone: 0,
        sideOf: (x) => x,
        partnerOf: () => null,
        attackingSide: seat,
      };
      playOut(s);
      const p = score2(seat, { cardRaw: s.cardRaw, tricksWon: s.tricksWon, comboRaw: combos.comboRaw, blotRaw: combos.blotRaw }).points;
      totals[i] += p[seat] - p[1 - seat];
    });
  }
  const i = argmax(totals);
  if (o.pass && totals[i] / samples < 1) return { type: 'pass' };
  return o.take ? { type: 'take' } : { type: 'name', ...options[i] };
}

export function strongPlay2(d: Deal2, seat: number, rng: Rng, samples: number, endgame = 0): Card {
  const legal = legalCards2(d, seat);
  if (legal.length === 1) return legal[0];
  const opp = 1 - seat;
  const strain = d.trump!;
  const tricks = d.tricks.map((t) => t.cards);
  const played = [...tricks.flat(), ...d.trick].map((p) => p.card);
  const myHand = d.hands[seat];
  const playedAll = [...tricks.flat(), ...d.trick];
  const turnUpPlayed = played.some((c) => sameCard(c, d.turnUp));
  // Unseen cards: the opponent's hand plus the undealt stock. The turned card is known: in the stock,
  // or in the hand of whoever took it.
  let pool = without(without(makeDeck(24), myHand), played);
  if (!d.tookCard) pool = without(pool, [d.turnUp]);
  const draw = drawTrump(legal, d.trick.length === 0, seat === d.taker, trumpOf(strain), pool);
  if (draw) return draw;
  const voids = [...inferVoids(2, [...tricks, d.trick], trumpOf(strain), () => null), new Set<Suit>()];
  const known = knownCombos(d.decl!, seat, d.tricks.length, strain, [1 - d.dealer, d.dealer], (s) => s, playedAll);
  const oppFixed = unique([...known.fixed[opp], ...(d.tookCard && d.taker === opp && !turnUpPlayed ? [d.turnUp] : [])]);
  const fixed: Card[][] = [[], [], []];
  fixed[opp] = oppFixed;
  const counts = [0, 0, 0];
  counts[opp] = d.hands[opp].length;
  counts[2] = pool.length - counts[opp];
  const { comboRaw, blotRaw } = known;
  const tally = { cardRaw: [0, 0], tricksWon: [0, 0] };
  for (const t of d.tricks) {
    tally.tricksWon[t.winner]++;
    tally.cardRaw[t.winner] += t.cards.reduce((s, p) => s + cardValue(p.card, strain), 0);
  }

  const totals = legal.map(() => 0);
  for (let k = 0; k < samples; k++) {
    const sampled = sampleHands(pool, counts, voids, fixed, rng);
    const hands: Card[][] = [[], []];
    hands[seat] = myHand.slice();
    hands[opp] = sampled[opp];
    const base: SimDeal = {
      n: 2,
      strain,
      hands,
      trick: d.trick.slice() as PlayedCard[],
      turn: seat,
      cardRaw: tally.cardRaw.slice(),
      tricksWon: tally.tricksWon.slice(),
      tricksDone: d.tricks.length,
      sideOf: (x) => x,
      partnerOf: () => null,
      attackingSide: d.taker!,
    };
    legal.forEach((card, i) => {
      const s = cloneSim(base);
      simStep(s, card);
      playOut(s, endgame ? { cards: endgame, side: seat } : undefined);
      const p = score2(d.taker!, { cardRaw: s.cardRaw, tricksWon: s.tricksWon, comboRaw, blotRaw }).points;
      totals[i] += p[seat] - p[opp] + CARD_POINT_TIEBREAK * (s.cardRaw[seat] - s.cardRaw[opp]);
    });
  }
  return keepPoints(legal, totals, samples, d.trick, seat, trumpOf(strain), strain, (s) => s === seat);
}
