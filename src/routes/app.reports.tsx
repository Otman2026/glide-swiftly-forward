import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/dashboard-layout";
import { supabase } from "@/integrations/supabase/client";
import { FileDown, FileText, FileSpreadsheet, Loader2, TrendingUp, TrendingDown, Wallet, Printer } from "lucide-react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import { printHTML, esc } from "@/lib/print";
import { StatCard as SharedStatCard } from "@/components/stat-card";
import { accrualRevenue, customerStatement, operatingCost } from "@/lib/accounting";
import { receivablesAging, vatReport } from "@/lib/finance-reports";
import { fetchAllPages } from "@/lib/pagination";

export const Route = createFileRoute("/app/reports")({
  component: ReportsPage,
});

type Row = Record<string, string | number>;

const toCsv = (rows: Row[], filename: string) => {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const escape = (v: any) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.join(","), ...rows.map((r) => headers.map((h) => escape(r[h])).join(","))].join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

const toXlsx = (rows: Row[], filename: string, sheetName = "Report") => {
  if (!rows.length) return;
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, filename);
};

const toPdf = (rows: Row[], filename: string, title: string) => {
  if (!rows.length) return;
  const doc = new jsPDF({ orientation: "landscape" });
  doc.setFontSize(14);
  doc.text(title, doc.internal.pageSize.getWidth() / 2, 14, { align: "center" });
  const headers = Object.keys(rows[0]);
  autoTable(doc, {
    startY: 22,
    head: [headers],
    body: rows.map((r) => headers.map((h) => String(r[h] ?? ""))),
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [30, 41, 59], textColor: 255 },
    alternateRowStyles: { fillColor: [245, 247, 250] },
  });
  doc.save(filename);
};

const toPrint = (rows: Row[], title: string, subtitle: string) => {
  const headers = rows.length ? Object.keys(rows[0]) : [];
  const body = `<h1>${esc(title)}</h1><h2>${esc(subtitle)}</h2>` + (rows.length ? `
    <table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${headers.map((h) => `<td>${esc(r[h])}</td>`).join("")}</tr>`).join("")}</tbody></table>
  ` : `<p style="text-align:center;color:#64748b;padding:40px">لا توجد بيانات في الفترة المحددة.</p>`);
  printHTML(title, body);
};



function ReportsPage() {
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [tab, setTab] = useState<"pnl" | "vehicle" | "customer" | "driver" | "statement" | "aging" | "vat">("pnl");
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<{
    orders: any[];
    expenses: any[];
    fuel: any[];
    maintenance: any[];
    incidents: any[];
    vehicles: any[];
    customers: any[];
    drivers: any[];
    trips: any[];
  } | null>(null);

  const load = async () => {
    setLoading(true);
    const fromIso = `${from}T00:00:00Z`;
    const toIso = `${to}T23:59:59Z`;
    const [orders, expenses, fuel, maintenance, incidents, vehicles, customers, drivers, trips, invs] = await Promise.all([
      fetchAllPages((off, lim) => (supabase.from("transport_orders").select("id,price,status,currency,customer_id,delivery_date,created_at,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("expenses").select("amount,expense_date,category,archived_at").gte("expense_date", from).lte("expense_date", to).range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("fuel_logs").select("liters,cost,vehicle_id,fuel_date").gte("fuel_date", from).lte("fuel_date", to).range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("maintenance_records").select("cost,status,vehicle_id,completed_date,archived_at").gte("completed_date", from).lte("completed_date", to).range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("incidents").select("repair_cost,vehicle_id,driver_id,incident_date").gte("incident_date", from).lte("incident_date", to).range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("vehicles").select("id,plate_number,brand,model").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("customers").select("id,name").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("drivers").select("id,full_name").range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("trips").select("id,vehicle_id,driver_id,distance_km,created_at").gte("created_at", fromIso).lte("created_at", toIso).range(off, off + lim - 1) as any)).then((data) => ({ data })),
      fetchAllPages((off, lim) => (supabase.from("invoices").select("id,invoice_number,customer_id,issue_date,due_date,total,paid_amount,tax_amount,status,archived_at").range(off, off + lim - 1) as any)).then((data) => ({ data })),
    ]);
    setInvoices(invs.data ?? []);
    setData({
      orders: orders.data ?? [],
      expenses: expenses.data ?? [],
      fuel: fuel.data ?? [],
      maintenance: maintenance.data ?? [],
      incidents: incidents.data ?? [],
      vehicles: vehicles.data ?? [],
      customers: customers.data ?? [],
      drivers: drivers.data ?? [],
      trips: trips.data ?? [],
    });
    setLoading(false);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sum = (arr: any[], k: string) => arr.reduce((a, b) => a + Number(b[k] ?? 0), 0);
  // Revenue period is the delivery date, matching the dashboard; orders
  // created in the period but delivered outside it do not enter revenue.
  const ordersInPeriod = (data?.orders ?? []).filter((o: any) => {
    const d = String(o.delivery_date ?? o.created_at ?? "").slice(0, 10);
    return d >= from && d <= to;
  });

  const pnl = useMemo(() => {
    if (!data) return null;
    const revenue = accrualRevenue(ordersInPeriod as never);
    const c = operatingCost({ expenses: data.expenses as never, fuel: data.fuel as never, maintenance: data.maintenance as never, incidents: data.incidents as never });
    const expenses = c.manual;
    const fuel = c.fuel;
    const maint = c.maintenance;
    const inc = c.incidents;
    const cost = c.total;
    return { revenue, expenses, fuel, maint, inc, cost, net: revenue - cost };
  }, [data]);

  const byVehicle = useMemo<Row[]>(() => {
    if (!data) return [];
    return data.vehicles.map((v) => {
      const fuelCost = sum(data.fuel.filter((f) => f.vehicle_id === v.id), "cost");
      const maintCost = sum(data.maintenance.filter((m) => m.vehicle_id === v.id && m.status === "completed" && !m.archived_at), "cost");
      const incCost = sum(data.incidents.filter((i) => i.vehicle_id === v.id), "repair_cost");
      const km = sum(data.trips.filter((t) => t.vehicle_id === v.id), "distance_km");
      const total = fuelCost + maintCost + incCost;
      return {
        "المركبة": `${v.plate_number} — ${v.brand ?? ""} ${v.model ?? ""}`.trim(),
        "المسافة (كم)": km.toFixed(0),
        "الوقود (MAD)": fuelCost.toFixed(2),
        "الصيانة (MAD)": maintCost.toFixed(2),
        "الحوادث (MAD)": incCost.toFixed(2),
        "الإجمالي (MAD)": total.toFixed(2),
        "MAD/كم": km > 0 ? (total / km).toFixed(2) : "—",
      };
    });
  }, [data]);

  const byCustomer = useMemo<Row[]>(() => {
    if (!data) return [];
    return data.customers
      .map((c) => {
        const orders = ordersInPeriod.filter((o: any) => o.customer_id === c.id && !o.archived_at);
        const delivered = orders.filter((o) => o.status === "delivered");
        return {
          "العميل": c.name,
          "عدد الطلبات": orders.length,
          "المسلّم": delivered.length,
          "الإيرادات (MAD)": accrualRevenue(delivered as never).toFixed(2),
        };
      })
      .filter((r) => Number(r["عدد الطلبات"]) > 0)
      .sort((a, b) => Number(b["الإيرادات (MAD)"]) - Number(a["الإيرادات (MAD)"]));
  }, [data]);

  const byDriver = useMemo<Row[]>(() => {
    if (!data) return [];
    return data.drivers
      .map((d) => {
        const trips = data.trips.filter((t) => t.driver_id === d.id);
        const incs = data.incidents.filter((i) => i.driver_id === d.id);
        return {
          "السائق": d.full_name,
          "عدد الرحلات": trips.length,
          "المسافة (كم)": sum(trips, "distance_km").toFixed(0),
          "الحوادث": incs.length,
          "تكلفة الحوادث (MAD)": sum(incs, "repair_cost").toFixed(2),
        };
      })
      .filter((r) => Number(r["عدد الرحلات"]) > 0 || Number(r["الحوادث"]) > 0);
  }, [data]);

  const statement = useMemo<Row[]>(() => {
    if (!data) return [];
    return data.customers.map((c) => {
      const st = customerStatement(invoices.filter((i) => i.customer_id === c.id) as never);
      return {
        "العميل": c.name,
        "عدد الفواتير": st.count,
        "إجمالي (MAD)": st.invoiced.toFixed(2),
        "مدفوع (MAD)": st.paid.toFixed(2),
        "مستحق (MAD)": st.due.toFixed(2),
        "تسبيق (MAD)": st.advance.toFixed(2),
      };
    }).filter((r) => Number(r["عدد الفواتير"]) > 0)
      .sort((a, b) => Number(b["مستحق (MAD)"]) - Number(a["مستحق (MAD)"]));
  }, [data, invoices]);

  const aging = useMemo(() => receivablesAging(invoices as never, today), [invoices, today]);
  const vat = useMemo(() => vatReport(invoices as never, (data?.expenses ?? []) as never, from, to), [invoices, data, from, to]);
  const agingRows: Row[] = [
    { "الشريحة": "حالية (غير مستحقة بعد)", "المبلغ (MAD)": aging.buckets.current.amount.toFixed(2), "عدد الفواتير": aging.buckets.current.count },
    { "الشريحة": "متأخرة 1–30 يومًا", "المبلغ (MAD)": aging.buckets.days1To30.amount.toFixed(2), "عدد الفواتير": aging.buckets.days1To30.count },
    { "الشريحة": "متأخرة 31–60 يومًا", "المبلغ (MAD)": aging.buckets.days31To60.amount.toFixed(2), "عدد الفواتير": aging.buckets.days31To60.count },
    { "الشريحة": "متأخرة 61–90 يومًا", "المبلغ (MAD)": aging.buckets.days61To90.amount.toFixed(2), "عدد الفواتير": aging.buckets.days61To90.count },
    { "الشريحة": "متأخرة أكثر من 90 يومًا", "المبلغ (MAD)": aging.buckets.days90Plus.amount.toFixed(2), "عدد الفواتير": aging.buckets.days90Plus.count },
    { "الشريحة": "إجمالي المستحقات", "المبلغ (MAD)": aging.totalReceivables.toFixed(2), "عدد الفواتير": aging.openInvoiceCount },
    { "الشريحة": "تسبيق عملاء (منفصل لا يُقاصّ)", "المبلغ (MAD)": aging.advance.toFixed(2), "عدد الفواتير": aging.advanceInvoiceCount },
  ];
  const vatRows: Row[] = [
    { "البند": "TVA مستحقة من الفواتير الصادرة في الفترة", "المبلغ (MAD)": vat.due.toFixed(2) },
    { "البند": vat.declaredMissing ? "TVA قابلة للخصم — غير معلنة: لا حقل ضريبة في المصاريف، فلا رقم مخترع" : "TVA قابلة للخصم من المصاريف الموثقة", "المبلغ (MAD)": vat.deductible === null ? "—" : vat.deductible.toFixed(2) },
    { "البند": "الصافي المستحق", "المبلغ (MAD)": vat.net === null ? "—" : vat.net.toFixed(2) },
  ];
  const rows = tab === "aging" ? agingRows : tab === "vat" ? vatRows : tab === "vehicle" ? byVehicle : tab === "customer" ? byCustomer : tab === "driver" ? byDriver : tab === "statement" ? statement : [];

  return (
    <>
      <PageHeader
        title="مركز التقارير"
        subtitle="تقارير مالية وتشغيلية قابلة للتصدير"
        action={(() => {
          const exportRows = tab === "pnl" ? pnlRows(pnl) : rows;
          const base = `saifo-report-${tab}-${from}_${to}`;
          const title = `تقرير SAIFO — ${tab} — ${from} → ${to}`;
          const disabled = loading || !data;
          const btn = "flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold disabled:opacity-50";
          return (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => toCsv(exportRows, `${base}.csv`)} disabled={disabled}
                className={`${btn} bg-secondary hover:bg-secondary/80`}>
                <FileDown className="h-4 w-4" /> CSV
              </button>
              <button onClick={() => toXlsx(exportRows, `${base}.xlsx`, tab)} disabled={disabled}
                className={`${btn} bg-success/10 text-success hover:bg-success/20`}>
                <FileSpreadsheet className="h-4 w-4" /> Excel
              </button>
              <button onClick={() => toPdf(exportRows, `${base}.pdf`, title)} disabled={disabled}
                className={`${btn} bg-destructive/10 text-destructive hover:bg-destructive/20`}>
                <FileText className="h-4 w-4" /> PDF
              </button>
              <button onClick={() => toPrint(exportRows, title, `${from} → ${to}`)} disabled={disabled}
                className={`${btn} bg-primary/10 text-primary hover:bg-primary/20`}>
                <Printer className="h-4 w-4" /> طباعة بالشعار
              </button>
            </div>
          );
        })()}
      />

      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4">
        <div>
          <label className="mb-1 block text-xs font-semibold text-muted-foreground">من</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-10 rounded-lg border border-border bg-background px-3 text-sm" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-muted-foreground">إلى</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-10 rounded-lg border border-border bg-background px-3 text-sm" />
        </div>
        <button onClick={load} disabled={loading} className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "تحديث"}
        </button>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {([
          { k: "pnl", l: "الأرباح والخسائر" },
          { k: "vehicle", l: "حسب المركبة" },
          { k: "customer", l: "حسب العميل" },
          { k: "driver", l: "حسب السائق" },
          { k: "statement", l: "كشف حساب العملاء" },
          { k: "aging", l: "أعمار المستحقات" },
          { k: "vat", l: "تقرير TVA" },
        ] as const).map((t) => (
          <button
            key={t.k}
            onClick={() => setTab(t.k)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${
              tab === t.k ? "bg-primary text-primary-foreground" : "bg-secondary hover:bg-secondary/80"
            }`}
          >
            {t.l}
          </button>
        ))}
      </div>

      {loading || !data || !pnl ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
      ) : tab === "pnl" ? (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <SharedStatCard label="الإيرادات" value={`${(pnl.revenue / 1000).toFixed(1)}K MAD`} tone="success" icon={TrendingUp} />
            <SharedStatCard label="التكاليف" value={`${(pnl.cost / 1000).toFixed(1)}K MAD`} tone="danger" icon={TrendingDown} />
            <SharedStatCard label="صافي الربح" value={`${(pnl.net / 1000).toFixed(1)}K MAD`} tone={pnl.net >= 0 ? "brand" : "danger"} icon={Wallet} />
          </div>
          <div className="overflow-hidden rounded-2xl border border-border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-secondary/60 text-xs uppercase">
                <tr><th className="p-3 text-right">البند</th><th className="p-3 text-left">المبلغ (MAD)</th></tr>
              </thead>
              <tbody>
                <Line label="إيرادات الطلبات المسلّمة" value={pnl.revenue} positive />
                <Line label="مصاريف عامة" value={-pnl.expenses} />
                <Line label="وقود" value={-pnl.fuel} />
                <Line label="صيانة" value={-pnl.maint} />
                <Line label="حوادث" value={-pnl.inc} />
                <tr className="border-t-2 border-border bg-secondary/40 font-black">
                  <td className="p-3">صافي الربح</td>
                  <td className={`p-3 text-left ${pnl.net >= 0 ? "text-success" : "text-destructive"}`}>{pnl.net.toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <DataTable rows={rows} />
      )}
    </>
  );
}

function pnlRows(pnl: any): Row[] {
  if (!pnl) return [];
  return [
    { "البند": "الإيرادات", "المبلغ (MAD)": pnl.revenue.toFixed(2) },
    { "البند": "مصاريف عامة", "المبلغ (MAD)": (-pnl.expenses).toFixed(2) },
    { "البند": "وقود", "المبلغ (MAD)": (-pnl.fuel).toFixed(2) },
    { "البند": "صيانة", "المبلغ (MAD)": (-pnl.maint).toFixed(2) },
    { "البند": "حوادث", "المبلغ (MAD)": (-pnl.inc).toFixed(2) },
    { "البند": "صافي الربح", "المبلغ (MAD)": pnl.net.toFixed(2) },
  ];
}


function Line({ label, value, positive }: { label: string; value: number; positive?: boolean }) {
  return (
    <tr className="border-t border-border">
      <td className="p-3">{label}</td>
      <td className={`p-3 text-left font-semibold ${positive ? "text-success" : value < 0 ? "text-destructive" : ""}`}>{value.toFixed(2)}</td>
    </tr>
  );
}

function DataTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="rounded-2xl border border-border bg-card p-10 text-center text-muted-foreground">لا توجد بيانات في هذه الفترة</div>;
  const headers = Object.keys(rows[0]);
  return (
    <div className="overflow-x-auto rounded-2xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="bg-secondary/60 text-xs uppercase">
          <tr>{headers.map((h) => <th key={h} className="p-3 text-right font-bold">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border hover:bg-secondary/30">
              {headers.map((h) => <td key={h} className="p-3">{r[h]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
