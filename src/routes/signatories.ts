import { Router } from "express";
import multer from "multer";
import type { SignatoryRole } from "@prisma/client";
import { requireAuthContext } from "@/lib/auth-context";
import { AppError } from "@/lib/errors";
import { createSignatorySchema, updateSignatorySchema } from "@/lib/validation";
import {
  createSignatory,
  listSignatories,
  updateSignatory,
  uploadSignatureVersion,
} from "@/services/signatory-service";
import { createSignedFileToken } from "@/lib/storage";
import { extractExpressIp, sendError, sendSuccess } from "@/lib/http";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

router.get("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, ["SIGNATORY_VIEW", "RECEIPT_CREATE", "RECEIPT_ISSUE"]);
    const roleParam = typeof req.query.role === "string" ? (req.query.role as SignatoryRole) : undefined;
    const activeEligibleOnly = req.query.eligibleOnly === "1";

    const list = await listSignatories(ctx.temple.id, {
      role: roleParam,
      activeEligibleOnly,
    });

    const mapped = list.map((s) => ({
      ...s,
      signatureVersions: s.signatureVersions.map((v) => ({
        ...v,
        previewUrl: `/api/files?token=${encodeURIComponent(
          createSignedFileToken({
            key: v.fileKey,
            templeId: ctx.temple.id,
            userId: ctx.user.id,
          })
        )}`,
      })),
    }));

    return sendSuccess(res, mapped);
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "SIGNATORY_MANAGE");
    const parsed = createSignatorySchema.parse(req.body);
    const created = await createSignatory(
      ctx,
      {
        officerName: parsed.officerName,
        role: parsed.role,
        effectiveFrom: new Date(`${parsed.effectiveFrom.slice(0, 10)}T00:00:00.000Z`),
        effectiveTo: parsed.effectiveTo
          ? new Date(`${parsed.effectiveTo.slice(0, 10)}T23:59:59.999Z`)
          : null,
        isActive: parsed.isActive ?? true,
      },
      extractExpressIp(req)
    );
    return sendSuccess(res, created, 201);
  } catch (err) {
    return sendError(res, err);
  }
});

router.patch("/:id", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "SIGNATORY_MANAGE");
    const parsed = updateSignatorySchema.parse(req.body);
    const updated = await updateSignatory(
      ctx,
      req.params.id,
      {
        officerName: parsed.officerName,
        role: parsed.role,
        effectiveFrom: parsed.effectiveFrom
          ? new Date(`${parsed.effectiveFrom.slice(0, 10)}T00:00:00.000Z`)
          : undefined,
        effectiveTo:
          parsed.effectiveTo === undefined
            ? undefined
            : parsed.effectiveTo
            ? new Date(`${parsed.effectiveTo.slice(0, 10)}T23:59:59.999Z`)
            : null,
        isActive: parsed.isActive,
      },
      extractExpressIp(req)
    );
    return sendSuccess(res, updated);
  } catch (err) {
    return sendError(res, err);
  }
});

router.post("/:id/signature-versions", upload.single("file"), async (req, res) => {
  try {
    const ctx = await requireAuthContext(req, "SIGNATORY_MANAGE");
    if (!req.file) {
      throw new AppError(400, "Please choose a PNG or JPEG signature image file.");
    }

    const version = await uploadSignatureVersion(
      ctx,
      String(req.params.id),
      req.file.buffer,
      extractExpressIp(req)
    );

    return sendSuccess(
      res,
      {
        ...version,
        previewUrl: `/api/files?token=${encodeURIComponent(
          createSignedFileToken({
            key: version.fileKey,
            templeId: ctx.temple.id,
            userId: ctx.user.id,
          })
        )}`,
      },
      201
    );
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
