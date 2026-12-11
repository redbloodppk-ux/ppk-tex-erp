/** Active CHIT-type ledgers, for the chit form's ledger picker. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchChitLedgers(sb: any): Promise<{ id: number; name: string }[]> {
  const { data: type } = await sb.from('ledger_type').select('id').eq('name', 'CHIT').maybeSingle();
  if (!type) return [];
  const { data } = await sb
    .from('ledger')
    .select('id, name')
    .eq('type_id', type.id)
    .eq('active', true)
    .order('name');
  return (data ?? []) as { id: number; name: string }[];
}
