export type ChatKind = "private" | "group" | "supergroup" | "channel";

export type WatchKind = "pair" | "offer" | "address" | "market_alert" | "buy_alert" | "nft_buy_alert";

export type WatchRecord = {
  id: number;
  chat_id: string;
  kind: WatchKind;
  target: string;
  active: number;
  created_at: string;
  meta_json: string | null;
};

export type ChatRecord = {
  chat_id: string;
  chat_type: ChatKind;
  title: string | null;
  username: string | null;
  updated_at: string;
};

export type WatchStateRecord = {
  watch_id: number;
  state_json: string;
  updated_at: string;
};

export type SeenEventRecord = {
  watch_id: number;
  event_type: string;
  event_id: string;
  seen_at: string;
};

export type PairSnapshot = {
  tickerId: string;
  price?: number;
  quote?: string;
  base?: string;
  baseCode?: string;
  targetCode?: string;
  baseName?: string;
  targetName?: string;
  price24h?: number;
  orderbook?: OrderBookSnapshot;
  trades: TradeSnapshot[];
  rawTicker: unknown;
};

export type OrderBookSnapshot = {
  bids: LevelSnapshot[];
  asks: LevelSnapshot[];
};

export type LevelSnapshot = {
  price: number;
  amount: number;
};

export type TradeSnapshot = {
  id: string;
  offerId?: string;
  side?: string;
  price?: number;
  amount?: number;
  baseVolume?: number;
  targetVolume?: number;
  time?: string;
  timestampMs?: number;
  raw: Record<string, unknown>;
};

export type TrendingTimeframe = "1d" | "7d" | "30d";

export type TrendingTickerSnapshot = {
  tickerId: string;
  baseCode?: string;
  targetCode?: string;
  baseName?: string;
  targetName?: string;
  price?: number;
  bid?: number;
  ask?: number;
  baseVolume: number;
  targetVolume: number;
  high?: number;
  low?: number;
  gainFromLow?: number;
  dropFromHigh?: number;
  raw: Record<string, unknown>;
};

export type DexieOfferSnapshot = {
  id: string;
  status: string;
  raw: Record<string, unknown>;
};

export type NftSaleSnapshot = {
  offerId: string;
  tradeId?: string;
  nftId?: string;
  nftName?: string;
  imageUrl?: string;
  collectionId?: string;
  collectionName?: string;
  priceXch?: number;
  completedAt?: string;
  raw: Record<string, unknown>;
};

export type XchBalanceSnapshot = {
  xch: number;
  mojo: number;
  raw: Record<string, unknown>;
};

export type XchTransactionSnapshot = {
  id: string;
  direction?: "send" | "received" | "unknown";
  amountXch?: number;
  amountMojo?: number;
  assetId?: string;
  tokenId?: string;
  time?: string;
  height?: number;
  from?: string;
  to?: string;
  raw: Record<string, unknown>;
};
