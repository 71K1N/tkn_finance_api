import { EFFECTIVE_AMOUNT, effectiveAmount } from './effective-amount';

type Doc = {
  type?: string;
  amount: number;
  payment_date?: Date | null;
  paid_amount?: number | null;
};

/**
 * Evaluates the subset of aggregation operators EFFECTIVE_AMOUNT uses, with
 * Mongo's comparison semantics (missing/null sort below every number), so the
 * expression is checked by behaviour rather than by shape.
 */
const evalExpr = (expr: any, doc: Record<string, any>): any => {
  if (typeof expr === 'string' && expr.startsWith('$')) {
    return doc[expr.slice(1)];
  }
  if (expr === null || typeof expr !== 'object' || expr instanceof Date) {
    return expr;
  }
  const [op] = Object.keys(expr);
  const args = expr[op];
  const rank = (v: any) => (v === undefined || v === null ? -Infinity : v);
  switch (op) {
    case '$cond': {
      const [cond, then, otherwise] = args;
      return evalExpr(evalExpr(cond, doc) ? then : otherwise, doc);
    }
    case '$and':
      return args.every((a: any) => evalExpr(a, doc));
    case '$ifNull': {
      const v = evalExpr(args[0], doc);
      return v === undefined || v === null ? evalExpr(args[1], doc) : v;
    }
    case '$ne': {
      const [a, b] = args.map((x: any) => evalExpr(x, doc));
      return (a ?? null) !== (b ?? null);
    }
    case '$gt': {
      const [a, b] = args.map((x: any) => evalExpr(x, doc));
      return rank(a) > rank(b);
    }
    default:
      throw new Error(`Unsupported operator ${op}`);
  }
};

/** Asserts the Mongo expression and the TS function agree, and returns the value. */
const valueOf = (doc: Doc): number => {
  const fromAggregation = evalExpr(EFFECTIVE_AMOUNT, doc);
  expect(effectiveAmount(doc)).toBe(fromAggregation);
  return fromAggregation;
};

const PAID_AT = new Date('2026-08-15T12:00:00.000Z');

describe('effective amount', () => {
  it('a paid transaction with a divergent paid amount is worth what was paid', () => {
    expect(
      valueOf({ amount: 100, payment_date: PAID_AT, paid_amount: 95 }),
    ).toBe(95);
  });

  it('can also be worth more than planned (interest)', () => {
    expect(
      valueOf({ amount: 100, payment_date: PAID_AT, paid_amount: 120 }),
    ).toBe(120);
  });

  it.each([
    ['absent', {}],
    ['null', { paid_amount: null }],
    ['zero', { paid_amount: 0 }],
  ])(
    'a paid transaction with paid_amount %s falls back to amount',
    (_label, extra) => {
      expect(valueOf({ amount: 100, payment_date: PAID_AT, ...extra })).toBe(
        100,
      );
    },
  );

  it('a pending transaction is worth amount', () => {
    expect(valueOf({ amount: 100 })).toBe(100);
    expect(valueOf({ amount: 100, payment_date: null })).toBe(100);
  });

  it('a pending transaction ignores a paid_amount left over from an undone payment', () => {
    expect(valueOf({ amount: 100, payment_date: null, paid_amount: 95 })).toBe(
      100,
    );
    expect(valueOf({ amount: 100, paid_amount: 95 })).toBe(100);
  });

  describe('report scenarios', () => {
    const sum = (docs: Doc[]) => docs.reduce((t, d) => t + valueOf(d), 0);

    it('summary ALL mixing a paid (100 → 95) and a pending (50) expense totals 145', () => {
      expect(
        sum([
          { amount: 100, payment_date: PAID_AT, paid_amount: 95 },
          { amount: 50 },
        ]),
      ).toBe(145);
    });

    it('a budget with an expense planned at 85 and paid at 92 has spent 92', () => {
      expect(
        sum([{ amount: 85, payment_date: PAID_AT, paid_amount: 92 }]),
      ).toBe(92);
    });
  });
});
