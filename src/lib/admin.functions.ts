import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  checkRoleGrant,
  checkUserAction,
  evaluateAccess,
  isGrantableRole,
  type Actor,
} from "@/lib/access";

// Server-side user/role management (v3 privacy slice).
// Every grant/disable/link goes through these functions, which verify on the
// server: caller is system owner or the company's own admin, the target is
// inside that same company (never pulled from another company), the
// system_owner role is never grantable, and plan staff limits + subscription
// state are respected. Direct client writes to user_roles/profiles from the
// users page were removed; RLS remains the second line of defence and the
// proposed migration adds trigger-level guards after a restorable backup.

type DbClient = import("@supabase/supabase-js").SupabaseClient<
  import("@/integrations/supabase/types").Database
>;
type Ctx = { supabase: DbClient; userId: string };

async function resolveActor(context: Ctx): Promise<Actor> {
  const { supabase, userId } = context;
  const [{ data: profile }, { data: roles }, { data: sys }] = await Promise.all([
    supabase.from("profiles").select("tenant_id").eq("id", userId).maybeSingle(),
    supabase.from("user_roles").select("role,tenant_id").eq("user_id", userId),
    supabase.rpc("is_system_owner", { _user_id: userId }),
  ]);
  const tenantId = profile?.tenant_id ?? null;
  return {
    userId,
    tenantId,
    isSystemOwner: !!sys,
    isCompanyAdmin: (roles ?? []).some(
      (r) => r.tenant_id === tenantId && r.role === "company_admin",
    ),
  };
}

function resolveTenant(actor: Actor, requested?: string | null): string {
  if (actor.isSystemOwner) {
    const tid = requested ?? actor.tenantId;
    if (!tid) throw new Error("حدّد الشركة أولاً");
    return tid;
  }
  if (!actor.tenantId) throw new Error("لا توجد شركة مرتبطة بحسابك");
  if (requested && requested !== actor.tenantId) {
    throw new Error("لا يمكنك إدارة مستخدمين خارج شركتك");
  }
  return actor.tenantId;
}

async function targetIsSystemOwner(admin: DbClient, targetUserId: string): Promise<boolean> {
  const { data } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", targetUserId)
    .eq("role", "system_owner")
    .maybeSingle();
  return !!data;
}

/** Refuse staff additions when the subscription/license is not active or the plan is full. */
async function checkStaffCapacity(admin: DbClient, tenantId: string, actor: Actor) {
  if (actor.isSystemOwner) return;
  const nowIso = new Date().toISOString();
  const [{ data: sub }, { data: lic }] = await Promise.all([
    admin
      .from("subscriptions")
      .select("plan,status,ends_at,max_users")
      .eq("tenant_id", tenantId)
      .order("ends_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("license_keys")
      .select("activated_at,expires_at,revoked_at,max_users")
      .eq("tenant_id", tenantId)
      .is("revoked_at", null)
      .not("activated_at", "is", null)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .limit(1)
      .maybeSingle(),
  ]);
  // No subscription row recorded yet (e.g. owner-provisioned company) is not
  // treated as expired; a recorded expired/suspended one blocks additions.
  if (sub || lic) {
    const decision = evaluateAccess({
      isSystemOwner: false,
      tenantId,
      subscription: sub ?? null,
      license: lic ?? null,
    });
    if (!decision.allowed) {
      throw new Error(
        "لا يمكن إضافة مستخدمين الآن: الاشتراك غير نشط. جدّد الاشتراك أو فعّل رمز التفعيل أولاً؛ بياناتك محفوظة.",
      );
    }
  }
  const maxUsers = sub?.max_users ?? lic?.max_users ?? null;
  if (maxUsers != null) {
    const { count } = await admin
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("disabled_at", null);
    if ((count ?? 0) >= maxUsers) {
      throw new Error(
        `بلغت حد باقتك (${maxUsers} مستخدم نشط). عطّل مستخدمًا أو رقِّ الباقة لإضافة مستخدم جديد.`,
      );
    }
  }
}

export const assignTenantRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { email: string; role: string; tenantId?: string | null }) => d)
  .handler(async ({ data, context }) => {
    const actor = await resolveActor(context as Ctx);
    const tenantId = resolveTenant(actor, data.tenantId);
    if (!isGrantableRole(data.role)) {
      throw new Error("هذا الدور لا يمكن منحه من هنا. دور مالك النظام خاص بمالك التطبيق وحده.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as DbClient;
    const { data: target } = await admin
      .from("profiles")
      .select("id,tenant_id,disabled_at")
      .ilike("email", data.email.trim())
      .maybeSingle();
    if (!target) {
      throw new Error("لم يتم العثور على مستخدم بهذا البريد. يجب أن ينشئ حسابًا أولاً.");
    }
    const check = checkRoleGrant({
      actor: { ...actor, tenantId },
      targetUserId: target.id,
      targetTenantId: target.tenant_id,
      role: data.role,
    });
    if (!check.ok) throw new Error(check.error);
    if (await targetIsSystemOwner(admin, target.id)) {
      throw new Error("لا يمكن تغيير صلاحيات مالك النظام.");
    }
    const isNewMember = target.tenant_id !== tenantId;
    if (isNewMember) await checkStaffCapacity(admin, tenantId, actor);

    const { data: existing } = await admin
      .from("user_roles")
      .select("id")
      .eq("user_id", target.id)
      .eq("tenant_id", tenantId)
      .eq("role", data.role)
      .maybeSingle();
    if (!existing) {
      const { error } = await admin.from("user_roles").insert({
        user_id: target.id,
        tenant_id: tenantId,
        role: data.role,
      });
      if (error) throw new Error(error.message);
    }
    if (isNewMember) {
      const { error } = await admin
        .from("profiles")
        .update({ tenant_id: tenantId })
        .eq("id", target.id);
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

export const removeTenantRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { targetUserId: string; role: string; tenantId?: string | null }) => d)
  .handler(async ({ data, context }) => {
    const actor = await resolveActor(context as Ctx);
    const tenantId = resolveTenant(actor, data.tenantId);
    if (!isGrantableRole(data.role)) {
      throw new Error("دور مالك النظام لا يمكن إزالته من هنا.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as DbClient;
    const { data: target } = await admin
      .from("profiles")
      .select("id,tenant_id")
      .eq("id", data.targetUserId)
      .maybeSingle();
    if (!target) throw new Error("المستخدم غير موجود");
    const check = checkUserAction({
      actor: { ...actor, tenantId },
      targetUserId: target.id,
      targetTenantId: target.tenant_id,
      targetIsSystemOwner: await targetIsSystemOwner(admin, target.id),
    });
    if (!check.ok) throw new Error(check.error);
    const { error } = await admin
      .from("user_roles")
      .delete()
      .eq("user_id", target.id)
      .eq("tenant_id", tenantId)
      .eq("role", data.role);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setUserDisabled = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      targetUserId: string;
      disabled: boolean;
      reason?: string | null;
      tenantId?: string | null;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    const actor = await resolveActor(context as Ctx);
    const tenantId = resolveTenant(actor, data.tenantId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as DbClient;
    const { data: target } = await admin
      .from("profiles")
      .select("id,tenant_id")
      .eq("id", data.targetUserId)
      .maybeSingle();
    if (!target) throw new Error("المستخدم غير موجود");
    const check = checkUserAction({
      actor: { ...actor, tenantId },
      targetUserId: target.id,
      targetTenantId: target.tenant_id,
      targetIsSystemOwner: await targetIsSystemOwner(admin, target.id),
    });
    if (!check.ok) throw new Error(check.error);
    const { error } = await admin
      .from("profiles")
      .update({
        disabled_at: data.disabled ? new Date().toISOString() : null,
        disabled_reason: data.disabled ? data.reason || null : null,
      })
      .eq("id", target.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const linkUserParty = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      targetUserId: string;
      customerId?: string | null;
      driverId?: string | null;
      tenantId?: string | null;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    const actor = await resolveActor(context as Ctx);
    const tenantId = resolveTenant(actor, data.tenantId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as DbClient;
    const { data: target } = await admin
      .from("profiles")
      .select("id,tenant_id")
      .eq("id", data.targetUserId)
      .maybeSingle();
    if (!target) throw new Error("المستخدم غير موجود");
    const check = checkUserAction({
      actor: { ...actor, tenantId },
      targetUserId: target.id,
      targetTenantId: target.tenant_id,
      targetIsSystemOwner: await targetIsSystemOwner(admin, target.id),
    });
    if (!check.ok) throw new Error(check.error);
    if (data.customerId) {
      const { data: c } = await admin
        .from("customers")
        .select("id,tenant_id")
        .eq("id", data.customerId)
        .maybeSingle();
      if (!c || c.tenant_id !== tenantId) throw new Error("العميل لا ينتمي لشركتك");
    }
    if (data.driverId) {
      const { data: dr } = await admin
        .from("drivers")
        .select("id,tenant_id")
        .eq("id", data.driverId)
        .maybeSingle();
      if (!dr || dr.tenant_id !== tenantId) throw new Error("السائق لا ينتمي لشركتك");
    }
    const { error } = await admin
      .from("profiles")
      .update({
        customer_id: data.customerId || null,
        driver_id: data.driverId || null,
      })
      .eq("id", target.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Send password recovery email to a user in the same tenant (or any, for system owner)
export const sendPasswordReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { targetUserId: string }) => data)
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const actor = await resolveActor(context as Ctx);
    if (!actor.isSystemOwner && !actor.isCompanyAdmin) throw new Error("غير مصرح");
    if (!actor.isSystemOwner && !actor.tenantId) throw new Error("لا توجد شركة");

    const { data: target } = await supabase
      .from("profiles")
      .select("id,email,tenant_id")
      .eq("id", data.targetUserId)
      .maybeSingle();
    if (!target || (!actor.isSystemOwner && target.tenant_id !== actor.tenantId))
      throw new Error("المستخدم غير موجود في شركتك");
    if (!target.email) throw new Error("لا يوجد بريد للمستخدم");
    void userId;

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Actually send the recovery email; generateLink alone sends nothing.
    const { error } = await supabaseAdmin.auth.resetPasswordForEmail(target.email);
    if (error) throw new Error(error.message);

    return { ok: true, email: target.email };
  });

// Manually trigger expiry-notification scan for this tenant
export const runExpiryScan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("generate_expiry_notifications");
    if (error) throw new Error(error.message);
    return { created: (data as number) ?? 0 };
  });
