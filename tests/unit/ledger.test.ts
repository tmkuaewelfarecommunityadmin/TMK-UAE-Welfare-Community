import { describe, expect, it } from 'vitest';
import { fundAccounts, fundTransactions, ledgerEntries } from '../../src/db/schema.ts';
import {
  decimalStringToMinorUnits,
  fromMinorUnits,
  getAccountBalances,
  postBalancedTransaction,
  toMinorUnits,
} from '../../src/server/ledger.ts';

function createMockLedgerExecutor(options?: {
  existingTxn?: { id: string; transactionNumber: string } | null;
  accounts?: Array<{
    id: string;
    accountCode: string;
    accountName: string;
    accountNameTa: string;
    accountType: string;
    currencyCode: string;
  }>;
  sums?: Array<{ fundAccountId: string; side: string; total: string }>;
}) {
  const insertedTxns: any[] = [];
  const insertedLines: any[] = [];

  const defaultAccounts = options?.accounts ?? [
    {
      id: 'acc-1010',
      accountCode: '1010',
      accountName: 'India Bank Account (INR)',
      accountNameTa: 'இந்தியா வங்கி கணக்கு',
      accountType: 'asset',
      currencyCode: 'INR',
    },
    {
      id: 'acc-4010',
      accountCode: '4010',
      accountName: 'Member Contributions Income',
      accountNameTa: 'உறுப்பினர் சந்தா வருமானம்',
      accountType: 'income',
      currencyCode: 'INR',
    },
  ];

  const executor: any = {
    select: () => ({
      from: (table: unknown) => {
        if (table === fundTransactions) {
          return {
            where: () => ({
              limit: async () => (options?.existingTxn ? [options.existingTxn] : []),
            }),
          };
        }
        if (table === fundAccounts) {
          const promise: any = Promise.resolve(defaultAccounts);
          promise.orderBy = async () => defaultAccounts;
          return promise;
        }
        if (table === ledgerEntries) {
          const sums = options?.sums ?? [];
          return {
            groupBy: async () => sums,
            innerJoin: () => ({
              where: () => ({
                groupBy: async () => sums,
              }),
            }),
          };
        }
        return Promise.resolve([]);
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: any) => {
        if (table === fundTransactions) {
          const created = { id: 'txn-new-1', ...vals };
          insertedTxns.push(created);
          return {
            returning: async () => [created],
          };
        }
        if (table === ledgerEntries) {
          insertedLines.push(vals);
          return Promise.resolve([vals]);
        }
        return Promise.resolve([vals]);
      },
    }),
  };

  return { executor, insertedTxns, insertedLines };
}

describe('ledger accounting rules', () => {
  it('converts amounts to and from integer minor units safely', () => {
    expect(toMinorUnits(500)).toBe(50000);
    expect(toMinorUnits('1234.56')).toBe(123456);
    expect(toMinorUnits(19.999)).toBe(2000);
    expect(() => toMinorUnits('invalid')).toThrow('Invalid monetary amount.');
    expect(fromMinorUnits(50000)).toBe('500.00');
    expect(fromMinorUnits(123456)).toBe('1234.56');
    expect(decimalStringToMinorUnits('99999999999.99')).toBe(9999999999999);
    expect(decimalStringToMinorUnits('19.9950')).toBe(2000);
    expect(decimalStringToMinorUnits('-12.34')).toBe(-1234);
    expect(decimalStringToMinorUnits('0.0000')).toBe(0);
    expect(decimalStringToMinorUnits('1.25e2')).toBe(12500);
    expect(() => decimalStringToMinorUnits('NaN')).toThrow('Invalid monetary amount.');
  });

  it('returns existing transaction immediately on idempotency key hit', async () => {
    const { executor, insertedTxns } = createMockLedgerExecutor({
      existingTxn: { id: 'txn-existing', transactionNumber: 'TXN-202612-ABCDEF' },
    });

    const result = await postBalancedTransaction(executor, {
      transactionType: 'contribution_receipt',
      transactionDate: '2026-12-01',
      referenceType: 'payment_submission',
      referenceId: 'pay-1',
      description: 'Monthly contribution',
      idempotencyKey: 'approve-pay-1',
      lines: [],
    });

    expect(result).toEqual({
      transactionId: 'txn-existing',
      transactionNumber: 'TXN-202612-ABCDEF',
      idempotentHit: true,
    });
    expect(insertedTxns).toHaveLength(0);
  });

  it('rejects journals with fewer than 2 lines, non-positive amounts, or unbalanced totals', async () => {
    const { executor } = createMockLedgerExecutor();

    await expect(
      postBalancedTransaction(executor, {
        transactionType: 'inflow',
        transactionDate: '2026-12-01',
        referenceType: 'manual',
        description: 'Single line',
        idempotencyKey: 'k-1',
        lines: [
          {
            accountCode: '1010',
            side: 'debit',
            transactionAmountMinor: 10000,
            functionalAmountInrMinor: 10000,
            exchangeRateToInr: 1,
          },
        ],
      })
    ).rejects.toThrow('at least two balanced entries');

    await expect(
      postBalancedTransaction(executor, {
        transactionType: 'inflow',
        transactionDate: '2026-12-01',
        referenceType: 'manual',
        description: 'Zero amount',
        idempotencyKey: 'k-2',
        lines: [
          {
            accountCode: '1010',
            side: 'debit',
            transactionAmountMinor: 0,
            functionalAmountInrMinor: 10000,
            exchangeRateToInr: 1,
          },
          {
            accountCode: '4010',
            side: 'credit',
            transactionAmountMinor: 10000,
            functionalAmountInrMinor: 10000,
            exchangeRateToInr: 1,
          },
        ],
      })
    ).rejects.toThrow('strictly positive');

    await expect(
      postBalancedTransaction(executor, {
        transactionType: 'inflow',
        transactionDate: '2026-12-01',
        referenceType: 'manual',
        description: 'Unbalanced',
        idempotencyKey: 'k-3',
        lines: [
          {
            accountCode: '1010',
            side: 'debit',
            transactionAmountMinor: 50000,
            functionalAmountInrMinor: 50000,
            exchangeRateToInr: 1,
          },
          {
            accountCode: '4010',
            side: 'credit',
            transactionAmountMinor: 40000,
            functionalAmountInrMinor: 40000,
            exchangeRateToInr: 1,
          },
        ],
      })
    ).rejects.toThrow('Unbalanced journal entry');
  });

  it('posts balanced double-entry journal lines and fails on unknown account codes', async () => {
    const { executor, insertedTxns, insertedLines } = createMockLedgerExecutor();

    const res = await postBalancedTransaction(executor, {
      transactionType: 'contribution_receipt',
      transactionDate: '2026-12-01',
      referenceType: 'payment_submission',
      referenceId: 'pay-99',
      description: 'Member contribution verified',
      idempotencyKey: 'approve-pay-99',
      lines: [
        {
          accountCode: '1010',
          side: 'debit',
          transactionAmountMinor: 50000,
          functionalAmountInrMinor: 50000,
          exchangeRateToInr: 1,
        },
        {
          accountCode: '4010',
          side: 'credit',
          transactionAmountMinor: 50000,
          functionalAmountInrMinor: 50000,
          exchangeRateToInr: 1,
        },
      ],
    });

    expect(res.idempotentHit).toBe(false);
    expect(res.transactionNumber).toMatch(/^TXN-202612-[A-F0-9]{6}$/);
    expect(insertedTxns).toHaveLength(1);
    expect(insertedLines).toHaveLength(2);
    expect(insertedLines[0].functionalAmountInr).toBe('500.00');
    expect(insertedLines[1].side).toBe('credit');

    await expect(
      postBalancedTransaction(executor, {
        transactionType: 'inflow',
        transactionDate: '2026-12-01',
        referenceType: 'manual',
        description: 'Unknown account',
        idempotencyKey: 'k-bad-acct',
        lines: [
          {
            accountCode: '9999',
            side: 'debit',
            transactionAmountMinor: 10000,
            functionalAmountInrMinor: 10000,
            exchangeRateToInr: 1,
          },
          {
            accountCode: '4010',
            side: 'credit',
            transactionAmountMinor: 10000,
            functionalAmountInrMinor: 10000,
            exchangeRateToInr: 1,
          },
        ],
      })
    ).rejects.toThrow('Chart of account code 9999 not found.');
  });

  it('computes net balances using normal debit/credit account conventions', async () => {
    const { executor } = createMockLedgerExecutor({
      sums: [
        { fundAccountId: 'acc-1010', side: 'debit', total: '1500.0000' },
        { fundAccountId: 'acc-1010', side: 'credit', total: '300.0000' },
        { fundAccountId: 'acc-4010', side: 'credit', total: '1500.0000' },
      ],
    });

    const balances = await getAccountBalances(executor);
    const asset = balances.find((b) => b.accountCode === '1010')!;
    const income = balances.find((b) => b.accountCode === '4010')!;

    expect(asset.balance).toBe('1200.00');
    expect(income.balance).toBe('1500.00');
  });
});
