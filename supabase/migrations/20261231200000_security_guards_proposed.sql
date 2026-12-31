-- PROPOSED: apply only after a restorable backup (DB + auth + storage) and
-- testing with accounts of every role in two tenants. See audit report v2.
-- 1) A user must not move themselves to another tenant or grant themselves
--    a customer/driver identity or clear their own disable flag via the API.
CREATE OR REPLACE FUNCTION public.guard_profile_self_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() = OLD.id
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles
       WHERE user_id = auth.uid() AND role IN ('system_owner', 'company_admin')
     )
  THEN
    NEW.tenant_id := OLD.tenant_id;
    NEW.customer_id := OLD.customer_id;
    NEW.driver_id := OLD.driver_id;
    NEW.disabled_at := OLD.disabled_at;
    NEW.disabled_reason := OLD.disabled_reason;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_self_update ON public.profiles;
CREATE TRIGGER trg_guard_profile_self_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_self_update();

-- 2) Company admin must not reactivate a suspended tenant by themselves.
CREATE OR REPLACE FUNCTION public.guard_tenant_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles
       WHERE user_id = auth.uid() AND role = 'system_owner'
     )
  THEN
    NEW.status := OLD.status;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_tenant_status ON public.tenants;
CREATE TRIGGER trg_guard_tenant_status
  BEFORE UPDATE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.guard_tenant_status();
