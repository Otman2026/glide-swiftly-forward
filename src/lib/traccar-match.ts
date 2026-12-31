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
