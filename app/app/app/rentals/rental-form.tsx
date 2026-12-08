'use client';
/**
 * Add / edit a rental (rental_property, migration 338).
 * Changing the rent here CORRECTS it for every month without a later rate
 * in the history. To raise the rent from a date, use "Apply increment" on
 * the rental page so earlier months keep the old rent.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

export interface RentalInitial {
  id?: number; name?: string; kind?: 'home' | 'commercial'; tenant_name?: string | null; tenant_phone?: string | null;
  party_id?: number | null; start_date?: string; agreement_end?: string | null;
  rent_amount?: number | string; maintenance_amount?: number | string; gst_applicable?: boolean;
  deposit_amount?: number | string; deposit_date?: string | null;
  increment_every_years?: number; increment_type?: 'pct' | 'amount'; increment_value?: number | string | null;
  last_increment_date?: string | null; due_day?: number; eb_service_no?: string | null; status?: string; notes?: string | null;
}

const s = (v: unknown): string => (v == null ? '' : String(v));

// Defined OUTSIDE the form: a component created inside it is a new type on
// every keystroke, so React remounts the input and focus is lost.
function L({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }): React.ReactElement {
  return <div><label className="label">{label}</label>{children}{hint && <p className="text-[11px] text-ink-mute mt-1">{hint}</p>}</div>;
}

export function RentalForm({ initial, parties }: { initial?: RentalInitial; parties: Array<{ id: number; name: string }> }): React.ReactElement {
  const router = useRouter();
  const isEdit = initial?.id != null;
  const [f, setF] = useState({
    name: s(initial?.name), kind: initial?.kind ?? 'home', tenant_name: s(initial?.tenant_name), tenant_phone: s(initial?.tenant_phone),
    party_id: s(initial?.party_id), start_date: s(initial?.start_date), agreement_end: s(initial?.agreement_end),
    rent_amount: s(initial?.rent_amount), maintenance_amount: s(initial?.maintenance_amount ?? '0'),
    gst_applicable: initial?.gst_applicable ?? false, deposit_amount: s(initial?.deposit_amount ?? '0'), deposit_date: s(initial?.deposit_date),
    increment_every_years: s(initial?.increment_every_years ?? 2), increment_type: initial?.increment_type ?? 'amount',
    increment_value: s(initial?.id == null ? 500 : initial?.increment_value), last_increment_date: s(initial?.last_increment_date),
    due_day: s(initial?.due_day ?? 10), eb_service_no: s(initial?.eb_service_no), status: initial?.status ?? 'active', notes: s(initial?.notes),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string | boolean): void => setF((x) => ({ ...x, [k]: v }));

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    if (!f.name.trim()) { setError('Enter a name for the rental (e.g. House 1).'); return; }
    if (!f.start_date) { setError('Enter the start date (when rent started).'); return; }
    const rent = Number(f.rent_amount);
    if (!Number.isFinite(rent) || rent < 0) { setError('Enter the monthly rent.'); return; }
    const num = (v: string): number | null => (v.trim() === '' ? null : Number(v));
    const payload = {
      name: f.name.trim(), kind: f.kind, tenant_name: f.tenant_name.trim() || null, tenant_phone: f.tenant_phone.trim() || null,
      party_id: f.kind === 'commercial' && f.party_id ? Number(f.party_id) : null,
      start_date: f.start_date, agreement_end: f.agreement_end || null,
      rent_amount: rent, maintenance_amount: num(f.maintenance_amount) ?? 0,
      gst_applicable: f.kind === 'commercial' ? f.gst_applicable : false,
      deposit_amount: num(f.deposit_amount) ?? 0, deposit_date: f.deposit_date || null,
      increment_every_years: Number(f.increment_every_years) || 2, increment_type: f.increment_type,
      increment_value: num(f.increment_value), last_increment_date: f.last_increment_date || null,
      due_day: Math.min(28, Math.max(1, Number(f.start_date.slice(8, 10)) || 1)), eb_service_no: f.eb_service_no.trim() || null,
      status: f.status, notes: f.notes.trim() || null, updated_at: new Date().toISOString(),
    };
    setBusy(true);
    const sb = createClient() as unknown as { from: (t: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const res = isEdit
      ? await sb.from('rental_property').update(payload).eq('id', initial!.id).select('id').single()
      : await sb.from('rental_property').insert(payload).select('id').single();
    if (res.error) { setBusy(false); setError(res.error.message); return; }
    if (!isEdit) {
      await sb.from('rental_rate_history').upsert({
        property_id: res.data.id, effective_from: payload.start_date, rent_amount: payload.rent_amount,
        maintenance_amount: payload.maintenance_amount, notes: 'Starting rent',
      }, { onConflict: 'property_id,effective_from', ignoreDuplicates: true });
    }
    router.push(`/app/rentals/${res.data.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="card p-5 space-y-4 max-w-3xl">
      <div className="grid sm:grid-cols-3 gap-3">
        <L label="Name *"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="House 1 / Shop 2" /></L>
        <L label="Type">
          <select className="input" value={f.kind} onChange={(e) => {
            const k = e.target.value;
            setF((x) => ({ ...x, kind: k as 'home' | 'commercial',
              ...(isEdit ? {} : k === 'commercial'
                ? { increment_every_years: '3', increment_type: 'pct' as const, increment_value: '15' }
                : { increment_every_years: '2', increment_type: 'amount' as const, increment_value: '500' }) }));
          }}>
            <option value="home">Home (no GST)</option>
            <option value="commercial">Commercial (RN/ rental bill)</option>
          </select>
        </L>
        <L label="Status">
          <select className="input" value={f.status} onChange={(e) => set('status', e.target.value)}>
            <option value="active">Active</option><option value="vacated">Vacated</option>
          </select>
        </L>
      </div>
      <div className="grid sm:grid-cols-3 gap-3">
        <L label="Tenant name"><input className="input" value={f.tenant_name} onChange={(e) => set('tenant_name', e.target.value)} /></L>
        <L label="Tenant phone"><input className="input" value={f.tenant_phone} onChange={(e) => set('tenant_phone', e.target.value)} /></L>
        {f.kind === 'commercial' ? (
          <L label="Party (for RN/ bills)">
            <select className="input" value={f.party_id} onChange={(e) => set('party_id', e.target.value)}>
              <option value="">Select…</option>
              {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </L>
        ) : (
          <L label="EB service no."><input className="input" value={f.eb_service_no} onChange={(e) => set('eb_service_no', e.target.value)} /></L>
        )}
      </div>
      <div className="grid sm:grid-cols-4 gap-3">
        <L label="Rent / month (₹) *"><input type="number" inputMode="decimal" className="input num" value={f.rent_amount} onChange={(e) => set('rent_amount', e.target.value)} /></L>
        <L label="Maintenance / month (₹)"><input type="number" inputMode="decimal" className="input num" value={f.maintenance_amount} onChange={(e) => set('maintenance_amount', e.target.value)} /></L>
        {f.kind === 'commercial' && (
          <L label="GST on rent"><select className="input" value={f.gst_applicable ? 'y' : 'n'} onChange={(e) => set('gst_applicable', e.target.value === 'y')}><option value="y">Yes (18%)</option><option value="n">No</option></select></L>
        )}
        {f.kind === 'commercial' && (
          <L label="EB service no."><input className="input" value={f.eb_service_no} onChange={(e) => set('eb_service_no', e.target.value)} placeholder="e.g. 04-003-003-4551" /></L>
        )}
      </div>
      <div className="grid sm:grid-cols-4 gap-3">
        <L label="Rent start date *" hint="Rent falls due on this date every month, from the next month"><input type="date" className="input" value={f.start_date} onChange={(e) => set('start_date', e.target.value)} /></L>
        <L label="Agreement end"><input type="date" className="input" value={f.agreement_end} onChange={(e) => set('agreement_end', e.target.value)} /></L>
        <L label="Advance / deposit (₹)"><input type="number" inputMode="decimal" className="input num" value={f.deposit_amount} onChange={(e) => set('deposit_amount', e.target.value)} /></L>
        <L label="Deposit date"><input type="date" className="input" value={f.deposit_date} onChange={(e) => set('deposit_date', e.target.value)} /></L>
      </div>
      <div className="rounded-md border border-line bg-cloud/30 p-3">
        <div className="text-xs font-semibold mb-2">Increment rule</div>
        <div className="grid sm:grid-cols-4 gap-3">
          <L label="Every (years)"><input type="number" min={1} max={10} className="input num" value={f.increment_every_years} onChange={(e) => set('increment_every_years', e.target.value)} /></L>
          <L label="By">
            <select className="input" value={f.increment_type} onChange={(e) => set('increment_type', e.target.value)}>
              <option value="pct">% of rent</option><option value="amount">Fixed ₹</option>
            </select>
          </L>
          <L label={f.increment_type === 'pct' ? 'Increase (%)' : 'Increase (₹)'} hint={f.increment_type === 'pct' ? 'Rent and maintenance, rounded up to ₹100' : 'Added to the rent'}><input type="number" inputMode="decimal" className="input num" value={f.increment_value} onChange={(e) => set('increment_value', e.target.value)} /></L>
          <L label="Last increment date" hint="Blank = counted from start date"><input type="date" className="input" value={f.last_increment_date} onChange={(e) => set('last_increment_date', e.target.value)} /></L>
        </div>
      </div>
      <L label="Notes"><textarea className="input min-h-[60px]" value={f.notes} onChange={(e) => set('notes', e.target.value)} /></L>
      {isEdit && <p className="text-[11px] text-ink-mute">To raise the rent from a date, use <strong>Apply increment</strong> on the rental page — that keeps the old rent for earlier months. Changing the rent here corrects it for all months.</p>}
      {error && <p className="text-sm text-err">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={busy}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} {isEdit ? 'Save changes' : 'Add rental'}</button>
        <button type="button" className="btn-secondary" onClick={() => router.back()} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
