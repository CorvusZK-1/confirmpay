// End-to-end check of a running relayer (local or hosted): a vendor invoice is paid gaslessly by the
// test buyer through POST /api/relay, then taken back gaslessly through POST /api/relay-recall.
// Usage: node scripts/relay-e2e.mjs [apiBase=http://127.0.0.1:8787]
// Test keys come from ~/.secrets (confirmpay-demo.env); they are never printed.
import { createPublicClient, createWalletClient, http, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, CONFIRMPAY, REGISTRY, tusd8Domain, receiveAuthTypes, confirmPayDomain, recallTypes, txLink } from "../lib/aevum.mjs";
import { confirmPayAbi, registryAbi } from "../lib/abis.mjs";
import { loadEnvFile, key } from "../lib/env.mjs";

const API = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const demo = loadEnvFile("confirmpay-demo.env");
const vendor = privateKeyToAccount(key(demo.VENDOR_PRIVATE_KEY));
const buyer = privateKeyToAccount(key(demo.BUYER_PRIVATE_KEY));
const pub = createPublicClient({ chain: aevum, transport: http() });
const vw = createWalletClient({ account: vendor, chain: aevum, transport: http() });
const post = async (p, b) => { const r = await fetch(`${API}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status}: ${j.error}`); return j; };

const cfg = await (await fetch(`${API}/api/config`)).json();
console.log("relayer", cfg.relayer, "gas wei", cfg.relayerGas);
const salt = keccak256(toHex(`e2e-${Date.now()}`));
const amount = 100_000n; // 0.10 tUSD8
const payBy = BigInt(Math.floor(Date.now() / 1000) + 3600);
const id = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoiceId", args: [vendor.address, salt] });
const h0 = await vw.writeContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "createInvoice", args: [salt, buyer.address, amount, payBy, keccak256(toHex("relay e2e check"))], type: "legacy" });
await pub.waitForTransactionReceipt({ hash: h0 });
console.log("invoice", id, "created", txLink(h0));

const nonce = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "authorizationNonce", args: [id] });
const validBefore = BigInt(Math.floor(Date.now() / 1000) + 1800);
const sig = await buyer.signTypedData({ domain: tusd8Domain, types: receiveAuthTypes, primaryType: "ReceiveWithAuthorization", message: { from: buyer.address, to: CONFIRMPAY, value: amount, validAfter: 0n, validBefore, nonce } });
const expectedNameKey = await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "nameKey", args: ["Acme Roofing (Demo)"] });
const pay = await post("/api/relay", { invoiceId: id, expectedNameKey, auth: { from: buyer.address, validAfter: "0", validBefore: validBefore.toString(), r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: parseInt(sig.slice(130, 132), 16) } });
const r1 = await pub.waitForTransactionReceipt({ hash: pay.hash });
console.log("gasless pay", r1.status, txLink(pay.hash));

const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
const signature = await buyer.signTypedData({ domain: confirmPayDomain, types: recallTypes, primaryType: "Recall", message: { id, deadline } });
const rec = await post("/api/relay-recall", { invoiceId: id, deadline: deadline.toString(), signature });
const r2 = await pub.waitForTransactionReceipt({ hash: rec.hash });
console.log("gasless take-back", r2.status, txLink(rec.hash));
const inv = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoices", args: [id] });
console.log("final status", ["None", "Open", "Held", "Released", "Recalled", "Cancelled", "Refunded"][inv[4]]);
