// Bazar conventions and card play the bots must respect (reported from real games).

import { describe, expect, it } from 'vitest';
import { bazar4, cardId, mulberry32, newDeclarations, parseCards as p, startDeal4 } from '../src/engine';
import { botBazar4, botPlay4 } from '../src/bots';
import { mayRaise, partnerRaises } from '../src/bots/strong';

describe('raising the partner’s suit (J / 9, then A)', () => {
  // Dealer 3: seat 0 speaks first and bids 8♥; seat 1 passes; seat 2 (partner of 0) is to speak.
  const opened = () => {
    let d = startDeal4(3, mulberry32(9));
    d = bazar4(d, 0, { type: 'bid', bid: { level: 8, strain: 'H', kaput: false } });
    d = bazar4(d, 1, { type: 'pass' });
    return d;
  };

  it('a raise needs the J or the 9; each further raise one more of J, 9, A', () => {
    const b = opened().bazar;
    expect(mayRaise(b, 2, p('AH KH QH AS AD AC 10S 10D'), 'H')).toBe(false);
    expect(mayRaise(b, 2, p('9H 7C 8C 7D 8D 7S 8S QS'), 'H')).toBe(true);
    let d = bazar4(opened(), 2, { type: 'bid', bid: { level: 9, strain: 'H', kaput: false } });
    expect(partnerRaises(d.bazar).get(2)).toEqual({ suit: 'H', count: 1 });
    d = bazar4(d, 3, { type: 'pass' });
    d = bazar4(d, 0, { type: 'pass' });
    d = bazar4(d, 1, { type: 'pass' });
    // A second raise needs two of J, 9, A.
    expect(mayRaise(d.bazar, 2, p('9H 7C 8C 7D 8D 7S 8S QS'), 'H')).toBe(false);
    expect(mayRaise(d.bazar, 2, p('9H AH 8C 7D 8D 7S 8S QS'), 'H')).toBe(true);
  });

  it('a bot without the J or 9 of the partner’s suit never raises it', () => {
    const d = opened();
    // Strong in hearts by aces and kings, but no J♥ or 9♥.
    const hand = p('AH 10H KH AS AD AC 10S 10D');
    for (let k = 0; k < 6; k++) {
      const a = botBazar4(d.bazar, 2, hand, 10, mulberry32(k));
      expect(a?.type === 'bid' && a.bid.strain === 'H').toBe(false);
    }
  });
});

describe('raising over an opponent’s bid', () => {
  // Reported: we bid ♥ holding 10♥ A♥ J♥, partner "raised" with only K♥ Q♥ — the 9♥ was an opponent's.
  it('a bid of the partner’s suit after an opponent’s bid is still a raise and needs J or 9', () => {
    let d = startDeal4(3, mulberry32(9));
    d = bazar4(d, 0, { type: 'bid', bid: { level: 8, strain: 'H', kaput: false } });
    d = bazar4(d, 1, { type: 'bid', bid: { level: 9, strain: 'S', kaput: false } });
    const hand = p('KH QH 7H AS AD AC 10D KC');
    for (const level of [1, 2, 3, 4, 7, 10] as const) {
      for (let k = 0; k < 4; k++) {
        const a = botBazar4(d.bazar, 2, hand, level, mulberry32(k));
        expect(a?.type === 'bid' && a.bid.strain === 'H').toBe(false);
      }
    }
  });
});

describe('no points thrown under the other side’s trick', () => {
  it('in Բոյ, keeps the ten under the opponent’s ace (reported)', () => {
    // Contract 8 Բոյ by seat 1. Seat 1 leads A♥. Seat 2 (bot, our partner) has no hearts and holds
    // 10♣ J♣: it must not throw the 10 (10 points) when the J (2 points) does the same job.
    let d = startDeal4(0, mulberry32(4));
    d = bazar4(d, 1, { type: 'bid', bid: { level: 8, strain: 'NT', kaput: false } });
    for (const seat of [2, 3, 0, 1]) d = bazar4(d, seat, { type: 'pass' });
    expect(d.phase).toBe('play');
    const hands = [
      p('KH QH JH 9H 8D 7D 9C 8C'),
      p('10H 8H 7H AS KS QS JS'),
      p('10C JC AD KD QD 10D 9D 7S'),
      p('AC KC QC 7C 10S 9S 8S JD'),
    ];
    const trick = [{ seat: 1, card: p('AH')[0] }];
    const deal = {
      ...d,
      hands,
      dealtHands: hands.map((h, i) => [...h, ...trick.filter((t) => t.seat === i).map((t) => t.card)]),
      decl: { ...newDeclarations(hands, 'NT', [0, 1, 0, 1]), announced: [[], [], [], []] },
      trick,
      turn: 2,
    };
    for (let k = 0; k < 6; k++) {
      const c = cardId(botPlay4(deal, 2, 10, mulberry32(k)));
      expect(['10C', 'AD', '10D']).not.toContain(c);
    }
  });

  it('second to play, void, keeps the ace under the opponent’s diamond', () => {
    // Contract 8♠ by seat 0, who leads A♦. Seat 1 (bot) has no diamonds and no spades: discard 7♣, not A♣.
    let d = startDeal4(3, mulberry32(4));
    d = bazar4(d, 0, { type: 'bid', bid: { level: 8, strain: 'S', kaput: false } });
    for (const seat of [1, 2, 3, 0]) d = bazar4(d, seat, { type: 'pass' });
    const hands = [
      p('AS 10S KS QS 10D 9D 8D'),
      p('AC 7C 8C 9C KH QH 7H 8H'),
      p('JS 9S 8S 7S KD QD JD 9H'),
      p('JC QC KC 10C AH 10H JH 7D'),
    ];
    const trick = [{ seat: 0, card: p('AD')[0] }];
    const deal = {
      ...d,
      hands,
      dealtHands: hands.map((h, i) => [...h, ...trick.filter((t) => t.seat === i).map((t) => t.card)]),
      decl: { ...newDeclarations(hands, 'S', [0, 1, 0, 1]), announced: [[], [], [], []] },
      trick,
      turn: 1,
    };
    for (let k = 0; k < 4; k++) expect(cardId(botPlay4(deal, 1, 10, mulberry32(k)))).not.toBe('AC');
  });

  it('the last player, unable to win, keeps the ace', () => {
    // Contract 8♠ by seat 0. Trick: seat 0 leads 7♦, seat 1 plays K♦, seat 2 ruffs with J♠.
    // Seat 3 (bot, side of seat 1) has no diamonds and no trumps: it should discard 7♣, not A♣ or 10♥.
    let d = startDeal4(3, mulberry32(4));
    d = bazar4(d, 0, { type: 'bid', bid: { level: 8, strain: 'S', kaput: false } });
    for (const seat of [1, 2, 3, 0]) d = bazar4(d, seat, { type: 'pass' });
    expect(d.phase).toBe('play');
    const hands = [
      p('AS 10S KS QS AD 10D 9D'),
      p('9S 8S 7S QD JD 8D AH'),
      p('KH QH JH 9H 8H 7H QC'),
      p('AC 10H 7C 8C 9C JC KC 10C'),
    ];
    const trick = [
      { seat: 0, card: p('7D')[0] },
      { seat: 1, card: p('KD')[0] },
      { seat: 2, card: p('JS')[0] },
    ];
    const deal = {
      ...d,
      hands,
      dealtHands: hands.map((h, i) => [...h, ...trick.filter((t) => t.seat === i).map((t) => t.card)]),
      decl: { ...newDeclarations(hands, 'S', [0, 1, 0, 1]), announced: [[], [], [], []] },
      trick,
      turn: 3,
    };
    for (let k = 0; k < 4; k++) {
      const c = cardId(botPlay4(deal, 3, 10, mulberry32(k)));
      expect(['AC', '10H', '10C']).not.toContain(c);
    }
  });
});

describe('jump bids show trump honours', () => {
  it('J+9 allows one level, J+9+A two; in Բոյ 3 aces one, 4 aces two', async () => {
    const { allowedJump } = await import('../src/bots/strong');
    expect(allowedJump(p('JH 9H 7C'), 'H')).toBe(1);
    expect(allowedJump(p('JH 9H AH'), 'H')).toBe(2);
    expect(allowedJump(p('JH AH KH'), 'H')).toBe(0);
    expect(allowedJump(p('AS AH AD 7C'), 'NT')).toBe(1);
    expect(allowedJump(p('AS AH AD AC'), 'NT')).toBe(2);
  });

  it('every bot bid, at every level, keeps the jump and raise conventions', async () => {
    const { allowedJump, mayRaise, partnerSuit } = await import('../src/bots/strong');
    const { bazarOptions } = await import('../src/engine');
    let bids = 0;
    for (const level of [1, 3, 5, 8, 10] as const) {
      for (let seed = 1; seed <= 12; seed++) {
        const rng = mulberry32(seed * 13 + level);
        let d = startDeal4(seed % 4, mulberry32(seed + 100 * level));
        while (d.phase === 'bazar') {
          const b = d.bazar;
          const seat = b.phase === 'awaitSur' ? b.current!.seat : b.turn;
          const a = botBazar4(b, seat, d.hands[seat], level, rng)!;
          if (a.type === 'bid') {
            bids++;
            const lowest = bazarOptions(b, seat).minLevel!;
            expect(a.bid.level - lowest).toBeLessThanOrEqual(allowedJump(d.hands[seat], a.bid.strain));
            if (partnerSuit(b, seat, a.bid.strain)) expect(mayRaise(b, seat, d.hands[seat], a.bid.strain as 'H')).toBe(true);
          }
          d = bazar4(d, seat, a);
        }
      }
    }
    expect(bids).toBeGreaterThan(20);
  }, 300_000);
});
