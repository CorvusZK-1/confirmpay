import test from "node:test";
import assert from "node:assert/strict";
import { createRelayer, LIMITS } from "../lib/relayer.mjs";

const NOW = 1_800_000_000;
const ID = "0x" + "11".repeat(32);
const KEY = "0x" + "22".repeat(32);
const FROM = "0x00000000000000000000000000000000000000aa";
const PAYEE = "0x00000000000000000000000000000000000000bb";
const ZERO = "0x0000000000000000000000000000000000000000";

function setup({ status = 1, payer = ZERO, amount = 1_000_000n, balance = 5_000_000n, gas = 10n ** 18n, simulateError = null } = {}) {
  const sent = [];
  const publicClient = {
    readContract: async ({ functionName }) => {
      if (functionName === "invoices") return [PAYEE, payer, amount, BigInt(NOW + 3600), status, 0n, ZERO, "0x" + "00".repeat(32)];
      if (functionName === "balanceOf") return balance;
      throw new Error("unexpected " + functionName);
    },
    getBalance: async () => gas,
    simulateContract: async () => { if (simulateError) throw simulateError; return {}; },
  };
  const walletClient = { account: { address: "0x00000000000000000000000000000000000000cc" }, writeContract: async (p) => { sent.push(p); return "0x" + "ab".repeat(32); } };
  return { r: createRelayer({ publicClient, walletClient, now: () => NOW }), sent };
}
const body = (over = {}) => ({ invoiceId: ID, expectedNameKey: KEY, auth: { from: FROM, validAfter: 0, validBefore: NOW + 1800, v: 27, r: "0x" + "33".repeat(32), s: "0x" + "44".repeat(32), ...over } });

test("relays a valid open invoice with a legacy tx, only to payWithAuthorization", async () => {
  const { r, sent } = setup();
  const res = await r.relay(body(), "1.1.1.1");
  assert.equal(res.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "legacy");
  assert.equal(sent[0].functionName, "payWithAuthorization");
});
test("rejects malformed input", async () => {
  const { r } = setup();
  assert.equal((await r.relay({ invoiceId: "0x12" }, "ip")).status, 400);
  assert.equal((await r.relay(body({ v: 5 }), "ip")).status, 400);
});
test("rejects signature windows longer than 1 hour and expired ones", async () => {
  const { r } = setup();
  assert.match((await r.relay(body({ validBefore: NOW + 7200 }), "ip")).error, /1 hour/);
  assert.match((await r.relay(body({ validBefore: NOW - 1 }), "ip")).error, /expired/);
});
test("refuses invoices that are not open", async () => {
  for (const status of [0, 2, 3, 4, 5, 6]) {
    const { r, sent } = setup({ status });
    assert.equal((await r.relay(body(), "ip")).ok, false);
    assert.equal(sent.length, 0);
  }
});
test("refuses wrong payer, low balance, over-limit amount, empty relayer", async () => {
  assert.equal((await setup({ payer: PAYEE }).r.relay(body(), "ip")).status, 403);
  assert.equal((await setup({ balance: 1n }).r.relay(body(), "ip")).status, 402);
  assert.equal((await setup({ amount: LIMITS.maxAmount + 1n }).r.relay(body(), "ip")).status, 403);
  assert.equal((await setup({ gas: 1n }).r.relay(body(), "ip")).status, 503);
});
test("does not send when simulation fails (e.g. name mismatch)", async () => {
  const { r, sent } = setup({ simulateError: new Error("revert") });
  const res = await r.relay(body(), "ip");
  assert.equal(res.status, 422);
  assert.equal(sent.length, 0);
});
test("rate-limits per payer per day", async () => {
  const { r } = setup();
  for (let i = 0; i < LIMITS.perPayerPerDay; i++) assert.equal((await r.relay(body(), `ip${i}`)).ok, true);
  assert.equal((await r.relay(body(), "ipX")).status, 429);
});
test("rate-limits per IP per hour", async () => {
  const { r } = setup();
  let last;
  for (let i = 0; i <= LIMITS.perIpPerHour; i++) last = await r.relay(body({ from: "0x" + (i + 1).toString(16).padStart(40, "0") }), "same-ip");
  assert.equal(last.status, 429);
});

// ---------------- gasless take-back
const SIG = "0x" + "55".repeat(65);
function setupRecall({ status = 2, holdEnd = NOW + 300, simulateError = null } = {}) {
  const sent = [];
  const publicClient = {
    readContract: async () => [PAYEE, ZERO, 1_000_000n, BigInt(NOW + 3600), status, BigInt(holdEnd), FROM, "0x" + "00".repeat(32)],
    getBalance: async () => 10n ** 18n,
    simulateContract: async () => { if (simulateError) throw simulateError; return {}; },
  };
  const walletClient = { account: { address: "0x00000000000000000000000000000000000000cc" }, writeContract: async (p) => { sent.push(p); return "0x" + "cd".repeat(32); } };
  return { r: createRelayer({ publicClient, walletClient, now: () => NOW }), sent };
}
test("take-back: relays recallWithSig for a held invoice inside the window", async () => {
  const { r, sent } = setupRecall();
  const res = await r.relayRecall({ invoiceId: ID, deadline: NOW + 600, signature: SIG }, "ip");
  assert.equal(res.ok, true);
  assert.equal(sent[0].functionName, "recallWithSig");
  assert.equal(sent[0].type, "legacy");
});
test("take-back: refuses not-held invoices, ended window, bad input, failing simulation", async () => {
  assert.equal((await setupRecall({ status: 3 }).r.relayRecall({ invoiceId: ID, deadline: NOW + 600, signature: SIG }, "ip")).status, 409);
  assert.equal((await setupRecall({ holdEnd: NOW - 1 }).r.relayRecall({ invoiceId: ID, deadline: NOW + 600, signature: SIG }, "ip")).status, 409);
  assert.equal((await setupRecall().r.relayRecall({ invoiceId: ID, deadline: NOW + 9999, signature: SIG }, "ip")).status, 400);
  assert.equal((await setupRecall().r.relayRecall({ invoiceId: ID, deadline: NOW + 600, signature: "0x12" }, "ip")).status, 400);
  const f = setupRecall({ simulateError: new Error("x") });
  assert.equal((await f.r.relayRecall({ invoiceId: ID, deadline: NOW + 600, signature: SIG }, "ip")).status, 422);
  assert.equal(f.sent.length, 0);
});

test("global hourly cap holds even when IPs and payers rotate", async () => {
  const { r, sent } = setup();
  let last;
  for (let i = 0; i <= LIMITS.globalPerHour; i++) last = await r.relay(body({ from: "0x" + (i + 1).toString(16).padStart(40, "0") }), `ip-${i}`);
  assert.equal(last.status, 429);
  assert.equal(sent.length, LIMITS.globalPerHour);
});
