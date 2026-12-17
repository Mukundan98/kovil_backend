import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    receipt: {
      findFirst: vi.fn().mockResolvedValue({
        id: "rec_1",
        templeId: "t1",
        receiptNumber: "SMK-2026-0001",
        donorName: "க. முருகேசன் / K. Murugesan",
        donorContact: "+94 77 123 4567",
        amount: { toString: () => "2500.00" },
        currencyCode: "LKR",
        paymentDate: new Date("2026-12-17T00:00:00.000Z"),
        purpose: "தைப்பூச அன்னதானம் / Thaipusam Annadhanam",
        paymentMethod: "CASH",
        paymentReference: null,
        notes: null,
        paymentStatus: "PAID",
        documentStatus: "ISSUED",
        issuedAt: new Date("2026-12-17T06:00:00.000Z"),
        voidReason: null,
        pdfVersion: 0,
        temple: {
          name: "Sri Muthumariamman Kovil",
          tamilName: "ஸ்ரீ முத்துமாரியம்மன் கோவில்",
          address: "No. 45, Kovil Veethi, Jaffna",
          phone: "+94 21 222 4567",
          email: "office@kovil.lk",
          logoFileKey: null,
          timeZone: "Asia/Colombo",
          footerMessage: "நன்றி",
        },
        category: {
          name: "Annadhanam contribution",
          tamilName: "அன்னதானம் நன்கொடை",
        },
        signatorySnapshots: [
          {
            role: "PRESIDENT",
            officerNameSnapshot: "R. Selvarajah",
            signatureFileKeySnapshot: "",
          },
          {
            role: "SECRETARY",
            officerNameSnapshot: "M. Nadarajah",
            signatureFileKeySnapshot: "",
          },
          {
            role: "TREASURER",
            officerNameSnapshot: "K. Balasubramaniam",
            signatureFileKeySnapshot: "",
          },
        ],
      }),
    },
  },
}));

import { generateReceiptPdfBuffer } from "../pdf-service";

describe("server-side PDF generation with Tamil and English text", () => {
  it("generates a valid PDF binary buffer from persisted receipt data", async () => {
    const result = await generateReceiptPdfBuffer("rec_1", "t1");
    expect(result.nextVersion).toBe(1);
    expect(result.pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(result.pdfBuffer.length).toBeGreaterThan(2000);
  });
});
