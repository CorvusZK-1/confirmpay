// Shared Vercel handler for the ConfirmPay relayer API. Same checks as app/server.mjs.
// RELAYER_PRIVATE_KEY is a Vercel sensitive env var (a throwaway TEST wallet); it is never logged or returned.
// Rate limits live in memory per function instance: best-effort on serverless (instances can be
// recycled or run in parallel). The hard backstop is the relayer wallet's small tQDAY balance.
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, CONFIRMPAY, REGISTRY, IDENTITY, TUSD8, DEPLOY_BLOCK, EXPLORER } from "./aevum.mjs";
import { createRelayer, LIMITS } from "./relayer.mjs";

let ctx = null;
function context() {
  if (ctx) return ctx;
  const pk = process.env.RELAYER_PRIVATE_KEY;
  if (!pk) throw Object.assign(new Error("relayer not configured"), { status: 503 });
  const account = privateKeyToAccount(pk.startsWith("0x") ? pk : `0x${pk}`);
  const publicClient = createPublicClient({ chain: aevum, transport: http() });
  const walletClient = createWalletClient({ account, chain: aevum, transport: http() });
  ctx = { account, publicClient, relayer: createRelayer({ publicClient, walletClient }), gas: { at: 0, value: 0n } };
  return ctx;
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600" };
const apiHits = new Map();
function apiOk(ip) {
  const t = Date.now();
  const arr = (apiHits.get(ip) || []).filter((x) => t - x < 60_000);
  if (arr.length >= 60) { apiHits.set(ip, arr); return false; }
  arr.push(t); apiHits.set(ip, arr);
  if (apiHits.size > 50_000) apiHits.clear();
  return true;
}
// On Vercel, x-forwarded-for / x-real-ip are set by the platform (client values are overwritten).
const clientIp = (req) => String(req.headers["x-real-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "unknown");
const send = (res, status, obj) => { res.statusCode = status; for (const [k, v] of Object.entries({ ...CORS, "content-type": "application/json", "cache-control": "no-store" })) res.setHeader(k, v); res.end(JSON.stringify(obj)); };

async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let body = typeof req.body === "string" ? req.body : "";
  if (!body) for await (const c of req) { body += c; if (body.length > 4096) throw Object.assign(new Error("request too large"), { status: 413 }); }
  if (body.length > 4096) throw Object.assign(new Error("request too large"), { status: 413 });
  try { return JSON.parse(body || "{}"); } catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
}

export function route(kind) {
  return async function handler(req, res) {
    try {
      if (req.method === "OPTIONS") { res.statusCode = 204; for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v); return res.end(); }
      const ip = clientIp(req);
      if (!apiOk(ip)) return send(res, 429, { error: "too many requests, slow down" });
      const c = context();
      if (kind === "config") {
        if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });
        if (Date.now() - c.gas.at > 30_000) c.gas = { at: Date.now(), value: await c.publicClient.getBalance({ address: c.account.address }) };
        return send(res, 200, { chainId: aevum.id, explorer: EXPLORER, confirmPay: CONFIRMPAY, registry: REGISTRY, identity: IDENTITY, token: TUSD8, deployBlock: DEPLOY_BLOCK.toString(), relayer: c.account.address, relayerGas: c.gas.value.toString(), demoBuyer: null, limits: { maxSigWindowSec: LIMITS.maxSigWindowSec, perIpPerHour: LIMITS.perIpPerHour, perPayerPerDay: LIMITS.perPayerPerDay, dailyTxCap: LIMITS.dailyTxCap, globalPerHour: LIMITS.globalPerHour }, limitsNote: "in-memory per serverless instance (best-effort)" });
      }
      if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
      const body = await readJson(req);
      const r = kind === "relay" ? await c.relayer.relay(body, ip) : await c.relayer.relayRecall(body, ip);
      return send(res, r.status, r.ok ? { hash: r.hash } : { error: r.error });
    } catch (e) {
      if (e.status) return send(res, e.status, { error: e.message });
      console.error("request failed:", e.shortMessage || e.message);
      return send(res, 500, { error: "server error" });
    }
  };
}
