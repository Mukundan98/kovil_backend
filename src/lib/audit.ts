import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";

export type DbClient = PrismaClient | Prisma.TransactionClient;

export interface AuditInput {
  templeId: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeData?: Prisma.InputJsonValue | null;
  afterData?: Prisma.InputJsonValue | null;
  ipAddress?: string | null;
}

export async function recordAuditEvent(input: AuditInput, db: DbClient = prisma) {
  return db.auditLog.create({
    data: {
      templeId: input.templeId,
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      beforeData: input.beforeData ?? undefined,
      afterData: input.afterData ?? undefined,
      ipAddress: input.ipAddress ?? null,
    },
  });
}

export function extractRequestIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || null;
  }
  return headers.get("x-real-ip");
}
