import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildDeviceIndex,
  matchPositionDevice,
  statusForFix,
  isNewerFix,
  traccarUrlError,
  normalizeTraccarBaseUrl,
  diagnoseSync,
  type LocalGpsDevice,
  type RemoteTraccarDevice,
} from "./traccar-match";
import {
  detectMovement,
  detectLongStop,
  routeDistanceKm,
  isAutoTripNotes,
  AUTO_TRIP_MARKER,
  type GpsPoint,
} from "./auto-trip";

type TraccarPosition = {
  deviceId: number;
  latitude: number;
  longitude: number;
  speed: number; // knots
  course: number;
  fixTime: string;
};

function authHeaders(username?: string | null, password?: string | null) {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (username) headers.Authorization = `Basic ${btoa(`${username}:${password ?? ""}`)}`;
  return headers;
}

async function traccarGet<T>(
  baseUrl: string,
  path: string,
  headers: Record<string, string>,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, { headers, signal: AbortSignal.timeout(10000) });
  } catch {
    throw new Error("تعذّر الاتصال بخادم Traccar — تحقق من العنوان والشبكة");
  }
  if (!res.ok)
    throw new Error(
      res.status === 401 || res.status === 403
        ? "GPS-AUTH-01: خادم Traccar رفض الدخول — لا حساب بهذه البيانات على هذا الخادم أو كلمة السر خاطئة. أنشئ حسابًا على موقع Traccar نفسه وأدخل بياناته هنا داخل التطبيق فقط."
        : `رفض خادم Traccar الطلب (HTTP ${res.status}) — تحقق من العنوان وبيانات الدخول`,
    );
  return (await res.json()) as T;
}

export const syncTraccarPositions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => (data ?? {}) as { autoTrip?: boolean })
  .handler(async ({ data, context }) => {
    const autoTrip = data?.autoTrip !== false;
    const { supabase, userId } = context;

    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", userId)
      .maybeSingle();
    const tenantId = profile?.tenant_id;
    if (!tenantId) throw new Error("لا توجد شركة مرتبطة بحسابك");

    const { data: cfg } = await supabase
      .from("traccar_configs")
      .select("base_url, username, password, enabled")
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!cfg || !cfg.enabled)
      throw new Error(
        "GPS-CFG-01: ربط Traccar غير مضبوط في التطبيق بعد، فلا حساب يقرأ مواقع الهاتف. " +
          "من أجهزة GPS ← إعدادات: العنوان https://demo.traccar.org واسم المستخدم وكلمة السر " +
          "لحسابك على موقع Traccar نفسه (تُدخل داخل التطبيق فقط)، ثم اختبار وحفظ وتفعيل، ثم مزامنة.",
      );
    if (!cfg.base_url) throw new Error("عنوان خادم Traccar مفقود — أدخله من أجهزة GPS ← إعدادات");
    const urlError = traccarUrlError(cfg.base_url);
    if (urlError) throw new Error(urlError);

    const baseUrl = normalizeTraccarBaseUrl(cfg.base_url).url;
    const headers = authHeaders(cfg.username, cfg.password);

    // Remote device list lets a locally typed uniqueId match positions that
    // only carry the numeric deviceId (and the reverse).
    const [remoteDevices, positions] = await Promise.all([
      traccarGet<RemoteTraccarDevice[]>(baseUrl, "/api/devices", headers),
      traccarGet<TraccarPosition[]>(baseUrl, "/api/positions", headers),
    ]);

    const { data: devices } = await supabase
      .from("gps_devices")
      .select("id, device_serial, traccar_device_id, vehicle_id, status, last_seen_at")
      .eq("tenant_id", tenantId)
      .is("archived_at", null)
      .not("traccar_device_id", "is", null);

    const index = buildDeviceIndex((devices ?? []) as LocalGpsDevice[], remoteDevices);

    let updated = 0;
    let inserted = 0;
    let skipped = 0;
    const autoStarted: string[] = [];
    const autoEnded: string[] = [];
    for (const p of positions) {
      const dev = matchPositionDevice(index, remoteDevices, p.deviceId);
      if (!dev) {
        skipped++;
        continue;
      }
      // Same or older fix: already recorded, never duplicate the track point.
      if (!isNewerFix(p.fixTime, dev.last_seen_at)) {
        skipped++;
        continue;
      }
      const speedKmh = Math.round(p.speed * 1.852 * 10) / 10;

      const { error: updError } = await supabase
        .from("gps_devices")
        .update({
          last_seen_at: p.fixTime,
          last_latitude: p.latitude,
          last_longitude: p.longitude,
          status: statusForFix(p.fixTime, dev.status),
        })
        .eq("id", dev.id);
      if (updError) {
        skipped++;
        continue;
      }
      dev.last_seen_at = p.fixTime;
      updated++;

      if (dev.vehicle_id) {
        const vehicleId: string = dev.vehicle_id;
        const serial = (dev as { device_serial?: string }).device_serial ?? dev.traccar_device_id ?? "";
        const findTrip = async () => {
          const { data } = await supabase
            .from("trips")
            .select("id, trip_number, status, notes, start_date")
            .eq("tenant_id", tenantId)
            .eq("vehicle_id", vehicleId)
            .in("status", ["planned", "in_progress", "started"])
            .is("archived_at", null)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          return data;
        };
        let trip = await findTrip();
        const insertPoint = async (tripId: string, pt: GpsPoint) => {
          const { data: existing } = await supabase
            .from("trip_locations")
            .select("id")
            .eq("trip_id", tripId)
            .eq("recorded_at", pt.fixTime)
            .maybeSingle();
          if (existing) return;
          const { error } = await supabase.from("trip_locations").insert({
            trip_id: tripId,
            tenant_id: tenantId,
            latitude: pt.latitude,
            longitude: pt.longitude,
            speed_kmh: pt.speedKmh ?? null,
            recorded_at: pt.fixTime,
          });
          if (!error) inserted++;
        };
        const current: GpsPoint = {
          latitude: p.latitude,
          longitude: p.longitude,
          fixTime: p.fixTime,
          speedKmh,
        };

        // Automatic trip: history points from Traccar itself prove sustained
        // movement or a long stop. Fetched only when it can change state:
        // moving with no open trip, or an open automatic trip to close.
        const openAuto = !!trip && trip.status !== "planned" && isAutoTripNotes(trip.notes);
        if (
          autoTrip &&
          ((!trip || trip.status === "planned") && speedKmh >= 3 || (openAuto && speedKmh < 5))
        ) {
          let history: GpsPoint[] = [];
          try {
            const to = new Date(Date.now() + 60_000);
            const from = new Date(Date.now() - 25 * 60_000);
            const rows = await traccarGet<TraccarPosition[]>(
              baseUrl,
              `/api/positions?deviceId=${p.deviceId}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
              headers,
            );
            history = rows.map((r) => ({
              latitude: r.latitude,
              longitude: r.longitude,
              fixTime: r.fixTime,
              speedKmh: Math.round(r.speed * 1.852 * 10) / 10,
            }));
          } catch {
            history = [];
          }
          if (history.length && !history.some((h) => h.fixTime === current.fixTime)) {
            history.push(current);
          }

          if (openAuto && trip) {
            const stop = detectLongStop(history, 10);
            if (stop.stopped && stop.stoppedSince) {
              const { data: locs } = await supabase
                .from("trip_locations")
                .select("latitude, longitude, recorded_at, speed_kmh")
                .eq("trip_id", trip.id)
                .order("recorded_at", { ascending: true })
                .limit(2000);
              const route: GpsPoint[] = (locs ?? []).map((l) => ({
                latitude: Number(l.latitude),
                longitude: Number(l.longitude),
                fixTime: l.recorded_at,
                speedKmh: l.speed_kmh == null ? null : Number(l.speed_kmh),
              }));
              const { error } = await supabase
                .from("trips")
                .update({
                  status: "completed",
                  end_date: stop.stoppedSince,
                  distance_km: routeDistanceKm(route),
                  destination: `GPS ${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`,
                })
                .eq("id", trip.id)
                .eq("status", trip.status);
              if (!error) {
                autoEnded.push(trip.trip_number);
                trip = null;
              }
            }
          } else if (history.length >= 3) {
            const movement = detectMovement(history);
            if (movement.moving) {
              const first = movement.points[0];
              if (trip && trip.status === "planned") {
                // Open the planned trip instead of creating a duplicate.
                const { error } = await supabase
                  .from("trips")
                  .update({ status: "in_progress", start_date: trip.start_date ?? first.fixTime })
                  .eq("id", trip.id)
                  .eq("status", "planned");
                if (!error) {
                  autoStarted.push(trip.trip_number);
                  for (const pt of movement.points) await insertPoint(trip.id, pt);
                }
              } else if (!trip) {
                // Re-check right before inserting so two syncs never
                // create two automatic trips for one vehicle.
                trip = await findTrip();
                if (!trip) {
                  const { data: created, error } = await supabase
                    .from("trips")
                    .insert({
                      tenant_id: tenantId,
                      trip_number: "",
                      vehicle_id: vehicleId,
                      status: "in_progress",
                      start_date: first.fixTime,
                      origin: `GPS ${first.latitude.toFixed(5)}, ${first.longitude.toFixed(5)}`,
                      distance_km: Math.round((movement.distanceM / 1000) * 100) / 100,
                      revenue: 0,
                      cost: 0,
                      notes: `${AUTO_TRIP_MARKER}${dev.id} رحلة تلقائية بدأت عند حركة المركبة — جهاز ${serial}. تُنهى تلقائيًا بعد توقف 10 دقائق.`,
                    })
                    .select("id, trip_number, status, notes, start_date")
                    .single();
                  if (!error && created) {
                    trip = created;
                    autoStarted.push(created.trip_number);
                    for (const pt of movement.points) await insertPoint(created.id, pt);
                  }
                }
              }
            }
          }
        }

        if (trip) await insertPoint(trip.id, current);
      }
    }

    await supabase
      .from("traccar_configs")
      .update({ last_sync_at: new Date().toISOString() })
      .eq("tenant_id", tenantId);

    const remoteKeys = new Set<string>();
    for (const r of remoteDevices) {
      remoteKeys.add(String(r.id));
      if (r.uniqueId) remoteKeys.add(String(r.uniqueId));
    }
    const positionDeviceIds = new Set(positions.map((p) => String(p.deviceId)));
    const missingLocalIds: string[] = [];
    const noPositionIds: string[] = [];
    for (const d of (devices ?? []) as LocalGpsDevice[]) {
      const key = d.traccar_device_id?.trim();
      if (!key) continue;
      if (!remoteKeys.has(key)) missingLocalIds.push(key);
      else {
        const remote = remoteDevices.find(
          (r) => String(r.id) === key || String(r.uniqueId ?? "") === key,
        );
        if (remote && !positionDeviceIds.has(String(remote.id))) noPositionIds.push(key);
      }
    }
    let serverHost = baseUrl;
    try { serverHost = new URL(baseUrl).hostname; } catch { /* keep */ }
    const diagnosis = diagnoseSync({
      updated,
      positionsCount: positions.length,
      missingLocalIds,
      noPositionIds,
      serverHost,
    });
    const autoParts: string[] = [];
    for (const n of autoStarted) autoParts.push(`بدأت رحلة تلقائية ${n} عند حركة المركبة`);
    for (const n of autoEnded) autoParts.push(`انتهت الرحلة التلقائية ${n} بعد توقف طويل`);
    return {
      updated, inserted, skipped, total: positions.length,
      remoteCount: remoteDevices.length,
      missingLocalIds, noPositionIds, serverHost,
      autoTrip, autoStarted, autoEnded,
      code: diagnosis.code,
      message: autoParts.length ? `${diagnosis.message} • ${autoParts.join(" • ")}` : diagnosis.message,
    };
  });

export const testTraccarConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (data: unknown) => data as { base_url: string; username?: string; password?: string },
  )
  .handler(async ({ data, context }) => {
    const normalized = normalizeTraccarBaseUrl(data.base_url);
    const urlError = traccarUrlError(normalized.url);
    if (urlError) throw new Error(urlError);
    const baseUrl = normalized.url;

    // An empty password field means "keep the stored one": it is read here on
    // the server only and never sent to the browser.
    let password = data.password;
    if (!password && data.username) {
      const { supabase, userId } = context;
      const { data: profile } = await supabase
        .from("profiles")
        .select("tenant_id")
        .eq("id", userId)
        .maybeSingle();
      if (profile?.tenant_id) {
        const { data: cfg } = await supabase
          .from("traccar_configs")
          .select("password")
          .eq("tenant_id", profile.tenant_id)
          .maybeSingle();
        password = cfg?.password ?? undefined;
      }
    }

    const devices = await traccarGet<
      Array<{ id: number; name: string; uniqueId: string; status: string }>
    >(baseUrl, "/api/devices", authHeaders(data.username, password));
    return { count: devices.length, devices: devices.slice(0, 100), correctedUrl: normalized.corrected ? baseUrl : null };
  });
