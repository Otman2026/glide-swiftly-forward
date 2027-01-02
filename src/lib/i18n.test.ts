// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { FR, FR_KEY_COUNT, dirFor, hasTranslation, isLang, localeFor, t } from "./i18n";

describe("t()", () => {
  test("Arabic returns the key unchanged (source language)", () => {
    expect(t("ar", "حفظ")).toBe("حفظ");
    expect(t("ar", "أي نص غير موجود")).toBe("أي نص غير موجود");
  });

  test("French returns the translation for known keys", () => {
    expect(t("fr", "حفظ")).toBe("Enregistrer");
    expect(t("fr", "إلغاء")).toBe("Annuler");
    expect(t("fr", "حذف")).toBe("Supprimer");
    expect(t("fr", "تعديل")).toBe("Modifier");
    expect(t("fr", "إضافة")).toBe("Ajouter");
    expect(t("fr", "بحث شامل")).toBe("Recherche globale");
    expect(t("fr", "لوحة القيادة")).toBe("Tableau de bord");
    expect(t("fr", "الفواتير")).toBe("Factures");
    expect(t("fr", "أوامر النقل")).toBe("Ordres de transport");
    expect(t("fr", "الشحنات")).toBe("Expéditions");
    expect(t("fr", "الرحلات")).toBe("Trajets");
    expect(t("fr", "المركبات")).toBe("Véhicules");
    expect(t("fr", "السائقون")).toBe("Chauffeurs");
    expect(t("fr", "العملاء")).toBe("Clients");
    expect(t("fr", "العقود")).toBe("Contrats");
    expect(t("fr", "المخزون")).toBe("Stock");
    expect(t("fr", "الصيانة")).toBe("Maintenance");
    expect(t("fr", "الوقود")).toBe("Carburant");
    expect(t("fr", "تتبع GPS")).toBe("Suivi GPS");
    expect(t("fr", "التقارير")).toBe("Rapports");
    expect(t("fr", "الإعدادات")).toBe("Paramètres");
    expect(t("fr", "أعمار المستحقات")).toBe("Âge des créances");
    expect(t("fr", "الضريبة على القيمة المضافة")).toBe("Taxe sur la valeur ajoutée");
    expect(t("fr", "مراكز التكلفة")).toBe("Centres de coûts");
    expect(t("fr", "الاشتراك")).toBe("Abonnement");
    expect(t("fr", "رمز التفعيل")).toBe("Code d'activation");
  });

  test("French falls back to the Arabic key when translation is missing", () => {
    const missing = "نص عربي غير مترجم إطلاقاً 123";
    expect(hasTranslation(missing)).toBe(false);
    expect(t("fr", missing)).toBe(missing);
  });

  test("empty string stays empty in both languages", () => {
    expect(t("ar", "")).toBe("");
    expect(t("fr", "")).toBe("");
  });
});

describe("dictionary integrity", () => {
  test("dictionary is wide (hundreds of keys) and count matches", () => {
    expect(FR_KEY_COUNT).toBe(Object.keys(FR).length);
    expect(FR_KEY_COUNT).toBeGreaterThan(300);
  });

  test("every key is Arabic-script and every value is non-empty French", () => {
    for (const [ar, fr] of Object.entries(FR)) {
      expect(ar.trim().length).toBeGreaterThan(0);
      // Keys must contain Arabic (except the literal "TVA" label key).
      if (ar !== "TVA") expect(/[\u0600-\u06FF]/.test(ar)).toBe(true);
      expect(typeof fr).toBe("string");
      expect(fr.trim().length).toBeGreaterThan(0);
      // A translation identical to its key would mean it was never translated
      // (except TVA, which is the same abbreviation in French).
      if (ar !== "TVA") expect(fr).not.toBe(ar);
    }
  });

  test("required ERP domains are covered", () => {
    const required = [
      "لوحة القيادة", "المالية", "الفواتير", "أوامر النقل", "الشحنات",
      "الرحلات", "المركبات", "السائقون", "العملاء", "العقود", "المخزون",
      "الصيانة", "الوقود", "تتبع GPS", "التقارير", "الإعدادات", "بحث",
      "حفظ", "إلغاء", "حذف", "تعديل", "إضافة", "بحث شامل",
      "أعمار المستحقات", "TVA", "مراكز التكلفة", "الاشتراك", "رمز التفعيل",
    ];
    for (const key of required) expect(hasTranslation(key)).toBe(true);
  });
});

describe("dirFor / localeFor / isLang", () => {
  test("Arabic is RTL, French is LTR", () => {
    expect(dirFor("ar")).toBe("rtl");
    expect(dirFor("fr")).toBe("ltr");
  });

  test("locales are Moroccan variants", () => {
    expect(localeFor("ar")).toBe("ar-MA");
    expect(localeFor("fr")).toBe("fr-MA");
  });

  test("isLang accepts only ar/fr", () => {
    expect(isLang("ar")).toBe(true);
    expect(isLang("fr")).toBe(true);
    expect(isLang("en")).toBe(false);
    expect(isLang("")).toBe(false);
    expect(isLang(null)).toBe(false);
    expect(isLang(undefined)).toBe(false);
  });
});
