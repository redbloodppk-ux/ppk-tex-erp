'use client';
/**
 * ChitForm — add or edit a chit fund's terms (chit_fund row).
 *
 * The chit is linked to a CHIT-type ledger so its payments (bank entries
 * against that ledger) can be checked against what the auctions say is due.
 * If the chit has no ledger yet, create one on the Ledgers page first
 * (type CHIT, group INVESTMENTS) and pick it here.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { formatRupee } from '@/lib/utils';
import type { ChitRow } from '@/lib/chit/load';

export interface LedgerOption { id: number; name: string }

interface Props {
  ledgers: LedgerOption[];
  initial?: ChitRow;
}

export function ChitForm({ ledgers, initial }: Props): React.ReactElement {
  const router = useRouter();
  const supabase = createClient();
  const isEdit = initial != null;

  const [name, setName] = useState(initial?.name ?? '');
  const [foreman, setForeman] = useState(initial?.foreman ?? '');
  const [ledgerId, setLedgerId] = useState(initial?.ledger_id != null ? String(initial.ledger_id) : '');
  const [members, setMembers] = useState(initial ? String(initial.members) : '');
  const [installment, setInstallment] = useState(initial ? String(initial.installment) : '');
  const [chitValue, setChitValue] = useState(initial ? String(initial.chit_value) : '');
  const [commissionPct, setCommissionPct] = useState(initial ? String(initial.commission_pct) : '5');
  const [dividendRule, setDividendRule] = useState<'non_prized' | 'all_members'>(initial?.dividend_rule ?? 'non_prized');
  const [deductWinner, setDeductWinner] = useState(initial?.deduct_winner_installment ?? true);
  const [roundTo, setRoundTo] = useState(initial ? String(initial.dividend_round_to) : '10');
  const [startDate, setStartDate] = useState(initial?.start_date ?? '');
  const [compareRate, setCompareRate] = useState(initial ? String(initial.compare_rate_pct) : '12');
  const [status, setStatus] = useState<'running' | 'closed'>(initial?.status ?? 'running');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Chit value is normally members x installment — fill it in until the
  // user types their own.
  const suggestedValue = Number(members) * Number(installment);
  const valueNum = chitValue === '' ? suggestedValue : Number(chitValue);
  const commission = (valueNum * Number(commissionPct || 0)) / 100;

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    const m = Number(members);
    const inst = Number(installment);
    if (!name.trim()) return setError('Give the chit a name.');
    if (!Number.isInteger(m) || m < 2) return setError('Members must be a whole number, 2 or more.');
    if (!(inst > 0)) return setError('Monthly installment must be more than zero.');
    if (!(valueNum > 0)) return setError('Chit value must be more than zero.');

    setBusy(true);
    const { data: { user } } = await supabase.auth.getUser();
    const payload = {
      name: name.trim().toUpperCase(),
      foreman: foreman.trim() || null,
      ledger_id: ledgerId ? Number(ledgerId) : null,
      chit_value: valueNum,
      members: m,
      installment: inst,
      commission_pct: Number(commissionPct || 0),
      dividend_rule: dividendRule,
      deduct_winner_installment: deductWinner,
      dividend_round_to: Number(roundTo || 0),
      start_date: startDate || null,
      compare_rate_pct: Number(compareRate || 0),
      status,
      notes: notes.trim() || null,
      updated_by: user?.id ?? null,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tbl = (supabase as any).from('chit_fund');
    const res = isEdit && initial
      ? await tbl.update(payload).eq('id', initial.id).select('id').single()
      : await tbl.insert([{ ...payload, created_by: user?.id ?? null }]).select('id').single();
    setBusy(false);
    if (res.error) return setError(res.error.message);
    router.push(`/app/chits/${res.data.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="card p-5 space-y-4 max-w-2xl">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="name">Chit name</label>
          <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. TURMERIC CHIT" />
        </div>
        <div>
          <label className="label" htmlFor="foreman">Foreman / company</label>
          <input id="foreman" className="input" value={foreman} onChange={(e) => setForeman(e.target.value)} placeholder="e.g. D Madhan" />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="ledger">Ledger (where the payments are recorded)</label>
          <select id="ledger" className="input" value={ledgerId} onChange={(e) => setLedgerId(e.target.value)}>
            <option value="">— none yet —</option>
            {ledgers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <p className="text-[11px] text-ink-mute mt-1">
            Only CHIT ledgers are listed. No ledger for this chit yet? <Link href="/app/ledgers/new" className="underline">Create one</Link> with type CHIT, then come back.
          </p>
        </div>
        <div>
          <label className="label" htmlFor="members">Members (= number of months)</label>
          <input id="members" className="input num" inputMode="numeric" value={members} onChange={(e) => setMembers(e.target.value)} placeholder="16" />
        </div>
        <div>
          <label className="label" htmlFor="installment">Monthly installment (₹)</label>
          <input id="installment" className="input num" inputMode="decimal" value={installment} onChange={(e) => setInstallment(e.target.value)} placeholder="15000" />
        </div>
        <div>
          <label className="label" htmlFor="value">Chit value (₹)</label>
          <input id="value" className="input num" inputMode="decimal" value={chitValue} onChange={(e) => setChitValue(e.target.value)}
                 placeholder={suggestedValue > 0 ? String(suggestedValue) : '240000'} />
          <p className="text-[11px] text-ink-mute mt-1">Leave blank to use members × installment{suggestedValue > 0 ? ` (${formatRupee(suggestedValue)})` : ''}.</p>
        </div>
        <div>
          <label className="label" htmlFor="comm">Foreman commission (%)</label>
          <input id="comm" className="input num" inputMode="decimal" value={commissionPct} onChange={(e) => setCommissionPct(e.target.value)} />
          {commission > 0 && <p className="text-[11px] text-ink-mute mt-1">= {formatRupee(commission)} each auction</p>}
        </div>
        <div className="sm:col-span-2">
          <span className="label">Who shares the dividend?</span>
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" checked={dividendRule === 'non_prized'} onChange={() => setDividendRule('non_prized')} />
              Only members who haven’t won yet (Madhan’s way)
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={dividendRule === 'all_members'} onChange={() => setDividendRule('all_members')} />
              All members, including those who already won
            </label>
          </div>
        </div>
        <label className="sm:col-span-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={deductWinner} onChange={(e) => setDeductWinner(e.target.checked)} />
          Winner’s own installment for that month is deducted from the prize
        </label>
        <div>
          <label className="label" htmlFor="round">Dividend rounded down to (₹)</label>
          <input id="round" className="input num" inputMode="decimal" value={roundTo} onChange={(e) => setRoundTo(e.target.value)} />
          <p className="text-[11px] text-ink-mute mt-1">Madhan: 10 (₹3,214.28 → ₹3,210; exact amounts like ₹2,875 stay). 0 = no rounding.</p>
        </div>
        <div>
          <label className="label" htmlFor="start">Start date</label>
          <input id="start" type="date" className="input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="rate">Bank loan rate to compare (% per year)</label>
          <input id="rate" className="input num" inputMode="decimal" value={compareRate} onChange={(e) => setCompareRate(e.target.value)} />
        </div>
        {isEdit && (
          <div>
            <label className="label" htmlFor="status">Status</label>
            <select id="status" className="input" value={status} onChange={(e) => setStatus(e.target.value as 'running' | 'closed')}>
              <option value="running">Running</option>
              <option value="closed">Closed</option>
            </select>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className="label" htmlFor="notes">Notes</label>
          <textarea id="notes" className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>

      {error && <div className="text-sm text-rose-700">{error}</div>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} {isEdit ? 'Save changes' : 'Add chit'}
        </button>
        <Link href={isEdit && initial ? `/app/chits/${initial.id}` : '/app/chits'} className="btn-secondary">Cancel</Link>
      </div>
    </form>
  );
}
