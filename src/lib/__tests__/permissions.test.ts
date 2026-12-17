import { describe, expect, it } from "vitest";
import { hasPermission, PERMISSIONS, resolveEffectivePermissions } from "../permissions";

describe("role and permission resolution", () => {
  it("grants all permissions to SUPER_ADMIN", () => {
    const perms = resolveEffectivePermissions(["SUPER_ADMIN"]);
    for (const p of PERMISSIONS) {
      expect(hasPermission(perms, p)).toBe(true);
    }
  });

  it("restricts VIEWER from mutating receipts, signatories, stock, or users", () => {
    const perms = resolveEffectivePermissions(["VIEWER"]);
    expect(hasPermission(perms, "RECEIPT_VIEW")).toBe(true);
    expect(hasPermission(perms, "RECEIPT_PDF_VIEW")).toBe(true);
    expect(hasPermission(perms, "RECEIPT_CREATE")).toBe(false);
    expect(hasPermission(perms, "RECEIPT_ISSUE")).toBe(false);
    expect(hasPermission(perms, "RECEIPT_VOID")).toBe(false);
    expect(hasPermission(perms, "FINANCIAL_SUMMARY_VIEW")).toBe(false);
    expect(hasPermission(perms, "STOCK_MOVEMENT_RECORD")).toBe(false);
    expect(hasPermission(perms, "USER_MANAGE")).toBe(false);
  });

  it("grants TREASURER receipt, payment, stock, and alert permissions", () => {
    const perms = resolveEffectivePermissions(["TREASURER"]);
    expect(hasPermission(perms, "RECEIPT_ISSUE")).toBe(true);
    expect(hasPermission(perms, "RECEIPT_PAYMENT_UPDATE")).toBe(true);
    expect(hasPermission(perms, "RECEIPT_VOID")).toBe(true);
    expect(hasPermission(perms, "STOCK_MOVEMENT_RECORD")).toBe(true);
    expect(hasPermission(perms, "ALERT_ACKNOWLEDGE")).toBe(true);
    expect(hasPermission(perms, "USER_MANAGE")).toBe(false);
  });

  it("applies custom role overrides while combining multiple roles", () => {
    const perms = resolveEffectivePermissions(["SECRETARY", "VIEWER"], [
      { role: "SECRETARY", permission: "RECEIPT_PAYMENT_UPDATE", enabled: true },
      { role: "SECRETARY", permission: "RECEIPT_ISSUE", enabled: false },
    ]);
    expect(hasPermission(perms, "RECEIPT_PAYMENT_UPDATE")).toBe(true);
    expect(hasPermission(perms, "RECEIPT_ISSUE")).toBe(false);
  });
});
