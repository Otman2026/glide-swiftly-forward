// Permission matrix model — SAIFO TRANSPORT ERP v6.
// The system owner controls the matrix for every account according to its
// plan/subscription. A company admin may only tighten inside their own
// company and never above the plan ceiling. Staff created inside an account
// can never exceed that account's role, plan, or company. system_owner is
// never in the matrix and never grantable. Database-level (RLS) enforcement
// of the matrix stays a proposed migration behind a restorable backup.

export type Level = "none" | "read" | "write" | "full";
export const LEVEL_RANK: Record<Level, number> = { none: 0, read: 1, write: 2, full: 3 };
export const LEVEL_LABEL: Record<Level, string> = {
  none: "بدون",
  read: "عرض",
  write: "إضافة وتعديل",
  full: "كامل (حذف وطباعة)",
};

export const GRANTABLE_ROLE_KEYS = [
  "company_admin",
  "ops_manager",
  "fleet_manager",
  "maintenance",
  "accountant",
  "receptionist",
  "driver",
] as const;
export type GrantableRoleKey = (typeof GRANTABLE_ROLE_KEYS)[number];

export type ModuleDef = {
  module: string;
  routes: string[];
  defaults: Partial<Record<GrantableRoleKey, Level>>;
};

export const MODULES: ModuleDef[] = [
  {
    module: "المستخدمون والأدوار",
    routes: ["/app/users", "/app/roles", "/app/audit", "/app/archive"],
    defaults: { company_admin: "full" },
  },
  {
    module: "الفوترة والاشتراك",
    routes: ["/app/billing", "/app/license"],
    defaults: { company_admin: "full", accountant: "read" },
  },
  {
    module: "العملاء (CRM)",
    routes: ["/app/customers"],
    defaults: {
      company_admin: "full",
      ops_manager: "write",
      receptionist: "write",
      accountant: "read",
    },
  },
  {
    module: "العقود",
    routes: ["/app/contracts"],
    defaults: { company_admin: "full", ops_manager: "write", accountant: "read" },
  },
  {
    module: "أوامر النقل",
    routes: ["/app/orders", "/app/pipeline"],
    defaults: {
      company_admin: "full",
      ops_manager: "full",
      receptionist: "write",
      accountant: "read",
    },
  },
  {
    module: "الشحنات",
    routes: ["/app/shipments"],
    defaults: {
      company_admin: "full",
      ops_manager: "full",
      fleet_manager: "write",
      accountant: "read",
    },
  },
  {
    module: "الرحلات",
    routes: ["/app/trips"],
    defaults: {
      company_admin: "full",
      ops_manager: "full",
      fleet_manager: "write",
      driver: "read",
    },
  },
  {
    module: "تتبع GPS",
    routes: ["/app/tracking", "/app/gps"],
    defaults: { company_admin: "read", ops_manager: "read", fleet_manager: "read" },
  },
  {
    module: "المركبات",
    routes: ["/app/vehicles"],
    defaults: { company_admin: "full", fleet_manager: "full", maintenance: "read" },
  },
  {
    module: "السائقون",
    routes: ["/app/drivers", "/app/hr"],
    defaults: { company_admin: "full", fleet_manager: "full", ops_manager: "read" },
  },
  {
    module: "الوقود",
    routes: ["/app/fuel"],
    defaults: {
      company_admin: "full",
      fleet_manager: "write",
      maintenance: "write",
      accountant: "read",
    },
  },
  {
    module: "الصيانة",
    routes: ["/app/maintenance"],
    defaults: {
      company_admin: "full",
      maintenance: "full",
      fleet_manager: "read",
      accountant: "read",
    },
  },
  {
    module: "الحوادث والمخالفات",
    routes: ["/app/accidents", "/app/violations"],
    defaults: { company_admin: "full", fleet_manager: "write", ops_manager: "read" },
  },
  {
    module: "المستودعات والمخزون",
    routes: ["/app/warehouses", "/app/inventory"],
    defaults: { company_admin: "full", ops_manager: "write", accountant: "read" },
  },
  {
    module: "الوثائق",
    routes: ["/app/documents"],
    defaults: {
      company_admin: "full",
      ops_manager: "write",
      fleet_manager: "write",
      accountant: "read",
      driver: "read",
    },
  },
  {
    module: "الفواتير والمالية",
    routes: ["/app/invoices", "/app/finance", "/app/cost-centers"],
    defaults: { company_admin: "full", accountant: "full", ops_manager: "read" },
  },
  {
    module: "التقارير و KPI",
    routes: ["/app/kpi", "/app/reports", "/app/insights"],
    defaults: {
      company_admin: "full",
      ops_manager: "read",
      fleet_manager: "read",
      accountant: "read",
    },
  },
];

/** Routes every signed-in user keeps regardless of matrix (own account). */
export const ALWAYS_ALLOWED_ROUTES = ["/app", "/app/settings", "/app/notifications", "/app/help"];

/**
 * Plan ceilings set by the system owner: the highest level any role in a
 * company on that plan may reach per module. Trial/Starter keep GPS and
 * smart analytics read-only/none per the published plan features;
 * Professional unlocks live tracking; Enterprise is uncapped.
 */
export function planCeiling(plan: string | null | undefined, module: string): Level {
  switch (plan) {
    case "enterprise":
    case "professional":
      return "full";
    case "starter":
      if (module === "تتبع GPS") return "read";
      if (module === "التقارير و KPI") return "read";
      return "full";
    case "trial":
    default:
      if (module === "تتبع GPS") return "read";
      if (module === "التقارير و KPI") return "read";
      if (module === "الفوترة والاشتراك") return "read";
      return "write";
  }
}

export function clampToPlan(plan: string | null | undefined, module: string, level: Level): Level {
  const ceiling = planCeiling(plan, module);
  return LEVEL_RANK[level] <= LEVEL_RANK[ceiling] ? level : ceiling;
}

export type MatrixOverride = { role: string; module: string; level: Level };

/** Effective level for one role/module: override or default, capped by plan. */
export function effectiveLevel(input: {
  plan: string | null | undefined;
  module: string;
  role: string;
  overrides: MatrixOverride[];
}): Level {
  if (input.role === "system_owner") return "full";
  const def = MODULES.find((m) => m.module === input.module);
  const override = input.overrides.find((o) => o.module === input.module && o.role === input.role);
  const base = override?.level ?? def?.defaults[input.role as GrantableRoleKey] ?? "none";
  return clampToPlan(input.plan, input.module, base);
}

/** Highest effective level across the user's roles in their own company. */
export function userModuleLevel(input: {
  plan: string | null | undefined;
  module: string;
  roles: string[];
  overrides: MatrixOverride[];
  isSystemOwner: boolean;
}): Level {
  if (input.isSystemOwner) return "full";
  let best: Level = "none";
  for (const role of input.roles) {
    const lvl = effectiveLevel({
      plan: input.plan,
      module: input.module,
      role,
      overrides: input.overrides,
    });
    if (LEVEL_RANK[lvl] > LEVEL_RANK[best]) best = lvl;
  }
  return best;
}

export function moduleForRoute(route: string): string | null {
  if (ALWAYS_ALLOWED_ROUTES.includes(route)) return null;
  // Longest-prefix match so sub-routes (e.g. /app/customers/$id) inherit
  // their section module instead of escaping the matrix.
  let best: { module: string; len: number } | null = null;
  for (const m of MODULES) {
    for (const r of m.routes) {
      if ((route === r || route.startsWith(`${r}/`)) && (!best || r.length > best.len)) {
        best = { module: m.module, len: r.length };
      }
    }
  }
  return best?.module ?? null;
}

/** Nav/route visibility: owner and company admin see all; others by matrix. */
export function canSeeRoute(input: {
  route: string;
  plan: string | null | undefined;
  roles: string[];
  overrides: MatrixOverride[];
  isSystemOwner: boolean;
}): boolean {
  if (input.isSystemOwner) return true;
  if (input.route === "/app/system-owner") return false;
  const module = moduleForRoute(input.route);
  if (!module) return true;
  if (input.roles.includes("company_admin")) return true;
  return LEVEL_RANK[userModuleLevel({ ...input, module })] >= LEVEL_RANK.read;
}
