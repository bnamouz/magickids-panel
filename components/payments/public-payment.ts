export type PayLanguage = 'he' | 'ar' | 'en';
export type PaymentStage = 'open' | 'paid' | 'pending' | 'failed' | 'expired' | 'revoked' | 'review' | 'unavailable';
export type PayView = { status: PaymentStage; language: PayLanguage; kind: 'link' | 'prescription' | 'parent'; amount: number | null };

const stages: readonly PaymentStage[] = ['open', 'paid', 'pending', 'failed', 'expired', 'revoked', 'review', 'unavailable'];

export function paymentView(payload: unknown, fallback: PayLanguage): PayView {
  const data = (payload ?? {}) as Record<string, unknown>;
  const candidate = typeof data.amount === 'number' || (typeof data.amount === 'string' && /^\d+(\.\d{1,2})?$/.test(data.amount)) ? Number(data.amount) : NaN;
  return {
    status: stages.find(stage => stage === data.status) ?? 'unavailable',
    kind: data.kind === 'prescription' || data.kind === 'parent' ? data.kind : 'link',
    language: data.language === 'he' || data.language === 'ar' || data.language === 'en' ? data.language : fallback,
    amount: Number.isFinite(candidate) && candidate > 0 ? candidate : null,
  };
}

export function formatIls(amount: number) {
  return new Intl.NumberFormat('en-IL', { maximumFractionDigits: 2 }).format(amount);
}
