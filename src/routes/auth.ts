import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { getAuthContextFromRequest } from "@/lib/auth-context";
import { AppError } from "@/lib/errors";
import { hasPermission } from "@/lib/permissions";
import { getEnv } from "@/lib/env";
import { sendError, sendSuccess } from "@/lib/http";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  signSessionToken,
} from "@/lib/session";

const router = Router();

const loginSchema = z.object({
  email: z.string().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

router.post("/login", async (req, res) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const email = parsed.email.trim().toLowerCase();

    const limit = checkRateLimit(`auth:${email}`, 10, 60_000);
    if (!limit.allowed) {
      throw new AppError(
        429,
        "Too many sign-in attempts. Please wait a minute and try again.",
        "RATE_LIMITED"
      );
    }

    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        memberships: {
          where: { isActive: true },
          include: { temple: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!user || !user.isActive || user.memberships.length === 0) {
      throw new AppError(401, "Invalid email or password, or your account is inactive.");
    }

    const valid = await bcrypt.compare(parsed.password, user.passwordHash);
    if (!valid) {
      throw new AppError(401, "Invalid email or password, or your account is inactive.");
    }

    const templeId = user.memberships[0].templeId;
    const token = signSessionToken(user.id, templeId);
    const isProd = getEnv().NODE_ENV === "production";

    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      maxAge: SESSION_TTL_SECONDS * 1000,
      path: "/",
    });

    return sendSuccess(res, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        templeId,
      },
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/logout", (_req, res) => {
  res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
  return sendSuccess(res, { loggedOut: true });
});

router.get("/me", async (req, res) => {
  try {
    const ctx = await getAuthContextFromRequest(req);
    if (!ctx) {
      throw new AppError(401, "Please sign in to continue.", "UNAUTHORIZED");
    }

    const activeAlertCount = hasPermission(ctx.permissions, "ALERT_VIEW")
      ? await prisma.lowStockAlert.count({
          where: {
            templeId: ctx.temple.id,
            status: { in: ["ACTIVE", "ACKNOWLEDGED"] },
          },
        })
      : 0;

    return sendSuccess(res, {
      user: ctx.user,
      roles: ctx.roles,
      permissions: Array.from(ctx.permissions),
      temple: {
        id: ctx.temple.id,
        name: ctx.temple.name,
        tamilName: ctx.temple.tamilName,
        currencyCode: ctx.temple.currencyCode,
        timeZone: ctx.temple.timeZone,
        requirePresidentSignature: ctx.temple.requirePresidentSignature,
        requireSecretarySignature: ctx.temple.requireSecretarySignature,
        requireTreasurerSignature: ctx.temple.requireTreasurerSignature,
      },
      activeAlertCount,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
