import { describe, it, expect } from 'vitest';
import {
  computeAuction, analyseBestTime, myMonths, forecastBid,
  type ChitTerms, type AuctionInput,
} from './calc';

// Madhan Chit 1: 16 members x 15,000, 2.5% commission, dividend shared
// only among members who have not won, winner's installment deducted.
const madhan: ChitTerms = {
  chitValue: 240000,
  members: 16,
  installment: 15000,
  commissionPct: 2.5,
  dividendRule: 'non_prized',
  deductWinnerInstallment: true,
  dividendRoundTo: 10,
};

// Real winning bids from D Madhan's WhatsApp messages, auctions 1–6.
const bids = [48500, 51000, 43500, 40500, 38000, 35500];
const auctions: AuctionInput[] = bids.map((b, i) => ({ auctionNo: i + 1, winningBid: b, winnerIsMe: false }));

describe('computeAuction — Madhan auction 6 WhatsApp message', () => {
  const a = computeAuction(madhan, 6, 35500);
  it('commission is 2.5% of 2,40,000', () => expect(a.commission).toBe(6000));
  it('dividend 29,500 shared by 10 members = 2,950', () => {
    expect(a.dividendPool).toBe(29500);
    expect(a.sharers).toBe(10);
    expect(a.dividendPerMember).toBe(2950);
  });
  it('members who have not won pay 12,050', () => expect(a.payableNonPrized).toBe(12050));
  it('members who already won pay 15,000', () => expect(a.payablePrized).toBe(15000));
  it('winner receives 1,89,500', () => expect(a.winnerReceives).toBe(189500));
});

describe('myMonths', () => {
  it('matches every figure in Madhan\'s messages (rounded dividends)', () => {
    const rows = myMonths(madhan, auctions);
    expect(rows.map((r) => r.dividendPerMember)).toEqual([2830, 3210, 2880, 2875, 2900, 2950]);
    expect(rows.map((r) => r.myPayment)).toEqual([12170, 11790, 12120, 12125, 12100, 12050]);
    expect(rows.map((r) => r.winnerReceives)).toEqual([176500, 174000, 181500, 184500, 187000, 189500]);
    expect(rows.reduce((s, r) => s + r.myPayment, 0)).toBe(72355);
  });
  it('uses the foreman\'s figure when given', () => {
    const rows = myMonths(madhan, [{ auctionNo: 1, winningBid: 48500, winnerIsMe: false, dividendOverride: 2833 }]);
    expect(rows[0]?.myPayment).toBe(12167);
  });
});

describe('forecastBid', () => {
  it('falls 2,950 a month from 35,500 to 6,000 at auction 16', () => {
    expect(forecastBid(madhan, 6, 35500, 7)).toBe(32550);
    expect(forecastBid(madhan, 6, 35500, 10)).toBe(23700);
    expect(forecastBid(madhan, 6, 35500, 16)).toBe(6000);
  });
});

describe('analyseBestTime', () => {
  const r = analyseBestTime(madhan, auctions, 12);
  it('paid so far and dividends so far', () => {
    expect(r.paidSoFar).toBe(72355);
    expect(r.dividendsSoFar).toBe(17645);
  });
  it('profit if taken at each remaining auction', () => {
    const byNo = Object.fromEntries(r.scenarios.map((s) => [s.auctionNo, s.profit]));
    expect(byNo[7]).toBe(-14905);
    expect(byNo[9]).toBe(-3105);
    expect(byNo[10]).toBe(2795);
    expect(byNo[16]).toBe(38195);
  });
  it('first profitable auction is 10, each month adds 5,900', () => {
    expect(r.firstProfitableAuction).toBe(10);
    expect(r.profitPerMonthWaited).toBe(5900);
  });
  it('taking it at auction 7 costs about 38% a year', () => {
    expect(r.earlyCostPctPerYear).toBeCloseTo(38.2, 0);
    expect(r.advice).toMatch(/^Wait if you can/);
  });
  it('net cash on hand if taken at auction 7', () => {
    expect(r.scenarios[0]?.receive).toBe(192450);
  });
});

describe('after winning', () => {
  it('stops the scenarios and switches to full installments', () => {
    const won = [...auctions, { auctionNo: 7, winningBid: 32550, winnerIsMe: true }, { auctionNo: 8, winningBid: 29600, winnerIsMe: false }];
    const rows = myMonths(madhan, won);
    expect(rows[6]?.myStatus).toBe('won_this_month');
    expect(rows[6]?.myReceipt).toBe(192450);
    expect(rows[6]?.myPayment).toBe(0);
    expect(rows[7]?.myPayment).toBe(15000);
    expect(analyseBestTime(madhan, won, 12).alreadyWon).toBe(true);
  });
});
