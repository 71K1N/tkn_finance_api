import { ObjectId } from 'mongodb';
import { backfillPaidAmount } from './backfill-paid-amount.migration';

const NUBANK = new ObjectId('507f1f77bcf86cd799439031');
const ITAU = new ObjectId('507f1f77bcf86cd799439032');
const PAID_AT = new Date('2026-08-15T12:00:00.000Z');

/** Mirrors BACKFILL_PAID_AMOUNT_SELECTION's semantics for the fake collection. */
function selected(doc: Record<string, any>): boolean {
  const type = String(doc.type ?? '').toUpperCase();
  return (
    (type === 'INCOME' || type === 'EXPENSE') &&
    doc.payment_date !== undefined &&
    doc.payment_date !== null &&
    (doc.paid_amount === undefined ||
      doc.paid_amount === null ||
      doc.paid_amount <= 0)
  );
}

function makeClient(transactions: any[], accounts: any[]) {
  const state = {
    transactions: transactions.map((d) => ({ ...d })),
    accounts: accounts.map((d) => ({ ...d })),
  };
  const idIn = (filter: any, doc: any) =>
    !filter._id?.$in ||
    filter._id.$in.some((id: ObjectId) => id.equals(doc._id));

  const transactionCollection = {
    find: jest.fn(() => ({
      toArray: async () => state.transactions.filter(selected),
    })),
    updateMany: jest.fn(async (filter: any, pipeline: any[]) => {
      expect(pipeline).toEqual([{ $set: { paid_amount: '$amount' } }]);
      let modifiedCount = 0;
      for (const doc of state.transactions) {
        if (selected(doc) && idIn(filter, doc)) {
          doc.paid_amount = doc.amount;
          modifiedCount += 1;
        }
      }
      return { modifiedCount };
    }),
  };
  const accountCollection = {
    find: jest.fn((filter: any) => ({
      toArray: async () => state.accounts.filter((a) => idIn(filter, a)),
    })),
    updateOne: jest.fn(async (filter: any, update: any) => {
      const acc = state.accounts.find((a) => a._id.equals(filter._id));
      acc.balance += update.$inc.balance;
    }),
  };
  const session = {
    withTransaction: async (fn: () => Promise<void>) => fn(),
    endSession: jest.fn(async () => undefined),
  };
  const client = {
    db: () => ({
      collection: (name: string) =>
        name === 'transaction' ? transactionCollection : accountCollection,
    }),
    startSession: () => session,
  } as any;
  return { client, state, transactionCollection, accountCollection };
}

describe('backfillPaidAmount', () => {
  const fixtures = () => ({
    transactions: [
      // the two that need fixing, on Nubank
      {
        _id: new ObjectId(),
        type: 'EXPENSE',
        amount: 40,
        payment_date: PAID_AT,
        account_id: NUBANK,
      },
      {
        _id: new ObjectId(),
        type: 'EXPENSE',
        amount: 60,
        payment_date: PAID_AT,
        paid_amount: 0,
        account_id: NUBANK,
      },
      // an income with paid_amount null on Itaú
      {
        _id: new ObjectId(),
        type: 'INCOME',
        amount: 500,
        payment_date: PAID_AT,
        paid_amount: null,
        account_id: ITAU,
      },
      // left alone: already recorded, pending, transfer
      {
        _id: new ObjectId(),
        type: 'EXPENSE',
        amount: 100,
        payment_date: PAID_AT,
        paid_amount: 95,
        account_id: NUBANK,
      },
      {
        _id: new ObjectId(),
        type: 'EXPENSE',
        amount: 70,
        payment_date: null,
        account_id: NUBANK,
      },
      {
        _id: new ObjectId(),
        type: 'transfer',
        amount: 200,
        payment_date: PAID_AT,
        account_id: NUBANK,
      },
    ],
    accounts: [
      { _id: NUBANK, description: 'Nubank', balance: 1000 },
      { _id: ITAU, description: 'Itaú', balance: 2000 },
    ],
  });

  it('dry run reports the transactions and per-account adjustment without writing', async () => {
    const { transactions, accounts } = fixtures();
    const { client, state, transactionCollection, accountCollection } =
      makeClient(transactions, accounts);

    const result = await backfillPaidAmount(client, { dryRun: true });

    expect(result.transactions.map((t) => t.amount)).toEqual([40, 60, 500]);
    expect(result.accounts).toEqual([
      {
        accountId: NUBANK.toString(),
        description: 'Nubank',
        transactionCount: 2,
        delta: -100,
      },
      {
        accountId: ITAU.toString(),
        description: 'Itaú',
        transactionCount: 1,
        delta: 500,
      },
    ]);
    expect(result.modifiedCount).toBe(0);
    expect(transactionCollection.updateMany).not.toHaveBeenCalled();
    expect(accountCollection.updateOne).not.toHaveBeenCalled();
    expect(state.accounts.map((a) => a.balance)).toEqual([1000, 2000]);
  });

  it('applies paid_amount = amount and adjusts each account balance', async () => {
    const { transactions, accounts } = fixtures();
    const { client, state } = makeClient(transactions, accounts);

    const result = await backfillPaidAmount(client, { dryRun: false });

    expect(result.modifiedCount).toBe(3);
    expect(state.transactions.map((t) => t.paid_amount)).toEqual([
      40,
      60,
      500,
      95,
      undefined,
      undefined,
    ]);
    expect(state.accounts.map((a) => a.balance)).toEqual([900, 2500]);
  });

  it('ignores transfers and pending transactions', async () => {
    const { transactions, accounts } = fixtures();
    const { client, state } = makeClient(transactions, accounts);

    await backfillPaidAmount(client, { dryRun: false });

    const pending = state.transactions.find((t) => t.payment_date === null);
    const transfer = state.transactions.find((t) => t.type === 'transfer');
    expect(pending.paid_amount).toBeUndefined();
    expect(transfer.paid_amount).toBeUndefined();
  });

  it('is a no-op when run again', async () => {
    const { transactions, accounts } = fixtures();
    const { client, state, accountCollection } = makeClient(
      transactions,
      accounts,
    );

    await backfillPaidAmount(client, { dryRun: false });
    accountCollection.updateOne.mockClear();
    const again = await backfillPaidAmount(client, { dryRun: false });

    expect(again.transactions).toHaveLength(0);
    expect(again.modifiedCount).toBe(0);
    expect(accountCollection.updateOne).not.toHaveBeenCalled();
    expect(state.accounts.map((a) => a.balance)).toEqual([900, 2500]);
  });

  it('aborts without touching balances when a selected document changed meanwhile', async () => {
    const { transactions, accounts } = fixtures();
    const { client, state, transactionCollection, accountCollection } =
      makeClient(transactions, accounts);
    transactionCollection.updateMany.mockResolvedValueOnce({
      modifiedCount: 2,
    });

    await expect(backfillPaidAmount(client, { dryRun: false })).rejects.toThrow(
      /aborting/,
    );
    expect(accountCollection.updateOne).not.toHaveBeenCalled();
    expect(state.accounts.map((a) => a.balance)).toEqual([1000, 2000]);
  });
});
