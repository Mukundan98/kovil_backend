import Decimal from "decimal.js";

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export type DecimalInput = string | number | Decimal | { toString(): string };

export function toDecimal(value: DecimalInput): Decimal {
  return new Decimal(value.toString());
}

export function parsePositiveMoney(value: DecimalInput): Decimal {
  const dec = toDecimal(value);
  if (!dec.isFinite() || dec.lte(0)) {
    throw new Error("Amount must be greater than zero");
  }
  if (dec.decimalPlaces() > 2) {
    throw new Error("Amount cannot have more than 2 decimal places");
  }
  return dec.toDecimalPlaces(2);
}

export function parseNonNegativeQuantity(value: DecimalInput): Decimal {
  const dec = toDecimal(value);
  if (!dec.isFinite() || dec.lt(0)) {
    throw new Error("Quantity cannot be negative");
  }
  if (dec.decimalPlaces() > 3) {
    throw new Error("Quantity cannot have more than 3 decimal places");
  }
  return dec.toDecimalPlaces(3);
}

export function parsePositiveQuantity(value: DecimalInput): Decimal {
  const dec = parseNonNegativeQuantity(value);
  if (dec.lte(0)) {
    throw new Error("Quantity must be greater than zero");
  }
  return dec;
}

export function formatMoney(value: DecimalInput, currencyCode = "LKR"): string {
  const dec = toDecimal(value).toDecimalPlaces(2);
  const fixed = dec.toFixed(2);
  const [intPart, decPart] = fixed.split(".");
  const negative = intPart.startsWith("-");
  const digits = negative ? intPart.slice(1) : intPart;
  const formattedInt = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${currencyCode} ${formattedInt}.${decPart}`;
}

export function formatQuantity(value: DecimalInput): string {
  const dec = toDecimal(value).toDecimalPlaces(3);
  const str = dec.toFixed(3).replace(/\.?0+$/, "");
  return str === "" ? "0" : str;
}

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];

const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigitsToWords(n: number): string {
  if (n === 0) return "";
  if (n < 20) return ONES[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one > 0 ? `${TENS[ten]} ${ONES[one]}` : TENS[ten];
}

function threeDigitsToWords(n: number): string {
  if (n === 0) return "";
  const hundred = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rem > 0) parts.push(twoDigitsToWords(rem));
  return parts.join(" ");
}

function integerToWords(n: number): string {
  if (n === 0) return "Zero";
  if (n > 999_999_999) return "";

  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1_000);
  const remainder = n % 1_000;

  const parts: string[] = [];
  if (millions > 0) parts.push(`${threeDigitsToWords(millions)} Million`);
  if (thousands > 0) parts.push(`${threeDigitsToWords(thousands)} Thousand`);
  if (remainder > 0) parts.push(threeDigitsToWords(remainder));
  return parts.join(" ");
}

export function amountToWords(value: DecimalInput, currencyCode = "LKR"): string {
  const dec = toDecimal(value).toDecimalPlaces(2);
  if (dec.lt(0)) return "";
  const [wholeStr, centsStr] = dec.toFixed(2).split(".");
  const whole = Number(wholeStr);
  const cents = Number(centsStr);
  if (!Number.isSafeInteger(whole) || whole > 999_999_999) {
    return "";
  }

  const unit = currencyCode === "LKR" ? "Sri Lankan Rupees" : currencyCode;
  const wholeWords = integerToWords(whole);
  if (cents > 0) {
    return `${unit} ${wholeWords} and ${twoDigitsToWords(cents)} Cents Only`;
  }
  return `${unit} ${wholeWords} Only`;
}
