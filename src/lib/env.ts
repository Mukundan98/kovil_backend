import fs from "fs";
import path from "path";
import { z } from "zod";

function loadDotEnvIfNeeded() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnvIfNeeded();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  FRONTEND_URL: z.string().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  AUTH_SECRET: z
    .string()
    .min(16, "AUTH_SECRET must be at least 16 characters")
    .default("dev-only-insecure-secret-change-me-32chars"),
  PRIVATE_STORAGE_DIR: z.string().default("./storage/private"),
  PDF_FONT_REGULAR_PATH: z.string().optional(),
  PDF_FONT_BOLD_PATH: z.string().optional(),
  FILE_SIGNING_SECRET: z.string().optional(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
});

export type BackendEnv = z.infer<typeof envSchema>;

let cachedEnv: BackendEnv | null = null;

export function getEnv(): BackendEnv {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse({
    PORT: process.env.PORT || 4000,
    FRONTEND_URL: process.env.FRONTEND_URL || "http://localhost:3000",
    DATABASE_URL:
      process.env.DATABASE_URL ||
      (process.env.NODE_ENV === "test"
        ? "mysql://root:@127.0.0.1:3306/kovil_management"
        : undefined),
    AUTH_SECRET:
      process.env.AUTH_SECRET ||
      (process.env.NODE_ENV !== "production"
        ? "dev-only-insecure-secret-change-me-32chars"
        : undefined),
    PRIVATE_STORAGE_DIR: process.env.PRIVATE_STORAGE_DIR || "./storage/private",
    PDF_FONT_REGULAR_PATH: process.env.PDF_FONT_REGULAR_PATH,
    PDF_FONT_BOLD_PATH: process.env.PDF_FONT_BOLD_PATH,
    FILE_SIGNING_SECRET: process.env.FILE_SIGNING_SECRET,
    NODE_ENV: process.env.NODE_ENV || "development",
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid backend environment configuration: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function getPrivateStorageRoot(): string {
  return path.resolve(process.cwd(), getEnv().PRIVATE_STORAGE_DIR);
}

export function getFileSigningSecret(): string {
  const env = getEnv();
  return env.FILE_SIGNING_SECRET && env.FILE_SIGNING_SECRET.length >= 16
    ? env.FILE_SIGNING_SECRET
    : env.AUTH_SECRET;
}
