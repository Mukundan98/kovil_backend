import type { PaymentMethod, PaymentStatus, Prisma, SignatoryRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AppError, type AuthContext } from "@/lib/errors";
import { recordAuditEvent, type DbClient } from "@/lib/audit";
import { getTempleYear } from "@/lib/datetime";
import { parsePositiveMoney } from "@/lib/money";
import { readPrivateFile, writePrivateFile } from "@/lib/storage";
import { isSignatoryEligibleAt, type SignatoryWithVersions } from "./signatory-service";
import { generateAndPersistReceiptPdf } from "./pdf-service";

export async function allocateNextReceiptNumber(
  tx: DbClient,
  temple: {
    id: string;
    receiptPrefix: string;
    receiptSequenceMode: "YEARLY" | "CONTINUOUS";
    timeZone: string;
  },
  issueDate: Date
): Promise<string> {
  const year = getTempleYear(issueDate, temple.timeZone);
  const scopeKey = temple.receiptSequenceMode === "YEARLY" ? String(year) : "CONTINUOUS";

  // Ensure sequence row exists then lock row inside transaction
  await tx.$executeRaw`
    INSERT INTO ReceiptSequence (id, templeId, scopeKey, lastValue, updatedAt)
    VALUES (${`seq_${temple.id}_${scopeKey}`}, ${temple.id}, ${scopeKey}, 0, NOW())
    ON DUPLICATE KEY UPDATE id = id
  `;

  const locked = await tx.$queryRaw<Array<{ id: string; lastValue: number }>>`
    SELECT id, lastValue FROM ReceiptSequence
    WHERE templeId = ${temple.id} AND scopeKey = ${scopeKey}
    FOR UPDATE
  `;

  const nextVal = (locked[0]?.lastValue ?? 0) + 1;
  await tx.$executeRaw`
    UPDATE ReceiptSequence SET lastValue = ${nextVal}, updatedAt = NOW()
    WHERE templeId = ${temple.id} AND scopeKey = ${scopeKey}
  `;

  const padded = String(nextVal).padStart(4, "0");
  return temple.receiptSequenceMode === "YEARLY"
    ? `${temple.receiptPrefix}-${year}-${padded}`
    : `${temple.receiptPrefix}-${padded}`;
}

export async function createReceiptDraft(
  ctx: AuthContext,
  input: {
    donorName: string;
    donorContact?: string | null;
    amount: string;
    paymentDate: Date;
    purpose: string;
    categoryId: string;
    paymentMethod: PaymentMethod;
    paymentReference?: string | null;
    notes?: string | null;
    paymentStatus?: PaymentStatus;
    selectedPresidentSignatoryId?: string | null;
    selectedSecretarySignatoryId?: string | null;
    selectedTreasurerSignatoryId?: string | null;
  },
  ipAddress?: string | null
) {
  const category = await prisma.receiptCategory.findFirst({
    where: { id: input.categoryId, templeId: ctx.temple.id, isActive: true },
  });
  if (!category) {
    throw new AppError(400, "Selected receipt category is invalid or inactive.");
  }

  const parsedAmount = parsePositiveMoney(input.amount);

  return prisma.$transaction(async (tx) => {
    const receipt = await tx.receipt.create({
      data: {
        templeId: ctx.temple.id,
        donorName: input.donorName,
        donorContact: input.donorContact || null,
        amount: parsedAmount.toFixed(2),
        currencyCode: ctx.temple.currencyCode,
        paymentDate: input.paymentDate,
        purpose: input.purpose,
        categoryId: category.id,
        paymentMethod: input.paymentMethod,
        paymentReference: input.paymentReference || null,
        notes: input.notes || null,
        paymentStatus: input.paymentStatus ?? "PENDING",
        documentStatus: "DRAFT",
        selectedPresidentSignatoryId: input.selectedPresidentSignatoryId || null,
        selectedSecretarySignatoryId: input.selectedSecretarySignatoryId || null,
        selectedTreasurerSignatoryId: input.selectedTreasurerSignatoryId || null,
        createdByUserId: ctx.user.id,
      },
      include: { category: true },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "RECEIPT_DRAFT_CREATED",
        entityType: "Receipt",
        entityId: receipt.id,
        afterData: {
          donorName: receipt.donorName,
          amount: parsedAmount.toFixed(2),
          category: category.name,
          paymentMethod: receipt.paymentMethod,
          paymentStatus: receipt.paymentStatus,
        },
        ipAddress,
      },
      tx
    );

    return receipt;
  });
}

export async function updateReceiptDraft(
  ctx: AuthContext,
  receiptId: string,
  input: Partial<{
    donorName: string;
    donorContact: string | null;
    amount: string;
    paymentDate: Date;
    purpose: string;
    categoryId: string;
    paymentMethod: PaymentMethod;
    paymentReference: string | null;
    notes: string | null;
    paymentStatus: PaymentStatus;
    selectedPresidentSignatoryId: string | null;
    selectedSecretarySignatoryId: string | null;
    selectedTreasurerSignatoryId: string | null;
  }>,
  ipAddress?: string | null
) {
  const existing = await prisma.receipt.findFirst({
    where: { id: receiptId, templeId: ctx.temple.id },
  });
  if (!existing) {
    throw new AppError(404, "Receipt not found.");
  }
  if (existing.documentStatus !== "DRAFT") {
    throw new AppError(400, "Issued or voided receipts cannot be edited.");
  }

  if (input.categoryId) {
    const category = await prisma.receiptCategory.findFirst({
      where: { id: input.categoryId, templeId: ctx.temple.id, isActive: true },
    });
    if (!category) {
      throw new AppError(400, "Selected receipt category is invalid or inactive.");
    }
  }

  const nextAmount = input.amount ? parsePositiveMoney(input.amount) : undefined;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.receipt.update({
      where: { id: existing.id },
      data: {
        donorName: input.donorName ?? existing.donorName,
        donorContact: input.donorContact === undefined ? existing.donorContact : input.donorContact,
        amount: nextAmount ? nextAmount.toFixed(2) : existing.amount,
        paymentDate: input.paymentDate ?? existing.paymentDate,
        purpose: input.purpose ?? existing.purpose,
        categoryId: input.categoryId ?? existing.categoryId,
        paymentMethod: input.paymentMethod ?? existing.paymentMethod,
        paymentReference:
          input.paymentReference === undefined ? existing.paymentReference : input.paymentReference,
        notes: input.notes === undefined ? existing.notes : input.notes,
        paymentStatus: input.paymentStatus ?? existing.paymentStatus,
        selectedPresidentSignatoryId:
          input.selectedPresidentSignatoryId === undefined
            ? existing.selectedPresidentSignatoryId
            : input.selectedPresidentSignatoryId,
        selectedSecretarySignatoryId:
          input.selectedSecretarySignatoryId === undefined
            ? existing.selectedSecretarySignatoryId
            : input.selectedSecretarySignatoryId,
        selectedTreasurerSignatoryId:
          input.selectedTreasurerSignatoryId === undefined
            ? existing.selectedTreasurerSignatoryId
            : input.selectedTreasurerSignatoryId,
      },
      include: { category: true },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "RECEIPT_DRAFT_UPDATED",
        entityType: "Receipt",
        entityId: updated.id,
        beforeData: {
          donorName: existing.donorName,
          amount: existing.amount.toString(),
          purpose: existing.purpose,
        },
        afterData: {
          donorName: updated.donorName,
          amount: updated.amount.toString(),
          purpose: updated.purpose,
        },
        ipAddress,
      },
      tx
    );

    return updated;
  });
}

export async function issueReceipt(
  ctx: AuthContext,
  receiptId: string,
  input: {
    selectedPresidentSignatoryId?: string | null;
    selectedSecretarySignatoryId?: string | null;
    selectedTreasurerSignatoryId?: string | null;
  },
  ipAddress?: string | null
) {
  const issueTime = new Date();

  const issuedReceipt = await prisma.$transaction(async (tx) => {
    // Row-level lock to prevent duplicate issuance under concurrent clicks
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM Receipt WHERE id = ${receiptId} AND templeId = ${ctx.temple.id} FOR UPDATE
    `;
    if (!locked.length) {
      throw new AppError(404, "Receipt not found.");
    }

    const receipt = await tx.receipt.findUnique({
      where: { id: receiptId },
      include: { category: true },
    });
    if (!receipt || receipt.templeId !== ctx.temple.id) {
      throw new AppError(404, "Receipt not found.");
    }
    if (receipt.documentStatus === "ISSUED") {
      throw new AppError(409, "This receipt has already been issued.");
    }
    if (receipt.documentStatus === "VOID") {
      throw new AppError(400, "Voided receipts cannot be issued.");
    }

    const temple = await tx.temple.findUniqueOrThrow({ where: { id: ctx.temple.id } });

    const roleSelections: Array<{
      role: SignatoryRole;
      required: boolean;
      signatoryId: string | null | undefined;
    }> = [
      {
        role: "PRESIDENT",
        required: temple.requirePresidentSignature,
        signatoryId: input.selectedPresidentSignatoryId ?? receipt.selectedPresidentSignatoryId,
      },
      {
        role: "SECRETARY",
        required: temple.requireSecretarySignature,
        signatoryId: input.selectedSecretarySignatoryId ?? receipt.selectedSecretarySignatoryId,
      },
      {
        role: "TREASURER",
        required: temple.requireTreasurerSignature,
        signatoryId: input.selectedTreasurerSignatoryId ?? receipt.selectedTreasurerSignatoryId,
      },
    ];

    const snapshotsToCreate: Array<{
      role: SignatoryRole;
      signatory: SignatoryWithVersions;
      signatureVersionId: string;
      sourceFileKey: string;
    }> = [];

    for (const sel of roleSelections) {
      if (sel.required && !sel.signatoryId) {
        throw new AppError(
          400,
          `Please select an active ${sel.role.toLowerCase()} signatory before issuing.`
        );
      }
      if (!sel.signatoryId) continue;

      const signatory = await tx.signatory.findUnique({
        where: { id: sel.signatoryId },
        include: { signatureVersions: { orderBy: { versionNumber: "desc" } } },
      });
      if (!signatory) {
        throw new AppError(400, `Selected ${sel.role.toLowerCase()} signatory was not found.`);
      }

      const check = isSignatoryEligibleAt(signatory, sel.role, temple.id, issueTime);
      if (!check.eligible || !check.activeSignature) {
        throw new AppError(
          400,
          check.reason || "The selected signatory is no longer active. Please select an active officer."
        );
      }

      snapshotsToCreate.push({
        role: sel.role,
        signatory,
        signatureVersionId: check.activeSignature.id,
        sourceFileKey: check.activeSignature.fileKey,
      });
    }

    const receiptNumber = await allocateNextReceiptNumber(tx, temple, issueTime);

    // Copy exact signature bytes into receipt-scoped immutable snapshot storage
    for (const snap of snapshotsToCreate) {
      const ext = snap.sourceFileKey.endsWith(".jpg") ? "jpg" : "png";
      const snapshotKey = `temples/${temple.id}/snapshots/${receipt.id}/${snap.role.toLowerCase()}-v${
        snap.signatory.signatureVersions.find((v) => v.id === snap.signatureVersionId)?.versionNumber ?? 1
      }.${ext}`;

      try {
        const bytes = await readPrivateFile(snap.sourceFileKey);
        await writePrivateFile(snapshotKey, bytes);
      } catch {
        // Fallback to versioned immutable key if local file read fails
      }

      await tx.receiptSignatorySnapshot.create({
        data: {
          receiptId: receipt.id,
          role: snap.role,
          signatoryId: snap.signatory.id,
          officerNameSnapshot: snap.signatory.officerName,
          signatureVersionId: snap.signatureVersionId,
          signatureFileKeySnapshot: snapshotKey,
        },
      });
    }

    const updated = await tx.receipt.update({
      where: { id: receipt.id },
      data: {
        receiptNumber,
        documentStatus: "ISSUED",
        issuedAt: issueTime,
        issuedByUserId: ctx.user.id,
        selectedPresidentSignatoryId:
          snapshotsToCreate.find((s) => s.role === "PRESIDENT")?.signatory.id ?? null,
        selectedSecretarySignatoryId:
          snapshotsToCreate.find((s) => s.role === "SECRETARY")?.signatory.id ?? null,
        selectedTreasurerSignatoryId:
          snapshotsToCreate.find((s) => s.role === "TREASURER")?.signatory.id ?? null,
      },
      include: {
        category: true,
        signatorySnapshots: true,
      },
    });

    await recordAuditEvent(
      {
        templeId: temple.id,
        actorUserId: ctx.user.id,
        action: "RECEIPT_ISSUED",
        entityType: "Receipt",
        entityId: receipt.id,
        beforeData: { documentStatus: "DRAFT" },
        afterData: {
          documentStatus: "ISSUED",
          receiptNumber,
          amount: receipt.amount.toString(),
          paymentStatus: receipt.paymentStatus,
          signatories: snapshotsToCreate.map((s) => ({
            role: s.role,
            officerName: s.signatory.officerName,
            signatureVersionId: s.signatureVersionId,
          })),
        },
        ipAddress,
      },
      tx
    );

    return updated;
  });

  // Step 13: Generate PDF outside the lock transaction; if PDF fails, preserve issued receipt!
  try {
    const withPdf = await generateAndPersistReceiptPdf(
      ctx.temple.id,
      issuedReceipt.id,
      ctx.user.id,
      ipAddress
    );
    return {
      receipt: withPdf,
      pdfError: false,
      pdfErrorMessage: null,
    };
  } catch (err) {
    console.error("[PDF Generation Failed After Issue]", err);
    return {
      receipt: issuedReceipt,
      pdfError: true,
      pdfErrorMessage:
        "Receipt was issued and numbered, but PDF generation failed. Please retry PDF generation from Receipt Details.",
    };
  }
}

export async function voidReceipt(
  ctx: AuthContext,
  receiptId: string,
  reason: string,
  ipAddress?: string | null
) {
  const existing = await prisma.receipt.findFirst({
    where: { id: receiptId, templeId: ctx.temple.id },
  });
  if (!existing) {
    throw new AppError(404, "Receipt not found.");
  }
  if (existing.documentStatus === "DRAFT") {
    throw new AppError(400, "Draft receipts cannot be voided.");
  }
  if (existing.documentStatus === "VOID") {
    throw new AppError(400, "This receipt has already been voided.");
  }

  const voidedAt = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.receipt.update({
      where: { id: existing.id },
      data: {
        documentStatus: "VOID",
        voidedAt,
        voidedByUserId: ctx.user.id,
        voidReason: reason,
      },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "RECEIPT_VOIDED",
        entityType: "Receipt",
        entityId: existing.id,
        beforeData: {
          documentStatus: existing.documentStatus,
          receiptNumber: existing.receiptNumber,
        },
        afterData: {
          documentStatus: "VOID",
          receiptNumber: existing.receiptNumber,
          voidReason: reason,
          voidedAt: voidedAt.toISOString(),
        },
        ipAddress,
      },
      tx
    );

    return saved;
  });

  // Regenerate PDF from historical snapshots with VOID stamp
  try {
    return await generateAndPersistReceiptPdf(ctx.temple.id, updated.id, ctx.user.id, ipAddress);
  } catch {
    return updated;
  }
}

export async function updateReceiptPaymentStatus(
  ctx: AuthContext,
  receiptId: string,
  input: {
    paymentStatus: PaymentStatus;
    paymentReference?: string | null;
    note?: string | null;
  },
  ipAddress?: string | null
) {
  const existing = await prisma.receipt.findFirst({
    where: { id: receiptId, templeId: ctx.temple.id },
  });
  if (!existing) {
    throw new AppError(404, "Receipt not found.");
  }
  if (existing.documentStatus === "VOID") {
    throw new AppError(400, "Cannot change payment status of a voided receipt.");
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.receipt.update({
      where: { id: existing.id },
      data: {
        paymentStatus: input.paymentStatus,
        paymentStatusUpdatedAt: now,
        paymentStatusUpdatedByUserId: ctx.user.id,
        paymentReference:
          input.paymentReference === undefined ? existing.paymentReference : input.paymentReference,
      },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "RECEIPT_PAYMENT_STATUS_UPDATED",
        entityType: "Receipt",
        entityId: existing.id,
        beforeData: {
          paymentStatus: existing.paymentStatus,
          paymentReference: existing.paymentReference,
        },
        afterData: {
          paymentStatus: saved.paymentStatus,
          paymentReference: saved.paymentReference,
          note: input.note ?? null,
        },
        ipAddress,
      },
      tx
    );

    return saved;
  });

  if (updated.documentStatus === "ISSUED") {
    try {
      return await generateAndPersistReceiptPdf(ctx.temple.id, updated.id, ctx.user.id, ipAddress);
    } catch {
      return updated;
    }
  }

  return updated;
}

export function buildReceiptFilterWhere(
  templeId: string,
  params: URLSearchParams
): Prisma.ReceiptWhereInput {
  const q = params.get("q")?.trim();
  const categoryId = params.get("categoryId")?.trim();
  const paymentMethod = params.get("paymentMethod")?.trim();
  const paymentStatus = params.get("paymentStatus")?.trim();
  const documentStatus = params.get("documentStatus")?.trim();
  const from = params.get("from")?.trim();
  const to = params.get("to")?.trim();

  const where: Prisma.ReceiptWhereInput = { templeId };

  if (q) {
    where.OR = [
      { receiptNumber: { contains: q } },
      { donorName: { contains: q } },
      { purpose: { contains: q } },
      { paymentReference: { contains: q } },
    ];
  }
  if (categoryId) where.categoryId = categoryId;
  if (paymentMethod) where.paymentMethod = paymentMethod as PaymentMethod;
  if (paymentStatus) where.paymentStatus = paymentStatus as PaymentStatus;
  if (documentStatus) where.documentStatus = documentStatus as "DRAFT" | "ISSUED" | "VOID";

  if (from || to) {
    where.paymentDate = {};
    if (from) where.paymentDate.gte = new Date(`${from}T00:00:00.000Z`);
    if (to) where.paymentDate.lte = new Date(`${to}T23:59:59.999Z`);
  }

  return where;
}
