// What the small wallet paid, read from the chain (nothing is kept on this computer for it, and nothing is sent to Payzilla): its last USDC movements and what it paid in 24 hours and 7 days.
// The read uses Solana's public RPC, with no key. Anyone can send a wallet small amounts, so a movement in proves nothing about its sender: never pay an address because it is listed here.
// @ts-expect-error plain node module (no types)
import { USDC_MINT } from "./lib/x402-client.mjs";
import { readCapped, SIG, type Fetcher } from "./lib/mcp-client.ts";
import { PAYZILLA_FEE_PAYER, usdcText } from "./own.ts";
import { isObj } from "./payer.ts";

export const HISTORY_LIMIT = 10, DAY_MS = 86_400_000;
const AT_ONCE = 2, HISTORY_TIMEOUT_MS = 45_000;   // a statement took 20 to 30 s on the public RPC
const MAX_ANSWER = 1_048_576, U64_MAX = 2n ** 64n - 1n, MAX_SECONDS = 8_640_000_000_000;   // one RPC answer in bytes; the largest token amount; the last second a Date can hold
/** The two chain reads of a statement, newest first; `before`: only signatures older than this one. */
export interface History { signatures(account: string, limit: number, stop: AbortSignal, before?: string): Promise<string[]>; transaction(signature: string, stop: AbortSignal): Promise<unknown> }

/** `payment`: out of the wallet with Payzilla's fee payer. `sent`: any other way out (a withdrawal). `received`: in. `failed`: signed by this wallet, nothing moved. */
export interface Movement { kind: "payment" | "sent" | "received" | "failed"; minor: bigint; wallet: string | null; at: number | null; signature: string }
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** A transaction's time in ms, or null when it has none that is a whole number of seconds a Date can hold. */
function timeOf(tx: unknown): number | null {
  const s = isObj(tx) ? tx["blockTime"] : null;
  return typeof s === "number" && Number.isInteger(s) && s > 0 && s <= MAX_SECONDS ? s * 1000 : null;
}

/** The change of USDC per owner in one transaction. Throws on an amount that is not whole minor units. */
function changes(meta: Record<string, unknown>): Map<string, bigint> {
  const m = new Map<string, bigint>();
  for (const [key, sign] of [["preTokenBalances", -1n], ["postTokenBalances", 1n]] as const) {
    for (const b of list(meta[key])) {
      const amount = isObj(b["uiTokenAmount"]) ? b["uiTokenAmount"]["amount"] : undefined;
      if (b["mint"] !== USDC_MINT || typeof b["owner"] !== "string") continue;
      if (typeof amount !== "string" || !/^\d{1,20}$/.test(amount) || BigInt(amount) > U64_MAX) throw new Error("bad amount");
      m.set(b["owner"], (m.get(b["owner"]) ?? 0n) + sign * BigInt(amount));
    }
  }
  return m;
}

/** One parsed transaction as a movement of `owner`'s USDC, or null when it moved none of it (and was not its own failed try). Throws on a transaction it cannot read. Pure. */
export function movement(tx: unknown, owner: string, signature: string): Movement | null {
  const meta = isObj(tx) ? tx["meta"] : undefined, body = isObj(tx) ? tx["transaction"] : undefined;
  const message = isObj(body) ? body["message"] : undefined, keys = list(isObj(message) ? message["accountKeys"] : undefined);
  if (!isObj(tx) || !isObj(meta) || meta["err"] === undefined || keys.length === 0) throw new Error("unreadable transaction");
  const at = timeOf(tx);
  if (meta["err"] !== null) return keys.some((k) => k["pubkey"] === owner && k["signer"] === true) ? { kind: "failed", minor: 0n, wallet: null, at, signature } : null;
  const by = changes(meta), mine = by.get(owner) ?? 0n;
  if (mine === 0n) return null;
  const others = [...by].filter(([o, d]) => o !== owner && (d > 0n) !== (mine > 0n) && d !== 0n);
  const out = keys[0]?.["pubkey"] === PAYZILLA_FEE_PAYER ? "payment" : "sent";
  return { kind: mine > 0n ? "received" : out, minor: mine > 0n ? mine : -mine, wallet: others.length === 1 ? others[0]![0] : null, at, signature };
}

/** The last movements, newest first; `all` = the RPC was asked for older ones and has none (a short list alone proves nothing). Any failed read throws: a statement is whole or absent. */
export async function readMovements(h: History, owner: string, account: string, ms = HISTORY_TIMEOUT_MS): Promise<{ movements: Movement[]; oldest: number | null; all: boolean }> {
  const stop = AbortSignal.timeout(ms), found = (await h.signatures(account, HISTORY_LIMIT, stop)).slice(0, HISTORY_LIMIT), movements: Movement[] = [];
  let oldest: number | null = null;
  for (let i = 0; i < found.length; i += AT_ONCE) {   // two at a time: the public RPC takes 3 to 4 s a read and refused some of five at once
    stop.throwIfAborted();
    const pair = found.slice(i, i + AT_ONCE), txs = await Promise.all(pair.map((s) => h.transaction(s, stop)));
    txs.forEach((tx, k) => { const m = movement(tx, owner, pair[k]!); if (m) movements.push(m); });
    oldest = timeOf(txs.at(-1));
  }
  const all = found.length < HISTORY_LIMIT && (found.length === 0 || (await h.signatures(account, 1, stop, found.at(-1))).length === 0);
  return { movements, oldest, all };
}

/** What was PAID in the last `days`, or null when the movements read do not reach back that far or one has no time (never a part of the sum). Pure. */
export function paidIn(r: { movements: readonly Movement[]; oldest: number | null; all: boolean }, now: number, days: number): bigint | null {
  const from = now - days * DAY_MS, paid = r.movements.filter((m) => m.kind === "payment");
  if (!r.all && (r.oldest === null || r.oldest >= from)) return null;
  if (paid.some((m) => m.at === null)) return null;
  return paid.filter((m) => m.at! >= from).reduce((n, m) => n + m.minor, 0n);
}

const time = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString());
/** One movement as the assistant sees it: `listing` only for a payment to a wallet that exactly one allowed listing names. Pure. */
export function shown(m: Movement, allow: ReadonlyMap<string, string> | "any" | null): Record<string, unknown> {
  const ids = m.kind === "payment" && allow instanceof Map ? [...allow].filter(([, p]) => p === m.wallet).map(([id]) => id) : [];
  const amount = m.kind === "failed" ? {} : { amount: usdcText(m.minor), wallet: m.wallet };
  return { kind: m.kind, time: time(m.at), ...amount, ...(ids.length === 1 ? { listing: ids[0] } : {}), transaction: `https://solscan.io/tx/${m.signature}` };
}

/** The live reads: one JSON-RPC POST each, no redirect, the answer at most 1 MiB, only signatures that look like one. Anything else throws. */
export function liveHistory(io: Fetcher = { fetch }, rpcUrl = "https://api.mainnet-beta.solana.com"): History {
  const ask = async (method: string, params: unknown[], stop: AbortSignal): Promise<unknown> => {
    const headers = { "content-type": "application/json" }, body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    const res = await io.fetch(rpcUrl, { method: "POST", redirect: "error", headers, body, signal: stop });
    const m: unknown = res.status === 200 ? JSON.parse(await readCapped(res, MAX_ANSWER)) : null;
    if (!isObj(m) || m["result"] === undefined) throw new Error("no answer from the chain");
    return m["result"];
  };
  return {
    async signatures(account, limit, stop, before) {
      const r = await ask("getSignaturesForAddress", [account, { limit, commitment: "confirmed", ...(before === undefined ? {} : { before }) }], stop);
      if (!Array.isArray(r)) throw new Error("no list");
      return r.map((x) => { const s = isObj(x) ? x["signature"] : undefined; if (typeof s !== "string" || !SIG.test(s)) throw new Error("bad signature"); return s; });
    },
    transaction: (signature, stop) => ask("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }], stop),
  };
}
