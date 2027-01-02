import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/dashboard-layout";
import { StatCard } from "@/components/stat-card";
import {
  Truck, Package, ClipboardList, Users, FileText, UserCog,
  Loader2, Route as RouteIcon, Warehouse,
  Wallet, Receipt, Bell, AlertTriangle, TrendingUp, TrendingDown, HandCoins, CircleDollarSign, Satellite,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllPages } from "@/lib/pagination";
import {
  accrualRevenue, collectedCash, customerReceivable, expenseByCategory,
  monthlySeries, netProfit, operatingCost,
} from "@/lib/accounting";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend,
  PieChart, Pie, Cell, CartesianGrid,
} from "recharts";

export const Route = createFileRoute("/app/")({ component: DashboardHome });

type Stats = {
  customers: number; contracts: number; vehicles: number; vehiclesAvailable: number;
  drivers: number; orders: number; shipments: number; trips: number; warehouses: number;
  revenue: number; collected: number; receivable: number; expenses: number;
  unpaidInvoices: number; paidInvoices: number;
  gpsTotal: number; gpsLive: number; gpsLastSync: string | null; gpsLinked: boolean;
  series: ReturnType<typeof monthlySeries>;
  categories: Array<[string, number]>;
};
type Notif = { id: string; title: string; message: string | null; severity: string; created_at: string; link: string | null };

const CAT_LABEL: Record<string, string> = {
  fuel: "الوقود", salary: "الرواتب", maintenance: "الصيانة", insurance: "التأمين",
  tolls: "الرسوم الطرقية", other: "أخرى", incidents: "الحوادث",
};
const PIE_COLORS = ["#0ea5e9", "#f59e0b", "#ef4444", "#22c55e", "#8b5cf6", "#64748b", "#ec4899"];

function DashboardHome() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [notifs, setNotifs] = useState<Notif[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const opts = { count: "exact" as const, head: true };
      const [c, ct, v, va, d, o, sh, tr, wh, orders, invoices, expenses, fuel, maint, incidents, notif, gps, gpsCfg] =
        await Promise.all([
          supabase.from("customers").select("*", opts).is("archived_at", null),
          supabase.from("contracts").select("*", opts).is("archived_at", null),
          supabase.from("vehicles").select("*", opts).is("archived_at", null),
          supabase.from("vehicles").select("*", opts).is("archived_at", null).eq("status", "available"),
          supabase.from("drivers").select("*", opts).is("archived_at", null),
          supabase.from("transport_orders").select("*", opts).is("archived_at", null),
          supabase.from("shipments").select("*", opts).is("archived_at", null),
          supabase.from("trips").select("*", opts).is("archived_at", null),
          supabase.from("warehouses").select("*", opts),
          fetchAllPages((off, lim) => (supabase.from("transport_orders").select("price,status,currency,delivery_date,created_at,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          fetchAllPages((off, lim) => (supabase.from("invoices").select("total,paid_amount,status,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          fetchAllPages((off, lim) => (supabase.from("expenses").select("amount,category,expense_date,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          fetchAllPages((off, lim) => (supabase.from("fuel_logs").select("cost,fuel_date,created_at").range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          fetchAllPages((off, lim) => (supabase.from("maintenance_records").select("cost,status,completed_date,created_at,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          fetchAllPages((off, lim) => (supabase.from("incidents").select("repair_cost,incident_date,created_at").range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          supabase.from("notifications").select("id,title,message,severity,created_at,link").order("created_at", { ascending: false }).limit(5),
          fetchAllPages((off, lim) => (supabase.from("gps_devices").select("last_seen_at").is("archived_at", null).range(off, off + lim - 1) as any)).then((data) => ({ data, error: null }), (e) => ({ data: [], error: e })),
          supabase.from("traccar_configs").select("enabled,last_sync_at").maybeSingle(),
        ]);
      const firstError = [orders, invoices, expenses, fuel, maint, incidents].find((r) => r.error)?.error;
      if (firstError) setError(firstError.message);
      const cost = operatingCost({
        expenses: expenses.data as never, fuel: fuel.data as never,
        maintenance: maint.data as never, incidents: incidents.data as never,
      });
      const inv = (invoices.data ?? []) as Array<{ status: string; archived_at: string | null }>;
      setStats({
        customers: c.count ?? 0, contracts: ct.count ?? 0,
        vehicles: v.count ?? 0, vehiclesAvailable: va.count ?? 0,
        drivers: d.count ?? 0, orders: o.count ?? 0, shipments: sh.count ?? 0,
        trips: tr.count ?? 0, warehouses: wh.count ?? 0,
        revenue: accrualRevenue(orders.data as never),
        collected: collectedCash(invoices.data as never),
        receivable: customerReceivable(invoices.data as never),
        expenses: cost.total,
        unpaidInvoices: inv.filter((i) => !i.archived_at && ["sent", "partial", "overdue"].includes(i.status)).length,
        paidInvoices: inv.filter((i) => !i.archived_at && i.status === "paid").length,
        series: monthlySeries(orders.data as never, expenses.data as never, fuel.data as never, maint.data as never, incidents.data as never),
        categories: expenseByCategory(expenses.data as never, cost.fuel, cost.maintenance, cost.incidents),
        gpsTotal: (gps.data ?? []).length,
        gpsLive: (gps.data ?? []).filter((g: any) => g.last_seen_at && Date.now() - new Date(g.last_seen_at).getTime() <= 15 * 60 * 1000).length,
        gpsLastSync: gpsCfg.data?.last_sync_at ?? null,
        gpsLinked: !!gpsCfg.data?.enabled,
      });
      setNotifs(notif.data ?? []);
    })();
  }, []);

  const profit = stats ? netProfit(stats.revenue, stats.expenses) : 0;
  const fmt = (v: number) => v.toLocaleString("fr-MA", { maximumFractionDigits: 0 });

  return (
    <>
      <PageHeader title="مرحباً بك في SAIFO TRANSPORT ERP" subtitle="نظرة عامة حية — الإيراد عند التسليم، والمحصّل من الفواتير، والتكلفة مرة واحدة" />
      {error && (
        <div className="mb-4 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
          تعذّر جلب بعض البيانات: {error}
        </div>
      )}
      {!stats ? (
        <div className="flex items-center justify-center py-24"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="إجمالي المداخيل (مسلّمة)" value={fmt(stats.revenue)} suffix="MAD" icon={Wallet} tone="success" to="/app/orders" hint="طلبات مسلّمة HT" />
            <StatCard label="المصاريف التشغيلية" value={fmt(stats.expenses)} suffix="MAD" icon={Receipt} tone="danger" to="/app/finance" hint="يدوي + وقود + صيانة مكتملة + حوادث" />
            <StatCard label="صافي الأرباح" value={fmt(profit)} suffix="MAD" icon={profit >= 0 ? TrendingUp : TrendingDown} tone={profit >= 0 ? "brand" : "danger"} hint={profit >= 0 ? "ربحية إيجابية" : "خسارة تشغيلية"} />
            <StatCard label="المحصّل من العملاء" value={fmt(stats.collected)} suffix="MAD" icon={HandCoins} tone="info" to="/app/invoices" hint="أداء فواتير فعلي" />
            <StatCard label="مستحقات العملاء" value={fmt(stats.receivable)} suffix="MAD" icon={CircleDollarSign} tone="warning" to="/app/invoices" hint="فواتير صادرة غير مؤداة" />
            <StatCard label="فواتير غير مؤداة" value={stats.unpaidInvoices} icon={AlertTriangle} tone="warning" to="/app/invoices" hint={`مؤداة: ${stats.paidInvoices}`} />
            <StatCard label="المركبات المتاحة" value={`${stats.vehiclesAvailable} / ${stats.vehicles}`} icon={Truck} tone="brand" to="/app/vehicles" hint="متاحة من الأسطول" />
            <StatCard label="الرحلات" value={stats.trips} icon={RouteIcon} tone="info" to="/app/trips" />
            <StatCard label="تتبع GPS الحي" value={`${stats.gpsLive} / ${stats.gpsTotal}`} icon={Satellite} tone={stats.gpsLinked ? "success" : "warning"} to="/app/tracking" hint={stats.gpsLinked ? (stats.gpsLastSync ? `آخر مزامنة: ${new Date(stats.gpsLastSync).toLocaleString("ar")}` : "مربوط — زامِن من التتبع الحي") : "غير مربوط — خطوات الربط في التتبع الحي"} />
          </div>

          <div className="mb-6 grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl border border-border bg-gradient-to-br from-card via-card to-secondary/60 p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.55),inset_0_-2px_6px_0_rgba(15,23,42,0.06),0_2px_4px_rgba(15,23,42,0.08),0_16px_32px_-16px_rgba(15,23,42,0.4)] lg:col-span-2">
              <div className="mb-3 text-sm font-bold">تطور المداخيل والمصاريف — آخر 6 أشهر</div>
              <div className="h-64" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={stats.series}>
                    <defs>
                      <linearGradient id="barRevenue" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#4ade80" />
                        <stop offset="100%" stopColor="#15803d" />
                      </linearGradient>
                      <linearGradient id="barExpenses" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#f87171" />
                        <stop offset="100%" stopColor="#b91c1c" />
                      </linearGradient>
                      <linearGradient id="barProfit" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#38bdf8" />
                        <stop offset="100%" stopColor="#0369a1" />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="month" fontSize={11} />
                    <YAxis fontSize={11} />
                    <Tooltip formatter={(v: number) => `${fmt(v)} MAD`} />
                    <Legend />
                    <Bar dataKey="revenue" name="المداخيل" fill="url(#barRevenue)" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="expenses" name="المصاريف" fill="url(#barExpenses)" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="profit" name="الربح" fill="url(#barProfit)" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="rounded-2xl border border-border bg-gradient-to-br from-card via-card to-secondary/60 p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.55),inset_0_-2px_6px_0_rgba(15,23,42,0.06),0_2px_4px_rgba(15,23,42,0.08),0_16px_32px_-16px_rgba(15,23,42,0.4)]">
              <div className="mb-3 text-sm font-bold">توزيع المصاريف حسب النوع</div>
              {stats.categories.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">لا مصاريف مسجلة بعد</p>
              ) : (
                <div className="h-64" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={stats.categories.map(([k, v]) => ({ name: CAT_LABEL[k] ?? k, value: v }))}
                        dataKey="value" nameKey="name" innerRadius={42} outerRadius={80} paddingAngle={2} cornerRadius={6} stroke="rgba(255,255,255,0.85)" strokeWidth={2} label
                      >
                        {stats.categories.map((_, i) => (
                          <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(v: number) => `${fmt(v)} MAD`} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="العملاء" value={stats.customers} icon={Users} tone="success" to="/app/customers" />
            <StatCard label="العقود" value={stats.contracts} icon={FileText} tone="info" to="/app/contracts" />
            <StatCard label="السائقون" value={stats.drivers} icon={UserCog} tone="info" to="/app/drivers" />
            <StatCard label="أوامر النقل" value={stats.orders} icon={ClipboardList} tone="warning" to="/app/orders" />
            <StatCard label="الشحنات" value={stats.shipments} icon={Package} tone="brand" to="/app/shipments" />
            <StatCard label="المستودعات" value={stats.warehouses} icon={Warehouse} tone="success" to="/app/warehouses" />
          </div>

          <div className="mt-6 rounded-2xl border border-border bg-gradient-to-br from-card via-card to-secondary/60 p-6 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.55),inset_0_-2px_6px_0_rgba(15,23,42,0.06),0_2px_4px_rgba(15,23,42,0.08),0_16px_32px_-16px_rgba(15,23,42,0.4)]">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20"><Bell className="h-5 w-5" /></div>
                <div>
                  <div className="text-sm font-bold">آخر الإشعارات والتنبيهات</div>
                  <div className="text-xs text-muted-foreground">أهم الأحداث في شركتك</div>
                </div>
              </div>
              <Link to="/app/notifications" className="text-xs font-semibold text-accent hover:underline">عرض الكل ←</Link>
            </div>
            {notifs.length === 0 ? (
              <div className="py-6 text-center text-sm text-muted-foreground">لا توجد إشعارات حالياً</div>
            ) : (
              <ul className="divide-y divide-border">
                {notifs.map((n) => (
                  <li key={n.id} className="flex items-start gap-3 py-3">
                    <div className={`mt-1 h-2 w-2 flex-none rounded-full ${
                      n.severity === "error" ? "bg-destructive" :
                      n.severity === "warning" ? "bg-warning" :
                      n.severity === "success" ? "bg-success" : "bg-primary"
                    }`} />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold truncate">{n.title}</div>
                      {n.message && <div className="text-xs text-muted-foreground truncate">{n.message}</div>}
                    </div>
                    <div className="text-xs text-muted-foreground whitespace-nowrap" dir="ltr">
                      {new Date(n.created_at).toLocaleDateString("ar-MA")}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </>
  );
}
