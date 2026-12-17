import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "../session";

describe("backend HMAC session tokens", () => {
  it("signs and verifies a valid session token", () => {
    const token = signSessionToken("user_123", "temple_abc", 60);
    const verified = verifySessionToken(token);
    expect(verified).not.toBeNull();
    expect(verified?.userId).toBe("user_123");
    expect(verified?.templeId).toBe("temple_abc");
  });

  it("rejects tampered or expired tokens", () => {
    const token = signSessionToken("user_123", "temple_abc", 60);
    expect(verifySessionToken(`${token.slice(0, -2)}zz`)).toBeNull();

    const expired = signSessionToken("user_123", "temple_abc", -5);
    expect(verifySessionToken(expired)).toBeNull();
  });
});
