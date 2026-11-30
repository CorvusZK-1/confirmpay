// Gasless relayer for ConfirmPay. Pays gas for payWithAuthorization only, after strict checks.
// Limits live in memory (fine for a single server instance; use Redis/DB for multi-instance hosting).
import { isAddress, isHex, BaseError, ContractFunctionRevertedError } from "viem";
import { CONFIRMPAY, TUSD8, tokenAbi } from "./aevum.mjs";
import { confirmPayAbi } from "./abis.mjs";

export const LIMITS = {
  maxSigWindowSec: 3600, // signature must expire within 1h
  perIpPerHour: 10,
  perPayerPerDay: 5,
  dailyTxCap: 100, // all relayed txs, all users, per UTC day
  globalPerHour: 30, // all relayed txs, all users, per hour (backstop if IPs are spoofed/rotated)
  maxAmount: 1_000_000_000n, // 1,000 tUSD8 per invoice relayed
  minRelayerGasWei: 2_000_000_000_000_000n, // stop relaying below 0.002 tQDAY
};

const STATUS = ["None", "Open", "Held", "Released", "Recalled", "Cancelled", "Refunded"];

export function createRelayer({ publicClient, walletClient, now = () => Math.floor(Date.now() / 1000), limits = LIMITS }) {
  const ipHits = new Map(); // ip -> [timestamps]
  const payerHits = new Map(); // payer -> [timestamps]
  const inflight = new Set(); // invoice ids being submitted
  let day = 0, dayCount = 0;
  const globalHits = []; // timestamps of all relayed txs in the last hour
  const globalOk = () => { const t = now(); while (globalHits.length && t - globalHits[0] >= 3600) globalHits.shift(); return globalHits.length < (limits.globalPerHour ?? Infinity); };

  const prune = (m, k, windowSec) => {
    const t = now();
    const arr = (m.get(k) || []).filter((x) => t - x < windowSec);
    m.set(k, arr);
    return arr;
  };

  function validateShape(body) {
    const { invoiceId, expectedNameKey, auth } = body || {};
    if (!isHex(invoiceId) || invoiceId.length !== 66) return "invoiceId must be 32-byte hex";
    if (!isHex(expectedNameKey) || expectedNameKey.length !== 66) return "expectedNameKey must be 32-byte hex";
    if (!auth || !isAddress(auth.from)) return "auth.from must be an address";
    if (!isHex(auth.r) || auth.r.length !== 66 || !isHex(auth.s) || auth.s.length !== 66) return "bad signature r/s";
    if (![27, 28].includes(Number(auth.v))) return "bad signature v";
    return null;
  }

  async function relay(body, ip = "unknown") {
    const shapeErr = validateShape(body);
    if (shapeErr) return { ok: false, status: 400, error: shapeErr };
    const { invoiceId, expectedNameKey } = body;
    const auth = { from: body.auth.from, validAfter: BigInt(body.auth.validAfter ?? 0), validBefore: BigInt(body.auth.validBefore), v: Number(body.auth.v), r: body.auth.r, s: body.auth.s };
    const t = now();
    if (auth.validBefore <= BigInt(t)) return { ok: false, status: 400, error: "signature already expired" };
    if (auth.validBefore - BigInt(t) > BigInt(limits.maxSigWindowSec)) return { ok: false, status: 400, error: "signature window longer than 1 hour" };

    // Rate limits.
    const d = Math.floor(t / 86400);
    if (d !== day) { day = d; dayCount = 0; }
    if (dayCount >= limits.dailyTxCap) return { ok: false, status: 429, error: "relayer daily cap reached" };
    if (!globalOk()) return { ok: false, status: 429, error: "relayer is busy (hourly cap reached), try later" };
    if (prune(ipHits, ip, 3600).length >= limits.perIpPerHour) return { ok: false, status: 429, error: "too many requests from this address, try later" };
    const payerKey = auth.from.toLowerCase();
    if (prune(payerHits, payerKey, 86400).length >= limits.perPayerPerDay) return { ok: false, status: 429, error: "daily limit for this payer reached" };
    if (inflight.has(invoiceId)) return { ok: false, status: 409, error: "this invoice is already being submitted" };

    // On-chain checks: the relayer only pays for real, open invoices at the invoice's own price.
    const inv = await publicClient.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoices", args: [invoiceId] });
    const [payee, payer, amount, payBy, status] = inv;
    if (STATUS[status] !== "Open") return { ok: false, status: 409, error: `invoice is ${STATUS[status] === "None" ? "unknown" : STATUS[status].toLowerCase()}` };
    if (BigInt(payBy) < BigInt(t)) return { ok: false, status: 409, error: "invoice expired" };
    if (payer !== "0x0000000000000000000000000000000000000000" && payer.toLowerCase() !== payerKey) return { ok: false, status: 403, error: "this invoice is for a different payer" };
    if (BigInt(amount) > limits.maxAmount) return { ok: false, status: 403, error: "amount above relayer limit" };
    const bal = await publicClient.readContract({ address: TUSD8, abi: tokenAbi, functionName: "balanceOf", args: [auth.from] });
    if (bal < BigInt(amount)) return { ok: false, status: 402, error: "payer does not have enough tUSD8" };
    const gas = await publicClient.getBalance({ address: walletClient.account.address });
    if (gas < limits.minRelayerGasWei) return { ok: false, status: 503, error: "relayer is out of gas" };

    inflight.add(invoiceId);
    try {
      const params = { address: CONFIRMPAY, abi: confirmPayAbi, functionName: "payWithAuthorization", args: [invoiceId, expectedNameKey, auth], account: walletClient.account };
      try {
        await publicClient.simulateContract(params);
      } catch (e) {
        const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
        const name = rev?.data?.errorName || rev?.reason || "reverted";
        const friendly = { NameMismatch: "The name you confirmed does not match this payee. Payment stopped; nothing was sent.", NotAuthorizedPayer: "This invoice is for a different payer." }[name];
        return { ok: false, status: 422, error: friendly || `payment would fail: ${name}` };
      }
      const hash = await walletClient.writeContract({ ...params, type: "legacy" });
      ipHits.get(ip).push(t); payerHits.get(payerKey).push(t); dayCount++; globalHits.push(t);
      return { ok: true, status: 200, hash };
    } finally {
      inflight.delete(invoiceId);
    }
  }
  /// Gasless take-back: submits ConfirmPay.recallWithSig for a payer's signed Recall(id, deadline).
  /// The contract sends the money back to the payer only, so the relayer cannot redirect it.
  async function relayRecall(body, ip = "unknown") {
    const { invoiceId, deadline, signature } = body || {};
    if (!isHex(invoiceId) || invoiceId.length !== 66) return { ok: false, status: 400, error: "invoiceId must be 32-byte hex" };
    if (!isHex(signature) || signature.length !== 132) return { ok: false, status: 400, error: "signature must be 65 bytes" };
    let dl;
    try { dl = BigInt(deadline); } catch { return { ok: false, status: 400, error: "bad deadline" }; }
    const t = now();
    if (dl <= BigInt(t)) return { ok: false, status: 400, error: "signature already expired" };
    if (dl - BigInt(t) > BigInt(limits.maxSigWindowSec)) return { ok: false, status: 400, error: "signature window longer than 1 hour" };
    const d = Math.floor(t / 86400);
    if (d !== day) { day = d; dayCount = 0; }
    if (dayCount >= limits.dailyTxCap) return { ok: false, status: 429, error: "relayer daily cap reached" };
    if (!globalOk()) return { ok: false, status: 429, error: "relayer is busy (hourly cap reached), try later" };
    if (prune(ipHits, ip, 3600).length >= limits.perIpPerHour) return { ok: false, status: 429, error: "too many requests from this address, try later" };
    if (inflight.has(invoiceId)) return { ok: false, status: 409, error: "this invoice is already being submitted" };
    const inv = await publicClient.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoices", args: [invoiceId] });
    if (STATUS[inv[4]] !== "Held") return { ok: false, status: 409, error: `invoice is ${STATUS[inv[4]] === "None" ? "unknown" : STATUS[inv[4]].toLowerCase()}, nothing to take back` };
    if (BigInt(inv[5]) <= BigInt(t)) return { ok: false, status: 409, error: "the take-back window has ended" };
    const gas = await publicClient.getBalance({ address: walletClient.account.address });
    if (gas < limits.minRelayerGasWei) return { ok: false, status: 503, error: "relayer is out of gas" };
    inflight.add(invoiceId);
    try {
      const params = { address: CONFIRMPAY, abi: confirmPayAbi, functionName: "recallWithSig", args: [invoiceId, dl, signature], account: walletClient.account };
      try { await publicClient.simulateContract(params); }
      catch (e) {
        const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
        const name = rev?.data?.errorName || "reverted";
        const friendly = { BadSignature: "That signature is not from the person who paid.", HoldOver: "The take-back window has ended." }[name];
        return { ok: false, status: 422, error: friendly || `take-back would fail: ${name}` };
      }
      const hash = await walletClient.writeContract({ ...params, type: "legacy" });
      ipHits.get(ip).push(t); dayCount++; globalHits.push(t);
      return { ok: true, status: 200, hash };
    } finally { inflight.delete(invoiceId); }
  }

  return { relay, relayRecall, validateShape };
}
