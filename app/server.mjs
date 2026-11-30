// ConfirmPay server: serves the web app and the gasless relayer API.
// Run: npm run build && npm start   (http://127.0.0.1:8787)
// Env: RELAYER_PRIVATE_KEY (test wallet with tQDAY) or a ~/.secrets env file; PORT, HOST, TRUSTED_IP_HEADER.
// DEMO_MODE=1 (local recording only): adds a server-held *test* buyer wallet that can sign gasless
// payments/take-backs from the page, so the flow can be shown without a browser wallet extension.
import http from "node:http";
import fs from "node:fs";
import { createPublicClient, createWalletClient, http as httpT, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, CONFIRMPAY, REGISTRY, IDENTITY, TUSD8, DEPLOY_BLOCK, EXPLORER, tusd8Domain, receiveAuthTypes, confirmPayDomain, recallTypes } from "./lib/aevum.mjs";
import { confirmPayAbi } from "./lib/abis.mjs";
import { createRelayer, LIMITS } from "./lib/relayer.mjs";
import { loadEnvFile, key } from "./lib/env.mjs";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const fromFile = (f, k) => { try { return loadEnvFile(f)[k]; } catch { return undefined; } };
const pk = process.env.RELAYER_PRIVATE_KEY || fromFile(process.env.RELAYER_ENV_FILE || "confirmpay-testnet.env", "DEPLOYER_PRIVATE_KEY");
if (!pk) { console.error("Set RELAYER_PRIVATE_KEY (a TEST wallet with tQDAY for gas)."); process.exit(1); }
const account = privateKeyToAccount(key(pk));
const publicClient = createPublicClient({ chain: aevum, transport: httpT() });
const walletClient = createWalletClient({ account, chain: aevum, transport: httpT() });
const relayer = createRelayer({ publicClient, walletClient });

const DEMO = process.env.DEMO_MODE === "1";
let demoBuyer = null;
if (DEMO) {
  if (!["127.0.0.1", "localhost", "::1"].includes(HOST)) { console.error("DEMO_MODE only runs on localhost."); process.exit(1); }
  const bk = process.env.DEMO_BUYER_PRIVATE_KEY || fromFile("confirmpay-demo.env", "BUYER_PRIVATE_KEY");
  if (bk) demoBuyer = privateKeyToAccount(key(bk));
}

const files = { "/": ["web/index.html", "text/html"], "/index.html": ["web/index.html", "text/html"], "/app.js": ["web/dist-app.js", "text/javascript"], "/style.css": ["web/style.css", "text/css"] };
const trusted = process.env.TRUSTED_IP_HEADER?.toLowerCase();
// Client IP: first entry of the trusted proxy header (e.g. x-forwarded-for on Render), else the socket address.
const clientIp = (req) => { const h = trusted && req.headers[trusted]; return String((h && String(h).split(",")[0].trim()) || req.socket.remoteAddress); };
// Cheap per-IP limit on all API calls (protects the public RPC from being hammered through us).
const apiHits = new Map();
const apiOk = (ip) => { const t = Date.now(); const arr = (apiHits.get(ip) || []).filter((x) => t - x < 60_000); if (arr.length >= 60) { apiHits.set(ip, arr); return false; } arr.push(t); apiHits.set(ip, arr); if (apiHits.size > 50_000) apiHits.clear(); return true; };
let gasCache = { at: 0, value: 0n };
const relayerGas = async () => { if (Date.now() - gasCache.at > 30_000) gasCache = { at: Date.now(), value: await publicClient.getBalance({ address: account.address }) }; return gasCache.value; };
// CORS: the relayer API may be called from a static copy of the page (e.g. GitHub Pages). Requests are
// signature-bound and rate-limited, so any origin is allowed.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600" };
const json = (res, status, obj) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...CORS }); res.end(JSON.stringify(obj)); };
async function readBody(req) {
  let body = "";
  for await (const c of req) { body += c; if (body.length > 4096) throw Object.assign(new Error("request too large"), { status: 413 }); }
  try { return JSON.parse(body || "{}"); } catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
}
const sigParts = (sig) => ({ r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: parseInt(sig.slice(130, 132), 16) });

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const ip = clientIp(req);
  try {
    if (url.pathname.startsWith("/api/") && !apiOk(ip)) return json(res, 429, { error: "too many requests, slow down" });
    if (req.method === "GET" && files[url.pathname]) {
      const [f, type] = files[url.pathname];
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY" });
      return res.end(fs.readFileSync(new URL(f, import.meta.url)));
    }
    if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) { res.writeHead(204, CORS); return res.end(); }
    if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true });
    if (req.method === "GET" && url.pathname === "/api/config") {
      const gas = await relayerGas();
      return json(res, 200, { chainId: aevum.id, explorer: EXPLORER, confirmPay: CONFIRMPAY, registry: REGISTRY, identity: IDENTITY, token: TUSD8, deployBlock: DEPLOY_BLOCK.toString(), relayer: account.address, relayerGas: gas.toString(), demoBuyer: demoBuyer?.address || null, limits: { maxSigWindowSec: LIMITS.maxSigWindowSec, perIpPerHour: LIMITS.perIpPerHour, perPayerPerDay: LIMITS.perPayerPerDay, dailyTxCap: LIMITS.dailyTxCap, globalPerHour: LIMITS.globalPerHour } });
    }
    if (req.method === "POST" && url.pathname === "/api/relay") {
      const r = await relayer.relay(await readBody(req), ip);
      return json(res, r.status, r.ok ? { hash: r.hash } : { error: r.error });
    }
    if (req.method === "POST" && url.pathname === "/api/relay-recall") {
      const r = await relayer.relayRecall(await readBody(req), ip);
      return json(res, r.status, r.ok ? { hash: r.hash } : { error: r.error });
    }
    // ---- demo-only signer (localhost + DEMO_MODE=1). Signs only for ConfirmPay, at the on-chain amount.
    if (demoBuyer && req.method === "POST" && url.pathname === "/api/demo/sign-pay") {
      const { invoiceId } = await readBody(req);
      if (!isHex(invoiceId) || invoiceId.length !== 66) return json(res, 400, { error: "bad invoice id" });
      const inv = await publicClient.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoices", args: [invoiceId] });
      if (inv[4] !== 1) return json(res, 409, { error: "invoice is not open" });
      const nonce = await publicClient.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "authorizationNonce", args: [invoiceId] });
      const validBefore = BigInt(Math.floor(Date.now() / 1000) + 1800);
      const sig = await demoBuyer.signTypedData({ domain: tusd8Domain, types: receiveAuthTypes, primaryType: "ReceiveWithAuthorization", message: { from: demoBuyer.address, to: CONFIRMPAY, value: inv[2], validAfter: 0n, validBefore, nonce } });
      return json(res, 200, { auth: { from: demoBuyer.address, validAfter: "0", validBefore: validBefore.toString(), ...sigParts(sig) } });
    }
    if (demoBuyer && req.method === "POST" && url.pathname === "/api/demo/sign-recall") {
      const { invoiceId } = await readBody(req);
      if (!isHex(invoiceId) || invoiceId.length !== 66) return json(res, 400, { error: "bad invoice id" });
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const signature = await demoBuyer.signTypedData({ domain: confirmPayDomain, types: recallTypes, primaryType: "Recall", message: { id: invoiceId, deadline } });
      return json(res, 200, { deadline: deadline.toString(), signature });
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    if (e.status) return json(res, e.status, { error: e.message });
    console.error("request failed:", e.shortMessage || e.message);
    json(res, 500, { error: "server error" });
  }
}).listen(PORT, HOST, () => console.log(`ConfirmPay demo on http://${HOST}:${PORT} (relayer ${account.address}${demoBuyer ? `, DEMO buyer ${demoBuyer.address}` : ""})`));
