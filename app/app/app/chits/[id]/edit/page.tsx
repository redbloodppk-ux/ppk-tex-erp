import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { fetchChitLedgers } from '@/lib/chit/ledgers';
import { CHIT_SELECT, type ChitRow } from '@/lib/chit/load';
import { ChitForm } from '../../chit-form';

export const metadata = { title: 'Edit Chit' };
export const dynamic = 'force-dynamic';

export default async function EditChitPage({ params }: { params: Promise<{ id: string }> }): Promise<React.ReactElement> {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase as any).from('chit_fund').select(CHIT_SELECT).eq('id', Number(id)).maybeSingle();
  if (!data) notFound();
  const chit = data as ChitRow;
  const ledgers = await fetchChitLedgers(supabase);
  return (
    <div>
      <PageHeader
        title={`Edit ${chit.name}`}
        crumbs={[{ label: 'Chits', href: '/app/chits' }, { label: chit.name, href: `/app/chits/${chit.id}` }, { label: 'Edit' }]}
      />
      <ChitForm ledgers={ledgers} initial={chit} />
    </div>
  );
}
