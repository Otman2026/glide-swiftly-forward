import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { lockBiometric } from "@/lib/biometric";

/**
 * Sign out for real, in one press, on phone and computer.
 * The old handlers awaited signOut() then did a soft navigate to /auth,
 * whose session check could bounce straight back into /app when the
 * stored session survived (offline, expired refresh, PWA cache), so the
 * button looked dead. Here: lock the fingerprint gate, end the server
 * session, clear every stored auth token locally, then hard-replace to
 * the sign-in page so a refresh cannot resurrect the session.
 */
export async function signOutAndGoToAuth(): Promise<void> {
  lockBiometric();
  let serverError: string | null = null;
  try {
    const { error } = await supabase.auth.signOut({ scope: "global" });
    if (error) serverError = error.message;
  } catch (e) {
    serverError = e instanceof Error ? e.message : String(e);
  }
  // Clear the persisted session locally whatever the server answered,
  // so this device is signed out even with no connection.
  try {
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (const key of Object.keys(store)) {
        if (key.startsWith("sb-") && key.includes("auth")) store.removeItem(key);
      }
    }
  } catch {
    /* storage unavailable: the hard navigation below still applies */
  }
  if (serverError) {
    toast.error("خرجت من هذا الجهاز، لكن تعذّر إنهاء الجلسة على الخادم — تحقق من الاتصال ثم سجّل دخولك من جديد إن طلب منك");
  } else {
    toast.success("تم تسجيل الخروج");
  }
  window.location.replace("/auth");
}
