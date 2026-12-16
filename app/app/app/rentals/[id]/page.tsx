/**
 * One rental: month-by-month dues (home) or RN/ bills (commercial),
 * payments received, rate history and the increment action.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { formatRupee, formatDay, todayIST } from '@/lib/utils';
import { ReceiveForm, DeleteReceipt, ApplyIncrement } from './rental-actions';
import { ChangeTenant } from './change-tenant';

export const metadata = { title: 'Rental' };
export const dynamic = 'force-dynamic';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (iso: string): string => `${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const KIND: Record<string, string> = { rent: 'Rent', maintenance: 'Maintenance', eb: 'EB', advance: 'Advance', other: 'Other' };

export default async function RentalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: idStr } = await params;
  const id = Number(idStr);
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  const [{ data: p }, { data: status }, { data: receipts }, { data: history }, { data: bankRows }] = await Promise.all([
    sb.from('rental_property').select('*').eq('id', id).maybeSingle(),
    sb.rpc('fn_rental_status'),
    sb.from('rental_receipt').select('id, receipt_date, for_month, kind, amount, mode, notes, dest:dest_ledger_id ( name ), be:bank_entry_id ( entry_no )').eq('property_id', id).order('receipt_date', { ascending: false }).limit(500),
    sb.from('rental_rate_history').select('effective_from, rent_amount, maintenance_amount, notes').eq('property_id', id).order('effective_from', { ascending: false }),
    sb.from('ledger').select('id, name, type:type_id!inner ( name )').eq('type.name', 'BANK').order('name'),
  ]);
  const banks = ((bankRows ?? []) as Array<{ id: number; name: string }>).map((b) => ({ id: b.id, name: b.name }));
  const [{ data: tenancyRows }, { data: partyRows }] = await Promise.all([
    sb.from('rental_tenancy').select('id, tenant_name, tenant_phone, start_date, end_date, rent_amount, maintenance_amount, deposit_amount, deposit_returned, notes, refund:refund_ledger_id ( name )').eq('property_id', id).order('start_date', { ascending: false }),
    sb.from('party').select('id, name').eq('status', 'active').order('name').limit(2000),
  ]);
  const tenancies = (tenancyRows ?? []) as Array<{ id: number; tenant_name: string | null; tenant_phone: string | null; start_date: string; end_date: string; rent_amount: number; maintenance_amount: number; deposit_amount: number; deposit_returned: number; notes: string | null; refund: { name: string } | null }>;
  if (!p) notFound();
  const st = ((status ?? []) as Array<Record<string, unknown>>).find((r) => Number(r.property_id) === id) ?? {};
  const isHome = p.kind === 'home';
  const today = todayIST();

  let months: Array<{ month: string; rent_due: number; maint_due: number; rent_paid: number; maint_paid: number; due_date: string }> = [];
  let bills: Array<{ id: number; invoice_no: string; invoice_date: string; total: number; amount_paid: number; balance: number }> = [];
  let partyPays: Array<{ id: number; payment_no: string; payment_date: string; amount: number; ledger: { name: string } | null; alloc: Array<{ amount: number; invoice: { invoice_no: string } | null }> | null }> = [];
  if (isHome) {
    const { data } = await sb.rpc('fn_rental_months', { p_property: id });
    months = ((data ?? []) as typeof months).map((m) => ({ ...m, rent_due: Number(m.rent_due), maint_due: Number(m.maint_due), rent_paid: Number(m.rent_paid), maint_paid: Number(m.maint_paid) }))
      .sort((a, b) => (a.month < b.month ? 1 : -1));
  } else if (p.party_id) {
    const { data } = await sb.from('invoice').select('id, invoice_no, invoice_date, total, amount_paid, balance')
      .eq('party_id', p.party_id).like('invoice_no', 'RN/%').neq('status', 'cancelled').order('invoice_date', { ascending: false }).limit(200);
    bills = (data ?? []) as typeof bills;
    // Money received from this party on the Payments page (against RN/ bills
    // or not yet allocated). Shared by all shops of the party.
    const { data: payRows } = await sb.from('payment')
      .select('id, payment_no, payment_date, amount, ledger:mode_ledger_id ( name ), alloc:payment_allocation ( amount, invoice:invoice_id ( invoice_no ) )')
      .eq('party_id', p.party_id).eq('direction', 'in').eq('status', 'active')
      .gte('payment_date', p.start_date).order('payment_date', { ascending: false }).limit(200);
    partyPays = (payRows ?? []) as typeof partyPays;
  }
  const rcpts = (receipts ?? []) as Array<{ id: number; receipt_date: string; for_month: string | null; kind: string; amount: number; mode: string | null; notes: string | null; dest: { name: string } | null; be: { entry_no: string } | null }>;
  const hist = (history ?? []) as Array<{ effective_from: string; rent_amount: number; maintenance_amount: number; notes: string | null }>;
  const oldestUnpaid = [...months].reverse().find((m) => m.rent_paid + m.maint_paid < m.rent_due + m.maint_due);
  const defaultMonth = (oldestUnpaid?.month ?? today).slice(0, 7);
  // % increments apply to rent AND maintenance, rounded up to the next Rs 100.
  const pctUp = (v: number): number => Math.ceil((v * (1 + Number(p.increment_value) / 100)) / 100) * 100;
  const suggestedMaint = p.increment_type === 'pct' && p.increment_value != null ? pctUp(Number(p.maintenance_amount)) : null;
  let siblings: Array<{ id: number; name: string }> = [];
  if (!isHome && p.party_id) {
    const { data } = await sb.from('rental_property').select('id, name').eq('party_id', p.party_id).neq('id', id).order('id');
    siblings = (data ?? []) as typeof siblings;
  }
  const paidIn = (s0: string, e0: string): number => rcpts
    .filter((r) => (r.kind === 'rent' || r.kind === 'maintenance') && r.for_month && r.for_month > s0.slice(0, 7) + '-01' && r.for_month <= e0)
    .reduce((t, r) => t + Number(r.amount), 0);
  const totalReceived = rcpts.filter((r) => r.kind === 'rent' || r.kind === 'maintenance').reduce((t, r) => t + Number(r.amount), 0);

  return (
    <div>
      <PageHeader
        title={p.name}
        subtitle={`${isHome ? 'Home rental' : 'Commercial rental'}${p.tenant_name ? ` · ${p.tenant_name}` : ''}${p.tenant_phone ? ` · ${p.tenant_phone}` : ''}${p.status !== 'active' ? ' · VACATED' : ''}`}
        crumbs={[{ label: 'Rentals', href: '/app/rentals' }, { label: p.name }]}
        actions={<Link href={`/app/rentals/${id}/edit`} className="btn-secondary"><Pencil className="w-4 h-4" /> Edit</Link>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Rent / month</div><div className="num font-semibold">{formatRupee(p.rent_amount)}</div>{Number(p.maintenance_amount) > 0 && <div className="text-[11px] text-ink-mute">+ maint {formatRupee(p.maintenance_amount)}</div>}</div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Pending</div><div className={`num font-semibold ${Number(st.amount_pending ?? 0) > 0 ? 'text-err' : 'text-ok'}`}>{formatRupee(Number(st.amount_pending ?? 0))}</div><div className="text-[11px] text-ink-mute">{Number(st.months_pending ?? 0)} {isHome ? 'month(s)' : 'bill(s)'}</div></div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Next increment</div><div className="font-semibold">{formatDay(st.next_increment_date as string | null)}</div><div className="text-[11px] text-ink-mute">every {p.increment_every_years} yrs{p.increment_value != null ? ` · ${p.increment_type === 'pct' ? `${Number(p.increment_value)}%` : `+${formatRupee(p.increment_value)}`}` : ''}{st.next_rent ? ` → ${formatRupee(Number(st.next_rent))}${suggestedMaint ? ` + ${formatRupee(suggestedMaint)}` : ''}` : ''}</div></div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Advance / deposit</div><div className="num font-semibold">{formatRupee(p.deposit_amount)}</div><div className="text-[11px] text-ink-mute">{formatDay(p.deposit_date)}</div></div>
        <div className="card p-3"><div className="text-[11px] text-ink-mute">Started · Agreement end</div><div className="font-semibold">{formatDay(p.start_date)}</div><div className="text-[11px] text-ink-mute">{isHome ? `due on day ${Number(String(p.start_date).slice(8, 10))} · ` : ''}{p.agreement_end ? `ends ${formatDay(p.agreement_end)}` : 'no end date'}{p.eb_service_no ? ` · EB ${p.eb_service_no}` : ''}</div></div>
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-4">
          {isHome ? (
            <div className="card overflow-x-auto">
              <div className="px-4 py-2 border-b border-line text-sm font-semibold">Month-by-month dues</div>
              <table className="w-full text-sm">
                <thead className="text-[11px] text-ink-mute"><tr>
                  <th className="text-left px-3 py-2">Month</th><th className="text-right px-3">Rent due</th><th className="text-right px-3">Paid</th>
                  {Number(p.maintenance_amount) > 0 && <><th className="text-right px-3">Maint due</th><th className="text-right px-3">Paid</th></>}
                  <th className="text-right px-3">Balance</th><th className="text-left px-3">Due by</th>
                </tr></thead>
                <tbody>
                  {months.map((m) => {
                    const bal = m.rent_due + m.maint_due - m.rent_paid - m.maint_paid;
                    const overdue = bal > 0 && m.due_date < today;
                    return (
                      <tr key={m.month} className="border-t border-line/60">
                        <td className="px-3 py-1.5">{monthLabel(m.month)}</td>
                        <td className="px-3 text-right num">{formatRupee(m.rent_due)}</td>
                        <td className="px-3 text-right num">{formatRupee(m.rent_paid)}</td>
                        {Number(p.maintenance_amount) > 0 && <><td className="px-3 text-right num">{formatRupee(m.maint_due)}</td><td className="px-3 text-right num">{formatRupee(m.maint_paid)}</td></>}
                        <td className={`px-3 text-right num font-medium ${bal > 0 ? (overdue ? 'text-err' : 'text-warn') : 'text-ok'}`}>{bal > 0 ? formatRupee(bal) : bal < 0 ? `+${formatRupee(-bal)}` : 'Paid'}</td>
                        <td className="px-3 text-xs text-ink-mute">{formatDay(m.due_date)}</td>
                      </tr>
                    );
                  })}
                  {months.length === 0 && <tr><td colSpan={7} className="px-3 py-4 text-ink-mute">No months yet.</td></tr>}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="card overflow-x-auto">
              <div className="px-4 py-2 border-b border-line text-sm font-semibold">Rental bills (RN/)</div>
              <table className="w-full text-sm">
                <thead className="text-[11px] text-ink-mute"><tr><th className="text-left px-3 py-2">Bill</th><th className="text-left px-3">Date</th><th className="text-right px-3">Total</th><th className="text-right px-3">Received</th><th className="text-right px-3">Balance</th></tr></thead>
                <tbody>
                  {bills.map((b) => (
                    <tr key={b.id} className="border-t border-line/60">
                      <td className="px-3 py-1.5"><Link className="text-brand-700 hover:underline" href={`/app/invoices/${b.id}`}>{b.invoice_no}</Link></td>
                      <td className="px-3">{formatDay(b.invoice_date)}</td>
                      <td className="px-3 text-right num">{formatRupee(b.total)}</td>
                      <td className="px-3 text-right num">{formatRupee(b.amount_paid)}</td>
                      <td className={`px-3 text-right num ${Number(b.balance) > 0 ? 'text-err' : 'text-ok'}`}>{Number(b.balance) > 0 ? formatRupee(b.balance) : 'Paid'}</td>
                    </tr>
                  ))}
                  {bills.length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-ink-mute">{p.party_id ? 'No RN/ bills for this party yet.' : 'Link a party (Edit) to see its RN/ bills.'}</td></tr>}
                </tbody>
              </table>
              <p className="px-4 py-2 text-[11px] text-ink-mute">
                Commercial rent is billed from Invoices → Rental bill, and received through Payments.
                {siblings.length > 0 && <> These bills cover all shops of this party (also {siblings.map((x, i) => <span key={x.id}>{i > 0 ? ', ' : ''}<Link className="text-brand-700 hover:underline" href={`/app/rentals/${x.id}`}>{x.name}</Link></span>)}); the pending amount is shown on the first shop.</>}
              </p>
            </div>
          )}

          {!isHome && p.party_id && (
            <div className="card overflow-x-auto">
              <div className="px-4 py-2 border-b border-line text-sm font-semibold">Payments received (Payments page)</div>
              <table className="w-full text-sm">
                <thead className="text-[11px] text-ink-mute"><tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-3">Payment</th><th className="text-right px-3">Amount</th><th className="text-left px-3">Into</th><th className="text-left px-3">Against bill</th></tr></thead>
                <tbody>
                  {partyPays.map((r) => {
                    const used = (r.alloc ?? []).reduce((t, a) => t + Number(a.amount), 0);
                    const extra = Number(r.amount) - used;
                    return (
                      <tr key={r.id} className="border-t border-line/60">
                        <td className="px-3 py-1.5">{formatDay(r.payment_date)}</td>
                        <td className="px-3">{r.payment_no}</td>
                        <td className="px-3 text-right num">{formatRupee(r.amount)}</td>
                        <td className="px-3">{r.ledger?.name === 'CASH' ? 'Cash' : r.ledger?.name ?? ''}</td>
                        <td className="px-3 text-xs">
                          {(r.alloc ?? []).map((a) => `${a.invoice?.invoice_no ?? ''} ${formatRupee(a.amount)}`).join(', ')}
                          {extra > 0.5 && <span className="text-ink-mute">{(r.alloc ?? []).length ? ' + ' : ''}{formatRupee(extra)} not against a bill (cash part / water)</span>}
                        </td>
                      </tr>
                    );
                  })}
                  {partyPays.length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-ink-mute">No payments from this party on the Payments page yet.</td></tr>}
                </tbody>
              </table>
              {siblings.length > 0 && <p className="px-4 py-2 text-[11px] text-ink-mute">Same list on every shop of this party — one payment covers all its shops.</p>}
            </div>
          )}

          <div className="card overflow-x-auto">
            <div className="px-4 py-2 border-b border-line text-sm font-semibold flex justify-between"><span>{isHome ? 'Payments received' : 'Earlier payments (notebook / before the app)'}</span><span className="num text-ink-mute">Rent + maint: {formatRupee(totalReceived)}</span></div>
            <table className="w-full text-sm">
              <thead className="text-[11px] text-ink-mute"><tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-3">For</th><th className="text-left px-3">Month</th><th className="text-right px-3">Amount</th><th className="text-left px-3">Mode</th><th className="text-left px-3">Notes</th><th /></tr></thead>
              <tbody>
                {rcpts.map((r) => (
                  <tr key={r.id} className="border-t border-line/60">
                    <td className="px-3 py-1.5">{formatDay(r.receipt_date)}</td>
                    <td className="px-3">{KIND[r.kind] ?? r.kind}</td>
                    <td className="px-3">{r.for_month ? monthLabel(r.for_month) : '—'}</td>
                    <td className="px-3 text-right num">{formatRupee(r.amount)}</td>
                    <td className="px-3">{r.mode ?? ''}{r.dest?.name && r.dest.name !== 'CASH' ? <div className="text-[10px] text-ink-mute">{r.dest.name}</div> : null}{r.be?.entry_no ? <div className="text-[10px] text-ink-mute">{r.be.entry_no}</div> : null}</td>
                    <td className="px-3 text-xs text-ink-mute">{r.notes ?? ''}</td>
                    <td className="px-3"><DeleteReceipt id={r.id} /></td>
                  </tr>
                ))}
                {rcpts.length === 0 && <tr><td colSpan={7} className="px-3 py-4 text-ink-mute">No payments recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-4">
          <ChangeTenant propertyId={id} isHome={isHome} isActive={p.status === 'active'}
            current={{ tenant: p.tenant_name, deposit: Number(p.deposit_amount), rent: Number(p.rent_amount), maint: Number(p.maintenance_amount), partyId: p.party_id }}
            pending={Number(st.amount_pending ?? 0)} parties={(partyRows ?? []) as Array<{ id: number; name: string }>} banks={banks} />
          {isHome ? (
            <ReceiveForm propertyId={id} defaultMonth={defaultMonth} rent={Number(p.rent_amount)} maint={Number(p.maintenance_amount)} banks={banks} />
          ) : (
            <div className="card p-4 text-sm">
              <div className="font-semibold mb-1">Receiving shop rent</div>
              <p className="text-xs text-ink-mute mb-2">Shop rent is received against the RN/ rental bill, so the bill shows as paid and the bank/cash is updated.</p>
              <Link href="/app/payments" className="btn-secondary">Go to Payments → Receive</Link>
            </div>
          )}
          <ApplyIncrement propertyId={id} currentRent={Number(p.rent_amount)} currentMaint={Number(p.maintenance_amount)}
            suggestedRent={st.next_rent != null ? Number(st.next_rent) : null} suggestedMaint={suggestedMaint} suggestedDate={(st.next_increment_date as string | null) ?? null}
            startDate={p.start_date} hasHistory={hist.length > 0} />
          <div className="card p-4">
            <div className="text-sm font-semibold mb-2">Rent history</div>
            <ul className="text-sm space-y-1">
              {hist.map((h) => (
                <li key={h.effective_from} className="flex justify-between"><span>from {formatDay(h.effective_from)}</span><span className="num">{formatRupee(h.rent_amount)}{Number(h.maintenance_amount) > 0 ? ` + ${formatRupee(h.maintenance_amount)}` : ''}</span></li>
              ))}
              <li className="flex justify-between text-ink-mute"><span>from {formatDay(p.start_date)} (start)</span><span className="num">{hist.length ? 'see first rate' : formatRupee(p.rent_amount)}</span></li>
            </ul>
          </div>
          <div className="card p-4">
            <div className="text-sm font-semibold mb-2">Tenants</div>
            <ul className="text-sm space-y-2">
              <li className={p.status === 'active' ? '' : 'text-ink-mute'}>
                <div className="flex justify-between"><span className="font-medium">{p.status === 'active' ? (p.tenant_name || 'Current tenant') : 'Vacant'}</span><span className="text-[11px] text-ok">{p.status === 'active' ? 'current' : ''}</span></div>
                {p.status === 'active' && <div className="text-[11px] text-ink-mute">from {formatDay(p.start_date)} · advance {formatRupee(p.deposit_amount)}{p.tenant_phone ? ` · ${p.tenant_phone}` : ''}</div>}
                {p.status !== 'active' && <div className="text-[11px]">since {formatDay(p.agreement_end)}</div>}
              </li>
              {tenancies.map((t) => (
                <li key={t.id} className="border-t border-line/60 pt-2">
                  <div className="flex justify-between"><span>{t.tenant_name || 'Tenant'}</span><span className="text-[11px] text-ink-mute">{formatDay(t.start_date)} – {formatDay(t.end_date)}</span></div>
                  <div className="text-[11px] text-ink-mute">
                    rent {formatRupee(t.rent_amount)}{isHome ? ` · paid ${formatRupee(paidIn(t.start_date, t.end_date))}` : ''} · advance {formatRupee(t.deposit_amount)}, returned {formatRupee(t.deposit_returned)}{t.refund?.name ? ` (${t.refund.name === 'CASH' ? 'cash' : t.refund.name})` : ''}
                    {t.notes ? ` · ${t.notes}` : ''}
                  </div>
                </li>
              ))}
              {tenancies.length === 0 && <li className="text-[11px] text-ink-mute border-t border-line/60 pt-2">No past tenants recorded.</li>}
            </ul>
          </div>
          {p.notes && <div className="card p-4 text-sm whitespace-pre-wrap"><div className="font-semibold mb-1">Notes</div>{p.notes}</div>}
        </div>
      </div>
    </div>
  );
}
