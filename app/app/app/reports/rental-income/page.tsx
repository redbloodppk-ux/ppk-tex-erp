/**
 * Rental income report — month-wise for a financial year and year-wise
 * for all years, per rental.
 *  Home rentals: rent/maintenance due (fn_rental_months) vs received
 *    (rental_receipt, by the month it is FOR).
 *  Commercial rentals: RN/ rental bills of the linked party, split into
 *    rent (taxable), GST and maintenance (gst-0 line), with received/balance.
 * "Income" = rent + maintenance (GST is not income — it is paid to Govt).
 */
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { ExcelExportButton } from '@/app/components/excel-export-button';
import type { ExcelColumn } from '@/lib/xlsx';
import { formatRupee, formatDay, todayIST } from '@/lib/utils';

export const metadata = { title: 'Rental Income' };
export const dynamic = 'force-dynamic';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fyOf = (iso: string): number => { const y = Number(iso.slice(0, 4)); return Number(iso.slice(5, 7)) >= 4 ? y : y - 1; };
const fyLabel = (y: number): string => `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
const mLabel = (ym: string): string => `${MON[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** dueBy: date after which an unpaid amount is LATE (red); before it, grey.
 *  expected: a shop month not billed yet - shown, never counted in totals. */
interface Cell { due: number; received: number; gst: number; dueBy?: string; expected?: number }
const empty = (): Cell => ({ due: 0, received: 0, gst: 0 });

export default async function RentalIncomePage({ searchParams }: { searchParams: Promise<{ fy?: string }> }) {
  const sp = await searchParams;
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  const [{ data: props }, { data: months }, { data: receipts }] = await Promise.all([
    sb.from('rental_property').select('id, name, kind, party_id, start_date, rent_amount, maintenance_amount').order('kind').order('name'),
    sb.rpc('fn_rental_months'),
    sb.from('rental_receipt').select('property_id, for_month, receipt_date, kind, amount').in('kind', ['rent', 'maintenance']).limit(10000),
  ]);
  const properties = (props ?? []) as Array<{ id: number; name: string; kind: 'home' | 'commercial'; party_id: number | null; start_date: string; rent_amount: number; maintenance_amount: number }>;
  const { data: rateRows } = await sb.from('rental_rate_history').select('property_id, effective_from, rent_amount, maintenance_amount').order('effective_from');
  const rates = (rateRows ?? []) as Array<{ property_id: number; effective_from: string; rent_amount: number; maintenance_amount: number }>;
  // Rent (GST part) and maintenance (cash/exempt part) of a shop on a date.
  const rateAt = (pid: number, d: string): { rent: number; maint: number } => {
    const h = rates.filter((r) => r.property_id === pid && r.effective_from <= d).pop();
    const p = properties.find((x) => x.id === pid)!;
    return { rent: Number(h?.rent_amount ?? p.rent_amount), maint: Number(h?.maintenance_amount ?? p.maintenance_amount) };
  };
  const partyIds = properties.filter((p) => p.kind === 'commercial' && p.party_id).map((p) => p.party_id as number);
  const { data: invs } = partyIds.length
    ? await sb.from('invoice').select('id, party_id, invoice_date, total, amount_paid, balance, invoice_line ( taxable_amount, gst_rate_pct, cgst_amount, sgst_amount, igst_amount, total_amount )')
      .in('party_id', partyIds).like('invoice_no', 'RN/%').neq('status', 'cancelled').limit(5000)
    : { data: [] };

  // data[propertyId][YYYY-MM] = Cell
  const data = new Map<number, Map<string, Cell>>();
  const cell = (pid: number, ym: string): Cell => {
    let m = data.get(pid); if (!m) { m = new Map(); data.set(pid, m); }
    let c = m.get(ym); if (!c) { c = empty(); m.set(ym, c); }
    return c;
  };
  for (const r of (months ?? []) as Array<{ property_id: number; month: string; rent_due: number; maint_due: number; due_date: string }>) {
    const c = cell(Number(r.property_id), r.month.slice(0, 7));
    c.due += Number(r.rent_due) + Number(r.maint_due);
    if (r.due_date && (!c.dueBy || r.due_date > c.dueBy)) c.dueBy = r.due_date;
  }
  for (const r of (receipts ?? []) as Array<{ property_id: number; for_month: string | null; receipt_date: string; amount: number }>) {
    cell(Number(r.property_id), (r.for_month ?? r.receipt_date).slice(0, 7)).received += Number(r.amount);
  }
  // A party can rent several shops but gets ONE RN/ bill. Split each bill
  // between its shops: the GST rent part by each shop's rent, the exempt
  // (cash/maintenance) part by each shop's maintenance — as on the bill date.
  const shopsOfParty = new Map<number, typeof properties>();
  for (const p of properties) if (p.kind === 'commercial' && p.party_id) shopsOfParty.set(p.party_id, [...(shopsOfParty.get(p.party_id) ?? []), p]);
  const split = (amount: number, weights: Array<{ id: number; w: number }>): Array<{ id: number; v: number }> => {
    const tot = weights.reduce((t, x) => t + x.w, 0);
    if (weights.length === 0) return [];
    if (tot <= 0) return [{ id: weights[0]!.id, v: amount }];
    return weights.map((x) => ({ id: x.id, v: (amount * x.w) / tot }));
  };
  for (const inv of (invs ?? []) as Array<{ party_id: number; invoice_date: string; total: number; amount_paid: number; invoice_line: Array<{ taxable_amount: number; gst_rate_pct: number; cgst_amount: number; sgst_amount: number; igst_amount: number; total_amount: number }> }>) {
    const all = shopsOfParty.get(inv.party_id); if (!all?.length) continue;
    const shops = all.filter((p) => p.start_date <= inv.invoice_date);
    const use = shops.length ? shops : [all[0]!];
    let rentPart = 0, exemptPart = 0, gst = 0;
    for (const l of inv.invoice_line ?? []) {
      if (Number(l.gst_rate_pct) > 0) rentPart += Number(l.taxable_amount); else exemptPart += Number(l.taxable_amount);
      gst += Number(l.cgst_amount) + Number(l.sgst_amount) + Number(l.igst_amount);
    }
    const total = Number(inv.total) || rentPart + exemptPart + gst;
    const paidShare = total > 0 ? Number(inv.amount_paid) / total : 0;
    const ym = inv.invoice_date.slice(0, 7);
    const w = use.map((p) => ({ id: p.id, ...rateAt(p.id, inv.invoice_date) }));
    const rentSplit = split(rentPart, w.map((x) => ({ id: x.id, w: x.rent })));
    const gstSplit = split(gst, w.map((x) => ({ id: x.id, w: x.rent })));
    const exSplit = split(exemptPart, w.map((x) => ({ id: x.id, w: x.maint })));
    for (const x of w) {
      const inc = (rentSplit.find((r) => r.id === x.id)?.v ?? 0) + (exSplit.find((r) => r.id === x.id)?.v ?? 0);
      const c = cell(x.id, ym);
      // An RN/ bill is late 10 days after its date (same rule as Rentals).
      const late = new Date(`${inv.invoice_date}T00:00:00Z`); late.setUTCDate(late.getUTCDate() + 10);
      const lateIso = late.toISOString().slice(0, 10);
      if (!c.dueBy || lateIso > c.dueBy) c.dueBy = lateIso;
      c.due += inc; c.gst += gstSplit.find((r) => r.id === x.id)?.v ?? 0; c.received += inc * paidShare; // net of GST, pro-rata
      // Cash part not on this bill (e.g. Apr-Sep 2026 bills carried only the
      // GST rent): still due; it is received through rental_receipt entries.
      const unbilled = x.maint - (exSplit.find((r) => r.id === x.id)?.v ?? 0);
      if (unbilled > 0.5) c.due += unbilled;
    }
  }

  // Before a party's first RN/ bill (bills start Apr 2026) shop rent was not
  // billed in the app: count what was due from each shop's start date, month
  // by month (first due one month after the start), at the rate of that month.
  const today = todayIST();
  const firstBill = new Map<number, string>();
  for (const inv of (invs ?? []) as Array<{ party_id: number; invoice_date: string }>) {
    const ym = inv.invoice_date.slice(0, 7);
    if (!firstBill.has(inv.party_id) || ym < firstBill.get(inv.party_id)!) firstBill.set(inv.party_id, ym);
  }
  // Past tenants of a shop (rental_tenancy): their months were due at their rent.
  const { data: tenRows } = await sb.from('rental_tenancy').select('property_id, start_date, end_date, rent_amount, maintenance_amount');
  for (const t of (tenRows ?? []) as Array<{ property_id: number; start_date: string; end_date: string; rent_amount: number; maintenance_amount: number }>) {
    const p = properties.find((x) => x.id === t.property_id);
    if (!p || p.kind !== 'commercial') continue;
    // Shop rows are labelled by the month the rent is FOR (shops pay in arrears).
    const dd = Number(t.start_date.slice(8, 10));
    const d = new Date(`${t.start_date.slice(0, 7)}-01T00:00:00Z`);
    for (;;) {
      const ym = d.toISOString().slice(0, 7);
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      const periodStart = `${ym}-${String(Math.min(dd, last)).padStart(2, '0')}`;
      if (periodStart > t.end_date || ym > today.slice(0, 7)) break;
      cell(p.id, ym).due += Number(t.rent_amount) + Number(t.maintenance_amount);
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
  }
  for (const p of properties) {
    if (p.kind !== 'commercial' || !p.party_id) continue;
    const stop = firstBill.get(p.party_id) ?? '9999-12';
    // Months the rent is FOR, from the start month up to the month before the
    // first RN/ bill (a part first month uses the rate dated on the start day).
    const d = new Date(`${p.start_date.slice(0, 7)}-01T00:00:00Z`);
    for (;;) {
      const ym = d.toISOString().slice(0, 7);
      if (ym >= stop || ym > today.slice(0, 7)) break;
      const on = `${ym}-01` < p.start_date ? p.start_date : `${ym}-01`;
      const r = rateAt(p.id, on);
      cell(p.id, ym).due += r.rent + r.maint;
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
  }
  // Months from the first RN/ bill up to this month with no bill yet for the
  // party (e.g. December before the 31-Dec bill): show what will be billed.
  const billedYms = new Map<number, Set<string>>();
  for (const inv of (invs ?? []) as Array<{ party_id: number; invoice_date: string }>) {
    const set = billedYms.get(inv.party_id) ?? new Set<string>(); set.add(inv.invoice_date.slice(0, 7)); billedYms.set(inv.party_id, set);
  }
  for (const p of properties) {
    if (p.kind !== 'commercial' || !p.party_id) continue;
    const first = firstBill.get(p.party_id); if (!first) continue;
    const d = new Date(`${first}-01T00:00:00Z`);
    for (;;) {
      const ym = d.toISOString().slice(0, 7);
      if (ym > today.slice(0, 7)) break;
      if (!billedYms.get(p.party_id)?.has(ym) && `${ym}-01` >= p.start_date.slice(0, 7) + '-01') {
        const r = rateAt(p.id, `${ym}-01`);
        if (r.rent + r.maint > 0) cell(p.id, ym).expected = r.rent + r.maint;
      }
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
  }
  const allYms = [...new Set([...data.values()].flatMap((m) => [...m.keys()]))].sort();
  const fys = [...new Set(allYms.map((ym) => fyOf(`${ym}-01`)))].sort((a, b) => b - a);
  const curFy = fyOf(today);
  const fy = sp.fy ? Number(sp.fy) : (fys.includes(curFy) ? curFy : fys[0] ?? curFy);
  const fyMonths = Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(fy, 3 + i, 1)); return d.toISOString().slice(0, 7); })
    .filter((ym) => ym <= today.slice(0, 7));

  const sum = (pid: number, yms: string[]): Cell => yms.reduce((t, ym) => { const c = data.get(pid)?.get(ym); if (c) { t.due += c.due; t.received += c.received; t.gst += c.gst; } return t; }, empty());
  const r0 = (n: number): number => Math.round(n);

  // Excel: monthly rows for the FY
  const cols: ExcelColumn[] = [
    { key: 'month', label: 'Month', width: 12 },
    ...properties.flatMap((p) => [
      { key: `d${p.id}`, label: `${p.name} — due`, type: 'rupee' as const, total: true },
      { key: `r${p.id}`, label: `${p.name} — received`, type: 'rupee' as const, total: true },
    ]),
    { key: 'due', label: 'Total due', type: 'rupee', total: true },
    { key: 'rec', label: 'Total received', type: 'rupee', total: true },
    { key: 'gst', label: 'GST billed', type: 'rupee', total: true },
  ];
  const xRows = fyMonths.map((ym) => {
    const row: Record<string, string | number> = { month: mLabel(ym) };
    let d = 0, r = 0, g = 0;
    for (const p of properties) { const c = sum(p.id, [ym]); row[`d${p.id}`] = r0(c.due); row[`r${p.id}`] = r0(c.received); d += c.due; r += c.received; g += c.gst; }
    row.due = r0(d); row.rec = r0(r); row.gst = r0(g);
    return row;
  });

  const fyTot = properties.map((p) => ({ p, c: sum(p.id, fyMonths) }));
  const grand = fyTot.reduce((t, x) => ({ due: t.due + x.c.due, received: t.received + x.c.received, gst: t.gst + x.c.gst }), empty());

  return (
    <div>
      <PageHeader
        title="Rental Income"
        subtitle="Rent + maintenance due and received, month-wise and year-wise, for every rental. GST is shown separately (it is not income)."
        crumbs={[{ label: 'Reports', href: '/app/reports' }, { label: 'Rental Income' }]}
        actions={<ExcelExportButton filename={`rental-income-${fyLabel(fy)}`} sheetName={`FY ${fyLabel(fy)}`} title={`Rental Income FY ${fyLabel(fy)}`} columns={cols} rows={xRows} />}
      />

      <div className="flex flex-wrap gap-2 mb-4 items-center">
        <span className="text-xs text-ink-mute">Financial year:</span>
        {(fys.length ? fys : [curFy]).map((y) => (
          <Link key={y} href={`/app/reports/rental-income?fy=${y}`} className={y === fy ? 'btn-primary !py-1 !px-3 text-xs' : 'btn-secondary !py-1 !px-3 text-xs'}>FY {fyLabel(y)}</Link>
        ))}
        <Link href="/app/rentals" className="ml-auto text-sm text-brand-700 hover:underline">Rentals →</Link>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div className="card p-3"><div className="text-[11px] text-ink-mute">FY {fyLabel(fy)} due</div><div className="num font-semibold">{formatRupee(grand.due)}</div></div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Received</div><div className="num font-semibold text-ok">{formatRupee(grand.received)}</div></div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Balance</div><div className={`num font-semibold ${grand.due - grand.received > 1 ? 'text-err' : ''}`}>{formatRupee(grand.due - grand.received)}</div></div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">GST billed (commercial)</div><div className="num font-semibold">{formatRupee(grand.gst)}</div></div>
      </div>

      <div className="card overflow-x-auto mb-4">
        <div className="px-4 py-2 border-b border-line text-sm font-semibold">Month-wise · FY {fyLabel(fy)} (received / due)</div>
        <table className="w-full text-sm">
          <thead className="text-[11px] text-ink-mute"><tr>
            <th className="text-left px-3 py-2">Month</th>
            {properties.map((p) => <th key={p.id} className="text-right px-3">{p.name}</th>)}
            <th className="text-right px-3">Total received</th><th className="text-right px-3">Total due</th>
          </tr></thead>
          <tbody>
            {fyMonths.map((ym) => {
              let d = 0, r = 0;
              return (
                <tr key={ym} className="border-t border-line/60">
                  <td className="px-3 py-1.5">{mLabel(ym)}</td>
                  {properties.map((p) => {
                    const c = sum(p.id, [ym]); d += c.due; r += c.received;
                    const short = c.due - c.received > 1;
                    const notYet = short && !!c.dueBy && c.dueBy >= today;
                    const exp = data.get(p.id)?.get(ym)?.expected;
                    if (c.due === 0 && c.received === 0 && exp) {
                      return <td key={p.id} className="px-3 text-right text-ink-mute"><div className="text-[11px]">not billed yet</div><div className="num text-[11px]">{formatRupee(exp)}</div></td>;
                    }
                    return <td key={p.id} className={`px-3 text-right num ${short ? (notYet ? 'text-ink-mute' : 'text-err') : ''}`}>{c.due === 0 && c.received === 0 ? '—' : <>{formatRupee(c.received)}<span className="text-ink-mute text-[11px]"> / {formatRupee(c.due)}</span>{notYet && <div className="text-[10px] text-ink-mute">due {formatDay(c.dueBy!)}</div>}</>}</td>;
                  })}
                  <td className="px-3 text-right num font-medium">{formatRupee(r)}</td>
                  <td className="px-3 text-right num text-ink-mute">{formatRupee(d)}</td>
                </tr>
              );
            })}
            <tr className="border-t-2 border-line font-semibold">
              <td className="px-3 py-2">Total</td>
              {fyTot.map(({ p, c }) => <td key={p.id} className="px-3 text-right num">{formatRupee(c.received)}<span className="text-ink-mute text-[11px] font-normal"> / {formatRupee(c.due)}</span></td>)}
              <td className="px-3 text-right num">{formatRupee(grand.received)}</td>
              <td className="px-3 text-right num text-ink-mute">{formatRupee(grand.due)}</td>
            </tr>
          </tbody>
        </table>
        <p className="px-4 py-2 text-[11px] text-ink-mute">Red = late (not fully received after its due date). Grey = not due yet or not billed yet. Commercial amounts are rent + maintenance from RN/ bills (without GST).</p>
      </div>

      <div className="card overflow-x-auto">
        <div className="px-4 py-2 border-b border-line text-sm font-semibold">Year-wise (all years)</div>
        <table className="w-full text-sm">
          <thead className="text-[11px] text-ink-mute"><tr>
            <th className="text-left px-3 py-2">Rental</th>
            {[...fys].reverse().map((y) => <th key={y} className="text-right px-3">FY {fyLabel(y)}</th>)}
          </tr></thead>
          <tbody>
            {properties.map((p) => (
              <tr key={p.id} className="border-t border-line/60">
                <td className="px-3 py-1.5"><Link href={`/app/rentals/${p.id}`} className="text-brand-700 hover:underline">{p.name}</Link> <span className="text-[11px] text-ink-mute">{p.kind === 'home' ? 'Home' : 'Commercial'}</span></td>
                {[...fys].reverse().map((y) => {
                  const c = sum(p.id, allYms.filter((ym) => fyOf(`${ym}-01`) === y));
                  return <td key={y} className="px-3 text-right num">{c.due === 0 && c.received === 0 ? '—' : <>{formatRupee(c.received)}<span className="text-ink-mute text-[11px]"> / {formatRupee(c.due)}</span></>}</td>;
                })}
              </tr>
            ))}
            <tr className="border-t-2 border-line font-semibold">
              <td className="px-3 py-2">Total received</td>
              {[...fys].reverse().map((y) => {
                const yms = allYms.filter((ym) => fyOf(`${ym}-01`) === y);
                return <td key={y} className="px-3 text-right num">{formatRupee(properties.reduce((t, p) => t + sum(p.id, yms).received, 0))}</td>;
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
