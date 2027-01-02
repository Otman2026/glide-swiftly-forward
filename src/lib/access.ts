// Access, subscription gate and role-granting rules — SAIFO TRANSPORT ERP v3.
// Pure decisions, shared by the UI gate and the existing server functions so
// both enforce the same rule. The database-level enforcement (RLS/triggers
// for subscription expiry and cross-tenant moves) stays a documented
// proposed migration until a restorable backup exists; see
// supabase/migrations/20261231210000_payments_treasury_suppliers_proposed.sql.

export type SubscriptionRow = {
  plan?: string | null;
  status?: string | null; // active | trial | expired | canceled | suspended
  ends_at?: string | null;
  created_at?: string | null;
} | null;

export type LicenseRow = {
  activated_at?: string | null;
  expires_at?: string | null;
  revoked_at?: string | null;
} | null;

export type AccessReason =
  | "system_owner"
  | "subscription_active"
  | "trial_active"
  | "trial_requires_activation"
  | "license_active"
  | "no_tenant"
  | "subscription_expired"
  | "no_active_subscription";

export type AccessDecision = {
  allowed: boolean;
  reason: AccessReason;
  /** Arabic message shown when blocked; empty when allowed. */
  message: string;
};

const ACTIVE_STATUSES = new Set(["active", "trial"]);

/** v15 cutoff: trials created before this instant are grandfathered until
 * their existing end date so no live account is locked suddenly. A trial
 * created from v15 onward never opens the app by itself: use requires a
 * paid/active subscription or an activated code, per the owner's rule. */
export const TRIAL_GRANDFATHER_CUTOFF = "2027-01-02T12:34:26.000Z";

export function subscriptionIsActive(sub: SubscriptionRow, now = new Date()): boolean {
  if (!sub || !ACTIVE_STATUSES.has(sub.status ?? "")) return false;
  if (sub.ends_at && new Date(sub.ends_at).getTime() <= now.getTime()) return false;
  if (sub.plan === "trial") {
    if (!sub.created_at) return false;
    return new Date(sub.created_at).getTime() < new Date(TRIAL_GRANDFATHER_CUTOFF).getTime();
  }
  return true;
}

export function licenseIsActive(lic: LicenseRow, now = new Date()): boolean {
  if (!lic || !lic.activated_at || lic.revoked_at) return false;
  if (lic.expires_at && new Date(lic.expires_at).getTime() <= now.getTime()) return false;
  return true;
}

/**
 * One gate for the whole app:
 * - the system owner is never locked out;
 * - an active paid subscription, a grandfathered pre-v15 trial, 
 *   or an activated, unrevoked, unexpired license allows use;
 * - otherwise use is blocked with an Arabic message and a subscription /
 *   activation path. Data is never deleted by this gate.
 */
export function evaluateAccess(input: {
  isSystemOwner: boolean;
  tenantId: string | null | undefined;
  subscription: SubscriptionRow;
  license: LicenseRow;
  now?: Date;
}): AccessDecision {
  const now = input.now ?? new Date();
  if (input.isSystemOwner) return { allowed: true, reason: "system_owner", message: "" };
  if (!input.tenantId) {
    return {
      allowed: false,
      reason: "no_tenant",
      message:
        "حسابك غير مرتبط بشركة بعد. اطلب من مدير شركتك إسناد دور لك داخل شركته، أو أنشئ حساب شركة جديدًا. بياناتك محفوظة ولم تُحذف.",
    };
  }
  if (subscriptionIsActive(input.subscription, now)) {
    return {
      allowed: true,
      reason: input.subscription?.plan === "trial" ? "trial_active" : "subscription_active",
      message: "",
    };
  }
  if (licenseIsActive(input.license, now)) {
    return { allowed: true, reason: "license_active", message: "" };
  }
  const hadSubscription = !!input.subscription;
  const isNewTrial = input.subscription?.plan === "trial";
  return {
    allowed: false,
    reason: isNewTrial ? "trial_requires_activation" : hadSubscription ? "subscription_expired" : "no_active_subscription",
    message: isNewTrial
      ? "لا توجد تجربة مجانية تفتح الاستعمال. اشترك من صفحة الاشتراكات والدفع أو أدخل رمز التفعيل الذي زوّدك به مالك النظام لاستعمال التطبيق. بياناتك محفوظة كاملة ولم تُحذف."
      : hadSubscription
      ? "انتهى اشتراك شركتك أو توقّف، فلا يمكن استعمال التطبيق حتى التجديد. بياناتك محفوظة كاملة ولم تُحذف؛ جدّد الاشتراك أو فعّل رمز تفعيل لاستئناف العمل فورًا."
      : "لا يوجد اشتراك نشط لشركتك بعد. اشترك من صفحة الاشتراكات والدفع أو أدخل رمز التفعيل الذي زوّدك به مالك النظام. بياناتك محفوظة ولم تُحذف.",
  };
}

/** Roles that may ever appear in a grant list. system_owner is never grantable. */
export const GRANTABLE_ROLES = [
  "company_admin",
  "ops_manager",
  "fleet_manager",
  "maintenance",
  "accountant",
  "receptionist",
  "driver",
] as const;
export type GrantableRole = (typeof GRANTABLE_ROLES)[number];

export function isGrantableRole(role: string): role is GrantableRole {
  return (GRANTABLE_ROLES as readonly string[]).includes(role);
}

export type Actor = {
  userId: string;
  tenantId: string | null | undefined;
  isSystemOwner: boolean;
  isCompanyAdmin: boolean; // company_admin inside actor.tenantId
};

/** Only the system owner or the company's own admin may manage its users. */
export function canManageUsers(actor: Actor): boolean {
  return actor.isSystemOwner || (actor.isCompanyAdmin && !!actor.tenantId);
}

export type GrantCheck = { ok: true } | { ok: false; error: string };

/**
 * Server and UI share this check before any role is granted:
 * - system_owner can never be granted through this path, by anyone;
 * - a company admin acts only inside their own company;
 * - a user who already belongs to another company can never be pulled in.
 */
export function checkRoleGrant(input: {
  actor: Actor;
  targetUserId: string;
  targetTenantId: string | null | undefined;
  role: string;
}): GrantCheck {
  const { actor } = input;
  if (!isGrantableRole(input.role)) {
    return {
      ok: false,
      error: "هذا الدور لا يمكن منحه من هنا. دور مالك النظام خاص بمالك التطبيق وحده.",
    };
  }
  if (!canManageUsers(actor)) {
    return { ok: false, error: "غير مصرح: مدير الشركة أو مالك النظام فقط يمكنه منح الصلاحيات." };
  }
  if (
    input.targetTenantId &&
    actor.tenantId &&
    input.targetTenantId !== actor.tenantId &&
    !actor.isSystemOwner
  ) {
    return {
      ok: false,
      error: "هذا المستخدم ينتمي لشركة أخرى، ولا يمكن نقله أو منحه دورًا في شركتك.",
    };
  }
  if (!actor.isSystemOwner && !actor.tenantId) {
    return { ok: false, error: "لا توجد شركة مرتبطة بحسابك." };
  }
  return { ok: true };
}

/** Disabling/removing guards: never oneself, never the system owner. */
export function checkUserAction(input: {
  actor: Actor;
  targetUserId: string;
  targetTenantId: string | null | undefined;
  targetIsSystemOwner: boolean;
}): GrantCheck {
  const { actor } = input;
  if (!canManageUsers(actor)) {
    return { ok: false, error: "غير مصرح: مدير الشركة أو مالك النظام فقط يمكنه إدارة المستخدمين." };
  }
  if (input.targetIsSystemOwner) {
    return { ok: false, error: "لا يمكن تعطيل مالك النظام أو تغيير صلاحياته." };
  }
  if (input.targetUserId === actor.userId) {
    return { ok: false, error: "لا يمكنك تعطيل حسابك بنفسك أو إزالة دورك." };
  }
  if (
    !actor.isSystemOwner &&
    input.targetTenantId &&
    actor.tenantId &&
    input.targetTenantId !== actor.tenantId
  ) {
    return { ok: false, error: "هذا المستخدم ينتمي لشركة أخرى." };
  }
  return { ok: true };
}
