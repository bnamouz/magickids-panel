import { redirect } from 'next/navigation';
import { requireStaff } from '@/lib/admin/auth';
import { AdminStoreProducts } from '@/components/store/admin-store-products';

export const dynamic = 'force-dynamic';

export default async function AdminStorePage() {
  const staff = await requireStaff().catch(() => null);
  if (!staff) redirect('/admin/login');
  if (staff.role !== 'admin') return <section className="card"><h1 className="text-xl font-bold">מוצרי החנות</h1><p>דף זה זמין למנהלים בלבד.</p></section>;
  return <AdminStoreProducts />;
}
