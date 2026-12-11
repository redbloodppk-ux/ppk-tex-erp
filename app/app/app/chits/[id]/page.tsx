/**
 * Chit detail — auctions, what was due vs what was paid (from bank entries
 * against the chit's ledger), and the "best time to bid" table.
 * Calculations: lib/chit/calc.ts.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { formatRupee, formatDay } from '@/lib/utils';
import { analyseBestTime, myMonths, commissionOf } from '@/lib/chit/calc';
import {
  CHIT_SELECT, AUCTION_SELECT, toTerms, toAuctions,
  type ChitRow, type AuctionRow,
} from '@/lib/chit/load';
import { AuctionForm } from './auction-form';
import { DeleteAuctionButton } from './delete-auction-button';

export const metadata = { title: 'Chit' };
export const dynamic = 'force-dynamic';

interface BankRow { entry_date: string; direction: 'in' | 'out'; amount: number; bank_ledger_id: number; other_ledger_id: number | null }

const ym = (d: string | null): string => (d ?? '').slice(0, 7);

export default async function ChitDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ edit?: string }>;
}): Promise<React.ReactElement> {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^\d+$/.test(id)) notFound();
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;

  const { data: chitData } = await sb.from('chit_fund').select(CHIT_SELECT).eq('id', Number(id)).maybeSingle();
  if (!chitData) notFound();
  const chit = chitData as ChitRow;
  const terms = toTerms(chit);
  const compareRate = Number(chit.compare_rate_pct);

  const { data: aucData } = await sb.from('chit_auction').select(AUCTION_SELECT)
    .eq('chit_id', chit.id).order('auction_no');
  const auctionRows = (aucData ?? []) as AuctionRow[];
  const auctions = toAuctions(auctionRows);

  // Money that actually moved: bank entries against the chit's ledger.
  // Seen from the chit: bank 'out' with the chit as other side = paid in;
  // bank 'in' = prize received.
  let bank: BankRow[] = [];
  if (chit.ledger_id != null) {
    const { data } = await sb.from('bank_entry')
      .select('entry_date, direction, amount, bank_ledger_id, other_ledger_id')
      .eq('status', 'active')
      .or(`bank_ledger_id.eq.${chit.ledger_id},other_ledger_id.eq.${chit.ledger_id}`);
    bank = (data ?? []) as BankRow[];
  }
  const paidIn = (b: BankRow): boolean =>
    (Number(b.other_ledger_id) === chit.ledger_id && b.direction === 'out') ||
    (Number(b.bank_ledger_id) === chit.ledger_id && b.direction === 'in');
  const paidByMonth = new Map<string, number>();
  let bankPaid = 0;
  let bankReceived = 0;
  for (const b of bank) {
    const amt = Number(b.amount);
    if (paidIn(b)) {
      bankPaid += amt;
      paidByMonth.set(ym(b.entry_date), (paidByMonth.get(ym(b.entry_date)) ?? 0) + amt);
    } else {
      bankReceived += amt;
    }
  }

  const months = myMonths(terms, auctions);
  const analysis = analyseBestTime(terms, auctions, compareRate);
  const nextNo = (auctions.length ? Math.max(...auctions.map((a) => a.auctionNo)) : 0) + 1;
  const editing = sp.edit && /^\d+$/.test(sp.edit)
    ? auctionRows.find((a) => a.id === Number(sp.edit)) ?? null
    : null;

  return (
    <div>
      <PageHeader
        title={chit.name}
        subtitle={`${chit.foreman ?? '—'} · ${formatRupee(terms.chitValue)} · ${terms.members} members × ${formatRupee(terms.installment)} · commission ${chit.commission_pct}% (${formatRupee(commissionOf(terms))})`}
        crumbs={[{ label: 'Chits', href: '/app/chits' }, { label: chit.name }]}
        actions={<Link href={`/app/chits/${chit.id}/edit`} className="btn-secondary"><Pencil className="w-4 h-4" /> Edit chit</Link>}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Stat label="Auctions done" value={`${analysis.recorded} / ${terms.members}`} />
        <Stat label="Due so far" value={formatRupee(analysis.paidSoFar)} />
        <Stat label="Dividends earned" value={formatRupee(analysis.dividendsSoFar)} tone="ok" />
        <Stat label={chit.ledger ? `Paid (${chit.ledger.name})` : 'Paid (no ledger linked)'}
              value={chit.ledger ? formatRupee(bankPaid) : '—'}
              note={chit.ledger ? diffNote(bankPaid - analysis.paidSoFar) : undefined} />
      </div>

      {/* Best time to bid */}
      <section className="card p-4 mb-4">
        <h2 className="font-semibold mb-1">Best time to bid</h2>
        <p className={`text-sm mb-3 ${analysis.earlyCostPctPerYear != null && analysis.earlyCostPctPerYear > compareRate ? 'text-amber-800' : 'text-emerald-800'}`}>
          {analysis.advice}
        </p>
        {analysis.scenarios.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-ink-mute text-left">
                  <tr>
                    <th className="py-1.5 pr-3">If you take it at auction</th>
                    <th className="py-1.5 pr-3 text-right">Expected bid</th>
                    <th className="py-1.5 pr-3 text-right">You receive</th>
                    <th className="py-1.5 pr-3 text-right">Total profit / loss</th>
                    <th className="py-1.5 text-right">Cost vs waiting (% a year)</th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.scenarios.map((s) => {
                    const first = s.auctionNo === analysis.firstProfitableAuction;
                    return (
                      <tr key={s.auctionNo} className={`border-t border-slate-100 ${first ? 'bg-emerald-50' : ''}`}>
                        <td className="py-1.5 pr-3">
                          {s.auctionNo}{s.auctionNo === analysis.recorded + 1 ? ' (next)' : ''}{s.auctionNo === terms.members ? ' (last)' : ''}
                          {first && <span className="ml-2 text-[11px] font-semibold text-emerald-700">first profit</span>}
                        </td>
                        <td className="py-1.5 pr-3 text-right num">{formatRupee(s.expectedBid)}</td>
                        <td className="py-1.5 pr-3 text-right num">{formatRupee(s.receive)}</td>
                        <td className={`py-1.5 pr-3 text-right num font-semibold ${s.profit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {s.profit >= 0 ? '+' : '−'}{formatRupee(Math.abs(s.profit))}
                        </td>
                        <td className={`py-1.5 text-right num ${s.costPctPerYear != null && s.costPctPerYear > compareRate ? 'text-amber-800' : ''}`}>
                          {s.costPctPerYear != null ? `${s.costPctPerYear.toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-ink-mute mt-2">
              Future bids are an estimate: a straight fall from the last bid ({formatRupee(auctions.at(-1)?.winningBid ?? 0)})
              down to the commission at the last auction. Profit = everything you receive minus everything you pay over the whole chit.
              “Cost vs waiting” is the interest you effectively pay by taking the chit at that auction instead of the last one —
              compare it with your bank loan rate ({compareRate}%, change it under Edit chit). The table updates each time you add an auction.
            </p>
          </>
        )}
      </section>

      {/* Auctions */}
      <section className="card p-4 mb-4">
        <h2 className="font-semibold mb-3">Auctions</h2>
        {months.length === 0 ? (
          <p className="text-sm text-ink-mute">No auctions recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-[11px] uppercase tracking-wide text-ink-mute text-left">
                <tr>
                  <th className="py-1.5 pr-3">No.</th>
                  <th className="py-1.5 pr-3">Date</th>
                  <th className="py-1.5 pr-3 text-right">Winning bid</th>
                  <th className="py-1.5 pr-3 text-right">Dividend</th>
                  <th className="py-1.5 pr-3 text-right">Winner gets</th>
                  <th className="py-1.5 pr-3 text-right">You owe</th>
                  <th className="py-1.5 pr-3 text-right">Paid (that month)</th>
                  <th className="py-1.5 pr-3">You</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {months.map((m) => {
                  const row = auctionRows.find((a) => Number(a.auction_no) === m.auctionNo)!;
                  const paid = chit.ledger_id != null ? paidByMonth.get(ym(row.auction_date)) ?? 0 : null;
                  const diff = paid != null ? paid - m.myPayment : 0;
                  return (
                    <tr key={m.auctionNo} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 num">{m.auctionNo}</td>
                      <td className="py-1.5 pr-3">{formatDay(row.auction_date)}</td>
                      <td className="py-1.5 pr-3 text-right num">{formatRupee(m.winningBid)}</td>
                      <td className="py-1.5 pr-3 text-right num">
                        {formatRupee(m.dividendPerMember)}
                        <span className="text-[10px] text-ink-mute"> ÷{m.sharers}</span>
                      </td>
                      <td className="py-1.5 pr-3 text-right num">{formatRupee(m.winnerReceives)}</td>
                      <td className="py-1.5 pr-3 text-right num font-semibold">
                        {m.myStatus === 'won_this_month' ? `+${formatRupee(m.myReceipt)}` : formatRupee(m.myPayment)}
                      </td>
                      <td className="py-1.5 pr-3 text-right num">
                        {paid == null ? '—' : (
                          <>
                            {formatRupee(paid)}
                            {m.myStatus !== 'won_this_month' && diff !== 0 && (
                              <span className={`block text-[10px] ${diff > 0 ? 'text-amber-700' : 'text-rose-700'}`}>
                                {diff > 0 ? `₹${diff.toLocaleString('en-IN')} extra` : `₹${(-diff).toLocaleString('en-IN')} short`}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 text-xs">
                        {m.myStatus === 'won_this_month' ? <span className="font-semibold text-emerald-700">Won</span>
                          : m.myStatus === 'already_won' ? 'Already won' : 'Waiting'}
                      </td>
                      <td className="py-1.5 text-right whitespace-nowrap">
                        <Link href={`/app/chits/${chit.id}?edit=${row.id}#auction-form`} className="text-xs underline mr-2">Edit</Link>
                        <DeleteAuctionButton id={row.id} chitId={chit.id} label={`auction ${m.auctionNo}`} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {chit.ledger && bankReceived > 0 && (
          <p className="text-xs text-ink-mute mt-2">Received from this chit (bank entries): {formatRupee(bankReceived)}</p>
        )}
      </section>

      <section id="auction-form">
        <AuctionForm
          chitId={chit.id}
          terms={terms}
          nextNo={nextNo}
          alreadyWonAt={auctions.find((a) => a.winnerIsMe)?.auctionNo ?? null}
          initial={editing}
        />
      </section>
    </div>
  );
}

function diffNote(diff: number): string | undefined {
  if (Math.abs(diff) < 0.5) return 'Matches what was due';
  return diff > 0 ? `₹${Math.round(diff).toLocaleString('en-IN')} more than due` : `₹${Math.round(-diff).toLocaleString('en-IN')} less than due`;
}

function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: 'ok' }): React.ReactElement {
  return (
    <div className="card p-3">
      <div className="text-[11px] uppercase tracking-wide text-ink-mute">{label}</div>
      <div className={`num text-xl font-bold ${tone === 'ok' ? 'text-emerald-700' : ''}`}>{value}</div>
      {note && <div className="text-[11px] text-ink-mute">{note}</div>}
    </div>
  );
}
