import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/dashboard-layout";
import { supabase } from "@/integrations/supabase/client";
import { fetchOwnTenantId } from "@/lib/company";
import {
  MapPin,
  Loader2,
  Truck,
  Plus,
  X,
  Navigation,
  RefreshCw,
  CheckCircle2,
  Unlink,
  Radio,
  Settings,
} from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { syncTraccarPositions } from "@/lib/traccar.functions";
import { GPS_FRESH_MS, GPS_AUTO_SYNC_MS, secondsUntilNextSync, fixAgeLabel } from "@/lib/traccar-match";
import { autoTripEnabled, setAutoTripEnabled, isAutoTripNotes } from "@/lib/auto-trip";

export const Route = createFileRoute("/app/tracking")({
  component: TrackingPage,
});

type Trip = {
  id: string;
  trip_number: string;
  status: string;
  origin: string | null;
  destination: string | null;
  vehicle_id: string | null;
  notes: string | null;
};

type Device = {
  id: string;
  device_serial: string;
  vehicle_id: string | null;
  status: string;
  last_seen_at: string | null;
  last_latitude: number | null;
  last_longitude: number | null;
  traccar_device_id: string | null;
};

type Loc = { latitude: number; longitude: number; recorded_at: string; speed_kmh: number | null };
type Cfg = { enabled: boolean; last_sync_at: string | null } | null;

function isLive(d: Device) {
  return !!d.last_seen_at && Date.now() - new Date(d.last_seen_at).getTime() <= GPS_FRESH_MS;
}

function TrackingPage() {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [vehicles, setVehicles] = useState<Array<{ id: string; plate_number: string }>>([]);
  const [cfg, setCfg] = useState<Cfg>(null);
  const [selected, setSelected] = useState<Trip | null>(null);
  const [locations, setLocations] = useState<Loc[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [diag, setDiag] = useState<{ code: string; message: string } | null>(null);
  const [phoneTesting, setPhoneTesting] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const syncingRef = useRef(false);
  const [addOpen, setAddOpen] = useState(false);
  const [autoTrip, setAutoTrip] = useState(true);
  useEffect(() => { setAutoTrip(autoTripEnabled()); }, []);
  const toggleAutoTrip = (on: boolean) => {
    setAutoTrip(on);
    setAutoTripEnabled(on);
    toast.success(on
      ? "الأتمتة مفعّلة: بمجرد حركة المركبة تبدأ رحلة تلقائية، وتُنهى بعد توقف 10 دقائق"
      : "أُوقفت أتمتة الرحلات — المزامنة التلقائية للموقع تبقى عاملة");
  };
  const syncFn = useServerFn(syncTraccarPositions);
  const selectedRef = useRef<Trip | null>(null);
  selectedRef.current = selected;

  const loadLocations = useCallback(async (tripId: string) => {
    const { data } = await supabase
      .from("trip_locations")
      .select("latitude,longitude,recorded_at,speed_kmh")
      .eq("trip_id", tripId)
      .order("recorded_at", { ascending: false })
      .limit(500);
    setLocations(((data ?? []) as Loc[]).slice().reverse());
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      const [t, d, v, c] = await Promise.all([
        supabase
          .from("trips")
          .select("id,trip_number,status,origin,destination,vehicle_id,notes")
          .in("status", ["planned", "in_progress", "started"])
          .order("created_at", { ascending: false }),
        supabase
          .from("gps_devices")
          .select(
            "id,device_serial,vehicle_id,status,last_seen_at,last_latitude,last_longitude,traccar_device_id",
          )
          .is("archived_at", null)
          .order("last_seen_at", { ascending: false, nullsFirst: false }),
        supabase.from("vehicles").select("id,plate_number").is("archived_at", null),
        supabase.from("traccar_configs").select("enabled,last_sync_at").maybeSingle(),
      ]);
      setTrips((t.data ?? []) as Trip[]);
      setDevices((d.data ?? []) as Device[]);
      setVehicles((v.data ?? []) as Array<{ id: string; plate_number: string }>);
      setCfg((c.data ?? null) as Cfg);
      if (selectedRef.current) loadLocations(selectedRef.current.id);
      setLoading(false);
    },
    [loadLocations],
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // One-second tick drives the countdown and the "seconds ago" labels.
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (selected) loadLocations(selected.id);
    else setLocations([]);
  }, [selected, loadLocations]);

  const runSync = useCallback(
    async (silent = false) => {
      // Never overlap: a slow server must not stack requests.
      if (syncingRef.current) return;
      syncingRef.current = true;
      setSyncing(true);
      try {
        const r = await syncFn({ data: { autoTrip: autoTripEnabled() } });
        setDiag({ code: r.code, message: r.message });
        if (r.autoStarted?.length) toast.success(`بدأت رحلة تلقائية ${r.autoStarted.join("، ")} عند حركة المركبة`);
        if (r.autoEnded?.length) toast.success(`انتهت الرحلة التلقائية ${r.autoEnded.join("، ")} بعد توقف طويل`);
        if (!silent) {
          if (r.updated > 0) toast.success(r.message);
          else toast.warning(r.message);
        }
        setLastSyncAt(Date.now());
        await loadAll(true);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "فشل الاتصال بـ Traccar";
        setDiag({ code: msg.split(":")[0], message: msg });
        if (!silent) toast.error(msg);
        setLastSyncAt(Date.now());
      } finally {
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [syncFn, loadAll],
  );

  const linkedNow = !!cfg?.enabled;
  // Automatic fast sync while this page is open and visible: pull Traccar
  // every GPS_AUTO_SYNC_MS instead of waiting for a manual press. Paused
  // when the tab/app is hidden, and fired immediately on return.
  useEffect(() => {
    if (!linkedNow) return;
    runSync(true);
    const t = setInterval(() => {
      if (!document.hidden) runSync(true);
    }, GPS_AUTO_SYNC_MS);
    const onVisible = () => {
      if (!document.hidden) runSync(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [linkedNow, runSync]);

  // Working check with no external account: this phone's own GPS writes
  // the device last position, proving map + display end to end.
  const phoneSelfTest = (d: Device) => {
    if (!navigator.geolocation) return toast.error("الموقع الجغرافي غير مدعوم في هذا الجهاز");
    setPhoneTesting(d.id);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { error } = await supabase
          .from("gps_devices")
          .update({
            last_latitude: pos.coords.latitude,
            last_longitude: pos.coords.longitude,
            last_seen_at: new Date().toISOString(),
            status: "active",
          })
          .eq("id", d.id);
        setPhoneTesting(null);
        if (error) return toast.error(`تعذّر حفظ موقع الفحص: ${error.message}`);
        toast.success("ظهر موقع هذا الهاتف على الخريطة — العرض يعمل. موقع Traccar يأتي بالمزامنة بعد إنشاء الجهاز على خادمه.");
        loadAll(true);
      },
      () => { setPhoneTesting(null); toast.error("تعذّر جلب موقع هذا الهاتف — اسمح بالموقع للمتصفح ثم أعد المحاولة"); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  const linked = !!cfg?.enabled;
  const plate = (id: string | null) =>
    vehicles.find((v) => v.id === id)?.plate_number ?? "بدون مركبة";
  const tripForVehicle = (vehicleId: string | null) =>
    vehicleId ? (trips.find((t) => t.vehicle_id === vehicleId) ?? null) : null;
  const last = locations[locations.length - 1];
  const deviceMarkers = devices
    .filter((d) => d.last_latitude != null && d.last_longitude != null)
    .map((d) => ({
      lat: Number(d.last_latitude),
      lng: Number(d.last_longitude),
      label: `${plate(d.vehicle_id)} — ${d.device_serial}`,
      time: d.last_seen_at,
      live: isLive(d),
    }));

  return (
    <>
      <PageHeader
        title="التتبع الحي (GPS)"
        subtitle="مواقع الشاحنات والرحلات في الوقت الحقيقي"
        action={
          <div className="flex items-center gap-2">
            <button
              onClick={() => runSync(false)}
              disabled={syncing}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-semibold hover:bg-secondary disabled:opacity-60"
            >
              {syncing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              مزامنة الآن
            </button>
            {selected && (
              <button
                onClick={() => setAddOpen(true)}
                className="flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-accent-foreground hover:bg-accent/90"
              >
                <Plus className="h-4 w-4" /> إضافة موقع
              </button>
            )}
          </div>
        }
      />

      {/* حالة ربط Traccar وخطوات الربط */}
      <div className="mb-4 rounded-2xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold">
            {linked ? (
              <>
                <CheckCircle2 className="h-5 w-5 text-success" /> ربط Traccar مفعّل — قسم GPS يعمل
                عند المزامنة
              </>
            ) : (
              <>
                <Unlink className="h-5 w-5 text-warning" /> ربط Traccar غير مفعّل بعد
              </>
            )}
          </div>
          <div className="text-xs text-muted-foreground">
            {syncing
              ? "جارٍ تحديث الموقع الآن…"
              : lastSyncAt
                ? `آخر تحديث: ${new Date(lastSyncAt).toLocaleTimeString("ar")} • التحديث التالي بعد ${secondsUntilNextSync(lastSyncAt, nowTick)} ثانية`
                : cfg?.last_sync_at
                  ? `آخر مزامنة: ${new Date(cfg.last_sync_at).toLocaleString("ar")}`
                  : "لم تتم أي مزامنة بعد"}
            {` • ${devices.filter(isLive).length} جهاز حي من ${devices.length}`}
            {linked && " • تحديث تلقائي كل 5 ثوانٍ أثناء فتح هذه الصفحة"}
          </div>
        </div>
        {!linked && (
          <ol className="mt-3 list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
            <li>
              افتح{" "}
              <Link to="/app/gps" className="font-semibold text-accent hover:underline">
                أجهزة GPS
              </Link>{" "}
              ثم زر «إعدادات».
            </li>
            <li>
              أدخل عنوان خادم Traccar وبياناته هناك داخل التطبيق فقط، ثم «اختبار وجلب الأجهزة»
              و«حفظ» وفعّل الربط.
            </li>
            <li>
              أضف كل جهاز واربطه بمركبة وبمعرّفه في Traccar (الرقم id أو uniqueId، كلاهما مقبول).
            </li>
            <li>ارجع هنا واضغط «مزامنة الآن» فيظهر أحدث موقع لكل مركبة بوقته.</li>
          </ol>
        )}
        {diag && (
          <div className={`mt-3 rounded-xl border p-3 text-sm ${diag.code === "GPS-OK" ? "border-success/40 bg-success/10" : "border-warning/40 bg-warning/10"}`}>
            <span className="font-mono text-xs font-bold" dir="ltr">{diag.code}</span>
            <p className="mt-1">{diag.message}</p>
          </div>
        )}
        {linked && (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 p-3">
              <div className="text-sm">
                <div className="font-bold">بدء الرحلة تلقائيًا عند الحركة</div>
                <div className="text-muted-foreground">
                  المزامنة تلقائية كل 5 ثوانٍ أثناء فتح هذه الصفحة، دون مشاركة موقع يدوية في كل
                  حركة. بمجرد حركة المركبة حركة حقيقية متتابعة تُفتح رحلة تلقائية مرتبطة بها
                  وبالجهاز، وتُنهى بعد توقف 10 دقائق. نقطة واحدة أو قفزة GPS لا تبدأ رحلة.
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={autoTrip}
                  onChange={(e) => toggleAutoTrip(e.target.checked)}
                  className="h-5 w-5 accent-emerald-600"
                />
                {autoTrip ? "مفعّلة" : "موقوفة"}
              </label>
            </div>
            <details className="rounded-xl border border-border bg-secondary/40 p-3 text-sm">
              <summary className="cursor-pointer font-bold">
                ضبط جهاز الهاتف (Traccar Client) خطوة خطوة — مرة واحدة فقط
              </summary>
              <ol className="mt-2 list-decimal space-y-1 ps-5 text-muted-foreground">
                <li>في إعدادات الهاتف ← التطبيقات ← Traccar Client ← الأذونات ← الموقع: اختر «السماح دائمًا».</li>
                <li>في Traccar Client افتح «Modifier les paramètres»: فترة الإرسال Interval ‏5 أو 10 ثوانٍ، والمسافة Distance صفرًا أو صغيرة.</li>
                <li>في إعدادات الهاتف ← التطبيقات ← Traccar Client ← البطارية: اختر «غير مقيد» حتى لا يوقف الهاتف الإرسال في الخلفية، واشحن الهاتف فالفترة القصيرة تستهلك بطارية أكثر.</li>
                <li>فعّل زر التتبع المستمر (Suivi continu) في Traccar Client واتركه مفعّلًا.</li>
                <li>بعد ذلك لا حاجة للضغط على «Envoyer la position» في كل حركة: الهاتف يرسل وحده، وهذه الصفحة تزامن وحدها، وبمجرد الحركة تبدأ الرحلة.</li>
                <li>للفحص: افتح هذه الصفحة وتحرك بالهاتف الثاني أكثر من 50 مترًا دون ضغط أي زر، فيجب أن تظهر رحلة تلقائية جديدة.</li>
              </ol>
            </details>
          </div>
        )}
        {devices.length > 0 && deviceMarkers.length === 0 && (
          <ol className="mt-3 list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
            <li>إرسال الهاتف إلى demo.traccar.org:5055 لا يكفي وحده: يلزم حساب على موقع Traccar وجهاز مسجل فيه بنفس المعرّف.</li>
            <li>ادخل https://demo.traccar.org وأنشئ حسابًا، ثم أضف جهازًا بمعرّف uniqueId مطابق لمعرّف جهازك هنا.</li>
            <li>في أجهزة GPS ← إعدادات: العنوان https://demo.traccar.org وبيانات حساب Traccar نفسه داخل التطبيق فقط، اختبار ثم حفظ وتفعيل.</li>
            <li>من الهاتف الثاني أرسل الموقع، ثم هنا «مزامنة الآن». أو افحص العرض فورًا بزر «فحص بموقع هذا الهاتف» على بطاقة الجهاز.</li>
          </ol>
        )}
        {linked && devices.length === 0 && (
          <p className="mt-2 text-sm text-muted-foreground">
            الربط مفعّل لكن لا أجهزة مسجلة بعد — أضف جهازًا من{" "}
            <Link to="/app/gps" className="font-semibold text-accent hover:underline">
              أجهزة GPS
            </Link>{" "}
            واربطه بمركبة، ثم زامِن هنا.
          </p>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <div className="space-y-4">
            {/* الأجهزة وآخر موقع — تظهر حتى بلا رحلة نشطة */}
            <div>
              <div className="mb-2 flex items-center gap-2 text-sm font-bold">
                <Radio className="h-4 w-4 text-accent" /> الأجهزة وآخر موقع
              </div>
              {devices.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card p-4 text-sm text-muted-foreground">
                  لا أجهزة GPS مسجلة.{" "}
                  <Link to="/app/gps" className="font-semibold text-accent hover:underline">
                    إضافة جهاز وربطه بمركبة
                  </Link>
                </div>
              ) : (
                <div className="space-y-2">
                  {devices.map((d) => {
                    const trip = tripForVehicle(d.vehicle_id);
                    return (
                      <button
                        key={d.id}
                        onClick={() => trip && setSelected(trip)}
                        className={`w-full rounded-xl border p-3 text-right transition ${
                          trip && selected?.id === trip.id
                            ? "border-accent bg-accent/10"
                            : "border-border bg-card hover:bg-secondary/50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-bold">{plate(d.vehicle_id)}</div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              isLive(d)
                                ? "bg-success/15 text-success"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {isLive(d)
                              ? "حي الآن"
                              : d.last_seen_at
                                ? "آخر موقع قديم"
                                : "لا موقع بعد"}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {d.device_serial}
                          {d.traccar_device_id
                            ? ` • Traccar: ${d.traccar_device_id}`
                            : " • غير مربوط بـ Traccar"}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground" dir="ltr">
                          {d.last_latitude != null && d.last_longitude != null
                            ? `${Number(d.last_latitude).toFixed(5)}, ${Number(d.last_longitude).toFixed(5)}`
                            : "—"}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {d.last_seen_at
                            ? `آخر موقع: ${fixAgeLabel(d.last_seen_at, nowTick)} (${new Date(d.last_seen_at).toLocaleTimeString("ar")})`
                            : "زامِن بعد الربط ليظهر الموقع"}
                          {trip ? ` • رحلة ${trip.trip_number}${isAutoTripNotes(trip.notes) ? " (تلقائية)" : ""}` : " • بلا رحلة نشطة"}
                        </div>
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => { e.stopPropagation(); phoneSelfTest(d); }}
                          className="mt-2 inline-flex items-center gap-1 rounded-lg border border-accent bg-accent/10 px-2 py-1 text-xs font-semibold text-accent"
                        >
                          <MapPin className="h-3 w-3" />
                          {phoneTesting === d.id ? "جارٍ جلب الموقع..." : "فحص بموقع هذا الهاتف"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* الرحلات النشطة */}
            <div>
              <div className="mb-2 flex items-center gap-2 text-sm font-bold">
                <Truck className="h-4 w-4 text-accent" /> الرحلات النشطة
              </div>
              {trips.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card p-4 text-sm text-muted-foreground">
                  لا رحلات نشطة الآن — آخر مواقع المركبات ظاهرة أعلاه وعلى الخريطة. بمجرد حركة مركبة مربوطة بجهاز GPS ستبدأ رحلتها تلقائيًا إن كانت الأتمتة مفعّلة، أو ابدأ رحلة من صفحة الرحلات.
                </div>
              ) : (
                <div className="space-y-2">
                  {trips.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setSelected(t)}
                      className={`w-full rounded-xl border p-3 text-right transition ${
                        selected?.id === t.id
                          ? "border-accent bg-accent/10"
                          : "border-border bg-card hover:bg-secondary/50"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="font-bold">{t.trip_number}</div>
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                          {t.status}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {t.origin} → {t.destination}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold">
                  {selected ? `مسار رحلة ${selected.trip_number}` : "أحدث مواقع المركبات"}
                </div>
                <div className="text-xs text-muted-foreground">
                  {selected
                    ? `${locations.length} نقطة مسجلة${last ? ` • آخر تحديث: ${new Date(last.recorded_at).toLocaleTimeString("ar")}` : ""}${last?.speed_kmh != null ? ` • ${last.speed_kmh} كم/س` : ""}`
                    : deviceMarkers.length
                      ? `${deviceMarkers.length} مركبة لها موقع — اختر رحلة أو جهازًا برحلة لعرض المسار`
                      : "لا مواقع بعد — اربط Traccar ثم اضغط «مزامنة الآن»"}
                </div>
              </div>
              <div className="flex items-center gap-3">
                {selected && (
                  <button
                    onClick={() => setSelected(null)}
                    className="text-xs font-semibold text-muted-foreground hover:underline"
                  >
                    عرض كل المركبات
                  </button>
                )}
                {last && (
                  <a
                    href={`https://www.openstreetmap.org/?mlat=${last.latitude}&mlon=${last.longitude}#map=14/${last.latitude}/${last.longitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 text-xs font-semibold text-accent hover:underline"
                  >
                    <Navigation className="h-3 w-3" /> فتح في الخريطة
                  </a>
                )}
                <Link
                  to="/app/gps"
                  className="flex items-center gap-1 text-xs font-semibold text-accent hover:underline"
                >
                  <Settings className="h-3 w-3" /> أجهزة GPS وإعدادات الربط
                </Link>
              </div>
            </div>
            <TripMap
              locations={selected ? locations : []}
              markers={selected ? [] : deviceMarkers}
            />
          </div>
        </div>
      )}

      {addOpen && selected && (
        <AddLocationDialog
          trip={selected}
          onClose={() => setAddOpen(false)}
          onSaved={() => {
            setAddOpen(false);
            loadLocations(selected.id);
          }}
        />
      )}
    </>
  );
}

type MarkerPoint = { lat: number; lng: number; label: string; time: string | null; live: boolean };

function TripMap({ locations, markers }: { locations: Loc[]; markers: MarkerPoint[] }) {
  const [Comp, setComp] = useState<typeof import("react-leaflet") | null>(null);

  useEffect(() => {
    (async () => {
      const L = await import("leaflet");
      await import("leaflet/dist/leaflet.css");
      const rl = await import("react-leaflet");
      delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
        iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
        shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
      });
      setComp(rl);
    })();
  }, []);

  if (!Comp)
    return (
      <div className="flex h-96 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-accent" />
      </div>
    );

  const { MapContainer, TileLayer, Marker, Polyline, Popup, useMap } = Comp;
  const latest = locations[locations.length - 1];
  const newestMarker = markers[0];
  const center: [number, number] = latest
    ? [latest.latitude, latest.longitude]
    : newestMarker
      ? [newestMarker.lat, newestMarker.lng]
      : [31.6295, -7.9811]; // Marrakech default
  const path = locations.map((l) => [l.latitude, l.longitude]) as [number, number][];

  // The map follows the newest fix instead of staying where it opened.
  function FollowLatest({ to }: { to: [number, number] }) {
    const map = useMap();
    const key = `${to[0]},${to[1]}`;
    const prev = useRef("");
    useEffect(() => {
      if (prev.current && prev.current !== key) map.flyTo(to, Math.max(map.getZoom(), 13));
      prev.current = key;
    }, [key, map, to]);
    return null;
  }

  return (
    <div className="h-96 overflow-hidden rounded-xl" dir="ltr">
      <MapContainer
        center={center}
        zoom={latest || newestMarker ? 13 : 6}
        style={{ height: "100%", width: "100%" }}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FollowLatest to={center} />
        {path.length > 1 && <Polyline positions={path} color="#3b82f6" weight={4} />}
        {latest && (
          <Marker position={center}>
            <Popup>
              آخر موقع
              <br />
              {new Date(latest.recorded_at).toLocaleString("ar")}
            </Popup>
          </Marker>
        )}
        {markers.map((m, i) => (
          <Marker key={i} position={[m.lat, m.lng]}>
            <Popup>
              {m.label}
              <br />
              {m.live ? "حي الآن" : "آخر موقع"}
              {m.time ? ` — ${new Date(m.time).toLocaleString("ar")}` : ""}
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}

function AddLocationDialog({
  trip,
  onClose,
  onSaved,
}: {
  trip: Trip;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [speed, setSpeed] = useState("");
  const [saving, setSaving] = useState(false);

  const useCurrent = () => {
    if (!navigator.geolocation) return toast.error("الموقع الجغرافي غير مدعوم");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
        if (pos.coords.speed != null) setSpeed((pos.coords.speed * 3.6).toFixed(1));
      },
      () => toast.error("تعذّر جلب الموقع"),
    );
  };

  const submit = async () => {
    if (!lat || !lng) return toast.error("أدخل الإحداثيات");
    setSaving(true);
    const profile = { tenant_id: await fetchOwnTenantId() };
    if (!profile?.tenant_id) {
      toast.error("لا توجد شركة");
      setSaving(false);
      return;
    }
    const { error } = await supabase.from("trip_locations").insert({
      trip_id: trip.id,
      tenant_id: profile.tenant_id,
      latitude: Number(lat),
      longitude: Number(lng),
      speed_kmh: speed ? Number(speed) : null,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("تم تسجيل الموقع");
    onSaved();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-background p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">إضافة موقع GPS — {trip.trip_number}</h2>
          <button onClick={onClose}>
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="space-y-3">
          <button
            onClick={useCurrent}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-accent bg-accent/10 py-2 text-sm font-semibold text-accent"
          >
            <MapPin className="h-4 w-4" /> استخدام موقعي الحالي
          </button>
          <div className="grid grid-cols-2 gap-2">
            <input
              placeholder="Latitude"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              className="h-10 rounded-lg border border-border bg-background px-3 text-sm"
            />
            <input
              placeholder="Longitude"
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              className="h-10 rounded-lg border border-border bg-background px-3 text-sm"
            />
          </div>
          <input
            placeholder="السرعة (كم/س) — اختياري"
            value={speed}
            onChange={(e) => setSpeed(e.target.value)}
            className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
          />
          <button
            onClick={submit}
            disabled={saving}
            className="w-full rounded-lg bg-primary py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
          >
            {saving ? "جارٍ الحفظ..." : "حفظ"}
          </button>
        </div>
      </div>
    </div>
  );
}
