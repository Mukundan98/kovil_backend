import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { getFileSigningSecret, getPrivateStorageRoot } from "./env";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

export function sanitizeStorageKey(key: string): string {
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..") || path.isAbsolute(normalized)) {
    throw new Error("Invalid storage file key");
  }
  return normalized;
}

export function resolvePrivatePath(fileKey: string): string {
  const root = getPrivateStorageRoot();
  const safeKey = sanitizeStorageKey(fileKey);
  const resolved = path.resolve(root, safeKey);
  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    throw new Error("Storage path escapes private storage directory");
  }
  return resolved;
}

export async function writePrivateFile(fileKey: string, data: Buffer): Promise<string> {
  const safeKey = sanitizeStorageKey(fileKey);
  const fullPath = resolvePrivatePath(safeKey);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, data);
  return safeKey;
}

export async function readPrivateFile(fileKey: string): Promise<Buffer> {
  const fullPath = resolvePrivatePath(fileKey);
  return fs.readFile(fullPath);
}

export async function privateFileExists(fileKey: string): Promise<boolean> {
  try {
    const fullPath = resolvePrivatePath(fileKey);
    await fs.access(fullPath);
    return true;
  } catch {
    return false;
  }
}

export function detectImageMimeType(buffer: Buffer): "image/png" | "image/jpeg" | null {
  if (buffer.length < 8) return null;
  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG magic bytes: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

export function validateImageUpload(buffer: Buffer): { mimeType: "image/png" | "image/jpeg"; ext: "png" | "jpg" } {
  if (buffer.length === 0) {
    throw new Error("Uploaded image file is empty.");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error("Image file size exceeds the 2 MB limit.");
  }
  const mimeType = detectImageMimeType(buffer);
  if (!mimeType) {
    throw new Error("Only valid PNG or JPEG image files are allowed.");
  }
  return {
    mimeType,
    ext: mimeType === "image/png" ? "png" : "jpg",
  };
}

export interface SignedFileTokenPayload {
  key: string;
  templeId: string;
  userId: string;
  exp: number;
}

export function createSignedFileToken(
  payload: Omit<SignedFileTokenPayload, "exp">,
  ttlSeconds = 120
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body: SignedFileTokenPayload = { ...payload, exp };
  const encoded = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getFileSigningSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySignedFileToken(token: string): SignedFileTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getFileSigningSecret())
    .update(encoded)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SignedFileTokenPayload;
    if (!parsed.key || !parsed.templeId || !parsed.userId || typeof parsed.exp !== "number") {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
