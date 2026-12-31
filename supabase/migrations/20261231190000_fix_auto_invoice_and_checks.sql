-- Fix auto-invoice trigger: column is `total`, not `total_amount`.
CREATE OR REPLACE FUNCTION public.auto_invoice_on_trip_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invoice_number TEXT;
BEGIN
  IF NEW.status = 'completed'
     AND (OLD.status IS DISTINCT FROM 'completed')
     AND NEW.customer_id IS NOT NULL
     AND COALESCE(NEW.revenue, 0) > 0
     AND NOT EXISTS (
       SELECT 1 FROM public.invoices
       WHERE tenant_id = NEW.tenant_id
         AND notes LIKE '%TRIP:' || NEW.id::text || '%'
     )
  THEN
    v_invoice_number := 'INV-' || to_char(now(), 'YYMMDD') || '-' || substr(NEW.id::text, 1, 6);
    INSERT INTO public.invoices (
      tenant_id, customer_id, invoice_number, status,
      subtotal, tax_amount, total, paid_amount, notes, issue_date, due_date
    ) VALUES (
      NEW.tenant_id, NEW.customer_id, v_invoice_number, 'draft',
      NEW.revenue, 0, NEW.revenue, 0,
      'TRIP:' || NEW.id::text || ' — فاتورة تلقائية من الرحلة ' || COALESCE(NEW.trip_number, ''),
      CURRENT_DATE, CURRENT_DATE + INTERVAL '30 days'
    );
  END IF;
  RETURN NEW;
END;
$$;

-- Non-negative money guards (validated only if existing data allows).
DO $$
BEGIN
  BEGIN
    ALTER TABLE public.invoices ADD CONSTRAINT invoices_amounts_nonneg
      CHECK (subtotal >= 0 AND tax_amount >= 0 AND total >= 0 AND paid_amount >= 0 AND paid_amount <= total);
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN check_violation THEN NULL;
  END;
  BEGIN
    ALTER TABLE public.expenses ADD CONSTRAINT expenses_amount_nonneg CHECK (amount >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN check_violation THEN NULL;
  END;
  BEGIN
    ALTER TABLE public.transport_orders ADD CONSTRAINT orders_price_nonneg CHECK (price IS NULL OR price >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN check_violation THEN NULL;
  END;
END $$;
