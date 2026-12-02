// Lightweight mutable deal simulator for bot playouts (no cloning per card, unlike the engine).

import { type Card, type Strain, LAST_TRICK_BONUS, cardPoints, sameCard, trumpOf } from '../engine/cards';
import { type PlayedCard, legalCards, winningIndex } from '../engine/tricks';
import { choosePlay } from './play';

export interface SimDeal {
  n: 2 | 4;
  strain: Strain;
  hands: Card[][];
  trick: PlayedCard[];
  turn: number;
  cardRaw: number[];
  tricksWon: number[];
  tricksDone: number;
  sideOf: (seat: number) => number;
  partnerOf: (seat: number) => number | null;
  attackingSide: number;
}

export function cloneSim(s: SimDeal): SimDeal {
  return {
    ...s,
    hands: s.hands.map((h) => h.slice()),
    trick: s.trick.slice(),
    cardRaw: s.cardRaw.slice(),
    tricksWon: s.tricksWon.slice(),
  };
}

export function simLegal(s: SimDeal): Card[] {
  return legalCards(s.hands[s.turn], s.trick, { trump: trumpOf(s.strain), partner: s.partnerOf(s.turn) });
}

export function simStep(s: SimDeal, card: Card): void {
  const seat = s.turn;
  const hand = s.hands[seat];
  hand.splice(
    hand.findIndex((c) => sameCard(c, card)),
    1,
  );
  s.trick.push({ seat, card });
  if (s.trick.length < s.n) {
    s.turn = (seat + 1) % s.n;
    return;
  }
  const winner = s.trick[winningIndex(s.trick, trumpOf(s.strain))].seat;
  const side = s.sideOf(winner);
  s.tricksWon[side]++;
  s.cardRaw[side] += s.trick.reduce((sum, p) => sum + cardPoints(p.card, s.strain), 0);
  s.tricksDone++;
  if (s.tricksDone === 8) s.cardRaw[side] += LAST_TRICK_BONUS;
  s.trick = [];
  s.turn = winner;
}

export const cardsLeft = (s: SimDeal): number => s.hands.reduce((n, h) => n + h.length, 0);

/** Once this few cards are left, `playOut` plays the rest perfectly for both sides. */
export interface Endgame {
  cards: number;
  /** The side whose raw-point lead is maximised (the other side minimises it). */
  side: number;
}

const lead = (s: SimDeal, side: number) => s.cardRaw[side] - s.cardRaw[1 - side];

/** Double-dummy search (alpha-beta): returns the final state of the best line for both sides. */
function search(s: SimDeal, side: number, alpha: number, beta: number): SimDeal {
  if (s.tricksDone === 8) return s;
  const maximise = s.sideOf(s.turn) === side;
  let best: SimDeal | null = null;
  let bestValue = maximise ? -Infinity : Infinity;
  for (const card of simLegal(s)) {
    const next = cloneSim(s);
    simStep(next, card);
    const end = search(next, side, alpha, beta);
    const v = lead(end, side);
    if (maximise ? v > bestValue : v < bestValue) [best, bestValue] = [end, v];
    if (maximise) alpha = Math.max(alpha, v);
    else beta = Math.min(beta, v);
    if (alpha >= beta) break;
  }
  return best!;
}

/** Plays the deal to the end with the heuristic policy for every seat (exactly near the end, if asked). */
export function playOut(s: SimDeal, endgame?: Endgame): void {
  while (s.tricksDone < 8) {
    if (endgame && cardsLeft(s) <= endgame.cards) {
      const end = search(cloneSim(s), endgame.side, -Infinity, Infinity);
      Object.assign(s, end);
      return;
    }
    const legal = simLegal(s);
    const seat = s.turn;
    const card =
      legal.length === 1
        ? legal[0]
        : choosePlay({
            hand: s.hands[seat],
            legal,
            trick: s.trick,
            strain: s.strain,
            seat,
            partner: s.partnerOf(seat),
            trickSize: s.n,
            attacking: s.sideOf(seat) === s.attackingSide,
            unseen: s.hands.flatMap((h, i) => (i === seat ? [] : h)),
          });
    simStep(s, card);
  }
}
