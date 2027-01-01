import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  activationRequestNotes,
  activationWhatsAppText,
  validateActivationRequest,
  type ActivationRequestInput,
} from "@/lib/activation-request";
import { whatsAppChatLink } from "@/lib/whatsapp";

// Activation-code requests from the login screen.
// - Signed-in company admin: the request is stored in the existing
//   billing_requests table and reaches the system owner inside the app
//   («طلبات الفوترة» in the system-owner section). No schema change.
// - WhatsApp: the link is built on the server from the owner's saved
//   phone so the number is never displayed in the interface. WhatsApp
//   opens with a prefilled message; nothing is sent automatically.

async function ownerWhatsAppNumber(): Promise<string | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: ownerRole } = await supabaseAdmin
    .from("user_roles")
    .select("user_id")
    .eq("role", "system_owner")
    .limit(1)
    .maybeSingle();
  if (!ownerRole?.user_id) return null;
  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("phone")
    .eq("id", ownerRole.user_id)
    .maybeSingle();
  return (profile as { phone?: string | null } | null)?.phone ?? null;
}

/** Whether the WhatsApp contact button can be shown (number stays hidden). */
export const getOwnerWhatsAppAvailable = createServerFn({ method: "GET" }).handler(async () => {
  const number = await ownerWhatsAppNumber();
  return { available: Boolean(number && whatsAppChatLink(number)) };
});

/** Build the wa.me link server-side so the owner's number is not displayed. */
export const getOwnerWhatsAppLink = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => d as ActivationRequestInput)
  .handler(async ({ data }) => {
    const invalid = validateActivationRequest(data);
    if (invalid) throw new Error(invalid);
    const number = await ownerWhatsAppNumber();
    const link = number ? whatsAppChatLink(number, activationWhatsAppText(data)) : null;
    if (!link) {
      throw new Error(
        "رقم واتساب مالك النظام غير مضبوط بعد في الإعدادات. أرسل الطلب داخل التطبيق بعد إنشاء حسابك وتسجيل الدخول.",
      );
    }
    return { link };
  });

/** Store the request where the system owner sees it inside the app. */
export const submitActivationRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => d as ActivationRequestInput)
  .handler(async ({ data, context }) => {
    const invalid = validateActivationRequest(data);
    if (invalid) throw new Error(invalid);
    const { supabase, userId } = context;

    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", userId)
      .maybeSingle();
    const tenantId = profile?.tenant_id;
    if (!tenantId) {
      throw new Error("لا توجد شركة مرتبطة بحسابك بعد. أنشئ حسابك باسم الشركة ثم أعد إرسال الطلب.");
    }

    const { data: role } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .eq("tenant_id", tenantId)
      .in("role", ["company_admin", "system_owner"])
      .limit(1)
      .maybeSingle();
    if (!role) throw new Error("مدير الشركة فقط يمكنه طلب رمز التفعيل من هذا الحساب.");

    const { data: sub } = await supabase
      .from("subscriptions")
      .select("plan")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // One pending activation request per company: resending updates nothing
    // and tells the user the earlier request is still with the owner.
    const { data: pending } = await supabaseAdmin
      .from("billing_requests")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("status", "pending")
      .ilike("notes", "طلب رمز تفعيل%")
      .limit(1)
      .maybeSingle();
    if (pending?.id) {
      return { id: pending.id, alreadyPending: true };
    }

    const { data: inserted, error } = await supabaseAdmin
      .from("billing_requests")
      .insert({
        tenant_id: tenantId,
        requested_by: userId,
        current_plan: (sub?.plan as string | undefined) ?? "trial",
        requested_plan: data.plan,
        billing_cycle: "monthly",
        status: "pending",
        notes: activationRequestNotes(data),
      } as never)
      .select("id")
      .single();
    if (error || !inserted) {
      throw new Error("تعذّر حفظ الطلب الآن. أعد المحاولة، أو تواصل عبر واتساب.");
    }
    return { id: inserted.id, alreadyPending: false };
  });
