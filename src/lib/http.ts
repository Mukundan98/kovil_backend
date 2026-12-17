import type { Response, Request } from "express";
import { ZodError } from "zod";
import { AppError } from "./errors";

export function sendSuccess<T>(res: Response, data: T, status = 200) {
  return res.status(status).json({ ok: true, data });
}

export function sendError(res: Response, err: unknown) {
  if (err instanceof AppError) {
    return res.status(err.status).json({
      ok: false,
      error: err.message,
      code: err.code,
    });
  }

  if (err instanceof ZodError) {
    const first = err.issues[0];
    return res.status(400).json({
      ok: false,
      error: first?.message || "Please check the entered details and try again.",
      code: "VALIDATION_ERROR",
      issues: err.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    });
  }

  console.error("[Backend API Error]", err);
  return res.status(500).json({
    ok: false,
    error: "An unexpected error occurred. Please try again.",
    code: "INTERNAL_ERROR",
  });
}

export function extractExpressIp(req: Request): string | null {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0]?.trim() || null;
  }
  return req.ip || null;
}
