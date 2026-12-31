import { useEffect, useState } from "react";
import {
  Download,
  CheckCircle2,
  Smartphone,
  Monitor,
  Share2,
  Copy,
  MessageCircle,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { detectPlatform, INSTALL_STEPS, isStandalone, type InstallPlatform } from "@/lib/install";
import { toast } from "sonner";
import { APP_SHARE_URL, appShareText, whatsAppShareLink } from "@/lib/whatsapp";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const PLATFORM_TABS: Array<{ key: InstallPlatform; label: string }> = [
  { key: "android", label: "أندرويد" },
  { key: "ios", label: "آيفون" },
  { key: "desktop", label: "حاسوب" },
];

/**
 * Visible download/install button after sign-in (dashboard header).
 * Uses the real PWA install prompt when the browser offers it, otherwise
 * shows Arabic step-by-step guidance for the detected device.
 */
export function InstallAppButton() {
  const [open, setOpen] = useState(false);
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [platform, setPlatform] = useState<InstallPlatform>("desktop");

  useEffect(() => {
    setPlatform(detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0));
    setInstalled(
      isStandalone({
        displayModeStandalone: window.matchMedia("(display-mode: standalone)").matches,
        navigatorStandalone: (navigator as { standalone?: boolean }).standalone,
      }),
    );
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
      toast.success("تم تثبيت التطبيق على هذا الجهاز");
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const installNow = async () => {
    if (!deferred) return;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === "accepted") {
      setInstalled(true);
      setOpen(false);
    }
    setDeferred(null);
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="تنزيل / تثبيت التطبيق على هذا الجهاز"
        className="flex h-10 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-bold text-accent-foreground hover:bg-accent/90"
      >
        <Download className="h-4 w-4" />
        <span className="hidden sm:inline">{installed ? "التطبيق مثبّت" : "تنزيل التطبيق"}</span>
        <span className="sm:hidden">تنزيل</span>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Download className="h-5 w-5 text-accent" /> تنزيل التطبيق على جهازك
            </DialogTitle>
          </DialogHeader>

          <div className="rounded-lg border border-border bg-secondary/40 p-3">
            <div className="mb-1 text-xs font-bold">
              رابط التطبيق للمشاركة والتثبيت (هاتف وحاسوب وموقع):
            </div>
            <div dir="ltr" className="break-all text-sm font-semibold text-primary">
              {APP_SHARE_URL}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="gap-2"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(APP_SHARE_URL);
                    toast.success("تم نسخ رابط التطبيق");
                  } catch {
                    toast.error("تعذّر النسخ — انسخ الرابط يدويًا");
                  }
                }}
              >
                <Copy className="h-4 w-4" /> نسخ الرابط
              </Button>
              <Button
                type="button"
                className="gap-2 bg-[#25D366] text-white hover:bg-[#1eb85a]"
                onClick={() => window.open(whatsAppShareLink(appShareText()), "_blank", "noopener")}
              >
                <MessageCircle className="h-4 w-4" /> مشاركة عبر واتساب
              </Button>
              {typeof navigator !== "undefined" && "share" in navigator && (
                <Button
                  type="button"
                  variant="outline"
                  className="gap-2"
                  onClick={() =>
                    navigator
                      .share({
                        title: "SAIFO TRANSPORT ERP",
                        text: appShareText(),
                        url: APP_SHARE_URL,
                      })
                      .catch(() => {})
                  }
                >
                  <Share2 className="h-4 w-4" /> مشاركة
                </Button>
              )}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              المشاركة تفتح واتساب برسالة جاهزة وأنت تختار المستلم وتؤكد الإرسال — لا إرسال تلقائي.
            </p>
          </div>

          {installed ? (
            <div className="flex items-center gap-2 rounded-lg bg-success/10 p-4 text-sm font-semibold text-success">
              <CheckCircle2 className="h-5 w-5" />
              التطبيق مثبّت على هذا الجهاز ويعمل من أيقونته مباشرة.
            </div>
          ) : (
            <>
              {deferred ? (
                <Button
                  onClick={installNow}
                  className="w-full gap-2 bg-accent text-accent-foreground hover:bg-accent/90"
                >
                  <Download className="h-4 w-4" /> تثبيت الآن على هذا الجهاز
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">
                  اتبع الخطوات حسب جهازك، وسيظهر التطبيق بأيقونته على الشاشة الرئيسية ويفتح كتطبيق
                  مستقل.
                </p>
              )}

              <div className="flex gap-2" role="tablist" aria-label="نوع الجهاز">
                {PLATFORM_TABS.map((t) => (
                  <button
                    key={t.key}
                    role="tab"
                    aria-selected={platform === t.key}
                    onClick={() => setPlatform(t.key)}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold ${
                      platform === t.key
                        ? "border-accent bg-accent/10 text-accent"
                        : "border-border text-muted-foreground hover:bg-secondary"
                    }`}
                  >
                    {t.key === "desktop" ? (
                      <Monitor className="h-4 w-4" />
                    ) : (
                      <Smartphone className="h-4 w-4" />
                    )}
                    {t.label}
                  </button>
                ))}
              </div>

              <div>
                <h3 className="mb-2 text-sm font-bold">{INSTALL_STEPS[platform].title}</h3>
                <ol className="space-y-2">
                  {INSTALL_STEPS[platform].steps.map((step, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm">
                      <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-accent/15 text-xs font-black text-accent">
                        {i + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
