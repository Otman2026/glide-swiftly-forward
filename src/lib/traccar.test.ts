// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  buildDeviceIndex,
  matchPositionDevice,
  statusForFix,
  isNewerFix,
  traccarUrlError,
} from "./traccar-match";

const remote = [
  { id: 7, uniqueId: "860123456789" },
  { id: 8, uniqueId: "truck-2" },
];

describe("Traccar device matching", () => {
  test("device typed by numeric id matches its position", () => {
    const local = [
      { id: "a", vehicle_id: "v1", traccar_device_id: "7", status: "active", last_seen_at: null },
    ];
    const idx = buildDeviceIndex(local, remote);
    expect(matchPositionDevice(idx, remote, 7)?.id).toBe("a");
  });

  test("device typed by uniqueId matches its position (the v3 defect)", () => {
    const local = [
      {
        id: "b",
        vehicle_id: "v2",
        traccar_device_id: "860123456789",
        status: "active",
        last_seen_at: null,
      },
    ];
    const idx = buildDeviceIndex(local, remote);
    expect(matchPositionDevice(idx, remote, 7)?.id).toBe("b");
  });

  test("unknown position device matches nothing", () => {
    const idx = buildDeviceIndex([], remote);
    expect(matchPositionDevice(idx, remote, 99)).toBeUndefined();
  });
});

describe("fix freshness and dedupe", () => {
  const now = new Date("2026-12-31T22:00:00Z").getTime();
  test("fresh fix is active, old fix is inactive, maintenance is kept", () => {
    expect(statusForFix("2026-12-31T21:55:00Z", "inactive", now)).toBe("active");
    expect(statusForFix("2026-12-31T20:00:00Z", "active", now)).toBe("inactive");
    expect(statusForFix("2026-12-31T21:55:00Z", "maintenance", now)).toBe("maintenance");
  });
  test("same fix time is not newer, so re-sync inserts no duplicate", () => {
    expect(isNewerFix("2026-12-31T21:55:00Z", "2026-12-31T21:55:00Z")).toBe(false);
    expect(isNewerFix("2026-12-31T21:56:00Z", "2026-12-31T21:55:00Z")).toBe(true);
    expect(isNewerFix("2026-12-31T21:55:00Z", null)).toBe(true);
  });
});

describe("Traccar URL safety", () => {
  test("https public host passes, http and private hosts are refused in Arabic", () => {
    expect(traccarUrlError("https://demo.traccar.org")).toBeNull();
    expect(traccarUrlError("http://demo.traccar.org")).toContain("https");
    expect(traccarUrlError("https://192.168.1.10")).toContain("داخلي");
    expect(traccarUrlError("not a url")).toContain("غير صالح");
  });
});

import { normalizeTraccarBaseUrl, diagnoseSync } from "./traccar-match";
describe("normalizeTraccarBaseUrl", () => {
  test("corrects client ingestion address to API address", () => {
    expect(normalizeTraccarBaseUrl("http://demo.traccar.org:5055")).toEqual({
      url: "https://demo.traccar.org", corrected: true,
    });
    expect(normalizeTraccarBaseUrl("https://demo.traccar.org")).toEqual({
      url: "https://demo.traccar.org", corrected: false,
    });
  });
});
describe("diagnoseSync", () => {
  test("names device missing on server", () => {
    const d = diagnoseSync({ updated: 0, positionsCount: 0, missingLocalIds: ["66062429"], noPositionIds: [], serverHost: "demo.traccar.org" });
    expect(d.code).toBe("GPS-DEV-01");
    expect(d.message).toContain("66062429");
  });
  test("names no positions yet", () => {
    const d = diagnoseSync({ updated: 0, positionsCount: 0, missingLocalIds: [], noPositionIds: ["66062429"], serverHost: "demo.traccar.org" });
    expect(d.code).toBe("GPS-POS-01");
  });
});

import { GPS_AUTO_SYNC_MS, secondsUntilNextSync, fixAgeLabel } from "./traccar-match";
describe("fast auto sync", () => {
  test("auto sync every 5 seconds with countdown", () => {
    expect(GPS_AUTO_SYNC_MS).toBe(5000);
    expect(secondsUntilNextSync(null, 10000)).toBe(0);
    expect(secondsUntilNextSync(10000, 10000)).toBe(5);
    expect(secondsUntilNextSync(10000, 13400)).toBe(2);
    expect(secondsUntilNextSync(10000, 15000)).toBe(0);
  });
  test("fix age label in Arabic", () => {
    const now = new Date("2027-01-01T12:00:30Z").getTime();
    expect(fixAgeLabel("2027-01-01T12:00:28Z", now)).toBe("الآن");
    expect(fixAgeLabel("2027-01-01T12:00:18Z", now)).toBe("منذ 12 ثانية");
    expect(fixAgeLabel(null, now)).toBe("لا موقع بعد");
  });
});
