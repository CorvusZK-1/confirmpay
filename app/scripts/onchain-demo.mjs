// End-to-end ConfirmPay v2 demo on QDay Aevum testnet (needs `npm start` running for the relayer API).
// Resumable: progress (tx hashes only, never keys) is saved in demo-state-v2.json.
// Usage: node scripts/onchain-demo.mjs
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, parseEther, keccak256, toHex, BaseError, ContractFunctionRevertedError } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, TUSD8, REGISTRY, IDENTITY, CONFIRMPAY, tokenAbi, tusd8Domain, receiveAuthTypes, confirmPayDomain, recallTypes, txLink } from "../lib/aevum.mjs";
import { confirmPayAbi, registryAbi, identityAbi } from "../lib/abis.mjs";
import { loadEnvFile, key } from "../lib/env.mjs";

const API = process.env.API || "http://127.0.0.1:8787";
const STATE = new URL("../demo-state-v2.json", import.meta.url);
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { steps: {}, checks: {}, ids: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));

const dep = loadEnvFile("confirmpay-testnet.env");
const demo = loadEnvFile("confirmpay-demo.env");
const payer = privateKeyToAccount(key(dep.DEPLOYER_PRIVATE_KEY)); // payer (pays own gas) + relayer
const vendor = privateKeyToAccount(key(demo.VENDOR_PRIVATE_KEY));
const buyer = privateKeyToAccount(key(demo.BUYER_PRIVATE_KEY)); // gasless buyer, never holds tQDAY
const scammer = privateKeyToAccount(key(demo.SCAMMER_PRIVATE_KEY));

const pub = createPublicClient({ chain: aevum, transport: http() });
const wallet = (account) => createWalletClient({ account, chain: aevum, transport: http() });
const NAME = "Acme Roofing (Demo)";
const SCAM_NAME = "Acme Roofinq (Demo)"; // lookalike: q instead of g
const AMT = 500_000n; // 0.50 tUSD8
const ZERO32 = "0x" + "00".repeat(32);

const record = (name, hash, r, extra = {}) => {
  state.steps[name] = { hash, block: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), ...extra };
  save();
  console.log(`+ ${name}: ${txLink(hash)} (gas ${r.gasUsed})`);
};
async function send(name, account, params) {
  if (state.steps[name]) { console.log(`= ${name}: ${txLink(state.steps[name].hash)}`); return; }
  const sim = await pub.simulateContract({ account, ...params });
  const hash = await wallet(account).writeContract({ ...params, type: "legacy" });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${name} reverted: ${hash}`);
  record(name, hash, r, { from: account.address });
  return sim.result;
}
async function sendValue(name, to, value) {
  if (state.steps[name]) return;
  const hash = await wallet(payer).sendTransaction({ to, value, type: "legacy" });
  record(name, hash, await pub.waitForTransactionReceipt({ hash }));
}
async function expectRevert(label, account, params, expected) {
  try { await pub.simulateContract({ account, ...params }); throw new Error(`${label}: expected ${expected}`); }
  catch (e) {
    const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    if (rev?.data?.errorName !== expected) throw e;
    state.checks[label] = `refused with ${expected} (simulated on the live contract, no gas spent)`; save();
    console.log(`x ${label}: ${expected}`);
  }
}
async function api(path, body) {
  const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
}
const salt = (s) => keccak256(toHex(`confirmpay-v2-${s}`));
const cp = (functionName, args) => ({ address: CONFIRMPAY, abi: confirmPayAbi, functionName, args });
const read = (address, abi, functionName, args) => pub.readContract({ address, abi, functionName, args });
const invId = (who, s) => read(CONFIRMPAY, confirmPayAbi, "invoiceId", [who, salt(s)]);
const payBy = () => BigInt(Math.floor(Date.now() / 1000) + 3 * 86400);
const ref = (s) => keccak256(toHex(`Invoice ${s}: roof repair, 0.50 tUSD8`));
const tusd = (a) => read(TUSD8, tokenAbi, "balanceOf", [a]);

async function gaslessPay(label, id, nameKey) {
  if (state.steps[label]) { console.log(`= ${label}: ${txLink(state.steps[label].hash)}`); return; }
  const nonce = await read(CONFIRMPAY, confirmPayAbi, "authorizationNonce", [id]);
  const inv = await read(CONFIRMPAY, confirmPayAbi, "invoices", [id]);
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 1800);
  const sig = await buyer.signTypedData({ domain: tusd8Domain, types: receiveAuthTypes, primaryType: "ReceiveWithAuthorization", message: { from: buyer.address, to: CONFIRMPAY, value: inv[2], validAfter: 0n, validBefore, nonce } });
  const auth = { from: buyer.address, validAfter: "0", validBefore: validBefore.toString(), r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: parseInt(sig.slice(130, 132), 16) };
  const res = await api("/api/relay", { invoiceId: id, expectedNameKey: nameKey, auth });
  if (!res.hash) throw new Error(`${label}: ${res.error}`);
  record(label, res.hash, await pub.waitForTransactionReceipt({ hash: res.hash }), { via: "relayer API /api/relay", signer: buyer.address });
  return auth;
}
async function gaslessRecall(label, id) {
  if (state.steps[label]) { console.log(`= ${label}: ${txLink(state.steps[label].hash)}`); return; }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const signature = await buyer.signTypedData({ domain: confirmPayDomain, types: recallTypes, primaryType: "Recall", message: { id, deadline } });
  const res = await api("/api/relay-recall", { invoiceId: id, deadline: deadline.toString(), signature });
  if (!res.hash) throw new Error(`${label}: ${res.error}`);
  record(label, res.hash, await pub.waitForTransactionReceipt({ hash: res.hash }), { via: "relayer API /api/relay-recall", signer: buyer.address });
}
async function releaseAfterHold(label, id) {
  if (state.steps[label]) { console.log(`= ${label}: ${txLink(state.steps[label].hash)}`); return; }
  const inv = await read(CONFIRMPAY, confirmPayAbi, "invoices", [id]);
  for (;;) {
    const now = (await pub.getBlock()).timestamp;
    if (now >= inv[5]) break;
    const w = Number(inv[5] - now) + 3;
    console.log(`… ${label}: hold ends in ${w}s`);
    await new Promise((r) => setTimeout(r, Math.min(w, 60) * 1000));
  }
  await send(label, payer, cp("release", [id]));
}

async function main() {
  state.addresses = { payer: payer.address, vendor: vendor.address, buyer: buyer.address, scammer: scammer.address };
  state.contracts = { identity: IDENTITY, registry: REGISTRY, confirmPay: CONFIRMPAY };
  save();
  // Gas for vendor (top up) and scammer.
  if (!state.steps.fundVendor && (await pub.getBalance({ address: vendor.address })) < parseEther("0.005")) await sendValue("fundVendor", vendor.address, parseEther("0.01"));
  await sendValue("fundScammer", scammer.address, parseEther("0.005"));

  // 1. Vendor claims the name (done in run 1 if already registered) + links an ERC-8004 identity.
  const p = await read(REGISTRY, registryAbi, "payeeOf", [vendor.address]);
  if (p.wallet.toLowerCase() !== vendor.address.toLowerCase()) await send("register", vendor, { address: REGISTRY, abi: registryAbi, functionName: "register", args: [NAME, ZERO32] });
  const uri = `data:application/json,${JSON.stringify({ type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: NAME, description: "ConfirmPay demo payee (test only)" })}`;
  if (!state.ids.agentId) {
    const agentId = await send("identityRegister8004", vendor, { address: IDENTITY, abi: identityAbi, functionName: "register", args: [uri] });
    state.ids.agentId = agentId.toString(); save();
  }
  await send("linkIdentity8004", vendor, { address: REGISTRY, abi: registryAbi, functionName: "linkIdentity", args: [IDENTITY, BigInt(state.ids.agentId)] });
  const goodKey = await read(REGISTRY, registryAbi, "nameKey", [NAME]);

  // Test-fund top-ups (vendor received run-1 payments).
  if (!state.steps.vendorTopUpPayer && (await tusd(payer.address)) < 2n * AMT) await send("vendorTopUpPayer", vendor, { address: TUSD8, abi: tokenAbi, functionName: "transfer", args: [payer.address, 2n * AMT] });
  if (!state.steps.vendorTopUpBuyer && (await tusd(buyer.address)) < 3n * AMT) await send("vendorTopUpBuyer", vendor, { address: TUSD8, abi: tokenAbi, functionName: "transfer", args: [buyer.address, 3n * AMT] });

  // 1b. A scammer registers a lookalike name (allowed: it's a different ASCII name) and sends a fake invoice.
  await send("scammerRegister", scammer, { address: REGISTRY, abi: registryAbi, functionName: "register", args: [SCAM_NAME, ZERO32] });
  const S = await invId(scammer.address, "scam");
  await send("scamInvoice", scammer, cp("createInvoice", [salt("scam"), buyer.address, AMT, payBy(), ref("SCAM")]));
  state.ids.scam = S; save();
  await expectRevert("scamInvoicePaidWithRealVendorName", buyer, cp("payWithAuthorization", [S, goodKey, { from: buyer.address, validAfter: 0n, validBefore: 9999999999n, v: 27, r: ZERO32, s: ZERO32 }]), "NameMismatch");
  const scamRelay = await api("/api/relay", { invoiceId: S, expectedNameKey: goodKey, auth: { from: buyer.address, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 600), v: 27, r: "0x" + "11".repeat(32), s: "0x" + "22".repeat(32) } });
  state.checks.scamViaRelayer = `HTTP ${scamRelay.status}: ${scamRelay.error}`; save();
  console.log("x scam invoice via relayer:", scamRelay.status, scamRelay.error);

  // 2. Invoice A: payer pays with own gas, then takes it back during the hold.
  const A = await invId(vendor.address, "A"); state.ids.A = A; save();
  await send("createInvoiceA", vendor, cp("createInvoice", [salt("A"), payer.address, AMT, payBy(), ref("A")]));
  const allowance = await read(TUSD8, tokenAbi, "allowance", [payer.address, CONFIRMPAY]);
  if (!state.steps.approve && allowance < 2n * AMT) await send("approve", payer, { address: TUSD8, abi: tokenAbi, functionName: "approve", args: [CONFIRMPAY, 2n * AMT] });
  await send("payA", payer, cp("pay", [A, goodKey]));
  await send("recallA", payer, cp("recall", [A]));

  // 3. Invoice B: paid, early release refused, released after the hold.
  const B = await invId(vendor.address, "B"); state.ids.B = B; save();
  await send("createInvoiceB", vendor, cp("createInvoice", [salt("B"), payer.address, AMT, payBy(), ref("B")]));
  await send("payB", payer, cp("pay", [B, goodKey]));
  if (!state.steps.releaseB) await expectRevert("earlyReleaseRefused", payer, cp("release", [B]), "HoldActive");

  // 4. Gasless buyer: pays C through the relayer, then takes it back gasless (recallWithSig).
  const C = await invId(vendor.address, "C"); state.ids.C = C; save();
  await send("createInvoiceC", vendor, cp("createInvoice", [salt("C"), buyer.address, AMT, payBy(), ref("C")]));
  const authC = await gaslessPay("payGaslessC", C, goodKey);
  if (authC) { const replay = await api("/api/relay", { invoiceId: C, expectedNameKey: goodKey, auth: authC }); state.checks.relayerReplay = `HTTP ${replay.status}: ${replay.error}`; save(); }
  if (!state.steps.recallGaslessC) {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const forged = await scammer.signTypedData({ domain: confirmPayDomain, types: recallTypes, primaryType: "Recall", message: { id: C, deadline } });
    const f = await api("/api/relay-recall", { invoiceId: C, deadline: deadline.toString(), signature: forged });
    state.checks.forgedRecallViaRelayer = `HTTP ${f.status}: ${f.error}`; save();
    console.log("x forged take-back:", f.status, f.error);
  }
  await gaslessRecall("recallGaslessC", C);

  // 5. Gasless buyer pays E (typing the name in lower case); released to the vendor after the hold.
  const E = await invId(vendor.address, "E"); state.ids.E = E; save();
  await send("createInvoiceE", vendor, cp("createInvoice", [salt("E"), buyer.address, AMT, payBy(), ref("E")]));
  await gaslessPay("payGaslessE", E, await read(REGISTRY, registryAbi, "nameKey", ["acme roofing (demo)"]));
  await releaseAfterHold("releaseB", B);
  await releaseAfterHold("releaseE", E);
  await expectRevert("recallAfterReleaseRefused", payer, cp("recall", [B]), "WrongStatus");

  const [ir, aid, valid] = await read(REGISTRY, registryAbi, "identityOf", [vendor.address]);
  state.checks.identityLink = `vendor linked ERC-8004 identity #${aid} in ${ir}, valid=${valid}`;
  const bal = async (a) => ({ tQDAY: (Number(await pub.getBalance({ address: a })) / 1e18).toFixed(6), tUSD8: (Number(await tusd(a)) / 1e6).toFixed(2) });
  state.finalBalances = { payer: await bal(payer.address), vendor: await bal(vendor.address), buyer: await bal(buyer.address), scammer: await bal(scammer.address), confirmPayContract: await bal(CONFIRMPAY) };
  save();
  console.log(JSON.stringify({ checks: state.checks, finalBalances: state.finalBalances }, null, 1));
}
main().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
