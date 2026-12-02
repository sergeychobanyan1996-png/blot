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

describe('no points thrown under the other side’s trick', () => {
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
