import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/dashboard-layout";
import { BarChart3, Truck, Users, Fuel, TrendingUp, Loader2, Package, AlertTriangle, Wrench } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { StatCard, type StatTone } from "@/components/stat-card";
import { accrualRevenue, monthlySeries, operatingCost } from "@/lib/accounting";

export const Route = createFileRoute("/app/kpi")({
  component: KpiPage,
});

type Stats = {
  vehicles: number;
  vehiclesInUse: number;
  drivers: number;
  customers: number;
  orders: number;
  ordersDelivered: number;
  revenue: number;
  expenses: number;
  fuelLiters: number;
  fuelCost: number;
  maintenanceCost: number;
  incidents: number;
  incidentsCost: number;
};

type MonthPoint = { month: string; revenue: number; expenses: number };
type StatusSlice = { name: string; value: number };

const PIE_COLORS = ["hsl(var(--primary))", "hsl(var(--accent))", "hsl(var(--success))", "hsl(var(--warning))", "hsl(var(--destructive))"];

function KpiPage() {
  const [s, setS] = useState<Stats | null>(null);
  const [trend, setTrend] = useState<MonthPoint[]>([]);
  const [orderStatus, setOrderStatus] = useState<StatusSlice[]>([]);
  const [topCustomers, setTopCustomers] = useState<{ name: string; total: number }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const [v, vu, d, c, o, exp, fuel, maint, inc, allOrders] = await Promise.all([
        supabase.from("vehicles").select("id", { count: "exact", head: true }).is("archived_at", null),
        supabase.from("vehicles").select("id", { count: "exact", head: true }).is("archived_at", null).eq("status", "in_use"),
        supabase.from("drivers").select("id", { count: "exact", head: true }).is("archived_at", null),
        supabase.from("customers").select("id", { count: "exact", head: true }).is("archived_at", null),
        supabase.from("transport_orders").select("id", { count: "exact", head: true }).is("archived_at", null),
        supabase.from("expenses").select("amount,category,expense_date,archived_at"),
        supabase.from("fuel_logs").select("liters,cost,fuel_date,created_at"),
        supabase.from("maintenance_records").select("cost,status,completed_date,created_at,archived_at"),
        supabase.from("incidents").select("repair_cost,incident_date,created_at"),
        supabase.from("transport_orders").select("status,price,currency,customer_id,delivery_date,created_at,archived_at"),
      ]);
      const sum = (arr: any[] | null, k: string) => (arr ?? []).reduce((a, b) => a + Number(b[k] ?? 0), 0);
      const orders = (allOrders.data ?? []) as any[];
      const delivered = orders.filter((r) => r.status === "delivered" && !r.archived_at && (!r.currency || r.currency === "MAD"));
      const cost = operatingCost({ expenses: exp.data as never, fuel: fuel.data as never, maintenance: maint.data as never, incidents: inc.data as never });
      setS({
        vehicles: v.count ?? 0,
        vehiclesInUse: vu.count ?? 0,
        drivers: d.count ?? 0,
        customers: c.count ?? 0,
        orders: o.count ?? 0,
        ordersDelivered: delivered.length,
        revenue: accrualRevenue(orders as never),
        expenses: cost.manual,
        fuelLiters: sum(fuel.data, "liters"),
        fuelCost: cost.fuel,
        maintenanceCost: cost.maintenance,
        incidents: (inc.data ?? []).length,
        incidentsCost: cost.incidents,
      });

      // Same monthly definition as the dashboard: delivery-date revenue,
      // manual (non fuel/maintenance) + fuel logs + completed maintenance
      // + incidents, each counted once.
      setTrend(
        monthlySeries(orders as never, exp.data as never, fuel.data as never, maint.data as never, inc.data as never)
          .map((m) => ({
            month: new Date(`${m.month}-01T00:00:00`).toLocaleDateString("ar", { month: "short" }),
            revenue: m.revenue,
            expenses: m.expenses,
          })),
      );

      const statusMap: Record<string, number> = {};
      orders.filter((r) => !r.archived_at).forEach((r) => {
        statusMap[r.status] = (statusMap[r.status] ?? 0) + 1;
      });
      setOrderStatus(Object.entries(statusMap).map(([name, value]) => ({ name, value })));

      // Top customers by delivered MAD revenue only — the same population
      // as the revenue card, never pending/cancelled/archived orders.
      const custMap: Record<string, number> = {};
      delivered.forEach((r) => {
        if (r.customer_id) custMap[r.customer_id] = (custMap[r.customer_id] ?? 0) + Number(r.price ?? 0);
      });
      const topIds = Object.entries(custMap).sort((a, b) => b[1] - a[1]).slice(0, 5);
      if (topIds.length) {
        const { data: custs } = await supabase.from("customers").select("id,name").in("id", topIds.map((x) => x[0]));
        setTopCustomers(topIds.map(([id, total]) => ({ name: custs?.find((c) => c.id === id)?.name ?? "—", total })));
      }

      setLoading(false);
    })();
  }, []);

  if (loading || !s) {
    return (
      <>
        <PageHeader title="مؤشرات الأداء (KPIs)" subtitle="نظرة عامة مباشرة على أداء شركتك" />
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
      </>
    );
  }

  const net = s.revenue - s.expenses - s.fuelCost - s.maintenanceCost - s.incidentsCost;
  const utilization = s.vehicles > 0 ? (s.vehiclesInUse / s.vehicles) * 100 : 0;
  const revenuePerVehicle = s.vehicles > 0 ? s.revenue / s.vehicles : 0;

  const cards: { label: string; value: string | number; hint?: string; icon: any; tone: StatTone }[] = [
    { label: "الشاحنات", value: s.vehicles, hint: `${s.vehiclesInUse} في الخدمة`, icon: Truck, tone: "info" },
    { label: "السائقون", value: s.drivers, hint: "نشط", icon: Users, tone: "brand" },
    { label: "العملاء", value: s.customers, hint: "في CRM", icon: Users, tone: "success" },
    { label: "الطلبات", value: s.orders, hint: `${s.ordersDelivered} مسلّم`, icon: Package, tone: "info" },
    { label: "استهلاك الوقود", value: `${s.fuelLiters.toFixed(0)}L`, hint: `${s.fuelCost.toFixed(0)} MAD`, icon: Fuel, tone: "warning" },
    { label: "الحوادث", value: s.incidents, hint: `${s.incidentsCost.toFixed(0)} MAD`, icon: AlertTriangle, tone: "danger" },
    { label: "الصيانة", value: `${s.maintenanceCost.toFixed(0)}`, hint: "MAD", icon: Wrench, tone: "warning" },
    { label: "معدل استغلال الأسطول", value: `${utilization.toFixed(0)}%`, icon: BarChart3, tone: "brand" },
  ];

  return (
    <>
      <PageHeader title="مؤشرات الأداء (KPIs)" subtitle="نظرة عامة مباشرة على أداء شركتك من قاعدة البيانات" />

      <div className="mb-6 grid gap-4 md:grid-cols-3">
        <StatCard
          label="إجمالي الإيرادات"
          value={`${(s.revenue / 1000).toFixed(1)}K MAD`}
          tone="success"
          icon={TrendingUp}
          hint="من الطلبات المسلّمة"
        />
        <StatCard
          label="إجمالي التكاليف"
          value={`${((s.expenses + s.fuelCost + s.maintenanceCost + s.incidentsCost) / 1000).toFixed(1)}K MAD`}
          tone="danger"
          icon={Wrench}
          hint="مصاريف + وقود + صيانة + حوادث"
        />
        <StatCard
          label="صافي الربح"
          value={`${(net / 1000).toFixed(1)}K MAD`}
          tone={net >= 0 ? "brand" : "danger"}
          icon={BarChart3}
          hint={`إيراد/شاحنة: ${revenuePerVehicle.toFixed(0)} MAD`}
        />
      </div>


      <div className="mb-6 grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-border bg-card p-5 lg:col-span-2">
          <div className="mb-4 text-sm font-bold">الاتجاه الشهري — إيرادات مقابل تكاليف (6 أشهر)</div>
          <div className="h-64" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="month" fontSize={12} />
                <YAxis fontSize={12} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="revenue" name="إيرادات" stroke="hsl(var(--success))" strokeWidth={2} />
                <Line type="monotone" dataKey="expenses" name="مصاريف" stroke="hsl(var(--destructive))" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-5">
          <div className="mb-4 text-sm font-bold">توزيع حالات الطلبات</div>
          <div className="h-64" dir="ltr">
            {orderStatus.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">لا توجد بيانات</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={orderStatus} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80} label>
                    {orderStatus.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {topCustomers.length > 0 && (
        <div className="mb-6 rounded-2xl border border-border bg-card p-5">
          <div className="mb-4 text-sm font-bold">أفضل 5 عملاء بالإيرادات</div>
          <div className="h-64" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topCustomers}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="name" fontSize={12} />
                <YAxis fontSize={12} />
                <Tooltip />
                <Bar dataKey="total" name="إيرادات (MAD)" fill="hsl(var(--accent))" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <StatCard key={c.label} label={c.label} value={c.value} icon={c.icon} tone={c.tone} hint={c.hint} />
        ))}
      </div>
    </>
  );
}

