import { describe, expect, it } from "vitest";
import {
  amountToWords,
  formatMoney,
  formatQuantity,
  parseNonNegativeQuantity,
  parsePositiveMoney,
} from "../money";

describe("money and decimal utilities", () => {
  it("validates positive money with up to 2 decimals", () => {
    expect(parsePositiveMoney("1500").toFixed(2)).toBe("1500.00");
    expect(parsePositiveMoney("250.75").toFixed(2)).toBe("250.75");
    expect(() => parsePositiveMoney("0")).toThrow();
    expect(() => parsePositiveMoney("-10")).toThrow();
    expect(() => parsePositiveMoney("12.345")).toThrow();
  });

  it("formats LKR amounts accurately without float drift", () => {
    expect(formatMoney("1250000.5", "LKR")).toBe("LKR 1,250,000.50");
    expect(formatMoney("0.10", "LKR")).toBe("LKR 0.10");
  });

  it("converts amounts to English words", () => {
    expect(amountToWords("1500.00", "LKR")).toBe(
      "Sri Lankan Rupees One Thousand Five Hundred Only"
    );
    expect(amountToWords("250.50", "LKR")).toBe(
      "Sri Lankan Rupees Two Hundred Fifty and Fifty Cents Only"
    );
  });

  it("validates stock quantities up to 3 decimals", () => {
    expect(parseNonNegativeQuantity("0").toFixed(3)).toBe("0.000");
    expect(parseNonNegativeQuantity("12.345").toFixed(3)).toBe("12.345");
    expect(() => parseNonNegativeQuantity("-0.1")).toThrow();
    expect(() => parseNonNegativeQuantity("1.2345")).toThrow();
    expect(formatQuantity("10.500")).toBe("10.5");
    expect(formatQuantity("10.000")).toBe("10");
  });
});
