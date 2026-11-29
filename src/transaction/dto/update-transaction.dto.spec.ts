import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateTransactionDto } from './update-transaction.dto';

describe('UpdateTransactionDto', () => {
  it.each([0, -5])(
    'rejects a non-positive paid_amount (%p), inherited from create',
    (paid_amount) => {
      const errors = validateSync(
        plainToInstance(UpdateTransactionDto, { paid_amount }),
      );

      expect(errors.some((e) => e.property === 'paid_amount')).toBe(true);
    },
  );

  it('accepts an edit without paid_amount', () => {
    const errors = validateSync(
      plainToInstance(UpdateTransactionDto, { name: 'Mercado' }),
    );

    expect(errors).toHaveLength(0);
  });
});
