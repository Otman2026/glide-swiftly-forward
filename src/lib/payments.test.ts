// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  allocateSupplierPayment,
  checkPayment,
  paymentEffect,
  supplierBalance,
  totalSupplierDebt,
  totalTreasury,
  treasuryBalance,
} from "./payments";

// Hand reference: supplier A obligations 6000 (due Jan) + 4000 (due Feb),
// payments out 7000 from cash. Debt = 10000-7000 = 3000, advance 0.
// Supplier B obligation 2000, paid 2500 from bank -> remaining 0, advance 500.
// Cash opening 10000, out 7000, customer receipt in 5000 -> 8000.
// Bank opening 3000, out 2500 -> 500. Total treasury 8500.
const obligations = [
  { id: "o1", supplierId: "A", amount: 6000, dueDate: "2027-01-10" },
  { id: "o2", supplierId: "A", amount: 4000, dueDate: "2027-02-10" },
  { id: "o3", supplierId: "B", amount: 2000, dueDate: "2027-01-05" },
  { id: "o4", supplierId: "A", amount: 9999, cancelled: true },
];
const payments = [
  {
    id: "p1",
    direction: "out",
    amount: 6000,
    treasuryAccountId: "cash1",
    supplierId: "A",
    obligationId: "o1",
  },
  {
    id: "p2",
    direction: "out",
    amount: 1000,
    treasuryAccountId: "cash1",
    supplierId: "A",
    obligationId: "o2",
  },
  {
    id: "p3",
    direction: "out",
    amount: 2500,
    treasuryAccountId: "bank1",
    supplierId: "B",
    obligationId: "o3",
  },
  {
    id: "p4",
    direction: "in",
    amount: 5000,
    treasuryAccountId: "cash1",
    customerId: "C",
    invoiceId: "i1",
  },
];
const accounts = [
  { id: "cash1", kind: "cash", name: "الصندوق", openingBalance: 10000 },
  { id: "bank1", kind: "bank", name: "البنك", openingBalance: 3000 },
];

describe("supplier debt engine", () => {
  test("remaining and advance are separate, never netted", () => {
    expect(supplierBalance("A", obligations, payments)).toEqual({
      supplierId: "A",
      totalOwed: 10000,
      totalPaid: 7000,
      remaining: 3000,
      advance: 0,
    });
    expect(supplierBalance("B", obligations, payments)).toEqual({
      supplierId: "B",
      totalOwed: 2000,
      totalPaid: 2500,
      remaining: 0,
      advance: 500,
    });
    expect(totalSupplierDebt(obligations, payments)).toEqual({ remaining: 3000, advance: 500 });
  });

  test("treasury moves once per payment, in and out", () => {
    expect(treasuryBalance(accounts[0], payments).balance).toBe(8000);
    expect(treasuryBalance(accounts[1], payments).balance).toBe(500);
    expect(totalTreasury(accounts, payments)).toEqual({ cash: 8000, bank: 500, total: 8500 });
  });

  test("lump payment allocates oldest due first, leftover is advance", () => {
    // A still owes 3000 on o2; paying 3500 clears it and leaves 500 advance.
    const r = allocateSupplierPayment(
      3500,
      obligations.filter((o) => o.supplierId === "A"),
      payments,
    );
    expect(r.allocations).toEqual([{ obligationId: "o2", amount: 3000, remainingAfter: 0 }]);
    expect(r.advance).toBe(500);
    // Two open invoices, one payment clears first + part of second.
    const r2 = allocateSupplierPayment(
      7000,
      obligations.filter((o) => o.supplierId === "A"),
      [],
    );
    expect(r2.allocations).toEqual([
      { obligationId: "o1", amount: 6000, remainingAfter: 0 },
      { obligationId: "o2", amount: 1000, remainingAfter: 3000 },
    ]);
    expect(r2.advance).toBe(0);
  });

  test("payment is not a second expense (no double count)", () => {
    const e = paymentEffect({ obligationAmount: 4000, paymentAmount: 4000, treasuryBefore: 9000 });
    expect(e.operatingCostAfterObligation).toBe(4000);
    expect(e.operatingCostAfterPayment).toBe(4000);
    expect(e.debtAfterPayment).toBe(0);
    expect(e.treasuryAfterPayment).toBe(5000);
  });

  test("checkPayment rejects zero and warns without inventing funds", () => {
    expect(checkPayment({ amount: 0, treasuryBalanceBefore: 100 }).ok).toBe(false);
    const low = checkPayment({
      amount: 5000,
      treasuryBalanceBefore: 1000,
      supplierRemainingBefore: 3000,
    });
    expect(low.ok).toBe(true);
    expect(low.warnings.length).toBe(2);
  });
});
