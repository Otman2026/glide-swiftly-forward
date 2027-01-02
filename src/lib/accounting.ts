// Unified accounting model for SAIFO TRANSPORT ERP.
// One definition everywhere (dashboard, finance, KPI, reports):
// - Accrual revenue: price (HT) of delivered transport orders.
// - Collected cash: paid_amount of issued invoices (sent/partial/paid/overdue).
// - Customer receivable: total - paid_amount of issued invoices only.
// - Operating cost: manual expenses EXCLUDING fuel/maintenance categories
//   (those live in fuel_logs / maintenance_records, counted once there)
//   + fuel logs + completed maintenance + incident repair cost.
// Draft/cancelled/archived records never enter totals.

export type OrderRow = { price?: number | null; status?: string | null; archived_at?: string | null; delivery_date?: string | null; created_at?: string | null; customer_id?: string | null; currency?: string | null };
export type InvoiceRow = { total?: number | null; paid_amount?: number | null; status?: string | null; archived_at?: string | null; issue_date?: string | null; due_date?: string | null; customer_id?: string | null };
export type ExpenseRow = { amount?: number | null; category?: string | null; expense_date?: string | null; archived_at?: string | null };
export type CostRow = { total_cost?: number | null; cost?: number | null; repair_cost?: number | null; status?: string | null; date?: string | null; fuel_date?: string | null; completed_date?: string | null; incident_date?: string | null; created_at?: string | null; archived_at?: string | null };

const n = (v: unknown) => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};
const live = <T extends { archived_at?: string | null }>(rows: T[] | null | undefined) =>
  (rows ?? []).filter((r) => !r.archived_at);

export const ISSUED_INVOICE_STATUSES = ["sent", "partial", "paid", "overdue"] as const;

export function accrualRevenue(orders: OrderRow[] | null | undefined): number {
  return live(orders)
    .filter((o) => o.status === "delivered" && (!o.currency || o.currency === "MAD"))
    .reduce((s, o) => s + n(o.price), 0);
}

export function collectedCash(invoices: InvoiceRow[] | null | undefined): number {
  return live(invoices)
    .filter((i) => (ISSUED_INVOICE_STATUSES as readonly string[]).includes(i.status ?? ""))
    .reduce((s, i) => s + Math.min(n(i.paid_amount), n(i.total)), 0);
}

export function customerReceivable(invoices: InvoiceRow[] | null | undefined): number {
  return live(invoices)
    .filter((i) => (ISSUED_INVOICE_STATUSES as readonly string[]).includes(i.status ?? ""))
    .reduce((s, i) => s + Math.max(n(i.total) - n(i.paid_amount), 0), 0);
}

// Overpayment on an issued invoice is a customer advance, shown separately
// and never netted against receivables on other invoices.
export function customerAdvance(invoices: InvoiceRow[] | null | undefined): number {
  return live(invoices)
    .filter((i) => (ISSUED_INVOICE_STATUSES as readonly string[]).includes(i.status ?? ""))
    .reduce((s, i) => s + Math.max(n(i.paid_amount) - n(i.total), 0), 0);
}

export function effectiveInvoiceStatus(inv: InvoiceRow, today = new Date()): string {
  if (!inv.status || inv.status === "draft" || inv.status === "cancelled") return inv.status ?? "draft";
  return invoiceStatusAfterPayment(n(inv.total), n(inv.paid_amount), inv.due_date, today);
}

export function customerStatement(invoices: InvoiceRow[] | null | undefined) {
  const issued = live(invoices).filter((i) =>
    (ISSUED_INVOICE_STATUSES as readonly string[]).includes(i.status ?? ""));
  const invoiced = issued.reduce((s, i) => s + n(i.total), 0);
  const paid = issued.reduce((s, i) => s + Math.min(n(i.paid_amount), n(i.total)), 0);
  return {
    count: issued.length,
    invoiced,
    paid,
    due: customerReceivable(issued),
    advance: customerAdvance(issued),
  };
}

export function invoiceStatusAfterPayment(total: number, paid: number, dueDate?: string | null, today = new Date()): string {
  if (paid >= total && total > 0) return "paid";
  if (paid > 0) return "partial";
  if (dueDate && new Date(dueDate) < today) return "overdue";
  return "sent";
}

export function operatingCost(input: {
  expenses?: ExpenseRow[] | null;
  fuel?: CostRow[] | null;
  maintenance?: CostRow[] | null;
  incidents?: CostRow[] | null;
}): { total: number; manual: number; fuel: number; maintenance: number; incidents: number } {
  const manual = live(input.expenses)
    .filter((e) => e.category !== "fuel" && e.category !== "maintenance")
    .reduce((s, e) => s + n(e.amount), 0);
  const fuel = live(input.fuel).reduce((s, r) => s + n(r.total_cost ?? r.cost), 0);
  const maintenance = live(input.maintenance)
    .filter((r) => r.status === "completed")
    .reduce((s, r) => s + n(r.cost), 0);
  const incidents = live(input.incidents).reduce((s, r) => s + n(r.repair_cost), 0);
  return { total: manual + fuel + maintenance + incidents, manual, fuel, maintenance, incidents };
}

export function netProfit(revenue: number, cost: number): number {
  return revenue - cost;
}

export function monthKey(d: string | null | undefined): string | null {
  if (!d) return null;
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function monthlySeries(
  orders: OrderRow[] | null | undefined,
  expenses: ExpenseRow[] | null | undefined,
  fuel: CostRow[] | null | undefined,
  maintenance: CostRow[] | null | undefined,
  incidents?: CostRow[] | null,
  months = 6,
  now = new Date(),
): Array<{ month: string; revenue: number; expenses: number; profit: number }> {
  const out: Array<{ month: string; revenue: number; expenses: number; profit: number }> = [];
  const index = new Map<string, number>();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    index.set(key, out.length);
    out.push({ month: key, revenue: 0, expenses: 0, profit: 0 });
  }
  const add = (key: string | null, field: "revenue" | "expenses", amount: number) => {
    if (!key) return;
    const i = index.get(key);
    if (i !== undefined) out[i][field] += amount;
  };
  live(orders)
    .filter((o) => o.status === "delivered" && (!o.currency || o.currency === "MAD"))
    .forEach((o) => add(monthKey(o.delivery_date ?? o.created_at), "revenue", n(o.price)));
  live(expenses)
    .filter((e) => e.category !== "fuel" && e.category !== "maintenance")
    .forEach((e) => add(monthKey(e.expense_date), "expenses", n(e.amount)));
  live(fuel).forEach((r) => add(monthKey(r.fuel_date ?? r.date ?? r.created_at), "expenses", n(r.total_cost ?? r.cost)));
  live(maintenance)
    .filter((r) => r.status === "completed")
    .forEach((r) => add(monthKey(r.completed_date ?? r.date ?? r.created_at), "expenses", n(r.cost)));
  live(incidents).forEach((r) =>
    add(monthKey(r.incident_date ?? r.date ?? r.created_at), "expenses", n(r.repair_cost)));
  out.forEach((m) => (m.profit = m.revenue - m.expenses));
  return out;
}

export function expenseByCategory(expenses: ExpenseRow[] | null | undefined, fuelTotal: number, maintenanceTotal: number, incidentsTotal = 0) {
  const map = new Map<string, number>();
  live(expenses)
    .filter((e) => e.category !== "fuel" && e.category !== "maintenance")
    .forEach((e) => map.set(e.category ?? "other", (map.get(e.category ?? "other") ?? 0) + n(e.amount)));
  if (fuelTotal > 0) map.set("fuel", fuelTotal);
  if (maintenanceTotal > 0) map.set("maintenance", maintenanceTotal);
  if (incidentsTotal > 0) map.set("incidents", incidentsTotal);
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
}
