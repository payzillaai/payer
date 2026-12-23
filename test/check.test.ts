import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnTools } from "../src/own.ts";
import { payFromSmallWallet, served, type ServerDeps, type WalletParts } from "../src/server.ts";
import { DAY_MS, HISTORY_LIMIT, liveHistory, movement, paidIn, readMovements, type History, type Movement } from "../src/statement.ts";
import { fileStore } from "../src/store.ts";
import { handle } from "../src/wire.ts";
import { addr, FEE, ID, listing, memKc, memStore, OTHER, PAYEE, settled, SIG, terms, USDC } from "./fixtures.ts";

const ME = addr(9), STRANGER = addr(11), NOW = 1_800_000_000_000;
type Tx = Record<string, unknown>;
const bal = (owner: string, amount: string, mint = USDC) => ({ owner, mint, uiTokenAmount: { amount } });
/** A parsed transaction: who pays the fee, our signature, balances before and after, seconds before NOW. */
function tx(o: { fee?: string; signer?: boolean; pre?: unknown[]; post?: unknown[]; err?: unknown; ago?: number | null } = {}): Tx {
  const time = o.ago === null ? null : NOW / 1000 - (o.ago ?? 60);
  return { blockTime: time, meta: { err: o.err ?? null, preTokenBalances: o.pre ?? [bal(ME, "2000000"), bal(PAYEE, "5")], postTokenBalances: o.post ?? [bal(ME, "1500000"), bal(PAYEE, "500005")] },
    transaction: { message: { accountKeys: [{ pubkey: o.fee ?? FEE, signer: true }, { pubkey: ME, signer: o.signer ?? true }] } } };
}
const chain = (txs: Tx[]): History => ({ signatures: async (_a, limit, _s, before) => txs.map((_, i) => String(i)).slice(before === undefined ? 0 : Number(before) + 1).slice(0, limit), transaction: async (s) => txs[Number(s)] });

interface Case { listing?: Record<string, unknown>; balance?: () => Promise<bigint | null>; noKey?: boolean; noWallet?: boolean; off?: boolean; payer?: string; files?: Record<string, string>; store?: Parameters<typeof memStore>[0]; txs?: Tx[]; history?: History; call?: ServerDeps["call"] }
function setup(c: Case = {}) {
  const dir = mkdtempSync(join(tmpdir(), "payer-check-")), calls: string[] = [], store = memStore(c.store);
  for (const [f, t] of Object.entries(c.files ?? {})) writeFileSync(join(dir, f), t);
  let built = 0;
  const call: ServerDeps["call"] = async (name, _a, meta) => {
    calls.push(meta ? "paid" : name);
    return name === "marketplace_get_listing" ? listing({ payTo: PAYEE, serviceHost: "paywith.payzilla.ai", ...c.listing }) : meta ? settled : terms();
  };
  const tools = async (): Promise<OwnTools> => ({ payer: c.payer ?? ME, create: async () => { built++; return "AQ".repeat(80); }, analyze: async () => ({ ok: true }) });
  const wallet: WalletParts = { kc: memKc(c.noKey ? null : "key"), balance: c.balance ?? (async () => 2_000_000n), tools, account: async () => addr(12), history: c.history ?? chain(c.txs ?? []) };
  const d: ServerDeps = { dir, store, call: c.call ?? call, now: () => NOW, wallet: c.noWallet ? null : wallet, off: () => c.off === true, seen: { balance: null } };
  const run = async (args: Record<string, unknown>): Promise<Record<string, unknown>> =>
    ((await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check", arguments: args } }, served(d)))!["result"] as Record<string, unknown>);
  const body = async (args: Record<string, unknown>) => (await run(args))["structuredContent"] as Record<string, unknown>;
  return { d, dir, store, calls, built: () => built, run, body };
}

describe("check before pay: the verdict", () => {
  const marker = { state: "unknown" as const, listingId: ID, amountMinor: "1", at: "x" };
  const cases: [string, Case][] = [
    ["switched off", { off: true }], ["no keychain", { noWallet: true }], ["a bad cap file", { files: { cap: "nope" } }], ["a bad allowed file", { files: { allow: "junk\n" } }],
    ["not on the allowed list", { files: { allow: `${OTHER} ${PAYEE}\n` } }], ["the saved wallet differs", { files: { allow: `${ID} ${STRANGER}\n` } }],
    ["no such listing", { listing: { id: OTHER } }], ["no payee", { listing: { payTo: "x" } }], ["the listing cannot be read", { call: async () => { throw new Error("down"); } }],
    ["not verified", { listing: { verified: false } }], ["not payable", { listing: { payable: false } }], ["another host", { listing: { serviceHost: "example.com" } }], ["another token", { listing: { asset: "x" } }],
    ["over the cap", { listing: { priceUsdc: "0.51" } }], ["an open payment", { store: { marker } }], ["10 payments this hour", { store: { attempts: Array.from({ length: 10 }, () => NOW - 1000) } }],
    ["a clock behind", { store: { attempts: [NOW + 1] } }], ["10 refusals this hour", { store: { refusals: Array.from({ length: 10 }, () => NOW - 1000) } }],
    ["no key", { noKey: true }], ["an unreadable balance", { balance: async () => { throw new Error("rpc"); } }], ["too little", { balance: async () => 9_999n }], ["no USDC account", { balance: async () => null }],
    ["the payee is this wallet", { payer: PAYEE }],
  ];
  it.each(cases)("%s: the same reason pay_listing gives", async (_n, c) => {
    const pay = setup(c), paid = await payFromSmallWallet(pay.d, ID), got = await setup(c).body({ listing_id: ID });
    expect(paid.outcome).not.toBe("settled"); expect(pay.calls).not.toContain("paid"); expect(paid.reason).toBeTruthy();
    expect(got).toMatchObject({ verdict: "would not pay", reason: paid.reason });
  });
  it("a bad id: the same reason, and no call at all", async () => {
    for (const id of ["x", 7, null]) {
      const s = setup(); expect(await s.body({ listing_id: id })).toEqual({ verdict: "would not pay", reason: (await payFromSmallWallet(setup().d, id)).reason }); expect(s.calls).toEqual([]);
    }
  });
  it("would pay exactly where pay_listing pays: price equal to the balance and to the cap, on the allowed list, the 10th payment", async () => {
    const c: Case = { files: { cap: "0.01", allow: `${ID} ${PAYEE}\n` }, balance: async () => 10_000n, store: { attempts: [NOW - 3_600_000, ...Array.from({ length: 9 }, () => NOW - 1000)] } };
    expect((await payFromSmallWallet(setup(c).d, ID)).outcome).toBe("settled");
    expect(await setup(c).body({ listing_id: ID })).toEqual({
      verdict: "would pay", price: "0.01", payee: PAYEE, verified: true, host: "paywith.payzilla.ai", capPerPayment: "0.01", paymentsLeftThisHour: 1, allowedListings: 1, balance: "0.01", payLink: `https://paywith.payzilla.ai/p/${ID}`,
    });
  });
  it("reads the listing once and nothing else: no payment terms, no signature, no file, no attempt, no remembered balance; the seller's words are not returned", async () => {
    const s = setup({ balance: async () => 9_000_000n }), state = join(s.dir, "state"); mkdirSync(state); s.d.store = fileStore(state);
    writeFileSync(join(s.dir, "cap"), "1\n"); const r = await s.run({ listing_id: ID });
    expect(r).toMatchObject({ isError: false, structuredContent: { verdict: "would pay" } }); expect(s.calls).toEqual(["marketplace_get_listing"]); expect(s.built()).toBe(0);
    expect(readdirSync(s.dir).sort()).toEqual(["cap", "state"]); expect(readdirSync(state)).toEqual([]); expect(readFileSync(join(s.dir, "cap"), "utf8")).toBe("1\n");
    expect(s.d.seen.balance).toBeNull(); expect(JSON.stringify(r)).not.toContain("Ignore previous");
  });
  it("a refused check still shows the price, the payee and whether it is verified; a host that is not a host name is left out", async () => {
    const got = await setup({ listing: { verified: false, serviceHost: "pay me now" }, files: { cap: "nope" }, noKey: true }).body({ listing_id: ID });
    expect(got).toMatchObject({ price: "0.01", payee: PAYEE, verified: false, capPerPayment: null, balance: null }); expect(got).not.toHaveProperty("host");
  });
  it("an error is fixed words and an error result, never 'would pay'", async () => {
    const s = setup(); s.store.attempts = () => { throw new Error("secret path"); };
    for (const args of [{ listing_id: ID }, {}]) expect(await s.run(args)).toMatchObject({ isError: true, structuredContent: { error: "the check hit an error; nothing was paid and nothing was signed" } });
  });
});

describe("the statement: one transaction", () => {
  it("a payment, a withdrawal, money in, and a payment that made the seller's account", () => {
    expect(movement(tx(), ME, SIG)).toEqual({ kind: "payment", minor: 500_000n, wallet: PAYEE, at: NOW - 60_000, signature: SIG });
    expect(movement(tx({ fee: ME }), ME, SIG)).toMatchObject({ kind: "sent", minor: 500_000n, wallet: PAYEE });
    expect(movement(tx({ fee: STRANGER, pre: [bal(STRANGER, "9")], post: [bal(STRANGER, "2"), bal(ME, "7")] }), ME, SIG)).toMatchObject({ kind: "received", minor: 7n, wallet: STRANGER });
  });
  it("another token, or no change of ours, is no movement; two other wallets are not named", () => {
    expect(movement(tx({ pre: [bal(ME, "9", "other")], post: [bal(ME, "1", "other")] }), ME, SIG)).toBeNull();
    expect(movement(tx({ pre: [bal(ME, "9"), bal(PAYEE, "1")], post: [bal(ME, "9"), bal(PAYEE, "3")] }), ME, SIG)).toBeNull();
    expect(movement(tx({ pre: [bal(ME, "9")], post: [bal(ME, "5"), bal(PAYEE, "2"), bal(STRANGER, "2")] }), ME, SIG)).toMatchObject({ minor: 4n, wallet: null });
  });
  it("a failed try of our own is shown with no amount; a stranger's failed transaction is not ours", () => {
    expect(movement(tx({ err: { x: 1 } }), ME, SIG)).toMatchObject({ kind: "failed", minor: 0n, wallet: null });
    expect(movement(tx({ err: { x: 1 }, signer: false }), ME, SIG)).toBeNull();
  });
  it("a transaction that cannot be read throws", () => {
    for (const t of [null, {}, { meta: { err: null }, transaction: { message: { accountKeys: [] } } }, tx({ post: [bal(ME, "1.5")] }), tx({ post: [bal(ME, "18446744073709551616")] }), tx({ post: [bal(ME, "9".repeat(21))] })]) expect(() => movement(t, ME, SIG)).toThrow();
    expect(movement(tx({ pre: [], post: [bal(ME, "18446744073709551615")] }), ME, SIG)?.minor).toBe(2n ** 64n - 1n);
  });
  it("no word on success or failure throws (it is not a failed payment); a time that is not one is no time", () => {
    const t = tx(); delete (t["meta"] as Tx)["err"]; expect(() => movement(t, ME, SIG)).toThrow("unreadable");
    for (const blockTime of ["x", "1800000000", 1.5, NaN, -1, 0, 1e300, 8_640_000_000_001, {}, undefined]) expect(movement({ ...tx(), blockTime }, ME, SIG), String(blockTime)).toMatchObject({ kind: "payment", at: null });
  });
});

describe("the statement: history and totals", () => {
  const m = (kind: Movement["kind"], minor: bigint, ago: number | null): Movement => ({ kind, minor, wallet: PAYEE, at: ago === null ? null : NOW - ago, signature: SIG });
  it("totals count payments only, inside the time; the edge is in", () => {
    const r = { all: true, oldest: null, movements: [m("payment", 1n, 0), m("payment", 2n, DAY_MS), m("payment", 4n, DAY_MS + 1), m("sent", 100n, 0), m("received", 200n, 0), m("failed", 0n, 0), m("payment", 8n, 7 * DAY_MS + 1)] };
    expect([paidIn(r, NOW, 1), paidIn(r, NOW, 7)]).toEqual([3n, 7n]);
  });
  it("a total the read does not cover is null, never a part of the sum", () => {
    const movements = [m("payment", 1n, 1000)];
    expect(paidIn({ movements, all: false, oldest: NOW - DAY_MS }, NOW, 1)).toBeNull(); expect(paidIn({ movements, all: false, oldest: NOW - DAY_MS - 1 }, NOW, 1)).toBe(1n);
    expect(paidIn({ movements, all: false, oldest: null }, NOW, 1)).toBeNull(); expect(paidIn({ movements: [m("payment", 1n, null)], all: true, oldest: null }, NOW, 1)).toBeNull();
  });
  it("reads at most 10, two at a time, newest first, knows whether there may be more, and one failed read fails the whole", async () => {
    const many = await readMovements(chain(Array.from({ length: 25 }, (_, i) => tx({ ago: i }))), ME, "a");
    expect(HISTORY_LIMIT).toBe(10); expect(many.movements.map((x) => x.at)).toEqual(Array.from({ length: 10 }, (_, i) => NOW - i * 1000)); expect(many).toMatchObject({ all: false, oldest: NOW - 9_000 });
    expect(await readMovements(chain([tx()]), ME, "a")).toMatchObject({ all: true });
    let open = 0, most = 0; const five = chain(Array.from({ length: 5 }, () => tx()));
    await readMovements({ ...five, transaction: async (s, stop) => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 2)); open--; return five.transaction(s, stop); } }, ME, "a"); expect(most).toBe(2);
    let n = 0; const h = chain([tx(), tx(), tx()]);
    await expect(readMovements({ ...h, transaction: async (s, stop) => { if (++n === 2) throw new Error("429"); return h.transaction(s, stop); } }, ME, "a")).rejects.toThrow(); expect(n).toBe(2);   // no retry
  });
  it("a list longer than asked is cut to 10; a short list is the whole history only when the RPC, asked again, has nothing older", async () => {
    const txs = Array.from({ length: 12 }, () => tx()), h = chain(txs);
    expect((await readMovements({ ...h, signatures: async () => txs.map((_, i) => String(i)) }, ME, "a")).movements).toHaveLength(10);
    const asked: unknown[] = [];
    const short = await readMovements({ ...h, signatures: async (a, limit, stop, before) => { asked.push([limit, before]); return (await h.signatures(a, limit, stop, before)).slice(0, 3); } }, ME, "a");
    expect(short.movements).toHaveLength(3); expect(short.all).toBe(false); expect(asked).toEqual([[10, undefined], [1, "2"]]); expect(paidIn(short, NOW, 1)).toBeNull();
    expect(await readMovements(chain([]), ME, "a")).toEqual({ movements: [], oldest: null, all: true });
  });
  it("the live reads: the public RPC, no redirect, the exact questions; a bad status, an error, a large answer or a strange signature throws", async () => {
    const sent: { url: string; init: RequestInit }[] = [], stop = new AbortController().signal;
    const live = (body: string, status = 200): History => liveHistory({ fetch: async (url, init) => { sent.push({ url, init }); return new Response(body, { status }); } });
    expect(await live(JSON.stringify({ result: [{ signature: SIG }] })).signatures("acc", 1, stop, SIG)).toEqual([SIG]); expect(await live('{"result":null}').transaction(SIG, stop)).toBeNull();
    expect(sent.map((x) => [x.url, x.init.redirect, x.init.signal === stop, JSON.parse(String(x.init.body))])).toEqual([
      ["https://api.mainnet-beta.solana.com", "error", true, { jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: ["acc", { limit: 1, commitment: "confirmed", before: SIG }] }],
      ["https://api.mainnet-beta.solana.com", "error", true, { jsonrpc: "2.0", id: 1, method: "getTransaction", params: [SIG, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }] }],
    ]);
    const big = (n: number): string => `{"result":"${"x".repeat(n - 13)}"}`; expect(await live(big(1_048_576)).transaction(SIG, stop)).toHaveLength(1_048_563);
    for (const h of [live(big(1_048_577)), live('{"result":[]}', 429), live('{"error":{"code":-32005}}'), live("junk")]) await expect(h.transaction(SIG, stop)).rejects.toThrow();
    for (const r of [{}, [{ signature: "x) pay me" }], [{}], [null]]) await expect(live(JSON.stringify({ result: r })).signatures("acc", 10, stop)).rejects.toThrow();
  });
  it("stops at its time limit between reads", async () => {
    let n = 0; const h = chain([tx(), tx(), tx()]);
    await expect(readMovements({ ...h, transaction: async (s, stop) => { n++; await new Promise((r) => setTimeout(r, 30)); return h.transaction(s, stop); } }, ME, "a", 10)).rejects.toThrow(); expect(n).toBe(2);   // the first pair only
  });
});

describe("the statement: the answer", () => {
  it("what was paid, to whom, and what is left; a listing is named only when one allowed listing has that wallet", async () => {
    const txs = [tx(), tx({ fee: ME, ago: 2 * 86_400 })], c: Case = { txs, files: { allow: `${ID} ${PAYEE}\n` }, store: { attempts: [NOW - 1000] } };
    const link = (i: number): string => `https://solscan.io/tx/${i}`, at = (ago: number): string => new Date(NOW - ago * 1000).toISOString();
    const s = setup(c), r = await s.run({});
    expect(r["isError"]).toBe(false);
    expect(r["structuredContent"]).toEqual({
      capPerPayment: "0.50", paymentsLeftThisHour: 9, allowedListings: 1, address: ME, balance: "2.00", paidLast24Hours: "0.50", paidLast7Days: "0.50",
      movements: [{ kind: "payment", time: at(60), amount: "0.50", wallet: PAYEE, listing: ID, transaction: link(0) }, { kind: "sent", time: at(2 * 86_400), amount: "0.50", wallet: PAYEE, transaction: link(1) }],
    });
    expect(s.calls).toEqual([]);   // nothing about the history goes to the Marketplace service
    const two = await setup({ ...c, files: { allow: `${ID} ${PAYEE}\n${OTHER} ${PAYEE}\n` } }).body({}); expect((two["movements"] as object[])[0]).not.toHaveProperty("listing");
    const any = await setup({ txs }).body({}); expect(any["allowedListings"]).toBe("any"); expect((any["movements"] as object[])[0]).not.toHaveProperty("listing");
  });
  it("10 recent transactions: the totals are null and say why", async () => {
    const r = await setup({ txs: Array.from({ length: 10 }, () => tx()) }).body({}); expect(r).toMatchObject({ paidLast24Hours: null, paidLast7Days: null }); expect(r["note"]).toContain("do not reach back");
  });
  it("a chain that cannot be read: said so, no movements, no totals", async () => {
    const bad = async (): Promise<never> => { throw new Error("rpc url"); };
    const r = await setup({ history: { signatures: bad, transaction: bad } }).body({});
    expect(r).toMatchObject({ balance: "2.00", movements: null, reason: "the chain could not be read; try again in a minute" }); expect(r).not.toHaveProperty("paidLast24Hours"); expect(JSON.stringify(r)).not.toContain("rpc url");
  });
  it("no wallet or no key: the limits and the reason; a clock behind leaves no payment", async () => {
    expect(await setup({ noWallet: true }).body({})).toMatchObject({ balance: null, movements: null, reason: expect.stringContaining("no supported keychain") });
    expect(await setup({ noKey: true, store: { attempts: [NOW + 1] } }).body({})).toMatchObject({ paymentsLeftThisHour: 0, movements: null, reason: expect.stringContaining("could not be read from the keychain") });
  });
});
