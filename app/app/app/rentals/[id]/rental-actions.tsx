'use client';
/**
 * Client pieces of the rental page: record a receipt, delete a receipt,
 * apply the periodic rent increment.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Trash2, TrendingUp } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { formatRupee, todayIST } from '@/lib/utils';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = (): { from: (t: string) => any } => createClient() as unknown as { from: (t: string) => any };
const CASH_LEDGER_ID = 207;

export function ReceiveForm({ propertyId, defaultMonth, rent, maint, banks }: {
  propertyId: number; defaultMonth: string; rent: number; maint: number; banks: Array<{ id: number; name: string }>;
}): React.ReactElement {
  const router = useRouter();
  const [kind, setKind] = useState<'rent' | 'maintenance' | 'eb' | 'advance' | 'other'>('rent');
  const [forMonth, setForMonth] = useState(defaultMonth);
  const [date, setDate] = useState(todayIST());
  const [amount, setAmount] = useState(String(rent));
  const [mode, setMode] = useState('GPay');
  const [notes, setNotes] = useState('');
  // Bank/GPay/Cheque money lands in a bank account; default Praveen Kotak Savings.
  const [bankId, setBankId] = useState<string>(String((banks.find((b) => b.name === 'PRAVEEN KOTAK SAVINGS') ?? banks[0])?.id ?? ''));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  function pickKind(k: typeof kind): void {
    setKind(k);
    if (k === 'rent') setAmount(String(rent));
    else if (k === 'maintenance') setAmount(String(maint || ''));
    else setAmount('');
  }

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setMsg(null);
    const amt = Number(amount);
    if (!(amt > 0)) { setMsg('Enter the amount received.'); return; }
    if (mode !== 'Cash' && !bankId) { setMsg('Choose the bank account the money went into.'); return; }
    setBusy(true);
    // One step: saves the payment AND its Bank Entry (bank/cash <- RENTAL INCOME). Migration 342.
    const sb = createClient() as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ error: { message: string } | null }> };
    const { error } = await sb.rpc('fn_rental_receipt_save', {
      p_property: propertyId, p_date: date, p_for_month: `${forMonth}-01`, p_kind: kind, p_amount: amt, p_mode: mode,
      p_ledger: mode === 'Cash' ? CASH_LEDGER_ID : Number(bankId), p_notes: notes.trim() || null,
    });
    setBusy(false);
    if (error) { setMsg(error.message); return; }
    setNotes('');
    router.refresh();
    setMsg('Saved.');
  }

  return (
    <form onSubmit={save} className="card p-4 space-y-3">
      <div className="text-sm font-semibold">Record payment received</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        <div><label className="label">For</label>
          <select className="input" value={kind} onChange={(e) => pickKind(e.target.value as typeof kind)}>
            <option value="rent">Rent</option><option value="maintenance">Maintenance</option>
            <option value="eb">EB / current bill</option><option value="advance">Advance / deposit</option><option value="other">Other</option>
          </select></div>
        <div><label className="label">For month</label><input type="month" className="input" value={forMonth} onChange={(e) => setForMonth(e.target.value)} /></div>
        <div><label className="label">Received on</label><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div><label className="label">Amount (₹)</label><input type="number" inputMode="decimal" className="input num" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div><label className="label">Mode</label>
          <select className="input" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option>GPay</option><option>Cash</option><option>Bank</option><option>Cheque</option>
          </select></div>
        {mode !== 'Cash' && (
          <div className="col-span-2"><label className="label">Into bank account</label>
            <select className="input" value={bankId} onChange={(e) => setBankId(e.target.value)}>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
        )}
        <div><label className="label">Notes</label><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      </div>
      <p className="text-[11px] text-ink-mute">Creates the Bank Entry for you ({mode === 'Cash' ? 'Cash' : 'bank'} ← RENTAL INCOME). Don&apos;t make a separate Bank Entry for this rent.</p>
      {msg && <p className={msg === 'Saved.' ? 'text-sm text-ok' : 'text-sm text-err'}>{msg}</p>}
      <button className="btn-primary" disabled={busy}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save payment</button>
    </form>
  );
}

export function DeleteReceipt({ id }: { id: number }): React.ReactElement {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="text-ink-mute hover:text-err disabled:opacity-40" disabled={busy} title="Delete"
      onClick={async () => {
        if (!confirm('Delete this payment entry? Its Bank Entry will be cancelled too.')) return;
        setBusy(true);
        const sb = createClient() as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ error: { message: string } | null }> };
        const c = await sb.rpc('fn_rental_receipt_cancel_bank', { p_id: id });
        if (c.error) { setBusy(false); alert(c.error.message); return; }
        const { error } = await db().from('rental_receipt').delete().eq('id', id);
        setBusy(false);
        if (error) alert(error.message); else router.refresh();
      }}>
      <Trash2 className="w-4 h-4" />
    </button>
  );
}

export function ApplyIncrement({ propertyId, currentRent, currentMaint, suggestedRent, suggestedMaint, suggestedDate, startDate, hasHistory }: {
  propertyId: number; currentRent: number; currentMaint: number; suggestedRent: number | null; suggestedMaint: number | null; suggestedDate: string | null;
  startDate: string; hasHistory: boolean;
}): React.ReactElement {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(suggestedDate ?? todayIST());
  const [rent, setRent] = useState(String(suggestedRent ?? currentRent));
  const [maint, setMaint] = useState(String(suggestedMaint ?? currentMaint));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function apply(): Promise<void> {
    setErr(null);
    const r = Number(rent);
    if (!(r > 0)) { setErr('Enter the new rent.'); return; }
    if (!from) { setErr('Enter the date the new rent starts.'); return; }
    setBusy(true);
    const sb = db();
    if (!hasHistory && startDate < from) {
      // Lock the original rent from the start date so earlier months keep it.
      const s0 = await sb.from('rental_rate_history').upsert({
        property_id: propertyId, effective_from: startDate, rent_amount: currentRent, maintenance_amount: currentMaint, notes: 'Starting rent',
      }, { onConflict: 'property_id,effective_from', ignoreDuplicates: true });
      if (s0.error) { setBusy(false); setErr(s0.error.message); return; }
    }
    const h = await sb.from('rental_rate_history').upsert({
      property_id: propertyId, effective_from: from, rent_amount: r, maintenance_amount: Number(maint) || 0,
      notes: `Increment from ${formatRupee(currentRent)}`,
    }, { onConflict: 'property_id,effective_from' });
    if (h.error) { setBusy(false); setErr(h.error.message); return; }
    const u = await sb.from('rental_property').update({
      rent_amount: r, maintenance_amount: Number(maint) || 0, last_increment_date: from, updated_at: new Date().toISOString(),
    }).eq('id', propertyId);
    setBusy(false);
    if (u.error) { setErr(u.error.message); return; }
    setOpen(false);
    router.refresh();
  }

  if (!open) return (
    <button type="button" className="btn-secondary" onClick={() => setOpen(true)}><TrendingUp className="w-4 h-4" /> Apply increment</button>
  );
  return (
    <div className="card p-4 space-y-3 border-brand/40">
      <div className="text-sm font-semibold">Apply rent increment</div>
      <p className="text-xs text-ink-mute">Months before the start date keep the old rent ({formatRupee(currentRent)}).</p>
      <div className="grid grid-cols-3 gap-2">
        <div><label className="label">New rent from</label><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="label">New rent (₹)</label><input type="number" className="input num" value={rent} onChange={(e) => setRent(e.target.value)} /></div>
        <div><label className="label">Maintenance (₹)</label><input type="number" className="input num" value={maint} onChange={(e) => setMaint(e.target.value)} /></div>
      </div>
      {err && <p className="text-sm text-err">{err}</p>}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={apply}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Apply</button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
