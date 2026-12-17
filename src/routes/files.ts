import { Router } from "express";
import { requireAuthContext } from "@/lib/auth-context";
import { AppError } from "@/lib/errors";
import { detectImageMimeType, readPrivateFile, verifySignedFileToken } from "@/lib/storage";
import { sendError } from "@/lib/http";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const ctx = await requireAuthContext(req);
    const token = typeof req.query.token === "string" ? req.query.token : "";
    if (!token) {
      throw new AppError(400, "Missing file access token.");
    }

    const payload = verifySignedFileToken(token);
    if (!payload) {
      throw new AppError(403, "File access link has expired or is invalid.");
    }

    if (payload.templeId !== ctx.temple.id || payload.userId !== ctx.user.id) {
      throw new AppError(403, "You are not authorised to view this file.");
    }

    const bytes = await readPrivateFile(payload.key);
    const mime = detectImageMimeType(bytes) ?? "application/octet-stream";

    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "private, max-age=60");
    return res.status(200).send(bytes);
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
