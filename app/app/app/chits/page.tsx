/**
 * Chits — list of chit funds with where each one stands and the
 * "best time to bid" suggestion. Detail, auctions and the full table are
 * on /app/chits/[id]. Calculations: lib/chit/calc.ts.
 */
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { Plus } from 'lucide-react';
import { formatRupee } from '@/lib/utils';
import { analyseBestTime, myPrizeAuction } from '@/lib/chit/calc';
import {
  CHIT_SELECT, AUCTION_SELECT, toTerms, toAuctions,
  type ChitRow, type AuctionRow,
} from '@/lib/chit/load';

export const metadata = { title: 'Chits' };
export const dynamic = 'force-dynamic';

export default async function ChitsPage(): Promise<React.ReactElement> {
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  const [chitRes, aucRes] = await Promise.all([
    sb.from('chit_fund').select(CHIT_SELECT).order('status').order('name'),
    sb.from('chit_auction').select(AUCTION_SELECT),
  ]);
  const chits = (chitRes.data ?? []) as ChitRow[];
  const auctions = (aucRes.data ?? []) as AuctionRow[];

  return (
    <div>
      <PageHeader
        title="Chits"
        subtitle="Chit funds, monthly auctions, and the best time to take the chit"
        actions={
          <Link href="/app/chits/new" className="btn-primary">
            <Plus className="w-4 h-4" /> New chit
          </Link>
        }
      />

      {chitRes.error && <div className="card p-4 text-sm text-rose-700 mb-4">{chitRes.error.message}</div>}

      {chits.length === 0 && !chitRes.error && (
        <div className="card p-6 text-sm text-ink-mute">No chits yet. Add one with “New chit”.</div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {chits.map((c) => {
          const terms = toTerms(c);
          const rows = toAuctions(auctions.filter((a) => Number(a.chit_id) === c.id));
          const a = analyseBestTime(terms, rows, Number(c.compare_rate_pct));
          const prize = myPrizeAuction(rows);
          return (
            <Link key={c.id} href={`/app/chits/${c.id}`} className="card p-4 hover:shadow-md transition-shadow block">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold">{c.name}</div>
                  <div className="text-xs text-ink-mute">
                    {c.foreman ?? '—'} · {formatRupee(terms.chitValue)} · {terms.members} members × {formatRupee(terms.installment)}
                  </div>
                </div>
                <span className={`text-[11px] font-semibold rounded-full px-2 py-0.5 ${
                  c.status === 'closed' ? 'bg-slate-100 text-slate-600'
                    : prize != null ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-indigo-50 text-indigo-700'}`}>
                  {c.status === 'closed' ? 'Closed' : prize != null ? `Won at auction ${prize}` : 'Not won yet'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 mt-3 text-sm">
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-ink-mute">Auctions</div>
                  <div className="num font-semibold">{a.recorded} / {terms.members}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-ink-mute">Paid so far</div>
                  <div className="num font-semibold">{formatRupee(a.paidSoFar)}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-ink-mute">Dividends</div>
                  <div className="num font-semibold text-emerald-700">{formatRupee(a.dividendsSoFar)}</div>
                </div>
              </div>
              <p className="text-xs mt-3 text-ink">{a.advice}</p>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
