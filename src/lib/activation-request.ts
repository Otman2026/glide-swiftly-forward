// Activation-code request helpers (pure, unit-tested).
// A new user asks the system owner for an activation code from the login
// screen. The request lands in the existing billing_requests table (owner
// sees it in «طلبات الفوترة») and can also be sent by WhatsApp. Nothing is
// sent automatically: WhatsApp opens with a prefilled message the user
// confirms there, and the owner's number is never displayed.

export type ActivationPlanKey = "starter" | "professional" | "enterprise";

export const ACTIVATION_PLANS: Array<{ key: ActivationPlanKey; label: string }> = [
  { key: "starter", label: "Starter — للشركات الصغيرة" },
  { key: "professional", label: "Professional — للشركات المتوسطة" },
  { key: "enterprise", label: "Enterprise — للشركات الكبيرة" },
];

export function activationPlanLabel(plan: string): string {
  return ACTIVATION_PLANS.find((p) => p.key === plan)?.label ?? plan;
}

export interface ActivationRequestInput {
  fullName: string;
  phone: string;
  email: string;
  company: string;
  plan: ActivationPlanKey;
  message: string;
}

/** Arabic validation error, or null when the request can be sent. */
export function validateActivationRequest(input: ActivationRequestInput): string | null {
  if (!input.fullName.trim()) return "الاسم الكامل مطلوب";
  if (!input.company.trim()) return "اسم الشركة مطلوب";
  const digits = input.phone.replace(/[^\d]/g, "");
  if (digits.length < 9) return "رقم الهاتف / واتساب مطلوب بصيغة صحيحة (مثال: 06xxxxxxxx)";
  const email = input.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "البريد الإلكتروني غير صحيح";
  if (!ACTIVATION_PLANS.some((p) => p.key === input.plan)) return "اختر الباقة المطلوبة";
  return null;
}

/** Text stored in billing_requests.notes so the owner sees who asked. */
export function activationRequestNotes(input: ActivationRequestInput): string {
  const lines = [
    "طلب رمز تفعيل من واجهة الدخول",
    `الاسم: ${input.fullName.trim()}`,
    `الهاتف / واتساب: ${input.phone.trim()}`,
    `الشركة: ${input.company.trim()}`,
    `الباقة المطلوبة: ${activationPlanLabel(input.plan)}`,
  ];
  if (input.email.trim()) lines.push(`البريد: ${input.email.trim()}`);
  if (input.message.trim()) lines.push(`الرسالة: ${input.message.trim()}`);
  return lines.join("\n");
}

/** Prefilled WhatsApp message to the system owner. */
export function activationWhatsAppText(input: ActivationRequestInput): string {
  return [
    "السلام عليكم، أطلب رمز تفعيل لتطبيق SAIFO TRANSPORT ERP.",
    ...activationRequestNotes(input).split("\n").slice(1),
  ].join("\n");
}
