// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  base64UrlDecode,
  base64UrlEncode,
  parseRecord,
  shouldLock,
  shouldRelock,
  RELOCK_AFTER_MS,
} from "./biometric";

describe("biometric local lock helpers", () => {
  test("credential id round-trips base64url", () => {
    const buf = new Uint8Array([0, 1, 2, 250, 251, 252]).buffer;
    expect(new Uint8Array(base64UrlDecode(base64UrlEncode(buf)))).toEqual(
      new Uint8Array([0, 1, 2, 250, 251, 252]),
    );
  });
  test("record parsing rejects junk and keeps only id fields", () => {
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord("not json")).toBeNull();
    expect(parseRecord(JSON.stringify({ userId: "u1" }))).toBeNull();
    expect(
      parseRecord(JSON.stringify({ userId: "u1", credentialId: "abc", enabledAt: "x" })),
    ).toEqual({ userId: "u1", credentialId: "abc", enabledAt: "x" });
  });
  test("locks only the enrolled user, only until unlocked this session", () => {
    const record = { userId: "u1", credentialId: "abc", enabledAt: "" };
    expect(shouldLock({ record, currentUserId: "u1", unlockedThisSession: false })).toBe(true);
    expect(shouldLock({ record, currentUserId: "u1", unlockedThisSession: true })).toBe(false);
    expect(shouldLock({ record, currentUserId: "u2", unlockedThisSession: false })).toBe(false);
    expect(shouldLock({ record: null, currentUserId: "u1", unlockedThisSession: false })).toBe(
      false,
    );
  });
  test("re-locks after background timeout", () => {
    expect(shouldRelock(null, 1000)).toBe(false);
    expect(shouldRelock(0, RELOCK_AFTER_MS - 1)).toBe(false);
    expect(shouldRelock(0, RELOCK_AFTER_MS)).toBe(true);
  });
});
