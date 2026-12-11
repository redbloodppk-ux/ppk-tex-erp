import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { fetchChitLedgers } from '@/lib/chit/ledgers';
import { ChitForm } from '../chit-form';

export const metadata = { title: 'New Chit' };
export const dynamic = 'force-dynamic';

export default async function NewChitPage(): Promise<React.ReactElement> {
  const supabase = await createClient();
  const ledgers = await fetchChitLedgers(supabase);
  return (
    <div>
      <PageHeader title="New chit" crumbs={[{ label: 'Chits', href: '/app/chits' }, { label: 'New' }]} />
      <ChitForm ledgers={ledgers} />
    </div>
  );
}
