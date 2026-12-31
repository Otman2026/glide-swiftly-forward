import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { PageHeader, EmptyState } from "@/components/dashboard-layout";
import { Shield, Loader2, Trash2, Plus, Users as UsersIcon, Ban, CheckCircle2, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  assignTenantRole, linkUserParty, removeTenantRole, sendPasswordReset, setUserDisabled,
} from "@/lib/admin.functions";
import { ExportBar } from "@/components/export-bar";
import { SearchInput } from "@/components/search-input";

export const Route = createFileRoute("/app/users")({
  component: UsersPage,
});

const ROLES = [
  { key: "company_admin", label: "مدير الشركة", color: "bg-primary/10 text-primary" },
  { key: "ops_manager", label: "مدير العمليات", color: "bg-accent/10 text-accent" },
  { key: "fleet_manager", label: "مسؤول الأسطول", color: "bg-blue-500/10 text-blue-600" },
  { key: "maintenance", label: "مسؤول الصيانة", color: "bg-orange-500/10 text-orange-600" },
  { key: "accountant", label: "المحاسب", color: "bg-emerald-500/10 text-emerald-600" },
  { key: "receptionist", label: "الاستقبال", color: "bg-purple-500/10 text-purple-600" },
  { key: "driver", label: "السائق", color: "bg-muted text-muted-foreground" },
] as const;

type Member = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  customer_id: string | null;
  driver_id: string | null;
  disabled_at: string | null;
  disabled_reason: string | null;
  roles: string[];
};

function UsersPage() {
  const [rows, setRows] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [form, setForm] = useState({ email: "", role: "receptionist" });
  const [customers, setCustomers] = useState<{ id: string; name: string }[]>([]);
  const [drivers, setDrivers] = useState<{ id: string; full_name: string }[]>([]);
  const [linking, setLinking] = useState<Member | null>(null);
  const [linkForm, setLinkForm] = useState({ customer_id: "", driver_id: "" });
  const [q, setQ] = useState("");
  const [meId, setMeId] = useState<string | null>(null);
  // Only the system owner or this company's admin may grant/disable/link.
  // The server functions re-verify this on every call; hiding here is UX.
  const [canManage, setCanManage] = useState(false);
  const [isOwner, setIsOwner] = useState(false);

  const visibleRows = useMemo(
    // System-owner identity is hidden from everyone except the owner:
    // no name, email, phone or owner role in list, search or export.
    () => (isOwner ? rows : rows.filter((m) => !m.roles.includes("system_owner"))),
    [rows, isOwner],
  );
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return visibleRows;
    return visibleRows.filter((m) =>
      [m.full_name, m.email, ...m.roles].some((v) => String(v ?? "").toLowerCase().includes(s)),
    );
  }, [visibleRows, q]);

  const load = async () => {
    setLoading(true);
    const { data: u } = await supabase.auth.getUser();
    if (!u.user) return;
    setMeId(u.user.id);
    const { data: myProfile } = await supabase.from("profiles").select("tenant_id").eq("id", u.user.id).maybeSingle();
    const tid = myProfile?.tenant_id ?? null;
    setTenantId(tid);
    const [{ data: sys }, { data: myRoles }] = await Promise.all([
      supabase.rpc("is_system_owner", { _user_id: u.user.id }),
      supabase.from("user_roles").select("role,tenant_id").eq("user_id", u.user.id),
    ]);
    setIsOwner(!!sys);
    setCanManage(
      !!sys || (myRoles ?? []).some((r: any) => r.tenant_id === tid && r.role === "company_admin"),
    );
    if (!tid) { setLoading(false); return; }

    const { data: profiles } = await supabase
      .from("profiles")
      .select("id,full_name,email,customer_id,driver_id,disabled_at,disabled_reason")
      .eq("tenant_id", tid);
    const { data: roles } = await supabase
      .from("user_roles")
      .select("user_id,role")
      .eq("tenant_id", tid);

    const map = new Map<string, Member>();
    (profiles ?? []).forEach((p: any) => map.set(p.id, { user_id: p.id, full_name: p.full_name, email: p.email, customer_id: p.customer_id, driver_id: p.driver_id, disabled_at: p.disabled_at, disabled_reason: p.disabled_reason, roles: [] }));
    (roles ?? []).forEach(r => {
      const m = map.get(r.user_id);
      if (m) m.roles.push(r.role);
      else map.set(r.user_id, { user_id: r.user_id, full_name: null, email: null, customer_id: null, driver_id: null, disabled_at: null, disabled_reason: null, roles: [r.role] });
    });
    setRows(Array.from(map.values()));
    setLoading(false);
  };

  useEffect(() => {
    load();
    (async () => {
      const [{ data: c }, { data: d }] = await Promise.all([
        supabase.from("customers").select("id, name").order("name"),
        supabase.from("drivers").select("id, full_name").order("full_name"),
      ]);
      setCustomers((c ?? []) as { id: string; name: string }[]);
      setDrivers((d ?? []) as { id: string; full_name: string }[]);
    })();
  }, []);

  function openLink(m: Member) {
    setLinking(m);
    setLinkForm({ customer_id: m.customer_id ?? "", driver_id: m.driver_id ?? "" });
  }

  async function saveLink() {
    if (!linking) return;
    try {
      await linkUserParty({
        data: {
          targetUserId: linking.user_id,
          customerId: linkForm.customer_id || null,
          driverId: linkForm.driver_id || null,
          tenantId,
        },
      });
      toast.success("تم الحفظ");
      setLinking(null);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذّر الحفظ");
    }
  }

  const assignRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId) return;
    setSaving(true);
    try {
      // Server verifies: caller is owner/company admin, role is grantable
      // (never system_owner), target is not in another company, plan limit
      // and subscription state allow the addition.
      await assignTenantRole({ data: { email: form.email.trim(), role: form.role, tenantId } });
      toast.success("تم إسناد الدور");
      setOpen(false);
      setForm({ email: "", role: "receptionist" });
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "تعذّر إسناد الدور");
    } finally {
      setSaving(false);
    }
  };

  const removeRole = async (userId: string, role: string) => {
    if (!tenantId) return;
    if (role === "system_owner") return toast.error("دور مالك النظام لا يمكن إزالته من هنا.");
    if (!confirm(`إزالة دور "${ROLES.find(r => r.key === role)?.label ?? role}"؟`)) return;
    try {
      await removeTenantRole({ data: { targetUserId: userId, role, tenantId } });
      toast.success("تمت الإزالة");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذّرت الإزالة");
    }
  };

  const toggleDisabled = async (m: Member) => {
    const isDisabled = !!m.disabled_at;
    let reason: string | null = null;
    if (!isDisabled) {
      reason = prompt("سبب التعطيل (اختياري):");
      if (reason === null) return;
    } else if (!confirm(`إعادة تفعيل ${m.full_name ?? m.email}؟`)) return;
    try {
      await setUserDisabled({
        data: { targetUserId: m.user_id, disabled: !isDisabled, reason, tenantId },
      });
      toast.success(isDisabled ? "تم التفعيل" : "تم التعطيل");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذّر التنفيذ");
    }
  };


  return (
    <>
      <PageHeader
        title="المستخدمون والصلاحيات"
        subtitle="إدارة الفريق وإسناد الأدوار"
        action={
          <div className="flex flex-wrap gap-2 items-center">
            <SearchInput value={q} onChange={setQ} placeholder="بحث بالاسم/البريد/الدور…" />
            <ExportBar
              filename="users"
              title="المستخدمون"
              rows={filtered.map((m) => ({ ...m, roles_text: m.roles.join(", "), status: m.disabled_at ? "معطّل" : "نشط" }))}
              columns={[
                { key: "full_name", label: "الاسم" },
                { key: "email", label: "البريد" },
                { key: "status", label: "الحالة" },
                { key: "roles_text", label: "الأدوار" },
              ]}
            />
            {canManage && (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button className="gap-2 bg-accent text-accent-foreground hover:bg-accent/90">
                  <Plus className="h-4 w-4" /> إسناد دور
                </Button>
              </DialogTrigger>
              <DialogContent dir="rtl">
                <DialogHeader><DialogTitle>إسناد دور لمستخدم</DialogTitle></DialogHeader>
                <form onSubmit={assignRole} className="space-y-4">
                  <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                    يجب على المستخدم إنشاء حساب في المنصة أولاً، ثم أدخل بريده هنا لإسناد الدور.
                  </div>
                  <div><Label>البريد الإلكتروني *</Label><Input type="email" required dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
                  <div>
                    <Label>الدور *</Label>
                    <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm">
                      {ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                    </select>
                  </div>
                  <DialogFooter>
                    <Button type="submit" disabled={saving} className="gap-2 bg-accent text-accent-foreground hover:bg-accent/90">
                      {saving && <Loader2 className="h-4 w-4 animate-spin" />} إسناد
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
            )}
          </div>
        }
      />

      {!loading && !canManage && (
        <div className="mb-4 rounded-xl border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
          العرض فقط: منح الأدوار والتعطيل والربط لمدير الشركة أو مالك النظام وحده،
          وكل حساب يعمل داخل شركته فقط. دور مالك النظام لا يُمنح من هنا أبدًا.
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={UsersIcon} title="لا يوجد أعضاء" description={q ? "لا نتائج للبحث" : "ابدأ بإسناد دور لأحد أعضاء فريقك."} />
      ) : (
        <div className="rounded-2xl border border-border bg-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-secondary/50 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="p-4 text-right font-semibold">الاسم</th>
                <th className="p-4 text-right font-semibold">البريد</th>
                <th className="p-4 text-right font-semibold">الحالة</th>
                <th className="p-4 text-right font-semibold">الأدوار</th>
                <th className="p-4 text-right font-semibold">الربط</th>
                <th className="p-4 text-right font-semibold">إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(m => {
                const cust = m.customer_id ? customers.find(c => c.id === m.customer_id)?.name : null;
                const drv = m.driver_id ? drivers.find(d => d.id === m.driver_id)?.full_name : null;
                const disabled = !!m.disabled_at;
                return (
                  <tr key={m.user_id} className={`border-t border-border hover:bg-secondary/30 ${disabled ? "opacity-60" : ""}`}>
                    <td className="p-4 font-semibold">{m.full_name ?? "—"}</td>
                    <td className="p-4 text-muted-foreground" dir="ltr">{m.email ?? "—"}</td>
                    <td className="p-4">
                      {disabled ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-1 text-xs font-bold text-destructive" title={m.disabled_reason ?? ""}>
                          <Ban className="h-3 w-3" /> معطل
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-1 text-xs font-bold text-success">
                          <CheckCircle2 className="h-3 w-3" /> نشط
                        </span>
                      )}
                    </td>
                    <td className="p-4">
                      <div className="flex flex-wrap gap-2">
                        {m.roles.length === 0 && <span className="text-xs text-muted-foreground">لا توجد أدوار</span>}
                        {m.roles.map(r => {
                          const meta = ROLES.find(x => x.key === r);
                          return (
                            <span key={r} className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${meta?.color ?? "bg-muted"}`}>
                              <Shield className="h-3 w-3" /> {r === "system_owner" ? "مالك النظام" : (meta?.label ?? r)}
                              {canManage && r !== "system_owner" && m.user_id !== meId && (
                                <button onClick={() => removeRole(m.user_id, r)} className="mr-1 hover:text-destructive" aria-label="إزالة الدور">
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td className="p-4 text-xs">
                      <div className="space-y-1">
                        {cust && <div className="text-primary">عميل: {cust}</div>}
                        {drv && <div className="text-accent">سائق: {drv}</div>}
                        {!cust && !drv && <div className="text-muted-foreground">—</div>}
                      </div>
                    </td>
                    <td className="p-4">
                      {!canManage || m.user_id === meId || m.roles.includes("system_owner") ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => openLink(m)}>ربط</Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              const r = await sendPasswordReset({ data: { targetUserId: m.user_id } });
                              toast.success(`تم إرسال رابط إعادة التعيين إلى ${r.email}`);
                            } catch (e) {
                              toast.error((e as Error).message);
                            }
                          }}
                        >
                          <KeyRound className="h-3 w-3" /> كلمة المرور
                        </Button>
                        <Button
                          size="sm"
                          variant={disabled ? "default" : "outline"}
                          onClick={() => toggleDisabled(m)}
                          className={disabled ? "bg-success text-success-foreground hover:bg-success/90" : "text-destructive hover:bg-destructive/10"}
                        >
                          {disabled ? <><CheckCircle2 className="h-3 w-3" /> تفعيل</> : <><Ban className="h-3 w-3" /> تعطيل</>}
                        </Button>
                      </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={!!linking} onOpenChange={(v) => !v && setLinking(null)}>
        <DialogContent dir="rtl">
          <DialogHeader><DialogTitle>ربط المستخدم بعميل أو سائق</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              اربط المستخدم بسجل عميل ليصل إلى بوابة العملاء، أو بسجل سائق ليصل إلى تطبيق السائق.
            </div>
            <div>
              <Label>العميل</Label>
              <select value={linkForm.customer_id} onChange={(e) => setLinkForm({ ...linkForm, customer_id: e.target.value })} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm">
                <option value="">— بلا —</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <Label>السائق</Label>
              <select value={linkForm.driver_id} onChange={(e) => setLinkForm({ ...linkForm, driver_id: e.target.value })} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm">
                <option value="">— بلا —</option>
                {drivers.map(d => <option key={d.id} value={d.id}>{d.full_name}</option>)}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinking(null)}>إلغاء</Button>
            <Button onClick={saveLink}>حفظ</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
