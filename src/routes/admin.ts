import { Router } from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import { TempleRole, type Prisma } from "@prisma/client";
import { requireAuthContext } from "@/lib/auth-context";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import {
  createUserSchema,
  updateRolePermissionsSchema,
  updateTempleSettingsSchema,
  updateUserRolesSchema,
  updateUserSchema,
} from "@/lib/validation";
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, type Permission } from "@/lib/permissions";
import { recordAuditEvent } from "@/lib/audit";
import { createSignedFileToken, validateImageUpload, writePrivateFile } from "@/lib/storage";
import { extractExpressIp, sendError, sendSuccess } from "@/lib/http";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

// Users
router.get("/users", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "USER_MANAGE");
    const memberships = await prisma.templeMembership.findMany({
      where: { templeId: ctx.temple.id },
      include: {
        user: {
          select: { id: true, name: true, email: true, isActive: true, createdAt: true },
        },
      },
      orderBy: [{ user: { name: "asc" } }],
    });

    const userMap = new Map<
      string,
      { id: string; name: string; email: string; isActive: boolean; createdAt: Date; roles: string[] }
    >();

    for (const m of memberships) {
      const existing = userMap.get(m.user.id);
      if (existing) {
        if (m.isActive && !existing.roles.includes(m.role)) {
          existing.roles.push(m.role);
        }
      } else {
        userMap.set(m.user.id, {
          id: m.user.id,
          name: m.user.name,
          email: m.user.email,
          isActive: m.user.isActive,
          createdAt: m.user.createdAt,
          roles: m.isActive ? [m.role] : [],
        });
      }
    }

    return sendSuccess(res, Array.from(userMap.values()));
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/users", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "USER_MANAGE");
    const parsed = createUserSchema.parse(req.body);

    const email = parsed.email.toLowerCase();
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      throw new AppError(409, "A user with this email address already exists.");
    }

    const passwordHash = await bcrypt.hash(parsed.password, 12);
    const uniqueRoles = Array.from(new Set(parsed.roles));

    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: parsed.name,
          email,
          passwordHash,
          isActive: parsed.isActive ?? true,
          memberships: {
            createMany: {
              data: uniqueRoles.map((role) => ({
                templeId: ctx.temple.id,
                role,
                isActive: true,
              })),
            },
          },
        },
        select: { id: true, name: true, email: true, isActive: true, createdAt: true },
      });

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "USER_CREATED",
          entityType: "User",
          entityId: user.id,
          afterData: {
            name: user.name,
            email: user.email,
            roles: uniqueRoles,
            isActive: user.isActive,
          },
          ipAddress: extractExpressIp(req),
        },
        tx
      );

      return { ...user, roles: uniqueRoles };
    });

    return sendSuccess(res, created, 201);
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/users/:id", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "USER_MANAGE");
    const { id } = req.params;
    const parsed = updateUserSchema.parse(req.body);

    const membership = await prisma.templeMembership.findFirst({
      where: { templeId: ctx.temple.id, userId: id },
      include: { user: true },
    });
    if (!membership) {
      throw new AppError(404, "User not found in this temple.");
    }

    if (id === ctx.user.id && parsed.isActive === false) {
      throw new AppError(400, "You cannot deactivate your own account.");
    }

    const passwordHash = parsed.password ? await bcrypt.hash(parsed.password, 12) : undefined;

    const updated = await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: {
          name: parsed.name ?? membership.user.name,
          isActive: parsed.isActive ?? membership.user.isActive,
          ...(passwordHash ? { passwordHash } : {}),
        },
        select: { id: true, name: true, email: true, isActive: true },
      });

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action:
            parsed.isActive !== undefined && parsed.isActive !== membership.user.isActive
              ? parsed.isActive
                ? "USER_ACTIVATED"
                : "USER_DEACTIVATED"
              : "USER_UPDATED",
          entityType: "User",
          entityId: user.id,
          beforeData: { name: membership.user.name, isActive: membership.user.isActive },
          afterData: {
            name: user.name,
            isActive: user.isActive,
            passwordChanged: Boolean(passwordHash),
          },
          ipAddress: extractExpressIp(req),
        },
        tx
      );

      return user;
    });

    return sendSuccess(res, updated);
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/users/:id/roles", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "USER_MANAGE");
    const { id } = req.params;
    const parsed = updateUserRolesSchema.parse(req.body);

    const existing = await prisma.templeMembership.findMany({
      where: { templeId: ctx.temple.id, userId: id },
    });
    if (existing.length === 0) {
      throw new AppError(404, "User is not a member of this temple.");
    }

    const nextRoles = Array.from(new Set(parsed.roles));
    if (id === ctx.user.id && !nextRoles.includes("SUPER_ADMIN") && ctx.roles.includes("SUPER_ADMIN")) {
      throw new AppError(400, "You cannot remove your own Super Admin role.");
    }

    const beforeRoles = existing.filter((m) => m.isActive).map((m) => m.role);

    await prisma.$transaction(async (tx) => {
      await tx.templeMembership.updateMany({
        where: { templeId: ctx.temple.id, userId: id },
        data: { isActive: false },
      });

      for (const role of nextRoles) {
        await tx.templeMembership.upsert({
          where: {
            templeId_userId_role: {
              templeId: ctx.temple.id,
              userId: id,
              role,
            },
          },
          update: { isActive: true },
          create: {
            templeId: ctx.temple.id,
            userId: id,
            role,
            isActive: true,
          },
        });
      }

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "USER_ROLES_UPDATED",
          entityType: "User",
          entityId: id,
          beforeData: { roles: beforeRoles },
          afterData: { roles: nextRoles },
          ipAddress: extractExpressIp(req),
        },
        tx
      );
    });

    return sendSuccess(res, { userId: id, roles: nextRoles });
  } catch (err) {
    return sendError(res, err);
  }
});

// Audit Logs
router.get("/audit-logs", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "AUDIT_VIEW");
    const entityType = typeof req.query.entityType === "string" ? req.query.entityType.trim() : "";
    const action = typeof req.query.action === "string" ? req.query.action.trim() : "";
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query.pageSize ?? "30"), 10) || 30));

    const where: Prisma.AuditLogWhereInput = { templeId: ctx.temple.id };
    if (entityType) where.entityType = entityType;
    if (action) where.action = { contains: action };

    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        include: { actor: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return sendSuccess(res, {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Temple Settings
router.get("/temple-settings", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req);
    const overrides = await prisma.templeRolePermission.findMany({
      where: { templeId: ctx.temple.id },
    });

    const roles = Object.values(TempleRole);
    const permissionMatrix = roles.map((role) => {
      const defaults = new Set(DEFAULT_ROLE_PERMISSIONS[role]);
      const roleOverrides = overrides.filter((o) => o.role === role);
      const permissions = PERMISSIONS.map((perm) => {
        const found = roleOverrides.find((o) => o.permission === perm);
        return {
          permission: perm,
          enabled: role === "SUPER_ADMIN" ? true : found ? found.enabled : defaults.has(perm),
        };
      });
      return { role, permissions };
    });

    const logoPreviewUrl = ctx.temple.logoFileKey
      ? `/api/files?token=${encodeURIComponent(
          createSignedFileToken({
            key: ctx.temple.logoFileKey,
            templeId: ctx.temple.id,
            userId: ctx.user.id,
          })
        )}`
      : null;

    return sendSuccess(res, {
      temple: { ...ctx.temple, logoPreviewUrl },
      permissionMatrix,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/temple-settings", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "TEMPLE_SETTINGS_MANAGE");
    const parsed = updateTempleSettingsSchema.parse(req.body);

    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.temple.update({
        where: { id: ctx.temple.id },
        data: {
          name: parsed.name,
          tamilName: parsed.tamilName || null,
          address: parsed.address,
          phone: parsed.phone || null,
          email: parsed.email || null,
          receiptPrefix: parsed.receiptPrefix.toUpperCase(),
          receiptSequenceMode: parsed.receiptSequenceMode,
          requirePresidentSignature: parsed.requirePresidentSignature,
          requireSecretarySignature: parsed.requireSecretarySignature,
          requireTreasurerSignature: parsed.requireTreasurerSignature,
          footerMessage: parsed.footerMessage || null,
        },
      });

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "TEMPLE_SETTINGS_UPDATED",
          entityType: "Temple",
          entityId: ctx.temple.id,
          beforeData: {
            name: ctx.temple.name,
            receiptPrefix: ctx.temple.receiptPrefix,
            receiptSequenceMode: ctx.temple.receiptSequenceMode,
            requirePresidentSignature: ctx.temple.requirePresidentSignature,
            requireSecretarySignature: ctx.temple.requireSecretarySignature,
            requireTreasurerSignature: ctx.temple.requireTreasurerSignature,
          },
          afterData: {
            name: saved.name,
            receiptPrefix: saved.receiptPrefix,
            receiptSequenceMode: saved.receiptSequenceMode,
            requirePresidentSignature: saved.requirePresidentSignature,
            requireSecretarySignature: saved.requireSecretarySignature,
            requireTreasurerSignature: saved.requireTreasurerSignature,
          },
          ipAddress: extractExpressIp(req),
        },
        tx
      );

      return saved;
    });

    return sendSuccess(res, updated);
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/temple-settings/logo", upload.single("file"), async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "TEMPLE_SETTINGS_MANAGE");
    if (!req.file) {
      throw new AppError(400, "Please choose a PNG or JPEG temple logo image.");
    }

    let validated: { mimeType: "image/png" | "image/jpeg"; ext: "png" | "jpg" };
    try {
      validated = validateImageUpload(req.file.buffer);
    } catch (err) {
      throw new AppError(400, err instanceof Error ? err.message : "Invalid logo image.");
    }

    const fileKey = `temples/${ctx.temple.id}/logos/logo-${Date.now()}.${validated.ext}`;
    await writePrivateFile(fileKey, req.file.buffer);

    await prisma.$transaction(async (tx) => {
      await tx.temple.update({
        where: { id: ctx.temple.id },
        data: { logoFileKey: fileKey },
      });

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "TEMPLE_LOGO_UPDATED",
          entityType: "Temple",
          entityId: ctx.temple.id,
          afterData: { logoFileKey: fileKey },
          ipAddress: extractExpressIp(req),
        },
        tx
      );
    });

    return sendSuccess(res, {
      logoFileKey: fileKey,
      logoPreviewUrl: `/api/files?token=${encodeURIComponent(
        createSignedFileToken({
          key: fileKey,
          templeId: ctx.temple.id,
          userId: ctx.user.id,
        })
      )}`,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.put("/temple-settings/permissions", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "USER_MANAGE");
    const parsed = updateRolePermissionsSchema.parse(req.body);

    if (parsed.role === "SUPER_ADMIN") {
      throw new AppError(400, "Super Admin retains all permissions and cannot be restricted.");
    }

    const validPerms = parsed.permissions.filter((p) =>
      PERMISSIONS.includes(p.permission as Permission)
    );

    await prisma.$transaction(async (tx) => {
      for (const item of validPerms) {
        await tx.templeRolePermission.upsert({
          where: {
            templeId_role_permission: {
              templeId: ctx.temple.id,
              role: parsed.role,
              permission: item.permission,
            },
          },
          update: { enabled: item.enabled },
          create: {
            templeId: ctx.temple.id,
            role: parsed.role,
            permission: item.permission,
            enabled: item.enabled,
          },
        });
      }

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "ROLE_PERMISSIONS_UPDATED",
          entityType: "TempleRolePermission",
          entityId: parsed.role,
          afterData: { role: parsed.role, permissions: validPerms },
          ipAddress: extractExpressIp(req),
        },
        tx
      );
    });

    return sendSuccess(res, { role: parsed.role, updated: validPerms.length });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
