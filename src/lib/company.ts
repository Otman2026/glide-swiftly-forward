import { supabase } from "@/integrations/supabase/client";
import { setPrintBrand } from "@/lib/print";

export type CompanySettings = {
  id: string;
  name: string;
  slug: string | null;
  logo_url: string | null;
  stamp_url: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  tax_id: string | null;
  registration_number: string | null;
  currency: string;
  tax_rate: number;
  invoice_prefix: string;
  invoice_number_format: string;
  invoice_next_number: number;
  invoice_header: string | null;
  invoice_footer: string | null;
  bank_details: string | null;
};

/**
 * Fetch the signed-in user's own tenant id.
 * Must filter by the user's id: RLS also exposes same-tenant profiles
 * (and every profile to the system owner), so an unfiltered maybeSingle()
 * fails with "multiple rows" and inserts wrongly report "no company".
 */
export async function fetchOwnTenantId(): Promise<string | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle();
  return data?.tenant_id ?? null;
}

/** Fetch the current signed-in user's company (tenant) with all settings. */
export async function fetchCompany(): Promise<CompanySettings | null> {
  const tenantId = await fetchOwnTenantId();
  if (!tenantId) return null;
  const { data } = await supabase.from("tenants").select("*").eq("id", tenantId).maybeSingle();
  return (data as unknown as CompanySettings) ?? null;
}

/** Resolve a `tenant-assets` storage path (or full URL) to a browser URL. */
export async function resolveAssetUrl(pathOrUrl: string | null | undefined): Promise<string | null> {
  if (!pathOrUrl) return null;
  if (pathOrUrl.startsWith("http")) return pathOrUrl;
  const { data } = await supabase.storage.from("tenant-assets").createSignedUrl(pathOrUrl, 60 * 60 * 24 * 7);
  return data?.signedUrl ?? null;
}

/** Allocate the next formatted invoice number atomically via RPC. */
export async function allocateInvoiceNumber(tenantId: string): Promise<string> {
  const { data, error } = await supabase.rpc("next_invoice_number" as never, { _tenant_id: tenantId } as never);
  if (error) throw error;
  return String(data);
}

/** Format an amount with the company currency code (fallback MAD). */
export function formatMoney(value: number | string | null | undefined, currency = "MAD"): string {
  const n = Number(value ?? 0);
  return `${n.toLocaleString("fr-MA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

/** Fetch company settings and install them as the global print brand. */
export async function applyPrintBrand(): Promise<CompanySettings | null> {
  const c = await fetchCompany();
  if (!c) { setPrintBrand(null); return null; }
  const [logoUrl, stampUrl] = await Promise.all([resolveAssetUrl(c.logo_url), resolveAssetUrl(c.stamp_url)]);
  setPrintBrand({
    companyName: c.name,
    logoUrl, stampUrl,
    headerNote: c.invoice_header,
    footerNote: c.invoice_footer,
    bankDetails: c.bank_details,
    address: c.address,
    city: c.city,
    contactEmail: c.contact_email,
    contactPhone: c.contact_phone,
    taxId: c.tax_id,
    registrationNumber: c.registration_number,
  });
  return c;
}

export type OwnAccountState = { tenantId: string | null; isSystemOwner: boolean };

/** Own tenant + whether the signed-in user is the system owner. */
export async function fetchOwnAccountState(): Promise<OwnAccountState> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { tenantId: null, isSystemOwner: false };
  const [{ data: profile }, { data: sys }] = await Promise.all([
    supabase.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle(),
    supabase.rpc("is_system_owner", { _user_id: user.id }),
  ]);
  return { tenantId: profile?.tenant_id ?? null, isSystemOwner: !!sys };
}

/**
 * The seeded system owner has no tenant, and every insert policy requires
 * tenant_id = get_user_tenant(uid), so the owner could not save anything.
 * Create the owner's own company (name entered by the owner, no fake data)
 * and link the profile to it. RLS already allows the system owner to insert
 * tenants and update their own profile; no schema change needed.
 */
export async function createAndLinkOwnCompany(name: string): Promise<string> {
  const clean = name.trim();
  if (!clean) throw new Error("اكتب اسم شركتك ثم اضغط إنشاء وربط");
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("AUTH-01");
  const existing = await fetchOwnTenantId();
  if (existing) return existing;
  const slugBase = clean.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "company";
  const slug = `${slugBase}-${user.id.slice(0, 8)}`;
  const { data: tenant, error: tenantError } = await supabase
    .from("tenants")
    .insert({ name: clean, slug, status: "active", contact_email: user.email ?? null })
    .select("id")
    .single();
  if (tenantError) throw tenantError;
  const { error: profileError } = await supabase
    .from("profiles")
    .update({ tenant_id: tenant.id })
    .eq("id", user.id);
  if (profileError) throw profileError;
  // Company-admin role inside own company (system_owner stays untouched).
  await supabase.from("user_roles").insert({ user_id: user.id, tenant_id: tenant.id, role: "company_admin" });
  return tenant.id;
}
