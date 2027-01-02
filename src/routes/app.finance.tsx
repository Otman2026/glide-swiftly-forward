import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { PageHeader, EmptyState } from "@/components/dashboard-layout";
import { Wallet, Plus, Loader2, Trash2, TrendingUp, TrendingDown, Landmark, HandCoins, CircleDollarSign, Clock } from "lucide-react";
import { accrualRevenue, collectedCash, customerAdvance, customerReceivable, expenseByCategory, operatingCost } from "@/lib/accounting";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllPages } from "@/lib/pagination";
import { fetchOwnTenantId } from "@/lib/company";

export const Route = createFileRoute("/app/finance")({
  component: FinancePage,
});

type Expense = {
  id: string;
  expense_date: string;
  category: string;
  description: string | null;
  amount: number;
};

const CATEGORIES = [
  { k: "fuel", label: "الوقود" },
  { k: "salary", label: "الرواتب" },
  { k: "maintenance", label: "الصيانة" },
  { k: "insurance", label: "التأمين" },
  { k: "tolls", label: "الرسوم الطرقية" },
  { k: "other", label: "أخرى" },
];
const CAT_LABEL: Record<string, string> = { ...Object.fromEntries(CATEGORIES.map((c) => [c.k, c.label])), incidents: "الحوادث" };
// Fuel and maintenance are recorded in their own sections; entering them
// here too would double-count, so the manual form excludes them.
const MANUAL_CATEGORIES = CATEGORIES.filter((c) => c.k !== "fuel" && c.k !== "maintenance");

function FinancePage() {
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [collected, setCollected] = useState(0);
  const [receivable, setReceivable] = useState(0);
  const [revenue, setRevenue] = useState(0);
  const [extraCost, setExtraCost] = useState(0);
  const [advance, setAdvance] = useState(0);
  const [costBreakdown, setCostBreakdown] = useState<{ fuel: number; maintenance: number; incidents: number }>({ fuel: 0, maintenance: 0, incidents: 0 });
  const [costCenters, setCostCenters] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    expense_date: new Date().toISOString().slice(0, 10),
    category: "salary",
    cost_center_id: "",
    description: "",
    amount: "",
  });

  const load = async () => {
    setLoading(true);
    const [{ data: exp }, { data: orders }, { data: fuel }, { data: maint }, { data: invoices }, { data: incidents }, { data: centers }] = await Promise.all([
      fetchAllPages((off, lim) => (supabase.from("expenses").select("id,expense_date,category,description,amount,archived_at,cost_center_id").is("archived_at", null).order("expense_date", { ascending: false }).range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("transport_orders").select("price,status,currency,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("fuel_logs").select("cost").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("maintenance_records").select("cost,status,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("invoices").select("total,paid_amount,status,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("incidents").select("repair_cost").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      supabase.from("cost_centers").select("id,name").order("name"),
    ]);
    setCollected(collectedCash(invoices as never));
    setReceivable(customerReceivable(invoices as never));
    setAdvance(customerAdvance(invoices as never));
    const cost = operatingCost({ expenses: exp as never, fuel: fuel as never, maintenance: maint as never, incidents: incidents as never });
    setExtraCost(cost.fuel + cost.maintenance + cost.incidents);
    setCostBreakdown({ fuel: cost.fuel, maintenance: cost.maintenance, incidents: cost.incidents });
    setExpenses((exp ?? []) as never);
    setCostCenters(centers ?? []);
    setRevenue(accrualRevenue(orders as never));
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const onCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const profile = { tenant_id: await fetchOwnTenantId() };
    if (!profile?.tenant_id) { toast.error("لا توجد شركة"); setSaving(false); return; }
    const payload = {
      tenant_id: profile.tenant_id,
      expense_date: form.expense_date,
      category: form.category,
      description: form.description || null,
      amount: Number(form.amount),
      cost_center_id: form.cost_center_id || null,
    };
    const { error } = editId
      ? await supabase.from("expenses").update(payload).eq("id", editId)
      : await supabase.from("expenses").insert(payload);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success(editId ? "تم تحديث المصروف بفارقه" : "تمت الإضافة"); setEditId(null);
    setOpen(false);
    setForm({ expense_date: new Date().toISOString().slice(0, 10), category: "salary",
    cost_center_id: "", description: "", amount: "" });
    load();
  };

  const onDelete = async (id: string) => {
    if (!confirm("حذف؟")) return;
    const { error } = await supabase.from("expenses").delete().eq("id", id);
    if (error) toast.error(error.message); else { toast.success("تم الحذف"); load(); }
  };

  const totalExpense = expenses.filter((r) => r.category !== "fuel" && r.category !== "maintenance").reduce((s, r) => s + Number(r.amount), 0) + extraCost;
  const net = revenue - totalExpense;
  const margin = revenue > 0 ? (net / revenue) * 100 : 0;

  const byCategory = useMemo(
    () => expenseByCategory(expenses as never, costBreakdown.fuel, costBreakdown.maintenance, costBreakdown.incidents),
    [expenses, costBreakdown],
  );

  return (
    <>
      <PageHeader
        title="الإيرادات والمصروفات"
        subtitle="الإيرادات من الطلبات المسلّمة، المصروفات حسب الفئة، والربحية"
        action={
          <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setEditId(null); }}>
            <DialogTrigger asChild>
              <Button className="gap-2 bg-accent text-accent-foreground hover:bg-accent/90"><Plus className="h-4 w-4" /> مصروف جديد</Button>
            </DialogTrigger>
            <DialogContent dir="rtl">
              <DialogHeader><DialogTitle>{editId ? "تعديل مصروف" : "تسجيل مصروف"}</DialogTitle></DialogHeader>
              <form onSubmit={onCreate} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div><Label>التاريخ *</Label><Input type="date" required value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} /></div>
                  <div><Label>المبلغ (MAD) *</Label><Input type="number" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
                </div>
                <div>
                  <Label>الفئة *</Label>
                  <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{MANUAL_CATEGORIES.map((c) => <SelectItem key={c.k} value={c.k}>{c.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>مركز التكلفة (اختياري)</Label>
                  <Select value={form.cost_center_id || "none"} onValueChange={(v) => setForm({ ...form, cost_center_id: v === "none" ? "" : v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">بدون مركز تكلفة</SelectItem>
                      {costCenters.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="mt-1 text-[11px] text-muted-foreground">الوقود والصيانة يُسجَّلان في قسميهما حتى لا يُحسبا مرتين.</p>
                </div>
                <div><Label>الوصف</Label><Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
                <DialogFooter><Button type="submit" disabled={saving} className="gap-2 bg-accent text-accent-foreground hover:bg-accent/90">{saving && <Loader2 className="h-4 w-4 animate-spin" />} حفظ</Button></DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />

      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-2xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">الإيرادات</div>
          <div className="mt-2 text-3xl font-black text-success">{(revenue / 1000).toFixed(1)}K</div>
          <div className="mt-2 flex items-center gap-1 text-xs font-semibold text-success"><TrendingUp className="h-3 w-3" /> طلبات مسلّمة</div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">المصروفات</div>
          <div className="mt-2 text-3xl font-black text-destructive">{(totalExpense / 1000).toFixed(1)}K</div>
          <div className="mt-2 flex items-center gap-1 text-xs font-semibold text-destructive"><TrendingDown className="h-3 w-3" /> {expenses.length} عملية</div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">صافي الربح</div>
          <div className={`mt-2 text-3xl font-black ${net >= 0 ? "text-primary" : "text-destructive"}`}>{(net / 1000).toFixed(1)}K</div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">هامش الربحية</div>
          <div className="mt-2 text-3xl font-black text-accent">{margin.toFixed(1)}%</div>
        </div>
      </div>

      {/* Treasury / supplier debt: no payments, treasury or suppliers tables
          exist yet, so this panel shows only real figures from invoices and
          declares the rest pending the documented proposed migration. It
          never invents a cash balance and never claims a server save. */}
      <div className="mt-6 rounded-2xl border border-border bg-card p-6">
        <div className="mb-1 flex items-center gap-2">
          <Landmark className="h-5 w-5 text-accent" />
          <h3 className="font-bold text-foreground">الصندوق والبنك وديون الموردين</h3>
          <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-[11px] font-bold text-warning">
            <Clock className="h-3 w-3" /> بانتظار تفعيل قاعدة البيانات
          </span>
        </div>
        <p className="mb-4 text-sm leading-relaxed text-muted-foreground">
          جداول المدفوعات وحسابات الصندوق/البنك والموردين غير موجودة بعد في قاعدة البيانات،
          والترحيل المقترح موثّق وجاهز لكنه لا يُطبَّق إلا بعد نسخة احتياطية قابلة للاستعادة.
          لذلك لا تظهر هنا أرصدة مخترعة ولا يُدّعى حفظ خادمي. عند التفعيل: دين المورد يُحتسب
          مصروفًا مرة واحدة عند تسجيله، والدفع بعده يخصم النقد من الصندوق/البنك مرة واحدة
          وينقص الدين بالمبلغ نفسه دون عدّ مزدوج، والتسبيق الزائد يظهر منفصلًا عن الدين.
        </p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-secondary/50 p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><HandCoins className="h-3.5 w-3.5" /> المحصّل من العملاء (فعلي)</div>
            <div className="mt-1 text-xl font-black text-success">{collected.toLocaleString("fr-MA", { maximumFractionDigits: 0 })} MAD</div>
            <div className="text-[11px] text-muted-foreground">أداء فواتير صادرة، من قسم الفواتير</div>
          </div>
          <div className="rounded-xl bg-secondary/50 p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><CircleDollarSign className="h-3.5 w-3.5" /> مستحقات العملاء (فعلي)</div>
            <div className="mt-1 text-xl font-black text-warning">{receivable.toLocaleString("fr-MA", { maximumFractionDigits: 0 })} MAD</div>
            <div className="text-[11px] text-muted-foreground">فواتير صادرة غير مؤداة بالكامل{advance > 0 ? ` · تسبيق عملاء منفصل: ${advance.toLocaleString("fr-MA", { maximumFractionDigits: 0 })} MAD` : ""}</div>
          </div>
          <div className="rounded-xl bg-secondary/50 p-4">
            <div className="text-xs text-muted-foreground">رصيد الصندوق / البنك</div>
            <div className="mt-1 text-xl font-black text-muted-foreground">—</div>
            <div className="text-[11px] text-muted-foreground">يظهر بعد ترحيل جداول الصندوق والمدفوعات</div>
          </div>
          <div className="rounded-xl bg-secondary/50 p-4">
            <div className="text-xs text-muted-foreground">ديون الموردين المتبقية</div>
            <div className="mt-1 text-xl font-black text-muted-foreground">—</div>
            <div className="text-[11px] text-muted-foreground">تظهر بعد ترحيل جداول الموردين والمدفوعات</div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-border bg-card p-6">
          <h3 className="mb-4 font-bold text-foreground">توزيع المصروفات</h3>
          {byCategory.length === 0 ? (
            <p className="text-sm text-muted-foreground">لا توجد مصروفات مسجلة بعد.</p>
          ) : (
            <div className="space-y-3">
              {byCategory.map(([cat, val]) => (
                <div key={cat}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="font-medium">{CAT_LABEL[cat] ?? cat}</span>
                    <span className="font-bold">{val.toFixed(0)} MAD</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-secondary">
                    <div className="h-full bg-accent" style={{ width: `${totalExpense > 0 ? (val / totalExpense) * 100 : 0}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-border bg-card p-6">
          <h3 className="mb-4 font-bold text-foreground">آخر المصروفات</h3>
          {loading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-accent" /></div>
          ) : expenses.length === 0 ? (
            <EmptyState icon={Wallet} title="لا توجد مصروفات" description="ابدأ بتسجيل أول مصروف." />
          ) : (
            <div className="space-y-2">
              {expenses.slice(0, 8).map((e) => (
                <div key={e.id} className="flex items-center justify-between rounded-lg bg-secondary/50 p-3">
                  <div>
                    <div className="text-sm font-semibold">{CAT_LABEL[e.category] ?? e.category}</div>
                    <div className="text-xs text-muted-foreground">{e.description || "—"} · <span dir="ltr">{e.expense_date}</span></div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-destructive">-{Number(e.amount).toFixed(0)}</span>
                    <Button variant="ghost" size="sm" onClick={() => { setEditId(e.id); setForm({ expense_date: e.expense_date, category: e.category, cost_center_id: (e as any).cost_center_id ?? "", description: e.description ?? "", amount: String(e.amount) }); setOpen(true); }}>تعديل</Button>
                    <Button variant="ghost" size="sm" onClick={() => onDelete(e.id)} className="text-destructive hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-4 w-4" /></Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
