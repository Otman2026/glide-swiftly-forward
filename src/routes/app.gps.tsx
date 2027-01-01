import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/dashboard-layout";
import { supabase } from "@/integrations/supabase/client";
import { fetchOwnTenantId } from "@/lib/company";
import { ExportBar } from "@/components/export-bar";
import { Radio, Plus, Loader2, X, Trash2, Pencil, CheckCircle2, XCircle, Settings, RefreshCw, Download } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { syncTraccarPositions, testTraccarConnection } from "@/lib/traccar.functions";
import { autoTripEnabled } from "@/lib/auto-trip";
import { normalizeTraccarBaseUrl } from "@/lib/traccar-match";

export const Route = createFileRoute("/app/gps")({
  component: GpsPage,
});


type Device = {
  id: string;
  device_serial: string;
  device_model: string | null;
  sim_number: string | null;
  vehicle_id: string | null;
  status: string;
  last_seen_at: string | null;
  last_latitude: number | null;
  last_longitude: number | null;
  notes: string | null;
  archived_at: string | null;
  traccar_device_id: string | null;
};
type Vehicle = { id: string; plate_number: string };


function GpsPage() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Device | null>(null);
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const syncFn = useServerFn(syncTraccarPositions);


  const load = async () => {
    setLoading(true);
    const [d, v] = await Promise.all([
      supabase.from("gps_devices").select("*").order("created_at", { ascending: false }),
      supabase.from("vehicles").select("id,plate_number").is("archived_at", null),
    ]);
    setDevices((d.data ?? []) as Device[]);
    setVehicles((v.data ?? []) as Vehicle[]);
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const visible = devices.filter((d) => (showArchived ? d.archived_at : !d.archived_at));

  const vehicleLabel = (id: string | null) =>
    id ? vehicles.find((v) => v.id === id)?.plate_number ?? "—" : "—";

  const toggleArchive = async (d: Device) => {
    const archive = !d.archived_at;
    const reason = archive ? window.prompt("سبب الأرشفة (اختياري):") : "";
    if (archive && reason === null) return;
    const { error } = await supabase
      .from("gps_devices")
      .update({
        archived_at: archive ? new Date().toISOString() : null,
        archived_reason: archive ? reason : null,
      } as never)
      .eq("id", d.id);
    if (error) return toast.error(error.message);
    toast.success(archive ? "تم أرشفة الجهاز" : "تم إعادة تفعيل الجهاز");
    load();
  };

  const del = async (d: Device) => {
    if (!confirm(`حذف الجهاز ${d.device_serial}؟`)) return;
    const { error } = await supabase.from("gps_devices").delete().eq("id", d.id);
    if (error) return toast.error(error.message);
    toast.success("تم الحذف");
    load();
  };

  const runSync = async () => {
    setSyncing(true);
    try {
      const r = await syncFn({ data: { autoTrip: autoTripEnabled() } });
      toast.success(`تمت المزامنة: ${r.updated} جهاز محدّث، ${r.inserted} نقطة مسار جديدة${r.skipped ? `، ${r.skipped} بلا تغيير` : ""}`);
      load();
    } catch (e: any) {
      toast.error(e?.message ?? "فشل الاتصال بـ Traccar");
    } finally {
      setSyncing(false);
    }
  };

  return (

    <>
      <PageHeader
        title="أجهزة GPS"
        subtitle="إدارة أجهزة التتبع وربطها بالمركبات"
        action={
          <div className="flex items-center gap-2">
            <ExportBar
              filename="gps-devices"
              title="أجهزة GPS"
              rows={visible}
              columns={[
                { key: "device_serial", label: "الرقم التسلسلي" },
                { key: "device_model", label: "الطراز" },
                { key: "sim_number", label: "رقم الشريحة" },
                { key: "vehicle_id", label: "المركبة", format: (r) => vehicleLabel(r.vehicle_id) },
                { key: "status", label: "الحالة" },
                { key: "last_seen_at", label: "آخر ظهور" },
              ]}
            />
            <button
              onClick={runSync}
              disabled={syncing}
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold hover:bg-secondary disabled:opacity-60"
              title="مزامنة المواقع من Traccar"
            >
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              مزامنة Traccar
            </button>
            <button
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold hover:bg-secondary"
              title="إعدادات Traccar"
            >
              <Settings className="h-4 w-4" /> إعدادات
            </button>
            <button
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-bold text-accent-foreground hover:bg-accent/90"
            >
              <Plus className="h-4 w-4" /> إضافة جهاز
            </button>
          </div>

        }
      />

      <div className="mb-4 flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          عرض المؤرشفة
        </label>
        <span className="text-xs text-muted-foreground">
          الإجمالي: {visible.length} جهاز
        </span>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-accent" />
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-border bg-card p-16 text-center">
          <Radio className="mx-auto h-10 w-10 text-muted-foreground" />
          <h3 className="mt-4 text-lg font-bold">لا توجد أجهزة GPS</h3>
          <p className="mt-1 text-sm text-muted-foreground">أضف أول جهاز تتبع لأسطولك</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead className="bg-secondary/50 text-right text-xs font-bold uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-3">الرقم التسلسلي</th>
                <th className="px-4 py-3">الطراز</th>
                <th className="px-4 py-3">SIM</th>
                <th className="px-4 py-3">المركبة</th>
                <th className="px-4 py-3">الحالة</th>
                <th className="px-4 py-3">آخر إحداثيات</th>
                <th className="px-4 py-3">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visible.map((d) => (
                <tr key={d.id} className={d.archived_at ? "opacity-60" : ""}>
                  <td className="px-4 py-3 font-mono font-semibold">{d.device_serial}</td>
                  <td className="px-4 py-3">{d.device_model ?? "—"}</td>
                  <td className="px-4 py-3">{d.sim_number ?? "—"}</td>
                  <td className="px-4 py-3">{vehicleLabel(d.vehicle_id)}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        d.status === "active"
                          ? "bg-success/15 text-success"
                          : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {d.status === "active" ? "نشط" : d.status === "maintenance" ? "صيانة" : "غير نشط"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {d.last_latitude && d.last_longitude
                      ? `${Number(d.last_latitude).toFixed(4)}, ${Number(d.last_longitude).toFixed(4)}`
                      : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <button
                        title="تعديل"
                        onClick={() => {
                          setEditing(d);
                          setOpen(true);
                        }}
                        className="rounded p-1.5 hover:bg-secondary"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        title={d.archived_at ? "إعادة تفعيل" : "أرشفة"}
                        onClick={() => toggleArchive(d)}
                        className="rounded p-1.5 hover:bg-secondary"
                      >
                        {d.archived_at ? (
                          <CheckCircle2 className="h-4 w-4 text-success" />
                        ) : (
                          <XCircle className="h-4 w-4 text-warning" />
                        )}
                      </button>
                      <button
                        title="حذف"
                        onClick={() => del(d)}
                        className="rounded p-1.5 text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <DeviceDialog
          device={editing}
          vehicles={vehicles}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            load();
          }}
        />
      )}
      {settingsOpen && (
        <TraccarSettingsDialog onClose={() => setSettingsOpen(false)} />
      )}
    </>
  );
}


function DeviceDialog({
  device,
  vehicles,
  onClose,
  onSaved,
}: {
  device: Device | null;
  vehicles: Vehicle[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    device_serial: device?.device_serial ?? "",
    device_model: device?.device_model ?? "",
    sim_number: device?.sim_number ?? "",
    vehicle_id: device?.vehicle_id ?? "",
    status: device?.status ?? "active",
    notes: device?.notes ?? "",
    traccar_device_id: device?.traccar_device_id ?? "",
  });

  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!form.device_serial.trim()) return toast.error("الرقم التسلسلي مطلوب");
    setSaving(true);
    const profile = { tenant_id: await fetchOwnTenantId() };
    if (!profile?.tenant_id) {
      setSaving(false);
      return toast.error("لا توجد شركة مرتبطة");
    }
    const payload = {
      device_serial: form.device_serial.trim(),
      device_model: form.device_model || null,
      sim_number: form.sim_number || null,
      vehicle_id: form.vehicle_id || null,
      status: form.status,
      notes: form.notes || null,
      traccar_device_id: form.traccar_device_id?.trim() || null,
    };

    const { error } = device
      ? await supabase.from("gps_devices").update(payload).eq("id", device.id)
      : await supabase
          .from("gps_devices")
          .insert({ ...payload, tenant_id: profile.tenant_id });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success(device ? "تم التحديث" : "تمت الإضافة");
    onSaved();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-border bg-card p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">{device ? "تعديل جهاز GPS" : "إضافة جهاز GPS"}</h2>
          <button onClick={onClose} className="rounded p-1 hover:bg-secondary">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="grid gap-3">
          <Field label="الرقم التسلسلي *">
            <input
              value={form.device_serial}
              onChange={(e) => setForm({ ...form, device_serial: e.target.value })}
              className="input"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="الطراز">
              <input
                value={form.device_model}
                onChange={(e) => setForm({ ...form, device_model: e.target.value })}
                className="input"
              />
            </Field>
            <Field label="رقم الشريحة (SIM)">
              <input
                value={form.sim_number}
                onChange={(e) => setForm({ ...form, sim_number: e.target.value })}
                className="input"
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="المركبة">
              <select
                value={form.vehicle_id}
                onChange={(e) => setForm({ ...form, vehicle_id: e.target.value })}
                className="input"
              >
                <option value="">— بدون —</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.plate_number}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="الحالة">
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="input"
              >
                <option value="active">نشط</option>
                <option value="inactive">غير نشط</option>
                <option value="maintenance">صيانة</option>
              </select>
            </Field>
          </div>
          <Field label="معرّف الجهاز في Traccar (uniqueId / id)">
            <input
              value={form.traccar_device_id}
              onChange={(e) => setForm({ ...form, traccar_device_id: e.target.value })}
              placeholder="مثال: 123 أو 860123456789"
              className="input"
            />
          </Field>
          <Field label="ملاحظات">
            <textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="input min-h-[70px]"
            />
          </Field>

        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-border px-4 py-2 text-sm font-semibold"
          >
            إلغاء
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-accent-foreground disabled:opacity-60"
          >
            {saving ? "جاري الحفظ..." : "حفظ"}
          </button>
        </div>
      </div>
      <style>{`.input{width:100%;border:1px solid hsl(var(--border));border-radius:.5rem;padding:.5rem .75rem;font-size:.875rem;background:hsl(var(--background))}`}</style>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-bold text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

type TraccarConfig = {
  base_url: string;
  username: string | null;
  password: string | null;
  enabled: boolean;
  last_sync_at: string | null;
};

function TraccarSettingsDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState<TraccarConfig>({
    base_url: "",
    username: "",
    password: "",
    enabled: true,
    last_sync_at: null,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [remoteDevices, setRemoteDevices] = useState<Array<{ id: number; name: string; uniqueId: string; status: string }>>([]);
  const testFn = useServerFn(testTraccarConnection);

  useEffect(() => {
    (async () => {
      const profile = { tenant_id: await fetchOwnTenantId() };
      if (!profile?.tenant_id) {
        toast.error("لا توجد شركة مرتبطة");
        onClose();
        return;
      }
      setTenantId(profile.tenant_id);
      const { data } = await supabase
        .from("traccar_configs")
        .select("base_url,username,enabled,last_sync_at")
        .eq("tenant_id", profile.tenant_id)
        .maybeSingle();
      if (data) {
        setForm({
          base_url: data.base_url ?? "",
          username: data.username ?? "",
          // Password is never fetched to the browser; empty = keep stored.
          password: "",
          enabled: data.enabled ?? true,
          last_sync_at: data.last_sync_at,
        });
      }
      setLoading(false);
    })();
  }, [onClose]);

  const save = async () => {
    if (!tenantId) { setStatus({ ok: false, text: "GPS-CFG-02: لا شركة مرتبطة بحسابك بعد — أنشئ شركتك من صفحة المركبات أولًا." }); return; }
    if (!form.base_url.trim()) { setStatus({ ok: false, text: "أدخل عنوان خادم Traccar أولًا، مثل https://demo.traccar.org" }); return; }
    setSaving(true); setStatus(null);
    const normalized = normalizeTraccarBaseUrl(form.base_url);
    const payload: { tenant_id: string; base_url: string; username: string | null; enabled: boolean; password?: string } = {
      tenant_id: tenantId,
      base_url: normalized.url,
      username: form.username || null,
      enabled: form.enabled,
    };
    if (form.password) payload.password = form.password;
    const { error } = await supabase
      .from("traccar_configs")
      .upsert(payload, { onConflict: "tenant_id" });
    if (error) {
      setSaving(false);
      const text = /row-level security|permission/i.test(error.message)
        ? "GPS-RLS-01: سياسة الحماية رفضت الحفظ — حسابك يحتاج دور مدير شركة داخل شركته. سجّل خروجًا ودخولًا ثم أعد المحاولة، وإن بقي الرفض أرسل هذا الرمز."
        : `تعذّر الحفظ: ${error.message}`;
      setStatus({ ok: false, text }); toast.error(text); return;
    }
    const { data: back } = await supabase
      .from("traccar_configs").select("base_url,username,enabled")
      .eq("tenant_id", tenantId).maybeSingle();
    setSaving(false);
    if (!back) { setStatus({ ok: false, text: "GPS-CFG-03: لم يظهر الإعداد بعد الحفظ — حدّث الصفحة وأعد المحاولة." }); return; }
    setForm((f) => ({ ...f, base_url: back.base_url, password: "" }));
    const text = `تم حفظ إعدادات Traccar فعليًا: ${back.base_url}${back.username ? ` — المستخدم ${back.username}` : " — بلا اسم مستخدم بعد"}${back.enabled ? " — الربط مفعّل" : " — الربط غير مفعّل"}${normalized.corrected ? " (صُحّح العنوان من عنوان إرسال الهاتف إلى عنوان القراءة)" : ""}. الآن اضغط «اختبار وجلب الأجهزة».`;
    setStatus({ ok: true, text }); toast.success("تم حفظ إعدادات Traccar");
  };

  const test = async () => {
    if (!form.base_url.trim()) { setStatus({ ok: false, text: "أدخل عنوان الخادم أولاً، مثل https://demo.traccar.org" }); return; }
    if (!form.username?.trim()) { setStatus({ ok: false, text: "GPS-AUTH-02: اسم مستخدم حساب Traccar فارغ، والخادم لن يعطي الأجهزة بلا حساب. أنشئ حسابًا على موقع Traccar وأدخل بريده وكلمة سره هنا داخل التطبيق فقط، ثم احفظ واجلب الأجهزة." }); return; }
    setTesting(true); setStatus(null);
    try {
      const r = await testFn({
        data: {
          base_url: form.base_url.trim(),
          username: form.username || undefined,
          password: form.password || undefined,
        },
      });
      setRemoteDevices(r.devices);
      setStatus({ ok: r.count > 0, text: r.count > 0 ? `اتصال ناجح — ${r.count} جهاز على خادم Traccar، ظاهرة في القائمة أسفل. تأكد أن معرّف جهازك بينها ثم احفظ وزامِن من التتبع الحي.` : "GPS-DEV-01: الاتصال نجح لكن لا أجهزة على خادم Traccar بحسابك بعد. ادخل موقع Traccar بنفس الحساب وأضف جهازًا بمعرّف uniqueId مطابق لجهازك هنا، ثم اجلب الأجهزة من جديد." });
      toast.success(`اتصال ناجح — ${r.count} جهاز في Traccar${r.correctedUrl ? ` (صُحّح العنوان إلى ${r.correctedUrl})` : ""}${r.count === 0 ? " — لا أجهزة على الخادم بعد: أضف جهازًا في موقع Traccar بنفس المعرّف" : ""}`);
    } catch (e: any) {
      const text = e?.message ?? "فشل الاتصال بخادم Traccar";
      setStatus({ ok: false, text }); toast.error(text);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-border bg-card p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">إعدادات Traccar</h2>
          <button onClick={onClose} className="rounded p-1 hover:bg-secondary">
            <X className="h-5 w-5" />
          </button>
        </div>
        {loading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-accent" />
          </div>
        ) : (
          <div className="grid gap-3">
            <div className="rounded-xl border border-border bg-secondary/40 p-3 text-sm text-muted-foreground">
              للفحص بالهاتف: أنشئ حسابًا على https://demo.traccar.org وأضف فيه جهازًا
              بمعرّف uniqueId مطابق لمعرّف جهازك هنا، ثم أدخل هنا العنوان
              https://demo.traccar.org وبيانات ذلك الحساب داخل التطبيق فقط.
              عنوان الإرسال في Traccar Client يبقى demo.traccar.org:5055، وهو مختلف عن عنوان القراءة هنا.
            </div>
            <Field label="عنوان خادم Traccar *">
              <input
                value={form.base_url}
                onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                placeholder="https://demo.traccar.org"
                className="input"
                dir="ltr"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="اسم المستخدم">
                <input
                  value={form.username ?? ""}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  className="input"
                  dir="ltr"
                />
              </Field>
              <Field label="كلمة السر (اتركها فارغة للإبقاء على الحالية)">
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="••••••••"
                  value={form.password ?? ""}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="input"
                  dir="ltr"
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />
              مُفعّل
            </label>
            {form.last_sync_at && (
              <div className="text-xs text-muted-foreground">
                آخر مزامنة: {new Date(form.last_sync_at).toLocaleString("ar")}
              </div>
            )}
            {remoteDevices.length > 0 && (
              <div className="max-h-48 overflow-y-auto rounded-lg border border-border p-2">
                <div className="mb-1 text-xs font-bold text-muted-foreground">أجهزة Traccar المكتشفة:</div>
                <table className="w-full text-xs">
                  <thead className="text-muted-foreground">
                    <tr><th className="text-right">ID</th><th className="text-right">الاسم</th><th className="text-right">uniqueId</th><th className="text-right">الحالة</th></tr>
                  </thead>
                  <tbody>
                    {remoteDevices.map((d) => (
                      <tr key={d.id} className="border-t border-border">
                        <td className="py-1 font-mono">{d.id}</td>
                        <td>{d.name}</td>
                        <td className="font-mono">{d.uniqueId}</td>
                        <td>{d.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="mt-1 text-[10px] text-muted-foreground">
                  استخدم قيمة ID أو uniqueId في حقل "معرّف جهاز Traccar" لكل جهاز.
                </div>
              </div>
            )}
          </div>
        )}
        {status && (
        <div className={`mt-4 rounded-xl border p-3 text-sm ${status.ok ? "border-success/40 bg-success/10" : "border-warning/40 bg-warning/10"}`}>{status.text}</div>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            onClick={test}
            disabled={testing}
            className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-secondary disabled:opacity-60"
          >
            {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            اختبار وجلب الأجهزة
          </button>
          <button
            onClick={onClose}
            className="rounded-lg border border-border px-4 py-2 text-sm font-semibold"
          >
            إغلاق
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-accent-foreground disabled:opacity-60"
          >
            {saving ? "جاري الحفظ..." : "حفظ"}
          </button>
        </div>
      </div>
    </div>
  );
}
