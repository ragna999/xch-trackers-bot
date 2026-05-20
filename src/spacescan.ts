import type { XchBalanceSnapshot, XchTransactionSnapshot } from "./types.js";

type FetchLike = typeof fetch;

export class SpacescanApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number
  ) {
    super(message);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function firstDefined<T>(...values: Array<T | undefined>): T | undefined {
  return values.find((value) => value !== undefined);
}

function extractTxId(item: Record<string, unknown>, index: number): string {
  const candidate = firstDefined(item.coin_id, item.tx_id, item.transaction_id, item.hash);
  if (typeof candidate === "string" && candidate.trim()) {
    return candidate.trim();
  }
  return `tx-${index}`;
}

async function assertOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }
  const retryAfter = response.headers.get("retry-after");
  const retryAfterMs = retryAfter && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) * 1000 : undefined;
  throw new SpacescanApiError(`${fallback}: ${response.status}`, response.status, retryAfterMs);
}

type CollectedTransaction = {
  direction: "send" | "received" | "unknown";
  item: Record<string, unknown>;
};

function collectTransactions(payload: unknown): CollectedTransaction[] {
  const obj = isObject(payload) ? payload : undefined;
  const buckets = [
    { direction: "send" as const, value: isObject(obj?.send_transactions) ? obj.send_transactions.transactions : undefined },
    { direction: "received" as const, value: isObject(obj?.received_transactions) ? obj.received_transactions.transactions : undefined },
    { direction: "send" as const, value: isObject(obj?.send_dust_transactions) ? obj.send_dust_transactions.transactions : undefined },
    { direction: "received" as const, value: isObject(obj?.received_dust_transactions) ? obj.received_dust_transactions.transactions : undefined },
    { direction: "unknown" as const, value: isObject(obj?.owned_transactions) ? obj.owned_transactions.transactions : undefined },
    { direction: "unknown" as const, value: isObject(obj?.spent_transactions) ? obj.spent_transactions.transactions : undefined },
    { direction: "unknown" as const, value: obj?.transactions },
    { direction: "unknown" as const, value: obj?.data },
    { direction: "unknown" as const, value: payload }
  ];
  return buckets.flatMap((bucket) =>
    asArray(bucket.value)
      .filter(isObject)
      .map((item) => ({ direction: bucket.direction, item }))
  );
}

export async function fetchXchBalance(fetchImpl: FetchLike, baseUrl: string, address: string): Promise<XchBalanceSnapshot> {
  const response = await fetchImpl(`${baseUrl}/address/xch-balance/${encodeURIComponent(address)}`);
  await assertOk(response, "Spacescan balance request failed");
  const payload = await response.json();
  return {
    xch: toNumber((isObject(payload) ? payload.xch : undefined)) ?? 0,
    mojo: toNumber((isObject(payload) ? payload.mojo : undefined)) ?? 0,
    raw: isObject(payload) ? payload : {}
  };
}

export async function fetchXchTransactions(fetchImpl: FetchLike, baseUrl: string, address: string): Promise<XchTransactionSnapshot[]> {
  const response = await fetchImpl(`${baseUrl}/address/xch-transaction/${encodeURIComponent(address)}?count=25&include_send=true&include_received=true`);
  await assertOk(response, "Spacescan XCH tx request failed");
  const payload = await response.json();
  return collectTransactions(payload).map(({ direction, item }, index) => ({
    id: extractTxId(item, index),
    direction,
    amountXch: toNumber(firstDefined(item.amount_xch, item.amountXCH, item.amount)),
    amountMojo: toNumber(firstDefined(item.amount_mojo, item.amountMojo)),
    time: typeof item.time === "string" ? item.time : undefined,
    height: toNumber(item.height),
    from: typeof item.from === "string" ? item.from.trim() : undefined,
    to: typeof item.to === "string" ? item.to.trim() : undefined,
    raw: item
  }));
}

export async function fetchTokenTransactions(fetchImpl: FetchLike, baseUrl: string, address: string): Promise<XchTransactionSnapshot[]> {
  const response = await fetchImpl(`${baseUrl}/address/token-transaction/${encodeURIComponent(address)}?count=25`);
  await assertOk(response, "Spacescan token tx request failed");
  const payload = await response.json();
  return collectTransactions(payload).map(({ direction, item }, index) => ({
    id: extractTxId(item, index),
    direction,
    amountXch: toNumber(firstDefined(item.token_amount, item.amount)),
    assetId: typeof item.asset_id === "string" ? item.asset_id : undefined,
    tokenId: typeof item.token_id === "string" ? item.token_id : undefined,
    time: typeof item.time === "string" ? item.time : undefined,
    height: toNumber(item.height),
    from: typeof item.from === "string" ? item.from.trim() : undefined,
    to: typeof item.to === "string" ? item.to.trim() : undefined,
    raw: item
  }));
}
