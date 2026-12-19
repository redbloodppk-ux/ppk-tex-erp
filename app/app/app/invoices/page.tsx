import Link from 'next/link';
import { Plus, FileText, Coins, Briefcase, RotateCcw, ArrowDownLeft, Hammer, Pencil, Printer } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { DeleteInvoiceButton } from './delete-invoice-button';
import { WhatsAppShareButton } from '@/app/components/whatsapp-share-button';
import { CardFilter } from '@/app/components/card-filter';
import { ListLimitBar } from '@/app/components/list-limit-bar';
import { readLimit } from '@/lib/list-limit';
import { formatDay } from '@/lib/utils';
import { RememberFilters } from '@/app/components/remember-filters';

export const metadata = { title: 'Invoices' };

const DOC_TABS = [
  { key: 'all',              label: 'All',                       icon: FileText        },
  { key: 'tax_invoice',      label: 'Fabric Sales',              icon: FileText        },
  { key: 'jobwork_invoice',  label: 'Job Work / Weaver Bills',   icon: Hammer          },
  { key: 'yarn_sale',        label: 'Yarn Sales',                icon: Coins           },
  { key: 'general_sale',     label: 'General Sales',             icon: Briefcase       },
  { key: 'credit_note',      label: 'Sales Returns',             icon: RotateCcw       },
  { key: 'debit_note',       label: 'Purchase Returns',          icon: ArrowDownLeft   },
] as const;

const STATUS_STYLE: Record<string, string> = {
  draft:        'bg-slate-100 text-slate-700',
  issued:       'bg-indigo-50 text-indigo-700',
  partial_paid: 'bg-amber-50 text-amber-700',
  paid:         'bg-emerald-50 text-emerald-700',
  overdue:      'bg-rose-50 text-rose-700',
  cancelled:    'bg-slate-100 text-slate-500 line-through',
};

const DOC_LABEL: Record<string, string> = {
  tax_invoice:     'Fabric',
  jobwork_invoice: 'Job Work / Weaver',
  // Outsource weaving bills (WB prefix). Share the same column
  // label as jobwork_invoice so the operator sees one consistent
  // name for both flows. The doc_type underneath stays distinct
  // so each can keep its own number series.
  weaving_bill:    'Job Work / Weaver',
  yarn_sale:       'Yarn',
  general_sale:    'General',
  credit_note:     'Sales Return',
  debit_note:      'Purchase Return',
};

const DOC_PILL: Record<string, string> = {
  tax_invoice:     'bg-indigo-50 text-indigo-700',
  jobwork_invoice: 'bg-teal-50 text-teal-700',
  // Same pill colour as jobwork_invoice so the combined "Job Work /
  // Weaver" tab reads visually consistent regardless of which underlying
  // doc_type the row carries.
  weaving_bill:    'bg-teal-50 text-teal-700',
  yarn_sale:       'bg-amber-50 text-amber-700',
  general_sale:    'bg-slate-100 text-slate-700',
  credit_note:     'bg-rose-50 text-rose-700',
  debit_note:      'bg-violet-50 text-violet-700',
};

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; limit?: string }>;
}) {
  const sp = await searchParams;
  const activeTab = sp.type ?? 'all';
  const limit = readLimit(sp.limit, 200);
  const supabase = await createClient();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  let q = sb
    .from('invoice')
    .select(`
      id, invoice_no, doc_type, invoice_date, due_date,
      taxable_value, cgst_amount, sgst_amount, igst_amount, total, balance, status,
      customer:customer_id ( name, phone, whatsapp ),
      vendor:ledger_id     ( name, phone ),
      jobwork_party:jobwork_party_id ( name, phone, whatsapp ),
      party_name,
      original_invoice_id,
      lines:invoice_line ( rate, uom, gst_rate_pct )
    `, { count: 'exact' })
    .order('invoice_date', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (activeTab !== 'all') {
    // activeTab is a URL param (string). Cast to the enum so the typed
    // filter accepts it. Invalid values just return an empty list.
    type DocType = 'tax_invoice' | 'jobwork_invoice' | 'yarn_sale' | 'general_sale' | 'credit_note' | 'debit_note';
    q = q.eq('doc_type', activeTab as DocType);
  }

  const { data: invoices, error, count: invoiceCount } = await q;

  // Agent commission per invoice (for the listed rows) — shown under the party.
  const invoiceIds = ((invoices ?? []) as Array<{ id: number }>).map((r) => r.id);
  const commByInvoice = new Map<number, { agent: string; amount: number; status: string }>();
  if (invoiceIds.length > 0) {
    const { data: comms } = await sb.from('agent_commission')
      .select('invoice_id, amount, status, agent:agent_party_id ( name )')
      .in('invoice_id', invoiceIds);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const c of ((comms ?? []) as any[])) {
      commByInvoice.set(c.invoice_id, {
        agent: c.agent?.name ?? '—',
        amount: Number(c.amount ?? 0),
        status: String(c.status ?? 'active'),
      });
    }
  }

  // Credit-note coverage per original invoice. An invoice whose credit
  // notes add up to its full total was fully returned — shown with a
  // "returned" status pill (instead of the misleading "paid") and its
  // agent commission is cancelled.
  const cnTotalByInvoice = new Map<number, number>();
  if (invoiceIds.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: cns } = await sb.from('invoice')
      .select('original_invoice_id, total')
      .eq('doc_type', 'credit_note')
      .in('original_invoice_id', invoiceIds);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const c of ((cns ?? []) as any[])) {
      const k = Number(c.original_invoice_id);
      cnTotalByInvoice.set(k, (cnTotalByInvoice.get(k) ?? 0) + Number(c.total ?? 0));
    }
  }

  // KPI counts per tab
  const { data: counts } = await supabase
    .from('invoice')
    .select('doc_type');
  const tally = (counts ?? []).reduce<Record<string, number>>((a, r: any) => {
    a[r.doc_type] = (a[r.doc_type] ?? 0) + 1;
    return a;
  }, {});

  return (
    <div>
      <RememberFilters path="/app/invoices" keys={['type']} />
      <PageHeader
        title="Invoices"
        subtitle="Tax invoices, yarn sales, general sales, and returns — all in one place."
        actions={
          activeTab === 'jobwork_invoice' ? (
            <Link href="/app/invoices/new/jobwork-bill" className="btn-primary">
              <Plus className="w-4 h-4" /> New Job Work / Weaver Bill
            </Link>
          ) : (
            <Link href={`/app/invoices/new${activeTab !== 'all' ? `?type=${activeTab}` : ''}`} className="btn-primary">
              <Plus className="w-4 h-4" /> New Invoice
            </Link>
          )
        }
      />

      {/* Doc-type tabs */}
      <div className="card p-2 mb-4 flex flex-wrap gap-1">
        {DOC_TABS.map(t => {
          const Icon = t.icon;
          const n = t.key === 'all'
            ? Object.values(tally).reduce((a, b) => a + b, 0)
            : (tally[t.key] ?? 0);
          const active = activeTab === t.key;
          return (
            <Link
              key={t.key}
              href={`/app/invoices${t.key === 'all' ? '' : `?type=${t.key}`}`}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition
                ${active ? 'bg-indigo text-white' : 'text-ink-soft hover:bg-haze'}`}
            >
              <Icon className="w-3.5 h-3.5" /> {t.label}
              <span className={`ml-1 px-1.5 py-0.5 rounded text-[10px] num
                ${active ? 'bg-white/20' : 'bg-cloud text-ink-soft'}`}>
                {n}
              </span>
            </Link>
          );
        })}
      </div>

      {error && (
        <div className="card p-4 text-sm text-err mb-4">
          Could not load invoices: {error.message}
        </div>
      )}

      {/* Mobile / PWA: card view. The invoice table is wide; on a phone we
          show each invoice as a tap-friendly card instead. Hidden from md up,
          where the full table below takes over. */}
      <CardFilter placeholder="Search invoices…">
        {invoices?.length ? invoices.map((inv: any) => {
          const gst = Number(inv.cgst_amount) + Number(inv.sgst_amount) + Number(inv.igst_amount);
          const partyName = inv.customer?.name
            ?? inv.vendor?.name
            ?? inv.jobwork_party?.name
            ?? inv.party_name
            ?? '—';
          const partyWhatsApp = inv.customer?.whatsapp ?? inv.customer?.phone
            ?? inv.jobwork_party?.whatsapp ?? inv.jobwork_party?.phone
            ?? inv.vendor?.phone
            ?? null;
          const isReturn = inv.doc_type === 'debit_note' || inv.doc_type === 'credit_note';
          const fullyReturned = !isReturn
            && (cnTotalByInvoice.get(inv.id) ?? 0) >= Number(inv.total) - 0.005;
          const comm = commByInvoice.get(inv.id);
          const waMessage = [
            `*${DOC_LABEL[inv.doc_type] ?? 'Invoice'} ${inv.invoice_no}* — PPK Tex Industries`,
            `Party: ${partyName}`,
            `Date: ${formatDay(inv.invoice_date)}`,
            `Total: Rs ${Math.round(Number(inv.total)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`,
          ].join('\n');
          return (
            <div key={inv.id} className="card p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link href={`/app/invoices/${inv.id}`} className="font-mono text-xs font-semibold text-ink hover:text-indigo break-words">
                    {inv.invoice_no}
                  </Link>
                  <div className="mt-1">
                    <span className={`pill ${DOC_PILL[inv.doc_type] ?? ''}`}>
                      {DOC_LABEL[inv.doc_type] ?? inv.doc_type}
                    </span>
                  </div>
                </div>
                <span className={`pill shrink-0 ${fullyReturned ? 'bg-rose-50 text-rose-700' : STATUS_STYLE[inv.status] ?? ''}`}>
                  {fullyReturned ? 'returned' : inv.status.replace('_', ' ')}
                </span>
              </div>

              <div className="mt-2 text-sm">
                <span className="font-semibold">{partyName}</span>
                <span className="text-ink-soft text-xs"> · {formatDay(inv.invoice_date)}</span>
              </div>
              {comm && (
                comm.status === 'cancelled' ? (
                  <div className="text-[10px] text-ink-mute mt-0.5 line-through">
                    Agent: {comm.agent} · commission cancelled (lot returned)
                  </div>
                ) : (
                  <div className="text-[10px] text-amber-700 mt-0.5">
                    Agent: {comm.agent} · ₹{comm.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                )
              )}

              <div className="flex items-end justify-between mt-2">
                <div className="text-xs text-ink-soft">
                  <div>Rate: <span className="num">{saleRate(inv.lines)}</span></div>
                  <div>Taxable: <span className="num">{Number(inv.taxable_value).toFixed(2)}</span></div>
                  <div>GST: <span className="num">{gst.toFixed(2)}</span></div>
                  {!isReturn && (
                    <div>Balance: <span className="num">{Number(inv.balance ?? 0).toFixed(2)}</span></div>
                  )}
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase tracking-wide text-ink-mute">Total</div>
                  <div className="num font-semibold text-base">
                    ₹{Math.round(Number(inv.total)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 mt-3 pt-2 border-t border-line/40">
                <WhatsAppShareButton phone={partyWhatsApp} message={waMessage} variant="icon" />
                <Link
                  href={`/app/invoices/${inv.id}/print`}
                  target="_blank"
                  className="p-1 rounded hover:bg-emerald-50 text-emerald-700 inline-flex"
                  title="View / Print / PDF"
                >
                  <Printer className="w-4 h-4" />
                </Link>
                <Link
                  href={`/app/invoices/${inv.id}`}
                  className="p-1 rounded hover:bg-indigo-50 text-indigo-700 inline-flex"
                  title="Edit invoice"
                >
                  <Pencil className="w-4 h-4" />
                </Link>
                <DeleteInvoiceButton
                  invoiceId={inv.id}
                  invoiceNo={inv.invoice_no}
                  variant="icon"
                />
              </div>
            </div>
          );
        }) : (
          <div className="card p-6 text-center text-sm text-ink-soft">
            No invoices in this view yet.{' '}
            <Link
              href={activeTab === 'jobwork_invoice'
                ? '/app/invoices/new/jobwork-bill'
                : `/app/invoices/new${activeTab !== 'all' ? `?type=${activeTab}` : ''}`}
              className="text-indigo font-semibold"
            >
              Create one →
            </Link>
          </div>
        )}
      </CardFilter>

      <div className="card overflow-hidden hidden md:block">
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="bg-cloud/60 text-[11px] uppercase tracking-wide text-ink-soft">
              <tr>
                <th className="text-left  px-2.5 py-2.5">Doc No</th>
                <th className="text-left  px-2.5 py-2.5">Type</th>
                <th className="text-left  px-2.5 py-2.5">Date</th>
                <th className="text-left  px-2.5 py-2.5">Party</th>
                <th className="text-right px-2.5 py-2.5 hidden md:table-cell">Rate</th>
                <th className="text-right px-2.5 py-2.5 hidden md:table-cell">Taxable</th>
                <th className="text-right px-2.5 py-2.5 hidden lg:table-cell">GST</th>
                <th className="text-right px-2.5 py-2.5">Total</th>
                <th className="text-right px-2.5 py-2.5 hidden md:table-cell">Balance</th>
                <th className="text-left  px-2.5 py-2.5">Status</th>
                <th className="text-right px-2 py-2.5 w-[92px]" />
              </tr>
            </thead>
            <tbody>
              {invoices?.length ? invoices.map((inv: any) => {
                const gst = Number(inv.cgst_amount) + Number(inv.sgst_amount) + Number(inv.igst_amount);
                const isReturnDoc = inv.doc_type === 'debit_note' || inv.doc_type === 'credit_note';
                const fullyReturned = !isReturnDoc
                  && (cnTotalByInvoice.get(inv.id) ?? 0) >= Number(inv.total) - 0.005;
                const comm = commByInvoice.get(inv.id);
                const partyName = inv.customer?.name
                  ?? inv.vendor?.name
                  ?? inv.jobwork_party?.name
                  ?? inv.party_name
                  ?? '—';
                const partyWhatsApp = inv.customer?.whatsapp ?? inv.customer?.phone
                  ?? inv.jobwork_party?.whatsapp ?? inv.jobwork_party?.phone
                  ?? inv.vendor?.phone
                  ?? null;
                const waMessage = [
                  `*${DOC_LABEL[inv.doc_type] ?? 'Invoice'} ${inv.invoice_no}* — PPK Tex Industries`,
                  `Party: ${partyName}`,
                  `Date: ${formatDay(inv.invoice_date)}`,
                  `Total: Rs ${Math.round(Number(inv.total)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`,
                ].join('\n');
                return (
                  <tr key={inv.id} className="border-t border-line/40 hover:bg-haze/60">
                    <td className="px-2.5 py-2.5 font-mono text-xs font-semibold text-ink whitespace-nowrap">
                      <Link href={`/app/invoices/${inv.id}`} className="hover:text-indigo">
                        {inv.invoice_no}
                      </Link>
                    </td>
                    <td className="px-2.5 py-2.5">
                      <span className={`pill ${DOC_PILL[inv.doc_type] ?? ''}`}>
                        {DOC_LABEL[inv.doc_type] ?? inv.doc_type}
                      </span>
                    </td>
                    <td className="px-2.5 py-2.5 text-xs text-ink-soft whitespace-nowrap">{formatDay(inv.invoice_date)}</td>
                    <td className="px-2.5 py-2.5 max-w-[170px]">
                      <div className="truncate" title={partyName}>{partyName}</div>
                      {comm && (
                        comm.status === 'cancelled' ? (
                          <div className="text-[10px] text-ink-mute mt-0.5 line-through truncate" title={`Agent: ${comm.agent} · commission cancelled (lot returned)`}>
                            Agent: {comm.agent} · commission cancelled
                          </div>
                        ) : (
                          <div className="text-[10px] text-amber-700 mt-0.5 truncate" title={`Agent: ${comm.agent} · ₹${comm.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}>
                            Agent: {comm.agent} · ₹{comm.amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                          </div>
                        )
                      )}
                    </td>
                    <td className="px-2.5 py-2.5 text-right num hidden md:table-cell whitespace-nowrap">{saleRate(inv.lines)}</td>
                    <td className="px-2.5 py-2.5 text-right num hidden md:table-cell">{Number(inv.taxable_value).toFixed(2)}</td>
                    <td className="px-2.5 py-2.5 text-right num hidden lg:table-cell">{gst.toFixed(2)}</td>
                    {/* Bill total shown rounded — matches the figure
                        printed on the bill itself. */}
                    <td className="px-2.5 py-2.5 text-right num font-semibold">{Math.round(Number(inv.total)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</td>
                    <td className="px-2.5 py-2.5 text-right num hidden md:table-cell">
                      {inv.doc_type === 'debit_note' || inv.doc_type === 'credit_note'
                        ? '—'
                        : Number(inv.balance ?? 0).toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2.5">
                      <span className={`pill ${fullyReturned ? 'bg-rose-50 text-rose-700' : STATUS_STYLE[inv.status] ?? ''}`}>
                        {fullyReturned ? 'returned' : inv.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-0.5">
                        <WhatsAppShareButton phone={partyWhatsApp} message={waMessage} variant="icon" />
                        <Link
                          href={`/app/invoices/${inv.id}/print`}
                          target="_blank"
                          className="p-1 rounded hover:bg-emerald-50 text-emerald-700 inline-flex"
                          title="View / Print / PDF"
                        >
                          <Printer className="w-4 h-4" />
                        </Link>
                        <Link
                          href={`/app/invoices/${inv.id}`}
                          className="p-1 rounded hover:bg-indigo-50 text-indigo-700 inline-flex"
                          title="Edit invoice"
                        >
                          <Pencil className="w-4 h-4" />
                        </Link>
                        <DeleteInvoiceButton
                          invoiceId={inv.id}
                          invoiceNo={inv.invoice_no}
                          variant="icon"
                        />
                      </div>
                    </td>
                  </tr>
                );
              }) : (
                <tr>
                  <td colSpan={11} className="px-2.5 py-10 text-center text-sm text-ink-soft">
                    No invoices in this view yet.{' '}
                    <Link
                      href={activeTab === 'jobwork_invoice'
                        ? '/app/invoices/new/jobwork-bill'
                        : `/app/invoices/new${activeTab !== 'all' ? `?type=${activeTab}` : ''}`}
                      className="text-indigo font-semibold"
                    >
                      Create one →
                    </Link>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <ListLimitBar
        shown={((invoices ?? []) as unknown[]).length}
        total={typeof invoiceCount === 'number' ? invoiceCount : null}
        limit={limit}
        basePath="/app/invoices"
        params={sp}
        noun="documents"
      />
    </div>
  );
}


/** Sale rate(s) of an invoice's lines: "48.00/m", or "47.50–52.00/m" when
 *  the lines differ. Lines with no rate (e.g. exempt maintenance) are skipped. */
function saleRate(lines: Array<{ rate: number | string | null; uom: string | null }> | null | undefined): string {
  const rows = (lines ?? []).filter((l) => Number(l.rate) > 0);
  if (rows.length === 0) return '—';
  const rates = rows.map((l) => Number(l.rate));
  const lo = Math.min(...rates), hi = Math.max(...rates);
  const units = Array.from(new Set(rows.map((l) => (l.uom ?? '').trim().toLowerCase()).filter(Boolean)));
  const u = units.length === 1 ? `/${units[0] === 'mtr' || units[0] === 'metre' || units[0] === 'meter' ? 'm' : units[0]}` : '';
  return lo === hi ? `${lo.toFixed(2)}${u}` : `${lo.toFixed(2)}–${hi.toFixed(2)}${u}`;
}
