export const FUNDS = ['maccabi', 'clalit', 'meuhedet', 'leumit', 'private'] as const;
export type Fund = typeof FUNDS[number];
export type PaidFund = Exclude<Fund, 'maccabi'>;
export const FUND_HE: Record<Fund, string> = { maccabi: 'מכבי', clalit: 'כללית', meuhedet: 'מאוחדת', leumit: 'לאומית', private: 'פרטי / ללא קופה' };

export const VAT = 0.18;
export const PRICES = { assessment: 1200, moxo: 800, moxoFirst: 400 } as const;   // before VAT
/** The MOXO test has two stages (without medication, then with medication). A family adds both, or the first one alone. */
export const MOXO_STAGES = ['both', 'first'] as const;
export type MoxoStages = typeof MOXO_STAGES[number];
export const withVat = (n: number) => Math.round(n * (1 + VAT));
export const moxoPrice = (stages: MoxoStages = 'both') => withVat(stages === 'first' ? PRICES.moxoFirst : PRICES.moxo);
/** Follow-up visit for non-Maccabi patients, before VAT. */
export const FOLLOWUP_PRICE: number | null = 500;
/** `stages` counts only with `moxo`; a request made before the choice existed has none and is priced for both stages. */
export function amountFor(visitType: 'assessment' | 'followup', moxo: boolean, stages: MoxoStages | null = 'both'): number | null {
  if (visitType === 'followup') return FOLLOWUP_PRICE === null ? null : withVat(FOLLOWUP_PRICE);
  return withVat(PRICES.assessment) + (moxo ? moxoPrice(stages ?? 'both') : 0);
}
export const PAYMENT = { bankAccount: '731-465946', beneficiary: 'מכון ילדי הקסם', bit: '050-995-5137' } as const;

