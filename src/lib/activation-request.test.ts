// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  activationRequestNotes,
  activationWhatsAppText,
  validateActivationRequest,
  type ActivationRequestInput,
} from "./activation-request";

const valid: ActivationRequestInput = {
  fullName: "أحمد بنعلي",
  phone: "0612345678",
  email: "ahmed@example.com",
  company: "نقل الأطلس",
  plan: "professional",
  message: "10 مركبات",
};

describe("activation request", () => {
  test("valid request passes", () => {
    expect(validateActivationRequest(valid)).toBeNull();
  });
  test("missing name, company or short phone rejected in Arabic", () => {
    expect(validateActivationRequest({ ...valid, fullName: " " })).toContain("الاسم");
    expect(validateActivationRequest({ ...valid, company: "" })).toContain("الشركة");
    expect(validateActivationRequest({ ...valid, phone: "0612" })).toContain("الهاتف");
  });
  test("bad email rejected, empty email allowed", () => {
    expect(validateActivationRequest({ ...valid, email: "not-an-email" })).toContain("البريد");
    expect(validateActivationRequest({ ...valid, email: "" })).toBeNull();
  });
  test("notes carry contact info for the owner", () => {
    const notes = activationRequestNotes(valid);
    expect(notes).toContain("طلب رمز تفعيل");
    expect(notes).toContain("0612345678");
    expect(notes).toContain("نقل الأطلس");
    expect(notes).toContain("Professional");
  });
  test("whatsapp text asks for the code with the same info", () => {
    const text = activationWhatsAppText(valid);
    expect(text).toContain("أطلب رمز تفعيل");
    expect(text).toContain("أحمد بنعلي");
  });
});
