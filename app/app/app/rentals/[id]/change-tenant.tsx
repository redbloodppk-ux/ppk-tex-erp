'use client';
/**
 * Change tenant (migration 341). Closes the current tenancy (leaving date,
 * advance returned) and starts the next tenant, or marks the rental vacant.
 * Everything happens in one database step: fn_rental_change_tenant.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, UserRoundCog } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { formatRupee, todayIST } from '@/lib/utils';

const CASH_LEDGER_ID = 207;

export function ChangeTenant({ propertyId, isHome, isActive, current, pending, parties, banks }: {
  propertyId: number; isHome: boolean; isActive: boolean;
  current: { tenant: string | null; deposit: number; rent: number; maint: number; partyId: number | null };
  pending: number; parties: Array<{ id: number; name: string }>; banks: Array<{ id: number; name: string }>;
}): React.ReactElement {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [leftOn, setLeftOn] = useState(todayIST());
  const [returned, setReturned] = useState(String(Math.max(0, current.deposit - pending)));
  const [refundVia, setRefundVia] = useState(String(CASH_LEDGER_ID));
  const [closeNotes, setCloseNotes] = useState('');
  const [hasNew, setHasNew] = useState(true);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [partyId, setPartyId] = useState(String(current.partyId ?? ''));
  const [start, setStart] = useState(todayIST());
  const [rent, setRent] = useState(String(current.rent));
  const [maint, setMaint] = useState(String(current.maint));
  const [deposit, setDeposit] = useState('');
  const [depositVia, setDepositVia] = useState(String(CASH_LEDGER_ID));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const accounts = [{ id: CASH_LEDGER_ID, name: 'Cash' }, ...banks];
  const num = (v: string): number | null => (v.trim() === '' ? null : Number(v));

  async function save(): Promise<void> {
    setErr(null);
    if (isActive && !leftOn) { setErr('Enter the date the tenant left.'); return; }
    if (hasNew && !name.trim()) { setErr('Enter the new tenant\'s name.'); return; }
    if (hasNew && !start) { setErr('Enter the new tenant\'s start date.'); return; }
    if (hasNew && !isHome && !partyId) { setErr('Choose the party for the RN/ rental bills.'); return; }
    setBusy(true);
    const sb = createClient() as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ error: { message: string } | null }> };
    const { error } = await sb.rpc('fn_rental_change_tenant', {
      p_property: propertyId,
      p_left_on: isActive ? leftOn : null,
      p_deposit_returned: isActive ? (num(returned) ?? 0) : 0,
      p_refund_ledger: isActive && (num(returned) ?? 0) > 0 ? Number(refundVia) : null,
      p_close_notes: closeNotes.trim() || null,
      p_new_name: hasNew ? name.trim() : null,
      p_new_phone: hasNew ? phone.trim() || null : null,
      p_new_party: hasNew && !isHome && partyId ? Number(partyId) : null,
      p_new_start: hasNew ? start : null,
      p_new_rent: hasNew ? num(rent) : null,
      p_new_maint: hasNew ? num(maint) ?? 0 : null,
      p_new_deposit: hasNew ? num(deposit) ?? 0 : null,
      p_new_deposit_date: hasNew ? start : null,
      p_new_deposit_ledger: hasNew && (num(deposit) ?? 0) > 0 ? Number(depositVia) : null,
    });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setOpen(false);
    router.refresh();
  }

  if (!open) return (
    <button type="button" className="btn-secondary w-full justify-center" onClick={() => { setHasNew(true); setOpen(true); }}>
      <UserRoundCog className="w-4 h-4" /> {isActive ? 'Change tenant' : 'Add new tenant'}
    </button>
  );

  return (
    <div className="card p-4 space-y-3 border-brand/40">
      <div className="text-sm font-semibold">{isActive ? 'Change tenant' : 'New tenant'}</div>

      {isActive && (
        <div className="rounded-md border border-line p-3 space-y-2">
          <div className="text-xs font-semibold">{current.tenant || 'Current tenant'} leaves</div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label">Left on</label><input type="date" className="input" value={leftOn} onChange={(e) => setLeftOn(e.target.value)} /></div>
            <div><label className="label">Advance returned (₹)</label><input type="number" className="input num" value={returned} onChange={(e) => setReturned(e.target.value)} /></div>
            {(num(returned) ?? 0) > 0 && (
              <div className="col-span-2"><label className="label">Returned from</label>
                <select className="input" value={refundVia} onChange={(e) => setRefundVia(e.target.value)}>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select></div>
            )}
            <div className="col-span-2"><label className="label">Notes</label><input className="input" value={closeNotes} onChange={(e) => setCloseNotes(e.target.value)} placeholder="e.g. 2,000 kept for painting" /></div>
          </div>
          <p className="text-[11px] text-ink-mute">
            Advance held {formatRupee(current.deposit)}{pending > 0 ? <> · rent pending <span className="text-err">{formatRupee(pending)}</span> (stays pending on this rental until received)</> : ' · no rent pending'}.
          </p>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={!hasNew} onChange={(e) => setHasNew(!e.target.checked)} /> No new tenant yet (mark as vacant)</label>
        </div>
      )}

      {hasNew && (
        <div className="rounded-md border border-line p-3 space-y-2">
          <div className="text-xs font-semibold">New tenant</div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label">Name *</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><label className="label">Phone</label><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
            {!isHome && (
              <div className="col-span-2"><label className="label">Party (for RN/ bills) *</label>
                <select className="input" value={partyId} onChange={(e) => setPartyId(e.target.value)}>
                  <option value="">Select…</option>
                  {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select></div>
            )}
            <div><label className="label">Start date *</label><input type="date" className="input" value={start} onChange={(e) => setStart(e.target.value)} /></div>
            <div><label className="label">Rent / month (₹)</label><input type="number" className="input num" value={rent} onChange={(e) => setRent(e.target.value)} /></div>
            <div><label className="label">{isHome ? 'Maintenance (₹)' : 'Cash / maintenance (₹)'}</label><input type="number" className="input num" value={maint} onChange={(e) => setMaint(e.target.value)} /></div>
            <div><label className="label">Advance received (₹)</label><input type="number" className="input num" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></div>
            {(num(deposit) ?? 0) > 0 && (
              <div className="col-span-2"><label className="label">Advance received into</label>
                <select className="input" value={depositVia} onChange={(e) => setDepositVia(e.target.value)}>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select></div>
            )}
          </div>
          <p className="text-[11px] text-ink-mute">Rent falls due on the start date every month from the next month. The next increase is counted from this start date.</p>
        </div>
      )}

      {err && <p className="text-sm text-err">{err}</p>}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={save}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save</button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}
