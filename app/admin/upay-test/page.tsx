import { redirect } from 'next/navigation';
import { getCurrentStaff } from '@/lib/admin/auth';
import UpayTest from '@/components/admin/UpayTest';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'בדיקת סליקה UPAY | Magic Kids', robots: { index: false, follow: false } };

export default async function Page() {
  const staff = await getCurrentStaff();
  if (!staff) redirect('/admin/login?redirect=/admin/upay-test');
  if (staff.role !== 'admin') return <p dir="rtl">בדיקת הסליקה זמינה למנהל המכון בלבד.</p>;
  return <UpayTest />;
}
