'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { deleteChitAuction } from '../actions';

export function DeleteAuctionButton({ id, chitId, label }: { id: number; chitId: number; label: string }): React.ReactElement {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        disabled={pending}
        className="text-xs text-rose-700 underline disabled:opacity-50"
        onClick={() => {
          if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return;
          startTransition(async () => {
            const res = await deleteChitAuction(id, chitId);
            if (!res.ok) { setErr(res.error); return; }
            router.refresh();
          });
        }}
      >
        Delete
      </button>
      {err && <span className="block text-[10px] text-rose-600">{err}</span>}
    </>
  );
}
