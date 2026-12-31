/** Map a save failure to a precise Arabic reason + copyable code. */
export type SaveErrorInfo = { code: string; arabic: string };

export function describeSaveError(
  error: { message?: string; code?: string } | string | null | undefined,
  entityArabic = "السجل",
): SaveErrorInfo {
  const message = typeof error === "string" ? error : (error?.message ?? "");
  const pgCode = typeof error === "object" && error ? (error.code ?? "") : "";
  const m = message.toLowerCase();
  if (m.includes("no-tenant") || m.includes("غير مرتبط بشركة"))
    return { code: "TENANT-01", arabic: "حسابك غير مرتبط بشركة بعد، وكل سجل يجب أن ينتمي لشركة. أنشئ شركتك من البانر أعلى الصفحة ثم أعد الحفظ." };
  if (pgCode === "23505" || m.includes("duplicate") || m.includes("unique"))
    return { code: "DUP-01", arabic: `قيمة مسجلة من قبل — غيّرها أو عدّل ${entityArabic} الموجود.` };
  if (pgCode === "42501" || m.includes("row-level security") || m.includes("permission") || m.includes("policy"))
    return { code: "RLS-01", arabic: "سياسة الحماية رفضت الحفظ: صلاحيتك أو شركتك لا تسمح بهذا الإدخال. تأكد أن حسابك مرتبط بشركتك الصحيحة." };
  if (pgCode === "23503" || m.includes("foreign key"))
    return { code: "FK-01", arabic: "مرجع مرتبط غير موجود (شركة أو سجل مرتبط) — راجع الاختيارات ثم أعد الحفظ." };
  if (pgCode === "23502" || m.includes("not-null") || m.includes("null value"))
    return { code: "REQ-01", arabic: "حقل إلزامي فارغ في قاعدة البيانات — املأ الحقول المطلوبة ثم أعد الحفظ." };
  if (pgCode === "23514" || m.includes("check") || m.includes("invalid"))
    return { code: "VAL-01", arabic: "قيمة غير مقبولة في النموذج — راجع الحقول ثم أعد الحفظ." };
  if (m.includes("jwt") || m.includes("session") || m.includes("unauthorized") || m.includes("401"))
    return { code: "AUTH-01", arabic: "جلستك انتهت — سجّل خروجك ثم دخولك من جديد وأعد الحفظ." };
  if (m.includes("fetch") || m.includes("network"))
    return { code: "NET-01", arabic: "تعذّر الاتصال بالخادم — تحقق من الإنترنت ثم أعد الحفظ." };
  return { code: pgCode ? `DB-${pgCode}` : "SAVE-01", arabic: `تعذّر حفظ ${entityArabic}: ${message || "سبب غير معروف"}` };
}
