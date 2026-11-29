import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { MongoClient } from 'mongodb';
import * as dotenv from 'dotenv';
import { backfillPaidAmount } from './backfill-paid-amount.migration';

dotenv.config();

async function runMigration() {
  const dryRun = process.argv.includes('--dry-run');

  const dataSource = new DataSource({
    type: 'mongodb',
    url: process.env.MONGODB_URI,
    entities: ['src/**/*.entity.ts'],
    synchronize: false,
  });
  await dataSource.initialize();

  console.log('Connected to MongoDB.');
  console.log(
    `Starting migration: backfill paid_amount${dryRun ? ' (DRY RUN — nothing will be written)' : ''}...`,
  );

  // TypeORM ships its own duplicated mongodb typings that structurally conflict
  // with the real `mongodb` package's types — the `as any` here is a typing
  // workaround, not a runtime risk (see GroupExpenseService.create for precedent).
  const client = (dataSource.driver as any).queryRunner
    .databaseConnection as MongoClient;

  const result = await backfillPaidAmount(client, { dryRun });

  console.log(
    `${result.transactions.length} paid transaction(s) without paid_amount:`,
  );
  for (const tx of result.transactions) {
    console.log(
      `  ${tx.id}  ${tx.type.padEnd(7)}  ${tx.amount.toFixed(2).padStart(12)}  account=${tx.accountId ?? '-'}  ${tx.name ?? ''}`,
    );
  }

  console.log('Balance adjustment per account:');
  for (const acc of result.accounts) {
    const sign = acc.delta > 0 ? '+' : '';
    console.log(
      `  ${acc.accountId}  ${acc.description ?? ''}  (${acc.transactionCount} tx)  ${sign}${acc.delta.toFixed(2)}`,
    );
  }

  if (dryRun) {
    console.log('Dry run finished. Re-run without --dry-run to apply.');
  } else {
    console.log(`Recorded paid_amount on ${result.modifiedCount} document(s).`);
    console.log('Migration completed.');
  }
  await dataSource.destroy();
}

runMigration().catch((error) => {
  console.error('Migration failed:', error);
  process.exit(1);
});
