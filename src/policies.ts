import type { Context } from "telegraf";
import type { ChatKind } from "./types.js";

export function getChatKind(ctx: Context): ChatKind | undefined {
  return ctx.chat?.type as ChatKind | undefined;
}

export function isPrivateChat(ctx: Context): boolean {
  return getChatKind(ctx) === "private";
}

export function isGroupChat(ctx: Context): boolean {
  const kind = getChatKind(ctx);
  return kind === "group" || kind === "supergroup";
}

export function canUseReadOnlyInGroup(ctx: Context): boolean {
  return isPrivateChat(ctx) || isGroupChat(ctx);
}
