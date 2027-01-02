// Pure finance-report calculations for SAIFO TRANSPORT ERP.
//
// These functions only classify and total rows supplied by the caller. They
// do not fetch data and they never invent a missing tax amount. Invoice
// eligibility follows the unified accounting model: issued invoices only
// (sent/partial/paid/overdue), with draft/cancelled/archived rows excluded.

import { ISSUED_INVOICE_STATUSES } from "./accounting";

export type DateInput = string | Date;
export type NumericInput = number | string | null | undefined;

export interface FinanceInvoiceRow {
  total?: NumericInput;
  paid_amount?: NumericInput;
  status?: string | null;
  archived_at?: string | null;
  archived?: boolean | null;
  issue_date?: string | null;
  due_date?: string | null;
  tax_amount?: NumericInput;
}

export interface VatExpenseRow {
  amount?: NumericInput;
  expense_date?: string | null;
  tax_amount?: NumericInput;
  archived_at?: string | null;
  archived?: boolean | null;
}

const DAY_MS = 86_400_000;

function numeric(value: NumericInput): number {
  if (value === null || value === undefined || value === "") return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function hasDeclaredNumber(value: NumericInput): boolean {
  if (value === null || value === undefined || value === "") return false;
  return Number.isFinite(Number(value));
}

/** Round a monetary result to cents and normalize negative zero. */
function money(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function addMoney(left: number, right: number): number {
  return money(left + right);
}

function isArchived(row: { archived_at?: string | null; archived?: boolean | null }): boolean {
  return row.archived === true || Boolean(row.archived_at?.trim());
}

function isIssuedInvoice(invoice: FinanceInvoiceRow): boolean {
  return (
    !isArchived(invoice) &&
    (ISSUED_INVOICE_STATUSES as readonly string[]).includes(invoice.status ?? "")
  );
}

function issuedInvoices(
  invoices: readonly FinanceInvoiceRow[] | null | undefined,
): FinanceInvoiceRow[] {
  return (invoices ?? []).filter(isIssuedInvoice);
}

function invoiceTotal(invoice: FinanceInvoiceRow): number {
  return money(Math.max(numeric(invoice.total), 0));
}

function invoicePaid(invoice: FinanceInvoiceRow): number {
  return money(Math.max(numeric(invoice.paid_amount), 0));
}

interface CalendarDate {
  iso: string;
  epochDay: number;
}

function calendarDate(year: number, month: number, day: number): CalendarDate | null {
  const utc = Date.UTC(year, month - 1, day);
  const date = new Date(utc);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    iso: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    epochDay: utc / DAY_MS,
  };
}

/**
 * Parse a calendar date deterministically. A YYYY-MM-DD value is taken as
 * that calendar day; Date/datetime values are reduced to their UTC day.
 */
function parseCalendarDate(value: DateInput | null | undefined): CalendarDate | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return calendarDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (!value) return null;

  const text = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    return calendarDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]));
  }

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return calendarDate(
    parsed.getUTCFullYear(),
    parsed.getUTCMonth() + 1,
    parsed.getUTCDate(),
  );
}

function requiredCalendarDate(value: DateInput, label: string): CalendarDate {
  const parsed = parseCalendarDate(value);
  if (!parsed) throw new RangeError(`Invalid ${label} date`);
  return parsed;
}

// ---------------------------------------------------------------------------
// Receivables aging
// ---------------------------------------------------------------------------

export type ReceivablesAgingBucketKey =
  | "current"
  | "days1To30"
  | "days31To60"
  | "days61To90"
  | "days90Plus";

export interface ReceivablesAgingBucket {
  amount: number;
  count: number;
}

export interface ReceivablesAging {
  asOf: string;
  buckets: Record<ReceivablesAgingBucketKey, ReceivablesAgingBucket>;
  /** Exactly the sum of all five bucket amounts. */
  totalReceivables: number;
  /** Overpayments, reported separately and never netted against receivables. */
  advance: number;
  openInvoiceCount: number;
  advanceInvoiceCount: number;
}

function emptyAgingBuckets(): Record<ReceivablesAgingBucketKey, ReceivablesAgingBucket> {
  return {
    current: { amount: 0, count: 0 },
    days1To30: { amount: 0, count: 0 },
    days31To60: { amount: 0, count: 0 },
    days61To90: { amount: 0, count: 0 },
    days90Plus: { amount: 0, count: 0 },
  };
}

/**
 * Age issued, non-archived invoice balances by due_date.
 *
 * - current: due today, due in the future, or no usable due_date;
 * - days1To30 / days31To60 / days61To90: that many whole days overdue;
 * - days90Plus: more than 90 whole days overdue.
 *
 * Each balance is max(total - paid_amount, 0). An overpayment is an advance
 * in its own field and does not reduce another invoice's receivable.
 */
export function receivablesAging(
  invoices: readonly FinanceInvoiceRow[] | null | undefined,
  today: DateInput,
): ReceivablesAging {
  const asOf = requiredCalendarDate(today, "today");
  const buckets = emptyAgingBuckets();
  let advance = 0;
  let advanceInvoiceCount = 0;

  for (const invoice of issuedInvoices(invoices)) {
    const total = invoiceTotal(invoice);
    const paid = invoicePaid(invoice);
    const remaining = money(Math.max(total - paid, 0));
    const invoiceAdvance = money(Math.max(paid - total, 0));

    if (invoiceAdvance > 0) {
      advance = addMoney(advance, invoiceAdvance);
      advanceInvoiceCount += 1;
    }
    if (remaining <= 0) continue;

    const dueDate = parseCalendarDate(invoice.due_date);
    const daysOverdue = dueDate ? asOf.epochDay - dueDate.epochDay : 0;
    const key: ReceivablesAgingBucketKey =
      daysOverdue <= 0
        ? "current"
        : daysOverdue <= 30
          ? "days1To30"
          : daysOverdue <= 60
            ? "days31To60"
            : daysOverdue <= 90
              ? "days61To90"
              : "days90Plus";

    buckets[key].amount = addMoney(buckets[key].amount, remaining);
    buckets[key].count += 1;
  }

  const bucketList = Object.values(buckets);
  return {
    asOf: asOf.iso,
    buckets,
    totalReceivables: bucketList.reduce((sum, bucket) => addMoney(sum, bucket.amount), 0),
    advance,
    openInvoiceCount: bucketList.reduce((sum, bucket) => sum + bucket.count, 0),
    advanceInvoiceCount,
  };
}

// ---------------------------------------------------------------------------
// VAT report
// ---------------------------------------------------------------------------

export interface VatReport {
  from: string;
  to: string;
  /** Output VAT: tax_amount on issued invoices whose issue_date is in period. */
  due: number;
  /**
   * Deductible input VAT. This is null when at least one in-period,
   * non-archived expense has no declared tax_amount: a partial subtotal must
   * not be presented as the deductible total.
   */
  deductible: number | null;
  /** due - deductible, or null while deductible is unknown. Negative = credit. */
  net: number | null;
  declaredMissing: boolean;
  invoiceCount: number;
  expenseCount: number;
  declaredExpenseCount: number;
  missingExpenseCount: number;
  /** Subtotal of declared expense tax_amount values only; not a deductible total when declaredMissing. */
  knownDeductible: number;
}

/**
 * VAT for an inclusive calendar period.
 *
 * Output VAT comes only from issued, non-archived invoices in the period.
 * Input VAT is taken only from an expense's declared tax_amount. The current
 * expenses table has no tax_amount column, so rows without that field make
 * deductible/net null and declaredMissing true instead of estimating VAT
 * from the expense amount or a tax rate. An explicit tax_amount of 0 is a
 * declaration and is not missing.
 */
export function vatReport(
  invoices: readonly FinanceInvoiceRow[] | null | undefined,
  expenses: readonly VatExpenseRow[] | null | undefined,
  from: DateInput,
  to: DateInput,
): VatReport {
  const periodFrom = requiredCalendarDate(from, "from");
  const periodTo = requiredCalendarDate(to, "to");
  if (periodFrom.epochDay > periodTo.epochDay) {
    throw new RangeError("VAT period start must not be after its end");
  }
  const inPeriod = (value: string | null | undefined) => {
    const date = parseCalendarDate(value);
    return Boolean(date && date.epochDay >= periodFrom.epochDay && date.epochDay <= periodTo.epochDay);
  };

  const periodInvoices = issuedInvoices(invoices).filter((invoice) => inPeriod(invoice.issue_date));
  const due = periodInvoices.reduce(
    (sum, invoice) => addMoney(sum, numeric(invoice.tax_amount)),
    0,
  );

  const periodExpenses = (expenses ?? []).filter(
    (expense) => !isArchived(expense) && inPeriod(expense.expense_date),
  );
  let knownDeductible = 0;
  let declaredExpenseCount = 0;
  let missingExpenseCount = 0;

  for (const expense of periodExpenses) {
    if (hasDeclaredNumber(expense.tax_amount)) {
      knownDeductible = addMoney(knownDeductible, numeric(expense.tax_amount));
      declaredExpenseCount += 1;
    } else {
      missingExpenseCount += 1;
    }
  }

  const declaredMissing = missingExpenseCount > 0;
  const deductible = declaredMissing ? null : knownDeductible;
  return {
    from: periodFrom.iso,
    to: periodTo.iso,
    due,
    deductible,
    net: deductible === null ? null : money(due - deductible),
    declaredMissing,
    invoiceCount: periodInvoices.length,
    expenseCount: periodExpenses.length,
    declaredExpenseCount,
    missingExpenseCount,
    knownDeductible,
  };
}

// ---------------------------------------------------------------------------
// Contract summary
// ---------------------------------------------------------------------------

export interface ContractSummary {
  contractValue: number | null;
  invoiced: number;
  /** Cash applied to issued invoices, capped per invoice at its total. */
  collected: number;
  remaining: number;
  /** Overpayments, kept separate from collected/remaining. */
  advance: number;
  uninvoiced: number | null;
  overInvoiced: number | null;
  invoiceCount: number;
  /** A contract/invoice summary is not accrual revenue and must not be added to it. */
  countsAsRevenue: false;
}

/**
 * Summarize issued, non-archived invoices supplied for one contract.
 * The caller is responsible for selecting that contract's invoices; this
 * function does not turn contract value or invoiced amounts into revenue.
 */
export function contractSummary(
  contractValue: NumericInput,
  invoices: readonly FinanceInvoiceRow[] | null | undefined,
): ContractSummary {
  const issued = issuedInvoices(invoices);
  let invoiced = 0;
  let collected = 0;
  let remaining = 0;
  let advance = 0;

  for (const invoice of issued) {
    const total = invoiceTotal(invoice);
    const paid = invoicePaid(invoice);
    invoiced = addMoney(invoiced, total);
    collected = addMoney(collected, Math.min(paid, total));
    remaining = addMoney(remaining, Math.max(total - paid, 0));
    advance = addMoney(advance, Math.max(paid - total, 0));
  }

  const value = hasDeclaredNumber(contractValue)
    ? money(Math.max(numeric(contractValue), 0))
    : null;
  return {
    contractValue: value,
    invoiced,
    collected,
    remaining,
    advance,
    uninvoiced: value === null ? null : money(Math.max(value - invoiced, 0)),
    overInvoiced: value === null ? null : money(Math.max(invoiced - value, 0)),
    invoiceCount: issued.length,
    countsAsRevenue: false,
  };
}

// ---------------------------------------------------------------------------
// Cost-center totals
// ---------------------------------------------------------------------------

export type CostCenterRowType = "expense" | "fuel" | "maintenance" | "incident";

export interface CostCenterRow {
  type: CostCenterRowType;
  cost_center_id?: string | null;
  amount?: NumericInput;
  status?: string | null;
  archived_at?: string | null;
  archived?: boolean | null;
  /**
   * For expense rows only. Manual fuel/maintenance expenses are excluded
   * because those costs are counted once through fuel/maintenance rows,
   * matching operatingCost in accounting.ts.
   */
  category?: string | null;
}

export interface CostCenterBucket {
  costCenterId: string | null;
  total: number;
  count: number;
  byType: Record<CostCenterRowType, number>;
}

export interface CostCenterTotals {
  /** Assigned centers, sorted by total descending then id ascending. */
  centers: CostCenterBucket[];
  unassigned: CostCenterBucket;
  total: number;
  count: number;
  byType: Record<CostCenterRowType, number>;
}

function emptyCostByType(): Record<CostCenterRowType, number> {
  return { expense: 0, fuel: 0, maintenance: 0, incident: 0 };
}

function emptyCostBucket(costCenterId: string | null): CostCenterBucket {
  return { costCenterId, total: 0, count: 0, byType: emptyCostByType() };
}

/**
 * Total unified cost rows by cost center.
 *
 * The caller maps each source amount to `amount` (expenses.amount,
 * fuel_logs.cost, maintenance_records.cost, incidents.repair_cost).
 * Archived rows are excluded, maintenance counts only when completed, and
 * a missing/blank cost_center_id goes to `unassigned`, never to a center.
 */
export function costCenterTotals(
  rows: readonly CostCenterRow[] | null | undefined,
): CostCenterTotals {
  const centers = new Map<string, CostCenterBucket>();
  const unassigned = emptyCostBucket(null);
  const byType = emptyCostByType();
  let total = 0;
  let count = 0;

  for (const row of rows ?? []) {
    if (isArchived(row)) continue;
    if (!Object.prototype.hasOwnProperty.call(byType, row.type)) continue;
    if (row.type === "maintenance" && row.status?.trim().toLowerCase() !== "completed") continue;
    if (
      row.type === "expense" &&
      (row.category === "fuel" || row.category === "maintenance")
    ) {
      continue;
    }

    const amount = money(numeric(row.amount));
    const centerId = row.cost_center_id?.trim() || null;
    let bucket = unassigned;
    if (centerId) {
      bucket = centers.get(centerId) ?? emptyCostBucket(centerId);
      centers.set(centerId, bucket);
    }

    bucket.total = addMoney(bucket.total, amount);
    bucket.byType[row.type] = addMoney(bucket.byType[row.type], amount);
    bucket.count += 1;
    byType[row.type] = addMoney(byType[row.type], amount);
    total = addMoney(total, amount);
    count += 1;
  }

  return {
    centers: [...centers.values()].sort(
      (a, b) =>
        b.total - a.total ||
        String(a.costCenterId).localeCompare(String(b.costCenterId)),
    ),
    unassigned,
    total,
    count,
    byType,
  };
}

// ---------------------------------------------------------------------------
// Fines and salaries: informational totals outside profit
// ---------------------------------------------------------------------------

export interface FineRow {
  fine_amount?: NumericInput;
  amount?: NumericInput;
  status?: string | null;
  archived_at?: string | null;
  archived?: boolean | null;
}

export interface SalaryRow {
  net_salary?: NumericInput;
  amount?: NumericInput;
  status?: string | null;
  archived_at?: string | null;
  archived?: boolean | null;
}

export const FINES_SALARIES_DEFINITION = {
  includedInProfit: false,
  profitTreatment: "excluded",
  finesSource: "violations.fine_amount",
  salariesSource: "payroll.net_salary",
  note: "مجاميع إخبارية خارج حساب الربح؛ لا تُضاف إلى المصاريف حتى لا تُحسب الرواتب مرتين ولا تدخل الغرامات في الربح.",
} as const;

export interface FinesSalariesTotals {
  fines: { total: number; count: number; includedInProfit: false };
  salaries: { total: number; count: number; includedInProfit: false };
  total: number;
  includedInProfit: false;
  profitTreatment: "excluded";
  definition: typeof FINES_SALARIES_DEFINITION;
}

/**
 * Total fines and payroll for display/reporting only.
 *
 * Cancelled/archived rows are excluded. The result is explicitly marked
 * outside profit: salary cost already enters operating cost through manual
 * salary expenses, so adding payroll again would double-count it, and fines
 * are not added to the profit calculation under this definition. The caller
 * supplies the period/scope selection.
 */
export function finesSalariesDefinition(input?: {
  fines?: readonly FineRow[] | null;
  salaries?: readonly SalaryRow[] | null;
} | null): FinesSalariesTotals {
  const liveFines = (input?.fines ?? []).filter(
    (row) => !isArchived(row) && row.status?.trim().toLowerCase() !== "cancelled",
  );
  const liveSalaries = (input?.salaries ?? []).filter(
    (row) => !isArchived(row) && row.status?.trim().toLowerCase() !== "cancelled",
  );
  const finesTotal = liveFines.reduce(
    (sum, row) => addMoney(sum, numeric(row.fine_amount ?? row.amount)),
    0,
  );
  const salariesTotal = liveSalaries.reduce(
    (sum, row) => addMoney(sum, numeric(row.net_salary ?? row.amount)),
    0,
  );

  return {
    fines: { total: finesTotal, count: liveFines.length, includedInProfit: false },
    salaries: {
      total: salariesTotal,
      count: liveSalaries.length,
      includedInProfit: false,
    },
    total: addMoney(finesTotal, salariesTotal),
    includedInProfit: false,
    profitTreatment: "excluded",
    definition: FINES_SALARIES_DEFINITION,
  };
}
