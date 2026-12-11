/**
 * Chit fund calculations — one source of truth for the Chits page.
 *
 * How an auction chit works (Madhan Chit 1 is the worked example):
 *
 *   chit value  = members x monthly installment     (16 x 15,000 = 2,40,000)
 *   commission  = chit value x commission %          (2.5% = 6,000)
 *   winning bid = the discount the winner accepts    (auction 6: 35,500)
 *   dividend    = winning bid - commission           (29,500)
 *
 *   dividend rule 'non_prized' (Madhan): the dividend is split only among
 *     members who have NOT yet won, after this auction's winner is counted
 *     as won -> members - auction_no sharers (16 - 6 = 10 -> 2,950 each).
 *     Members who already won (and this month's winner) pay the full
 *     installment.
 *   dividend rule 'all_members': the dividend is split among every member
 *     and everyone, winners included, pays installment - dividend.
 *
 *   winner receives = chit value - winning bid, minus that month's own
 *     installment when deduct_winner_installment is on
 *     (2,40,000 - 35,500 - 15,000 = 1,89,500).
 *
 * Only the winning bid is stored per auction; everything else is derived
 * here so every screen shows the same numbers.
 */

export type DividendRule = 'non_prized' | 'all_members';

export interface ChitTerms {
  chitValue: number;
  members: number;
  installment: number;
  commissionPct: number;
  dividendRule: DividendRule;
  deductWinnerInstallment: boolean;
  /**
   * Foreman's rounding of the dividend per member: an exact rupee amount is
   * kept, anything with paise is rounded DOWN to this many rupees.
   * Madhan uses 10 (3,214.28 -> 3,210 but 2,875 stays 2,875). 0 = no rounding.
   */
  dividendRoundTo?: number;
}

export interface AuctionInput {
  auctionNo: number;
  winningBid: number;
  winnerIsMe: boolean;
  /** Dividend per member exactly as the foreman's message states it, when it differs from the rule. */
  dividendOverride?: number | null;
}

export interface AuctionResult {
  auctionNo: number;
  winningBid: number;
  commission: number;
  dividendPool: number;
  sharers: number;
  dividendPerMember: number;
  /** What a member who has not won pays this month. */
  payableNonPrized: number;
  /** What a member who has already won (or wins this month) pays. */
  payablePrized: number;
  /** Cash the winner takes home this month. */
  winnerReceives: number;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

export function commissionOf(t: ChitTerms): number {
  return r2((t.chitValue * t.commissionPct) / 100);
}

export function sharersFor(t: ChitTerms, auctionNo: number): number {
  return t.dividendRule === 'all_members' ? t.members : Math.max(0, t.members - auctionNo);
}

export function roundDividend(raw: number, roundTo: number | undefined): number {
  if (!roundTo || roundTo <= 0) return r2(raw);
  if (Math.abs(raw - Math.round(raw)) < 1e-9) return Math.round(raw);
  return Math.floor(raw / roundTo) * roundTo;
}

export function computeAuction(
  t: ChitTerms,
  auctionNo: number,
  winningBid: number,
  dividendOverride?: number | null,
): AuctionResult {
  const commission = commissionOf(t);
  const dividendPool = Math.max(0, r2(winningBid - commission));
  const sharers = sharersFor(t, auctionNo);
  const dividendPerMember =
    dividendOverride != null ? Number(dividendOverride)
      : sharers > 0 ? roundDividend(dividendPool / sharers, t.dividendRoundTo) : 0;
  const payableNonPrized = r2(t.installment - dividendPerMember);
  const payablePrized =
    t.dividendRule === 'all_members' ? payableNonPrized : t.installment;
  const winnerReceives = r2(
    t.chitValue - winningBid - (t.deductWinnerInstallment ? payablePrized : 0),
  );
  return {
    auctionNo, winningBid, commission, dividendPool, sharers,
    dividendPerMember, payableNonPrized, payablePrized, winnerReceives,
  };
}

/** The auction number I won, if any. */
export function myPrizeAuction(auctions: AuctionInput[]): number | null {
  const mine = auctions.find((a) => a.winnerIsMe);
  return mine ? mine.auctionNo : null;
}

export interface MonthRow extends AuctionResult {
  /** What I pay (positive) this month. */
  myPayment: number;
  /** What I receive this month (prize), else 0. */
  myReceipt: number;
  myStatus: 'waiting' | 'won_this_month' | 'already_won';
}

/** My position month by month for the auctions recorded so far. */
export function myMonths(t: ChitTerms, auctions: AuctionInput[]): MonthRow[] {
  const prize = myPrizeAuction(auctions);
  return [...auctions]
    .sort((a, b) => a.auctionNo - b.auctionNo)
    .map((a) => {
      const res = computeAuction(t, a.auctionNo, a.winningBid, a.dividendOverride);
      let myStatus: MonthRow['myStatus'] = 'waiting';
      if (prize != null && a.auctionNo === prize) myStatus = 'won_this_month';
      else if (prize != null && a.auctionNo > prize) myStatus = 'already_won';
      const myPayment = myStatus === 'waiting' ? res.payableNonPrized : res.payablePrized;
      // When the winner's installment is deducted from the prize, the cash
      // that actually changes hands that month is the net prize only.
      const deducted = myStatus === 'won_this_month' && t.deductWinnerInstallment;
      return {
        ...res,
        myStatus,
        myPayment: deducted ? 0 : myPayment,
        myReceipt: myStatus === 'won_this_month' ? res.winnerReceives : 0,
      };
    });
}

/**
 * Expected winning bid for a future auction. Assumes bids keep falling in
 * a straight line from the last recorded bid down to the commission at the
 * final auction (the last member has no one to bid against). For Madhan
 * Chit 1 this is 35,500 at auction 6 falling 2,950 a month to 6,000 at
 * auction 16 — which also keeps the dividend steady at about 2,950, as it
 * has been all along.
 */
export function forecastBid(t: ChitTerms, lastNo: number, lastBid: number, auctionNo: number): number {
  const commission = commissionOf(t);
  if (auctionNo >= t.members || lastNo >= t.members) return commission;
  const step = (lastBid - commission) / (t.members - lastNo);
  return Math.max(commission, r2(lastBid - step * (auctionNo - lastNo)));
}

/** Monthly IRR by bisection. Returns null when there is no sign change. */
export function monthlyIrr(flows: number[]): number | null {
  const npv = (r: number): number => flows.reduce((s, f, i) => s + f / Math.pow(1 + r, i), 0);
  let lo = -0.9;
  let hi = 1;
  let fLo = npv(lo);
  const fHi = npv(hi);
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-7) return mid;
    if (fLo * fMid < 0) hi = mid;
    else { lo = mid; fLo = fMid; }
  }
  return (lo + hi) / 2;
}

export const toAnnualPct = (monthly: number): number => (Math.pow(1 + monthly, 12) - 1) * 100;

export interface Scenario {
  auctionNo: number;
  expectedBid: number;
  /** Cash in hand that month if I win (after any deducted installment). */
  receive: number;
  /** Total received - total paid over the whole chit. */
  profit: number;
  /** Cost of taking it at this auction instead of the last one, % per year. */
  costPctPerYear: number | null;
}

export interface BestTimeAnalysis {
  recorded: number;
  paidSoFar: number;
  dividendsSoFar: number;
  /** Already won: no scenarios. */
  alreadyWon: boolean;
  scenarios: Scenario[];
  firstProfitableAuction: number | null;
  profitPerMonthWaited: number | null;
  /** Typical cost of taking it early, % per year (next auction vs last). */
  earlyCostPctPerYear: number | null;
  advice: string;
}

/**
 * For each remaining auction: what I'd get and the total profit if I take
 * the chit then, using forecast bids for auctions not yet held.
 */
export function analyseBestTime(
  t: ChitTerms,
  auctions: AuctionInput[],
  compareRatePct: number,
): BestTimeAnalysis {
  const months = myMonths(t, auctions);
  const paidSoFar = r2(months.reduce((s, m) => s + m.myPayment, 0));
  const dividendsSoFar = r2(
    months.filter((m) => m.myStatus === 'waiting').reduce((s, m) => s + m.dividendPerMember, 0),
  );
  const recorded = months.at(-1)?.auctionNo ?? 0;
  const alreadyWon = myPrizeAuction(auctions) != null;

  const base = {
    recorded, paidSoFar, dividendsSoFar, alreadyWon,
    scenarios: [] as Scenario[],
    firstProfitableAuction: null as number | null,
    profitPerMonthWaited: null as number | null,
    earlyCostPctPerYear: null as number | null,
  };
  if (alreadyWon) return { ...base, advice: 'You have already won this chit. Pay the full installment each month until it ends.' };
  if (recorded >= t.members) return { ...base, advice: 'All auctions are recorded.' };
  const last = months.at(-1);
  if (recorded === 0 || !last) return { ...base, advice: 'Enter the first auction’s winning bid to see the analysis.' };

  const bidAt = (n: number): number => forecastBid(t, last.auctionNo, last.winningBid, n);

  // Cash flows from the next auction to the end if I win at `take`.
  const futureFlows = (take: number): number[] => {
    const flows: number[] = [];
    for (let m = recorded + 1; m <= t.members; m++) {
      const res = computeAuction(t, m, bidAt(m));
      if (m < take) flows.push(-res.payableNonPrized);
      else if (m === take) flows.push(res.winnerReceives - (t.deductWinnerInstallment ? 0 : res.payablePrized));
      else flows.push(-res.payablePrized);
    }
    return flows;
  };

  const lastFlows = futureFlows(t.members);
  const scenarios: Scenario[] = [];
  for (let take = recorded + 1; take <= t.members; take++) {
    const flows = futureFlows(take);
    const res = computeAuction(t, take, bidAt(take));
    const profit = r2(flows.reduce((s, f) => s + f, 0) - paidSoFar);
    let costPctPerYear: number | null = null;
    if (take < t.members) {
      const diff = flows.map((f, i) => f - (lastFlows[i] ?? 0));
      const irr = monthlyIrr(diff);
      costPctPerYear = irr == null ? null : Math.round(toAnnualPct(irr) * 10) / 10;
    }
    scenarios.push({
      auctionNo: take,
      expectedBid: res.winningBid,
      receive: res.winnerReceives,
      profit,
      costPctPerYear,
    });
  }

  const firstProfitable = scenarios.find((s) => s.profit > 0)?.auctionNo ?? null;
  const [s0, s1] = scenarios;
  const perMonth = s0 && s1 ? r2(s1.profit - s0.profit) : null;
  const earlyCost = scenarios[0]?.costPctPerYear ?? null;

  let advice: string;
  if (earlyCost == null) {
    advice = 'Only the last auction is left — you will receive the chit then.';
  } else if (earlyCost > compareRatePct) {
    advice =
      `Wait if you can. Taking the chit now costs about ${earlyCost.toFixed(1)}% a year — ` +
      `more than your bank loan rate of ${compareRatePct}%. ` +
      (perMonth != null && perMonth > 0 ? `Each month you wait adds about ₹${Math.round(perMonth).toLocaleString('en-IN')}. ` : '') +
      `Take it early only if you need money that would otherwise cost more than ${earlyCost.toFixed(1)}% a year.`;
  } else {
    advice =
      `Taking the chit now costs about ${earlyCost.toFixed(1)}% a year — less than your bank loan ` +
      `rate of ${compareRatePct}%. If you need the money, bidding now is cheaper than borrowing.`;
  }

  return {
    ...base,
    scenarios,
    firstProfitableAuction: firstProfitable,
    profitPerMonthWaited: perMonth,
    earlyCostPctPerYear: earlyCost,
    advice,
  };
}
