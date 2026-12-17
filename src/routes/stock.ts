import { Router } from "express";
import type { LowStockAlertStatus, Prisma, StockMovementType } from "@prisma/client";
import { requireAuthContext } from "@/lib/auth-context";
import { prisma } from "@/lib/prisma";
import { toDecimal } from "@/lib/money";
import {
  createStockItemSchema,
  createStockMovementSchema,
  updateStockItemSchema,
} from "@/lib/validation";
import {
  acknowledgeLowStockAlert,
  createStockItem,
  recordStockMovement,
  updateStockItem,
} from "@/services/stock-service";
import { extractExpressIp, sendError, sendSuccess } from "@/lib/http";

const router = Router();

router.get("/stock-items", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "STOCK_VIEW");
    const activeOnly = req.query.activeOnly === "1";
    const lowOnly = req.query.lowOnly === "1";

    const items = await prisma.stockItem.findMany({
      where: {
        templeId: ctx.temple.id,
        ...(activeOnly ? { isActive: true } : {}),
      },
      include: {
        alerts: {
          where: { status: { in: ["ACTIVE", "ACKNOWLEDGED"] } },
          take: 1,
          orderBy: { createdAt: "desc" },
        },
      },
      orderBy: [{ category: "asc" }, { name: "asc" }],
    });

    const mapped = items
      .map((item) => {
        const isLow = toDecimal(item.currentQuantity).lte(toDecimal(item.minimumQuantity));
        return {
          ...item,
          currentQuantity: item.currentQuantity.toString(),
          minimumQuantity: item.minimumQuantity.toString(),
          isLowStock: isLow,
          activeAlert: item.alerts[0]
            ? {
                ...item.alerts[0],
                currentQuantityAtAlert: item.alerts[0].currentQuantityAtAlert.toString(),
                minimumQuantityAtAlert: item.alerts[0].minimumQuantityAtAlert.toString(),
              }
            : null,
        };
      })
      .filter((item) => (lowOnly ? item.isLowStock : true));

    return sendSuccess(res, mapped);
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/stock-items", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "STOCK_MANAGE");
    const parsed = createStockItemSchema.parse(req.body);
    const item = await createStockItem(ctx, parsed, extractExpressIp(req));
    return sendSuccess(
      res,
      {
        ...item,
        currentQuantity: item.currentQuantity.toString(),
        minimumQuantity: item.minimumQuantity.toString(),
      },
      201
    );
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/stock-items/:id", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "STOCK_MANAGE");
    const parsed = updateStockItemSchema.parse(req.body);
    const updated = await updateStockItem(ctx, req.params.id, parsed, extractExpressIp(req));
    return sendSuccess(res, {
      ...updated,
      currentQuantity: updated.currentQuantity.toString(),
      minimumQuantity: updated.minimumQuantity.toString(),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.get("/stock-movements", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "STOCK_VIEW");
    const stockItemId = typeof req.query.stockItemId === "string" ? req.query.stockItemId.trim() : "";
    const movementType =
      typeof req.query.movementType === "string" ? req.query.movementType.trim() : "";
    const from = typeof req.query.from === "string" ? req.query.from.trim() : "";
    const to = typeof req.query.to === "string" ? req.query.to.trim() : "";

    const where: Prisma.StockMovementWhereInput = { templeId: ctx.temple.id };
    if (stockItemId) where.stockItemId = stockItemId;
    if (movementType) where.movementType = movementType as StockMovementType;
    if (from || to) {
      where.movementDate = {};
      if (from) where.movementDate.gte = new Date(`${from}T00:00:00.000Z`);
      if (to) where.movementDate.lte = new Date(`${to}T23:59:59.999Z`);
    }

    const movements = await prisma.stockMovement.findMany({
      where,
      include: {
        stockItem: { select: { id: true, name: true, tamilName: true, unit: true } },
        createdBy: { select: { id: true, name: true } },
      },
      orderBy: [{ movementDate: "desc" }, { createdAt: "desc" }],
      take: 200,
    });

    return sendSuccess(
      res,
      movements.map((m) => ({
        ...m,
        quantity: m.quantity.toString(),
      }))
    );
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/stock-movements", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "STOCK_MOVEMENT_RECORD");
    const parsed = createStockMovementSchema.parse(req.body);
    const result = await recordStockMovement(
      ctx,
      {
        stockItemId: parsed.stockItemId,
        movementType: parsed.movementType,
        quantity: parsed.quantity,
        movementDate: new Date(parsed.movementDate),
        reason: parsed.reason,
        reference: parsed.reference,
      },
      extractExpressIp(req)
    );

    return sendSuccess(
      res,
      {
        movement: {
          ...result.movement,
          quantity: result.movement.quantity.toString(),
        },
        stockItem: {
          ...result.stockItem,
          currentQuantity: result.stockItem.currentQuantity.toString(),
          minimumQuantity: result.stockItem.minimumQuantity.toString(),
        },
        alertOutcome: result.alertOutcome,
      },
      201
    );
  } catch (err) {
    return sendError(res, err);
  }
});

router.get("/low-stock-alerts", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "ALERT_VIEW");
    const statusParam = typeof req.query.status === "string" ? req.query.status.trim() : "";

    const alerts = await prisma.lowStockAlert.findMany({
      where: {
        templeId: ctx.temple.id,
        ...(statusParam ? { status: statusParam as LowStockAlertStatus } : {}),
      },
      include: {
        stockItem: {
          select: {
            id: true,
            name: true,
            tamilName: true,
            unit: true,
            currentQuantity: true,
            minimumQuantity: true,
          },
        },
        recipients: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
      },
      orderBy: [{ createdAt: "desc" }],
      take: 150,
    });

    return sendSuccess(
      res,
      alerts.map((a) => ({
        ...a,
        currentQuantityAtAlert: a.currentQuantityAtAlert.toString(),
        minimumQuantityAtAlert: a.minimumQuantityAtAlert.toString(),
        stockItem: {
          ...a.stockItem,
          currentQuantity: a.stockItem.currentQuantity.toString(),
          minimumQuantity: a.stockItem.minimumQuantity.toString(),
        },
      }))
    );
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/low-stock-alerts/:id/acknowledge", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "ALERT_ACKNOWLEDGE");
    const updated = await acknowledgeLowStockAlert(ctx, req.params.id, extractExpressIp(req));
    return sendSuccess(res, {
      ...updated,
      currentQuantityAtAlert: updated.currentQuantityAtAlert.toString(),
      minimumQuantityAtAlert: updated.minimumQuantityAtAlert.toString(),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
