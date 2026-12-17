import { Router } from "express";
import Decimal from "decimal.js";
import { requireAuthContext } from "@/lib/auth-context";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { toDecimal } from "@/lib/money";
import { formatTempleDate, formatTempleDateTime } from "@/lib/datetime";
import { sendError, sendSuccess } from "@/lib/http";

const router = Router();

function csvEscape(val: unknown): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

router.get("/collections", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "REPORT_VIEW");
    const from = typeof req.query.from === "string" ? req.query.from.trim() : "";
    const to = typeof req.query.to === "string" ? req.query.to.trim() : "";
    const format = typeof req.query.format === "string" ? req.query.format.trim() : "";

    if (format === "csv") {
      await requireAuthContext(req, "REPORT_EXPORT");
    }

    const canSeeFinancials = hasPermission(ctx.permissions, "FINANCIAL_SUMMARY_VIEW");

    const where = {
      templeId: ctx.temple.id,
      ...(from || to
        ? {
            paymentDate: {
              ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
              ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
            },
          }
        : {}),
    };

    const receipts = await prisma.receipt.findMany({
      where,
      include: {
        category: { select: { name: true } },
        issuedBy: { select: { name: true } },
      },
      orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
    });

    if (format === "csv") {
      const headers = [
        "Receipt Number",
        "Payment Date",
        "Donor Name",
        "Category",
        "Purpose",
        "Payment Method",
        "Payment Status",
        "Document Status",
        ...(canSeeFinancials ? ["Amount", "Currency"] : []),
        "Void Reason",
      ];
      const rows = receipts.map((r) => [
        r.receiptNumber || "DRAFT",
        formatTempleDate(r.paymentDate, ctx.temple.timeZone),
        r.donorName,
        r.category.name,
        r.purpose,
        r.paymentMethod,
        r.paymentStatus,
        r.documentStatus,
        ...(canSeeFinancials ? [r.amount.toString(), r.currencyCode] : []),
        r.voidReason || "",
      ]);
      const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="kovil-collections-report.csv"');
      return res.status(200).send(csv);
    }

    const byCategory = new Map<string, { count: number; total: Decimal }>();
    const byMethod = new Map<string, { count: number; total: Decimal }>();
    let totalIssuedAmount = new Decimal(0);
    let paidAmount = new Decimal(0);
    let pendingAmount = new Decimal(0);
    let issuedCount = 0;
    let voidedCount = 0;

    for (const r of receipts) {
      if (r.documentStatus === "VOID") {
        voidedCount += 1;
        continue;
      }
      if (r.documentStatus !== "ISSUED") continue;

      issuedCount += 1;
      const amt = toDecimal(r.amount);
      totalIssuedAmount = totalIssuedAmount.plus(amt);
      if (r.paymentStatus === "PAID") paidAmount = paidAmount.plus(amt);
      if (r.paymentStatus === "PENDING") pendingAmount = pendingAmount.plus(amt);

      const catEntry = byCategory.get(r.category.name) ?? { count: 0, total: new Decimal(0) };
      catEntry.count += 1;
      catEntry.total = catEntry.total.plus(amt);
      byCategory.set(r.category.name, catEntry);

      const methodEntry = byMethod.get(r.paymentMethod) ?? { count: 0, total: new Decimal(0) };
      methodEntry.count += 1;
      methodEntry.total = methodEntry.total.plus(amt);
      byMethod.set(r.paymentMethod, methodEntry);
    }

    return sendSuccess(res, {
      canSeeFinancials,
      summary: {
        issuedCount,
        voidedCount,
        totalIssuedAmount: canSeeFinancials ? totalIssuedAmount.toFixed(2) : null,
        paidAmount: canSeeFinancials ? paidAmount.toFixed(2) : null,
        pendingAmount: canSeeFinancials ? pendingAmount.toFixed(2) : null,
      },
      byCategory: Array.from(byCategory.entries()).map(([category, v]) => ({
        category,
        count: v.count,
        total: canSeeFinancials ? v.total.toFixed(2) : null,
      })),
      byPaymentMethod: Array.from(byMethod.entries()).map(([method, v]) => ({
        method,
        count: v.count,
        total: canSeeFinancials ? v.total.toFixed(2) : null,
      })),
      register: receipts.map((r) => ({
        id: r.id,
        receiptNumber: r.receiptNumber,
        donorName: r.donorName,
        paymentDate: r.paymentDate,
        categoryName: r.category.name,
        purpose: r.purpose,
        paymentMethod: r.paymentMethod,
        paymentStatus: r.paymentStatus,
        documentStatus: r.documentStatus,
        amount: canSeeFinancials ? r.amount.toString() : null,
        currencyCode: r.currencyCode,
        voidReason: r.voidReason,
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.get("/stock", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "REPORT_VIEW");
    const format = typeof req.query.format === "string" ? req.query.format.trim() : "";
    const type = typeof req.query.type === "string" ? req.query.type.trim() : "balance";

    if (format === "csv") {
      await requireAuthContext(req, "REPORT_EXPORT");
    }

    const [items, movements, alerts] = await Promise.all([
      prisma.stockItem.findMany({
        where: { templeId: ctx.temple.id },
        orderBy: [{ category: "asc" }, { name: "asc" }],
      }),
      prisma.stockMovement.findMany({
        where: { templeId: ctx.temple.id },
        include: {
          stockItem: { select: { name: true, unit: true } },
          createdBy: { select: { name: true } },
        },
        orderBy: { movementDate: "desc" },
        take: 300,
      }),
      prisma.lowStockAlert.findMany({
        where: { templeId: ctx.temple.id },
        include: { stockItem: { select: { name: true, unit: true } } },
        orderBy: { createdAt: "desc" },
        take: 150,
      }),
    ]);

    if (format === "csv") {
      if (type === "movements") {
        const headers = ["Date", "Item", "Type", "Quantity", "Unit", "Actor", "Reason", "Reference"];
        const rows = movements.map((m) => [
          formatTempleDateTime(m.movementDate, ctx.temple.timeZone),
          m.stockItem.name,
          m.movementType,
          m.quantity.toString(),
          m.stockItem.unit,
          m.createdBy.name,
          m.reason || "",
          m.reference || "",
        ]);
        const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="kovil-stock-movements-report.csv"'
        );
        return res.status(200).send(csv);
      }

      const headers = ["Item", "Category", "Unit", "Current Quantity", "Minimum Threshold", "Status"];
      const rows = items.map((i) => [
        i.name,
        i.category,
        i.unit,
        i.currentQuantity.toString(),
        i.minimumQuantity.toString(),
        toDecimal(i.currentQuantity).lte(toDecimal(i.minimumQuantity)) ? "LOW STOCK" : "OK",
      ]);
      const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="kovil-stock-balance-report.csv"'
      );
      return res.status(200).send(csv);
    }

    return sendSuccess(res, {
      items: items.map((i) => ({
        ...i,
        currentQuantity: i.currentQuantity.toString(),
        minimumQuantity: i.minimumQuantity.toString(),
        isLowStock: toDecimal(i.currentQuantity).lte(toDecimal(i.minimumQuantity)),
      })),
      movements: movements.map((m) => ({
        ...m,
        quantity: m.quantity.toString(),
      })),
      alerts: alerts.map((a) => ({
        ...a,
        currentQuantityAtAlert: a.currentQuantityAtAlert.toString(),
        minimumQuantityAtAlert: a.minimumQuantityAtAlert.toString(),
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
