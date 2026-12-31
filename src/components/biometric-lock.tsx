import { useCallback, useEffect, useRef, useState } from "react";
import { Fingerprint, KeyRound, Loader2, ShieldCheck, Trash2, Truck } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  disableBiometric,
  enableBiometric,
  getBiometricRecord,
  isUnlockedThisSession,
  lockBiometric,
  platformAuthenticatorAvailable,
  shouldLock,
  shouldRelock,
  verifyBiometric,
} from "@/lib/biometric";

/**
 * Local fingerprint/face lock gate. Renders children only when unlocked.
 * The password path is always visible: cancel, failure or an expired server
 * session never traps the user. Unlocking is local to this device and does
 * not renew the server session — we refresh it explicitly afterwards and
 * say so plainly if it has expired.
 */
export function BiometricGate({ userId, children }: { userId: string; children: React.ReactNode }) {
  const [locked, setLocked] = useState<boolean>(() =>
    shouldLock({
      record: getBiometricRecord(),
      currentUserId: userId,
      unlockedThisSession: isUnlockedThisSession(),
    }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hiddenAt = useRef<number | null>(null);

  // Re-lock after the app sits in the background for a while.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt.current = Date.now();
      } else if (shouldRelock(hiddenAt.current, Date.now())) {
        hiddenAt.current = null;
        lockBiometric();
        setLocked(
          shouldLock({
            record: getBiometricRecord(),
            currentUserId: userId,
            unlockedThisSession: false,
          }),
        );
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [userId]);

  const unlock = useCallback(async () => {
    const record = getBiometricRecord();
    if (!record) {
      setLocked(false);
      return;
    }
    setBusy(true);
    setError(null);
    const ok = await verifyBiometric(record);
    if (!ok) {
      setBusy(false);
      setError("لم تنجح البصمة أو أُلغيت. حاول مجددًا أو استعمل كلمة المرور.");
      return;
    }
    // Local unlock done. The server session is separate: refresh it, and if
    // it has truly expired, say so instead of failing section by section.
    const { error: refreshError } = await supabase.auth.refreshSession();
    setBusy(false);
    if (refreshError) {
      setError(
        "فُتح القفل المحلي، لكن جلسة الخادم انتهت. سجّل دخولك بكلمة المرور لاستئناف جلب البيانات؛ بياناتك محفوظة ولم تُفقد.",
      );
      return;
    }
    setLocked(false);
  }, []);

  const usePassword = async () => {
    lockBiometric();
    await supabase.auth.signOut();
    window.location.href = "/auth";
  };

  if (!locked) return <>{children}</>;

  return (
    <div dir="rtl" className="flex min-h-screen items-center justify-center bg-secondary/40 p-4">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-8 text-center shadow-lg">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl gradient-accent">
          <Truck className="h-7 w-7 text-white" strokeWidth={2.5} />
        </div>
        <h1 className="text-xl font-black text-primary">التطبيق مقفل على هذا الجهاز</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          افتح بالبصمة أو الوجه. هذا قفل محلي على هاتفك فقط ولا يجدّد جلسة الخادم، والدخول بكلمة
          المرور متاح دائمًا.
        </p>
        {error && (
          <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </div>
        )}
        <Button
          onClick={unlock}
          disabled={busy}
          className="mt-6 h-12 w-full gap-2 bg-accent text-base font-bold text-accent-foreground hover:bg-accent/90"
        >
          {busy ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <Fingerprint className="h-5 w-5" />
          )}
          فتح بالبصمة / الوجه
        </Button>
        <Button variant="outline" onClick={usePassword} className="mt-3 h-11 w-full gap-2">
          <KeyRound className="h-4 w-4" /> استعمال كلمة المرور
        </Button>
      </div>
    </div>
  );
}

/**
 * Settings card: enable/disable fingerprint on THIS device. Only reachable
 * inside the app, i.e. after a first successful ordinary sign-in here.
 */
export function BiometricSettingsCard() {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      setSupported(await platformAuthenticatorAvailable());
      const { data } = await supabase.auth.getUser();
      const record = getBiometricRecord();
      setEnabled(!!record && record.userId === data.user?.id);
    })();
  }, []);

  const enable = async () => {
    setBusy(true);
    try {
      const { data } = await supabase.auth.getUser();
      if (!data.user) throw new Error("يجب تسجيل الدخول أولاً");
      const { data: profile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", data.user.id)
        .maybeSingle();
      await enableBiometric({
        id: data.user.id,
        name: profile?.full_name ?? data.user.email ?? "",
      });
      setEnabled(true);
      toast.success(
        "فُعّلت البصمة على هذا الجهاز. عند فتح التطبيق مجددًا سيطلب بصمتك، وكلمة المرور تبقى بديلًا دائمًا.",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذّر تفعيل البصمة");
    } finally {
      setBusy(false);
    }
  };

  const disable = () => {
    disableBiometric();
    setEnabled(false);
    toast.success("أُوقفت البصمة على هذا الجهاز وحُذف معرّفها المحلي.");
  };

  return (
    <div className="rounded-2xl border border-border bg-card p-6">
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600">
          <Fingerprint className="h-5 w-5" />
        </div>
        <div>
          <h3 className="font-bold">الدخول بالبصمة / الوجه</h3>
          <p className="text-xs text-muted-foreground">
            قفل محلي على هذا الجهاز فقط، يُفعَّل لكل هاتف على حدة
          </p>
        </div>
      </div>
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>
          لا تُحفظ بصمتك ولا كلمة مرورك في التطبيق؛ البصمة تبقى داخل هاتفك. فتح القفل لا يجدّد جلسة
          الخادم، وإن انتهت الجلسة سيطلب التطبيق كلمة المرور. الإلغاء أو الفشل أو جهاز غير مدعوم
          يعيدك دائمًا إلى كلمة المرور.
        </p>
        {supported === null ? (
          <p className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> فحص دعم الجهاز…
          </p>
        ) : !supported ? (
          <p className="rounded-lg bg-warning/10 p-3 font-semibold text-warning">
            هذا الجهاز أو المتصفح لا يدعم البصمة/الوجه، أو لم تُفعَّل بصمة في إعدادات الهاتف. الدخول
            بكلمة المرور يعمل كالمعتاد.
          </p>
        ) : enabled ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1 text-xs font-bold text-success">
              <ShieldCheck className="h-3.5 w-3.5" /> مفعّلة على هذا الجهاز
            </span>
            <Button
              variant="outline"
              onClick={disable}
              className="gap-2 text-destructive hover:bg-destructive/10"
            >
              <Trash2 className="h-4 w-4" /> إيقاف البصمة على هذا الجهاز
            </Button>
          </div>
        ) : (
          <Button
            onClick={enable}
            disabled={busy}
            className="gap-2 bg-accent text-accent-foreground hover:bg-accent/90"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Fingerprint className="h-4 w-4" />
            )}
            تفعيل البصمة على هذا الجهاز
          </Button>
        )}
      </div>
    </div>
  );
}
