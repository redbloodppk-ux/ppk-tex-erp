import { createClient } from '@/lib/supabase/server';
import Link from 'next/link';
import { formatRupee } from '@/lib/utils';
import {
  Receipt, ArrowUpRight, Hammer, Truck,
  Wallet, Landmark, ClipboardList, ClockArrowUp, ShoppingCart,
} from 'lucide-react';
import { TodayAttendanceWidget } from '@/app/components/dashboard/today-attendance';
import { RemindersWidget } from '@/app/components/dashboard/reminders-widget';
import { UnrecordedShiftsWidget } from '@/app/components/dashboard/unrecorded-shifts-widget';
import { OutstandingByParty, type PartyGroup } from '@/app/components/dashboard/outstanding-by-party';
import { ProductionAnalytics } from './production-analytics';
import { directionForStream, type PartyStream } from '@/lib/party-streams';
import { loadTdsMonths, daysUntil, todayISO as tdsToday } from '@/lib/tds/liability-data';
import { totalTdsPayable } from '@/lib/tds/liability';
import { tdsOnTaxable, taxableFromTotal } from '@/lib/tds/withholding';

export const metadata = { title: 'Dashboard' };

// Every other page in this app sets this; the dashboard was the only one
// of ~100 that did not. It shows live money, so a cached render is worse
// here than anywhere else - the figures would look authoritative and be
// hours old. `cookies()` already forces dynamic rendering today, but that
// is a side effect of how the Supabase client is built, not a decision.
// Stating it means a future refactor cannot silently make this page
// cacheable again.
export const dynamic = 'force-dynamic';

/** Button wording per account. The DIRECTION is never written by hand —
 *  it comes from party-streams, which is what stops a card claiming a
 *  job work bill is payable (the bug fixed in 4325b3a). */
const ACTION_LABEL: Record<PartyStream, string> = {
  customer:  'Collect',
  jobwork:   'Collect',
  outsource: 'Pay',
  supplier:  'Pay',
};

interface OpenBillRow {
  id: number;
  invoice_no: string;
  doc_type?: string;
  party_name: string | null;
  invoice_date: string;
  customer_id: number | null;
  jobwork_party_id: number | null;
  total:       number | string | null;
  amount_paid: number | string | null;
  balance:     number | string | null;
}

interface PartyMasterRow { id: number; name: string; tds_pct: number | string | null }

interface OpeningLedgerRow {
  id: number;
  invoice_no: string | null;
  invoice_date: string | null;
  party_id: number | null;
  balance: number | string | null;
}

interface InPaymentRow {
  id: number;
  payment_no: string;
  payment_date: string;
  amount: number | string | null;
  party_id: number | null;
}

interface PaymentAllocationRow {
  payment_id: number;
  amount: number | string | null;
}

/** Net each party's pre-ERP opening-ledger balance into an existing
 *  invoice-based outstanding total. A party's opening ledger can be a
 *  due (positive balance, adds to what they owe) or a credit / past
 *  overpayment (negative balance, offsets it) — both are folded into
 *  the same per-party total here so this widget agrees with the
 *  Ledger page's running balance for that party.
 *
 *  Parties whose net total drops to zero or below (their opening
 *  credit fully offsets or exceeds any open invoices) are NOT
 *  dropped — they still show up, just flagged "in credit" in the UI,
 *  so the operator always sees the full picture for a party rather
 *  than having them silently disappear from the list. */
function mergeOpeningLedger(
  groups: PartyGroup[],
  ledgerRows: OpeningLedgerRow[],
  partyNameById: Map<number, string>,
  now: number,
): PartyGroup[] {
  const byParty = new Map<number, OpeningLedgerRow[]>();
  for (const r of ledgerRows) {
    const bal = Number(r.balance ?? 0);
    if (r.party_id == null || Math.abs(bal) < 0.005) continue;
    const list = byParty.get(r.party_id) ?? [];
    list.push(r);
    byParty.set(r.party_id, list);
  }
  if (byParty.size === 0) return groups;

  const usedPartyIds = new Set<number>();
  const result: PartyGroup[] = groups.map((g) => {
    const rows = g.party_id != null ? byParty.get(g.party_id) : undefined;
    if (!rows) return g;
    usedPartyIds.add(g.party_id as number);
    const ledgerSum = rows.reduce((s, r) => s + Number(r.balance ?? 0), 0);
    const ledgerBills = rows.map((r) => ({
      id: -r.id, // negative namespace so it can't collide with an invoice id
      invoice_no: r.invoice_no ?? 'Opening balance',
      invoice_date: r.invoice_date ?? '',
      balance: Number(r.balance ?? 0),
    }));
    return { ...g, total: g.total + ledgerSum, bills: [...g.bills, ...ledgerBills] };
  });

  // Parties with an opening-ledger balance but no open invoice at all —
  // still surface them (due or credit) so nothing silently disappears.
  for (const [partyId, rows] of byParty.entries()) {
    if (usedPartyIds.has(partyId)) continue;
    const ledgerSum = rows.reduce((s, r) => s + Number(r.balance ?? 0), 0);
    let oldest = 0;
    for (const r of rows) {
      const due = r.invoice_date
        ? Math.max(0, Math.floor((now - new Date(r.invoice_date).getTime()) / 86_400_000))
        : 0;
      if (due > oldest) oldest = due;
    }
    result.push({
      key: `id:${partyId}`,
      party_label: partyNameById.get(partyId) ?? `(party ${partyId})`,
      party_id: partyId,
      total: ledgerSum,
      oldest_due: oldest,
      bills: rows.map((r) => ({
        id: -r.id,
        invoice_no: r.invoice_no ?? 'Opening balance',
        invoice_date: r.invoice_date ?? '',
        balance: Number(r.balance ?? 0),
      })),
    });
  }

  return result.sort((a, b) => b.total - a.total);
}

/** Net each customer's unallocated payment amount into their
 *  outstanding total, same idea as mergeOpeningLedger above but for
 *  cash already received (`payment`, direction='in') that hasn't been
 *  matched to a bill — either because no bill was ticked at all, or
 *  the payment was larger than the bill(s) it was matched to (the
 *  Payments page's "Keep remaining on account" flow). The Ledger page
 *  already reflects this (it sums every payment regardless of
 *  allocation); this widget previously only looked at bill balances,
 *  so an unallocated leftover made a customer look like they owed
 *  more than they actually do. */
function mergeUnallocatedAdvances(
  groups: PartyGroup[],
  payments: InPaymentRow[],
  invoiceAllocs: PaymentAllocationRow[],
  openingAllocs: PaymentAllocationRow[],
  partyNameById: Map<number, string>,
): PartyGroup[] {
  const allocatedByPayment = new Map<number, number>();
  for (const a of [...invoiceAllocs, ...openingAllocs]) {
    allocatedByPayment.set(a.payment_id, (allocatedByPayment.get(a.payment_id) ?? 0) + Number(a.amount ?? 0));
  }

  interface AdvanceRow { payment_id: number; payment_no: string; payment_date: string; unallocated: number }
  const byParty = new Map<number, AdvanceRow[]>();
  for (const p of payments) {
    if (p.party_id == null) continue;
    const allocated = allocatedByPayment.get(p.id) ?? 0;
    // other_charges = income received with the payment (e.g. a tenant's
    // other charges) — not an advance, so it must not hide their dues.
    const unallocated = Math.round((Number(p.amount ?? 0) - allocated - Number((p as { other_charges?: number | string | null }).other_charges ?? 0)) * 100) / 100;
    if (unallocated < 0.005) continue; // fully allocated — nothing to net
    const list = byParty.get(p.party_id) ?? [];
    list.push({ payment_id: p.id, payment_no: p.payment_no, payment_date: p.payment_date, unallocated });
    byParty.set(p.party_id, list);
  }
  if (byParty.size === 0) return groups;

  function advanceBills(rows: AdvanceRow[]) {
    return rows.map((r) => ({
      id: -1_000_000 - r.payment_id, // synthetic namespace, distinct from invoice / opening-ledger ids
      invoice_no: `Advance — ${r.payment_no}`,
      invoice_date: r.payment_date,
      balance: -r.unallocated,
    }));
  }

  const usedPartyIds = new Set<number>();
  const result: PartyGroup[] = groups.map((g) => {
    const rows = g.party_id != null ? byParty.get(g.party_id) : undefined;
    if (!rows) return g;
    usedPartyIds.add(g.party_id as number);
    const advSum = rows.reduce((s, r) => s + r.unallocated, 0);
    return { ...g, total: g.total - advSum, bills: [...g.bills, ...advanceBills(rows)] };
  });

  // Parties with an unallocated advance but no open bill at all — still
  // surface them (in credit) so nothing silently disappears.
  for (const [partyId, rows] of byParty.entries()) {
    if (usedPartyIds.has(partyId)) continue;
    const advSum = rows.reduce((s, r) => s + r.unallocated, 0);
    result.push({
      key: `id:${partyId}`,
      party_label: partyNameById.get(partyId) ?? `(party ${partyId})`,
      party_id: partyId,
      total: -advSum,
      oldest_due: 0,
      bills: advanceBills(rows),
    });
  }

  return result.sort((a, b) => b.total - a.total);
}

/** Group a flat list of open bills by party. For customer invoices we
 *  match on party_name (ilike against the party master); for jobwork
 *  we use the FK directly. The returned list is sorted by total
 *  outstanding descending so the biggest debtor / creditor sits on
 *  top of the dashboard. */
function groupByParty(
  bills: OpenBillRow[],
  parties: PartyMasterRow[],
  partyKeyFn: (b: OpenBillRow) => { id: number | null; label: string },
  now: number,
): PartyGroup[] {
  const byName = new Map<string, number>();
  for (const p of parties) byName.set(p.name.trim().toUpperCase(), p.id);

  const groups = new Map<string, PartyGroup>();
  for (const b of bills) {
    const balance = Number(b.balance ?? 0);
    // Skip only true zero balances. Negative balances (e.g. a netted
    // credit note) are kept so they reduce the party's total instead of
    // silently vanishing — same convention as mergeOpeningLedger /
    // mergeUnallocatedAdvances below, which also net negative amounts in.
    if (Math.abs(balance) < 0.005) continue;
    const { id: partyId, label } = partyKeyFn(b);
    const norm = label.trim().toUpperCase();
    const key  = partyId != null ? `id:${partyId}` : `name:${norm}`;
    const resolvedId = partyId ?? (byName.get(norm) ?? null);

    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        party_label: label.trim() || '(unknown party)',
        party_id:    resolvedId,
        total:       0,
        oldest_due:  0,
        bills:       [],
      };
      groups.set(key, g);
    }
    g.total += balance;
    g.bills.push({
      id:           b.id,
      invoice_no:   b.invoice_no,
      invoice_date: b.invoice_date,
      balance,
    });
    // Only money OWED ages a party. A negative row — a netted credit note,
    // or tax withheld from a bill already settled — is not an unpaid bill
    // and must not report itself as "oldest 137d". Before this, a TDS
    // credit dated April made a party look badly overdue while the credit
    // was in fact reducing what we owe them.
    const due = b.invoice_date
      ? Math.max(0, Math.floor((now - new Date(b.invoice_date).getTime()) / 86_400_000))
      : 0;
    if (balance > 0 && due > g.oldest_due) g.oldest_due = due;
  }

  // Sort bills oldest-first inside each party so days-due reads top-down.
  for (const g of groups.values()) {
    g.bills.sort((a, b) => a.invoice_date.localeCompare(b.invoice_date) || (a.id - b.id));
  }

  return Array.from(groups.values()).sort((a, b) => b.total - a.total);
}

interface DashboardPageProps {
  searchParams: Promise<{ tab?: string }>;
}

// ── Looms tab types ─────────────────────────────────────────────
interface LoomBoardRow {
  id: number;
  loom_code: string;
  loom_type: string | null;
  status: string;
  shed_no: number | null;
  fabric_quality_id: number | null;
}

interface LoomBoardAssign {
  loom_id: number;
  status: string;
  metres_produced: number | string | null;
  pavu: { pavu_code: string; beam_no: string | null; meters: number | string | null } | null;
  costing: { quality_code: string | null; quality_name: string | null } | null;
}

const LOOM_STATUS_PILL: Record<string, string> = {
  running:     'bg-emerald-100 text-emerald-700',
  idle:        'bg-rose-100 text-rose-700',
  maintenance: 'bg-amber-100 text-amber-700',
  breakdown:   'bg-rose-100 text-rose-700',
};

export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  const sp = await searchParams;
  const tab: 'overview' | 'outstanding' | 'looms' =
    sp.tab === 'outstanding' ? 'outstanding' : sp.tab === 'looms' ? 'looms' : 'overview';
  const supabase = await createClient();

  // ── Looms tab data — only fetched when that tab is open. Every loom
  //    plus whatever beam is currently mounted / running on it, so the
  //    board shows quality + metres pending per loom at a glance.
  let boardLooms: LoomBoardRow[] = [];
  const assignByLoom = new Map<number, LoomBoardAssign>();
  const fabricQualityNameById = new Map<number, string>();
  if (tab === 'looms') {
    const [lr, ar, fqr] = await Promise.all([
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase as any).from('loom')
        .select('id, loom_code, loom_type, status, shed_no, fabric_quality_id')
        .order('loom_code'),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase as any).from('pavu_assign')
        .select('loom_id, status, metres_produced, pavu:pavu_id ( pavu_code, beam_no, meters ), costing:costing_id ( quality_code, quality_name )')
        .in('status', ['mounted', 'running']),
      // Loom's assigned fabric quality — shown on the card instead of the
      // costing quality (which is a placeholder like "Jobwork - exempt"
      // for jobwork beams and isn't the actual fabric being woven).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase as any).from('fabric_quality')
        .select('id, name')
        .eq('active', true),
    ]);
    boardLooms = ((lr.data ?? []) as LoomBoardRow[]);
    for (const a of ((ar.data ?? []) as LoomBoardAssign[])) {
      assignByLoom.set(Number(a.loom_id), a);
    }
    for (const q of ((fqr.data ?? []) as { id: number; name: string }[])) {
      fabricQualityNameById.set(Number(q.id), q.name);
    }
  }

  // Pull headline numbers + every open bill in parallel. RLS scopes
  // each query to what the signed-in user can see.
  const BILL_COLS = 'id, invoice_no, doc_type, party_name, invoice_date, customer_id, jobwork_party_id, total, amount_paid, balance';
  const [
    { data: outstanding, error: outstandingErr },
    { data: jobworkInvoices, error: jobworkInvoicesErr },
    { data: weavingBillInvoices, error: weavingBillInvoicesErr },
    { data: customerInvoices, error: customerInvoicesErr },
    { data: partyMaster, error: partyMasterErr },
    { data: sizingBills, error: sizingBillsErr },
    { data: bobbinBills, error: bobbinBillsErr },
    { data: yarnBills, error: yarnBillsErr },
    { data: fabricBills, error: fabricBillsErr },
    { data: warpBeamBills, error: warpBeamBillsErr },
    { data: openingPayables, error: openingPayablesErr },
    { data: agentComm, error: agentCommErr },
    { data: openingReceivables, error: openingReceivablesErr },
    { data: inPayments, error: inPaymentsErr },
    { data: invoicePaymentAllocs, error: invoicePaymentAllocsErr },
    { data: openingPaymentAllocs, error: openingPaymentAllocsErr },
    { data: generalBills, error: generalBillsErr },
  ] = await Promise.all([
    supabase.from('v_customer_outstanding').select('outstanding').limit(500),
    // Every unpaid / part-paid JOB WORK bill, oldest first — the
    // jobwork_invoice doc type. These are RECEIVABLES: a Jobwork Party
    // sends us their own material, we weave it and bill them, so THEY
    // OWE US. (Bills we owe for work done on our cloth are the
    // weaving_bill doc type, loaded separately below.) The bill form
    // enforces the split: party.kind === 'outsource' → weaving_bill,
    // otherwise jobwork_invoice.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('invoice')
      .select(BILL_COLS)
      .eq('doc_type', 'jobwork_invoice')
      .gt('balance', 0)
      .order('invoice_date', { ascending: true }),
    // Every unpaid / part-paid OUTSOURCE WEAVING bill, oldest first.
    // The newer dedicated weaving_bill doc type — kept in a separate
    // card from job work so each vendor stream is visible on its own.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('invoice')
      .select(BILL_COLS)
      .eq('doc_type', 'weaving_bill')
      .gt('balance', 0)
      .order('invoice_date', { ascending: true }),
    // Every unpaid / part-paid customer sale invoice, plus credit/debit
    // notes (which adjust what the customer owes rather than being a
    // separate bill). Credit notes are negated below, before grouping,
    // so they net out of the party's total here — same convention as
    // the party statement print page and v_customer_outstanding.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('invoice')
      .select(BILL_COLS)
      .in('doc_type', ['tax_invoice', 'yarn_sale', 'general_sale', 'credit_note', 'debit_note'])
      .gt('balance', 0)
      .order('invoice_date', { ascending: true }),
    // Party master for name -> id lookup so the "Collect" deep-link
    // can be assembled. Customer invoices carry party_name as text
    // only; we resolve it back to a party.id here.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('party').select('id, name, tds_pct').eq('status', 'active'),
    // ── Supplier payable bills ───────────────────────────────
    // Sizing bills with balance (total - amount_paid > 0).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('sizing_job')
      // charges_amount for TDS — the taxable value, stored outright here
      // rather than derived from the total. See lib/tds/withholding.
      .select('id, bill_no, bill_date, total_amount, amount_paid, party_id, charges_amount')
      .not('bill_no', 'is', null)
      .gt('total_amount', 0)
      .order('bill_date', { ascending: true }),
    // Bobbin purchases.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('bobbin_purchase')
      .select('id, invoice_no, purchase_date, total_amount, amount_paid, vendor_id')
      .gt('total_amount', 0)
      .order('purchase_date', { ascending: true }),
    // Yarn lots.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('yarn_lot')
      .select('id, lot_code, invoice_no, received_date, total_amount, amount_paid, supplier_party_id, gst_pct')
      .gt('total_amount', 0)
      // Yarn TRANSFER lots (migration 313) are not bills — their generated
      // total showed as an "(unknown party)" payable of Rs 1,02,600.
      .is('transfer_id', null)
      .order('received_date', { ascending: true }),
    // Supplier-mode fabric resale rows only — customer-adjustment
    // rows are settled via synthetic payments at entry.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('fabric_purchase')
      .select('id, code, invoice_no, received_date, total_amount, amount_paid, supplier_party_id, gst_pct')
      .eq('source', 'supplier')
      .eq('status', 'active')
      .gt('total_amount', 0)
      .order('received_date', { ascending: true }),
    // In-house warp beam purchases.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('inhouse_warp_beam_purchase')
      .select('id, code, invoice_no, purchase_date, total_amount, amount_paid, supplier_party_id')
      .eq('status', 'active')
      .gt('total_amount', 0)
      .order('purchase_date', { ascending: true }),
    // Opening payables — pre-ERP balances we owe to suppliers.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('party_opening_ledger')
      .select('id, invoice_no, invoice_date, party_id, amount, amount_paid, balance')
      .eq('status', 'active')
      .eq('direction', 'payable')
      .gt('balance', 0)
      .order('invoice_date', { ascending: true }),
    // Agent / broker commission payables (from fabric invoices). The
    // commission we owe each agent that hasn't been paid yet.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('agent_commission')
      .select('id, agent_party_id, amount, amount_paid, balance, invoice:invoice_id ( invoice_no, invoice_date ), yarn_lot:yarn_lot_id ( lot_code, received_date ), fabric_purchase:fabric_purchase_id ( code, received_date )')
      .eq('status', 'active')
      .gt('balance', 0),
    // Opening receivables — pre-ERP balances a customer owes us, or
    // (negative balance) a past overpayment / credit sitting on their
    // account. No balance filter here: unlike the payable side, we
    // need the credits (negative) too, to net into their total below.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('party_opening_ledger')
      .select('id, invoice_no, invoice_date, party_id, balance')
      .eq('status', 'active')
      .eq('direction', 'receivable')
      .order('invoice_date', { ascending: true }),
    // Cash already received (payments in). Some of this is fully
    // allocated to a bill, some isn't (unticked, or "Keep remaining on
    // account") — the unallocated leftover is netted into the
    // customer's outstanding total below (mergeUnallocatedAdvances).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('payment')
      .select('id, payment_no, payment_date, amount, other_charges, party_id')
      .eq('direction', 'in'),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('payment_allocation').select('payment_id, amount'),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('payment_opening_allocation').select('payment_id, amount'),
    // General purchases marked as a payable (migration 335) — e.g. a
    // party's own bill for returned goods instead of a debit note.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase as any).from('general_purchase')
      .select('id, bill_no, bill_date, total, amount_paid, supplier_party_id')
      .eq('status', 'active')
      .eq('track_payment', true)
      .gt('total', 0)
      .order('bill_date', { ascending: true }),
  ]);

  // A failed query used to be invisible here. Every one of these sixteen
  // reads was destructured as { data } with the error thrown away, so if
  // one failed its rows became an empty array, that source quietly
  // contributed zero, and the page rendered a confident wrong total.
  //
  // That is exactly what happened on 2026-08-28: the Outstanding Payable
  // card read Rs 2.70 L against Rs 4.65 L of real bills - short by
  // Rs 1,95,375, the precise total of the 17 bobbin bills - while the
  // supplier section below, built from the same list, showed them all.
  // Two renders minutes apart, identical data, different answers. The
  // bobbin read had failed on one of them and nothing said so.
  //
  // A wrong number that looks right is worse than an error message.
  // TDS withheld from suppliers and owed to the government. Its own
  // liability, not part of any supplier's balance: PPK pays the mill net
  // and the portal separately. See lib/tds/liability.ts.
  const tdsToday_ = tdsToday();
  const tdsRes = await loadTdsMonths(supabase, tdsToday_);
  const tdsMonths = tdsRes.months.filter((m) => m.outstanding > 0.005);
  const tdsTotals = totalTdsPayable(tdsMonths);
  const tdsOverdue = tdsMonths.filter((m) => m.overdue);

  const loadFailures: string[] = [];
  for (const [label, err] of ([
    ['Customer outstanding', outstandingErr],
    ['Job work bills', jobworkInvoicesErr],
    ['Outsource weaving bills', weavingBillInvoicesErr],
    ['Customer invoices', customerInvoicesErr],
    ['Party master', partyMasterErr],
    ['Sizing bills', sizingBillsErr],
    ['Bobbin purchases', bobbinBillsErr],
    ['Yarn lots', yarnBillsErr],
    ['Fabric purchases', fabricBillsErr],
    ['Warp beam purchases', warpBeamBillsErr],
    ['General purchases (payable)', generalBillsErr],
    ['Opening payables', openingPayablesErr],
    ['Agent commission', agentCommErr],
    ['Opening receivables', openingReceivablesErr],
    ['Payments', inPaymentsErr],
    ['Payment allocations', invoicePaymentAllocsErr],
    ['Opening allocations', openingPaymentAllocsErr],
  ] as Array<[string, { message: string } | null]>)) {
    if (err) loadFailures.push(`${label}: ${err.message}`);
  }

  // Cash in the drawer, from fn_cash_in_hand (migrations 294, 295) rather than
  // summed here. PPK, 2026-09-12: "in erp itself highlight the cash in
  // hand in dashboard". The balance touches six tables and the daily
  // reminder reports the same figure, so it lives in one place; a second
  // copy of that arithmetic would drift the first time a source is added.
  // A failure leaves cashInHand null and the card simply does not render —
  // better a missing card than a confident wrong number for cash.
  // Since migration 295 the arithmetic lives in fn_cash_movements and the
  // Daily Cash Book report reads the same rows, so the card and the report
  // are the same numbers by construction.
  // Cast because database.types.ts predates migration 294 and does not
  // know this function yet. Typegen needs a shell, which is unavailable
  // today; regenerate and drop the cast next time the types are refreshed.
  interface CashRow { balance: number | string | null; day_in: number | string | null; day_out: number | string | null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: cashRows } = await (supabase as any).rpc('fn_cash_in_hand', { p_as_of: tdsToday() });
  const cashRow: CashRow | null = Array.isArray(cashRows) ? (cashRows[0] ?? null) : (cashRows ?? null);
  const cashInHand: number | null =
    cashRow && cashRow.balance != null ? Number(cashRow.balance) : null;
  const cashDayIn  = Number(cashRow?.day_in  ?? 0);
  const cashDayOut = Number(cashRow?.day_out ?? 0);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const totalOutstanding = (outstanding ?? []).reduce((s: number, r: any) => s + Number(r.outstanding ?? 0), 0);

  const openJobworkBills:  OpenBillRow[] = (jobworkInvoices ?? [])     as OpenBillRow[];
  const openWeavingBills:  OpenBillRow[] = (weavingBillInvoices ?? []) as OpenBillRow[];
  // Credit notes exist to REDUCE what the customer owes — invoice.balance
  // stores them as a plain positive number like any other doc, so negate
  // here before grouping (mirrors the party statement print page and
  // v_customer_outstanding). Debit notes keep their normal positive sign
  // (they add to what's owed).
  const openCustomerBills: OpenBillRow[] = ((customerInvoices ?? []) as OpenBillRow[]).map((b) => (
    b.doc_type === 'credit_note' ? { ...b, balance: -Number(b.balance ?? 0) } : b
  ));
  const parties: PartyMasterRow[] = (partyMaster ?? []) as unknown as PartyMasterRow[];
  const partyNameById = new Map<number, string>();
  const tdsPctByParty = new Map<number, number>();
  for (const p of parties) {
    partyNameById.set(p.id, p.name);
    const pct = Number(p.tds_pct ?? 0);
    if (Number.isFinite(pct) && pct > 0) tdsPctByParty.set(p.id, pct);
  }

  const now = Date.now();

  // Customer side: identity is the party_name stamped on the invoice.
  // Net each party's opening-ledger due/credit into their total so
  // this widget agrees with the Ledger page's running balance.
  const customerGroups = mergeUnallocatedAdvances(
    mergeOpeningLedger(
      groupByParty(
        openCustomerBills,
        parties,
        (b) => ({ id: null, label: b.party_name ?? '' }),
        now,
      ),
      (openingReceivables ?? []) as OpeningLedgerRow[],
      partyNameById,
      now,
    ),
    (inPayments ?? []) as InPaymentRow[],
    (invoicePaymentAllocs ?? []) as PaymentAllocationRow[],
    (openingPaymentAllocs ?? []) as PaymentAllocationRow[],
    partyNameById,
  )
    // Only parties who actually owe money: zero-balance and in-credit
    // parties are hidden from this widget (they still show on Ledger).
    .filter((g) => g.total > 0.005);
  // Job work side: identity is jobwork_party_id (FK). The label comes
  // from party_name on the invoice. Bills raised against jobworkers.
  const jobworkGroups = groupByParty(
    openJobworkBills,
    parties,
    (b) => ({ id: b.jobwork_party_id ?? null, label: b.party_name ?? '' }),
    now,
  );
  // Outsource-weaving side: identity is jobwork_party_id (FK). The
  // label comes from party_name on the invoice. These are bills
  // raised against outsource weavers we sent cloth to.
  const weavingGroups = groupByParty(
    openWeavingBills,
    parties,
    (b) => ({ id: b.jobwork_party_id ?? null, label: b.party_name ?? '' }),
    now,
  );

  // ── Supplier payables — merge 5 sources into one OpenBillRow[]
  // shape so groupByParty works the same way as the existing two
  // sections. The "balance" we compute is total_amount - amount_paid
  // (sizing / bobbin / yarn / fabric) or the existing balance column
  // (opening payable). Anything <= 0 is filtered out so a fully
  // settled bill doesn't keep its party group alive.
  const supplierBills: OpenBillRow[] = [];

  // Tax withheld from a bill is NOT owed to the supplier — it is owed to
  // the government, and `tdsTotals.payable` below already counts it there.
  // Leaving it inside the supplier's balance counted the same rupees twice
  // on the Outstanding Payable KPI: Rs 1,521.14 for SHRI NITHYA alone.
  //
  // PPK spotted it from the other end on 2026-08-30 — "nithiya outstanding
  // showing wrong" — because this card said Rs 10,264.00 while his ledger,
  // fixed earlier the same day, said Rs 8,742.86 and the mill's own bill
  // said Rs 9,983.20 net. Three screens, one figure, all different.
  //
  // Same helper as the ledger and the printed statement, deliberately, so
  // there is nothing left to drift.
  // Pushes the withheld tax as its own NEGATIVE row, exactly as the ledger
  // shows it: the bill stays gross, the deduction sits beside it.
  //
  // Emitted for EVERY bill, including ones already settled in full. That is
  // the point. PPK, 2026-08-30: "i always tells nithiya about deducting
  // 1240.34. so i need to pay him difference only." Four of the mill's five
  // bills were paid gross, so the tax that should have been held back is a
  // credit on their account — and a card that lists only OPEN bills would
  // drop those four entirely and show Rs 9,983.20 instead of the
  // Rs 8,742.86 he actually owes.
  //
  // groupByParty already nets negative rows into the party total (the
  // credit-note convention), so this needs no special handling downstream.
  // `idSpace` keeps the synthetic ids from colliding across sources.
  const pushTdsRow = (
    partyId: number | null | undefined,
    taxable: number,
    o: { idSpace: number; id: number; docNo: string; date: string },
  ): void => {
    const pct = partyId == null ? undefined : tdsPctByParty.get(Number(partyId));
    const tds = tdsOnTaxable(taxable, pct);
    if (!(tds > 0)) return;
    supplierBills.push({
      id:               -(o.idSpace + o.id),
      invoice_no:       `${o.docNo} — TDS ${pct}%`,
      party_name:       partyId != null ? (partyNameById.get(Number(partyId)) ?? null) : null,
      invoice_date:     o.date,
      customer_id:      null,
      jobwork_party_id: partyId ?? null,
      total:            0,
      amount_paid:      0,
      balance:          -tds,
    });
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((sizingBills ?? []) as any[])) {
    // charges_amount is the taxable value, stored rather than derived.
    pushTdsRow(r.party_id, Number(r.charges_amount ?? 0), {
      idSpace: 1_000_000, id: r.id,
      docNo: r.bill_no ?? `SZ-${r.id}`, date: r.bill_date ?? '',
    });
    const bal = Number(r.total_amount ?? 0) - Number(r.amount_paid ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.bill_no ?? `SZ-${r.id}`,
      party_name:       r.party_id ? (partyNameById.get(r.party_id) ?? null) : null,
      invoice_date:     r.bill_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.party_id ?? null,
      total:            r.total_amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((bobbinBills ?? []) as any[])) {
    // bobbin_purchase has no gst_pct column, so the total is the only base
    // available. Matches the ledger, which says the same in its comment.
    pushTdsRow(r.vendor_id, Number(r.total_amount ?? 0), {
      idSpace: 2_000_000, id: r.id,
      docNo: r.invoice_no ?? `BB-${r.id}`, date: r.purchase_date ?? '',
    });
    const bal = Number(r.total_amount ?? 0) - Number(r.amount_paid ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.invoice_no ?? `BB-${r.id}`,
      party_name:       r.vendor_id ? (partyNameById.get(r.vendor_id) ?? null) : null,
      invoice_date:     r.purchase_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.vendor_id ?? null,
      total:            r.total_amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((yarnBills ?? []) as any[])) {
    pushTdsRow(r.supplier_party_id, taxableFromTotal(Number(r.total_amount ?? 0), r.gst_pct), {
      idSpace: 3_000_000, id: r.id,
      docNo: r.invoice_no ?? r.lot_code ?? `YL-${r.id}`, date: r.received_date ?? '',
    });
    const bal = Number(r.total_amount ?? 0) - Number(r.amount_paid ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.invoice_no ?? r.lot_code ?? `YL-${r.id}`,
      party_name:       r.supplier_party_id ? (partyNameById.get(r.supplier_party_id) ?? null) : null,
      invoice_date:     r.received_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.supplier_party_id ?? null,
      total:            r.total_amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((fabricBills ?? []) as any[])) {
    pushTdsRow(r.supplier_party_id, taxableFromTotal(Number(r.total_amount ?? 0), r.gst_pct), {
      idSpace: 4_000_000, id: r.id,
      docNo: r.invoice_no ?? r.code ?? `FP-${r.id}`, date: r.received_date ?? '',
    });
    const bal = Number(r.total_amount ?? 0) - Number(r.amount_paid ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.invoice_no ?? r.code ?? `FP-${r.id}`,
      party_name:       r.supplier_party_id ? (partyNameById.get(r.supplier_party_id) ?? null) : null,
      invoice_date:     r.received_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.supplier_party_id ?? null,
      total:            r.total_amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((generalBills ?? []) as any[])) {
    const bal = Number(r.total ?? 0) - Number(r.amount_paid ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.bill_no ?? `GP-${r.id}`,
      party_name:       r.supplier_party_id ? (partyNameById.get(r.supplier_party_id) ?? null) : null,
      invoice_date:     r.bill_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.supplier_party_id ?? null,
      total:            r.total,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((openingPayables ?? []) as any[])) {
    const bal = Number(r.balance ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.invoice_no ?? `OP-${r.id}`,
      party_name:       r.party_id ? (partyNameById.get(r.party_id) ?? null) : null,
      invoice_date:     r.invoice_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.party_id ?? null,
      total:            r.amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((agentComm ?? []) as any[])) {
    const bal = Number(r.balance ?? 0);
    if (bal <= 0.005) continue;
    // Commission points at exactly one source: fabric sales invoice,
    // yarn lot, or fabric purchase. Label + date come from whichever set.
    const srcNo = r.invoice?.invoice_no ?? r.yarn_lot?.lot_code ?? r.fabric_purchase?.code ?? null;
    const srcDate = r.invoice?.invoice_date ?? r.yarn_lot?.received_date ?? r.fabric_purchase?.received_date ?? '';
    supplierBills.push({
      id:               r.id,
      invoice_no:       (srcNo ? `${srcNo} (Comm)` : `COMM-${r.id}`),
      party_name:       r.agent_party_id ? (partyNameById.get(r.agent_party_id) ?? null) : null,
      invoice_date:     srcDate,
      customer_id:      null,
      jobwork_party_id: r.agent_party_id ?? null,
      total:            r.amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((warpBeamBills ?? []) as any[])) {
    const bal = Number(r.total_amount ?? 0) - Number(r.amount_paid ?? 0);
    if (bal <= 0.005) continue;
    supplierBills.push({
      id:               r.id,
      invoice_no:       r.invoice_no ?? r.code ?? `WB-${r.id}`,
      party_name:       r.supplier_party_id ? (partyNameById.get(r.supplier_party_id) ?? null) : null,
      invoice_date:     r.purchase_date ?? '',
      customer_id:      null,
      jobwork_party_id: r.supplier_party_id ?? null,
      total:            r.total_amount,
      amount_paid:      r.amount_paid,
      balance:          bal,
    });
  }
  // Group across all sources by the supplier / agent party id.
  const supplierGroups = groupByParty(
    supplierBills,
    parties,
    (b) => ({ id: b.jobwork_party_id ?? null, label: b.party_name ?? '' }),
    now,
  );

  // Total of every open supplier-side bill (outsource-weaving +
  // sizing/bobbin/yarn/fabric + opening payables). Drives the
  // Outstanding Payable KPI card.
  //
  // jobworkGroups is deliberately NOT here: a jobwork bill is money
  // owed TO us, not BY us. It used to be included, which overstated
  // payables and understated receivables by the same amount.
  // Suppliers + the government. TDS is money owed just as much as a
  // supplier bill is, and leaving it out understated what has to go out
  // the door. Interest is included because it is payable too - it stops
  // growing only when the challan is paid.
  //
  // This addition is only correct because supplierGroups is now NET of the
  // tax withheld (see netOfTds above). While those bills were gross, the
  // same withholding sat in both terms and this line double-counted it.
  const totalPayable =
      weavingGroups .reduce((s, g) => s + g.total, 0)
    + supplierGroups.reduce((s, g) => s + g.total, 0)
    + tdsTotals.payable;

  // Jobwork receivables sit outside v_customer_outstanding because
  // those bills carry jobwork_party_id, not customer_id — so they have
  // to be added to the receivable KPI explicitly or they vanish from
  // both totals.
  const totalJobworkReceivable = jobworkGroups.reduce((s, g) => s + g.total, 0);

  const cards = [
    // Cash first. It is the figure PPK checks against the drawer, and the
    // one that tells him fastest when something has gone unrecorded.
    // Shown in full rupees, not compacted: "Rs 76,240" is countable,
    // "Rs 76.2k" is not. Turns red below zero — cash cannot really be
    // negative, so that reading always means an entry is missing.
    // Whole rupees, no paise. Cash is counted in notes, so the decimals
    // are never meaningful — and on a phone "Rs 76,140.00" overflowed the
    // card and pushed the day's movement out of view (PPK, 2026-09-12).
    ...(cashInHand !== null ? [{
      label: 'Cash in Hand (Rs)',
      value: formatRupee(cashInHand, { decimals: 0 }),
      icon: Wallet,
      href: '/app/ledgers?tab=view&type=CASH&ledger=CASH',
      tone: cashInHand < 0 ? 'from-rose-600 to-red-600' : 'from-emerald-500 to-teal-500',
      // Compact enough to survive a narrow card: "+12,000 / -4,900",
      // no currency symbols, no decimals.
      sub: (cashDayIn > 0 || cashDayOut > 0)
        ? `today +${Math.round(cashDayIn).toLocaleString('en-IN')} / −${Math.round(cashDayOut).toLocaleString('en-IN')}`
        : 'no cash today',
    }] : []),
    { label: 'Outstanding Receivable (Rs)', value: formatRupee(totalOutstanding + totalJobworkReceivable, { compact: true }), icon: Receipt, href: '/app/invoices', tone: 'from-indigo-500 to-indigo' },
    { label: 'Outstanding Payable (Rs)',    value: formatRupee(totalPayable,     { compact: true }), icon: Truck,   href: '/app/payments?direction=out', tone: 'from-indigo to-indigo-700' },
  ];

  // Frequent-entry shortcuts — surface the screens the operator opens
  // every day so they're one click from the dashboard.
  const quickEntries: Array<{ label: string; sub: string; href: string; icon: typeof Wallet; tone: string }> = [
    { label: 'Payment',     sub: 'Customer / supplier receipt',  href: '/app/payments',              icon: Wallet,        tone: 'from-emerald-500 to-teal-500' },
    { label: 'Wages',       sub: 'Weaver / staff payout',        href: '/app/wages',                 icon: ClipboardList, tone: 'from-amber-500 to-yellow-500' },
    { label: 'Bank Entry',  sub: 'Cash / bank ledger',           href: '/app/bank-entries',          icon: Landmark,      tone: 'from-indigo-500 to-indigo' },
    { label: 'Shift Log',   sub: 'Loom production for a shift',  href: '/app/production/shift-log',  icon: ClockArrowUp,  tone: 'from-brand to-brand-600' },
  ];

  return (
    <div className="space-y-4 dash-stagger">
      <style>{`
        .dash-stagger > * { animation: dashRise 520ms cubic-bezier(0.22, 1, 0.36, 1) both; }
        .dash-stagger > *:nth-child(1) { animation-delay: 40ms; }
        .dash-stagger > *:nth-child(2) { animation-delay: 110ms; }
        .dash-stagger > *:nth-child(3) { animation-delay: 180ms; }
        .dash-stagger > *:nth-child(4) { animation-delay: 250ms; }
        .dash-stagger > *:nth-child(5) { animation-delay: 320ms; }
        .dash-stagger > *:nth-child(6) { animation-delay: 390ms; }
        .dash-stagger > *:nth-child(7) { animation-delay: 460ms; }
        .dash-stagger > *:nth-child(n+8) { animation-delay: 520ms; }
        @keyframes dashRise {
          from { opacity: 0; transform: translateY(14px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .dash-stagger > * { animation: none; }
        }
      `}</style>
      <header className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-display font-extrabold tracking-tight">Dashboard</h1>
          <p className="text-xs text-ink-soft mt-0.5">Today&rsquo;s snapshot of PPK Tex operations.</p>
        </div>
        <div className="flex gap-2">
          <Link href="/app/costing" className="btn-ghost">New Costing</Link>
          <Link href="/app/delivery-challan/new" className="btn-primary">
            <ShoppingCart className="w-4 h-4" /> New DC
          </Link>
        </div>
      </header>

      {/* Tabs — Overview (KPIs, quick entry, analytics, attendance) vs
          Outstanding (the four receivable / payable sections). */}
      <nav className="flex gap-1 border-b border-line/60">
        {([
          { key: 'overview',    label: 'Overview',    href: '/app/dashboard' },
          { key: 'looms',       label: 'Looms',       href: '/app/dashboard?tab=looms' },
          { key: 'outstanding', label: 'Outstanding', href: '/app/dashboard?tab=outstanding' },
        ] as const).map((t) => (
          <Link
            key={t.key}
            href={t.href}
            className={`px-4 py-2 text-sm font-semibold rounded-t-lg border-b-2 -mb-px transition-colors ${
              tab === t.key
                ? 'border-brand text-indigo bg-brand-50/70'
                : 'border-transparent text-ink-soft hover:text-ink hover:bg-haze'
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {loadFailures.length > 0 && (
        <div className="mb-4 rounded-md border-2 border-rose-300 bg-rose-50 p-3">
          <div className="text-sm font-semibold text-rose-900">
            Some figures on this page could not be loaded &mdash; the totals below
            are INCOMPLETE
          </div>
          <div className="mt-1 text-xs text-rose-800">
            A failed read contributes zero rather than an error, so a total can
            look right while missing whole categories of bills. Reload the page;
            if it keeps happening, the message below says which source failed.
          </div>
          <ul className="mt-2 list-disc pl-5 text-xs text-rose-800">
            {loadFailures.map((f) => <li key={f}>{f}</li>)}
          </ul>
        </div>
      )}

      {tab === 'overview' && (
      <>
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {cards.map(c => (
          <Link
            key={c.label}
            href={c.href}
            className="card p-3 group hover:shadow-emboss transition-shadow"
          >
            <div className="flex items-center gap-3">
              <div className={`w-9 h-9 rounded-lg bg-gradient-to-br ${c.tone} text-white grid place-items-center shrink-0`}>
                <c.icon className="w-5 h-5" />
              </div>
              {/* min-w-0 lets the flex child shrink; without it a long
                  value pushes the card wider than its grid column and
                  spills, which is what "Rs 76,140.00" did on a phone. */}
              <div className="min-w-0 flex-1">
                <div className="num text-base sm:text-xl font-bold text-ink leading-tight break-words">{c.value}</div>
                <div className="text-[11px] text-ink-soft uppercase tracking-wide">{c.label}</div>
                {/* Only the cash card carries a sub-line today: the day's
                    in and out, so the figure can be checked against the
                    drawer without opening the ledger. */}
                {'sub' in c && c.sub ? (
                  <div className="num text-[10px] text-ink-mute mt-0.5 whitespace-nowrap overflow-hidden text-ellipsis">{c.sub}</div>
                ) : null}
              </div>
              <ArrowUpRight className="w-4 h-4 text-ink-mute opacity-0 group-hover:opacity-100 transition-opacity ml-auto self-start" />
            </div>
          </Link>
        ))}
      </section>

      {/* Reminders — office/factory to-dos (maintenance, supplier calls,
          bill payments, purchases) due or coming up in the next 7 days.
          Placed right after the headline KPIs so nothing due gets missed. */}
      {/* Shifts never recorded — silently wrong wages. Renders nothing
          when there are none. */}
      <UnrecordedShiftsWidget />

      <RemindersWidget />

      {/* Quick Entry — shortcuts to the screens the operator hits every
          day. */}
      <section>
        <h2 className="font-display font-bold text-sm mb-2">Quick Entry</h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {quickEntries.map((q) => (
            <Link
              key={q.href}
              href={q.href}
              className="card p-3 group hover:shadow-emboss transition-shadow flex items-center gap-3"
            >
              <div className={`w-9 h-9 rounded-lg bg-gradient-to-br ${q.tone} text-white grid place-items-center shrink-0`}>
                <q.icon className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-ink text-sm leading-tight">{q.label}</div>
                <div className="text-[11px] text-ink-soft">{q.sub}</div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Production Analytics — loom utilisation, daily production and
          top weavers, with a 7d / 30d / this-month selector. */}
      <ProductionAnalytics />

      <TodayAttendanceWidget />
      </>
      )}

      {tab === 'looms' && (() => {
        // Group looms by shed (same layout the loom view page uses) and
        // compute headline counts for the summary strip.
        const groups = new Map<string, { shedNo: number | null; looms: LoomBoardRow[] }>();
        for (const l of boardLooms) {
          const key = l.shed_no === null ? 'x' : String(l.shed_no);
          const g = groups.get(key);
          if (g) g.looms.push(l); else groups.set(key, { shedNo: l.shed_no, looms: [l] });
        }
        const shedGroups = Array.from(groups.values())
          .sort((a, b) => (a.shedNo ?? 999) - (b.shedNo ?? 999));
        const runningCount = boardLooms.filter((l) => l.status === 'running').length;
        const stoppedCount = boardLooms.length - runningCount;
        const totalPending = boardLooms.reduce((acc, l) => {
          const a = assignByLoom.get(l.id);
          if (!a?.pavu || l.status !== 'running') return acc;
          return acc + Math.max(Number(a.pavu.meters ?? 0) - Number(a.metres_produced ?? 0), 0);
        }, 0);

        return (
          <div className="space-y-4">
            {/* Summary strip — one glance tells how the shed is doing. */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="pill bg-emerald-100 text-emerald-700">{runningCount} running</span>
              <span className="pill bg-rose-100 text-rose-700">{stoppedCount} stopped</span>
              <span className="pill bg-indigo-50 text-indigo">{totalPending.toFixed(0)} m pending on running looms</span>
              <Link href="/app/pavu/assign" className="ml-auto text-xs text-indigo font-semibold">
                Loom view &rarr;
              </Link>
            </div>

            {boardLooms.length === 0 && (
              <div className="card p-8 text-center text-sm text-ink-soft">No looms configured yet.</div>
            )}

            {shedGroups.map(({ shedNo, looms: shedLooms }) => (
              <div key={shedNo ?? 'unassigned'}>
                <h2 className="text-xs font-semibold text-ink-mute uppercase tracking-wide mb-2">
                  {shedNo !== null ? `Shed ${shedNo}` : 'Unassigned'}
                </h2>
                <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {shedLooms.map((l) => {
                    const a = assignByLoom.get(l.id);
                    const meters = Number(a?.pavu?.meters ?? 0);
                    const produced = Number(a?.metres_produced ?? 0);
                    const pending = Math.max(meters - produced, 0);
                    const pct = meters > 0 ? Math.min((produced / meters) * 100, 100) : 0;
                    const quality = (l.fabric_quality_id ? fabricQualityNameById.get(l.fabric_quality_id) : null) ?? null;
                    // Beam nearly over → amber, so the operator can plan
                    // the next beam before the loom stops.
                    const nearlyOver = a?.pavu != null && meters > 0 && pending <= 100;
                    return (
                      <Link
                        key={l.id}
                        href={`/app/pavu/assign#loom-${l.id}`}
                        className={`card p-3 group hover:shadow-emboss transition-shadow block ${
                          l.status !== 'running' ? 'border-rose-300 bg-rose-50/60' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`font-mono font-bold ${l.status !== 'running' ? 'text-rose-700' : 'text-ink'}`}>
                            {l.loom_code}
                          </span>
                          <span className={`pill ${LOOM_STATUS_PILL[l.status] ?? 'bg-slate-100 text-slate-600'}`}>
                            {l.status}
                          </span>
                        </div>
                        {a?.pavu ? (
                          <div className="mt-2 space-y-1.5">
                            <div className="text-sm font-semibold text-ink truncate" title={quality ?? undefined}>
                              {quality ?? '—'}
                            </div>
                            <div className="text-[11px] text-ink-soft font-mono truncate">
                              {a.pavu.pavu_code}
                              {a.pavu.beam_no ? ` · Beam ${a.pavu.beam_no}` : ''}
                              {meters > 0 ? ` · ${meters.toFixed(0)} m` : ''}
                            </div>
                            <div className="h-2 rounded-full bg-haze overflow-hidden">
                              <div
                                className={`h-full rounded-full ${nearlyOver ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="num text-ink-soft">{produced.toFixed(0)} m woven</span>
                              <span className={`num font-semibold ${nearlyOver ? 'text-amber-700' : 'text-ink'}`}>
                                {pending.toFixed(0)} m pending
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="mt-2 text-xs text-ink-mute">No beam mounted</div>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      {tab === 'outstanding' && (
      /* Money sections — two-up on desktop so the operator sees
         receivables next to payables without scrolling. */
      <div className="grid lg:grid-cols-2 gap-4 items-start">

      {/* Outstanding Customer Payments — grouped by party with
          expand-to-detail. Top row = party name + total outstanding;
          click to see the actual unpaid invoices.
          min-w-0: without this, a grid item defaults to min-width:auto,
          so it stretches to fit the bills table's intrinsic width instead
          of clipping to the column — which silently defeats the table's
          own overflow-x-auto and gets clipped by <main>'s overflow-x-hidden,
          making the extra columns unreachable on mobile. */}
      <section className="card p-4 min-w-0">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-rose-600" />
            <h2 className="font-display font-bold text-base">Outstanding Customer Payments</h2>
          </div>
          <Link href="/app/invoices" className="text-xs text-indigo font-semibold">All invoices &rarr;</Link>
        </div>
        <OutstandingByParty
          groups={customerGroups}
          direction={directionForStream('customer')}
          actionLabel={ACTION_LABEL.customer}
          emptyText="No outstanding customer invoices — everything is collected."
          footnote={'Customers with one or more open sale invoices, netted against any pre-ERP opening balance (due or credit) — matches the Ledger page\u2019s running balance. Parties fully settled or in credit are hidden here (see the Ledger page for those). Click a row to see the bills. "Days due" = days since the invoice date.'}
        />
      </section>

      {/* Outstanding Job Work Bills — grouped by the jobwork party.
          RECEIVABLE: the party sent us their material, we wove it and
          billed them, so we COLLECT. Contrast with the weaving-bill
          card below, which is money we owe an outsource weaver. */}
      <section className="card p-4 min-w-0">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Hammer className="w-4 h-4 text-amber-700" />
            <h2 className="font-display font-bold text-base">Outstanding Job Work Bills</h2>
          </div>
          <Link href="/app/payments" className="text-xs text-indigo font-semibold">All payments &rarr;</Link>
        </div>
        <OutstandingByParty
          groups={jobworkGroups}
          direction={directionForStream('jobwork')}
          actionLabel={ACTION_LABEL.jobwork}
          emptyText="No outstanding job work bills — every jobwork party has settled."
          footnote={'Job work parties with one or more open bills for work we did on THEIR cloth — this money is owed to us. Click a row to see their unpaid bills. "Days due" = days since the bill date.'}
        />
      </section>

      {/* Outstanding Outsourcing Weaving Bills — grouped by the
          outsource weaver. These are the newer weaving_bill doc type. */}
      <section className="card p-4 min-w-0">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Truck className="w-4 h-4 text-rose-700" />
            <h2 className="font-display font-bold text-base">Outstanding Outsourcing Weaving Bills</h2>
          </div>
          <Link href="/app/payments" className="text-xs text-indigo font-semibold">All payments &rarr;</Link>
        </div>
        <OutstandingByParty
          groups={weavingGroups}
          direction={directionForStream('outsource')}
          actionLabel={ACTION_LABEL.outsource}
          emptyText="No outstanding outsourcing weaving bills — every weaver is paid up."
          footnote={'Outsource weavers with one or more open bills against work they did on our cloth. Click a row to see their unpaid bills. "Days due" = days since the bill date.'}
        />
      </section>

      {/* Outstanding Supplier Payables — every open bill from
          sizing mills, bobbin / yarn / fabric suppliers, and any
          pre-ERP opening payable. Grouped by supplier so the
          operator sees totals per party first; click to drill in. */}
      <section className="card p-4 min-w-0">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Truck className="w-4 h-4 text-violet-700" />
            <h2 className="font-display font-bold text-base">Outstanding Supplier Payables</h2>
          </div>
          <Link href="/app/payments" className="text-xs text-indigo font-semibold">All payments &rarr;</Link>
        </div>
        <OutstandingByParty
          groups={supplierGroups}
          direction={directionForStream('supplier')}
          actionLabel={ACTION_LABEL.supplier}
          emptyText="No outstanding supplier bills — every sizing / bobbin / yarn / fabric purchase is settled."
          footnote={'Suppliers with one or more open bills across sizing, bobbin, yarn, fabric purchases, and opening payables. Click a row to see the individual bills. "Days due" = days since the bill date.'}
        />
      </section>

      {/* TDS payable to the government. Deliberately NOT inside the
          supplier section: the tax was withheld FROM a supplier but is
          owed to the department, and burying it in Shri Nithya's balance
          would mean her account never settles. */}
      {tdsMonths.length > 0 && (
      <section className="card p-4 min-w-0">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Landmark className="w-4 h-4 text-ink-soft" />
            <h2 className="font-display font-bold text-base">TDS payable to government</h2>
          </div>
          <span className="num font-semibold">{formatRupee(tdsTotals.payable)}</span>
        </div>

        {tdsOverdue.length > 0 && (
          <div className="mb-3 rounded-md border-2 border-rose-300 bg-rose-50 p-3">
            <div className="text-sm font-semibold text-rose-900">
              {tdsOverdue.length === 1
                ? '1 month is overdue'
                : `${tdsOverdue.length} months are overdue`} &mdash; interest is
              accruing at 1.5% per month
            </div>
            <div className="mt-1 text-xs text-rose-800">
              A part month counts as a whole one, so the cost steps up on the 1st
              of each month rather than day by day. Interest so far:{' '}
              <span className="num font-semibold">{formatRupee(tdsTotals.interest)}</span>.
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-cloud/60 text-[11px] uppercase tracking-wide text-ink-soft">
              <tr>
                <th className="text-left  px-3 py-2">Month</th>
                <th className="text-left  px-3 py-2">Due by</th>
                <th className="text-left  px-3 py-2">Status</th>
                <th className="text-right px-3 py-2">TDS</th>
                <th className="text-right px-3 py-2">Interest</th>
                <th className="text-right px-3 py-2">Payable</th>
                <th className="text-right px-3 py-2 w-20" />
              </tr>
            </thead>
            <tbody>
              {tdsMonths.map((m) => {
                const days = daysUntil(m.dueDate, tdsToday_);
                return (
                  <tr key={m.month} className="border-t border-line/40">
                    <td className="px-3 py-2">
                      {m.label}
                      {m.sources.length > 1 && (
                        <span className="text-[11px] text-ink-mute"> · {m.sources.length} bills</span>
                      )}
                    </td>
                    <td className="px-3 py-2 num text-ink-soft">{m.dueDate.slice(8)}-{m.dueDate.slice(5, 7)}</td>
                    <td className="px-3 py-2">
                      {m.overdue ? (
                        <span className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                          {Math.abs(days)} days late · {m.interestMonths} mo
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          due in {days} day{days === 1 ? '' : 's'}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right num">{formatRupee(m.outstanding)}</td>
                    <td className="px-3 py-2 text-right num text-rose-700">
                      {m.interest > 0 ? formatRupee(m.interest) : <span className="text-ink-mute">—</span>}
                    </td>
                    <td className="px-3 py-2 text-right num font-semibold">{formatRupee(m.payable)}</td>
                    <td className="px-3 py-2 text-right">
                      <Link
                        href={`/app/tds/new?month=${m.month}`}
                        className="text-xs text-indigo font-semibold"
                      >
                        Pay &rarr;
                      </Link>
                    </td>
                  </tr>
                );
              })}
              <tr className="border-t-2 border-line bg-cloud/40 font-semibold">
                <td className="px-3 py-2" colSpan={3}>Total</td>
                <td className="px-3 py-2 text-right num">{formatRupee(tdsTotals.outstanding)}</td>
                <td className="px-3 py-2 text-right num text-rose-700">{formatRupee(tdsTotals.interest)}</td>
                <td className="px-3 py-2 text-right num">{formatRupee(tdsTotals.payable)}</td>
                <td className="px-3 py-2" />
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-ink-mute">
          Tax withheld from supplier bills, grouped by the month it was deducted
          and due 7 days after that month ends (30 April for March). Interest is section 201(1A)
          at 1.5% per month or part month, counted from the deduction date. It is
          an estimate until the challan is paid, so it is not posted to the
          ledger — see TDS PAYABLE for the booked balance.
        </p>
      </section>
      )}

      </div>
      )}
    </div>
  );
}
