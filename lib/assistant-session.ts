const SESSION_TTL_SEC = 7200; // 2 hours
const RATE_LIMIT_MAX_KEYS = 1000;

// ponytail: per-isolate in-memory IP window; add Cloudflare WAF Rate Limiting or KV if global cross-POP limits are ever needed.
const rateLimitBuckets = new Map<string, number[]>();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function computeHmac(message: string, secret: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(signature);
}

export async function signSessionToken(
  interactionId: string,
  secret: string,
  nowMs: number = Date.now(),
): Promise<string> {
  const expSec = Math.floor(nowMs / 1000) + SESSION_TTL_SEC;
  const payload = `v1|${expSec}|${interactionId}`;
  const sig = await computeHmac(payload, secret);
  return `v1.${expSec}.${bytesToBase64Url(sig)}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  interactionId: string | null | undefined,
  secret: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (
    typeof token !== "string" ||
    typeof interactionId !== "string" ||
    token.trim() === "" ||
    interactionId.trim() === "" ||
    secret.trim() === ""
  ) {
    return false;
  }

  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return false;
  }

  const expSec = Number(parts[1]);
  if (!Number.isInteger(expSec) || expSec <= Math.floor(nowMs / 1000)) {
    return false;
  }

  const providedSig = base64UrlToBytes(parts[2]);
  if (!providedSig || providedSig.length !== 32) {
    return false;
  }

  const expectedSig = await computeHmac(`v1|${expSec}|${interactionId.trim()}`, secret);
  return constantTimeEqual(providedSig, expectedSig);
}

export function checkRateLimit(
  key: string,
  options?: { limit?: number; windowMs?: number; nowMs?: number },
): { allowed: boolean; retryAfterSec: number } {
  const limit = options?.limit ?? 12;
  const windowMs = options?.windowMs ?? 60_000;
  const nowMs = options?.nowMs ?? Date.now();
  const cutoff = nowMs - windowMs;

  if (rateLimitBuckets.size >= RATE_LIMIT_MAX_KEYS && !rateLimitBuckets.has(key)) {
    for (const [bucketKey, timestamps] of rateLimitBuckets) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        rateLimitBuckets.delete(bucketKey);
      } else {
        rateLimitBuckets.set(bucketKey, fresh);
      }
      if (rateLimitBuckets.size < RATE_LIMIT_MAX_KEYS) break;
    }
    if (rateLimitBuckets.size >= RATE_LIMIT_MAX_KEYS) {
      const oldestKey = rateLimitBuckets.keys().next().value;
      if (oldestKey !== undefined) {
        rateLimitBuckets.delete(oldestKey);
      }
    }
  }

  const recent = (rateLimitBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= limit) {
    rateLimitBuckets.set(key, recent);
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }

  recent.push(nowMs);
  rateLimitBuckets.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetRateLimiter(): void {
  rateLimitBuckets.clear();
}
