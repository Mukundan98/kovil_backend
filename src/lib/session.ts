import crypto from "crypto";
import { getEnv } from "./env";

export const SESSION_COOKIE_NAME = "kovil_session";
export const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours

export interface SessionTokenPayload {
  userId: string;
  templeId: string;
  exp: number;
}

export function signSessionToken(userId: string, templeId: string, ttlSeconds = SESSION_TTL_SECONDS): string {
  const payload: SessionTokenPayload = {
    userId,
    templeId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getEnv().AUTH_SECRET)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getEnv().AUTH_SECRET)
    .update(encoded)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionTokenPayload;
    if (!parsed.userId || !parsed.templeId || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}
