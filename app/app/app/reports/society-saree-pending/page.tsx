/**
 * Society Saree Pending
 *
 * Per society: sarees woven for it vs sarees delivered to it, so the
 * balance still waiting in the warehouse is visible (PPK, 2026-12-05:
 * "where can i see pending sarees for each society to be delivered?").
 *
 * fn_society_saree_pending (migration 337):
 *   woven     = shift-log real metres on looms whose mounted beam (Pavu
 *               Assign) belongs to that society ÷ metres per saree (5.5)
 *   delivered = sarees on that society's DCs
 *   warp left = that society's beams, after fabric receipts
 * Shift-log dates follow the folding day, so the figure is right over a
 * period, not to the exact day.
 */
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';

export const metadata = { title: 'Society Saree Pending' };
export const dynamic = 'force-dynamic';

interface Row {
  jobwork_party_id: number; party_id: number | null; party_name: string | null; quality_code: string;
  saree_m: number | string; looms: string | null;
  woven_m: number | string; woven_sarees: number | string; delivered_sarees: number | string; pending_sarees: number | string;
  last_dc_code: string | null; last_dc_date: string | null; last_log_date: string | null;
  warp_given: number | string; warp_left: number | string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function pretty(s: string | null): string {
  if (!s) return '—';
  const [y, m, d] = s.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''} ${y}`;
}
const int = (n: number): string => Math.round(n).toLocaleString('en-IN');
const m1 = (n: number): string => n.toLocaleString('en-IN', { maximumFractionDigits: 1 });

export default async function SocietySareePendingPage() {
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc('fn_society_saree_pending');
  const rows = (data ?? []) as Row[];

  const tot = rows.reduce((t, r) => ({
    woven: t.woven + Number(r.woven_sarees), delivered: t.delivered + Number(r.delivered_sarees),
    pending: t.pending + Number(r.pending_sarees), warpLeft: t.warpLeft + Number(r.warp_left),
  }), { woven: 0, delivered: 0, pending: 0, warpLeft: 0 });
  const anyNegative = rows.some((r) => Number(r.pending_sarees) < 0);

  return (
    <div>
      <PageHeader
        title="Society Saree Pending"
        subtitle="Sarees woven for each society against sarees delivered — what is still waiting to be delivered."
        crumbs={[{ label: 'Reports', href: '/app/reports' }, { label: 'Society Saree Pending' }]}
      />

      {error && <div className="card p-3 mb-4 text-err text-sm">Could not load: {error.message}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="card p-3"><div className="text-xs text-ink-mute">Woven (all societies)</div><div className="text-lg font-semibold mt-1 num">{int(tot.woven)} sarees</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Delivered</div><div className="text-lg font-semibold mt-1 num">{int(tot.delivered)} sarees</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Pending to deliver</div><div className={`text-lg font-bold mt-1 num ${tot.pending >= 0 ? 'text-amber-700' : 'text-err'}`}>{int(tot.pending)} sarees</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Warp left (all societies)</div><div className="text-lg font-semibold mt-1 num">{m1(tot.warpLeft)} m</div></div>
      </div>

      {rows.length === 0 ? (
        <div className="card p-6 text-center text-sm text-ink-mute">No society saree beams, production or deliveries yet.</div>
      ) : (
        <div className="space-y-4">
          {rows.map((r) => {
            const pending = Number(r.pending_sarees);
            const mpp = Number(r.saree_m) || 5.5;
            return (
              <div key={`${r.jobwork_party_id}-${r.quality_code}`} className="card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                  <div>
                    <div className="font-semibold">{r.party_name ?? `Society #${r.jobwork_party_id}`}</div>
                    <div className="text-xs text-ink-mute">{r.quality_code} · {mpp} m per saree · looms: {r.looms ?? '—'}</div>
                  </div>
                  <div className={`text-right ${pending >= 0 ? 'text-amber-700' : 'text-err'}`}>
                    <div className="text-[11px] uppercase tracking-wide">Pending to deliver</div>
                    <div className="text-2xl font-bold num">{int(pending)} sarees</div>
                    <div className="text-[11px] num">≈ {m1(pending * mpp)} m</div>
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <div>
                    <div className="text-[11px] text-ink-mute">Woven</div>
                    <div className="num font-semibold">{int(Number(r.woven_sarees))} sarees</div>
                    <div className="text-[11px] text-ink-mute num">{m1(Number(r.woven_m))} m · last log {pretty(r.last_log_date)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-mute">Delivered</div>
                    <div className="num font-semibold">{int(Number(r.delivered_sarees))} sarees</div>
                    <div className="text-[11px] text-ink-mute">last DC {r.last_dc_code ?? '—'} · {pretty(r.last_dc_date)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-mute">Warp given</div>
                    <div className="num font-semibold">{m1(Number(r.warp_given))} m</div>
                    <div className="text-[11px] text-ink-mute num">≈ {int(Number(r.warp_given) / mpp)} sarees</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-mute">Warp left</div>
                    <div className="num font-semibold">{m1(Number(r.warp_left))} m</div>
                    <div className="text-[11px] text-ink-mute num">≈ {int(Number(r.warp_left) / mpp)} sarees more</div>
                  </div>
                </div>
                {pending < 0 && (
                  <p className="mt-3 text-xs text-err">
                    More sarees delivered than woven on this society&apos;s looms. Check that each DC went to the right society, and
                    that the looms in <Link href="/app/pavu/assign" className="underline">Pavu Assign</Link> carry this society&apos;s beams.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] text-ink-mute mt-4">
        Woven = metres on looms carrying that society&apos;s beam (Pavu Assign) ÷ metres per saree. Delivered = sarees on that society&apos;s DCs.
        Shift-log dates follow the folding day, so the balance is right over a period rather than to the exact day.
        {anyNegative ? ' A negative balance means deliveries and loom beams do not match for that society.' : ''}
      </p>
    </div>
  );
}
