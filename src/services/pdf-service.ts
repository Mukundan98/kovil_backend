import fs from "fs";
import path from "path";
import PDFDocument from "pdfkit";
import { prisma } from "@/lib/prisma";
import { AppError } from "@/lib/errors";
import { recordAuditEvent } from "@/lib/audit";
import { amountToWords, formatMoney } from "@/lib/money";
import { formatTempleDate, formatTempleDateTime } from "@/lib/datetime";
import { privateFileExists, readPrivateFile, writePrivateFile } from "@/lib/storage";
import { getEnv } from "@/lib/env";

function resolveFontPaths(): { regular: string | null; bold: string | null } {
  const env = getEnv();
  const candidatesRegular = [
    env.PDF_FONT_REGULAR_PATH,
    path.resolve(process.cwd(), "assets/fonts/Nirmala.ttf"),
    path.resolve(process.cwd(), "assets/fonts/NotoSansTamil-Regular.ttf"),
    "C:\\Windows\\Fonts\\Nirmala.ttf",
  ].filter(Boolean) as string[];

  const candidatesBold = [
    env.PDF_FONT_BOLD_PATH,
    path.resolve(process.cwd(), "assets/fonts/NirmalaB.ttf"),
    path.resolve(process.cwd(), "assets/fonts/NotoSansTamil-Bold.ttf"),
    "C:\\Windows\\Fonts\\NirmalaB.ttf",
  ].filter(Boolean) as string[];

  const regular = candidatesRegular.find((p) => fs.existsSync(p)) ?? null;
  const bold = candidatesBold.find((p) => fs.existsSync(p)) ?? regular;
  return { regular, bold };
}

function formatPaymentMethodLabel(method: string): string {
  switch (method) {
    case "CASH":
      return "Cash";
    case "BANK_TRANSFER":
      return "Bank Transfer";
    case "CHEQUE":
      return "Cheque";
    default:
      return "Other";
  }
}

export async function generateReceiptPdfBuffer(receiptId: string, templeId: string) {
  const receipt = await prisma.receipt.findFirst({
    where: { id: receiptId, templeId },
    include: {
      temple: true,
      category: true,
      signatorySnapshots: true,
    },
  });

  if (!receipt) {
    throw new AppError(404, "Receipt not found.");
  }
  if (receipt.documentStatus === "DRAFT" || !receipt.receiptNumber) {
    throw new AppError(400, "A receipt must be issued before its PDF can be generated.");
  }

  const nextVersion = receipt.pdfVersion + 1;
  const generatedAt = new Date();
  const { regular, bold } = resolveFontPaths();

  let logoBuffer: Buffer | null = null;
  if (receipt.temple.logoFileKey && (await privateFileExists(receipt.temple.logoFileKey))) {
    logoBuffer = await readPrivateFile(receipt.temple.logoFileKey);
  }

  const snapshotMap = new Map<
    string,
    { officerNameSnapshot: string; imageBuffer: Buffer | null }
  >();
  for (const snap of receipt.signatorySnapshots) {
    let imageBuffer: Buffer | null = null;
    if (
      snap.signatureFileKeySnapshot &&
      (await privateFileExists(snap.signatureFileKeySnapshot))
    ) {
      imageBuffer = await readPrivateFile(snap.signatureFileKeySnapshot);
    }
    snapshotMap.set(snap.role, {
      officerNameSnapshot: snap.officerNameSnapshot,
      imageBuffer,
    });
  }

  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 42,
      info: {
        Title: `Kovil Receipt ${receipt.receiptNumber}`,
        Author: receipt.temple.name,
        Subject: `Official Temple Receipt - ${receipt.receiptNumber}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    if (regular) {
      doc.registerFont("TempleRegular", regular);
      doc.registerFont("TempleBold", bold ?? regular);
      doc.font("TempleRegular");
    } else {
      doc.registerFont("TempleRegular", "Helvetica");
      doc.registerFont("TempleBold", "Helvetica-Bold");
      doc.font("TempleRegular");
    }

    const pageWidth = doc.page.width - 84;
    const startX = 42;
    let y = 40;

    // Outer subtle saffron border
    doc
      .rect(28, 28, doc.page.width - 56, doc.page.height - 56)
      .lineWidth(1.2)
      .strokeColor("#D97706")
      .stroke();

    // Header bar
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, startX, y, { fit: [54, 54] });
      } catch {
        // Ignore unreadable logo image
      }
    }

    const textStartX = logoBuffer ? startX + 66 : startX;
    const headerWidth = logoBuffer ? pageWidth - 66 : pageWidth;

    doc
      .font("TempleBold")
      .fontSize(16)
      .fillColor("#7C2D12")
      .text(receipt.temple.name, textStartX, y, { width: headerWidth });
    y = doc.y + 2;

    if (receipt.temple.tamilName) {
      doc
        .font("TempleBold")
        .fontSize(12)
        .fillColor("#9A3412")
        .text(receipt.temple.tamilName, textStartX, y, { width: headerWidth });
      y = doc.y + 2;
    }

    doc
      .font("TempleRegular")
      .fontSize(9.5)
      .fillColor("#44403C")
      .text(receipt.temple.address, textStartX, y, { width: headerWidth });
    y = doc.y + 2;

    const contactParts = [
      receipt.temple.phone ? `Tel: ${receipt.temple.phone}` : null,
      receipt.temple.email ? `Email: ${receipt.temple.email}` : null,
    ].filter(Boolean);
    if (contactParts.length > 0) {
      doc
        .font("TempleRegular")
        .fontSize(9)
        .fillColor("#57534E")
        .text(contactParts.join("  |  "), textStartX, y, { width: headerWidth });
      y = doc.y + 4;
    }

    y = Math.max(y + 8, 108);
    doc
      .moveTo(startX, y)
      .lineTo(startX + pageWidth, y)
      .lineWidth(1)
      .strokeColor("#F59E0B")
      .stroke();
    y += 14;

    // Title & Status Badges
    doc
      .font("TempleBold")
      .fontSize(14)
      .fillColor("#1C1917")
      .text("OFFICIAL KOVIL RECEIPT  /  அதிகாரப்பூர்வ கோவில் ரசீது", startX, y, {
        width: pageWidth - 130,
      });

    // PAID or VOID badge on right
    if (receipt.documentStatus === "VOID") {
      doc
        .roundedRect(startX + pageWidth - 110, y - 4, 110, 26, 4)
        .fillAndStroke("#FEE2E2", "#B91C1C");
      doc
        .font("TempleBold")
        .fontSize(11)
        .fillColor("#991B1B")
        .text("VOID / ரத்து", startX + pageWidth - 110, y + 3, {
          width: 110,
          align: "center",
        });
    } else if (receipt.paymentStatus === "PAID") {
      doc
        .roundedRect(startX + pageWidth - 95, y - 4, 95, 26, 4)
        .fillAndStroke("#DCFCE7", "#15803D");
      doc
        .font("TempleBold")
        .fontSize(12)
        .fillColor("#166534")
        .text("PAID", startX + pageWidth - 95, y + 3, {
          width: 95,
          align: "center",
        });
    } else {
      doc
        .roundedRect(startX + pageWidth - 115, y - 4, 115, 26, 4)
        .fillAndStroke("#FEF3C7", "#B45309");
      doc
        .font("TempleBold")
        .fontSize(10)
        .fillColor("#92400E")
        .text(receipt.paymentStatus, startX + pageWidth - 115, y + 4, {
          width: 115,
          align: "center",
        });
    }

    y += 32;

    // Receipt meta box
    doc
      .roundedRect(startX, y, pageWidth, 62, 6)
      .fillAndStroke("#FFFBEB", "#FDE68A");

    const col1X = startX + 14;
    const col2X = startX + pageWidth / 2 + 10;

    doc.font("TempleRegular").fontSize(9).fillColor("#78716C").text("Receipt No / ரசீது எண்", col1X, y + 10);
    doc.font("TempleBold").fontSize(12).fillColor("#1C1917").text(receipt.receiptNumber ?? "-", col1X, y + 24);

    doc.font("TempleRegular").fontSize(9).fillColor("#78716C").text("Payment Date / தேதி", col2X, y + 10);
    doc
      .font("TempleBold")
      .fontSize(11)
      .fillColor("#1C1917")
      .text(formatTempleDate(receipt.paymentDate, receipt.temple.timeZone), col2X, y + 24);

    doc
      .font("TempleRegular")
      .fontSize(8.5)
      .fillColor("#78716C")
      .text(
        `Issued: ${receipt.issuedAt ? formatTempleDateTime(receipt.issuedAt, receipt.temple.timeZone) : "-"}`,
        col1X,
        y + 44
      );
    doc
      .font("TempleRegular")
      .fontSize(8.5)
      .fillColor("#78716C")
      .text(`Document Status: ${receipt.documentStatus}`, col2X, y + 44);

    y += 78;

    // Receipt body rows
    const drawRow = (label: string, value: string, boldValue = false) => {
      doc.font("TempleRegular").fontSize(9.5).fillColor("#57534E").text(label, startX, y, {
        width: 175,
      });
      doc
        .font(boldValue ? "TempleBold" : "TempleRegular")
        .fontSize(10.5)
        .fillColor("#1C1917")
        .text(value, startX + 182, y, { width: pageWidth - 182 });
      const rowBottom = Math.max(doc.y, y + 18);
      doc
        .moveTo(startX, rowBottom + 5)
        .lineTo(startX + pageWidth, rowBottom + 5)
        .lineWidth(0.5)
        .strokeColor("#E7E5E4")
        .stroke();
      y = rowBottom + 12;
    };

    drawRow("Donor / Payer Name\nநன்கொடையாளர் பெயர்", receipt.donorName, true);
    if (receipt.donorContact) {
      drawRow("Contact Number", receipt.donorContact);
    }
    const categoryLabel = receipt.category.tamilName
      ? `${receipt.category.name} (${receipt.category.tamilName})`
      : receipt.category.name;
    drawRow("Category / பிரிவு", categoryLabel);
    drawRow("Purpose / காரணம்", receipt.purpose);
    drawRow(
      "Amount / தொகை",
      formatMoney(receipt.amount.toString(), receipt.currencyCode),
      true
    );

    const words = amountToWords(receipt.amount.toString(), receipt.currencyCode);
    if (words) {
      drawRow("Amount in Words", words);
    }

    drawRow(
      "Payment Method / செலுத்தும் முறை",
      formatPaymentMethodLabel(receipt.paymentMethod)
    );
    if (receipt.paymentReference) {
      drawRow("Payment Reference", receipt.paymentReference);
    }
    drawRow("Payment Status", receipt.paymentStatus, true);
    if (receipt.notes) {
      drawRow("Notes", receipt.notes);
    }
    if (receipt.documentStatus === "VOID" && receipt.voidReason) {
      drawRow("Void Reason / ரத்து காரணம்", receipt.voidReason);
    }

    y += 14;

    // Signatures section (immutable snapshots only!)
    doc
      .font("TempleBold")
      .fontSize(10)
      .fillColor("#44403C")
      .text("Authorised Temple Signatories  /  அங்கீகரிக்கப்பட்ட கையொப்பங்கள்", startX, y);
    y += 18;

    const roles: Array<{ key: "PRESIDENT" | "SECRETARY" | "TREASURER"; label: string }> = [
      { key: "PRESIDENT", label: "President / தலைவர்" },
      { key: "SECRETARY", label: "Secretary / செயலாளர்" },
      { key: "TREASURER", label: "Treasurer / பொருளாளர்" },
    ];

    const boxWidth = (pageWidth - 24) / 3;
    const sigBoxY = y;

    roles.forEach((roleInfo, idx) => {
      const boxX = startX + idx * (boxWidth + 12);
      const snap = snapshotMap.get(roleInfo.key);

      doc
        .roundedRect(boxX, sigBoxY, boxWidth, 108, 4)
        .lineWidth(0.75)
        .strokeColor("#D6D3D1")
        .stroke();

      if (snap?.imageBuffer) {
        try {
          doc.image(snap.imageBuffer, boxX + 14, sigBoxY + 10, {
            fit: [boxWidth - 28, 48],
            align: "center",
            valign: "center",
          });
        } catch {
          // Ignore malformed signature image
        }
      } else {
        doc
          .font("TempleRegular")
          .fontSize(8)
          .fillColor("#A8A29E")
          .text(
            snap ? "Signature on file" : "Not required / Not selected",
            boxX + 8,
            sigBoxY + 28,
            { width: boxWidth - 16, align: "center" }
          );
      }

      doc
        .moveTo(boxX + 12, sigBoxY + 66)
        .lineTo(boxX + boxWidth - 12, sigBoxY + 66)
        .lineWidth(0.6)
        .strokeColor("#A8A29E")
        .stroke();

      doc
        .font("TempleBold")
        .fontSize(9)
        .fillColor("#1C1917")
        .text(snap?.officerNameSnapshot ?? "-", boxX + 8, sigBoxY + 72, {
          width: boxWidth - 16,
          align: "center",
        });

      doc
        .font("TempleRegular")
        .fontSize(8)
        .fillColor("#57534E")
        .text(roleInfo.label, boxX + 8, sigBoxY + 88, {
          width: boxWidth - 16,
          align: "center",
        });
    });

    // Footer
    const footerY = doc.page.height - 84;
    doc
      .moveTo(startX, footerY)
      .lineTo(startX + pageWidth, footerY)
      .lineWidth(0.6)
      .strokeColor("#E7E5E4")
      .stroke();

    const footerMsg =
      receipt.temple.footerMessage ||
      "Thank you for your sacred contribution to the Kovil.  |  உங்கள் நன்கொடைக்கு நன்றி.";
    doc
      .font("TempleRegular")
      .fontSize(8.5)
      .fillColor("#57534E")
      .text(footerMsg, startX, footerY + 8, { width: pageWidth, align: "center" });

    doc
      .font("TempleRegular")
      .fontSize(7.5)
      .fillColor("#78716C")
      .text(
        `Electronic signature representation  |  PDF v${nextVersion}  |  Generated: ${formatTempleDateTime(
          generatedAt,
          receipt.temple.timeZone
        )}`,
        startX,
        footerY + 26,
        { width: pageWidth, align: "center" }
      );

    doc.end();
  });

  return { pdfBuffer, nextVersion, generatedAt, receipt };
}

export async function generateAndPersistReceiptPdf(
  templeId: string,
  receiptId: string,
  actorUserId: string,
  ipAddress?: string | null
) {
  const { pdfBuffer, nextVersion, generatedAt, receipt } = await generateReceiptPdfBuffer(
    receiptId,
    templeId
  );

  const fileKey = `temples/${templeId}/pdfs/${receipt.id}-v${nextVersion}.pdf`;
  await writePrivateFile(fileKey, pdfBuffer);

  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.receipt.update({
      where: { id: receipt.id },
      data: {
        pdfFileKey: fileKey,
        pdfVersion: nextVersion,
        pdfGeneratedAt: generatedAt,
      },
    });

    await recordAuditEvent(
      {
        templeId,
        actorUserId,
        action: nextVersion > 1 ? "RECEIPT_PDF_REGENERATED" : "RECEIPT_PDF_GENERATED",
        entityType: "Receipt",
        entityId: receipt.id,
        afterData: {
          receiptNumber: receipt.receiptNumber,
          pdfVersion: nextVersion,
          generatedAt: generatedAt.toISOString(),
        },
        ipAddress,
      },
      tx
    );

    return saved;
  });

  return updated;
}
