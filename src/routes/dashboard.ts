import { Router } from "express";
import Decimal from "decimal.js";
import { requireAuthContext } from "@/lib/auth-context";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { toDecimal } from "@/lib/money";
import { sendError, sendSuccess } from "@/lib/http";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "DASHBOARD_VIEW");
    const from = typeof req.query.from === "string" ? req.query.from.trim() : "";
    const to = typeof req.query.to === "string" ? req.query.to.trim() : "";
    const categoryId = typeof req.query.categoryId === "string" ? req.query.categoryId.trim() : "";

    const canSeeFinancials = hasPermission(ctx.permissions, "FINANCIAL_SUMMARY_VIEW");
    const canSeeReceipts = hasPermission(ctx.permissions, "RECEIPT_VIEW");
    const canSeeStock = hasPermission(ctx.permissions, "STOCK_VIEW");
    const canSeeAlerts = hasPermission(ctx.permissions, "ALERT_VIEW");

    const receiptWhere = {
      templeId: ctx.temple.id,
      documentStatus: "ISSUED" as const,
      ...(categoryId ? { categoryId } : {}),
      ...(from || to
        ? {
            paymentDate: {
              ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
              ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
            },
          }
        : {}),
    };

    const [issuedReceipts, recentReceipts, stockItems, recentMovements, activeAlerts, categories] =
      await Promise.all([
        canSeeReceipts
          ? prisma.receipt.findMany({
              where: receiptWhere,
              select: { amount: true, paymentStatus: true },
            })
          : Promise.resolve([]),
        canSeeReceipts
          ? prisma.receipt.findMany({
              where: {
                templeId: ctx.temple.id,
                ...(categoryId ? { categoryId } : {}),
              },
              include: { category: { select: { name: true } } },
              orderBy: { createdAt: "desc" },
              take: 6,
            })
          : Promise.resolve([]),
        canSeeStock
          ? prisma.stockItem.findMany({
              where: { templeId: ctx.temple.id, isActive: true },
              select: { id: true, currentQuantity: true, minimumQuantity: true },
            })
          : Promise.resolve([]),
        canSeeStock
          ? prisma.stockMovement.findMany({
              where: { templeId: ctx.temple.id },
              include: {
                stockItem: { select: { name: true, unit: true } },
                createdBy: { select: { name: true } },
              },
              orderBy: { createdAt: "desc" },
              take: 6,
            })
          : Promise.resolve([]),
        canSeeAlerts
          ? prisma.lowStockAlert.findMany({
              where: {
                templeId: ctx.temple.id,
                status: { in: ["ACTIVE", "ACKNOWLEDGED"] },
              },
              include: {
                stockItem: {
                  select: { name: true, unit: true, currentQuantity: true, minimumQuantity: true },
                },
              },
              orderBy: { createdAt: "desc" },
              take: 10,
            })
          : Promise.resolve([]),
        prisma.receiptCategory.findMany({
          where: { templeId: ctx.temple.id, isActive: true },
          orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
          select: { id: true, name: true },
        }),
      ]);

    let totalCollection = new Decimal(0);
    let paidTotal = new Decimal(0);
    let pendingTotal = new Decimal(0);

    if (canSeeFinancials) {
      for (const r of issuedReceipts) {
        const amt = toDecimal(r.amount);
        totalCollection = totalCollection.plus(amt);
        if (r.paymentStatus === "PAID") paidTotal = paidTotal.plus(amt);
        if (r.paymentStatus === "PENDING") pendingTotal = pendingTotal.plus(amt);
      }
    }

    const lowStockCount = stockItems.filter((item) =>
      toDecimal(item.currentQuantity).lte(toDecimal(item.minimumQuantity))
    ).length;

    return sendSuccess(res, {
      canSeeFinancials,
      canSeeReceipts,
      canSeeStock,
      canSeeAlerts,
      categories,
      summary: {
        receiptsIssuedCount: canSeeReceipts ? issuedReceipts.length : null,
        totalCollections: canSeeFinancials ? totalCollection.toFixed(2) : null,
        paidAmount: canSeeFinancials ? paidTotal.toFixed(2) : null,
        pendingAmount: canSeeFinancials ? pendingTotal.toFixed(2) : null,
        lowStockCount: canSeeStock ? lowStockCount : null,
        activeAlertCount: canSeeAlerts ? activeAlerts.length : null,
      },
      recentReceipts: recentReceipts.map((r) => ({
        id: r.id,
        receiptNumber: r.receiptNumber,
        donorName: r.donorName,
        amount: canSeeFinancials ? r.amount.toString() : null,
        currencyCode: r.currencyCode,
        paymentDate: r.paymentDate,
        paymentStatus: r.paymentStatus,
        documentStatus: r.documentStatus,
        categoryName: r.category.name,
      })),
      recentMovements: recentMovements.map((m) => ({
        id: m.id,
        stockItemName: m.stockItem.name,
        unit: m.stockItem.unit,
        movementType: m.movementType,
        quantity: m.quantity.toString(),
        movementDate: m.movementDate,
        actorName: m.createdBy.name,
      })),
      activeAlerts: activeAlerts.map((a) => ({
        id: a.id,
        status: a.status,
        createdAt: a.createdAt,
        stockItemName: a.stockItem.name,
        unit: a.stockItem.unit,
        currentQuantity: a.stockItem.currentQuantity.toString(),
        minimumQuantity: a.stockItem.minimumQuantity.toString(),
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
