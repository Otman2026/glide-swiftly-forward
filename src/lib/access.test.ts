// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { checkRoleGrant, checkUserAction, evaluateAccess, isGrantableRole } from "./access";

const now = new Date("2026-12-31T12:00:00Z");
const future = "2027-01-14T00:00:00Z";
const past = "2026-12-01T00:00:00Z";

describe("subscription / activation gate", () => {
  test("system owner is never locked out", () => {
    expect(
      evaluateAccess({
        isSystemOwner: true,
        tenantId: null,
        subscription: null,
        license: null,
        now,
      }).allowed,
    ).toBe(true);
  });
  test("grandfathered pre-v15 trial allows use until its end", () => {
    const d = evaluateAccess({
      isSystemOwner: false,
      tenantId: "t1",
      subscription: { plan: "trial", status: "active", ends_at: future, created_at: "2026-12-31T00:00:00Z" },
      license: null,
      now,
    });
    expect(d).toMatchObject({ allowed: true, reason: "trial_active" });
  });
  test("new trial from v15 never opens use without payment or code", () => {
    const d = evaluateAccess({
      isSystemOwner: false,
      tenantId: "t1",
      subscription: { plan: "trial", status: "active", ends_at: "2027-01-20T00:00:00Z", created_at: "2027-01-03T00:00:00Z" },
      license: null,
      now: new Date("2027-01-03T12:00:00Z"),
    });
    expect(d).toMatchObject({ allowed: false, reason: "trial_requires_activation" });
    expect(d.message).toContain("رمز التفعيل");
  });
  test("expired trial without license blocks with Arabic message, data kept", () => {
    const d = evaluateAccess({
      isSystemOwner: false,
      tenantId: "t1",
      subscription: { plan: "trial", status: "active", ends_at: past },
      license: null,
      now,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("trial_requires_activation");
    expect(d.message).toContain("بياناتك محفوظة");
  });
  test("activated license allows use even without subscription", () => {
    const d = evaluateAccess({
      isSystemOwner: false,
      tenantId: "t1",
      subscription: null,
      license: { activated_at: past, expires_at: future, revoked_at: null },
      now,
    });
    expect(d).toMatchObject({ allowed: true, reason: "license_active" });
  });
  test("revoked license and no tenant both block", () => {
    expect(
      evaluateAccess({
        isSystemOwner: false,
        tenantId: "t1",
        subscription: null,
        license: { activated_at: past, expires_at: future, revoked_at: past },
        now,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAccess({
        isSystemOwner: false,
        tenantId: null,
        subscription: { plan: "starter", status: "active", ends_at: future },
        license: null,
        now,
      }),
    ).toMatchObject({ allowed: false, reason: "no_tenant" });
  });
  test("suspended subscription blocks", () => {
    expect(
      evaluateAccess({
        isSystemOwner: false,
        tenantId: "t1",
        subscription: { plan: "starter", status: "suspended", ends_at: future },
        license: null,
        now,
      }).allowed,
    ).toBe(false);
  });
});

describe("role granting privacy", () => {
  const admin = { userId: "u1", tenantId: "t1", isSystemOwner: false, isCompanyAdmin: true };
  const staff = { userId: "u2", tenantId: "t1", isSystemOwner: false, isCompanyAdmin: false };
  const owner = { userId: "u0", tenantId: null, isSystemOwner: true, isCompanyAdmin: false };

  test("system_owner is never grantable, by anyone", () => {
    expect(isGrantableRole("system_owner")).toBe(false);
    expect(
      checkRoleGrant({
        actor: owner,
        targetUserId: "x",
        targetTenantId: "t1",
        role: "system_owner",
      }).ok,
    ).toBe(false);
    expect(
      checkRoleGrant({
        actor: admin,
        targetUserId: "x",
        targetTenantId: "t1",
        role: "system_owner",
      }).ok,
    ).toBe(false);
  });
  test("ordinary staff cannot grant roles", () => {
    expect(
      checkRoleGrant({ actor: staff, targetUserId: "x", targetTenantId: "t1", role: "driver" }).ok,
    ).toBe(false);
  });
  test("company admin cannot pull a user from another company", () => {
    expect(
      checkRoleGrant({ actor: admin, targetUserId: "x", targetTenantId: "t2", role: "driver" }).ok,
    ).toBe(false);
    expect(
      checkRoleGrant({ actor: admin, targetUserId: "x", targetTenantId: null, role: "driver" }).ok,
    ).toBe(true);
    expect(
      checkRoleGrant({ actor: admin, targetUserId: "x", targetTenantId: "t1", role: "accountant" })
        .ok,
    ).toBe(true);
  });
  test("cannot disable oneself or the system owner", () => {
    expect(
      checkUserAction({
        actor: admin,
        targetUserId: "u1",
        targetTenantId: "t1",
        targetIsSystemOwner: false,
      }).ok,
    ).toBe(false);
    expect(
      checkUserAction({
        actor: admin,
        targetUserId: "u0",
        targetTenantId: null,
        targetIsSystemOwner: true,
      }).ok,
    ).toBe(false);
    expect(
      checkUserAction({
        actor: admin,
        targetUserId: "u9",
        targetTenantId: "t2",
        targetIsSystemOwner: false,
      }).ok,
    ).toBe(false);
    expect(
      checkUserAction({
        actor: admin,
        targetUserId: "u9",
        targetTenantId: "t1",
        targetIsSystemOwner: false,
      }).ok,
    ).toBe(true);
  });
});
