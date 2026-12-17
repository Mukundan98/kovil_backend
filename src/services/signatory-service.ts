import type { Signatory, SignatoryRole, SignatorySignatureVersion } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AppError, type AuthContext } from "@/lib/errors";
import { recordAuditEvent } from "@/lib/audit";
import { validateImageUpload, writePrivateFile } from "@/lib/storage";

export type SignatoryWithVersions = Signatory & {
  signatureVersions: SignatorySignatureVersion[];
};

export function isSignatoryEligibleAt(
  signatory: SignatoryWithVersions,
  expectedRole: SignatoryRole,
  templeId: string,
  atDate: Date = new Date()
): { eligible: boolean; reason?: string; activeSignature?: SignatorySignatureVersion } {
  if (signatory.templeId !== templeId) {
    return { eligible: false, reason: "The selected signatory does not belong to this temple." };
  }
  if (signatory.role !== expectedRole) {
    return {
      eligible: false,
      reason: `The selected officer does not hold the ${expectedRole.toLowerCase()} role.`,
    };
  }
  if (!signatory.isActive) {
    return {
      eligible: false,
      reason: "The selected signatory is no longer active. Please select an active officer.",
    };
  }

  // Compare calendar day boundaries safely
  const checkTime = atDate.getTime();
  if (signatory.effectiveFrom.getTime() > checkTime) {
    return {
      eligible: false,
      reason: `Signatory ${signatory.officerName} is not yet effective.`,
    };
  }
  if (signatory.effectiveTo && signatory.effectiveTo.getTime() < checkTime) {
    return {
      eligible: false,
      reason: `Signatory ${signatory.officerName}'s effective term has ended.`,
    };
  }

  const latestVersion = [...signatory.signatureVersions].sort(
    (a, b) => b.versionNumber - a.versionNumber
  )[0];
  if (!latestVersion) {
    return {
      eligible: false,
      reason: `Signatory ${signatory.officerName} does not have an approved signature uploaded.`,
    };
  }

  return { eligible: true, activeSignature: latestVersion };
}

export async function listSignatories(
  templeId: string,
  options?: { role?: SignatoryRole; activeEligibleOnly?: boolean }
) {
  const rows = await prisma.signatory.findMany({
    where: {
      templeId,
      ...(options?.role ? { role: options.role } : {}),
    },
    include: {
      signatureVersions: {
        orderBy: { versionNumber: "desc" },
      },
    },
    orderBy: [{ role: "asc" }, { officerName: "asc" }],
  });

  if (options?.activeEligibleOnly && options.role) {
    const now = new Date();
    return rows.filter((s) => isSignatoryEligibleAt(s, options.role!, templeId, now).eligible);
  }

  if (options?.activeEligibleOnly) {
    const now = new Date();
    return rows.filter((s) => isSignatoryEligibleAt(s, s.role, templeId, now).eligible);
  }

  return rows;
}

export async function createSignatory(
  ctx: AuthContext,
  input: {
    officerName: string;
    role: SignatoryRole;
    effectiveFrom: Date;
    effectiveTo?: Date | null;
    isActive?: boolean;
  },
  ipAddress?: string | null
) {
  if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
    throw new AppError(400, "Effective-to date cannot be earlier than effective-from date.");
  }

  const created = await prisma.$transaction(async (tx) => {
    const signatory = await tx.signatory.create({
      data: {
        templeId: ctx.temple.id,
        officerName: input.officerName,
        role: input.role,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo ?? null,
        isActive: input.isActive ?? true,
        createdByUserId: ctx.user.id,
      },
      include: { signatureVersions: true },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "SIGNATORY_CREATED",
        entityType: "Signatory",
        entityId: signatory.id,
        afterData: {
          officerName: signatory.officerName,
          role: signatory.role,
          isActive: signatory.isActive,
          effectiveFrom: signatory.effectiveFrom.toISOString(),
          effectiveTo: signatory.effectiveTo?.toISOString() ?? null,
        },
        ipAddress,
      },
      tx
    );

    return signatory;
  });

  return created;
}

export async function updateSignatory(
  ctx: AuthContext,
  signatoryId: string,
  input: {
    officerName?: string;
    role?: SignatoryRole;
    effectiveFrom?: Date;
    effectiveTo?: Date | null;
    isActive?: boolean;
  },
  ipAddress?: string | null
) {
  const existing = await prisma.signatory.findFirst({
    where: { id: signatoryId, templeId: ctx.temple.id },
  });
  if (!existing) {
    throw new AppError(404, "Signatory not found.");
  }

  const nextFrom = input.effectiveFrom ?? existing.effectiveFrom;
  const nextTo = input.effectiveTo === undefined ? existing.effectiveTo : input.effectiveTo;
  if (nextTo && nextTo < nextFrom) {
    throw new AppError(400, "Effective-to date cannot be earlier than effective-from date.");
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.signatory.update({
      where: { id: existing.id },
      data: {
        officerName: input.officerName ?? existing.officerName,
        role: input.role ?? existing.role,
        effectiveFrom: nextFrom,
        effectiveTo: nextTo,
        isActive: input.isActive ?? existing.isActive,
      },
      include: {
        signatureVersions: { orderBy: { versionNumber: "desc" } },
      },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: existing.isActive && input.isActive === false ? "SIGNATORY_DEACTIVATED" : "SIGNATORY_UPDATED",
        entityType: "Signatory",
        entityId: updated.id,
        beforeData: {
          officerName: existing.officerName,
          role: existing.role,
          isActive: existing.isActive,
          effectiveFrom: existing.effectiveFrom.toISOString(),
          effectiveTo: existing.effectiveTo?.toISOString() ?? null,
        },
        afterData: {
          officerName: updated.officerName,
          role: updated.role,
          isActive: updated.isActive,
          effectiveFrom: updated.effectiveFrom.toISOString(),
          effectiveTo: updated.effectiveTo?.toISOString() ?? null,
        },
        ipAddress,
      },
      tx
    );

    return updated;
  });
}

export async function uploadSignatureVersion(
  ctx: AuthContext,
  signatoryId: string,
  fileBuffer: Buffer,
  ipAddress?: string | null
) {
  const existing = await prisma.signatory.findFirst({
    where: { id: signatoryId, templeId: ctx.temple.id },
    include: {
      signatureVersions: { orderBy: { versionNumber: "desc" } },
    },
  });
  if (!existing) {
    throw new AppError(404, "Signatory not found.");
  }

  let validated: { mimeType: "image/png" | "image/jpeg"; ext: "png" | "jpg" };
  try {
    validated = validateImageUpload(fileBuffer);
  } catch (err) {
    throw new AppError(400, err instanceof Error ? err.message : "Invalid image upload.");
  }

  const nextVersion = (existing.signatureVersions[0]?.versionNumber ?? 0) + 1;
  const storageKey = `temples/${ctx.temple.id}/signatures/${existing.id}/v${nextVersion}-${Date.now()}.${validated.ext}`;
  await writePrivateFile(storageKey, fileBuffer);

  const now = new Date();

  return prisma.$transaction(async (tx) => {
    // Close out previous active version effectiveTo without deleting or overwriting it
    if (existing.signatureVersions[0] && !existing.signatureVersions[0].effectiveTo) {
      await tx.signatorySignatureVersion.update({
        where: { id: existing.signatureVersions[0].id },
        data: { effectiveTo: now },
      });
    }

    const version = await tx.signatorySignatureVersion.create({
      data: {
        signatoryId: existing.id,
        fileKey: storageKey,
        mimeType: validated.mimeType,
        versionNumber: nextVersion,
        effectiveFrom: now,
        uploadedByUserId: ctx.user.id,
      },
    });

    await recordAuditEvent(
      {
        templeId: ctx.temple.id,
        actorUserId: ctx.user.id,
        action: "SIGNATURE_VERSION_UPLOADED",
        entityType: "Signatory",
        entityId: existing.id,
        afterData: {
          signatoryId: existing.id,
          officerName: existing.officerName,
          versionNumber: version.versionNumber,
          mimeType: version.mimeType,
        },
        ipAddress,
      },
      tx
    );

    return version;
  });
}
