/**
 * Society Saree Pending
 *
 * Per society, in SAREES (PPK, 2026-12-05: "report based on sarees by warp
 * given and delivered and balance"):
 *
 *   Warp given  = society's beams (metres) ÷ metres per saree (5.5)
 *   Delivered   = sarees on that society's DCs
 *   Balance     = warp given − delivered  (still to weave + deliver)
 *
 * Each society card lists its warp issues (batch / date) and its DCs, so
 * the balance can be checked line by line. The shift-log "woven" figure
 * (fn_society_saree_pending, migration 337) is shown as extra info.
 */
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { ExcelExportButton } from '@/app/components/excel-export-button';
import type { ExcelColumn } from '@/lib/xlsx';

export const metadata = { title: 'Society Saree Pending' };
export const dynamic = 'force-dynamic';

interface Row {
  jobwork_party_id: number; party_id: number | null; party_name: string | null; quality_code: string;
  saree_m: number | string; looms: string | null;
  woven_m: number | string; woven_sarees: number | string; delivered_sarees: number | string;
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
  const sb = supabase as any;

  const { data: qData } = await sb.from('fabric_quality').select('id, code, meter_per_pc').eq('fabric_type', 'sarees');
  const qs = (qData ?? []) as Array<{ id: number; code: string; meter_per_pc: number | string | null }>;
  const qIds = qs.map((q) => q.id);
  const mppByQ = new Map(qs.map((q) => [q.id, Number(q.meter_per_pc) > 0 ? Number(q.meter_per_pc) : 5.5]));

  const [{ data, error }, { data: beamData }, { data: dcData }] = await Promise.all([
    sb.rpc('fn_society_saree_pending'),
    qIds.length ? sb.from('jobwork_warp_beam')
      .select('id, jobwork_party_id, fabric_quality_id, batch_no, given_date, original_metres, total_metres')
      .in('fabric_quality_id', qIds).order('given_date').limit(2000) : Promise.resolve({ data: [] }),
    qIds.length ? sb.from('delivery_challan_item')
      .select('metres, fabric_quality_id, dc:dc_id!inner ( id, code, dc_date, party_id, status )')
      .in('fabric_quality_id', qIds).neq('dc.status', 'cancelled').limit(5000) : Promise.resolve({ data: [] }),
  ]);
  const rows = (data ?? []) as Row[];

  // Warp issues per society: one line per batch + date.
  interface Issue { batch: string; date: string; beams: number; metres: number; left: number; sarees: number }
  const issuesByJw = new Map<number, Map<string, Issue>>();
  for (const b of (beamData ?? []) as Array<{ jobwork_party_id: number; fabric_quality_id: number; batch_no: number | null; given_date: string; original_metres: number | string; total_metres: number | string }>) {
    const mpp = mppByQ.get(b.fabric_quality_id) ?? 5.5;
    const key = `${b.batch_no ?? '-'}|${b.given_date}`;
    const m = issuesByJw.get(b.jobwork_party_id) ?? new Map<string, Issue>();
    const it = m.get(key) ?? { batch: b.batch_no != null ? String(b.batch_no) : '—', date: b.given_date, beams: 0, metres: 0, left: 0, sarees: 0 };
    it.beams += 1; it.metres += Number(b.original_metres || 0); it.left += Number(b.total_metres || 0);
    it.sarees = it.metres / mpp;
    m.set(key, it); issuesByJw.set(b.jobwork_party_id, m);
  }
  // DCs per society (party id).
  interface Dc { code: string; date: string; sarees: number }
  const dcsByParty = new Map<number, Map<number, Dc>>();
  for (const r of (dcData ?? []) as Array<{ metres: number | string; dc: { id: number; code: string; dc_date: string; party_id: number; status: string } | null }>) {
    if (!r.dc || r.dc.status === 'cancelled') continue;
    const m = dcsByParty.get(r.dc.party_id) ?? new Map<number, Dc>();
    const d = m.get(r.dc.id) ?? { code: r.dc.code, date: r.dc.dc_date, sarees: 0 };
    d.sarees += Number(r.metres || 0);
    m.set(r.dc.id, d); dcsByParty.set(r.dc.party_id, m);
  }

  const cards = rows.map((r) => {
    const mpp = Number(r.saree_m) || 5.5;
    const givenSarees = Number(r.warp_given) / mpp;
    const delivered = Number(r.delivered_sarees);
    return {
      r, mpp, givenSarees, delivered, balance: givenSarees - delivered,
      issues: Array.from(issuesByJw.get(r.jobwork_party_id)?.values() ?? []).sort((a, b) => a.date.localeCompare(b.date)),
      dcs: Array.from((r.party_id != null ? dcsByParty.get(r.party_id) : undefined)?.values() ?? []).sort((a, b) => a.date.localeCompare(b.date)),
    };
  });
  const tot = cards.reduce((t, c) => ({ given: t.given + c.givenSarees, delivered: t.delivered + c.delivered, balance: t.balance + c.balance }),
    { given: 0, delivered: 0, balance: 0 });

  const exportColumns: ExcelColumn[] = [
    { key: 'society', label: 'Society', width: 50 },
    { key: 'warp_m', label: 'Warp given (m)', type: 'number', total: true },
    { key: 'given', label: 'Warp given (sarees)', type: 'number', total: true },
    { key: 'delivered', label: 'Delivered (sarees)', type: 'number', total: true },
    { key: 'balance', label: 'Balance (sarees)', type: 'number', total: true },
    { key: 'woven', label: 'Woven per shift log (sarees)', type: 'number', total: true },
  ];
  const exportRows = cards.map((c) => ({
    society: c.r.party_name ?? '', warp_m: Number(c.r.warp_given), given: Math.round(c.givenSarees),
    delivered: Math.round(c.delivered), balance: Math.round(c.balance), woven: Number(c.r.woven_sarees),
  }));

  return (
    <div>
      <PageHeader
        title="Society Saree Pending"
        subtitle="Per society, in sarees: warp given, sarees delivered, and the balance still to deliver."
        crumbs={[{ label: 'Reports', href: '/app/reports' }, { label: 'Society Saree Pending' }]}
        actions={cards.length > 0 ? (
          <ExcelExportButton filename="society-saree-pending" sheetName="Society sarees"
            title="Society Saree Pending" columns={exportColumns} rows={exportRows} />
        ) : undefined}
      />

      {error && <div className="card p-3 mb-4 text-err text-sm">Could not load: {error.message}</div>}

      <div className="grid grid-cols-3 gap-3 mb-4">
        <div className="card p-3"><div className="text-xs text-ink-mute">Warp given (all societies)</div><div className="text-lg font-semibold mt-1 num">{int(tot.given)} sarees</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Delivered</div><div className="text-lg font-semibold mt-1 num">{int(tot.delivered)} sarees</div></div>
        <div className="card p-3"><div className="text-xs text-ink-mute">Balance to deliver</div><div className="text-lg font-bold mt-1 num text-amber-700">{int(tot.balance)} sarees</div></div>
      </div>

      {cards.length === 0 ? (
        <div className="card p-6 text-center text-sm text-ink-mute">No society saree warp or deliveries yet.</div>
      ) : (
        <div className="space-y-5">
          {cards.map((c) => (
            <div key={`${c.r.jobwork_party_id}-${c.r.quality_code}`} className="card overflow-hidden">
              <div className="px-4 py-3 border-b border-line/40 bg-cloud/40">
                <div className="font-semibold">{c.r.party_name ?? `Society #${c.r.jobwork_party_id}`}</div>
                <div className="text-xs text-ink-mute">{c.r.quality_code} · {c.mpp} m per saree · looms: {c.r.looms ?? '—'}</div>
              </div>
              <div className="grid grid-cols-3 gap-3 p-4 border-b border-line/40">
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-ink-mute">Warp given</div>
                  <div className="text-xl font-bold num">{int(c.givenSarees)} sarees</div>
                  <div className="text-[11px] text-ink-mute num">{m1(Number(c.r.warp_given))} m</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-ink-mute">Delivered</div>
                  <div className="text-xl font-bold num">{int(c.delivered)} sarees</div>
                  <div className="text-[11px] text-ink-mute">{c.dcs.length} DC{c.dcs.length === 1 ? '' : 's'} · last {pretty(c.r.last_dc_date)}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-ink-mute">Balance to deliver</div>
                  <div className={`text-xl font-bold num ${c.balance >= 0 ? 'text-amber-700' : 'text-err'}`}>{int(c.balance)} sarees</div>
                  <div className="text-[11px] text-ink-mute num">≈ {m1(c.balance * c.mpp)} m</div>
                </div>
              </div>
              <div className="grid md:grid-cols-2 gap-0 md:divide-x divide-line/40">
                <div className="p-3">
                  <div className="text-xs font-semibold mb-1">Warp given</div>
                  <table className="w-full text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-ink-mute">
                      <tr><th className="text-left py-1">Date</th><th className="text-left py-1">Batch</th><th className="text-right py-1">Beams</th><th className="text-right py-1">Metres</th><th className="text-right py-1">Sarees</th></tr>
                    </thead>
                    <tbody className="divide-y divide-line/30">
                      {c.issues.map((i) => (
                        <tr key={`${i.batch}-${i.date}`}>
                          <td className="py-1">{pretty(i.date)}</td><td className="py-1">{i.batch}</td>
                          <td className="py-1 text-right num">{i.beams}</td><td className="py-1 text-right num">{m1(i.metres)}</td>
                          <td className="py-1 text-right num font-semibold">{int(i.sarees)}</td>
                        </tr>
                      ))}
                      {c.issues.length === 0 && <tr><td colSpan={5} className="py-2 text-ink-mute">No warp given.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="p-3">
                  <div className="text-xs font-semibold mb-1">Delivered</div>
                  <table className="w-full text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-ink-mute">
                      <tr><th className="text-left py-1">Date</th><th className="text-left py-1">DC</th><th className="text-right py-1">Sarees</th><th className="text-right py-1">Balance after</th></tr>
                    </thead>
                    <tbody className="divide-y divide-line/30">
                      {(() => {
                        let bal = c.givenSarees;
                        return c.dcs.map((d) => {
                          bal -= d.sarees;
                          return (
                            <tr key={d.code}>
                              <td className="py-1">{pretty(d.date)}</td><td className="py-1">{d.code}</td>
                              <td className="py-1 text-right num font-semibold">{int(d.sarees)}</td>
                              <td className={`py-1 text-right num ${bal >= 0 ? '' : 'text-err'}`}>{int(bal)}</td>
                            </tr>
                          );
                        });
                      })()}
                      {c.dcs.length === 0 && <tr><td colSpan={4} className="py-2 text-ink-mute">No deliveries yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="px-4 py-2 border-t border-line/40 text-[11px] text-ink-mute">
                Shift log: {int(Number(c.r.woven_sarees))} sarees woven on this society&apos;s looms (last entry {pretty(c.r.last_log_date)})
                · warp left on beams {m1(Number(c.r.warp_left))} m.
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="text-[11px] text-ink-mute mt-4">
        Warp given in sarees = beam metres ÷ metres per saree (Society Saree: 5.5 m). Balance = warp given − delivered, i.e. sarees still to be
        woven and delivered from the warp the society gave. Delivered = sarees on the society&apos;s DCs.
      </p>
    </div>
  );
}
