import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import zlib from "zlib";
import fs from "fs/promises";
import path from "path";

const prisma = new PrismaClient();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp, clean PNG signature/crest image in memory using standard zlib.
 */
function createSimplePng(width: number, height: number, drawPixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = drawPixel(x, y);
      const idx = rowStart + 1 + x * 4;
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function createSignaturePng(seedOffset: number): Buffer {
  return createSimplePng(240, 72, (x, y) => {
    const wave1 = 36 + Math.sin((x + seedOffset * 17) * 0.065) * 14 + Math.cos(x * 0.03) * 5;
    const wave2 = 44 + Math.sin((x + seedOffset * 9) * 0.11) * 7;
    const onStroke =
      x > 16 &&
      x < 224 &&
      (Math.abs(y - wave1) < 1.8 || (x > 30 && x < 190 && Math.abs(y - wave2) < 1.2));
    if (onStroke) {
      return [28, 45, 92, 255]; // deep ink blue
    }
    return [255, 255, 255, 0];
  });
}

function createTempleLogoPng(): Buffer {
  return createSimplePng(96, 96, (x, y) => {
    const cx = 48;
    const cy = 48;
    const dist = Math.hypot(x - cx, y - cy);
    if (dist > 44 && dist < 47) return [180, 83, 9, 255];
    if (dist <= 44) {
      // Gopuram silhouette
      const inTier1 = y >= 58 && y <= 76 && Math.abs(x - cx) <= 22;
      const inTier2 = y >= 42 && y < 58 && Math.abs(x - cx) <= 15;
      const inTier3 = y >= 26 && y < 42 && Math.abs(x - cx) <= 9;
      const inKalasam = y >= 18 && y < 26 && Math.abs(x - cx) <= 2;
      if (inTier1 || inTier2 || inTier3 || inKalasam) {
        return [154, 52, 18, 255];
      }
      return [255, 251, 235, 255];
    }
    return [255, 255, 255, 0];
  });
}

async function savePrivateAsset(storageRoot: string, key: string, bytes: Buffer) {
  const fullPath = path.resolve(storageRoot, key);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, bytes);
}

async function main() {
  const storageRoot = path.resolve(process.cwd(), process.env.PRIVATE_STORAGE_DIR || "./storage/private");

  const existingTemple = await prisma.temple.findFirst();
  if (existingTemple) {
    console.log("Database already seeded with temple:", existingTemple.name);
    return;
  }

  const temple = await prisma.temple.create({
    data: {
      name: "Sri Muthumariamman Kovil",
      tamilName: "ஸ்ரீ முத்துமாரியம்மன் கோவில்",
      address: "No. 45, Kovil Veethi, Jaffna, Sri Lanka",
      phone: "+94 21 222 4567",
      email: "office@muthumariammankovil.lk",
      currencyCode: "LKR",
      timeZone: "Asia/Colombo",
      receiptPrefix: "SMK",
      receiptSequenceMode: "YEARLY",
      requirePresidentSignature: true,
      requireSecretarySignature: true,
      requireTreasurerSignature: true,
      footerMessage:
        "May the blessings of Sri Muthumariamman be with you and your family.  |  அருள்மிகு முத்துமாரியம்மன் அருள் பரிபூரணமாக கிடைக்கப் பிரார்த்திக்கிறோம்.",
    },
  });

  const logoKey = `temples/${temple.id}/logos/temple-crest.png`;
  await savePrivateAsset(storageRoot, logoKey, createTempleLogoPng());
  await prisma.temple.update({
    where: { id: temple.id },
    data: { logoFileKey: logoKey },
  });

  const defaultPassword = await bcrypt.hash("Kovil@2026!", 12);

  const usersSeed = [
    { name: "S. Sivakumar (Admin)", email: "admin@kovil.lk", role: "SUPER_ADMIN" as const },
    { name: "K. Balasubramaniam", email: "treasurer@kovil.lk", role: "TREASURER" as const },
    { name: "M. Nadarajah", email: "secretary@kovil.lk", role: "SECRETARY" as const },
    { name: "R. Selvarajah", email: "president@kovil.lk", role: "PRESIDENT" as const },
    { name: "T. Vigneswaran", email: "viewer@kovil.lk", role: "VIEWER" as const },
  ];

  const createdUsers: Record<string, string> = {};
  for (const u of usersSeed) {
    const user = await prisma.user.create({
      data: {
        name: u.name,
        email: u.email,
        passwordHash: defaultPassword,
        isActive: true,
        memberships: {
          create: {
            templeId: temple.id,
            role: u.role,
            isActive: true,
          },
        },
      },
    });
    createdUsers[u.role] = user.id;
  }

  const categories = [
    { name: "General donation", tamilName: "பொது நன்கொடை", sortOrder: 1 },
    { name: "Pujai payment", tamilName: "பூஜை கட்டணம்", sortOrder: 2 },
    { name: "Special Pujai", tamilName: "சிறப்பு பூஜை", sortOrder: 3 },
    { name: "Kanikkai / offering", tamilName: "காணிக்கை", sortOrder: 4 },
    { name: "Festival contribution", tamilName: "திருவிழா நன்கொடை", sortOrder: 5 },
    { name: "Annadhanam contribution", tamilName: "அன்னதானம் நன்கொடை", sortOrder: 6 },
    { name: "Temple maintenance contribution", tamilName: "கோவில் பராமரிப்பு நன்கொடை", sortOrder: 7 },
    { name: "Other temple collection", tamilName: "ஏனைய கோவில் வசூல்", sortOrder: 8 },
  ];

  for (const c of categories) {
    await prisma.receiptCategory.create({
      data: {
        templeId: temple.id,
        name: c.name,
        tamilName: c.tamilName,
        sortOrder: c.sortOrder,
      },
    });
  }

  const effectiveFrom = new Date("2026-01-01T00:00:00.000Z");
  const signatoriesSeed = [
    { officerName: "R. Selvarajah", role: "PRESIDENT" as const, offset: 1 },
    { officerName: "M. Nadarajah", role: "SECRETARY" as const, offset: 2 },
    { officerName: "K. Balasubramaniam", role: "TREASURER" as const, offset: 3 },
  ];

  for (const s of signatoriesSeed) {
    const signatory = await prisma.signatory.create({
      data: {
        templeId: temple.id,
        officerName: s.officerName,
        role: s.role,
        isActive: true,
        effectiveFrom,
        createdByUserId: createdUsers.SUPER_ADMIN,
      },
    });

    const sigKey = `temples/${temple.id}/signatures/${signatory.id}/v1-seed.png`;
    await savePrivateAsset(storageRoot, sigKey, createSignaturePng(s.offset));

    await prisma.signatorySignatureVersion.create({
      data: {
        signatoryId: signatory.id,
        fileKey: sigKey,
        mimeType: "image/png",
        versionNumber: 1,
        effectiveFrom,
        uploadedByUserId: createdUsers.SUPER_ADMIN,
      },
    });
  }

  const stockItemsSeed = [
    {
      name: "Camphor (Karpooram)",
      tamilName: "கற்பூரம்",
      category: "Pujai Consumables",
      unit: "packet",
      currentQuantity: "24.000",
      minimumQuantity: "10.000",
    },
    {
      name: "Incense Sticks (Oothupathi)",
      tamilName: "ஊதுபத்தி",
      category: "Pujai Consumables",
      unit: "bundle",
      currentQuantity: "18.000",
      minimumQuantity: "8.000",
    },
    {
      name: "Sesame Oil (Nallennai)",
      tamilName: "நல்லெண்ணெய்",
      category: "Lamp Oil",
      unit: "litre",
      currentQuantity: "12.000",
      minimumQuantity: "15.000",
    },
    {
      name: "Cotton Wicks (Thiri)",
      tamilName: "பஞ்சு திரி",
      category: "Pujai Consumables",
      unit: "packet",
      currentQuantity: "35.000",
      minimumQuantity: "10.000",
    },
    {
      name: "Garland Flowers",
      tamilName: "மாலைப் பூக்கள்",
      category: "Flowers & Offerings",
      unit: "bundle",
      currentQuantity: "6.000",
      minimumQuantity: "5.000",
    },
  ];

  for (const item of stockItemsSeed) {
    const createdItem = await prisma.stockItem.create({
      data: {
        templeId: temple.id,
        ...item,
      },
    });

    await prisma.stockMovement.create({
      data: {
        templeId: temple.id,
        stockItemId: createdItem.id,
        movementType: "RECEIVED",
        quantity: item.currentQuantity,
        movementDate: new Date(),
        reason: "Initial temple stock register",
        createdByUserId: createdUsers.TREASURER,
      },
    });

    if (Number(item.currentQuantity) <= Number(item.minimumQuantity)) {
      await prisma.lowStockAlert.create({
        data: {
          templeId: temple.id,
          stockItemId: createdItem.id,
          status: "ACTIVE",
          currentQuantityAtAlert: item.currentQuantity,
          minimumQuantityAtAlert: item.minimumQuantity,
          recipients: {
            createMany: {
              data: [
                { userId: createdUsers.TREASURER },
                { userId: createdUsers.PRESIDENT },
                { userId: createdUsers.SECRETARY },
              ],
            },
          },
        },
      });
    }
  }

  console.log("Seeded Kovil database successfully.");
  console.log("Demo login accounts (password: Kovil@2026!):");
  for (const u of usersSeed) {
    console.log(` - ${u.role}: ${u.email}`);
  }
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
