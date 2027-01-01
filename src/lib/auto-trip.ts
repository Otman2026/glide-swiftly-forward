// Pure helpers for automatic trip detection from consecutive GPS points.
// A trip starts only on sustained, plausible movement (never on a single
// point or a GPS jump) and ends after a long stationary cluster.
// Kept dependency-free so it can be unit-tested without the server runtime.

export type GpsPoint = {
  latitude: number;
  longitude: number;
  fixTime: string;
  speedKmh?: number | null;
};

export const AUTO_TRIP_MARKER = "AUTO-GPS:";
export const AUTO_TRIP_SETTING_KEY = "saifo-auto-trip-enabled";

/** Automation is on unless the user explicitly switched it off in settings. */
export function autoTripEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_TRIP_SETTING_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoTripEnabled(on: boolean): void {
  try {
    localStorage.setItem(AUTO_TRIP_SETTING_KEY, on ? "on" : "off");
  } catch {
    /* storage unavailable: the toggle simply will not persist */
  }
}

export function isAutoTripNotes(notes: string | null | undefined): boolean {
  return !!notes && notes.includes(AUTO_TRIP_MARKER);
}

const EARTH_R = 6371000;

export function haversineMeters(a: GpsPoint, b: GpsPoint): number {
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLng = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function cleanPoints(points: GpsPoint[]): GpsPoint[] {
  const valid = points.filter(
    (p) =>
      Number.isFinite(p.latitude) &&
      Number.isFinite(p.longitude) &&
      Math.abs(p.latitude) <= 90 &&
      Math.abs(p.longitude) <= 180 &&
      Number.isFinite(new Date(p.fixTime).getTime()),
  );
  valid.sort((a, b) => new Date(a.fixTime).getTime() - new Date(b.fixTime).getTime());
  const out: GpsPoint[] = [];
  for (const p of valid) {
    if (out.length && out[out.length - 1].fixTime === p.fixTime) continue;
    out.push(p);
  }
  return out;
}

export type MovementResult = {
  moving: boolean;
  distanceM: number;
  durationS: number;
  points: GpsPoint[];
};

/**
 * Sustained movement at the end of the point series: at least 3 points,
 * 2 consecutive moving segments, 50 m travelled, 40 m net displacement
 * (so stationary GPS jitter never qualifies), plausible speeds only.
 * A segment faster than 150 km/h is a GPS jump and breaks the chain.
 */
export function detectMovement(rawPoints: GpsPoint[]): MovementResult {
  const points = cleanPoints(rawPoints);
  const none: MovementResult = { moving: false, distanceM: 0, durationS: 0, points: [] };
  if (points.length < 3) return none;

  type Seg = { from: number; distanceM: number; dtS: number; speedKmh: number; moving: boolean };
  const segs: Seg[] = [];
  for (let i = 1; i < points.length; i++) {
    const dtS =
      (new Date(points[i].fixTime).getTime() - new Date(points[i - 1].fixTime).getTime()) / 1000;
    const distanceM = haversineMeters(points[i - 1], points[i]);
    const speedKmh = dtS > 0 ? (distanceM / dtS) * 3.6 : Infinity;
    segs.push({
      from: i - 1,
      distanceM,
      dtS,
      speedKmh,
      moving: dtS >= 2 && dtS <= 180 && distanceM >= 8 && speedKmh >= 3 && speedKmh <= 140,
    });
  }

  // Walk back from the newest segment while movement is consecutive and
  // plausible. A jump (>150 km/h) or a long gap ends the chain there.
  let startSeg = segs.length;
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (s.speedKmh > 150 || s.dtS > 180 || s.dtS < 2) break;
    if (!s.moving) break;
    startSeg = i;
  }
  if (startSeg >= segs.length) return none;

  const chainSegs = segs.slice(startSeg);
  if (chainSegs.length < 2) return none;
  const chain = points.slice(chainSegs[0].from);
  const distanceM = chainSegs.reduce((sum, s) => sum + s.distanceM, 0);
  const durationS = chainSegs.reduce((sum, s) => sum + s.dtS, 0);
  const displacementM = haversineMeters(chain[0], chain[chain.length - 1]);
  const avgSpeedKmh = durationS > 0 ? (distanceM / durationS) * 3.6 : 0;

  const moving =
    distanceM >= 50 &&
    displacementM >= 40 &&
    durationS >= 10 &&
    avgSpeedKmh >= 3 &&
    distanceM <= displacementM * 2.5;
  return { moving, distanceM, durationS, points: moving ? chain : [] };
}

export type StopResult = { stopped: boolean; stoppedSince: string | null; stopMinutes: number };

/**
 * Long stop: the newest points form a stationary cluster (within 50 m of
 * the last point, reported speed under 5 km/h when present) spanning at
 * least `stopMinutes`. Absence of points alone never ends a trip, so a
 * coverage gap does not close it.
 */
export function detectLongStop(rawPoints: GpsPoint[], stopMinutes = 10): StopResult {
  const points = cleanPoints(rawPoints);
  const none: StopResult = { stopped: false, stoppedSince: null, stopMinutes: 0 };
  if (points.length < 3) return none;
  const last = points[points.length - 1];
  let first = points.length - 1;
  for (let i = points.length - 2; i >= 0; i--) {
    const p = points[i];
    if (haversineMeters(p, last) > 50) break;
    if (p.speedKmh != null && p.speedKmh >= 5) break;
    first = i;
  }
  if (last.speedKmh != null && last.speedKmh >= 5) return none;
  const spanS =
    (new Date(last.fixTime).getTime() - new Date(points[first].fixTime).getTime()) / 1000;
  if (spanS < stopMinutes * 60) return none;
  return {
    stopped: true,
    stoppedSince: points[first].fixTime,
    stopMinutes: Math.round(spanS / 60),
  };
}

/** Route distance in km, ignoring jump segments. */
export function routeDistanceKm(rawPoints: GpsPoint[]): number {
  const points = cleanPoints(rawPoints);
  let meters = 0;
  for (let i = 1; i < points.length; i++) {
    const dtS =
      (new Date(points[i].fixTime).getTime() - new Date(points[i - 1].fixTime).getTime()) / 1000;
    const d = haversineMeters(points[i - 1], points[i]);
    if (dtS > 0 && (d / dtS) * 3.6 <= 150) meters += d;
  }
  return Math.round((meters / 1000) * 100) / 100;
}
