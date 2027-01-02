// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  contractSummary,
  costCenterTotals,
  finesSalariesDefinition,
  receivablesAging,
  vatReport,
  type FinanceInvoiceRow,
} from "./finance-reports";

describe("receivablesAging", () => {
  test("hand reference: every bucket, boundaries, exclusions and separate advance", () => {
    // As of 2027-01-31, by hand:
    // current: (12000-5000) due today + 1000 with no due date = 8000.
    // 1-30: 1000 at 1 day + 2000 at 30 days = 3000.
    // 31-60: 3000 at 31 days + 4000 at 60 days = 7000.
    // 61-90: 5000 at 61 days + 6000 at 90 days = 11000.
    // 90+: 7000 at 91 days.
    // Bucket sum = 8000+3000+7000+11000+7000 = 36000.
    // The 13000 paid on a 12000 invoice is a separate 1000 advance; it does
    // not reduce the 36000 receivable. Draft/cancelled/archived/paid rows add 0.
    const invoices: FinanceInvoiceRow[] = [
      { total: 12000, paid_amount: 5000, status: "partial", due_date: "2027-01-31" },
      { total: 1000, paid_amount: 0, status: "sent", due_date: null },
      { total: 1000, paid_amount: 0, status: "overdue", due_date: "2027-01-30" },
      { total: 2000, paid_amount: 0, status: "sent", due_date: "2027-01-01" },
      { total: 3000, paid_amount: 0, status: "sent", due_date: "2026-12-31" },
      { total: 4000, paid_amount: 0, status: "sent", due_date: "2026-12-02" },
      { total: 5000, paid_amount: 0, status: "sent", due_date: "2026-12-01" },
      { total: 6000, paid_amount: 0, status: "sent", due_date: "2026-11-02" },
      { total: 7000, paid_amount: 0, status: "sent", due_date: "2026-11-01" },
      { total: 12000, paid_amount: 13000, status: "paid", due_date: "2026-10-01" },
      { total: 9000, paid_amount: 0, status: "draft", due_date: "2026-10-01" },
      { total: 8000, paid_amount: 0, status: "cancelled", due_date: "2026-10-01" },
      {
        total: 6000,
        paid_amount: 0,
        status: "sent",
        due_date: "2026-10-01",
        archived_at: "2027-01-15T00:00:00Z",
      },
      { total: 4000, paid_amount: 4000, status: "paid", due_date: "2026-10-01" },
    ];

    const result = receivablesAging(invoices, "2027-01-31");

    expect(result).toEqual({
      asOf: "2027-01-31",
      buckets: {
        current: { amount: 8000, count: 2 },
        days1To30: { amount: 3000, count: 2 },
        days31To60: { amount: 7000, count: 2 },
        days61To90: { amount: 11000, count: 2 },
        days90Plus: { amount: 7000, count: 1 },
      },
      totalReceivables: 36000,
      advance: 1000,
      openInvoiceCount: 9,
      advanceInvoiceCount: 1,
    });
    expect(
      Object.values(result.buckets).reduce((sum, bucket) => sum + bucket.amount, 0),
    ).toBe(result.totalReceivables);
  });

  test("rejects an invalid as-of date instead of silently aging from today", () => {
    expect(() => receivablesAging([], "2027-02-30")).toThrow(RangeError);
  });
});

describe("vatReport", () => {
  const invoices: FinanceInvoiceRow[] = [
    // In period and issued: 2000 + 1000 = 3000 due. Boundaries are inclusive.
    { total: 12000, paid_amount: 0, status: "sent", issue_date: "2027-01-01", tax_amount: 2000 },
    { total: 6000, paid_amount: 1000, status: "partial", issue_date: "2027-01-31", tax_amount: 1000 },
    // Excluded: outside period, draft and archived.
    { total: 5400, paid_amount: 0, status: "sent", issue_date: "2027-02-01", tax_amount: 900 },
    { total: 3000, paid_amount: 0, status: "draft", issue_date: "2027-01-10", tax_amount: 500 },
    {
      total: 4200,
      paid_amount: 0,
      status: "sent",
      issue_date: "2027-01-10",
      tax_amount: 700,
      archived_at: "2027-01-20T00:00:00Z",
    },
  ];

  test("declared expense tax_amount only; explicit zero is declared", () => {
    // By hand: due 3000, deductible 500+0=500, net 2500.
    const result = vatReport(
      invoices,
      [
        { amount: 3000, expense_date: "2027-01-15", tax_amount: 500 },
        { amount: 1000, expense_date: "2027-01-31", tax_amount: 0 },
        { amount: 9999, expense_date: "2027-02-01" },
      ],
      "2027-01-01",
      "2027-01-31",
    );

    expect(result).toEqual({
      from: "2027-01-01",
      to: "2027-01-31",
      due: 3000,
      deductible: 500,
      net: 2500,
      declaredMissing: false,
      invoiceCount: 2,
      expenseCount: 2,
      declaredExpenseCount: 2,
      missingExpenseCount: 0,
      knownDeductible: 500,
    });
  });

  test("missing expense tax_amount makes deductible and net null, never estimated", () => {
    // One declared 500 and one expense with no tax_amount. The known 500 is
    // only a subtotal; deductible/net stay null. Archived/outside rows do not
    // create a missing declaration.
    const result = vatReport(
      invoices,
      [
        { amount: 3000, expense_date: "2027-01-15", tax_amount: 500 },
        { amount: 2400, expense_date: "2027-01-16" },
        { amount: 1200, expense_date: "2027-01-17", archived: true },
        { amount: 1200, expense_date: "2026-12-31" },
      ],
      "2027-01-01",
      "2027-01-31",
    );

    expect(result.due).toBe(3000);
    expect(result.deductible).toBeNull();
    expect(result.net).toBeNull();
    expect(result.declaredMissing).toBe(true);
    expect(result.knownDeductible).toBe(500);
    expect(result.expenseCount).toBe(2);
    expect(result.declaredExpenseCount).toBe(1);
    expect(result.missingExpenseCount).toBe(1);
  });

  test("no in-period expenses means deductible zero, and reversed periods fail", () => {
    expect(vatReport(invoices, [], "2027-01-01", "2027-01-31")).toMatchObject({
      due: 3000,
      deductible: 0,
      net: 3000,
      declaredMissing: false,
    });
    expect(() => vatReport([], [], "2027-02-01", "2027-01-31")).toThrow(RangeError);
  });
});

describe("contractSummary", () => {
  const invoices: FinanceInvoiceRow[] = [
    { total: 60000, paid_amount: 45000, status: "partial" },
    { total: 30000, paid_amount: 35000, status: "paid" },
    { total: 10000, paid_amount: 0, status: "draft" },
    { total: 5000, paid_amount: 5000, status: "sent", archived_at: "2027-01-01T00:00:00Z" },
    { total: 7000, paid_amount: 7000, status: "cancelled" },
  ];

  test("hand reference: invoiced/collected/remaining/uninvoiced, advance separate", () => {
    // Issued only: invoiced 60000+30000=90000.
    // Collected capped per invoice: 45000+30000=75000.
    // Remaining 15000; the extra 5000 is advance, not collected or netted.
    // Contract 100000 - invoiced 90000 = 10000 uninvoiced.
    expect(contractSummary(100000, invoices)).toEqual({
      contractValue: 100000,
      invoiced: 90000,
      collected: 75000,
      remaining: 15000,
      advance: 5000,
      uninvoiced: 10000,
      overInvoiced: 0,
      invoiceCount: 2,
      countsAsRevenue: false,
    });
  });

  test("over-invoicing and unknown contract value are explicit", () => {
    expect(contractSummary(50000, invoices)).toMatchObject({
      uninvoiced: 0,
      overInvoiced: 40000,
    });
    expect(contractSummary(null, invoices)).toMatchObject({
      contractValue: null,
      uninvoiced: null,
      overInvoiced: null,
      invoiced: 90000,
    });
  });
});

describe("costCenterTotals", () => {
  test("hand reference: completed maintenance only, archived out, unassigned separate", () => {
    // Center A: expense 1000 + fuel 500 + completed maintenance 700
    //           + incident 300 = 2500. Scheduled maintenance 900 is out.
    //           Manual fuel expense 500 is out because fuel row counts it once.
    // Center B: expense 200; archived fuel 1000 and archived incident 999 out.
    // Unassigned: expense 400 + completed maintenance 100 + incident 50 = 550.
    // Total 2500+200+550=3250.
    // By type: expense 1600, fuel 500, maintenance 800, incident 350.
    const result = costCenterTotals([
      { type: "expense", cost_center_id: "A", amount: 1000, category: "insurance" },
      { type: "expense", cost_center_id: "A", amount: 500, category: "fuel" },
      { type: "fuel", cost_center_id: "A", amount: 500 },
      { type: "maintenance", cost_center_id: "A", amount: 700, status: "completed" },
      { type: "maintenance", cost_center_id: "A", amount: 900, status: "scheduled" },
      { type: "incident", cost_center_id: "A", amount: 300, status: "open" },
      { type: "expense", cost_center_id: "B", amount: 200, category: "rent" },
      {
        type: "fuel",
        cost_center_id: "B",
        amount: 1000,
        archived_at: "2027-01-01T00:00:00Z",
      },
      { type: "incident", cost_center_id: "B", amount: 999, archived: true },
      { type: "expense", cost_center_id: null, amount: 400, category: "salary" },
      { type: "maintenance", cost_center_id: " ", amount: 100, status: "completed" },
      { type: "incident", amount: 50 },
    ]);

    expect(result).toEqual({
      centers: [
        {
          costCenterId: "A",
          total: 2500,
          count: 4,
          byType: { expense: 1000, fuel: 500, maintenance: 700, incident: 300 },
        },
        {
          costCenterId: "B",
          total: 200,
          count: 1,
          byType: { expense: 200, fuel: 0, maintenance: 0, incident: 0 },
        },
      ],
      unassigned: {
        costCenterId: null,
        total: 550,
        count: 3,
        byType: { expense: 400, fuel: 0, maintenance: 100, incident: 50 },
      },
      total: 3250,
      count: 8,
      byType: { expense: 1600, fuel: 500, maintenance: 800, incident: 350 },
    });
  });
});

describe("finesSalariesDefinition", () => {
  test("hand reference totals are explicitly marked outside profit", () => {
    // Fines: 500 pending + 300 paid = 800; cancelled 900 and archived 200 out.
    // Salaries: net 7000 paid + net 6500 draft = 13500; archived 999 out.
    // Informational total = 14300, includedInProfit=false at every level.
    const result = finesSalariesDefinition({
      fines: [
        { fine_amount: 500, status: "pending" },
        { fine_amount: 300, status: "paid" },
        { fine_amount: 900, status: "cancelled" },
        { fine_amount: 200, status: "pending", archived: true },
      ],
      salaries: [
        { net_salary: 7000, status: "paid" },
        { net_salary: 6500, status: "draft" },
        { net_salary: 999, status: "paid", archived_at: "2027-01-01T00:00:00Z" },
      ],
    });

    expect(result.fines).toEqual({ total: 800, count: 2, includedInProfit: false });
    expect(result.salaries).toEqual({ total: 13500, count: 2, includedInProfit: false });
    expect(result.total).toBe(14300);
    expect(result.includedInProfit).toBe(false);
    expect(result.profitTreatment).toBe("excluded");
    expect(result.definition.includedInProfit).toBe(false);
  });

  test("empty input is zero and still outside profit", () => {
    expect(finesSalariesDefinition()).toMatchObject({
      fines: { total: 0, count: 0, includedInProfit: false },
      salaries: { total: 0, count: 0, includedInProfit: false },
      total: 0,
      includedInProfit: false,
    });
  });
});
