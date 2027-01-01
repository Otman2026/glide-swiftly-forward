import { useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, MessageCircle, Send } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  ACTIVATION_PLANS,
  validateActivationRequest,
  type ActivationPlanKey,
  type ActivationRequestInput,
} from "@/lib/activation-request";
import {
  getOwnerWhatsAppAvailable,
  getOwnerWhatsAppLink,
  submitActivationRequest,
} from "@/lib/activation.functions";

// «طلب رمز التفعيل من مالك النظام» — shown on the login screen and right
// after account creation. The request reaches the owner inside the app
// (billing_requests) when signed in, or by WhatsApp with a prefilled
// message the user confirms. The owner's data is never displayed and
// nothing is sent automatically.

const inputCls =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20";
const labelCls = "mb-1.5 block text-sm font-semibold text-foreground";

export function ActivationRequestCard({
  defaultOpen = false,
  prefill,
}: {
  defaultOpen?: boolean;
  prefill?: { fullName?: string; company?: string };
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [signedIn, setSignedIn] = useState(false);
  const [whatsAppAvailable, setWhatsAppAvailable] = useState(false);
  const [sending, setSending] = useState<"app" | "whatsapp" | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [form, setForm] = useState<ActivationRequestInput>({
    fullName: prefill?.fullName ?? "",
    phone: "",
    email: "",
    company: prefill?.company ?? "",
    plan: "professional" as ActivationPlanKey,
    message: "",
  });

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  useEffect(() => {
    setForm((f) => ({
      ...f,
      fullName: f.fullName || prefill?.fullName || "",
      company: f.company || prefill?.company || "",
    }));
  }, [prefill?.fullName, prefill?.company]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)));
    getOwnerWhatsAppAvailable()
      .then((r) => setWhatsAppAvailable(r.available))
      .catch(() => setWhatsAppAvailable(false));
  }, []);

  const set = (patch: Partial<ActivationRequestInput>) => setForm((f) => ({ ...f, ...patch }));

  async function sendInApp() {
    const invalid = validateActivationRequest(form);
    if (invalid) {
      toast.error(invalid);
      return;
    }
    if (!signedIn) {
      toast.error(
        "لإرسال الطلب داخل التطبيق أنشئ حسابك أولًا وسجّل الدخول، أو تواصل عبر واتساب مباشرة.",
      );
      return;
    }
    setSending("app");
    try {
      const r = await submitActivationRequest({ data: form });
      const ref = r.id.slice(0, 8).toUpperCase();
      setReceipt(
        r.alreadyPending
          ? `طلبك السابق ما يزال عند مالك النظام قيد المراجعة (مرجع ${ref}). سيتواصل معك على رقمك لإرسال رمز التفعيل.`
          : `تم استلام طلبك داخل التطبيق (مرجع ${ref}). سيراجعه مالك النظام ويتواصل معك على رقمك لإرسال رمز التفعيل.`,
      );
      toast.success("تم إرسال طلب رمز التفعيل إلى مالك النظام");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذّر إرسال الطلب");
    } finally {
      setSending(null);
    }
  }

  async function sendWhatsApp() {
    const invalid = validateActivationRequest(form);
    if (invalid) {
      toast.error(invalid);
      return;
    }
    setSending("whatsapp");
    try {
      const { link } = await getOwnerWhatsAppLink({ data: form });
      window.open(link, "_blank", "noopener,noreferrer");
      toast.info("فتح واتساب برسالة جاهزة — أكّد الإرسال بنفسك هناك، لا إرسال تلقائي.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذّر فتح واتساب");
    } finally {
      setSending(null);
    }
  }

  return (
    <div className="mt-4 rounded-2xl border border-accent/40 bg-card p-6 shadow-lg">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-center gap-2 text-base font-black text-primary"
        aria-expanded={open}
      >
        <KeyRound className="h-5 w-5 text-accent" />
        ليس لديك رمز تفعيل؟ اطلبه من مالك النظام
      </button>
      <p className="mt-2 text-center text-xs text-muted-foreground">
        أدخل معلوماتك وسيتواصل معك مالك النظام لإرسال رمز التفعيل حسب باقتك.
      </p>

      {open && (
        <div className="mt-5 space-y-4">
          {receipt ? (
            <div className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 p-4 text-sm font-semibold text-foreground">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" />
              <span>{receipt}</span>
            </div>
          ) : (
            <>
              <div>
                <label className={labelCls}>الاسم الكامل *</label>
                <input
                  type="text"
                  value={form.fullName}
                  onChange={(e) => set({ fullName: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>الهاتف / رقم واتساب *</label>
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => set({ phone: e.target.value })}
                  placeholder="06xxxxxxxx"
                  className={inputCls}
                  dir="ltr"
                />
              </div>
              <div>
                <label className={labelCls}>
                  البريد الإلكتروني <span className="text-xs font-normal text-muted-foreground">(اختياري)</span>
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => set({ email: e.target.value })}
                  className={inputCls}
                  dir="ltr"
                />
              </div>
              <div>
                <label className={labelCls}>اسم الشركة *</label>
                <input
                  type="text"
                  value={form.company}
                  onChange={(e) => set({ company: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>الباقة المطلوبة *</label>
                <select
                  value={form.plan}
                  onChange={(e) => set({ plan: e.target.value as ActivationPlanKey })}
                  className={inputCls}
                >
                  {ACTIVATION_PLANS.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>
                  رسالة <span className="text-xs font-normal text-muted-foreground">(اختيارية)</span>
                </label>
                <textarea
                  value={form.message}
                  onChange={(e) => set({ message: e.target.value })}
                  rows={3}
                  placeholder="مثال: عدد المركبات، مدة الاشتراك المطلوبة…"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                />
              </div>

              <button
                type="button"
                onClick={sendInApp}
                disabled={sending !== null}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-lg gradient-accent font-bold text-white transition hover:opacity-90 disabled:opacity-60"
              >
                {sending === "app" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                إرسال الطلب إلى مالك النظام
              </button>
              {!signedIn && (
                <p className="text-center text-xs text-muted-foreground">
                  الإرسال داخل التطبيق يعمل بعد إنشاء حسابك وتسجيل الدخول. قبل ذلك تواصل عبر واتساب.
                </p>
              )}
              {whatsAppAvailable && (
                <button
                  type="button"
                  onClick={sendWhatsApp}
                  disabled={sending !== null}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-success/50 font-bold text-success transition hover:bg-success/10 disabled:opacity-60"
                >
                  {sending === "whatsapp" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <MessageCircle className="h-4 w-4" />
                  )}
                  التواصل مع مالك النظام عبر واتساب
                </button>
              )}
              <p className="text-center text-[11px] text-muted-foreground">
                معلوماتك تصل مالك النظام فقط لمعالجة طلب التفعيل، ولا تظهر لغيره.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
