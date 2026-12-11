'use server';
/** Chit server actions. RLS decides who may write. */
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';

export async function deleteChitAuction(id: number, chitId: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  // chit_auction added in migration 344 — types not yet regenerated.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).from('chit_auction').delete().eq('id', id);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/app/chits/${chitId}`);
  revalidatePath('/app/chits');
  return { ok: true };
}
