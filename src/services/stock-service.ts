import type { StockItem, StockMovementType } from "@prisma/client";
import Decimal from "decimal.js";
import { prisma } from "@/lib/prisma";
import { AppError, type AuthContext } from "@/lib/errors";
import { recordAuditEvent, type DbClient } from "@/lib/audit";
import { parseNonNegativeQuantity, parsePositiveQuantity, toDecimal } from "@/lib/money";

export function computeNextStockBalance(
  currentQuantity: Decimal | string | number,
  movementType: StockMovementType,
  movementQuantity: Decimal | string | number
): Decimal {
  const current = toDecimal(currentQuantity);
  const delta = parsePositiveQuantity(movementQuantity);

  switch (movementType) {
    case "RECEIVED":
    case "ADJUSTMENT_IN":
      return current.plus(delta).toDecimalPlaces(3);
    case "USED":
    case "ADJUSTMENT_OUT":
      return current.minus(delta).toDecimalPlaces(3);
  }
}

export async function evaluateLowStockAlertEpisode(
  tx: DbClient,
  params: {
    templeId: string;
    stockItem: Pick<StockItem, "id" | "name" | "minimumQuantity">;
    newQuantity: Decimal;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  const minQty = toDecimal(params.stockItem.minimumQuantity);
  const unresolvedAlert = await tx.lowStockAlert.findFirst({
    where: {
      templeId: params.templeId,
      stockItemId: params.stockItem.id,
      status: { in: ["ACTIVE", "ACKNOWLEDGED"] },
    },
    orderBy: { createdAt: "desc" },
  });

  if (params.newQuantity.lte(minQty)) {
    // Low stock condition! Only create an alert if no unresolved episode exists.
    if (!unresolvedAlert) {
      const recipients = await tx.templeMembership.findMany({
        where: {
          templeId: params.templeId,
          isActive: true,
          role: { in: ["TREASURER", "PRESIDENT", "SECRETARY"] },
          user: { isActive: true },
        },
        select: { userId: true },
        distinct: ["userId"],
      });

      const alert = await tx.lowStockAlert.create({
        data: {
          templeId: params.templeId,
          stockItemId: params.stockItem.id,
          status: "ACTIVE",
          currentQuantityAtAlert: params.newQuantity.toFixed(3),
          minimumQuantityAtAlert: minQty.toFixed(3),
          recipients: {
            createMany: {
              data: recipients.map((r) => ({ userId: r.userId })),
              skipDuplicates: true,
            },
          },
        },
      });

      await recordAuditEvent(
        {
          templeId: params.templeId,
          actorUserId: params.actorUserId,
          action: "LOW_STOCK_ALERT_CREATED",
          entityType: "LowStockAlert",
          entityId: alert.id,
          afterData: {
            stockItemId: params.stockItem.id,
            stockItemName: params.stockItem.name,
            currentQuantity: params.newQuantity.toFixed(3),
            minimumQuantity: minQty.toFixed(3),
            recipientCount: recipients.length,
          },
          ipAddress: params.ipAddress,
        },
        tx
      );
      return { alertAction: "CREATED" as const, alertId: alert.id };
    }
    return { alertAction: "UNCHANGED" as const, alertId: unresolvedAlert.id };
  }

  // Stock is strictly above minimum threshold: resolve any unresolved alert episode.
  if (unresolvedAlert) {
    const resolvedAt = new Date();
    await tx.lowStockAlert.updateMany({
      where: {
        templeId: params.templeId,
        stockItemId: params.stockItem.id,
        status: { in: ["ACTIVE", "ACKNOWLEDGED"] },
      },
      data: {
        status: "RESOLVED",
        resolvedAt,
      },
    });

    await recordAuditEvent(
      {
        templeId: params.templeId,
        actorUserId: params.actorUserId,
        action: "LOW_STOCK_ALERT_RESOLVED",
        entityType: "LowStockAlert",
        entityId: unresolvedAlert.id,
        beforeData: { status: unresolvedAlert.status },
        afterData: {
          status: "RESOLVED",
          stockItemId: params.stockItem.id,
          stockItemName: params.stockItem.name,
          currentQuantity: params.newQuantity.toFixed(3),
          resolvedAt: resolvedAt.toISOString(),
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return { alertAction: "RESOLVED" as const, alertId: unresolvedAlert.id };
  }

  return { alertAction: "NONE" as const, alertId: null };
}

export async function createStockItem(
  ctx: AuthContext,
  input: {
    name: string;
    tamilName?: string | null;
    category: string;
    unit: string;
    initialQuantity?: string;
    minimumQuantity: string;
    description?: string | null;
  },
  ipAddress?: string | null
) {
  const initialQty = input.initialQuantity
    ? parseNonNegativeQuantity(input.initialQuantity)
    : new Decimal(0);
  const minimumQty = parseNonNegativeQuantity(input.minimumQuantity);

  const duplicate = await prisma.stockItem.findFirst({
    where: { templeId: ctx.temple.id, name: input.name },
  });
  if (duplicate) {
    throw new AppError(409, "A stock item with this name already exists.");
  }

  return prisma.$transaction(async (tx) => {
    const item = await tx.stockItem.create({
      data: {
        templeId: ctx.temple.id,
        name: input.name,
        tamilName: input.tamilName || null,
        category: input.category,
        unit: input.unit,
        currentQuantity: initialQty.toFixed(3),
        minimumQuantity: minimumQty.toFixed(3),
        description: input.description || null,
      },
    });

    if (initialQty.gt(0)) {
      await tx.stockMovement.create({
        data: {
          templeId: ctx.temple.id,
          stockItemId: item.id,
          movementType: "RECEIVED",
          quantity: initialQty.toFixed(3),
          movementDate: new Date(),
          reason: "Opening stock balance",
          createdByUserId: ctx.user.id,
        },
      });
    }

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "STOCK_ITEM_CREATED",
        entityType: "StockItem",
        entityId: item.id,
        afterData: {
          name: item.name,
          category: item.category,
          unit: item.unit,
          currentQuantity: initialQty.toFixed(3),
          minimumQuantity: minimumQty.toFixed(3),
        },
        ipAddress,
      },
      tx
    );

    await evaluateLowStockAlertEpisode(tx, {
      templeId: ctx.temple.id,
      stockItem: item,
      newQuantity: initialQty,
      actorUserId: ctx.user.id,
      ipAddress,
    });

    return item;
  });
}

export async function updateStockItem(
  ctx: AuthContext,
  stockItemId: string,
  input: {
    name?: string;
    tamilName?: string | null;
    category?: string;
    unit?: string;
    minimumQuantity?: string;
    description?: string | null;
    isActive?: boolean;
  },
  ipAddress?: string | null
) {
  const existing = await prisma.stockItem.findFirst({
    where: { id: stockItemId, templeId: ctx.temple.id },
  });
  if (!existing) {
    throw new AppError(404, "Stock item not found.");
  }

  const nextMin =
    input.minimumQuantity !== undefined
      ? parseNonNegativeQuantity(input.minimumQuantity)
      : toDecimal(existing.minimumQuantity);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.stockItem.update({
      where: { id: existing.id },
      data: {
        name: input.name ?? existing.name,
        tamilName: input.tamilName === undefined ? existing.tamilName : input.tamilName,
        category: input.category ?? existing.category,
        unit: input.unit ?? existing.unit,
        minimumQuantity: nextMin.toFixed(3),
        description: input.description === undefined ? existing.description : input.description,
        isActive: input.isActive ?? existing.isActive,
      },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "STOCK_ITEM_UPDATED",
        entityType: "StockItem",
        entityId: updated.id,
        beforeData: {
          name: existing.name,
          minimumQuantity: existing.minimumQuantity.toString(),
          isActive: existing.isActive,
        },
        afterData: {
          name: updated.name,
          minimumQuantity: updated.minimumQuantity.toString(),
          isActive: updated.isActive,
        },
        ipAddress,
      },
      tx
    );

    if (updated.isActive) {
      await evaluateLowStockAlertEpisode(tx, {
        templeId: ctx.temple.id,
        stockItem: updated,
        newQuantity: toDecimal(updated.currentQuantity),
        actorUserId: ctx.user.id,
        ipAddress,
      });
    }

    return updated;
  });
}

export async function recordStockMovement(
  ctx: AuthContext,
  input: {
    stockItemId: string;
    movementType: StockMovementType;
    quantity: string;
    movementDate: Date;
    reason?: string | null;
    reference?: string | null;
  },
  ipAddress?: string | null
) {
  const movementQty = parsePositiveQuantity(input.quantity);

  return prisma.$transaction(async (tx) => {
    // Row lock to prevent race conditions under concurrent stock updates
    const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM StockItem WHERE id = ${input.stockItemId} AND templeId = ${ctx.temple.id} FOR UPDATE
    `;
    if (!lockedRows.length) {
      throw new AppError(404, "Stock item not found.");
    }

    const item = await tx.stockItem.findUnique({ where: { id: input.stockItemId } });
    if (!item || item.templeId !== ctx.temple.id) {
      throw new AppError(404, "Stock item not found.");
    }
    if (!item.isActive) {
      throw new AppError(400, "Cannot record movements for an inactive stock item.");
    }

    const beforeQty = toDecimal(item.currentQuantity);
    const nextQty = computeNextStockBalance(beforeQty, input.movementType, movementQty);

    if (nextQty.lt(0)) {
      throw new AppError(400, "The stock quantity is not sufficient for this movement.");
    }

    const movement = await tx.stockMovement.create({
      data: {
        templeId: ctx.temple.id,
        stockItemId: item.id,
        movementType: input.movementType,
        quantity: movementQty.toFixed(3),
        movementDate: input.movementDate,
        reason: input.reason || null,
        reference: input.reference || null,
        createdByUserId: ctx.user.id,
      },
    });

    const updatedItem = await tx.stockItem.update({
      where: { id: item.id },
      data: {
        currentQuantity: nextQty.toFixed(3),
        version: { increment: 1 },
      },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "STOCK_MOVEMENT_RECORDED",
        entityType: "StockMovement",
        entityId: movement.id,
        beforeData: {
          stockItemId: item.id,
          stockItemName: item.name,
          quantity: beforeQty.toFixed(3),
        },
        afterData: {
          stockItemId: item.id,
          stockItemName: item.name,
          movementType: input.movementType,
          delta: movementQty.toFixed(3),
          quantity: nextQty.toFixed(3),
          reason: input.reason || null,
          reference: input.reference || null,
        },
        ipAddress,
      },
      tx
    );

    const alertOutcome = await evaluateLowStockAlertEpisode(tx, {
      templeId: ctx.temple.id,
      stockItem: updatedItem,
      newQuantity: nextQty,
      actorUserId: ctx.user.id,
      ipAddress,
    });

    return { movement, stockItem: updatedItem, alertOutcome };
  });
}

export async function acknowledgeLowStockAlert(
  ctx: AuthContext,
  alertId: string,
  ipAddress?: string | null
) {
  const alert = await prisma.lowStockAlert.findFirst({
    where: { id: alertId, templeId: ctx.temple.id },
    include: { stockItem: true },
  });
  if (!alert) {
    throw new AppError(404, "Low-stock alert not found.");
  }
  if (alert.status === "RESOLVED") {
    throw new AppError(400, "This alert has already been resolved.");
  }

  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.lowStockAlertRecipient.upsert({
      where: {
        alertId_userId: {
          alertId: alert.id,
          userId: ctx.user.id,
        },
      },
      update: { acknowledgedAt: now },
      create: {
        alertId: alert.id,
        userId: ctx.user.id,
        acknowledgedAt: now,
      },
    });

    const updated =
      alert.status === "ACTIVE"
        ? await tx.lowStockAlert.update({
            where: { id: alert.id },
            data: { status: "ACKNOWLEDGED" },
          })
        : alert;

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "LOW_STOCK_ALERT_ACKNOWLEDGED",
        entityType: "LowStockAlert",
        entityId: alert.id,
        beforeData: { status: alert.status },
        afterData: {
          status: updated.status,
          stockItemName: alert.stockItem.name,
          acknowledgedAt: now.toISOString(),
        },
        ipAddress,
      },
      tx
    );

    return updated;
  });
}
