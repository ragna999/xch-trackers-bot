export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatNumber(value: number | undefined, fractionDigits = 8): string {
  if (!Number.isFinite(value ?? NaN)) {
    return "n/a";
  }
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: fractionDigits
  }).format(value as number);
}

export function formatPercent(value: number | undefined): string {
  if (!Number.isFinite(value ?? NaN)) {
    return "n/a";
  }
  return `${((value as number) * 100).toFixed(2)}%`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function jsonOrNull(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

export function parseJson<T>(input: string | null | undefined, fallback: T): T {
  if (!input) {
    return fallback;
  }
  try {
    return JSON.parse(input) as T;
  } catch {
    return fallback;
  }
}

export function stableHash(input: unknown): string {
  return JSON.stringify(input ?? null);
}
