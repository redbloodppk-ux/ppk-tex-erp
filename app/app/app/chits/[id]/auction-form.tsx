'use client';
/**
 * AuctionForm — record (or correct) one month's auction from the foreman's
 * message. Only the winning bid is needed; the dividend, what you owe and
 * the winner's prize are shown live so you can check them against the
 * message before saving.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { formatRupee, todayIST } from '@/lib/utils';
import { computeAuction, type ChitTerms } from '@/lib/chit/calc';
import type { AuctionRow } from '@/lib/chit/load';

interface Props {
  chitId: number;
  terms: ChitTerms;
  nextNo: number;
  alreadyWonAt: number | null;
  initial: AuctionRow | null;
}

export function AuctionForm({ chitId, terms, nextNo, alreadyWonAt, initial }: Props): React.ReactElement {
  const router = useRouter();
  const supabase = createClient();
  const isEdit = initial != null;

  const [auctionNo, setAuctionNo] = useState(String(initial?.auction_no ?? nextNo));
  const [auctionDate, setAuctionDate] = useState(initial?.auction_date ?? todayIST());
  const [bid, setBid] = useState(initial ? String(initial.winning_bid) : '');
  const [winnerIsMe, setWinnerIsMe] = useState(initial?.winner_is_me ?? false);
  const [override, setOverride] = useState(initial?.dividend_override != null ? String(initial.dividend_override) : '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const no = Number(auctionNo);
  const bidNum = Number(bid);
  const preview = no >= 1 && bidNum > 0
    ? computeAuction(terms, no, bidNum, override !== '' ? Number(override) : null)
    : null;
  const full = no > terms.members;
  const canWin = alreadyWonAt == null || (isEdit && initial?.auction_no === alreadyWonAt);

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    if (!Number.isInteger(no) || no < 1 || no > terms.members) return setError(`Auction number must be between 1 and ${terms.members}.`);
    if (!(bidNum >= 0) || bid === '') return setError('Enter the winning bid from the message.');
    setBusy(true);
    const { data: { user } } = await supabase.auth.getUser();
    const payload = {
      chit_id: chitId,
      auction_no: no,
      auction_date: auctionDate || null,
      winning_bid: bidNum,
      winner_is_me: winnerIsMe,
      dividend_override: override !== '' ? Number(override) : null,
      notes: notes.trim() || null,
      updated_by: user?.id ?? null,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tbl = (supabase as any).from('chit_auction');
    const { error: err } = isEdit && initial
      ? await tbl.update(payload).eq('id', initial.id)
      : await tbl.insert([{ ...payload, created_by: user?.id ?? null }]);
    setBusy(false);
    if (err) {
      setError(err.message.includes('chit_auction_unique') ? `Auction ${no} is already recorded — use Edit on that row.` : err.message);
      return;
    }
    router.push(`/app/chits/${chitId}`);
    router.refresh();
    if (!isEdit) { setBid(''); setNotes(''); setOverride(''); setWinnerIsMe(false); setAuctionNo(String(no + 1)); }
  }

  if (full && !isEdit) {
    return <div className="card p-4 text-sm text-ink-mute">All {terms.members} auctions are recorded.</div>;
  }

  return (
    <form onSubmit={submit} className="card p-4 space-y-3 max-w-3xl">
      <h2 className="font-semibold">{isEdit ? `Edit auction ${initial?.auction_no}` : 'Add this month’s auction'}</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="ano">Auction no.</label>
          <input id="ano" className="input num" inputMode="numeric" value={auctionNo} onChange={(e) => setAuctionNo(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="adate">Auction date</label>
          <input id="adate" type="date" className="input" value={auctionDate} onChange={(e) => setAuctionDate(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="bid">Winning bid (இறுதி ஏலத்தொகை) ₹</label>
          <input id="bid" className="input num" inputMode="decimal" value={bid} onChange={(e) => setBid(e.target.value)} placeholder="35500" />
        </div>
      </div>

      {preview && (
        <div className="rounded-md bg-slate-50 p-3 text-sm grid gap-1 sm:grid-cols-2">
          <div>Dividend (கசர்): <b className="num">{formatRupee(preview.dividendPerMember)}</b> <span className="text-ink-mute">({formatRupee(preview.dividendPool)} ÷ {preview.sharers})</span></div>
          <div>Winner gets: <b className="num">{formatRupee(preview.winnerReceives)}</b></div>
          <div>Members who haven’t won pay: <b className="num">{formatRupee(preview.payableNonPrized)}</b></div>
          <div>Members who won pay: <b className="num">{formatRupee(preview.payablePrized)}</b></div>
          <div className="sm:col-span-2 text-[11px] text-ink-mute">Check these against the foreman’s message before saving.</div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="ovr">Dividend as per message (only if different)</label>
          <input id="ovr" className="input num" inputMode="decimal" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="leave blank" />
        </div>
        <div>
          <label className="label" htmlFor="anotes">Notes</label>
          <input id="anotes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>

      <label className={`flex items-center gap-2 text-sm ${canWin ? '' : 'opacity-50'}`}>
        <input type="checkbox" checked={winnerIsMe} disabled={!canWin} onChange={(e) => setWinnerIsMe(e.target.checked)} />
        I won this auction {canWin ? '' : `(you already won at auction ${alreadyWonAt})`}
      </label>

      {error && <div className="text-sm text-rose-700">{error}</div>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} {isEdit ? 'Save auction' : 'Add auction'}
        </button>
        {isEdit && <Link href={`/app/chits/${chitId}`} className="btn-secondary">Cancel</Link>}
      </div>
    </form>
  );
}
