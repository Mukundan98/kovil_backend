import { z } from "zod";
import {
  PaymentMethod,
  PaymentStatus,
  ReceiptSequenceMode,
  SignatoryRole,
  StockMovementType,
  TempleRole,
} from "@prisma/client";

export const moneyStringSchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())
  .refine((val) => /^\d+(\.\d{1,2})?$/.test(val), {
    message: "Enter a valid amount with up to 2 decimal places",
  })
  .refine((val) => Number(val) > 0, {
    message: "Amount must be greater than zero",
  });

export const quantityStringSchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())
  .refine((val) => /^\d+(\.\d{1,3})?$/.test(val), {
    message: "Enter a valid non-negative quantity with up to 3 decimal places",
  });

export const positiveQuantityStringSchema = quantityStringSchema.refine(
  (val) => Number(val) > 0,
  { message: "Quantity must be greater than zero" }
);

export const createReceiptSchema = z.object({
  donorName: z.string().trim().min(2, "Donor/payer name is required").max(160),
  donorContact: z.string().trim().max(40).optional().nullable(),
  amount: moneyStringSchema,
  paymentDate: z.string().min(1, "Payment date is required"),
  purpose: z.string().trim().min(2, "Purpose or reason is required").max(500),
  categoryId: z.string().min(1, "Receipt category is required"),
  paymentMethod: z.nativeEnum(PaymentMethod),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  paymentStatus: z.nativeEnum(PaymentStatus).optional(),
  selectedPresidentSignatoryId: z.string().optional().nullable(),
  selectedSecretarySignatoryId: z.string().optional().nullable(),
  selectedTreasurerSignatoryId: z.string().optional().nullable(),
});

export const updateReceiptDraftSchema = createReceiptSchema.partial();

export const issueReceiptSchema = z.object({
  selectedPresidentSignatoryId: z.string().optional().nullable(),
  selectedSecretarySignatoryId: z.string().optional().nullable(),
  selectedTreasurerSignatoryId: z.string().optional().nullable(),
  confirmIssue: z.literal(true, {
    errorMap: () => ({ message: "Please confirm receipt details before issuing." }),
  }),
});

export const voidReceiptSchema = z.object({
  reason: z.string().trim().min(5, "Please provide a clear reason (at least 5 characters)").max(500),
});

export const updatePaymentStatusSchema = z.object({
  paymentStatus: z.nativeEnum(PaymentStatus),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  note: z.string().trim().max(300).optional().nullable(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(2, "Category name is required").max(100),
  tamilName: z.string().trim().max(100).optional().nullable(),
  description: z.string().trim().max(300).optional().nullable(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export const updateCategorySchema = createCategorySchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const createSignatorySchema = z.object({
  officerName: z.string().trim().min(2, "Officer name is required").max(120),
  role: z.nativeEnum(SignatoryRole),
  effectiveFrom: z.string().min(1, "Effective-from date is required"),
  effectiveTo: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
});

export const updateSignatorySchema = z.object({
  officerName: z.string().trim().min(2).max(120).optional(),
  role: z.nativeEnum(SignatoryRole).optional(),
  effectiveFrom: z.string().optional(),
  effectiveTo: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
});

export const createStockItemSchema = z.object({
  name: z.string().trim().min(2, "Item name is required").max(120),
  tamilName: z.string().trim().max(120).optional().nullable(),
  category: z.string().trim().min(2, "Category is required").max(80),
  unit: z.string().trim().min(1, "Unit is required").max(40),
  initialQuantity: quantityStringSchema.optional(),
  minimumQuantity: quantityStringSchema,
  description: z.string().trim().max(500).optional().nullable(),
});

export const updateStockItemSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  tamilName: z.string().trim().max(120).optional().nullable(),
  category: z.string().trim().min(2).max(80).optional(),
  unit: z.string().trim().min(1).max(40).optional(),
  minimumQuantity: quantityStringSchema.optional(),
  description: z.string().trim().max(500).optional().nullable(),
  isActive: z.boolean().optional(),
});

export const createStockMovementSchema = z.object({
  stockItemId: z.string().min(1, "Stock item is required"),
  movementType: z.nativeEnum(StockMovementType),
  quantity: positiveQuantityStringSchema,
  movementDate: z.string().min(1, "Movement date is required"),
  reason: z.string().trim().max(400).optional().nullable(),
  reference: z.string().trim().max(120).optional().nullable(),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2, "Full name is required").max(120),
  email: z.string().trim().email("Enter a valid email address").max(160),
  password: z.string().min(8, "Password must be at least 8 characters").max(100),
  roles: z.array(z.nativeEnum(TempleRole)).min(1, "Assign at least one role"),
  isActive: z.boolean().optional(),
});

export const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(100).optional(),
});

export const updateUserRolesSchema = z.object({
  roles: z.array(z.nativeEnum(TempleRole)).min(1, "At least one role must remain assigned"),
});

export const updateTempleSettingsSchema = z.object({
  name: z.string().trim().min(2, "Temple name is required").max(180),
  tamilName: z.string().trim().max(180).optional().nullable(),
  address: z.string().trim().min(4, "Temple address is required").max(500),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email().max(160).optional().nullable().or(z.literal("")),
  receiptPrefix: z
    .string()
    .trim()
    .min(2)
    .max(12)
    .regex(/^[A-Za-z0-9-]+$/, "Prefix can contain letters, numbers, and hyphens only"),
  receiptSequenceMode: z.nativeEnum(ReceiptSequenceMode),
  requirePresidentSignature: z.boolean(),
  requireSecretarySignature: z.boolean(),
  requireTreasurerSignature: z.boolean(),
  footerMessage: z.string().trim().max(300).optional().nullable(),
});

export const updateRolePermissionsSchema = z.object({
  role: z.nativeEnum(TempleRole),
  permissions: z.array(
    z.object({
      permission: z.string().min(1),
      enabled: z.boolean(),
    })
  ),
});
