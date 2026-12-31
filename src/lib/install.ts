// Install-the-app (PWA) platform detection and Arabic step-by-step guidance.

export type InstallPlatform = "android" | "ios" | "desktop";

export function detectPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  const ua = userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  // iPadOS Safari reports as Macintosh with touch points.
  if (/macintosh/i.test(ua) && maxTouchPoints > 1) return "ios";
  return "desktop";
}

export function isStandalone(input: {
  displayModeStandalone: boolean;
  navigatorStandalone?: boolean;
}): boolean {
  return input.displayModeStandalone || input.navigatorStandalone === true;
}

export const INSTALL_STEPS: Record<InstallPlatform, { title: string; steps: string[] }> = {
  android: {
    title: "أندرويد (Chrome)",
    steps: [
      "افتح التطبيق في متصفح Chrome على هاتفك وسجّل دخولك.",
      "اضغط زر «تنزيل التطبيق» أعلى الشاشة، ثم «تثبيت» إن ظهر.",
      "إن لم يظهر زر التثبيت: اضغط قائمة النقاط الثلاث ⋮ في Chrome.",
      "اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».",
      "أكّد التثبيت، وستجد أيقونة SAIFO على الشاشة الرئيسية تفتح كتطبيق.",
    ],
  },
  ios: {
    title: "آيفون / آيباد (Safari)",
    steps: [
      "افتح التطبيق في متصفح Safari وسجّل دخولك (التثبيت لا يعمل من متصفحات أخرى على آيفون).",
      "اضغط زر المشاركة (المربع مع السهم لأعلى) أسفل الشاشة.",
      "مرّر واختر «إضافة إلى الشاشة الرئيسية».",
      "اضغط «إضافة» أعلى الشاشة.",
      "ستجد أيقونة SAIFO على الشاشة الرئيسية تفتح كتطبيق، والبصمة تُفعَّل من الإعدادات داخل التطبيق.",
    ],
  },
  desktop: {
    title: "حاسوب (Chrome / Edge)",
    steps: [
      "افتح التطبيق في Chrome أو Edge وسجّل دخولك.",
      "اضغط زر «تنزيل التطبيق» أعلى الشاشة، ثم «تثبيت» إن ظهر.",
      "أو اضغط أيقونة التثبيت في شريط العنوان (شاشة مع سهم لأسفل).",
      "أكّد التثبيت، وسيُفتح SAIFO في نافذة مستقلة وتظهر أيقونته على سطح المكتب/شريط المهام.",
    ],
  },
};
