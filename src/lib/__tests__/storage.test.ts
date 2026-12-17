import { describe, expect, it } from "vitest";
import {
  createSignedFileToken,
  sanitizeStorageKey,
  validateImageUpload,
  verifySignedFileToken,
} from "../storage";

describe("private storage security helpers", () => {
  it("blocks path traversal in storage keys", () => {
    expect(() => sanitizeStorageKey("../secret.png")).toThrow();
    expect(() => sanitizeStorageKey("temples/../../etc/passwd")).toThrow();
    expect(sanitizeStorageKey("/temples/1/sig.png")).toBe("temples/1/sig.png");
  });

  it("validates PNG and JPEG magic bytes", () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(validateImageUpload(pngHeader)).toEqual({ mimeType: "image/png", ext: "png" });

    const jpgHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    expect(validateImageUpload(jpgHeader)).toEqual({ mimeType: "image/jpeg", ext: "jpg" });

    const invalid = Buffer.from("<script>alert(1)</script>");
    expect(() => validateImageUpload(invalid)).toThrow();
  });

  it("signs and verifies short-lived file access tokens", () => {
    const token = createSignedFileToken(
      { key: "temples/t1/signatures/s1/v1.png", templeId: "t1", userId: "u1" },
      60
    );
    const verified = verifySignedFileToken(token);
    expect(verified).not.toBeNull();
    expect(verified?.key).toBe("temples/t1/signatures/s1/v1.png");

    // Tampered token must fail
    const tampered = `${token.slice(0, -2)}xx`;
    expect(verifySignedFileToken(tampered)).toBeNull();
  });
});
