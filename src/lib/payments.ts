// Supplier debt, treasury (cash/bank) and payment engine — SAIFO TRANSPORT ERP v3.
//
// There are NO payments / treasury / suppliers tables in the production schema
// yet (verified against supabase/migrations + generated types on 2026-12-31).
// This engine is the single definition the UI and the proposed migration
// (supabase/migrations/20261231210000_payments_treasury_suppliers_proposed.sql)
// implement once that migration is applied after a restorable backup.
// Nothing here claims a server save.
//
// Accounting rules (no double counting):
// - A supplier obligation (expense/purchase) is an operating cost ONCE, when
//   it is recorded. Paying it later is NOT a second expense.
// - A payment moves cash out of exactly one treasury account, once, and
//   reduces the supplier debt by the same amount.
// - An overpayment is an advance (deposit) shown separately; it is never
//   silently netted against other obligations.
// - A customer receipt moves cash in once; revenue was already recognised
//   on delivery/invoice, so the receipt is not new revenue.

export type TreasuryKind = "cash" | "bank";
export type PaymentDirection = "out" | "in"; // out = pay supplier, in = customer receipt

export type TreasuryAccount = {
  id: string;
  kind: TreasuryKind;
  name: string;
  openingBalance?: number | null;
  archived_at?: string | null;
};

export type SupplierObligation = {
  id: string;
  supplierId: string;
  amount: number; // total owed for this expense/purchase
  dueDate?: string | null;
  date?: string | null;
  archived_at?: string | null;
  cancelled?: boolean | null;
};

export type Payment = {
  id: string;
  direction: PaymentDirection;
  amount: number;
  treasuryAccountId: string;
  supplierId?: string | null;
  customerId?: string | null;
  obligationId?: string | null; // expense being settled (direction=out)
  invoiceId?: string | null; // invoice being settled (direction=in)
  paidAt?: string | null;
  archived_at?: string | null;
  cancelled?: boolean | null;
};

const n = (v: unknown) => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};
const live = <T extends { archived_at?: string | null; cancelled?: boolean | null }>(
  rows: T[] | null | undefined,
) => (rows ?? []).filter((r) => !r.archived_at && !r.cancelled);

export type SupplierBalance = {
  supplierId: string;
  totalOwed: number; // sum of obligations (the expense, counted once)
  totalPaid: number; // sum of payments out to this supplier
  remaining: number; // max(totalOwed - totalPaid, 0)
  advance: number; // max(totalPaid - totalOwed, 0) — deposit, kept separate
};

export function supplierBalance(
  supplierId: string,
  obligations: SupplierObligation[] | null | undefined,
  payments: Payment[] | null | undefined,
): SupplierBalance {
  const totalOwed = live(obligations)
    .filter((o) => o.supplierId === supplierId)
    .reduce((s, o) => s + n(o.amount), 0);
  const totalPaid = live(payments)
    .filter((p) => p.direction === "out" && p.supplierId === supplierId)
    .reduce((s, p) => s + n(p.amount), 0);
  return {
    supplierId,
    totalOwed,
    totalPaid,
    remaining: Math.max(totalOwed - totalPaid, 0),
    advance: Math.max(totalPaid - totalOwed, 0),
  };
}

export function allSupplierBalances(
  obligations: SupplierObligation[] | null | undefined,
  payments: Payment[] | null | undefined,
): SupplierBalance[] {
  const ids = new Set<string>();
  live(obligations).forEach((o) => ids.add(o.supplierId));
  live(payments).forEach((p) => {
    if (p.direction === "out" && p.supplierId) ids.add(p.supplierId);
  });
  return Array.from(ids)
    .map((id) => supplierBalance(id, obligations, payments))
    .sort((a, b) => b.remaining - a.remaining);
}

export function totalSupplierDebt(
  obligations: SupplierObligation[] | null | undefined,
  payments: Payment[] | null | undefined,
): { remaining: number; advance: number } {
  const balances = allSupplierBalances(obligations, payments);
  return {
    remaining: balances.reduce((s, b) => s + b.remaining, 0),
    advance: balances.reduce((s, b) => s + b.advance, 0),
  };
}

export type TreasuryBalance = {
  accountId: string;
  kind: TreasuryKind;
  opening: number;
  totalIn: number;
  totalOut: number;
  balance: number; // opening + in - out
};

export function treasuryBalance(
  account: TreasuryAccount,
  payments: Payment[] | null | undefined,
): TreasuryBalance {
  const rows = live(payments).filter((p) => p.treasuryAccountId === account.id);
  const totalIn = rows.filter((p) => p.direction === "in").reduce((s, p) => s + n(p.amount), 0);
  const totalOut = rows.filter((p) => p.direction === "out").reduce((s, p) => s + n(p.amount), 0);
  const opening = n(account.openingBalance);
  return {
    accountId: account.id,
    kind: account.kind,
    opening,
    totalIn,
    totalOut,
    balance: opening + totalIn - totalOut,
  };
}

export function totalTreasury(
  accounts: TreasuryAccount[] | null | undefined,
  payments: Payment[] | null | undefined,
): { cash: number; bank: number; total: number } {
  let cash = 0;
  let bank = 0;
  live(accounts).forEach((a) => {
    const b = treasuryBalance(a, payments).balance;
    if (a.kind === "cash") cash += b;
    else bank += b;
  });
  return { cash, bank, total: cash + bank };
}

export type Allocation = { obligationId: string; amount: number; remainingAfter: number };

/**
 * Allocate one lump payment to a supplier's open obligations, oldest due
 * first. Returns the allocation to show BEFORE confirming, plus any leftover
 * that becomes an advance. Pure: it changes nothing by itself.
 */
export function allocateSupplierPayment(
  amount: number,
  obligations: SupplierObligation[] | null | undefined,
  payments: Payment[] | null | undefined,
): { allocations: Allocation[]; advance: number } {
  const paidByObligation = new Map<string, number>();
  live(payments)
    .filter((p) => p.direction === "out" && p.obligationId)
    .forEach((p) =>
      paidByObligation.set(
        p.obligationId!,
        (paidByObligation.get(p.obligationId!) ?? 0) + n(p.amount),
      ),
    );

  const open = live(obligations)
    .map((o) => ({
      id: o.id,
      remaining: Math.max(n(o.amount) - (paidByObligation.get(o.id) ?? 0), 0),
      due: o.dueDate ?? o.date ?? "9999-12-31",
    }))
    .filter((o) => o.remaining > 0)
    .sort((a, b) => a.due.localeCompare(b.due));

  let left = Math.max(n(amount), 0);
  const allocations: Allocation[] = [];
  for (const o of open) {
    if (left <= 0) break;
    const take = Math.min(left, o.remaining);
    allocations.push({ obligationId: o.id, amount: take, remainingAfter: o.remaining - take });
    left -= take;
  }
  return { allocations, advance: left };
}

export type PaymentCheck =
  | { ok: true; warnings: string[] }
  | { ok: false; error: string; warnings: string[] };

/** Validate a payment before it is recorded. Warnings never invent funds. */
export function checkPayment(input: {
  amount: number;
  treasuryBalanceBefore: number;
  supplierRemainingBefore?: number | null;
}): PaymentCheck {
  const warnings: string[] = [];
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return { ok: false, error: "مبلغ الدفع يجب أن يكون أكبر من صفر", warnings };
  }
  if (input.amount > input.treasuryBalanceBefore) {
    warnings.push(
      "رصيد الصندوق/البنك أقل من مبلغ الدفع. الدفع سيجعل الرصيد سالبًا؛ تأكد من مصدر المال قبل التأكيد.",
    );
  }
  if (
    input.supplierRemainingBefore != null &&
    input.amount > input.supplierRemainingBefore &&
    input.supplierRemainingBefore >= 0
  ) {
    warnings.push(
      "المبلغ أكبر من الدين المتبقي؛ الزيادة ستُسجَّل تسبيقًا (دفعة مقدمة) منفصلة عن الدين.",
    );
  }
  return { ok: true, warnings };
}

/**
 * The no-double-count proof in one place: recording the obligation adds the
 * operating cost once; recording the payment afterwards leaves the cost
 * unchanged, reduces debt once and reduces cash once.
 */
export function paymentEffect(input: {
  obligationAmount: number;
  paymentAmount: number;
  treasuryBefore: number;
}): {
  operatingCostAfterObligation: number;
  operatingCostAfterPayment: number;
  debtAfterPayment: number;
  advanceAfterPayment: number;
  treasuryAfterPayment: number;
} {
  const cost = n(input.obligationAmount);
  const paid = n(input.paymentAmount);
  return {
    operatingCostAfterObligation: cost,
    operatingCostAfterPayment: cost, // payment is not a second expense
    debtAfterPayment: Math.max(cost - paid, 0),
    advanceAfterPayment: Math.max(paid - cost, 0),
    treasuryAfterPayment: n(input.treasuryBefore) - paid,
  };
}
