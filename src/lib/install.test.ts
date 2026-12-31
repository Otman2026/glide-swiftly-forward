// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { detectPlatform, INSTALL_STEPS, isStandalone } from "./install";

describe("install platform detection", () => {
  test("android / ios / ipados / desktop", () => {
    expect(detectPlatform("Mozilla/5.0 (Linux; Android 14; SM-S938B) Chrome/130")).toBe("android");
    expect(detectPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari")).toBe(
      "ios",
    );
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 5)).toBe("ios");
    expect(detectPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130")).toBe("desktop");
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 0)).toBe(
      "desktop",
    );
  });
  test("standalone detection", () => {
    expect(isStandalone({ displayModeStandalone: true })).toBe(true);
    expect(isStandalone({ displayModeStandalone: false, navigatorStandalone: true })).toBe(true);
    expect(isStandalone({ displayModeStandalone: false })).toBe(false);
  });
  test("every platform has Arabic steps", () => {
    for (const p of ["android", "ios", "desktop"] as const) {
      expect(INSTALL_STEPS[p].steps.length).toBeGreaterThanOrEqual(4);
      expect(INSTALL_STEPS[p].steps.join(" ")).toMatch(/[\u0600-\u06FF]/);
    }
  });
});
