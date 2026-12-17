export const DEFAULT_TIME_ZONE = "Asia/Colombo";

export function formatTempleDate(date: Date | string, timeZone = DEFAULT_TIME_ZONE): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(d);
}

export function formatTempleDateTime(date: Date | string, timeZone = DEFAULT_TIME_ZONE): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);
}

export function formatDateInputValue(date: Date | string, timeZone = DEFAULT_TIME_ZONE): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${day}`;
}

export function getTempleYear(date: Date, timeZone = DEFAULT_TIME_ZONE): number {
  const yearStr = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
  }).format(date);
  return Number.parseInt(yearStr, 10);
}
