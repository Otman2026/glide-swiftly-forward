// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  effectiveLevel,
  userModuleLevel,
  canSeeRoute,
  clampToPlan,
  planCeiling,
} from "./permissions";

describe("permission matrix by plan", () => {
  test("trial caps GPS and billing at read even if matrix says full", () => {
    const overrides = [{ role: "ops_manager", module: "تتبع GPS", level: "full" }];
    expect(
      effectiveLevel({ plan: "trial", module: "تتبع GPS", role: "ops_manager", overrides }),
    ).toBe("read");
    expect(planCeiling("professional", "تتبع GPS")).toBe("full");
    expect(clampToPlan("starter", "العملاء (CRM)", "full")).toBe("full");
  });

  test("defaults apply without overrides; driver cannot see finance", () => {
    expect(
      userModuleLevel({
        plan: "enterprise",
        module: "الفواتير والمالية",
        roles: ["driver"],
        overrides: [],
        isSystemOwner: false,
      }),
    ).toBe("none");
    expect(
      canSeeRoute({
        route: "/app/finance",
        plan: "enterprise",
        roles: ["driver"],
        overrides: [],
        isSystemOwner: false,
      }),
    ).toBe(false);
    expect(
      canSeeRoute({
        route: "/app/trips",
        plan: "enterprise",
        roles: ["driver"],
        overrides: [],
        isSystemOwner: false,
      }),
    ).toBe(true);
  });

  test("owner sees everything, nobody else sees system-owner section", () => {
    expect(
      canSeeRoute({
        route: "/app/system-owner",
        plan: "trial",
        roles: [],
        overrides: [],
        isSystemOwner: true,
      }),
    ).toBe(true);
    expect(
      canSeeRoute({
        route: "/app/system-owner",
        plan: "enterprise",
        roles: ["company_admin"],
        overrides: [],
        isSystemOwner: false,
      }),
    ).toBe(false);
  });

  test("staff inside an account cannot exceed the account plan", () => {
    const overrides = [{ role: "accountant", module: "التقارير و KPI", level: "full" }];
    expect(
      userModuleLevel({
        plan: "starter",
        module: "التقارير و KPI",
        roles: ["accountant"],
        overrides,
        isSystemOwner: false,
      }),
    ).toBe("read");
  });

  test("own-account routes always stay open", () => {
    expect(
      canSeeRoute({
        route: "/app/settings",
        plan: "trial",
        roles: ["driver"],
        overrides: [],
        isSystemOwner: false,
      }),
    ).toBe(true);
  });
});
