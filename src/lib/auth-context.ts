import type { Request } from "express";
import { prisma } from "./prisma";
import { AppError, type AuthContext } from "./errors";
import { hasPermission, resolveEffectivePermissions, type Permission } from "./permissions";
import { SESSION_COOKIE_NAME, verifySessionToken } from "./session";

export function extractTokenFromRequest(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.length > 0) {
    return cookieToken;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function getAuthContextFromRequest(req: Request): Promise<AuthContext | null> {
  const token = extractTokenFromRequest(req);
  if (!token) return null;

  const payload = verifySessionToken(token);
  if (!payload) return null;

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    include: {
      memberships: {
        where: { isActive: true },
        include: { temple: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!user || !user.isActive || user.memberships.length === 0) {
    return null;
  }

  const templeMemberships = user.memberships.filter((m) => m.templeId === payload.templeId);
  if (templeMemberships.length === 0) return null;

  const temple = templeMemberships[0].temple;
  const roles = templeMemberships.map((m) => m.role);
  const overrides = await prisma.templeRolePermission.findMany({
    where: {
      templeId: temple.id,
      role: { in: roles },
    },
  });

  const permissions = resolveEffectivePermissions(roles, overrides);

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
    },
    temple,
    roles,
    permissions,
  };
}

export async function requireAuthContext(
  req: Request,
  requiredPermission?: Permission | Permission[]
): Promise<AuthContext> {
  const ctx = await getAuthContextFromRequest(req);
  if (!ctx) {
    throw new AppError(401, "Please sign in to continue.", "UNAUTHORIZED");
  }
  if (requiredPermission && !hasPermission(ctx.permissions, requiredPermission)) {
    throw new AppError(
      403,
      "You do not have permission to perform this action.",
      "FORBIDDEN"
    );
  }
  return ctx;
}
