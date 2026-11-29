/** The fields the effective-amount rule reads; optional so raw payloads fit. */
export type EffectiveAmountFields = {
  amount?: number | null;
  payment_date?: Date | string | null;
  paid_amount?: number | null;
};

/**
 * The single rule for what an INCOME/EXPENSE transaction is worth in every
 * figure the API reports — listing, summaries, charts, budget spending and the
 * account balance:
 *
 * - paid (has payment_date): paid_amount when it is > 0, otherwise amount;
 * - not paid: amount, even if a paid_amount is still stored (payment undone).
 *
 * `$ifNull: ['$paid_amount', '$amount']` is NOT enough: it recovers absent and
 * null, but not a literal 0 — and paid_amount is `default: 0` on the entity.
 * `$gt: 0` treats absent, null and 0 uniformly as "nothing was recorded"
 * (missing/null sort below numbers in aggregation comparisons).
 *
 * The payment_date check is wrapped in $ifNull because `$ne` against a
 * genuinely absent field evaluates to true in this MongoDB version.
 *
 * `effectiveAmount()` below is the in-memory twin of this expression; the two
 * MUST stay in lockstep — divergent copies of this rule are exactly what made
 * the dashboard's cards, charts and budget alerts disagree (TKN-64).
 */
export const EFFECTIVE_AMOUNT = {
  $cond: [
    {
      $and: [
        { $ne: [{ $ifNull: ['$payment_date', null] }, null] },
        { $gt: ['$paid_amount', 0] },
      ],
    },
    '$paid_amount',
    '$amount',
  ],
};

export function effectiveAmount(tx: EffectiveAmountFields): number {
  const paid = Number(tx.paid_amount);
  if (tx.payment_date && paid > 0) return paid;
  return Number(tx.amount || 0);
}
