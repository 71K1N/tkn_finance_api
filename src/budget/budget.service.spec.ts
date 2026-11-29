import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ObjectId } from 'mongodb';
import { BudgetService } from './budget.service';
import { Budget } from './entities/budget.entity';
import { AlertLevel, BudgetAlert } from './entities/budget-alert.entity';
import { Transaction } from '../transaction/entities/transaction.entity';
import { Subcategory } from '../subcategory/entities/subcategory.entity';
import { WebhookService } from '../webhook/webhook.service';
import { WebhookEventType } from '../webhook/entities/webhook-subscription.entity';

describe('BudgetService spending (effective amount)', () => {
  let service: BudgetService;
  let budget: Record<string, any>;
  let transactions: Partial<Transaction>[];
  const emitEvent = jest.fn().mockResolvedValue(undefined);

  const budgetId = ObjectId.createFromHexString('507f1f77bcf86cd799439021');
  const paidAt = new Date('2026-08-15T12:00:00.000Z');

  beforeEach(async () => {
    jest.clearAllMocks();
    budget = {
      id: budgetId,
      userId: 7,
      categoryId: ObjectId.createFromHexString('507f1f77bcf86cd799439022'),
      month: '2026-08',
      amount: 100,
      spent: 0,
    };
    transactions = [];

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BudgetService,
        {
          provide: getRepositoryToken(Budget),
          useValue: {
            findOne: jest.fn(async () => budget),
            save: jest.fn(async (b) => b),
          },
        },
        {
          provide: getRepositoryToken(BudgetAlert),
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            create: jest.fn((a) => a),
            save: jest.fn(async (a) => a),
          },
        },
        {
          provide: getRepositoryToken(Transaction),
          useValue: { find: jest.fn(async () => transactions) },
        },
        {
          provide: getRepositoryToken(Subcategory),
          useValue: {
            find: jest.fn().mockResolvedValue([
              {
                id: ObjectId.createFromHexString('507f1f77bcf86cd799439023'),
              },
            ]),
          },
        },
        { provide: WebhookService, useValue: { emitEvent } },
      ],
    }).compile();

    service = module.get(BudgetService);
  });

  it('counts a paid expense at what was paid, not at its planned amount', async () => {
    transactions = [{ amount: 100, payment_date: paidAt, paid_amount: 95 }];

    await expect(service.calculateSpent(budgetId)).resolves.toBe(95);
  });

  it('falls back to amount for a paid expense without a recorded paid amount', async () => {
    transactions = [{ amount: 40, payment_date: paidAt, paid_amount: 0 }];

    await expect(service.calculateSpent(budgetId)).resolves.toBe(40);
  });

  it('emits the 90% warning when an expense planned at 85 is paid at 92', async () => {
    transactions = [{ amount: 85, payment_date: paidAt, paid_amount: 92 }];

    const saved = await service.updateSpent(budgetId);

    expect(saved.spent).toBe(92);
    expect(emitEvent).toHaveBeenCalledWith(
      WebhookEventType.BUDGET_THRESHOLD_WARNING,
      7,
      expect.objectContaining({ spent: 92, alertLevel: AlertLevel.WARNING }),
    );
  });
});
