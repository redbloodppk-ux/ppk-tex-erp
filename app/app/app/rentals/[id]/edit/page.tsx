import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/app/components/page-header';
import { RentalForm, type RentalInitial } from '../../rental-form';

export const metadata = { title: 'Edit Rental' };
export const dynamic = 'force-dynamic';

export default async function EditRentalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  const [{ data: row }, { data: parties }] = await Promise.all([
    sb.from('rental_property').select('*').eq('id', Number(id)).maybeSingle(),
    sb.from('party').select('id, name').eq('status', 'active').order('name').limit(2000),
  ]);
  if (!row) notFound();
  return (
    <div>
      <PageHeader title={`Edit · ${row.name}`} crumbs={[{ label: 'Rentals', href: '/app/rentals' }, { label: row.name, href: `/app/rentals/${id}` }, { label: 'Edit' }]} />
      <RentalForm initial={row as RentalInitial} parties={(parties ?? []) as Array<{ id: number; name: string }>} />
    </div>
  );
}
