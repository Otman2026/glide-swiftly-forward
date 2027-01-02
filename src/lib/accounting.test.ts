// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  accrualRevenue, collectedCash, customerReceivable, invoiceStatusAfterPayment,
  monthlySeries, netProfit, operatingCost, customerAdvance, customerStatement, effectiveInvoiceStatus, expenseByCategory,
} from "./accounting";

// Hand reference: delivered order 10000 HT, invoice 12000 TTC paid 5000,
// fuel log 1000 + manual fuel expense 1000 (duplicate), manual salary 2000,
// completed maintenance 500, scheduled maintenance 900, incident 300.
const orders = [
  { price: 10000, status: "delivered", delivery_date: "2026-12-10" },
  { price: 4000, status: "pending" },
  { price: 7000, status: "cancelled" },
];
const invoices = [
  { total: 12000, paid_amount: 5000, status: "partial" },
  { total: 3000, paid_amount: 0, status: "draft" },
  { total: 2000, paid_amount: 2000, status: "cancelled" },
];
const expenses = [
  { amount: 1000, category: "fuel", expense_date: "2026-12-11" },
  { amount: 2000, category: "salary", expense_date: "2026-12-12" },
];
const fuel = [{ cost: 1000, date: "2026-12-11" }];
const maintenance = [
  { cost: 500, status: "completed", completed_date: "2026-12-13" },
  { cost: 900, status: "scheduled" },
];
const incidents = [{ repair_cost: 300, incident_date: "2026-12-14" }];

describe("unified accounting", () => {
  test("accrual revenue only delivered", () => expect(accrualRevenue(orders)).toBe(10000));
  test("collected cash issued only", () => expect(collectedCash(invoices)).toBe(5000));
  test("receivable issued only", () => expect(customerReceivable(invoices)).toBe(7000));
  test("cost counted once", () => {
    const c = operatingCost({ expenses, fuel, maintenance, incidents });
    expect(c).toEqual({ total: 3800, manual: 2000, fuel: 1000, maintenance: 500, incidents: 300 });
    expect(netProfit(accrualRevenue(orders), c.total)).toBe(6200);
  });
  test("payment status transitions", () => {
    expect(invoiceStatusAfterPayment(12000, 12000)).toBe("paid");
    expect(invoiceStatusAfterPayment(12000, 1)).toBe("partial");
    expect(invoiceStatusAfterPayment(12000, 0, "2020-01-01")).toBe("overdue");
    expect(invoiceStatusAfterPayment(12000, 0, "2999-01-01")).toBe("sent");
  });
  test("monthly series uses delivery date and unified cost", () => {
    const s = monthlySeries(orders, expenses, fuel, maintenance, incidents, 1, new Date("2026-12-31"));
    expect(s[0]).toEqual({ month: "2026-12", revenue: 10000, expenses: 3800, profit: 6200 });
    expect(expenseByCategory(expenses, 1000, 500, 300).reduce((a, [, v]) => a + v, 0)).toBe(3800);
  });
});

describe("statement, advance and overdue", () => {
  test("statement ignores draft/cancelled and counts partial paid_amount", () => {
    expect(customerStatement(invoices)).toEqual({ count: 1, invoiced: 12000, paid: 5000, due: 7000, advance: 0 });
  });
  test("overpayment is a separate advance, never netted", () => {
    const inv = [
      { total: 12000, paid_amount: 13000, status: "paid" },
      { total: 2000, paid_amount: 0, status: "sent" },
    ];
    expect(customerAdvance(inv)).toBe(1000);
    expect(customerReceivable(inv)).toBe(2000);
  });
  test("overdue is derived from due date and remaining", () => {
    const today = new Date("2027-01-02");
    expect(effectiveInvoiceStatus({ total: 100, paid_amount: 0, status: "sent", due_date: "2027-01-01" }, today)).toBe("overdue");
    expect(effectiveInvoiceStatus({ total: 100, paid_amount: 40, status: "partial", due_date: "2027-01-01" }, today)).toBe("partial");
    expect(effectiveInvoiceStatus({ total: 100, paid_amount: 100, status: "sent", due_date: "2027-01-01" }, today)).toBe("paid");
  });
});
