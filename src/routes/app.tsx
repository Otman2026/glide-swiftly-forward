import { createFileRoute, useNavigate, useLocation, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, Lock, CreditCard, KeyRound, LogOut, Truck } from "lucide-react";
import { DashboardLayout } from "@/components/dashboard-layout";
import { BiometricGate } from "@/components/biometric-lock";
import { useAuth } from "@/hooks/use-auth";
import { applyPrintBrand } from "@/lib/company";
import { evaluateAccess, type AccessDecision } from "@/lib/access";
import { lockBiometric } from "@/lib/biometric";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/app")({
  component: AppGate,
});

// Routes a blocked company may still open to fix its subscription/activation.
const RECOVERY_ROUTES = ["/app/license", "/app/billing"];

function AppGate() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [decision, setDecision] = useState<AccessDecision | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !session) navigate({ to: "/auth" });
  }, [loading, session, navigate]);

  useEffect(() => {
    if (!session) return;
    applyPrintBrand().catch(() => {});
    let cancelled = false;
    (async () => {
      const uid = session.user.id;
      const { data: p, error: profileError } = await supabase
        .from("profiles")
        .select("customer_id, driver_id, tenant_id")
        .eq("id", uid)
        .maybeSingle();
      if (cancelled) return;
      if (profileError) {
        // A fetch failure is not proof of no subscription: show retry,
        // never silently allow or lock the owner out on a network error.
        setGateError(
          "تعذّر التحقق من حالة الاشتراك الآن. تحقق من الاتصال ثم أعد المحاولة؛ بياناتك محفوظة.",
        );
        return;
      }
      if (p?.customer_id) return navigate({ to: "/portal" });
      if (p?.driver_id) return navigate({ to: "/driver" });

      const { data: sysOwner } = await supabase.rpc("is_system_owner", { _user_id: uid });
      const tenantId = p?.tenant_id ?? null;

      let subscription = null;
      let license = null;
      if (tenantId && !sysOwner) {
        const nowIso = new Date().toISOString();
        const [{ data: sub }, { data: lic }] = await Promise.all([
          supabase
            .from("subscriptions")
            .select("plan,status,ends_at")
            .eq("tenant_id", tenantId)
            .order("ends_at", { ascending: false })
            .limit(1)
            .maybeSingle(),
          supabase
            .from("license_keys")
            .select("activated_at,expires_at,revoked_at")
            .eq("tenant_id", tenantId)
            .is("revoked_at", null)
            .not("activated_at", "is", null)
            .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
            .limit(1)
            .maybeSingle(),
        ]);
        subscription = sub ?? null;
        license = lic ?? null;
      }
      if (cancelled) return;
      setGateError(null);
      setDecision(
        evaluateAccess({
          isSystemOwner: !!sysOwner,
          tenantId,
          subscription,
          license,
        }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [session, navigate, location.pathname]);

  if (loading || !session || (!decision && !gateError)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-secondary/40">
        <Loader2 className="h-8 w-8 animate-spin text-accent" />
      </div>
    );
  }

  if (gateError) {
    return (
      <div dir="rtl" className="flex min-h-screen items-center justify-center bg-secondary/40 p-4">
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-lg">
          <p className="text-sm font-semibold text-destructive">{gateError}</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-5 h-11 w-full rounded-lg bg-accent font-bold text-accent-foreground hover:bg-accent/90"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    );
  }

  const onRecoveryRoute = RECOVERY_ROUTES.some((r) => location.pathname.startsWith(r));
  if (decision && !decision.allowed && !onRecoveryRoute) {
    return (
      <div dir="rtl" className="flex min-h-screen items-center justify-center bg-secondary/40 p-4">
        <div className="w-full max-w-md">
          <div className="mb-6 flex items-center justify-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl gradient-accent">
              <Truck className="h-6 w-6 text-white" strokeWidth={2.5} />
            </div>
            <div>
              <div className="text-lg font-black leading-tight text-primary">SAIFO</div>
              <div className="-mt-0.5 text-[11px] font-bold tracking-widest text-accent">
                TRANSPORT ERP
              </div>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-card p-8 text-center shadow-lg">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-warning/10 text-warning">
              <Lock className="h-7 w-7" />
            </div>
            <h1 className="text-xl font-black text-primary">يلزم اشتراك نشط أو رمز تفعيل</h1>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{decision.message}</p>
            <div className="mt-6 space-y-3">
              <Link
                to="/app/billing"
                className="flex h-12 w-full items-center justify-center gap-2 rounded-lg gradient-accent font-bold text-white hover:opacity-90"
              >
                <CreditCard className="h-5 w-5" /> الاشتراك والدفع
              </Link>
              <Link
                to="/app/license"
                className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-border font-bold hover:bg-secondary"
              >
                <KeyRound className="h-5 w-5" /> إدخال رمز التفعيل
              </Link>
              <button
                onClick={async () => {
                  lockBiometric();
                  await supabase.auth.signOut();
                  navigate({ to: "/auth" });
                }}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold text-muted-foreground hover:bg-secondary"
              >
                <LogOut className="h-4 w-4" /> تسجيل الخروج
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <BiometricGate userId={session.user.id}>
      <DashboardLayout />
    </BiometricGate>
  );
}
