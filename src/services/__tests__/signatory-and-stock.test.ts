import { describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";
import { isSignatoryEligibleAt, type SignatoryWithVersions } from "@/services/signatory-service";
import { computeNextStockBalance, evaluateLowStockAlertEpisode } from "@/services/stock-service";
import type { DbClient } from "@/lib/audit";

describe("signatory eligibility validation", () => {
  const baseSignatory: SignatoryWithVersions = {
    id: "sig_1",
    templeId: "temple_1",
    officerName: "R. Selvarajah",
    role: "PRESIDENT",
    isActive: true,
    effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    effectiveTo: new Date("2026-12-31T23:59:59.000Z"),
    createdByUserId: "u1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    signatureVersions: [
      {
        id: "ver_1",
        signatoryId: "sig_1",
        fileKey: "temples/temple_1/signatures/sig_1/v1.png",
        mimeType: "image/png",
        versionNumber: 1,
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        effectiveTo: null,
        uploadedByUserId: "u1",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  };

  it("allows an active, in-date signatory with a signature version", () => {
    const res = isSignatoryEligibleAt(
      baseSignatory,
      "PRESIDENT",
      "temple_1",
      new Date("2026-06-15T10:00:00.000Z")
    );
    expect(res.eligible).toBe(true);
    expect(res.activeSignature?.id).toBe("ver_1");
  });

  it("rejects inactive, wrong-role, wrong-temple, and expired signatories", () => {
    expect(
      isSignatoryEligibleAt(
        { ...baseSignatory, isActive: false },
        "PRESIDENT",
        "temple_1",
        new Date("2026-06-15T10:00:00.000Z")
      ).eligible
    ).toBe(false);

    expect(
      isSignatoryEligibleAt(
        baseSignatory,
        "TREASURER",
        "temple_1",
        new Date("2026-06-15T10:00:00.000Z")
      ).eligible
    ).toBe(false);

    expect(
      isSignatoryEligibleAt(
        baseSignatory,
        "PRESIDENT",
        "temple_other",
        new Date("2026-06-15T10:00:00.000Z")
      ).eligible
    ).toBe(false);

    expect(
      isSignatoryEligibleAt(
        baseSignatory,
        "PRESIDENT",
        "temple_1",
        new Date("2027-01-02T00:00:00.000Z")
      ).eligible
    ).toBe(false);
  });
});

describe("stock balance & low-stock alert episode lifecycle", () => {
  it("computes balances cleanly for all movement types", () => {
    expect(computeNextStockBalance("10.000", "RECEIVED", "5.500").toFixed(3)).toBe("15.500");
    expect(computeNextStockBalance("10.000", "USED", "2.250").toFixed(3)).toBe("7.750");
    expect(computeNextStockBalance("10.000", "ADJUSTMENT_IN", "1.000").toFixed(3)).toBe("11.000");
    expect(computeNextStockBalance("10.000", "ADJUSTMENT_OUT", "3.000").toFixed(3)).toBe("7.000");
  });

  it("creates one alert on low stock, avoids duplicates, and resolves when replenished", async () => {
    const createAlert = vi.fn().mockResolvedValue({ id: "alert_1" });
    const updateManyAlerts = vi.fn().mockResolvedValue({ count: 1 });
    const createAudit = vi.fn().mockResolvedValue({ id: "audit_1" });

    const mockTx = {
      lowStockAlert: {
        findFirst: vi.fn(),
        create: createAlert,
        updateMany: updateManyAlerts,
      },
      templeMembership: {
        findMany: vi.fn().mockResolvedValue([{ userId: "u_pres" }, { userId: "u_treas" }]),
      },
      auditLog: {
        create: createAudit,
      },
    } as unknown as DbClient;

    // 1. Falls to threshold -> creates alert
    (mockTx.lowStockAlert.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const first = await evaluateLowStockAlertEpisode(mockTx, {
      templeId: "t1",
      stockItem: { id: "s1", name: "Camphor", minimumQuantity: new Decimal("10.000") },
      newQuantity: new Decimal("10.000"),
      actorUserId: "u_treas",
    });
    expect(first.alertAction).toBe("CREATED");
    expect(createAlert).toHaveBeenCalledTimes(1);

    // 2. Drops lower while still unresolved -> no duplicate alert created
    (mockTx.lowStockAlert.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: "alert_1",
      status: "ACTIVE",
    });
    const second = await evaluateLowStockAlertEpisode(mockTx, {
      templeId: "t1",
      stockItem: { id: "s1", name: "Camphor", minimumQuantity: new Decimal("10.000") },
      newQuantity: new Decimal("4.000"),
      actorUserId: "u_treas",
    });
    expect(second.alertAction).toBe("UNCHANGED");
    expect(createAlert).toHaveBeenCalledTimes(1);

    // 3. Replenished above threshold -> resolves alert
    (mockTx.lowStockAlert.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: "alert_1",
      status: "ACTIVE",
    });
    const third = await evaluateLowStockAlertEpisode(mockTx, {
      templeId: "t1",
      stockItem: { id: "s1", name: "Camphor", minimumQuantity: new Decimal("10.000") },
      newQuantity: new Decimal("15.000"),
      actorUserId: "u_treas",
    });
    expect(third.alertAction).toBe("RESOLVED");
    expect(updateManyAlerts).toHaveBeenCalledTimes(1);
  });
});
