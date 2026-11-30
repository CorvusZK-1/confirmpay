// Release a held invoice after its hold window (anyone may call). Usage: node scripts/release.mjs <invoiceId> [stateLabel]
import fs from "node:fs";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, CONFIRMPAY, txLink } from "../lib/aevum.mjs";
import { confirmPayAbi } from "../lib/abis.mjs";
import { loadEnvFile, key } from "../lib/env.mjs";
const [id, label] = process.argv.slice(2);
const acct = privateKeyToAccount(key(loadEnvFile("confirmpay-testnet.env").DEPLOYER_PRIVATE_KEY));
const pub = createPublicClient({ chain: aevum, transport: http() });
const inv = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoices", args: [id] });
for (;;) { const now = (await pub.getBlock()).timestamp; if (now >= inv[5]) break; const w = Number(inv[5] - now) + 3; console.log(`waiting ${w}s`); await new Promise((r) => setTimeout(r, Math.min(w, 60) * 1000)); }
const p = { address: CONFIRMPAY, abi: confirmPayAbi, functionName: "release", args: [id], account: acct };
await pub.simulateContract(p);
const hash = await createWalletClient({ account: acct, chain: aevum, transport: http() }).writeContract({ ...p, type: "legacy" });
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`released: ${txLink(hash)} (${r.status})`);
if (label) { const f = new URL(`../${process.env.STATE_FILE || "demo-state-v2.json"}`, import.meta.url); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.steps[label] = { hash, block: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), from: acct.address }; fs.writeFileSync(f, JSON.stringify(s, null, 2)); }
