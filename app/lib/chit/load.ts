/**
 * Shared row shapes + mappers for the Chits pages. chit_fund / chit_auction
 * were added in migration 344 — database types not yet regenerated, so the
 * pages query through `any` and map rows here.
 */
import type { ChitTerms, AuctionInput, DividendRule } from './calc';

export interface ChitRow {
  id: number;
  name: string;
  foreman: string | null;
  ledger_id: number | null;
  chit_value: number;
  members: number;
  installment: number;
  commission_pct: number;
  dividend_rule: DividendRule;
  deduct_winner_installment: boolean;
  dividend_round_to: number;
  start_date: string | null;
  compare_rate_pct: number;
  status: 'running' | 'closed';
  notes: string | null;
  ledger?: { id: number; name: string } | null;
}

export interface AuctionRow {
  id: number;
  chit_id: number;
  auction_no: number;
  auction_date: string | null;
  winning_bid: number;
  winner_is_me: boolean;
  dividend_override: number | null;
  notes: string | null;
}

export const CHIT_SELECT =
  'id, name, foreman, ledger_id, chit_value, members, installment, commission_pct, ' +
  'dividend_rule, deduct_winner_installment, dividend_round_to, start_date, compare_rate_pct, status, notes, ' +
  'ledger:ledger_id ( id, name )';

export const AUCTION_SELECT =
  'id, chit_id, auction_no, auction_date, winning_bid, winner_is_me, dividend_override, notes';

export function toTerms(c: ChitRow): ChitTerms {
  return {
    chitValue: Number(c.chit_value),
    members: Number(c.members),
    installment: Number(c.installment),
    commissionPct: Number(c.commission_pct),
    dividendRule: c.dividend_rule,
    deductWinnerInstallment: Boolean(c.deduct_winner_installment),
    dividendRoundTo: Number(c.dividend_round_to ?? 0),
  };
}

export function toAuctions(rows: AuctionRow[]): AuctionInput[] {
  return rows.map((a) => ({
    auctionNo: Number(a.auction_no),
    winningBid: Number(a.winning_bid),
    winnerIsMe: Boolean(a.winner_is_me),
    dividendOverride: a.dividend_override != null ? Number(a.dividend_override) : null,
  }));
}
