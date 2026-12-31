// WhatsApp linking helpers. No automatic sending: every link only opens
// WhatsApp with a prefilled message the user confirms there.

export const APP_SHARE_URL = "https://glide-swiftly-forward.lovable.app";

/** Normalise a phone number to international digits for wa.me, or null. */
export function normalizeWhatsAppNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("00")) digits = digits.slice(2);
  // Moroccan local form 06/07xxxxxxxx -> 2126/2127xxxxxxxx
  if (/^0[67]\d{8}$/.test(digits)) digits = `212${digits.slice(1)}`;
  if (!/^\d{9,15}$/.test(digits)) return null;
  return digits;
}

export function whatsAppChatLink(number: string, text?: string): string | null {
  const normalized = normalizeWhatsAppNumber(number);
  if (!normalized) return null;
  const base = `https://wa.me/${normalized}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

/** Share link that lets the user pick the WhatsApp recipient themselves. */
export function whatsAppShareLink(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function appShareText(url: string = APP_SHARE_URL): string {
  return [
    "SAIFO TRANSPORT ERP — نظام تسيير شركة نقل البضائع",
    `رابط التطبيق والتثبيت على الهاتف والحاسوب: ${url}`,
    "افتح الرابط ثم اضغط «تنزيل التطبيق» لتثبيته على جهازك.",
  ].join("\n");
}
