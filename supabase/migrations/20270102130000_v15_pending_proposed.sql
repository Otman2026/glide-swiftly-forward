-- =====================================================================
-- PROPOSED MIGRATION — DO NOT APPLY YET (SAIFO TRANSPORT ERP v15 pending)
-- =====================================================================
-- هذا الملف مقترح فقط. لا يُنفَّذ على قاعدة إنتاجية إلا بعد بوابة كاملة:
--   1) نسخة احتياطية قابلة للاستعادة (قاعدة بيانات + مصادقة + تخزين)،
--   2) اختبار استعادة فعلي ناجح على بيئة منفصلة،
--   3) خطة تراجع مكتوبة (في ملف README المرافق)،
--   4) موافقة صريحة من مالك النظام على هذا الترحيل بعينه باسمه وتاريخه،
--   5) تعديلات الكود المرافقة المذكورة في README (قراءة أسرار Traccar
--      والترخيص من الخادم فقط) منشورة ومختبرة قبل أو مع الترحيل.
-- بدونه يبقى الفرض في الواجهة والدوال الخادمية فقط، ولا يُدّعى فرض صفّي.
--
-- الترتيب المفترض: يُطبَّق بعد الترحيلين المقترحين القائمين إن اعتُمدا
--   20261231200000_security_guards_proposed.sql
--   20261231210000_payments_treasury_suppliers_proposed.sql
-- لكنه دفاعي: كل ما يخص جداول المدفوعات/الموردين/الصندوق مشروط بوجودها،
-- فيعمل أيضًا إن طُبّق قبلها (حينها تُعاد إعادة تشغيل قسم السياسات بعدها).
-- ملاحظة: دالة tenant_has_active_access هنا تحل محل نسخة ترحيل المدفوعات
-- لأنها تطابق قاعدة v15 في src/lib/access.ts (تجربة ما بعد القطع لا تفتح
-- الاستعمال؛ تجارب ما قبل 2027-01-02T12:34:26Z محفوظة حتى نهايتها).
--
-- ما يغطيه (ما نقص عن الترحيلين القائمين، حسب مخطط types.ts الفعلي):
--   أ) فرض صفّي (RLS تقييدي RESTRICTIVE) لمصفوفة الصلاحيات والاشتراك
--      والتعطيل على جداول الأعمال، دون كسر سياسات بوابة العميل/السائق
--      القائمة ودون قفل مالك النظام أو مسارات التجديد/التفعيل.
--   ب) حماية أسرار Traccar ومفاتيح الترخيص: سحب قراءة العمود السرّي من
--      دور authenticated نهائيًا (كتابة فقط)، وعرض مقنّع، وقراءة خادمية
--      فقط عبر service_role في الدوال الخادمية.
--   ج) فاتورة رحلة تلقائية بـTVA وبند، برقم متسلسل من إعدادات الشركة،
--      ومنع ازدواج بقيد فريد خادمي (رحلة واحدة = فاتورة قائمة واحدة،
--      ومنع فوترة الطلب والرحلة المرتبطة به عن الإيراد نفسه).
--   د) إقفال فترة محاسبية يمنع إنشاء/تعديل/حذف ما داخلها، وفتح موثّق
--      بسبب من مدير الشركة فقط مع سجل تدقيق.
--   هـ) حقول ناقصة ثبت غيابها في types.ts: ضريبة مصروف (قابلة للخصم)،
--      مركز تكلفة حادث/مخالفة (الوقود والصيانة عندهما المركز أصلًا)،
--      ربط راتب HR بمصروفه مرة واحدة دون عدّ مكرر، وربط رحلة بطلبها.
--
-- Idempotency: إعادة التشغيل آمنة حيث أمكن (IF NOT EXISTS / OR REPLACE /
-- DROP POLICY IF EXISTS قبل الإنشاء / ON CONFLICT DO NOTHING في البذر).
-- الاستثناء المعلن: بذر مصفوفة الصلاحيات لا يمس صفًا موجودًا، فتعديلات
-- الشركة السابقة تبقى كما هي.
-- =====================================================================

BEGIN;

-- =====================================================================
-- 0) دوال مساعدة: الاشتراك/الترخيص، الخطة، المصفوفة الفعلية
-- =====================================================================

-- نفس قاعدة src/lib/access.ts evaluateAccess() حرفيًا.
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
       AND (
         s.plan::text <> 'trial'
         OR (s.created_at IS NOT NULL
             AND s.created_at < TIMESTAMPTZ '2027-01-02T12:34:26Z')
       )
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

-- خطة الشركة الحالية لسقف المصفوفة: اشتراك نشط، وإلا ترخيص مفعّل، وإلا trial.
CREATE OR REPLACE FUNCTION public.v15_tenant_plan(_tenant_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT s.plan::text FROM public.subscriptions s
      WHERE s.tenant_id = _tenant_id
        AND s.status IN ('active', 'trial')
        AND (s.ends_at IS NULL OR s.ends_at > now())
      ORDER BY s.created_at DESC NULLS LAST LIMIT 1),
    (SELECT l.plan_key FROM public.license_keys l
      WHERE l.tenant_id = _tenant_id
        AND l.activated_at IS NOT NULL AND l.revoked_at IS NULL
        AND (l.expires_at IS NULL OR l.expires_at > now())
      ORDER BY l.activated_at DESC NULLS LAST LIMIT 1),
    'trial');
$$;
REVOKE ALL ON FUNCTION public.v15_tenant_plan(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.v15_tenant_plan(UUID) TO authenticated, service_role;

-- سقف الخطة: نسخة SQL من planCeiling() في src/lib/permissions.ts.
CREATE OR REPLACE FUNCTION public.v15_plan_ceiling(_plan TEXT, _module TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN _plan IN ('enterprise', 'professional') THEN 'full'
    WHEN _plan = 'starter' AND _module IN ('تتبع GPS', 'التقارير و KPI') THEN 'read'
    WHEN _plan = 'starter' THEN 'full'
    WHEN _module IN ('تتبع GPS', 'التقارير و KPI', 'الفوترة والاشتراك') THEN 'read'
    ELSE 'write'
  END;
$$;

CREATE OR REPLACE FUNCTION public.v15_level_rank(_level TEXT)
RETURNS INT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _level WHEN 'read' THEN 1 WHEN 'write' THEN 2 WHEN 'full' THEN 3 ELSE 0 END;
$$;

-- المستوى الافتراضي لكل دور/وحدة: نسخة SQL من MODULES.defaults في
-- src/lib/permissions.ts. أي زوج غير مذكور = none. system_owner ليس في
-- المصفوفة أصلًا ولا يُمنح منها شيء.
CREATE OR REPLACE FUNCTION public.v15_default_level(_module TEXT, _role TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE((
    SELECT d.level FROM (VALUES
      ('المستخدمون والأدوار','company_admin','full'),
      ('الفوترة والاشتراك','company_admin','full'),
      ('الفوترة والاشتراك','accountant','read'),
      ('العملاء (CRM)','company_admin','full'),
      ('العملاء (CRM)','ops_manager','write'),
      ('العملاء (CRM)','receptionist','write'),
      ('العملاء (CRM)','accountant','read'),
      ('العقود','company_admin','full'),
      ('العقود','ops_manager','write'),
      ('العقود','accountant','read'),
      ('أوامر النقل','company_admin','full'),
      ('أوامر النقل','ops_manager','full'),
      ('أوامر النقل','receptionist','write'),
      ('أوامر النقل','accountant','read'),
      ('الشحنات','company_admin','full'),
      ('الشحنات','ops_manager','full'),
      ('الشحنات','fleet_manager','write'),
      ('الشحنات','accountant','read'),
      ('الرحلات','company_admin','full'),
      ('الرحلات','ops_manager','full'),
      ('الرحلات','fleet_manager','write'),
      ('الرحلات','driver','read'),
      ('تتبع GPS','company_admin','read'),
      ('تتبع GPS','ops_manager','read'),
      ('تتبع GPS','fleet_manager','read'),
      ('المركبات','company_admin','full'),
      ('المركبات','fleet_manager','full'),
      ('المركبات','maintenance','read'),
      ('السائقون','company_admin','full'),
      ('السائقون','fleet_manager','full'),
      ('السائقون','ops_manager','read'),
      ('الوقود','company_admin','full'),
      ('الوقود','fleet_manager','write'),
      ('الوقود','maintenance','write'),
      ('الوقود','accountant','read'),
      ('الصيانة','company_admin','full'),
      ('الصيانة','maintenance','full'),
      ('الصيانة','fleet_manager','read'),
      ('الصيانة','accountant','read'),
      ('الحوادث والمخالفات','company_admin','full'),
      ('الحوادث والمخالفات','fleet_manager','write'),
      ('الحوادث والمخالفات','ops_manager','read'),
      ('المستودعات والمخزون','company_admin','full'),
      ('المستودعات والمخزون','ops_manager','write'),
      ('المستودعات والمخزون','accountant','read'),
      ('الوثائق','company_admin','full'),
      ('الوثائق','ops_manager','write'),
      ('الوثائق','fleet_manager','write'),
      ('الوثائق','accountant','read'),
      ('الوثائق','driver','read'),
      ('الفواتير والمالية','company_admin','full'),
      ('الفواتير والمالية','accountant','full'),
      ('الفواتير والمالية','ops_manager','read'),
      ('التقارير و KPI','company_admin','full'),
      ('التقارير و KPI','ops_manager','read'),
      ('التقارير و KPI','fleet_manager','read'),
      ('التقارير و KPI','accountant','read')
    ) AS d(module, role, level)
    WHERE d.module = _module AND d.role = _role
  ), 'none');
$$;

-- بذر المصفوفة الافتراضية لشركة واحدة (لا يمس أي صف موجود).
CREATE OR REPLACE FUNCTION public.v15_seed_role_permissions(_tenant_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.tenant_role_permissions (tenant_id, role, module, level)
  SELECT _tenant_id, r.role::public.app_role, m.module,
         public.v15_default_level(m.module, r.role)
    FROM (VALUES ('company_admin'),('ops_manager'),('fleet_manager'),
                 ('maintenance'),('accountant'),('receptionist'),('driver')
         ) AS r(role)
   CROSS JOIN (VALUES
      ('المستخدمون والأدوار'),('الفوترة والاشتراك'),('العملاء (CRM)'),
      ('العقود'),('أوامر النقل'),('الشحنات'),('الرحلات'),('تتبع GPS'),
      ('المركبات'),('السائقون'),('الوقود'),('الصيانة'),
      ('الحوادث والمخالفات'),('المستودعات والمخزون'),('الوثائق'),
      ('الفواتير والمالية'),('التقارير و KPI')
    ) AS m(module)
  ON CONFLICT (tenant_id, role, module) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.v15_seed_role_permissions(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v15_seed_role_permissions(UUID) TO service_role;

-- بذر كل الشركات القائمة + كل شركة تُنشأ لاحقًا.
SELECT public.v15_seed_role_permissions(id) FROM public.tenants;

CREATE OR REPLACE FUNCTION public.v15_seed_on_tenant_insert()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.v15_seed_role_permissions(NEW.id);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_seed_role_permissions ON public.tenants;
CREATE TRIGGER trg_v15_seed_role_permissions
  AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.v15_seed_on_tenant_insert();

-- المستوى الفعلي للمستخدم الحالي في وحدة داخل شركة: أعلى مستوى بين
-- أدواره في تلك الشركة (تجاوز المصفوفة أو الافتراضي)، مقصوصًا بسقف الخطة.
CREATE OR REPLACE FUNCTION public.v15_effective_level(_tenant_id UUID, _module TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH mine AS (
    SELECT ur.role::text AS role
      FROM public.user_roles ur
     WHERE ur.user_id = auth.uid() AND ur.tenant_id = _tenant_id
  ),
  lv AS (
    SELECT COALESCE(
             (SELECT p.level FROM public.tenant_role_permissions p
               WHERE p.tenant_id = _tenant_id AND p.module = _module
                 AND p.role::text = mine.role),
             public.v15_default_level(_module, mine.role)) AS level
      FROM mine
  ),
  best AS (SELECT COALESCE(MAX(public.v15_level_rank(level)), 0) AS rnk FROM lv)
  SELECT CASE LEAST((SELECT rnk FROM best),
                    public.v15_level_rank(
                      public.v15_plan_ceiling(public.v15_tenant_plan(_tenant_id), _module)))
           WHEN 3 THEN 'full' WHEN 2 THEN 'write' WHEN 1 THEN 'read' ELSE 'none' END;
$$;
REVOKE ALL ON FUNCTION public.v15_effective_level(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.v15_effective_level(UUID, TEXT) TO authenticated, service_role;

-- بوابة واحدة للسياسات التقييدية:
--   مالك النظام: دائمًا (لا يُقفل أبدًا).
--   غيره: مستخدم غير معطّل + شركته هي شركة الصف + مستوى مصفوفة كافٍ،
--   والكتابة (write/full) تشترط اشتراكًا/ترخيصًا فعّالًا، أما القراءة
--   فتبقى مفتوحة لشركة منتهية حتى ترى بياناتها وتجدّد.
--   مدير الشركة يتجاوز المصفوفة داخل شركته (مطابق لـhas_module_permission
--   القائمة ولـuse-permission في الواجهة) لكن لا يتجاوز التعطيل ولا
--   انتهاء الاشتراك ولا حدود شركته. سقف الخطة على مدير الشركة يبقى
--   واجهةً فقط — فجوة معلنة في README، لا تُخفى.
CREATE OR REPLACE FUNCTION public.v15_can(_tenant_id UUID, _module TEXT, _required TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_system_owner(auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND _tenant_id IS NOT NULL
        AND _tenant_id = public.get_user_tenant(auth.uid())
        AND public.is_user_active(auth.uid())
        AND (
          public.has_tenant_role(auth.uid(), _tenant_id, 'company_admin'::public.app_role)
          OR public.v15_level_rank(public.v15_effective_level(_tenant_id, _module))
             >= public.v15_level_rank(_required)
        )
        AND (_required = 'read' OR public.tenant_has_active_access(_tenant_id))
      );
$$;
REVOKE ALL ON FUNCTION public.v15_can(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.v15_can(UUID, TEXT, TEXT) TO authenticated, service_role;

-- =====================================================================
-- أ) فرض صفّي تقييدي على جداول الأعمال
-- =====================================================================
-- لماذا RESTRICTIVE؟ السياسات القائمة متساهلة (permissive) وتُجمع بـOR؛
-- السياسة التقييدية تُجمع بـAND فوقها، فتفرض المصفوفة/الاشتراك/التعطيل
-- دون إعادة كتابة أو كسر سياسات بوابة العميل والسائق القائمة، والتراجع
-- عنها حذفها فقط. service_role يتجاوز RLS أصلًا (الدوال الخادمية المفحوصة).
--
-- النطاق المعلن بدقة:
--   INSERT/UPDATE: مستوى write في وحدة الجدول + اشتراك فعّال + غير معطّل.
--   DELETE: مستوى full + اشتراك فعّال + غير معطّل.
--   SELECT: تعزل الشركة بالسياسات القائمة؛ يضاف تقييديًا منع المعطّل،
--     وقراءة المصفوفة (read) للجداول الحساسة فقط: الرواتب/الموظفون/
--     الحضور/الإجازات/سجل التدقيق وجداول المالية الجديدة إن وجدت.
--     بقية القراءات لا تُقيَّد بالمصفوفة حتى لا تنكسر بوابة العميل
--     ولوحة السائق وعدّادات اللوحة لأدوار بلا وحدة مالية — فجوة قراءة
--     معلنة في README لا ادعاء إغلاقها.
--   خارج النطاق عمدًا (تبقى مفتوحة للتجديد/التفعيل/الدخول):
--     profiles, tenants, user_roles, tenant_role_permissions,
--     subscriptions, license_keys, billing_requests, plans, notifications.
--     حمايتها قائمة في الترحيلين السابقين وقسم الأسرار أدناه.
-- استثناءات تشغيلية صريحة (لا تتجاوز التعطيل ولا الاشتراك ولا الشركة):
--   - سائق يحدّث رحلته/شحنته (حارس أعمدة أدناه يمنع الحقول المالية).
--   - عميل بوابة ينشئ طلب نقل لنفسه.
--   - نقاط GPS (trip_locations): إدخال/تحديث لأي عضو شركة نشط باشتراك
--     فعّال لأن المزامنة تعمل بسياق المستخدم؛ الحذف full في وحدة الرحلات.
DO $$
DECLARE
  m RECORD;
  v_extra TEXT;
BEGIN
  FOR m IN
    SELECT * FROM (VALUES
      -- table,                module,               sensitive_read
      ('customers',            'العملاء (CRM)',      false),
      ('contracts',            'العقود',             false),
      ('transport_orders',     'أوامر النقل',        false),
      ('shipments',            'الشحنات',            false),
      ('trips',                'الرحلات',            false),
      ('vehicles',             'المركبات',           false),
      ('drivers',              'السائقون',           false),
      ('fuel_logs',            'الوقود',             false),
      ('maintenance_records',  'الصيانة',            false),
      ('incidents',            'الحوادث والمخالفات', false),
      ('violations',           'الحوادث والمخالفات', false),
      ('warehouses',           'المستودعات والمخزون',false),
      ('warehouse_locations',  'المستودعات والمخزون',false),
      ('inventory_items',      'المستودعات والمخزون',false),
      ('stock_movements',      'المستودعات والمخزون',false),
      ('documents',            'الوثائق',            false),
      ('invoices',             'الفواتير والمالية',  false),
      ('expenses',             'الفواتير والمالية',  false),
      ('cost_centers',         'الفواتير والمالية',  false),
      ('gps_devices',          'تتبع GPS',           false),
      ('employees',            'السائقون',           true),
      ('payroll',              'السائقون',           true),
      ('attendance',           'السائقون',           true),
      ('leaves',               'السائقون',           true),
      ('audit_log',            'المستخدمون والأدوار',true),
      -- جداول ترحيل المدفوعات المقترح: تُفرض إن وُجدت، وتُتخطى إن غابت.
      ('suppliers',            'الفواتير والمالية',  true),
      ('treasury_accounts',    'الفواتير والمالية',  true),
      ('payments',             'الفواتير والمالية',  true),
      ('payment_allocations',  'الفواتير والمالية',  true)
    ) AS t(tbl, module, sensitive)
  LOOP
    IF to_regclass('public.' || m.tbl) IS NULL THEN
      RAISE NOTICE 'v15: table % absent, restrictive policies skipped', m.tbl;
      CONTINUE;
    END IF;

    -- INSERT (write) مع استثناء بوابة العميل لطلباته هو.
    v_extra := CASE WHEN m.tbl = 'transport_orders'
      THEN ' OR (customer_id = public.get_user_customer(auth.uid())
                 AND tenant_id = public.get_user_tenant(auth.uid())
                 AND public.is_user_active(auth.uid())
                 AND public.tenant_has_active_access(tenant_id))'
      ELSE '' END;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',
                   'v15r_' || m.tbl || '_insert', m.tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated
         WITH CHECK (public.v15_can(tenant_id, %L, ''write'')%s)',
      'v15r_' || m.tbl || '_insert', m.tbl, m.module, v_extra);

    -- UPDATE (write) مع استثناء السائق لرحلته/شحنته هو.
    v_extra := CASE WHEN m.tbl IN ('trips', 'shipments')
      THEN ' OR (driver_id = public.get_user_driver(auth.uid())
                 AND tenant_id = public.get_user_tenant(auth.uid())
                 AND public.is_user_active(auth.uid())
                 AND public.tenant_has_active_access(tenant_id))'
      ELSE '' END;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',
                   'v15r_' || m.tbl || '_update', m.tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated
         USING (public.v15_can(tenant_id, %L, ''write'')%s)
         WITH CHECK (public.v15_can(tenant_id, %L, ''write'')%s)',
      'v15r_' || m.tbl || '_update', m.tbl, m.module, v_extra, m.module, v_extra);

    -- DELETE (full).
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',
                   'v15r_' || m.tbl || '_delete', m.tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated
         USING (public.v15_can(tenant_id, %L, ''full''))',
      'v15r_' || m.tbl || '_delete', m.tbl, m.module);

    -- SELECT: منع المعطّل دائمًا؛ والمصفوفة للجداول الحساسة فقط.
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',
                   'v15r_' || m.tbl || '_select', m.tbl);
    IF m.sensitive THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated
           USING (public.v15_can(tenant_id, %L, ''read''))',
        'v15r_' || m.tbl || '_select', m.tbl, m.module);
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated
           USING (public.is_system_owner(auth.uid())
                  OR public.is_user_active(auth.uid()))',
        'v15r_' || m.tbl || '_select', m.tbl);
    END IF;
  END LOOP;
END $$;

-- invoice_items بلا tenant_id: تُفرض عبر فاتورتها.
DROP POLICY IF EXISTS v15r_invoice_items_insert ON public.invoice_items;
CREATE POLICY v15r_invoice_items_insert ON public.invoice_items
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.invoices i
                       WHERE i.id = invoice_id
                         AND public.v15_can(i.tenant_id, 'الفواتير والمالية', 'write')));
DROP POLICY IF EXISTS v15r_invoice_items_update ON public.invoice_items;
CREATE POLICY v15r_invoice_items_update ON public.invoice_items
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.invoices i
                  WHERE i.id = invoice_id
                    AND public.v15_can(i.tenant_id, 'الفواتير والمالية', 'write')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.invoices i
                       WHERE i.id = invoice_id
                         AND public.v15_can(i.tenant_id, 'الفواتير والمالية', 'write')));
DROP POLICY IF EXISTS v15r_invoice_items_delete ON public.invoice_items;
CREATE POLICY v15r_invoice_items_delete ON public.invoice_items
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.invoices i
                  WHERE i.id = invoice_id
                    AND public.v15_can(i.tenant_id, 'الفواتير والمالية', 'full')));
DROP POLICY IF EXISTS v15r_invoice_items_select ON public.invoice_items;
CREATE POLICY v15r_invoice_items_select ON public.invoice_items
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.is_system_owner(auth.uid()) OR public.is_user_active(auth.uid()));

-- trip_locations: قياس عن بُعد بسياق المستخدم (مزامنة Traccar).
DROP POLICY IF EXISTS v15r_trip_locations_insert ON public.trip_locations;
CREATE POLICY v15r_trip_locations_insert ON public.trip_locations
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.is_system_owner(auth.uid())
              OR (tenant_id = public.get_user_tenant(auth.uid())
                  AND public.is_user_active(auth.uid())
                  AND public.tenant_has_active_access(tenant_id)));
DROP POLICY IF EXISTS v15r_trip_locations_update ON public.trip_locations;
CREATE POLICY v15r_trip_locations_update ON public.trip_locations
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.is_system_owner(auth.uid())
         OR (tenant_id = public.get_user_tenant(auth.uid())
             AND public.is_user_active(auth.uid())
             AND public.tenant_has_active_access(tenant_id)))
  WITH CHECK (public.is_system_owner(auth.uid())
              OR (tenant_id = public.get_user_tenant(auth.uid())
                  AND public.is_user_active(auth.uid())
                  AND public.tenant_has_active_access(tenant_id)));
DROP POLICY IF EXISTS v15r_trip_locations_delete ON public.trip_locations;
CREATE POLICY v15r_trip_locations_delete ON public.trip_locations
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.v15_can(tenant_id, 'الرحلات', 'full'));
DROP POLICY IF EXISTS v15r_trip_locations_select ON public.trip_locations;
CREATE POLICY v15r_trip_locations_select ON public.trip_locations
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.is_system_owner(auth.uid()) OR public.is_user_active(auth.uid()));

-- traccar_configs: كتابة لمدير الشركة/مدير الأسطول فقط باشتراك فعّال وغير
-- معطّل (القراءة غير السرّية تبقى لأعضاء الشركة لعرض حالة الربط،
-- والقراءة السرّية محكومة بقسم الأسرار أدناه لا بالسياسة وحدها).
DO $$
DECLARE v_cond TEXT := $c$
  public.is_system_owner(auth.uid())
  OR (tenant_id = public.get_user_tenant(auth.uid())
      AND public.is_user_active(auth.uid())
      AND public.tenant_has_active_access(tenant_id)
      AND (public.has_tenant_role(auth.uid(), tenant_id, 'company_admin'::public.app_role)
           OR public.has_tenant_role(auth.uid(), tenant_id, 'fleet_manager'::public.app_role)))
$c$;
BEGIN
  EXECUTE 'DROP POLICY IF EXISTS v15r_traccar_configs_insert ON public.traccar_configs';
  EXECUTE format('CREATE POLICY v15r_traccar_configs_insert ON public.traccar_configs
                    AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (%s)', v_cond);
  EXECUTE 'DROP POLICY IF EXISTS v15r_traccar_configs_update ON public.traccar_configs';
  EXECUTE format('CREATE POLICY v15r_traccar_configs_update ON public.traccar_configs
                    AS RESTRICTIVE FOR UPDATE TO authenticated
                    USING (%s) WITH CHECK (%s)', v_cond, v_cond);
  EXECUTE 'DROP POLICY IF EXISTS v15r_traccar_configs_delete ON public.traccar_configs';
  EXECUTE format('CREATE POLICY v15r_traccar_configs_delete ON public.traccar_configs
                    AS RESTRICTIVE FOR DELETE TO authenticated USING (%s)', v_cond);
END $$;

-- حارس أعمدة السائق: استثناء تحديث الرحلة/الشحنة لا يفتح الحقول المالية
-- ولا نقل الصف لشركة/سائق/عميل آخر. ينطبق على من لا يملك write في الوحدة.
CREATE OR REPLACE FUNCTION public.v15_guard_driver_trip_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_system_owner(auth.uid())
     AND NOT public.v15_can(OLD.tenant_id, 'الرحلات', 'write')
  THEN
    NEW.tenant_id   := OLD.tenant_id;
    NEW.driver_id   := OLD.driver_id;
    NEW.customer_id := OLD.customer_id;
    NEW.vehicle_id  := OLD.vehicle_id;
    NEW.revenue     := OLD.revenue;
    NEW.cost        := OLD.cost;
    NEW.cost_center_id := OLD.cost_center_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_driver_trip_update ON public.trips;
CREATE TRIGGER trg_v15_guard_driver_trip_update
  BEFORE UPDATE ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_driver_trip_update();
REVOKE ALL ON FUNCTION public.v15_guard_driver_trip_update() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.v15_guard_driver_shipment_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_system_owner(auth.uid())
     AND NOT public.v15_can(OLD.tenant_id, 'الشحنات', 'write')
  THEN
    NEW.tenant_id  := OLD.tenant_id;
    NEW.driver_id  := OLD.driver_id;
    NEW.order_id   := OLD.order_id;
    NEW.vehicle_id := OLD.vehicle_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_driver_shipment_update ON public.shipments;
CREATE TRIGGER trg_v15_guard_driver_shipment_update
  BEFORE UPDATE ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_driver_shipment_update();
REVOKE ALL ON FUNCTION public.v15_guard_driver_shipment_update() FROM PUBLIC, anon, authenticated;

-- المصفوفة نفسها: لا يعدّلها إلا مالك النظام أو مدير شركتها، ولا يُكتب
-- فيها دور system_owner أبدًا، ولا مستوى فوق سقف خطة الشركة (إلا مالك
-- النظام الذي يضبط السقف نفسه). القراءة تبقى لأعضاء الشركة كما هي.
-- (القراءة تبقى لأعضاء الشركة: الواجهة تقرأ المصفوفة لتطبيقها.)
DO $$
DECLARE v_cond TEXT := $c$
  public.is_system_owner(auth.uid())
  OR (tenant_id = public.get_user_tenant(auth.uid())
      AND public.is_user_active(auth.uid())
      AND public.has_tenant_role(auth.uid(), tenant_id, 'company_admin'::public.app_role))
$c$;
BEGIN
  EXECUTE 'DROP POLICY IF EXISTS v15r_tenant_role_permissions_insert ON public.tenant_role_permissions';
  EXECUTE format('CREATE POLICY v15r_tenant_role_permissions_insert ON public.tenant_role_permissions
                    AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (%s)', v_cond);
  EXECUTE 'DROP POLICY IF EXISTS v15r_tenant_role_permissions_update ON public.tenant_role_permissions';
  EXECUTE format('CREATE POLICY v15r_tenant_role_permissions_update ON public.tenant_role_permissions
                    AS RESTRICTIVE FOR UPDATE TO authenticated
                    USING (%s) WITH CHECK (%s)', v_cond, v_cond);
  EXECUTE 'DROP POLICY IF EXISTS v15r_tenant_role_permissions_delete ON public.tenant_role_permissions';
  EXECUTE format('CREATE POLICY v15r_tenant_role_permissions_delete ON public.tenant_role_permissions
                    AS RESTRICTIVE FOR DELETE TO authenticated USING (%s)', v_cond);
END $$;

CREATE OR REPLACE FUNCTION public.v15_guard_role_permission_row()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role::text = 'system_owner' THEN
    RAISE EXCEPTION 'system_owner is never in the permission matrix';
  END IF;
  IF auth.uid() IS NOT NULL
     AND NOT public.is_system_owner(auth.uid())
     AND public.v15_level_rank(NEW.level)
         > public.v15_level_rank(public.v15_plan_ceiling(
             public.v15_tenant_plan(NEW.tenant_id), NEW.module))
  THEN
    RAISE EXCEPTION 'permission level exceeds plan ceiling for module %', NEW.module;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_role_permission_row ON public.tenant_role_permissions;
CREATE TRIGGER trg_v15_guard_role_permission_row
  BEFORE INSERT OR UPDATE ON public.tenant_role_permissions
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_role_permission_row();
REVOKE ALL ON FUNCTION public.v15_guard_role_permission_row() FROM PUBLIC, anon, authenticated;

-- =====================================================================
-- ب) حماية الأسرار خادميًا: Traccar ومفاتيح الترخيص
-- =====================================================================
-- الوضع القائم (من types.ts والترحيلات): traccar_configs.password نصّي
-- وسياسة قراءته لأي عضو شركة؛ license_keys.license_key مقروء لأي عضو
-- شركة بسياسة tenant_read. السياسة وحدها لا تحجب عمودًا، لذا الحجب هنا
-- بامتياز عمود (column privilege): سحب SELECT على الجدول من authenticated
-- وanon ثم منح SELECT على الأعمدة غير السرّية فقط. الكتابة (INSERT/UPDATE)
-- تبقى ممكنة فالسرّ «يُكتب ولا يُقرأ» من المتصفح أبدًا، حتى لمالك النظام
-- عبر API؛ قراءته الوحيدة service_role في الدوال الخادمية المفحوصة.
--
-- شرط كود مرافق (في README، بدونه تنكسر المزامنة/العرض لا الأمن):
--   - src/lib/traccar.functions.ts يقرأ الإعداد بـsupabaseAdmin لا بسياق
--     المستخدم، بعد التحقق من شركة المستخدم كما يفعل الآن.
--   - src/lib/license.functions.ts refreshOfflineToken بـsupabaseAdmin.
--   - واجهتا app.system-owner وapp.license تطلبان license_key_masked
--     بدل license_key، ولا select('*') على license_keys.
-- التشفير عند السكون (Vault/pgsodium) وتدوير الأسرار القائمة يبقيان
-- بندًا لاحقًا معلنًا؛ هذا القسم يغلق القراءة عبر API فقط.

-- ب1) Traccar: عمود مؤشر «مضبوط؟» دون كشف القيمة.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'traccar_configs'
                    AND column_name = 'password_set') THEN
    ALTER TABLE public.traccar_configs
      ADD COLUMN password_set BOOLEAN
      GENERATED ALWAYS AS (password IS NOT NULL AND password <> '') STORED;
  END IF;
END $$;

REVOKE SELECT ON public.traccar_configs FROM authenticated, anon, PUBLIC;
GRANT SELECT (id, tenant_id, base_url, username, enabled, last_sync_at,
              password_set, created_at, updated_at)
  ON public.traccar_configs TO authenticated;
-- الكتابة تبقى محكومة بالسياسات (مدير شركة/أسطول + القسم أ).
GRANT INSERT, UPDATE, DELETE ON public.traccar_configs TO authenticated;
GRANT ALL ON public.traccar_configs TO service_role;

-- ب2) مفاتيح الترخيص: عرض مقنّع فقط (آخر 4 رموز للتمييز، لا للتفعيل).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'license_keys'
                    AND column_name = 'license_key_masked') THEN
    ALTER TABLE public.license_keys
      ADD COLUMN license_key_masked TEXT
      GENERATED ALWAYS AS (
        CASE WHEN license_key IS NULL OR length(license_key) < 4 THEN '••••'
             ELSE '••••-' || right(license_key, 4) END
      ) STORED;
  END IF;
END $$;

REVOKE SELECT ON public.license_keys FROM authenticated, anon, PUBLIC;
GRANT SELECT (id, tenant_id, plan_key, max_users, max_vehicles,
              issued_at, issued_by, activated_at, expires_at,
              revoked_at, revoked_reason, notes, license_key_masked,
              created_at, updated_at)
  ON public.license_keys TO authenticated;
-- إنشاء/إلغاء المفاتيح يبقى لمالك النظام بالسياسة القائمة؛ التفعيل
-- خادمي بـservice_role كما هو في license.functions.ts.
GRANT INSERT, UPDATE, DELETE ON public.license_keys TO authenticated;
GRANT ALL ON public.license_keys TO service_role;

-- ملاحظة RETURNING: أي insert/update بـRETURNING * أو RETURNING password/
-- license_key سيفشل بامتياز العمود؛ الواجهات تطلب أعمدة صريحة (شرط README).

-- =====================================================================
-- هـ) حقول ناقصة ثبت غيابها في types.ts (قبل الفوترة والإقفال لاعتمادهما)
-- =====================================================================

-- هـ1) ضريبة مصروف قابلة للخصم. تعريف amount لا يتغير: المبلغ الإجمالي
-- المستحق/المدفوع (TTC) كما هو في الدين والربح؛ tax_amount هو جزء TVA
-- الموثّق داخله فقط. القديم بلا ضريبة يبقى NULL = غير موثّق، فيُستبعد
-- من تقرير TVA ولا يُخترع له رقم. مرجع فاتورة المورد للتوثيق.
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS supplier_invoice_ref TEXT;

DO $$
BEGIN
  BEGIN
    ALTER TABLE public.expenses ADD CONSTRAINT expenses_tax_rate_range
      CHECK (tax_rate IS NULL OR (tax_rate >= 0 AND tax_rate <= 100));
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN check_violation THEN NULL;
  END;
  BEGIN
    ALTER TABLE public.expenses ADD CONSTRAINT expenses_tax_amount_range
      CHECK (tax_amount IS NULL OR (tax_amount >= 0 AND tax_amount <= amount));
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN check_violation THEN NULL;
  END;
END $$;

-- إن أُدخلت النسبة وحدها حُسب الجزء من الإجمالي TTC: amount*r/(100+r).
-- مثال يدوي: مصروف 12000 بنسبة 20% => TVA = 2000 وصافي HT = 10000.
CREATE OR REPLACE FUNCTION public.v15_fill_expense_tax()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.tax_rate IS NOT NULL AND NEW.tax_amount IS NULL THEN
    NEW.tax_amount := round(NEW.amount * NEW.tax_rate / (100 + NEW.tax_rate), 2);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_fill_expense_tax ON public.expenses;
CREATE TRIGGER trg_v15_fill_expense_tax
  BEFORE INSERT OR UPDATE OF amount, tax_rate, tax_amount ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.v15_fill_expense_tax();
REVOKE ALL ON FUNCTION public.v15_fill_expense_tax() FROM PUBLIC, anon, authenticated;

-- هـ2) مركز تكلفة حادث/مخالفة. الوقود والصيانة والمصاريف والرحلات
-- عندها cost_center_id ووراثة من المركبة أصلًا (ترحيل 20260707142440)؛
-- الغائب هو incidents وviolations فقط.
ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS cost_center_id UUID
    REFERENCES public.cost_centers(id) ON DELETE SET NULL;
ALTER TABLE public.violations
  ADD COLUMN IF NOT EXISTS cost_center_id UUID
    REFERENCES public.cost_centers(id) ON DELETE SET NULL;

DROP TRIGGER IF EXISTS trg_v15_incidents_cc ON public.incidents;
CREATE TRIGGER trg_v15_incidents_cc
  BEFORE INSERT ON public.incidents
  FOR EACH ROW EXECUTE FUNCTION public.inherit_cost_center_from_vehicle();
DROP TRIGGER IF EXISTS trg_v15_violations_cc ON public.violations;
CREATE TRIGGER trg_v15_violations_cc
  BEFORE INSERT ON public.violations
  FOR EACH ROW EXECUTE FUNCTION public.inherit_cost_center_from_vehicle();

-- تعبئة رجعية من مركبة كل حادث/مخالفة قائم (حيث المركز فارغ فقط).
UPDATE public.incidents i
   SET cost_center_id = v.cost_center_id
  FROM public.vehicles v
 WHERE v.id = i.vehicle_id AND i.cost_center_id IS NULL
   AND v.cost_center_id IS NOT NULL AND v.tenant_id = i.tenant_id;
UPDATE public.violations x
   SET cost_center_id = v.cost_center_id
  FROM public.vehicles v
 WHERE v.id = x.vehicle_id AND x.cost_center_id IS NULL
   AND v.cost_center_id IS NOT NULL AND v.tenant_id = x.tenant_id;

-- هـ3) ربط راتب HR بمصروفه مرة واحدة. القاعدة القائمة معلنة في الواجهة:
-- الرواتب تشغيلية ولا تدخل ربح اللوحة، وتُسجّل مصروف رواتب في المالية
-- مرة واحدة. هذا الربط لا يغيّر التعريف ولا ينشئ مصروفًا تلقائيًا؛
-- يمنع فقط ربط راتبين بالمصروف نفسه أو ربط مصروف شركة أخرى، حتى يثبت
-- أن التسجيل الواحد هو هذا الراتب. قرار إدخال الرواتب في الربح يبقى
-- لمالك النظام صراحة (بند الخطة أ9) ولا يُتخذ هنا صامتًا.
ALTER TABLE public.payroll
  ADD COLUMN IF NOT EXISTS expense_id UUID
    REFERENCES public.expenses(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cost_center_id UUID
    REFERENCES public.cost_centers(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_expense_once
  ON public.payroll (expense_id) WHERE expense_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.v15_guard_payroll_expense_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.expense_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.expenses e
     WHERE e.id = NEW.expense_id AND e.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'payroll expense does not belong to this tenant';
  END IF;
  IF NEW.cost_center_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cost_centers c
     WHERE c.id = NEW.cost_center_id AND c.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'payroll cost center does not belong to this tenant';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_payroll_expense_link ON public.payroll;
CREATE TRIGGER trg_v15_guard_payroll_expense_link
  BEFORE INSERT OR UPDATE OF expense_id, cost_center_id, tenant_id ON public.payroll
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_payroll_expense_link();
REVOKE ALL ON FUNCTION public.v15_guard_payroll_expense_link() FROM PUBLIC, anon, authenticated;

-- هـ4) ربط رحلة بطلب نقلها (غائب في types.ts): شرط منع ازدواج الفوترة
-- بين مصدر الرحلة ومصدر الطلب في القسم ج. تعبئته يدوية/من الواجهة؛
-- لا تخمين رجعيًا من العميل/الوجهة.
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS transport_order_id UUID
    REFERENCES public.transport_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_trips_transport_order
  ON public.trips (transport_order_id) WHERE transport_order_id IS NOT NULL;

-- =====================================================================
-- ج) فاتورة رحلة تلقائية: TVA + بند + منع ازدواج خادمي
-- =====================================================================
-- القائم: مشغّل ينشئ مسودة بلا TVA وبلا بنود، ورقم INV-تاريخ-جزء UUID،
-- ومنع التكرار بحث نصي في notes فقط (قابل للكسر بالتعديل/التزامن).
-- هنا: عمود trip_id صريح + قيد فريد جزئي + رقم متسلسل الشركة +
-- TVA من tenants.tax_rate + بند فاتورة واحد + حارس مصدرين.

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS trip_id UUID
    REFERENCES public.trips(id) ON DELETE SET NULL;
ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12,2);

-- هل إيراد الرحلة المدخل TTC أم HT؟ غير معرّف في التطبيق (إيراد تشغيلي
-- يدوي، وسعر الطلب HT محاسبيًا). الافتراضي true يحفظ مجموع الفاتورة
-- الحالي كما هو (total = revenue) ويستخرج TVA منه؛ قلبُه false يجعل
-- revenue صافي HT وتُضاف TVA فوقه. قرار مالك صريح قبل التطبيق (README)،
-- ولا يُغيَّر مجموع أي فاتورة قائمة بهذا الترحيل.
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS auto_invoice_revenue_is_ttc BOOLEAN NOT NULL DEFAULT true;

-- تعبئة trip_id رجعيًا من وسم TRIP:<uuid> الذي كتبه المشغّل القائم،
-- بشرط وجود الرحلة وانتمائها لشركة الفاتورة نفسها.
UPDATE public.invoices i
   SET trip_id = t.id
  FROM public.trips t
 WHERE i.trip_id IS NULL
   AND t.tenant_id = i.tenant_id
   AND i.notes LIKE '%TRIP:' || t.id::text || '%';

-- فحص قبلي صريح: إن وُجدت فواتير قائمة مكررة لرحلة واحدة توقّف
-- الترحيل كله (معاملة واحدة) بدل حذف أو دمج صامت؛ تُعالج يدويًا أولًا
-- (إلغاء/أرشفة المكرر) ثم يُعاد التشغيل. استعلام الكشف في README.
DO $$
DECLARE v_dup INT;
BEGIN
  SELECT count(*) INTO v_dup FROM (
    SELECT tenant_id, trip_id FROM public.invoices
     WHERE trip_id IS NOT NULL AND archived_at IS NULL AND status <> 'cancelled'
     GROUP BY tenant_id, trip_id HAVING count(*) > 1
  ) d;
  IF v_dup > 0 THEN
    RAISE EXCEPTION 'v15 preflight: % trip(s) already have duplicate live invoices; resolve manually before applying', v_dup;
  END IF;
END $$;

-- رحلة واحدة = فاتورة قائمة واحدة. الملغاة/المؤرشفة لا تحجب إعادة إصدار.
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_trip_once
  ON public.invoices (tenant_id, trip_id)
  WHERE trip_id IS NOT NULL AND archived_at IS NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS idx_invoices_trip
  ON public.invoices (trip_id) WHERE trip_id IS NOT NULL;

-- ترقيم متسلسل: الدالة القائمة next_invoice_number بلا فحص شركة؛ أي
-- مستخدم مسجل يستطيع حرق أرقام شركة أخرى. تُحصَّن هنا مع بقاء صيغتها.
CREATE OR REPLACE FUNCTION public.next_invoice_number(_tenant_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix text;
  v_format text;
  n int;
  formatted text;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_system_owner(auth.uid())
     AND public.get_user_tenant(auth.uid()) IS DISTINCT FROM _tenant_id
  THEN
    RAISE EXCEPTION 'invoice numbering is limited to your own company';
  END IF;

  UPDATE public.tenants
     SET invoice_next_number = invoice_next_number + 1
   WHERE id = _tenant_id
   RETURNING invoice_next_number - 1, invoice_prefix, invoice_number_format
     INTO n, v_prefix, v_format;

  IF n IS NULL THEN
    RAISE EXCEPTION 'Tenant not found: %', _tenant_id;
  END IF;

  formatted := coalesce(v_format, '{PREFIX}-{YYYY}-{####}');
  formatted := replace(formatted, '{PREFIX}',  coalesce(v_prefix, 'FAC'));
  formatted := replace(formatted, '{YYYY}',    to_char(now(), 'YYYY'));
  formatted := replace(formatted, '{YY}',      to_char(now(), 'YY'));
  formatted := replace(formatted, '{MM}',      to_char(now(), 'MM'));
  formatted := replace(formatted, '{#####}',   lpad(n::text, 5, '0'));
  formatted := replace(formatted, '{####}',    lpad(n::text, 4, '0'));
  formatted := replace(formatted, '{###}',     lpad(n::text, 3, '0'));
  RETURN formatted;
END;
$$;
REVOKE ALL ON FUNCTION public.next_invoice_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_invoice_number(uuid) TO authenticated, service_role;

-- حارس المصدرين: فاتورة رحلة وفاتورة طلبها المرتبط عن الإيراد نفسه
-- ازدواج، أيًّا كان المنشئ (تلقائي أو يدوي). فواتير طلب متعددة بلا رحلة
-- تبقى مسموحة (فوترة جزئية مشروعة)؛ المحظور فقط اجتماع المصدرين.
CREATE OR REPLACE FUNCTION public.v15_guard_invoice_source_dup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.archived_at IS NOT NULL OR NEW.status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  -- فاتورة رحلة جديدة وطلبها مفوتر أصلًا.
  IF NEW.trip_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.trips t
      JOIN public.invoices i
        ON i.transport_order_id = t.transport_order_id
       AND i.tenant_id = NEW.tenant_id
       AND i.id <> NEW.id
       AND i.archived_at IS NULL AND i.status <> 'cancelled'
     WHERE t.id = NEW.trip_id AND t.transport_order_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'trip order already invoiced: duplicate billing prevented';
  END IF;
  -- فاتورة طلب جديد ورحلة مرتبطة به مفوترة أصلًا.
  IF NEW.transport_order_id IS NOT NULL AND NEW.trip_id IS NULL AND EXISTS (
    SELECT 1 FROM public.trips t
      JOIN public.invoices i
        ON i.trip_id = t.id
       AND i.tenant_id = NEW.tenant_id
       AND i.id <> NEW.id
       AND i.archived_at IS NULL AND i.status <> 'cancelled'
     WHERE t.transport_order_id = NEW.transport_order_id
  ) THEN
    RAISE EXCEPTION 'linked trip already invoiced: duplicate billing prevented';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_invoice_source_dup ON public.invoices;
CREATE TRIGGER trg_v15_guard_invoice_source_dup
  BEFORE INSERT OR UPDATE OF trip_id, transport_order_id, status, archived_at
  ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_invoice_source_dup();
REVOKE ALL ON FUNCTION public.v15_guard_invoice_source_dup() FROM PUBLIC, anon, authenticated;

-- المشغّل التلقائي الجديد. أمثلة يدوية بنسبة 20% وإيراد 12000:
--   TTC (افتراضي): subtotal 10000 + TVA 2000 = total 12000.
--   HT:            subtotal 12000 + TVA 2400 = total 14400.
-- التقريب: TVA = total - subtotal في TTC حتى يجمع البند والرأس تمامًا.
CREATE OR REPLACE FUNCTION public.auto_invoice_on_trip_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rate NUMERIC(5,2);
  v_is_ttc BOOLEAN;
  v_subtotal NUMERIC(12,2);
  v_tax NUMERIC(12,2);
  v_total NUMERIC(12,2);
  v_invoice_id UUID;
BEGIN
  IF NEW.status = 'completed'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed')
     AND NEW.customer_id IS NOT NULL
     AND COALESCE(NEW.revenue, 0) > 0
  THEN
    -- تسلسل متزامن لكل رحلة؛ والقيد الفريد هو الحكم الأخير.
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.id::text, 15));

    IF EXISTS (SELECT 1 FROM public.invoices
                WHERE tenant_id = NEW.tenant_id AND trip_id = NEW.id
                  AND archived_at IS NULL AND status <> 'cancelled') THEN
      RETURN NEW;
    END IF;
    -- طلب الرحلة مفوتر يدويًا: لا فاتورة ثانية (الحارس يرفض أيضًا).
    IF NEW.transport_order_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.invoices
       WHERE tenant_id = NEW.tenant_id
         AND transport_order_id = NEW.transport_order_id
         AND archived_at IS NULL AND status <> 'cancelled'
    ) THEN
      RETURN NEW;
    END IF;

    SELECT COALESCE(tax_rate, 20), auto_invoice_revenue_is_ttc
      INTO v_rate, v_is_ttc
      FROM public.tenants WHERE id = NEW.tenant_id;
    v_rate := COALESCE(v_rate, 20);
    v_is_ttc := COALESCE(v_is_ttc, true);

    IF v_is_ttc THEN
      v_total := round(NEW.revenue, 2);
      v_subtotal := round(v_total / (1 + v_rate / 100), 2);
      v_tax := v_total - v_subtotal;
    ELSE
      v_subtotal := round(NEW.revenue, 2);
      v_tax := round(v_subtotal * v_rate / 100, 2);
      v_total := v_subtotal + v_tax;
    END IF;

    INSERT INTO public.invoices (
      tenant_id, customer_id, trip_id, transport_order_id, cost_center_id,
      invoice_number, status, subtotal, tax_rate, tax_amount, total,
      paid_amount, notes, issue_date, due_date
    ) VALUES (
      NEW.tenant_id, NEW.customer_id, NEW.id, NEW.transport_order_id,
      NEW.cost_center_id,
      public.next_invoice_number(NEW.tenant_id), 'draft',
      v_subtotal, v_rate, v_tax, v_total, 0,
      'TRIP:' || NEW.id::text || ' — فاتورة تلقائية من الرحلة ' || COALESCE(NEW.trip_number, ''),
      CURRENT_DATE, CURRENT_DATE + INTERVAL '30 days'
    )
    ON CONFLICT (tenant_id, trip_id)
      WHERE trip_id IS NOT NULL AND archived_at IS NULL AND status <> 'cancelled'
      DO NOTHING
    RETURNING id INTO v_invoice_id;

    IF v_invoice_id IS NOT NULL THEN
      INSERT INTO public.invoice_items (
        invoice_id, description, quantity, unit_price, amount,
        tax_rate, tax_amount
      ) VALUES (
        v_invoice_id,
        'نقل — رحلة ' || COALESCE(NEW.trip_number, '')
          || ' من ' || COALESCE(NEW.origin, '') || ' إلى ' || COALESCE(NEW.destination, ''),
        1, v_subtotal, v_subtotal, v_rate, v_tax
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.auto_invoice_on_trip_complete() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auto_invoice_on_trip_complete ON public.trips;
CREATE TRIGGER trg_auto_invoice_on_trip_complete
  AFTER INSERT OR UPDATE OF status ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.auto_invoice_on_trip_complete();

-- =====================================================================
-- د) إقفال فترة محاسبية
-- =====================================================================
-- فترة مقفلة تمنع إنشاء/تعديل/حذف السجلات المالية المؤرخة داخلها:
-- فواتير (issue_date)، مصاريف (expense_date)، رواتب (شهر/سنة الفترة)،
-- ومدفوعات (paid_at) إن وُجد جدولها من ترحيل المدفوعات. المنع بمشغّل
-- فيسري على API والدوال الخادمية معًا؛ لا تجاوز إلا بفتح موثّق بسبب من
-- مدير الشركة (أو مالك النظام) يُسجَّل في audit_log. إقفال فترة تشمل
-- اليوم يمنع فاتورة الرحلة التلقائية المؤرخة اليوم فيفشل إكمال الرحلة:
-- تُقفل الفترات المنتهية فقط (تنبيه README).
CREATE TABLE IF NOT EXISTS public.accounting_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'open')),
  closed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reopened_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reopened_at TIMESTAMPTZ,
  reopen_reason TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT accounting_periods_range CHECK (period_end >= period_start),
  CONSTRAINT accounting_periods_reopen_reason
    CHECK (status <> 'open' OR reopened_at IS NULL
           OR (reopen_reason IS NOT NULL AND btrim(reopen_reason) <> ''))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_periods_tenant_range
  ON public.accounting_periods (tenant_id, period_start, period_end);
CREATE INDEX IF NOT EXISTS idx_accounting_periods_lookup
  ON public.accounting_periods (tenant_id, status, period_start, period_end);

ALTER TABLE public.accounting_periods ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.accounting_periods TO authenticated;
GRANT ALL ON public.accounting_periods TO service_role;

DROP POLICY IF EXISTS accounting_periods_tenant_read ON public.accounting_periods;
CREATE POLICY accounting_periods_tenant_read ON public.accounting_periods
  FOR SELECT TO authenticated
  USING (public.is_system_owner(auth.uid())
         OR tenant_id = public.get_user_tenant(auth.uid()));
-- الإقفال: مدير الشركة أو المحاسب. الفتح والحذف: مدير الشركة فقط
-- (يفرضه مشغّل الفتح أدناه زيادة على السياسة).
DROP POLICY IF EXISTS accounting_periods_finance_write ON public.accounting_periods;
CREATE POLICY accounting_periods_finance_write ON public.accounting_periods
  FOR INSERT TO authenticated
  WITH CHECK (public.is_system_owner(auth.uid())
         OR (tenant_id = public.get_user_tenant(auth.uid())
             AND public.is_user_active(auth.uid())
             AND (public.has_tenant_role(auth.uid(), tenant_id, 'company_admin'::public.app_role)
                  OR public.has_tenant_role(auth.uid(), tenant_id, 'accountant'::public.app_role))));
DROP POLICY IF EXISTS accounting_periods_finance_update ON public.accounting_periods;
CREATE POLICY accounting_periods_finance_update ON public.accounting_periods
  FOR UPDATE TO authenticated
  USING (public.is_system_owner(auth.uid())
         OR (tenant_id = public.get_user_tenant(auth.uid())
             AND public.is_user_active(auth.uid())
             AND (public.has_tenant_role(auth.uid(), tenant_id, 'company_admin'::public.app_role)
                  OR public.has_tenant_role(auth.uid(), tenant_id, 'accountant'::public.app_role))))
  WITH CHECK (public.is_system_owner(auth.uid())
         OR (tenant_id = public.get_user_tenant(auth.uid())
             AND public.is_user_active(auth.uid())
             AND (public.has_tenant_role(auth.uid(), tenant_id, 'company_admin'::public.app_role)
                  OR public.has_tenant_role(auth.uid(), tenant_id, 'accountant'::public.app_role))));
-- حذف فترة (محو الإقفال نفسه) لمدير الشركة أو مالك النظام فقط.
DROP POLICY IF EXISTS accounting_periods_admin_delete ON public.accounting_periods;
CREATE POLICY accounting_periods_admin_delete ON public.accounting_periods
  FOR DELETE TO authenticated
  USING (public.is_system_owner(auth.uid())
         OR (tenant_id = public.get_user_tenant(auth.uid())
             AND public.is_user_active(auth.uid())
             AND public.has_tenant_role(auth.uid(), tenant_id, 'company_admin'::public.app_role)));
-- الاشتراك المنتهي لا يمنع إقفال فترة (عمل محاسبي ختامي) لكن التعطيل يمنع.
DROP POLICY IF EXISTS v15r_accounting_periods_select ON public.accounting_periods;
CREATE POLICY v15r_accounting_periods_select ON public.accounting_periods
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.is_system_owner(auth.uid()) OR public.is_user_active(auth.uid()));

CREATE OR REPLACE FUNCTION public.v15_guard_period_reopen()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.closed_by := COALESCE(NEW.closed_by, auth.uid());
    IF NEW.status = 'open' THEN
      RAISE EXCEPTION 'accounting period is created closed; reopening is a documented update';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'closed' AND NEW.status = 'open' THEN
    IF NEW.reopen_reason IS NULL OR btrim(NEW.reopen_reason) = '' THEN
      RAISE EXCEPTION 'reopening a closed period requires a reason';
    END IF;
    IF auth.uid() IS NOT NULL
       AND NOT public.is_system_owner(auth.uid())
       AND NOT public.has_tenant_role(auth.uid(), OLD.tenant_id, 'company_admin'::public.app_role)
    THEN
      RAISE EXCEPTION 'only the company admin may reopen a closed period';
    END IF;
    NEW.reopened_by := auth.uid();
    NEW.reopened_at := now();
    INSERT INTO public.audit_log (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    VALUES (OLD.tenant_id, auth.uid(), 'period_reopened', 'accounting_period', OLD.id,
            jsonb_build_object('period_start', OLD.period_start, 'period_end', OLD.period_end),
            jsonb_build_object('reopen_reason', NEW.reopen_reason));
  END IF;
  IF OLD.status = 'open' AND NEW.status = 'closed' THEN
    NEW.closed_by := auth.uid();
    NEW.closed_at := now();
    INSERT INTO public.audit_log (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    VALUES (OLD.tenant_id, auth.uid(), 'period_reclosed', 'accounting_period', OLD.id,
            jsonb_build_object('reopen_reason', OLD.reopen_reason),
            jsonb_build_object('period_start', NEW.period_start, 'period_end', NEW.period_end));
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_period_reopen ON public.accounting_periods;
CREATE TRIGGER trg_v15_guard_period_reopen
  BEFORE INSERT OR UPDATE ON public.accounting_periods
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_period_reopen();
REVOKE ALL ON FUNCTION public.v15_guard_period_reopen() FROM PUBLIC, anon, authenticated;

-- فحص تاريخ داخل فترة مقفلة لشركة.
CREATE OR REPLACE FUNCTION public.v15_period_is_closed(_tenant_id UUID, _date DATE)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT _date IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.accounting_periods p
     WHERE p.tenant_id = _tenant_id AND p.status = 'closed'
       AND _date BETWEEN p.period_start AND p.period_end
  );
$$;
REVOKE ALL ON FUNCTION public.v15_period_is_closed(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.v15_period_is_closed(UUID, DATE) TO authenticated, service_role;

-- مشغّلات المنع. كل جدول بتاريخه المحاسبي؛ التعديل يُفحص بتاريخيه
-- القديم والجديد حتى لا يُنقل سجل إلى داخل فترة مقفلة أو خارجها.
CREATE OR REPLACE FUNCTION public.v15_guard_invoice_period()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE')
     AND public.v15_period_is_closed(OLD.tenant_id, OLD.issue_date) THEN
    RAISE EXCEPTION 'accounting period is closed for invoice date %', OLD.issue_date;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND public.v15_period_is_closed(NEW.tenant_id, NEW.issue_date) THEN
    RAISE EXCEPTION 'accounting period is closed for invoice date %', NEW.issue_date;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_invoice_period ON public.invoices;
CREATE TRIGGER trg_v15_guard_invoice_period
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_invoice_period();
REVOKE ALL ON FUNCTION public.v15_guard_invoice_period() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.v15_guard_expense_period()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE')
     AND public.v15_period_is_closed(OLD.tenant_id, OLD.expense_date) THEN
    RAISE EXCEPTION 'accounting period is closed for expense date %', OLD.expense_date;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND public.v15_period_is_closed(NEW.tenant_id, NEW.expense_date) THEN
    RAISE EXCEPTION 'accounting period is closed for expense date %', NEW.expense_date;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_expense_period ON public.expenses;
CREATE TRIGGER trg_v15_guard_expense_period
  BEFORE INSERT OR UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_expense_period();
REVOKE ALL ON FUNCTION public.v15_guard_expense_period() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.v15_guard_payroll_period()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old DATE; v_new DATE;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := make_date(OLD.period_year, OLD.period_month, 1);
    IF public.v15_period_is_closed(OLD.tenant_id, v_old) THEN
      RAISE EXCEPTION 'accounting period is closed for payroll %-%', OLD.period_year, OLD.period_month;
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := make_date(NEW.period_year, NEW.period_month, 1);
    IF public.v15_period_is_closed(NEW.tenant_id, v_new) THEN
      RAISE EXCEPTION 'accounting period is closed for payroll %-%', NEW.period_year, NEW.period_month;
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trg_v15_guard_payroll_period ON public.payroll;
CREATE TRIGGER trg_v15_guard_payroll_period
  BEFORE INSERT OR UPDATE OR DELETE ON public.payroll
  FOR EACH ROW EXECUTE FUNCTION public.v15_guard_payroll_period();
REVOKE ALL ON FUNCTION public.v15_guard_payroll_period() FROM PUBLIC, anon, authenticated;

-- المدفوعات إن وُجدت (ترحيل المدفوعات المقترح): إلغاء دفعة داخل فترة
-- مقفلة تعديلٌ ممنوع أيضًا؛ التصحيح بقيد عكسي في فترة مفتوحة.
DO $$
BEGIN
  IF to_regclass('public.payments') IS NOT NULL THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.v15_guard_payment_period()
      RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $body$
      BEGIN
        IF TG_OP IN ('UPDATE', 'DELETE')
           AND public.v15_period_is_closed(OLD.tenant_id, OLD.paid_at::date) THEN
          RAISE EXCEPTION 'accounting period is closed for payment date %', OLD.paid_at::date;
        END IF;
        IF TG_OP IN ('INSERT', 'UPDATE')
           AND public.v15_period_is_closed(NEW.tenant_id, NEW.paid_at::date) THEN
          RAISE EXCEPTION 'accounting period is closed for payment date %', NEW.paid_at::date;
        END IF;
        RETURN COALESCE(NEW, OLD);
      END;
      $body$;
    $fn$;
    EXECUTE 'DROP TRIGGER IF EXISTS trg_v15_guard_payment_period ON public.payments';
    EXECUTE 'CREATE TRIGGER trg_v15_guard_payment_period
               BEFORE INSERT OR UPDATE OR DELETE ON public.payments
               FOR EACH ROW EXECUTE FUNCTION public.v15_guard_payment_period()';
    EXECUTE 'REVOKE ALL ON FUNCTION public.v15_guard_payment_period() FROM PUBLIC, anon, authenticated';
  ELSE
    RAISE NOTICE 'v15: payments table absent, payment period guard skipped (re-run after payments migration)';
  END IF;
END $$;

COMMIT;

-- =====================================================================
-- نهاية المقترح. لا شيء هنا نُفّذ بمجرد كتابة الملف.
-- التحقق والاختبار والتراجع: 20270102130000_v15_pending_proposed.README.md
-- =====================================================================
