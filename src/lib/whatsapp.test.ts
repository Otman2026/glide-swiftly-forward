// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  normalizeWhatsAppNumber,
  whatsAppChatLink,
  whatsAppShareLink,
  appShareText,
  APP_SHARE_URL,
} from "./whatsapp";

describe("WhatsApp number normalisation", () => {
  test("Moroccan local, +212 and 00212 forms all normalise the same", () => {
    expect(normalizeWhatsAppNumber("0612345678")).toBe("212612345678");
    expect(normalizeWhatsAppNumber("+212 612-345-678")).toBe("212612345678");
    expect(normalizeWhatsAppNumber("00212612345678")).toBe("212612345678");
  });
  test("invalid numbers are refused", () => {
    expect(normalizeWhatsAppNumber("")).toBeNull();
    expect(normalizeWhatsAppNumber("123")).toBeNull();
    expect(normalizeWhatsAppNumber(null)).toBeNull();
  });
  test("chat link carries the prefilled Arabic text, share link has no recipient", () => {
    expect(whatsAppChatLink("0612345678", "مرحباً")).toContain("https://wa.me/212612345678?text=");
    expect(whatsAppChatLink("123")).toBeNull();
    expect(whatsAppShareLink(appShareText())).toContain("https://wa.me/?text=");
    expect(appShareText()).toContain(APP_SHARE_URL);
  });
});
