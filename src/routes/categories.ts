import { Router } from "express";
import { requireAuthContext } from "@/lib/auth-context";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import { createCategorySchema, updateCategorySchema } from "@/lib/validation";
import { recordAuditEvent } from "@/lib/audit";
import { extractExpressIp, sendError, sendSuccess } from "@/lib/http";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_VIEW");
    const activeOnly = req.query.activeOnly === "1";

    const categories = await prisma.receiptCategory.findMany({
      where: {
        templeId: ctx.temple.id,
        ...(activeOnly ? { isActive: true } : {}),
      },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    });

    return sendSuccess(res, categories);
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "CATEGORY_MANAGE");
    const parsed = createCategorySchema.parse(req.body);

    const existing = await prisma.receiptCategory.findFirst({
      where: { templeId: ctx.temple.id, name: parsed.name },
    });
    if (existing) {
      throw new AppError(409, "A receipt category with this name already exists.");
    }

    const created = await prisma.$transaction(async (tx) => {
      const cat = await tx.receiptCategory.create({
        data: {
          templeId: ctx.temple.id,
          name: parsed.name,
          tamilName: parsed.tamilName || null,
          description: parsed.description || null,
          sortOrder: parsed.sortOrder ?? 0,
        },
      });

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "RECEIPT_CATEGORY_CREATED",
          entityType: "ReceiptCategory",
          entityId: cat.id,
          afterData: { name: cat.name, tamilName: cat.tamilName, sortOrder: cat.sortOrder },
          ipAddress: extractExpressIp(req),
        },
        tx
      );

      return cat;
    });

    return sendSuccess(res, created, 201);
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/:id", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "CATEGORY_MANAGE");
    const parsed = updateCategorySchema.parse(req.body);

    const existing = await prisma.receiptCategory.findFirst({
      where: { id: req.params.id, templeId: ctx.temple.id },
    });
    if (!existing) {
      throw new AppError(404, "Receipt category not found.");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const cat = await tx.receiptCategory.update({
        where: { id: existing.id },
        data: {
          name: parsed.name ?? existing.name,
          tamilName: parsed.tamilName === undefined ? existing.tamilName : parsed.tamilName,
          description: parsed.description === undefined ? existing.description : parsed.description,
          sortOrder: parsed.sortOrder ?? existing.sortOrder,
          isActive: parsed.isActive ?? existing.isActive,
        },
      });

      await recordAuditEvent(
        {
          templeId: ctx.temple.id,
          actorUserId: ctx.user.id,
          action: "RECEIPT_CATEGORY_UPDATED",
          entityType: "ReceiptCategory",
          entityId: cat.id,
          beforeData: { name: existing.name, isActive: existing.isActive },
          afterData: { name: cat.name, isActive: cat.isActive },
          ipAddress: extractExpressIp(req),
        },
        tx
      );

      return cat;
    });

    return sendSuccess(res, updated);
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
