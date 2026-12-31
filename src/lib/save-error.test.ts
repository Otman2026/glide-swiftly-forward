// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { describeSaveError } from "./save-error";

describe("describeSaveError", () => {
  test("no tenant is TENANT-01 with company creation guidance", () => {
    const r = describeSaveError("no-tenant", "المركبة");
    expect(r.code).toBe("TENANT-01");
    expect(r.arabic).toContain("أنشئ شركتك");
  });
  test("RLS rejection is RLS-01", () => {
    expect(describeSaveError({ message: "new row violates row-level security policy", code: "42501" }).code).toBe("RLS-01");
  });
  test("duplicate is DUP-01", () => {
    expect(describeSaveError({ message: "duplicate key", code: "23505" }).code).toBe("DUP-01");
  });
  test("missing required is REQ-01", () => {
    expect(describeSaveError({ message: "null value in column", code: "23502" }).code).toBe("REQ-01");
  });
});
