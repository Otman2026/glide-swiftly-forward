// Fingerprint / face unlock (WebAuthn) — SAIFO TRANSPORT ERP v3.
//
// Honest scope: this is a LOCAL device lock on this phone only.
// - Enabled per device, only from inside the app after a first successful
//   ordinary sign-in on that device (settings card).
// - No biometric and no password is stored anywhere: the phone's secure
//   hardware keeps the private key; we store only the credential id and the
//   user id it belongs to, in this browser's localStorage.
// - Unlocking does NOT renew the server session. If the server session has
//   expired, the app says so in Arabic and the password path is always
//   available (cancel / failure / unsupported device included).
// - Explicit sign-out locks the app again; turning the feature off in
//   settings removes the stored credential id from this device.

const STORE_KEY = "saifo.biometric.v1";
const UNLOCKED_KEY = "saifo.biometric.unlocked";
export const RELOCK_AFTER_MS = 5 * 60 * 1000;

export type BiometricRecord = {
  userId: string;
  credentialId: string; // base64url, public identifier only
  enabledAt: string;
};

export function base64UrlEncode(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(s: string): ArrayBuffer {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export function parseRecord(raw: string | null): BiometricRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<BiometricRecord>;
    if (!r.userId || !r.credentialId) return null;
    return { userId: r.userId, credentialId: r.credentialId, enabledAt: r.enabledAt ?? "" };
  } catch {
    return null;
  }
}

/** Lock decision, pure so it is unit-tested without a phone. */
export function shouldLock(input: {
  record: BiometricRecord | null;
  currentUserId: string | null | undefined;
  unlockedThisSession: boolean;
}): boolean {
  if (!input.record || !input.currentUserId) return false;
  if (input.record.userId !== input.currentUserId) return false;
  return !input.unlockedThisSession;
}

export function shouldRelock(hiddenAt: number | null, now: number): boolean {
  if (hiddenAt == null) return false;
  return now - hiddenAt >= RELOCK_AFTER_MS;
}

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
function sessionStore(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function getBiometricRecord(): BiometricRecord | null {
  return parseRecord(storage()?.getItem(STORE_KEY) ?? null);
}

export function isUnlockedThisSession(): boolean {
  return sessionStore()?.getItem(UNLOCKED_KEY) === "1";
}

export function markUnlocked() {
  sessionStore()?.setItem(UNLOCKED_KEY, "1");
}

/** Explicit sign-out (and re-lock after background) locks the app again. */
export function lockBiometric() {
  sessionStore()?.removeItem(UNLOCKED_KEY);
}

export function disableBiometric() {
  storage()?.removeItem(STORE_KEY);
  lockBiometric();
}

export function webAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "PublicKeyCredential" in window &&
    !!navigator.credentials?.create &&
    !!navigator.credentials?.get
  );
}

export async function platformAuthenticatorAvailable(): Promise<boolean> {
  if (!webAuthnSupported()) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

function randomChallenge(): ArrayBuffer {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return buf.buffer;
}

/**
 * Register this device's fingerprint/face for the signed-in user.
 * Throws with an Arabic message on cancel/failure; nothing is stored then.
 */
export async function enableBiometric(user: {
  id: string;
  name: string;
}): Promise<BiometricRecord> {
  if (!(await platformAuthenticatorAvailable())) {
    throw new Error(
      "هذا الجهاز أو المتصفح لا يدعم البصمة/الوجه، أو لم تُفعَّل بصمة في إعدادات الهاتف. الدخول بكلمة المرور يبقى متاحًا دائمًا.",
    );
  }
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        challenge: randomChallenge(),
        rp: { name: "SAIFO TRANSPORT ERP", id: window.location.hostname },
        user: {
          id: new TextEncoder().encode(user.id),
          name: user.name || user.id,
          displayName: user.name || "SAIFO",
        },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          userVerification: "required",
          residentKey: "preferred",
        },
        timeout: 60_000,
        attestation: "none",
      },
    });
  } catch {
    throw new Error(
      "أُلغي تفعيل البصمة أو فشل. لم يُحفظ شيء، ويمكنك المحاولة مجددًا أو الاستمرار بكلمة المرور.",
    );
  }
  if (!cred) throw new Error("تعذّر تفعيل البصمة على هذا الجهاز. الدخول بكلمة المرور يبقى متاحًا.");
  const record: BiometricRecord = {
    userId: user.id,
    credentialId: base64UrlEncode((cred as PublicKeyCredential).rawId),
    enabledAt: new Date().toISOString(),
  };
  storage()?.setItem(STORE_KEY, JSON.stringify(record));
  markUnlocked();
  return record;
}

/**
 * Verify fingerprint/face on this device. Resolves true only on a real
 * user-verified assertion for the stored credential. This unlocks the
 * interface locally; it does not renew the server session.
 */
export async function verifyBiometric(record: BiometricRecord): Promise<boolean> {
  if (!webAuthnSupported()) return false;
  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: randomChallenge(),
        rpId: window.location.hostname,
        allowCredentials: [
          {
            type: "public-key",
            id: base64UrlDecode(record.credentialId),
            transports: ["internal"],
          },
        ],
        userVerification: "required",
        timeout: 60_000,
      },
    });
    if (!assertion) return false;
    markUnlocked();
    return true;
  } catch {
    return false; // cancelled / failed — password fallback stays visible
  }
}
