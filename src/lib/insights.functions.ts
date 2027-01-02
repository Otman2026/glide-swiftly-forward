import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { accrualRevenue, operatingCost } from "@/lib/accounting";

export const generateInsights = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { question?: string }) => input)
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    // Aggregate compact summary of the tenant's data
    const [orders, expenses, fuel, maint, incidents, vehicles, customers] = await Promise.all([
      supabase.from("transport_orders").select("price,status,currency,created_at,archived_at"),
      supabase.from("expenses").select("amount,category,archived_at"),
      supabase.from("fuel_logs").select("liters,cost"),
      supabase.from("maintenance_records").select("cost,status,archived_at"),
      supabase.from("incidents").select("repair_cost"),
      supabase.from("vehicles").select("id,status,archived_at"),
      supabase.from("customers").select("id,archived_at"),
    ]);

    const sum = (arr: any[] | null, k: string) => (arr ?? []).reduce((a, b) => a + Number(b[k] ?? 0), 0);
    // Same unified definitions as dashboard/finance/KPI/reports: manual
    // fuel/maintenance expenses are mirrors and never counted a second
    // time beside fuel logs / completed maintenance.
    const cost = operatingCost({
      expenses: expenses.data as never, fuel: fuel.data as never,
      maintenance: maint.data as never, incidents: incidents.data as never,
    });
    const liveOrders = (orders.data ?? []).filter((o: any) => !o.archived_at);
    const summary = {
      orders_total: liveOrders.length,
      orders_delivered: liveOrders.filter((o: any) => o.status === "delivered").length,
      revenue_mad: accrualRevenue(orders.data as never),
      expenses_mad: cost.manual,
      fuel_liters: sum(fuel.data, "liters"),
      fuel_cost_mad: cost.fuel,
      maintenance_cost_mad: cost.maintenance,
      incidents_count: incidents.data?.length ?? 0,
      incidents_cost_mad: cost.incidents,
      operating_cost_mad: cost.total,
      vehicles_total: (vehicles.data ?? []).filter((v: any) => !v.archived_at).length,
      vehicles_in_use: (vehicles.data ?? []).filter((v: any) => v.status === "in_use" && !v.archived_at).length,
      customers_total: (customers.data ?? []).filter((c: any) => !c.archived_at).length,
    };

    const apiKey = process.env.LOVABLE_API_KEY;
    if (!apiKey) throw new Error("LOVABLE_API_KEY not configured");

    const userQ = data.question?.trim() || "قدّم تحليلاً شاملاً لأداء الأسطول وتوصيات عملية للتحسين.";

    const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          {
            role: "system",
            content:
              "أنت خبير في إدارة شركات النقل واللوجستيك (SAIFO TRANSPORT ERP). قدّم إجابات بالعربية، موجزة ومنظمة بعناوين ونقاط، مع أرقام محددة عند الإمكان. ركّز على الربحية، استغلال الأسطول، تكلفة/كم، وفرص التوفير.",
          },
          {
            role: "user",
            content: `بيانات الشركة (MAD = درهم مغربي):\n${JSON.stringify(summary, null, 2)}\n\nالسؤال: ${userQ}`,
          },
        ],
      }),
    });

    if (res.status === 429) throw new Error("تم تجاوز حد الاستخدام. حاول لاحقاً.");
    if (res.status === 402) throw new Error("رصيد الذكاء الاصطناعي غير كافٍ.");
    if (!res.ok) throw new Error(`AI error: ${res.status}`);

    const json = await res.json();
    const answer = json?.choices?.[0]?.message?.content ?? "لا توجد نتيجة";
    return { answer, summary };
  });
