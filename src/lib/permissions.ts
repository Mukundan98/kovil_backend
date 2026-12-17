import type { TempleRole } from "@prisma/client";

export const PERMISSIONS = [
  "DASHBOARD_VIEW",
  "FINANCIAL_SUMMARY_VIEW",
  "RECEIPT_VIEW",
  "RECEIPT_CREATE",
  "RECEIPT_ISSUE",
  "RECEIPT_VOID",
  "RECEIPT_PAYMENT_UPDATE",
  "RECEIPT_PDF_VIEW",
  "CATEGORY_MANAGE",
  "SIGNATORY_VIEW",
  "SIGNATORY_MANAGE",
  "STOCK_VIEW",
  "STOCK_MANAGE",
  "STOCK_MOVEMENT_RECORD",
  "ALERT_VIEW",
  "ALERT_ACKNOWLEDGE",
  "REPORT_VIEW",
  "REPORT_EXPORT",
  "USER_MANAGE",
  "AUDIT_VIEW",
  "TEMPLE_SETTINGS_MANAGE",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<Permission, string> = {
  DASHBOARD_VIEW: "View dashboard",
  FINANCIAL_SUMMARY_VIEW: "View financial totals & summaries",
  RECEIPT_VIEW: "View receipts",
  RECEIPT_CREATE: "Create & edit draft receipts",
  RECEIPT_ISSUE: "Issue official receipts",
  RECEIPT_VOID: "Void issued receipts",
  RECEIPT_PAYMENT_UPDATE: "Update receipt payment status",
  RECEIPT_PDF_VIEW: "View & download receipt PDFs",
  CATEGORY_MANAGE: "Manage receipt categories",
  SIGNATORY_VIEW: "View signatories",
  SIGNATORY_MANAGE: "Manage signatories & signature versions",
  STOCK_VIEW: "View stock items & movements",
  STOCK_MANAGE: "Add & update stock items",
  STOCK_MOVEMENT_RECORD: "Record stock received, used, or adjusted",
  ALERT_VIEW: "View low-stock alerts",
  ALERT_ACKNOWLEDGE: "Acknowledge low-stock alerts",
  REPORT_VIEW: "View reports",
  REPORT_EXPORT: "Export CSV reports",
  USER_MANAGE: "Manage users, roles & permissions",
  AUDIT_VIEW: "View audit log",
  TEMPLE_SETTINGS_MANAGE: "Manage temple settings",
};

export const DEFAULT_ROLE_PERMISSIONS: Record<TempleRole, readonly Permission[]> = {
  SUPER_ADMIN: [...PERMISSIONS],
  TREASURER: [
    "DASHBOARD_VIEW",
    "FINANCIAL_SUMMARY_VIEW",
    "RECEIPT_VIEW",
    "RECEIPT_CREATE",
    "RECEIPT_ISSUE",
    "RECEIPT_VOID",
    "RECEIPT_PAYMENT_UPDATE",
    "RECEIPT_PDF_VIEW",
    "CATEGORY_MANAGE",
    "SIGNATORY_VIEW",
    "STOCK_VIEW",
    "STOCK_MANAGE",
    "STOCK_MOVEMENT_RECORD",
    "ALERT_VIEW",
    "ALERT_ACKNOWLEDGE",
    "REPORT_VIEW",
    "REPORT_EXPORT",
    "AUDIT_VIEW",
  ],
  SECRETARY: [
    "DASHBOARD_VIEW",
    "FINANCIAL_SUMMARY_VIEW",
    "RECEIPT_VIEW",
    "RECEIPT_CREATE",
    "RECEIPT_ISSUE",
    "RECEIPT_PDF_VIEW",
    "SIGNATORY_VIEW",
    "STOCK_VIEW",
    "STOCK_MOVEMENT_RECORD",
    "ALERT_VIEW",
    "ALERT_ACKNOWLEDGE",
    "REPORT_VIEW",
    "REPORT_EXPORT",
  ],
  PRESIDENT: [
    "DASHBOARD_VIEW",
    "FINANCIAL_SUMMARY_VIEW",
    "RECEIPT_VIEW",
    "RECEIPT_ISSUE",
    "RECEIPT_VOID",
    "RECEIPT_PDF_VIEW",
    "SIGNATORY_VIEW",
    "SIGNATORY_MANAGE",
    "STOCK_VIEW",
    "ALERT_VIEW",
    "ALERT_ACKNOWLEDGE",
    "REPORT_VIEW",
    "REPORT_EXPORT",
    "AUDIT_VIEW",
  ],
  VIEWER: [
    "DASHBOARD_VIEW",
    "RECEIPT_VIEW",
    "RECEIPT_PDF_VIEW",
    "SIGNATORY_VIEW",
    "STOCK_VIEW",
    "ALERT_VIEW",
    "REPORT_VIEW",
  ],
};

export interface RolePermissionOverride {
  role: TempleRole;
  permission: string;
  enabled: boolean;
}

export function resolveEffectivePermissions(
  roles: TempleRole[],
  overrides: RolePermissionOverride[] = []
): Set<Permission> {
  const effective = new Set<Permission>();

  for (const role of roles) {
    if (role === "SUPER_ADMIN") {
      for (const perm of PERMISSIONS) effective.add(perm);
      continue;
    }

    const rolePerms = new Set<Permission>(DEFAULT_ROLE_PERMISSIONS[role] ?? []);
    for (const override of overrides) {
      if (override.role !== role) continue;
      if (!PERMISSIONS.includes(override.permission as Permission)) continue;
      const perm = override.permission as Permission;
      if (override.enabled) {
        rolePerms.add(perm);
      } else {
        rolePerms.delete(perm);
      }
    }

    for (const perm of rolePerms) {
      effective.add(perm);
    }
  }

  return effective;
}

export function hasPermission(
  effectivePermissions: Set<Permission>,
  required: Permission | Permission[]
): boolean {
  if (Array.isArray(required)) {
    return required.some((p) => effectivePermissions.has(p));
  }
  return effectivePermissions.has(required);
}

export const ROLE_LABELS: Record<TempleRole, string> = {
  SUPER_ADMIN: "Super Admin",
  TREASURER: "Treasurer",
  SECRETARY: "Secretary",
  PRESIDENT: "President",
  VIEWER: "Viewer",
};
