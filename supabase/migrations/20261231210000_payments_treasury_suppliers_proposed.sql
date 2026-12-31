-- =====================================================================
-- PROPOSED MIGRATION — DO NOT APPLY YET (SAIFO TRANSPORT ERP v3)
-- =====================================================================
-- Gate: apply only after a restorable backup (database + auth + storage)
-- has been taken AND a restore has been tested, with the owner's approval.
-- Until then the app ships the tested engine (src/lib/payments.ts) and an
-- honest "pending" finance panel; nothing claims a server save.
--
-- What this adds:
--   1) suppliers, treasury_accounts (cash/bank), payments,
--      payment_allocations — with tenant isolation (RLS) on every table.
--   2) expenses.supplier_id + expenses.due_date so an unpaid/partially paid
--      expense becomes supplier debt exactly once.
--   3) Views supplier_balances / treasury_balances implementing the same
--      definitions as src/lib/payments.ts (no double counting: the expense
--      is the cost once; the payment moves cash once and reduces debt once;
--      overpayment is an advance, shown separately, never netted).
--   4) Trigger guards: system_owner role can never be granted/removed by a
--      non-owner through the API; a profile cannot be moved to another
--      tenant except by the system owner or the service role (the checked
--      server functions in src/lib/admin.functions.ts).
--   5) tenant_has_active_access() for server-side subscription/license
--      enforcement (rollout step documented at the end, not auto-applied
--      to every business table in this file).
--
-- Rollback (after backup, in this order):
--   DROP VIEW IF EXISTS public.treasury_balances, public.supplier_balances;
--   DROP TABLE IF EXISTS public.payment_allocations, public.payments,
--     public.treasury_accounts, public.suppliers;
--   ALTER TABLE public.expenses DROP COLUMN IF EXISTS supplier_id,
--     DROP COLUMN IF EXISTS due_date;
--   DROP TRIGGER IF EXISTS trg_guard_system_owner_role ON public.user_roles;
--   DROP TRIGGER IF EXISTS trg_guard_profile_tenant_move ON public.profiles;
--   DROP FUNCTION IF EXISTS public.guard_system_owner_role(),
--     public.guard_profile_tenant_move(), public.tenant_has_active_access(uuid),
--     public.guard_payment_allocation();
-- =====================================================================

-- ---------- 1) Suppliers ----------
CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  tax_id TEXT,
  opening_balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  notes TEXT,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 2) Treasury accounts (cash / bank) ----------
CREATE TABLE IF NOT EXISTS public.treasury_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('cash', 'bank')),
  name TEXT NOT NULL,
  opening_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'MAD',
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 3) Expenses become supplier obligations ----------
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS due_date DATE;

-- ---------- 4) Payments ----------
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')), -- out=pay supplier, in=customer receipt
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  treasury_account_id UUID NOT NULL REFERENCES public.treasury_accounts(id) ON DELETE RESTRICT,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  expense_id UUID REFERENCES public.expenses(id) ON DELETE SET NULL,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'bank_transfer', 'cheque', 'card', 'other')),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reference TEXT,
  notes TEXT,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cancelled_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payments_party_coherent CHECK (
    (direction = 'out' AND customer_id IS NULL AND invoice_id IS NULL)
    OR (direction = 'in' AND supplier_id IS NULL AND expense_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_idempotency
  ON public.payments (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_tenant_paid ON public.payments (tenant_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_supplier ON public.payments (supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_treasury ON public.payments (treasury_account_id);

-- One lump payment may settle several obligations/invoices.
CREATE TABLE IF NOT EXISTS public.payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  expense_id UUID REFERENCES public.expenses(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT allocations_one_target CHECK (
    (expense_id IS NOT NULL AND invoice_id IS NULL)
    OR (expense_id IS NULL AND invoice_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_allocations_payment ON public.payment_allocations (payment_id);
CREATE INDEX IF NOT EXISTS idx_allocations_expense ON public.payment_allocations (expense_id) WHERE expense_id IS NOT NULL;

-- Allocations must stay inside the payment amount and inside one tenant.
CREATE OR REPLACE FUNCTION public.guard_payment_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_allocated NUMERIC(12,2);
BEGIN
  SELECT * INTO v_payment FROM public.payments WHERE id = NEW.payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'payment not found'; END IF;
  IF NEW.tenant_id <> v_payment.tenant_id THEN
    RAISE EXCEPTION 'allocation tenant does not match payment tenant';
  END IF;
  IF NEW.expense_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.expenses WHERE id = NEW.expense_id AND tenant_id = NEW.tenant_id
  ) THEN RAISE EXCEPTION 'expense does not belong to this tenant'; END IF;
  IF NEW.invoice_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.invoices WHERE id = NEW.invoice_id AND tenant_id = NEW.tenant_id
  ) THEN RAISE EXCEPTION 'invoice does not belong to this tenant'; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO v_allocated
    FROM public.payment_allocations
   WHERE payment_id = NEW.payment_id AND id <> NEW.id;
  IF v_allocated + NEW.amount > v_payment.amount THEN
    RAISE EXCEPTION 'allocations exceed payment amount';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_payment_allocation ON public.payment_allocations;
CREATE TRIGGER trg_guard_payment_allocation
  BEFORE INSERT OR UPDATE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment_allocation();

-- ---------- 5) Balance views (same definitions as src/lib/payments.ts) ----------
CREATE OR REPLACE VIEW public.supplier_balances
WITH (security_invoker = true) AS
SELECT
  s.id AS supplier_id,
  s.tenant_id,
  s.name,
  s.opening_balance
    + COALESCE((SELECT SUM(e.amount) FROM public.expenses e
                 WHERE e.supplier_id = s.id AND e.archived_at IS NULL), 0) AS total_owed,
  COALESCE((SELECT SUM(p.amount) FROM public.payments p
             WHERE p.supplier_id = s.id AND p.direction = 'out'
               AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0) AS total_paid,
  GREATEST(
    s.opening_balance
      + COALESCE((SELECT SUM(e.amount) FROM public.expenses e
                   WHERE e.supplier_id = s.id AND e.archived_at IS NULL), 0)
      - COALESCE((SELECT SUM(p.amount) FROM public.payments p
                   WHERE p.supplier_id = s.id AND p.direction = 'out'
                     AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0),
    0) AS remaining,
  GREATEST(
    COALESCE((SELECT SUM(p.amount) FROM public.payments p
               WHERE p.supplier_id = s.id AND p.direction = 'out'
                 AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0)
      - s.opening_balance
      - COALESCE((SELECT SUM(e.amount) FROM public.expenses e
                   WHERE e.supplier_id = s.id AND e.archived_at IS NULL), 0),
    0) AS advance
FROM public.suppliers s
WHERE s.archived_at IS NULL;

CREATE OR REPLACE VIEW public.treasury_balances
WITH (security_invoker = true) AS
SELECT
  t.id AS treasury_account_id,
  t.tenant_id,
  t.kind,
  t.name,
  t.opening_balance,
  COALESCE((SELECT SUM(p.amount) FROM public.payments p
             WHERE p.treasury_account_id = t.id AND p.direction = 'in'
               AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0) AS total_in,
  COALESCE((SELECT SUM(p.amount) FROM public.payments p
             WHERE p.treasury_account_id = t.id AND p.direction = 'out'
               AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0) AS total_out,
  t.opening_balance
    + COALESCE((SELECT SUM(p.amount) FROM public.payments p
                 WHERE p.treasury_account_id = t.id AND p.direction = 'in'
                   AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0)
    - COALESCE((SELECT SUM(p.amount) FROM public.payments p
                 WHERE p.treasury_account_id = t.id AND p.direction = 'out'
                   AND p.cancelled_at IS NULL AND p.archived_at IS NULL), 0) AS balance
FROM public.treasury_accounts t
WHERE t.archived_at IS NULL;

-- ---------- 6) RLS: tenant isolation on every new table ----------
-- Read: members of the tenant (or system owner).
-- Write: company_admin or accountant of that tenant (or system owner).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'treasury_accounts', 'payments', 'payment_allocations']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "%s_tenant_read" ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY "%s_tenant_read" ON public.%I FOR SELECT TO authenticated
         USING (public.is_system_owner(auth.uid())
                OR tenant_id = public.get_user_tenant(auth.uid()))', t, t);
    EXECUTE format('DROP POLICY IF EXISTS "%s_finance_write" ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY "%s_finance_write" ON public.%I FOR ALL TO authenticated
         USING (public.is_system_owner(auth.uid())
                OR (tenant_id = public.get_user_tenant(auth.uid())
                    AND (public.has_tenant_role(auth.uid(), tenant_id, ''company_admin''::public.app_role)
                         OR public.has_tenant_role(auth.uid(), tenant_id, ''accountant''::public.app_role))))
         WITH CHECK (public.is_system_owner(auth.uid())
                OR (tenant_id = public.get_user_tenant(auth.uid())
                    AND (public.has_tenant_role(auth.uid(), tenant_id, ''company_admin''::public.app_role)
                         OR public.has_tenant_role(auth.uid(), tenant_id, ''accountant''::public.app_role))))',
      t, t);
  END LOOP;
END $$;

-- ---------- 7) Privacy guards (defence in depth behind server functions) ----------
-- The system_owner role can never be granted, changed or removed through the
-- API by a non-owner. auth.uid() IS NULL = service role / trigger context
-- (the checked server functions), which is allowed.
CREATE OR REPLACE FUNCTION public.guard_system_owner_role()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_system_owner(auth.uid())
     AND (COALESCE(NEW.role::text, '') = 'system_owner'
          OR COALESCE(OLD.role::text, '') = 'system_owner')
  THEN
    RAISE EXCEPTION 'system_owner role is not grantable';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_system_owner_role ON public.user_roles;
CREATE TRIGGER trg_guard_system_owner_role
  BEFORE INSERT OR UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.guard_system_owner_role();

-- A profile cannot be moved between tenants by a tenant member. Allowed:
-- system owner, service role (checked server functions), or first attach
-- (NULL -> tenant) by that tenant's company_admin.
CREATE OR REPLACE FUNCTION public.guard_profile_tenant_move()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     AND auth.uid() IS NOT NULL
     AND NOT public.is_system_owner(auth.uid())
     AND NOT (OLD.tenant_id IS NULL AND NEW.tenant_id IS NOT NULL
              AND public.has_tenant_role(auth.uid(), NEW.tenant_id, 'company_admin'::public.app_role))
  THEN
    RAISE EXCEPTION 'profile cannot be moved to another tenant';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_profile_tenant_move ON public.profiles;
CREATE TRIGGER trg_guard_profile_tenant_move
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_tenant_move();

-- ---------- 8) Server-side subscription / activation enforcement ----------
-- Same rule as src/lib/access.ts evaluateAccess(): active subscription
-- (including trial) OR activated, unrevoked, unexpired license.
CREATE OR REPLACE FUNCTION public.tenant_has_active_access(_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.subscriptions s
     WHERE s.tenant_id = _tenant_id
       AND s.status IN ('active', 'trial')
       AND (s.ends_at IS NULL OR s.ends_at > now())
  ) OR EXISTS (
    SELECT 1 FROM public.license_keys l
     WHERE l.tenant_id = _tenant_id
       AND l.activated_at IS NOT NULL
       AND l.revoked_at IS NULL
       AND (l.expires_at IS NULL OR l.expires_at > now())
  );
$$;
REVOKE ALL ON FUNCTION public.tenant_has_active_access(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tenant_has_active_access(UUID) TO authenticated, service_role;

-- ROLLOUT STEP (separate, after testing with every role in two tenants and
-- confirming the system owner and recovery routes stay reachable): add
--   AND (public.is_system_owner(auth.uid())
--        OR public.tenant_has_active_access(tenant_id))
-- to the WITH CHECK of write policies on business tables (orders, shipments,
-- invoices, expenses, payments, ...). Read policies stay open so a blocked
-- company keeps its data visible; billing/license tables stay writable so
-- the company can renew or activate. Until that step, enforcement is the
-- app gate + server functions, and this limit is declared in the v3 report.
