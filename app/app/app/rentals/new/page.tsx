import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { RentalForm } from '../rental-form';

export const metadata = { title: 'Add Rental' };
export const dynamic = 'force-dynamic';

export default async function NewRentalPage() {
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase as any).from('party').select('id, name').eq('status', 'active').order('name').limit(2000);
  return (
    <div>
      <PageHeader title="Add Rental" crumbs={[{ label: 'Rentals', href: '/app/rentals' }, { label: 'New' }]} />
      <RentalForm parties={(data ?? []) as Array<{ id: number; name: string }>} />
    </div>
  );
}
