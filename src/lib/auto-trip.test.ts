// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  detectMovement,
  detectLongStop,
  routeDistanceKm,
  isAutoTripNotes,
  type GpsPoint,
} from "./auto-trip";

// ~111 m per 0.001 degree of latitude.
const base = { latitude: 34.0, longitude: -4.0 };
function pt(offsetM: number, seconds: number, speedKmh: number | null = null): GpsPoint {
  return {
    latitude: base.latitude + offsetM / 111000,
    longitude: base.longitude,
    fixTime: new Date(Date.UTC(2027, 0, 1, 12, 0, seconds)).toISOString(),
    speedKmh,
  };
}

describe("automatic trip movement detection", () => {
  test("sustained driving starts a trip", () => {
    // 100 m every 10 s = 36 km/h, four points.
    const r = detectMovement([pt(0, 0), pt(100, 10), pt(200, 20), pt(300, 30)]);
    expect(r.moving).toBe(true);
    expect(r.distanceM).toBeGreaterThan(250);
    expect(r.points.length).toBe(4);
  });

  test("walking with the test phone also qualifies", () => {
    // 15 m every 10 s = 5.4 km/h.
    const r = detectMovement([pt(0, 0), pt(15, 10), pt(30, 20), pt(45, 30), pt(60, 40)]);
    expect(r.moving).toBe(true);
  });

  test("a single point never starts a trip", () => {
    expect(detectMovement([pt(0, 0)]).moving).toBe(false);
    expect(detectMovement([pt(0, 0), pt(200, 10)]).moving).toBe(false);
  });

  test("stationary GPS jitter never starts a trip", () => {
    const jitter = [pt(0, 0), pt(6, 5), pt(-4, 10), pt(5, 15), pt(-3, 20), pt(2, 25)];
    expect(detectMovement(jitter).moving).toBe(false);
  });

  test("a GPS jump breaks the chain instead of starting a trip", () => {
    // 5 km in 5 s is a jump, then small drift.
    const r = detectMovement([pt(0, 0), pt(5000, 5), pt(5010, 15), pt(5020, 25)]);
    expect(r.moving).toBe(false);
  });

  test("movement followed by stillness is not a new start", () => {
    const r = detectMovement([pt(0, 0), pt(100, 10), pt(200, 20), pt(202, 30), pt(201, 40)]);
    expect(r.moving).toBe(false);
  });

  test("a long gap between points does not fake movement", () => {
    const r = detectMovement([pt(0, 0), pt(100, 600), pt(200, 1200)]);
    expect(r.moving).toBe(false);
  });
});

describe("automatic trip long-stop detection", () => {
  test("ten stationary minutes end the trip", () => {
    const pts = [pt(0, 0, 0), pt(3, 200, 0), pt(-2, 400, 0), pt(1, 660, 0)];
    const r = detectLongStop(pts);
    expect(r.stopped).toBe(true);
    expect(r.stopMinutes).toBeGreaterThanOrEqual(10);
  });

  test("a short pause does not end the trip", () => {
    const pts = [pt(0, 0, 0), pt(2, 60, 0), pt(1, 180, 0)];
    expect(detectLongStop(pts).stopped).toBe(false);
  });

  test("still moving at the end does not end the trip", () => {
    const pts = [pt(0, 0, 0), pt(2, 300, 0), pt(300, 660, 40)];
    expect(detectLongStop(pts).stopped).toBe(false);
  });
});

describe("route distance and marker", () => {
  test("distance sums plausible segments and ignores jumps", () => {
    const km = routeDistanceKm([pt(0, 0), pt(1000, 100), pt(9000, 105), pt(9500, 200)]);
    expect(km).toBeGreaterThan(1.3);
    expect(km).toBeLessThan(1.7);
  });

  test("auto trip marker is recognised", () => {
    expect(isAutoTripNotes("AUTO-GPS:abc رحلة تلقائية")).toBe(true);
    expect(isAutoTripNotes("رحلة يدوية")).toBe(false);
    expect(isAutoTripNotes(null)).toBe(false);
  });
});
