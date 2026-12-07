/**
 * Rentals register (migration 338) — every home and commercial rental with
 * its rent, maintenance, what is pending, next increment and agreement end.
 * Home rent is tracked here month by month (receipts); commercial rent is
 * billed on RN/ rental bills and its pending comes from those bills.
 */
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { Plus, Home, Store } from 'lucide-react';
import { formatRupee, formatDay, todayIST } from '@/lib/utils';

export const metadata = { title: 'Rentals' };
export const dynamic = 'force-dynamic';

interface StatusRow {
  property_id: number; name: string; kind: 'home' | 'commercial'; tenant_name: string | null; status: string;
  rent_amount: number | string; maintenance_amount: number | string;
  months_pending: number; amount_pending: number | string; oldest_pending: string | null;
  next_increment_date: string | null; next_rent: number | string | null; agreement_end: string | null;
}

export default async function RentalsPage() {
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc('fn_rental_status');
  const rows = (data ?? []) as StatusRow[];
  const today = todayIST();
  const in30 = (() => { const d = new Date(); d.setDate(d.getDate() + 30); return todayIST(d); })();
  const active = rows.filter((r) => r.status === 'active');
  const monthly = active.reduce((t, r) => t + Number(r.rent_amount) + Number(r.maintenance_amount), 0);
  const pending = active.reduce((t, r) => t + Number(r.amount_pending), 0);

  return (
    <div>
      <PageHeader
        title="Rentals"
        subtitle="All home and commercial rentals: rent, maintenance, dues, increments and agreements."
        actions={
          <div className="flex gap-2">
            <Link href="/app/reports/rental-income" className="btn-secondary">Rental income report</Link>
            <Link href="/app/rentals/new" className="btn-primary"><Plus className="w-4 h-4" /> Add rental</Link>
          </div>
        }
      />
      {error && <div className="card p-3 mb-4 text-err text-sm">Could not load: {error.message}</div>}

      <div className="grid grid-cols-3 gap-3 mb-4">
        <div className="card p-3"><div className="text-xs text-ink-mute">Active rentals</div><div className="text-lg font-semibold mt-1">{active.length}</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Monthly rent + maintenance</div><div className="text-lg font-semibold mt-1 num">{formatRupee(monthly)}</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Pending (overdue)</div><div className={`text-lg font-bold mt-1 num ${pending > 0 ? 'text-err' : 'text-emerald-700'}`}>{formatRupee(pending)}</div></div>
      </div>

      {rows.length === 0 ? (
        <div className="card p-6 text-center text-sm text-ink-mute">No rentals yet. <Link href="/app/rentals/new" className="text-indigo font-semibold">Add the first one →</Link></div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {rows.map((r) => {
            const incSoon = r.next_increment_date != null && r.next_increment_date <= in30;
            const endSoon = r.agreement_end != null && r.agreement_end <= in30;
            return (
              <Link key={r.property_id} href={`/app/rentals/${r.property_id}`} className={`card p-4 hover:ring-2 hover:ring-indigo/30 block ${r.status !== 'active' ? 'opacity-60' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-semibold">
                      {r.kind === 'home' ? <Home className="w-4 h-4 text-indigo" /> : <Store className="w-4 h-4 text-violet" />}
                      {r.name}
                      {r.status !== 'active' && <span className="text-[10px] rounded bg-slate-100 px-1.5 py-0.5">vacated</span>}
                    </div>
                    <div className="text-xs text-ink-mute mt-0.5">{r.tenant_name ?? 'Tenant not set'} · {r.kind === 'home' ? 'Home (no GST)' : 'Commercial (RN/ bill)'}</div>
                  </div>
                  <div className="text-right">
                    <div className="num font-bold">{formatRupee(Number(r.rent_amount))}</div>
                    {Number(r.maintenance_amount) > 0 && <div className="text-[11px] text-ink-mute num">+ maint {formatRupee(Number(r.maintenance_amount))}</div>}
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-ink-mute">Pending</div>
                    {r.months_pending > 0
                      ? <div className="font-semibold text-err num">{formatRupee(Number(r.amount_pending))} · {r.months_pending} mo</div>
                      : <div className="font-semibold text-emerald-700">All paid</div>}
                  </div>
                  <div>
                    <div className="text-ink-mute">Next increment</div>
                    <div className={`font-semibold ${incSoon ? 'text-amber-700' : ''}`}>
                      {formatDay(r.next_increment_date)}{r.next_increment_date != null && r.next_increment_date < today ? ' (due)' : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-mute">Agreement end</div>
                    <div className={`font-semibold ${endSoon ? 'text-amber-700' : ''}`}>{formatDay(r.agreement_end)}</div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
