// Pure helpers for Traccar sync: device matching (id or uniqueId),
// freshness-based status, and base URL safety. Kept dependency-free so
// they can be unit-tested without the server runtime.

export type LocalGpsDevice = {
  id: string;
  vehicle_id: string | null;
  traccar_device_id: string | null;
  status: string;
  last_seen_at: string | null;
};

export type RemoteTraccarDevice = { id: number; uniqueId?: string | null };

/** Map every key a user may have typed (numeric id or uniqueId) to the local device. */
export function buildDeviceIndex(
  local: LocalGpsDevice[],
  remote: RemoteTraccarDevice[],
): Map<string, LocalGpsDevice> {
  const remoteById = new Map(remote.map((r) => [String(r.id), r]));
  const index = new Map<string, LocalGpsDevice>();
  for (const dev of local) {
    const key = dev.traccar_device_id?.trim();
    if (!key) continue;
    index.set(key, dev);
    // If the user typed the numeric id, also accept that device's uniqueId,
    // and vice versa, so either form matches incoming positions.
    const asRemote = remoteById.get(key);
    if (asRemote?.uniqueId) index.set(String(asRemote.uniqueId), dev);
    const byUnique = remote.find((r) => r.uniqueId && String(r.uniqueId) === key);
    if (byUnique) index.set(String(byUnique.id), dev);
  }
  return index;
}

export function matchPositionDevice(
  index: Map<string, LocalGpsDevice>,
  remote: RemoteTraccarDevice[],
  positionDeviceId: number,
): LocalGpsDevice | undefined {
  const direct = index.get(String(positionDeviceId));
  if (direct) return direct;
  const remoteDev = remote.find((r) => r.id === positionDeviceId);
  if (remoteDev?.uniqueId) return index.get(String(remoteDev.uniqueId));
  return undefined;
}

/** A fix counts as live for 15 minutes; older fixes mark the device inactive. */
export const GPS_FRESH_MS = 15 * 60 * 1000;

/**
 * While the live-tracking page is open and visible, pull Traccar this often.
 * Five seconds feels live without flooding the server: one request pair per
 * interval, never overlapping, and paused while the page is hidden.
 */
export const GPS_AUTO_SYNC_MS = 5000;

/** Seconds until the next automatic sync, for the on-screen countdown. */
export function secondsUntilNextSync(lastSyncAt: number | null, now: number): number {
  if (!lastSyncAt) return 0;
  const elapsed = now - lastSyncAt;
  if (elapsed >= GPS_AUTO_SYNC_MS) return 0;
  return Math.ceil((GPS_AUTO_SYNC_MS - elapsed) / 1000);
}

/** Arabic age label for a fix time, e.g. "منذ 12 ثانية". */
export function fixAgeLabel(fixTime: string | null, now: number): string {
  if (!fixTime) return "لا موقع بعد";
  const ageMs = now - new Date(fixTime).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0) return "الآن";
  const sec = Math.floor(ageMs / 1000);
  if (sec < 5) return "الآن";
  if (sec < 60) return `منذ ${sec} ثانية`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `منذ ${min} دقيقة`;
  const hr = Math.floor(min / 60);
  return `منذ ${hr} ساعة`;
}

export function statusForFix(fixTime: string, currentStatus: string, now = Date.now()): string {
  if (currentStatus === "maintenance") return "maintenance";
  const age = now - new Date(fixTime).getTime();
  return Number.isFinite(age) && age <= GPS_FRESH_MS ? "active" : "inactive";
}

export function isNewerFix(fixTime: string, lastSeenAt: string | null): boolean {
  if (!lastSeenAt) return true;
  return new Date(fixTime).getTime() > new Date(lastSeenAt).getTime();
}

/** Returns an Arabic error message, or null when the URL is safe to call. */
export function traccarUrlError(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return "عنوان خادم Traccar غير صالح";
  }
  if (parsed.protocol !== "https:") return "يجب أن يكون عنوان Traccar عبر https";
  if (
    /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[::1\])/.test(
      parsed.hostname,
    ) ||
    parsed.hostname.endsWith(".local") ||
    parsed.hostname.endsWith(".internal")
  ) {
    return "عنوان داخلي غير مسموح";
  }
  return null;
}

/**
 * Traccar Client sends positions to an ingestion port (e.g.
 * http://demo.traccar.org:5055), but the REST API lives on the web
 * address (https://demo.traccar.org). Users paste the client address
 * into the app settings, so normalise it instead of failing silently.
 */
export function normalizeTraccarBaseUrl(raw: string): { url: string; corrected: boolean } {
  const trimmed = raw.trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    const ingestionPorts = ["5055", "8082"];
    if (parsed.protocol === "http:" || ingestionPorts.includes(parsed.port)) {
      parsed.protocol = "https:";
      if (ingestionPorts.includes(parsed.port)) parsed.port = "";
      parsed.pathname = parsed.pathname.replace(/\/api\/?$/, "");
      return { url: parsed.toString().replace(/\/+$/, ""), corrected: true };
    }
    if (/\/api\/?$/.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/api\/?$/, "");
      return { url: parsed.toString().replace(/\/+$/, ""), corrected: true };
    }
  } catch {
    return { url: trimmed, corrected: false };
  }
  return { url: trimmed, corrected: false };
}

export type SyncDiagnosis = { code: string; message: string };

/** Precise Arabic reason when a sync produced zero new locations. */
export function diagnoseSync(input: {
  updated: number;
  positionsCount: number;
  missingLocalIds: string[];
  noPositionIds: string[];
  serverHost: string;
}): SyncDiagnosis {
  if (input.updated > 0)
    return { code: "GPS-OK", message: `وصل ${input.updated} موقع جديد من ${input.serverHost}` };
  if (input.missingLocalIds.length > 0)
    return {
      code: "GPS-DEV-01",
      message:
        `الجهاز ${input.missingLocalIds.join("، ")} غير موجود على خادم Traccar (${input.serverHost}) ` +
        `بحسابك الحالي. إرسال الهاتف وحده لا ينشئ الجهاز: ادخل موقع Traccar بنفس الحساب، ` +
        `أضف جهازًا هناك بنفس المعرّف uniqueId، ثم زامِن هنا من جديد.`,
    };
  if (input.noPositionIds.length > 0 && input.positionsCount === 0)
    return {
      code: "GPS-POS-01",
      message:
        `الجهاز موجود على الخادم لكن لا مواقع مرسلة بعد. في Traccar Client تأكد أن عنوان الخادم ` +
        `هو ${input.serverHost}:5055 وأن المعرّف مطابق، وفعّل التتبع واضغط Envoyer la position، ثم زامِن.`,
    };
  if (input.positionsCount > 0)
    return {
      code: "GPS-POS-02",
      message:
        `وصلت ${input.positionsCount} مواقع من الخادم لكنها ليست أحدث من آخر موقع مسجل، ` +
        `أو لا تطابق أجهزتك. تحرك بالهاتف ثم أرسل الموقع وزامِن من جديد.`,
    };
  return {
    code: "GPS-POS-01",
    message: "لا مواقع على الخادم بعد — أرسل موقع الهاتف من Traccar Client ثم زامِن.",
  };
}
