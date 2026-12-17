import { Router } from "express";
import { requireAuthContext } from "@/lib/auth-context";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import {
  createReceiptSchema,
  issueReceiptSchema,
  updatePaymentStatusSchema,
  updateReceiptDraftSchema,
  voidReceiptSchema,
} from "@/lib/validation";
import {
  buildReceiptFilterWhere,
  createReceiptDraft,
  issueReceipt,
  updateReceiptDraft,
  updateReceiptPaymentStatus,
  voidReceipt,
} from "@/services/receipt-service";
import { generateAndPersistReceiptPdf } from "@/services/pdf-service";
import { createSignedFileToken, privateFileExists, readPrivateFile } from "@/lib/storage";
import { extractExpressIp, sendError, sendSuccess } from "@/lib/http";

const router = Router();

function toUrlSearchParams(query: Record<string, unknown>): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (typeof v === "string" && v.length > 0) {
      sp.set(k, v);
    }
  }
  return sp;
}

router.get("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_VIEW");
    const params = toUrlSearchParams(req.query);
    const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
    const pageSize = Math.min(50, Math.max(1, Number.parseInt(params.get("pageSize") ?? "20", 10) || 20));
    const where = buildReceiptFilterWhere(ctx.temple.id, params);

    const [total, items] = await Promise.all([
      prisma.receipt.count({ where }),
      prisma.receipt.findMany({
        where,
        include: {
          category: { select: { id: true, name: true, tamilName: true } },
          issuedBy: { select: { id: true, name: true } },
        },
        orderBy: [{ createdAt: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return sendSuccess(res, {
      items: items.map((r) => ({ ...r, amount: r.amount.toString() })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_CREATE");
    const parsed = createReceiptSchema.parse(req.body);
    const receipt = await createReceiptDraft(
      ctx,
      {
        ...parsed,
        paymentDate: new Date(`${parsed.paymentDate.slice(0, 10)}T00:00:00.000Z`),
      },
      extractExpressIp(req)
    );
    return sendSuccess(res, { ...receipt, amount: receipt.amount.toString() }, 201);
  } catch (err) {
    return sendError(res, err);
  }
});

router.get("/:id", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_VIEW");
    const { id } = req.params;

    const receipt = await prisma.receipt.findFirst({
      where: { id, templeId: ctx.temple.id },
      include: {
        category: true,
        createdBy: { select: { id: true, name: true } },
        issuedBy: { select: { id: true, name: true } },
        voidedBy: { select: { id: true, name: true } },
        paymentStatusUpdatedBy: { select: { id: true, name: true } },
        signatorySnapshots: { orderBy: { role: "asc" } },
      },
    });
    if (!receipt) {
      throw new AppError(404, "Receipt not found.");
    }

    const auditHistory = await prisma.auditLog.findMany({
      where: {
        templeId: ctx.temple.id,
        entityType: "Receipt",
        entityId: receipt.id,
      },
      include: { actor: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    });

    const snapshotsWithToken = receipt.signatorySnapshots.map((s) => ({
      ...s,
      previewUrl: s.signatureFileKeySnapshot
        ? `/api/files?token=${encodeURIComponent(
            createSignedFileToken({
              key: s.signatureFileKeySnapshot,
              templeId: ctx.temple.id,
              userId: ctx.user.id,
            })
          )}`
        : null,
    }));

    return sendSuccess(res, {
      ...receipt,
      amount: receipt.amount.toString(),
      signatorySnapshots: snapshotsWithToken,
      auditHistory,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/:id", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_CREATE");
    const parsed = updateReceiptDraftSchema.parse(req.body);
    const updated = await updateReceiptDraft(
      ctx,
      req.params.id,
      {
        ...parsed,
        paymentDate: parsed.paymentDate
          ? new Date(`${parsed.paymentDate.slice(0, 10)}T00:00:00.000Z`)
          : undefined,
      },
      extractExpressIp(req)
    );
    return sendSuccess(res, { ...updated, amount: updated.amount.toString() });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/:id/issue", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_ISSUE");
    const parsed = issueReceiptSchema.parse(req.body);
    const result = await issueReceipt(ctx, req.params.id, parsed, extractExpressIp(req));
    return sendSuccess(res, {
      ...result,
      receipt: {
        ...result.receipt,
        amount: result.receipt.amount.toString(),
      },
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/:id/void", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_VOID");
    const parsed = voidReceiptSchema.parse(req.body);
    const updated = await voidReceipt(ctx, req.params.id, parsed.reason, extractExpressIp(req));
    return sendSuccess(res, { ...updated, amount: updated.amount.toString() });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/:id/payment-status", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_PAYMENT_UPDATE");
    const parsed = updatePaymentStatusSchema.parse(req.body);
    const updated = await updateReceiptPaymentStatus(
      ctx,
      req.params.id,
      parsed,
      extractExpressIp(req)
    );
    return sendSuccess(res, { ...updated, amount: updated.amount.toString() });
  } catch (err) {
    return sendError(res, err);
  }
});

router.get("/:id/pdf", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "RECEIPT_PDF_VIEW");
    const regenerate = req.query.regenerate === "1";
    const download = req.query.download === "1";

    let receipt = await prisma.receipt.findFirst({
      where: { id: req.params.id, templeId: ctx.temple.id },
    });
    if (!receipt) {
      throw new AppError(404, "Receipt not found.");
    }
    if (receipt.documentStatus === "DRAFT" || !receipt.receiptNumber) {
      throw new AppError(400, "A receipt must be issued before viewing its PDF.");
    }

    if (regenerate || !receipt.pdfFileKey || !(await privateFileExists(receipt.pdfFileKey))) {
      receipt = await generateAndPersistReceiptPdf(
        ctx.temple.id,
        receipt.id,
        ctx.user.id,
        extractExpressIp(req)
      );
    }

    if (!receipt.pdfFileKey) {
      throw new AppError(500, "Receipt PDF file could not be loaded.");
    }

    const bytes = await readPrivateFile(receipt.pdfFileKey);
    const filename = `${receipt.receiptNumber}.pdf`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${filename}"`
    );
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).send(bytes);
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
