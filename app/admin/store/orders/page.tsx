import { redirect } from 'next/navigation';
import { requireStaff } from '@/lib/admin/auth';
import { AdminStoreOrders } from '@/components/store/admin-store-orders';

export const dynamic = 'force-dynamic';

export default async function AdminStoreOrdersPage() {
  const staff = await requireStaff().catch(() => null);
  if (!staff) redirect('/admin/login');
  if (staff.role !== 'admin') return <section className="card"><h1 className="text-xl font-bold">הזמנות החנות</h1><p>דף זה זמין למנהלים בלבד.</p></section>;
  return <AdminStoreOrders />;
}
