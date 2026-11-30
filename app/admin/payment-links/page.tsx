import { redirect } from 'next/navigation';
import { requireStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { parseStage3Amount, paymentLinksEnabled } from '@/lib/payments/stage3';
import { parsePricing, serviceFor } from '@/lib/therapists/therapist-time';
import AdminPaymentLinks, { type AdminPaymentLinkPrefill } from '@/components/payments/AdminPaymentLinks';
import { adminPaymentCopy as t } from '@/components/payments/payment-link-copy';

export const dynamic = 'force-dynamic';

export default async function AdminPaymentLinkPage({ searchParams }: { searchParams: { treatment?: string } }) {
  const staff = await requireStaff().catch(() => null);
  if (!staff) redirect('/admin/login');
  if (staff.role !== 'admin') return <section className="card"><h1 className="text-xl font-bold">{t.title}</h1><p className="mt-2">{t.accessDenied}</p></section>;
  const id = searchParams.treatment;
  let prefill: AdminPaymentLinkPrefill | undefined;
  if (typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) && paymentLinksEnabled()) {
    const db = getSupabaseAdmin();
    const row = await db.from('treatment_requests').select('contact_name,phone,availability,duration_minutes,therapist_id')
      .eq('id', id).neq('status', 'closed').maybeSingle();
    if (!row.error && row.data) {
      const request = row.data;
      const profile = request.therapist_id ? await db.from('therapist_booking_profiles').select('pricing')
        .eq('therapist_id', request.therapist_id).maybeSingle() : null;
      const price = serviceFor(parsePricing(profile?.data?.pricing), request)?.price;
      const amount = typeof price === 'number' && parseStage3Amount(String(price)) ? String(price) : '';
      prefill = { category: 'therapy', name: request.contact_name ?? '', phone: request.phone ?? '', amount };
    }
  }
  return <AdminPaymentLinks key={prefill ? id : 'default'} prefill={prefill} />;
}
