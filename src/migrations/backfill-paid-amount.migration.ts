import { MongoClient, ObjectId } from 'mongodb';

export interface BackfillPaidAmountTransaction {
  id: string;
  name: string | null;
  type: string;
  amount: number;
  accountId: string | null;
}

export interface BackfillPaidAmountAccountAdjustment {
  accountId: string;
  description: string | null;
  transactionCount: number;
  /** Signed balance change: +amount per income, -amount per expense. */
  delta: number;
}

export interface BackfillPaidAmountResult {
  dryRun: boolean;
  transactions: BackfillPaidAmountTransaction[];
  accounts: BackfillPaidAmountAccountAdjustment[];
  modifiedCount: number;
}

/**
 * Paid INCOME/EXPENSE transactions that never recorded what was paid. Writes now
 * always record paid_amount on a paid transaction (TKN-64), so after this runs no
 * document matches anymore — the selection itself is the idempotency guard.
 * `type` is matched case-insensitively because the service compares it that way.
 */
export const BACKFILL_PAID_AMOUNT_SELECTION = {
  type: { $in: ['INCOME', 'EXPENSE', 'income', 'expense'] },
  payment_date: { $exists: true, $ne: null },
  $or: [
    { paid_amount: { $exists: false } },
    { paid_amount: null },
    { paid_amount: { $lte: 0 } },
  ],
};

/**
 * Records paid_amount = amount on every selected transaction and applies to each
 * account the balance effect those payments never had (balanceEffect used to
 * value them at 0). With `dryRun`, only reports what would change.
 *
 * Everything runs in one Mongo transaction, so a failure leaves neither
 * transactions nor balances half-updated.
 */
export async function backfillPaidAmount(
  client: MongoClient,
  { dryRun }: { dryRun: boolean },
): Promise<BackfillPaidAmountResult> {
  const db = client.db();
  const transactionCollection = db.collection('transaction');
  const accountCollection = db.collection('bank_account');

  const docs = await transactionCollection
    .find(BACKFILL_PAID_AMOUNT_SELECTION, {
      projection: { _id: 1, name: 1, type: 1, amount: 1, account_id: 1 },
    })
    .toArray();

  const transactions: BackfillPaidAmountTransaction[] = docs.map((d) => ({
    id: d._id.toString(),
    name: d.name ?? null,
    type: String(d.type).toUpperCase(),
    amount: Number(d.amount) || 0,
    accountId: d.account_id ? d.account_id.toString() : null,
  }));

  const byAccount = new Map<string, { count: number; delta: number }>();
  for (const tx of transactions) {
    if (!tx.accountId) continue;
    const entry = byAccount.get(tx.accountId) ?? { count: 0, delta: 0 };
    entry.count += 1;
    entry.delta += tx.type === 'INCOME' ? tx.amount : -tx.amount;
    byAccount.set(tx.accountId, entry);
  }

  const accountDocs = byAccount.size
    ? await accountCollection
        .find(
          {
            _id: {
              $in: [...byAccount.keys()].map((id) =>
                ObjectId.createFromHexString(id),
              ),
            },
          },
          { projection: { _id: 1, description: 1 } },
        )
        .toArray()
    : [];
  const descriptionById = new Map(
    accountDocs.map((a) => [a._id.toString(), a.description ?? null]),
  );

  const accounts: BackfillPaidAmountAccountAdjustment[] = [
    ...byAccount.entries(),
  ].map(([accountId, { count, delta }]) => ({
    accountId,
    description: descriptionById.get(accountId) ?? null,
    transactionCount: count,
    delta,
  }));

  if (dryRun || transactions.length === 0) {
    return { dryRun, transactions, accounts, modifiedCount: 0 };
  }

  let modifiedCount = 0;
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      // Re-applying the selection inside the transaction catches a document fixed
      // concurrently; the balance deltas were computed from the full selection,
      // so any mismatch aborts instead of adjusting a balance twice.
      const result = await transactionCollection.updateMany(
        {
          ...BACKFILL_PAID_AMOUNT_SELECTION,
          _id: { $in: docs.map((d) => d._id) },
        },
        [{ $set: { paid_amount: '$amount' } }],
        { session },
      );
      if (result.modifiedCount !== docs.length) {
        throw new Error(
          `Expected to update ${docs.length} transaction(s) but updated ${result.modifiedCount}; aborting so no balance is adjusted. Re-run the migration.`,
        );
      }
      modifiedCount = result.modifiedCount;

      for (const { accountId, delta } of accounts) {
        if (delta === 0) continue;
        await accountCollection.updateOne(
          { _id: ObjectId.createFromHexString(accountId) },
          { $inc: { balance: delta } },
          { session },
        );
      }
    });
  } finally {
    await session.endSession();
  }

  return { dryRun, transactions, accounts, modifiedCount };
}
