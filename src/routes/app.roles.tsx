import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/dashboard-layout";
import { Shield, Loader2, Check, X, Users as UsersIcon, Save } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { invalidatePermissionsCache } from "@/hooks/use-permission";
import { clampToPlan, planCeiling } from "@/lib/permissions";

export const Route = createFileRoute("/app/roles")({ component: RolesPage });

type Level = "none" | "read" | "write" | "full";
const LEVEL_TO_CAP: Record<Level, "-" | "R" | "W" | "F"> = { none: "-", read: "R", write: "W", full: "F" };
const CAP_TO_LEVEL: Record<"-" | "R" | "W" | "F", Level> = { "-": "none", R: "read", W: "write", F: "full" };


type RoleKey =
  | "system_owner" | "company_admin" | "ops_manager" | "fleet_manager"
  | "maintenance" | "accountant" | "receptionist" | "driver";

type RoleDef = {
  key: RoleKey;
  label: string;
  description: string;
  color: string;
};

const ROLES: RoleDef[] = [
  { key: "company_admin", label: "مدير الشركة", description: "صلاحيات كاملة داخل الشركة، إدارة المستخدمين والأدوار والفوترة.", color: "bg-primary/10 text-primary border-primary/30" },
  { key: "ops_manager", label: "مدير العمليات", description: "إدارة الأوامر، الشحنات، الرحلات، والتعيينات اليومية.", color: "bg-accent/10 text-accent border-accent/30" },
  { key: "fleet_manager", label: "مسؤول الأسطول", description: "إدارة المركبات، السائقين، الوثائق، وتنبيهات الانتهاء.", color: "bg-blue-500/10 text-blue-600 border-blue-500/30" },
  { key: "maintenance", label: "مسؤول الصيانة", description: "أوامر الصيانة، قطع الغيار، الوقود، والأعطال.", color: "bg-orange-500/10 text-orange-600 border-orange-500/30" },
  { key: "accountant", label: "المحاسب", description: "الفواتير، المصاريف، المدفوعات، والتقارير المالية.", color: "bg-emerald-500/10 text-emerald-600 border-emerald-500/30" },
  { key: "receptionist", label: "الاستقبال", description: "إدخال العملاء والأوامر واستقبال الطلبات فقط.", color: "bg-purple-500/10 text-purple-600 border-purple-500/30" },
  { key: "driver", label: "السائق", description: "الوصول لتطبيق السائق: رحلاتي، رفع الوثائق، تحديث الحالة.", color: "bg-muted text-muted-foreground border-border" },
];

type MatrixRow = { module: string; caps: Partial<Record<RoleKey, "R" | "W" | "F" | "-">> };

// R = قراءة, W = قراءة+كتابة, F = كامل (يشمل حذف/إدارة), - = بدون
const MATRIX: MatrixRow[] = [
  { module: "المستخدمون والأدوار",  caps: { company_admin: "F" } },
  { module: "الفوترة والاشتراك",    caps: { company_admin: "F", accountant: "R" } },
  { module: "العملاء (CRM)",         caps: { company_admin: "F", ops_manager: "W", receptionist: "W", accountant: "R" } },
  { module: "العقود",                caps: { company_admin: "F", ops_manager: "W", accountant: "R" } },
  { module: "أوامر النقل",           caps: { company_admin: "F", ops_manager: "F", receptionist: "W", accountant: "R" } },
  { module: "الشحنات",               caps: { company_admin: "F", ops_manager: "F", fleet_manager: "W", accountant: "R" } },
  { module: "الرحلات",               caps: { company_admin: "F", ops_manager: "F", fleet_manager: "W", driver: "R" } },
  { module: "تتبع GPS",              caps: { company_admin: "R", ops_manager: "R", fleet_manager: "R" } },
  { module: "المركبات",              caps: { company_admin: "F", fleet_manager: "F", maintenance: "R" } },
  { module: "السائقون",              caps: { company_admin: "F", fleet_manager: "F", ops_manager: "R" } },
  { module: "الوقود",                caps: { company_admin: "F", fleet_manager: "W", maintenance: "W", accountant: "R" } },
  { module: "الصيانة",               caps: { company_admin: "F", maintenance: "F", fleet_manager: "R", accountant: "R" } },
  { module: "الحوادث والمخالفات",    caps: { company_admin: "F", fleet_manager: "W", ops_manager: "R" } },
  { module: "المستودعات والمخزون",   caps: { company_admin: "F", ops_manager: "W", accountant: "R" } },
  { module: "الوثائق",               caps: { company_admin: "F", ops_manager: "W", fleet_manager: "W", accountant: "R", driver: "R" } },
  { module: "الفواتير والمالية",     caps: { company_admin: "F", accountant: "F", ops_manager: "R" } },
  { module: "التقارير و KPI",        caps: { company_admin: "F", ops_manager: "R", fleet_manager: "R", accountant: "R" } },
];

const CAP_META: Record<"R" | "W" | "F" | "-", { label: string; cls: string }> = {
  F: { label: "كامل",    cls: "bg-success/15 text-success" },
  W: { label: "كتابة",   cls: "bg-primary/15 text-primary" },
  R: { label: "قراءة",   cls: "bg-muted text-muted-foreground" },
  "-": { label: "—",     cls: "" },
};

function RolesPage() {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [tenants, setTenants] = useState<Array<{ id: string; name: string }>>([]);
  const [plan, setPlan] = useState<string | null>(null);
  const [subInfo, setSubInfo] = useState<string>("");
  const [overrides, setOverrides] = useState<Record<string, Level>>({}); // key: `${module}::${role}`
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const keyOf = (module: string, role: RoleKey) => `${module}::${role}`;

  const effective = useMemo(() => {
    const m: Record<string, Level> = {};
    MATRIX.forEach((row) => {
      ROLES.forEach((r) => {
        const cap = row.caps[r.key] ?? "-";
        m[keyOf(row.module, r.key)] = CAP_TO_LEVEL[cap];
      });
    });
    Object.entries(overrides).forEach(([k, v]) => { m[k] = v; });
    return m;
  }, [overrides]);

  const loadTenant = async (tid: string, uid: string) => {
    setLoading(true);
    setTenantId(tid);
    const [{ data: rolesRows, error }, { data: adminRow }, { data: perms }, { data: sub }] = await Promise.all([
      supabase.from("user_roles").select("role").eq("tenant_id", tid),
      supabase.from("user_roles").select("role")
        .eq("tenant_id", tid).eq("user_id", uid).eq("role", "company_admin").maybeSingle(),
      supabase.from("tenant_role_permissions").select("role,module,level").eq("tenant_id", tid),
      supabase.from("subscriptions").select("plan,status,ends_at,max_users")
        .eq("tenant_id", tid).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (error) toast.error(error.message);
    setIsAdmin(!!adminRow);
    const map: Record<string, number> = {};
    (rolesRows ?? []).forEach((r) => { map[r.role] = (map[r.role] ?? 0) + 1; });
    setCounts(map);
    const ov: Record<string, Level> = {};
    (perms ?? []).forEach((p: any) => { ov[`${p.module}::${p.role}`] = p.level as Level; });
    setOverrides(ov);
    setDirty(false);
    setPlan(sub?.plan ?? null);
    setSubInfo(sub
      ? `الباقة: ${sub.plan} — الحالة: ${sub.status}${sub.ends_at ? ` — تنتهي: ${new Date(sub.ends_at).toLocaleDateString("ar")}` : ""}${sub.max_users ? ` — حد المستخدمين: ${sub.max_users}` : ""}`
      : "لا اشتراك مسجل لهذه الشركة");
    setLoading(false);
  };

  useEffect(() => {
    (async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) { setLoading(false); return; }
      const [{ data: prof }, { data: sys }] = await Promise.all([
        supabase.from("profiles").select("tenant_id").eq("id", u.user.id).maybeSingle(),
        supabase.rpc("is_system_owner", { _user_id: u.user.id }),
      ]);
      setIsOwner(!!sys);
      if (sys) {
        // System owner controls every account's matrix by plan/subscription.
        const { data: ts } = await supabase.from("tenants").select("id,name").order("name");
        setTenants((ts ?? []) as Array<{ id: string; name: string }>);
        const first = prof?.tenant_id ?? ts?.[0]?.id;
        if (first) { await loadTenant(first, u.user.id); return; }
        setLoading(false);
        return;
      }
      if (!prof?.tenant_id) { setLoading(false); return; }
      await loadTenant(prof.tenant_id, u.user.id);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setCell = (module: string, role: RoleKey, level: Level) => {
    setOverrides((prev) => ({ ...prev, [keyOf(module, role)]: level }));
    setDirty(true);
  };

  const save = async () => {
    if (!tenantId) return;
    if (!isAdmin && !isOwner) return toast.error("غير مصرح: مالك النظام أو مدير الشركة فقط يمكنه تعديل مصفوفة الصلاحيات.");
    setSaving(true);
    // system_owner never appears in the matrix and is never written here;
    // its permissions are not grantable or editable by anyone in the UI.
    const rows = Object.entries(overrides)
      .filter(([k]) => !k.endsWith("::system_owner"))
      .map(([k, level]) => {
        const [module, role] = k.split("::");
        return { tenant_id: tenantId, module, role: role as RoleKey, level: clampToPlan(plan, module, level) };
      });
    const { error } = await supabase
      .from("tenant_role_permissions")
      .upsert(rows, { onConflict: "tenant_id,role,module" });
    setSaving(false);
    if (error) return toast.error(error.message);
    invalidatePermissionsCache();
    setDirty(false);
    toast.success("تم حفظ مصفوفة الصلاحيات");
  };

  return (
    <>
      <PageHeader
        title="الأدوار والصلاحيات الدقيقة"
        subtitle={isOwner ? "تحكّم مالك النظام: مصفوفة كل حساب حسب باقته واشتراكه — اختر الشركة وعدّل بمفاتيح الفتح والقفل ثم احفظ" : "مصفوفة شركتك داخل حدود باقتك — عيّن مستوى الوصول لكل دور على كل وحدة"}

        action={
          <div className="flex items-center gap-2">
            {(isAdmin || isOwner) && dirty && (
              <button
                onClick={save}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-lg bg-success px-4 py-2 text-sm font-bold text-success-foreground disabled:opacity-60"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                حفظ التغييرات
              </button>
            )}
            <Link
              to="/app/users"
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:bg-accent/90"
            >
              <UsersIcon className="h-4 w-4" /> إدارة المستخدمين
            </Link>
          </div>
        }
      />


      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border-2 border-accent/30 bg-card p-4">
            {isOwner && (
              <label className="flex items-center gap-2 text-sm font-bold">
                الشركة:
                <select
                  value={tenantId ?? ""}
                  onChange={async (e) => {
                    const { data: u } = await supabase.auth.getUser();
                    if (u.user) loadTenant(e.target.value, u.user.id);
                  }}
                  className="h-10 rounded-lg border border-border bg-background px-3 text-sm font-semibold"
                >
                  {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            )}
            <span className="text-sm font-semibold text-muted-foreground">{subInfo}</span>
            <span className="text-xs text-muted-foreground">سقف الباقة يحدّ كل خلية تلقائيًا؛ لا حساب يتجاوز دوره أو باقته أو شركته، ودور مالك النظام لا يُمنح أبدًا.</span>
          </div>

          {/* بطاقات الأدوار */}
          <div className="mb-6 grid gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {ROLES.map((r) => (
              <div key={r.key} className={`rounded-2xl border-2 p-4 ${r.color}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4" />
                    <span className="font-bold">{r.label}</span>
                  </div>
                  <span className="rounded-full bg-background/70 px-2 py-0.5 text-xs font-mono font-bold">
                    {counts[r.key] ?? 0}
                  </span>
                </div>
                <p className="mt-2 text-xs opacity-80 leading-relaxed">{r.description}</p>
              </div>
            ))}
          </div>

          {/* مصفوفة الصلاحيات القابلة للتخصيص */}
          <div className="rounded-2xl border border-border bg-card overflow-x-auto">
            <div className="border-b border-border p-4">
              <h2 className="text-sm font-bold">مصفوفة الصلاحيات {isAdmin || isOwner ? "— قابلة للتعديل بمفاتيح الفتح والقفل" : "— للعرض فقط"}</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                كامل = قراءة/كتابة/حذف · كتابة = إضافة وتعديل · قراءة = عرض فقط · بدون = لا وصول
                {(isAdmin || isOwner) && " · اضغط على الخلية لتغيير المستوى ثم «حفظ التغييرات»."}
              </p>
            </div>
            <table className="w-full text-xs">
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="p-3 text-right font-semibold sticky right-0 bg-secondary/50 min-w-[180px]">الوحدة</th>
                  {ROLES.map((r) => (
                    <th key={r.key} className="p-3 text-center font-semibold min-w-[110px]">{r.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {MATRIX.map((row) => (
                  <tr key={row.module} className="border-t border-border hover:bg-secondary/30">
                    <td className="p-3 font-semibold sticky right-0 bg-card">{row.module}</td>
                    {ROLES.map((r) => {
                      const lvl = effective[`${row.module}::${r.key}`] ?? "none";
                      const cap = LEVEL_TO_CAP[lvl];
                      const meta = CAP_META[cap];
                      if (!isAdmin && !isOwner) {
                        return (
                          <td key={r.key} className="p-3 text-center">
                            {cap === "-" ? (
                              <X className="mx-auto h-3.5 w-3.5 text-muted-foreground/40" />
                            ) : (
                              <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-bold ${meta.cls}`}>
                                <Check className="h-3 w-3" /> {meta.label}
                              </span>
                            )}
                          </td>
                        );
                      }
                      return (
                        <td key={r.key} className="p-2 text-center">
                          <select
                            value={lvl}
                            onChange={(e) => setCell(row.module, r.key, e.target.value as Level)}
                            className={`rounded-md border border-border bg-background px-2 py-1 text-[11px] font-bold ${meta.cls}`}
                          >
                            <option value="none">🔒 بدون</option>
                            <option value="read">عرض</option>
                            <option value="write" disabled={planCeiling(plan, row.module) === "read"}>إضافة وتعديل</option>
                            <option value="full" disabled={planCeiling(plan, row.module) !== "full"}>🔓 كامل</option>
                          </select>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="mt-4 text-xs text-muted-foreground">
            تنبيه: المصفوفة تنعكس فورًا على قائمة الأقسام لكل دور داخل شركته وباقته، وإنفاذها الصفّي الكامل في قاعدة البيانات مرحلة قادمة بعد نسخة احتياطية قابلة للاستعادة؛ العزل الحالي بين الشركات عبر RLS.
            مالك النظام وحده يتحكم في مصفوفات كل الحسابات، ومدير الشركة داخل شركته فقط دون تجاوز سقف باقته. لإسناد أو إزالة دور من مستخدم استخدم صفحة{" "}
            <Link to="/app/users" className="text-accent underline">المستخدمين</Link>.
          </p>
        </>
      )}
    </>
  );
}

