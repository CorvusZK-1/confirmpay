// ConfirmPay web demo (vanilla JS + viem). Reads go straight to the Aevum RPC; gasless payments go
// through the relayer API (/api/relay). The page also works as a static site (e.g. GitHub Pages):
// set <meta name="confirmpay-api" content="https://your-relayer"> to point it at a hosted relayer;
// with no relayer, gasless buttons explain that and normal wallet payments still work. All on-chain text is escaped before display.
import { createPublicClient, createWalletClient, custom, http, keccak256, toHex, isAddress, isHex, parseUnits, formatUnits, BaseError, ContractFunctionRevertedError } from "viem";
import { aevum, CONFIRMPAY, REGISTRY, IDENTITY, TUSD8, DEPLOY_BLOCK, EXPLORER, tokenAbi, tusd8Domain, receiveAuthTypes, confirmPayDomain, recallTypes, txLink, addrLink } from "../lib/aevum.mjs";
import { confirmPayAbi, registryAbi, identityAbi } from "../lib/abis.mjs";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const fmt = (u) => Number(formatUnits(BigInt(u), 6)).toFixed(2);
const STATUS = ["None", "Open", "Held", "Released", "Recalled", "Cancelled", "Refunded"];
const ZERO = "0x0000000000000000000000000000000000000000";
const pub = createPublicClient({ chain: aevum, transport: http() });
let account = null, wallet = null, ticker = null, mode = null; // mode: "injected" | "demo"
let cfg = {}, lastTx = null;
const API = (document.querySelector('meta[name="confirmpay-api"]')?.content || "").replace(/\/$/, "");
const NO_RELAYER = "The gasless relayer isn't available on this copy of the demo. Use \"Pay with my own gas\" with a browser wallet (it needs a little tQDAY for gas).";
const cfgReady = fetch(`${API}/api/config`).then((r) => r.json()).then((c) => { cfg = c; if (c.demoBuyer && !window.ethereum) $("connect").textContent = "Use demo buyer wallet"; }).catch(() => {});

function toast(msg, ms = 4000) { const t = $("toast"); t.textContent = msg; t.style.display = "block"; clearTimeout(t._h); t._h = setTimeout(() => (t.style.display = "none"), ms); }
function errText(e) {
  const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
  const n = rev?.data?.errorName;
  const map = { NameMismatch: "The name doesn't match this payee. Payment stopped; nothing was sent.", NameTaken: "That name is already taken.", AlreadyRegistered: "This wallet already has a name.", InvalidName: "Names must be 3–64 plain ASCII characters, no leading/trailing spaces.", NotPayee: "Register a name first.", HoldOver: "The 10-minute recall window has ended.", HoldActive: "The hold window is still running.", NotPaidBy: "Only the person who paid can recall.", WrongStatus: "The invoice is not in the right state for that.", Expired: "This invoice has expired.", NotAuthorizedPayer: "This invoice is for a different payer.", IdentityMismatch: "That ERC-8004 identity's wallet is not yours.", NotRegistered: "Register a name first." };
  return map[n] || e.shortMessage || e.message || String(e);
}

// ---------- tabs
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
function showTab(t) {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === t));
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("active", s.id === `tab-${t}`));
  if (t === "activity") loadActivity();
}
$("lnkCp").href = addrLink(CONFIRMPAY); $("lnkReg").href = addrLink(REGISTRY);

// ---------- wallet
async function refreshAcct() {
  const bal = await pub.readContract({ address: TUSD8, abi: tokenAbi, functionName: "balanceOf", args: [account] });
  $("acct").textContent = `${mode === "demo" ? "Demo buyer " : ""}${short(account)} · ${fmt(bal)} tUSD8`;
}
async function connect() {
  await cfgReady;
  if (!window.ethereum && cfg.demoBuyer) {
    account = cfg.demoBuyer; mode = "demo";
    await refreshAcct(); $("connect").textContent = "Demo wallet (test)"; return;
  }
  if (!window.ethereum) { toast("No browser wallet found. Install MetaMask or Rabby to pay; you can still look things up."); return; }
  const [a] = await window.ethereum.request({ method: "eth_requestAccounts" });
  try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xabe5" }] }); }
  catch { await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{ chainId: "0xabe5", chainName: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: ["https://rpc-test.qday.info"], blockExplorerUrls: ["https://explorer-test.qday.info"] }] }); }
  account = a; mode = "injected"; wallet = createWalletClient({ account: a, chain: aevum, transport: custom(window.ethereum) });
  await refreshAcct();
  $("connect").textContent = "Connected";
}
async function needInjected() { await needWallet(); if (mode !== "injected") throw new Error("This step needs a browser wallet (MetaMask/Rabby) with a little tQDAY."); }
// Gasless signatures: browser wallet signs, or (local DEMO_MODE only) the server's test buyer signs.
async function signPay(id, inv) {
  if (mode === "demo") {
    const r = await fetch(`${API}/api/demo/sign-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invoiceId: id }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error); return j.auth;
  }
  const nonce = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "authorizationNonce", args: [id] });
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 1800);
  const sig = await wallet.signTypedData({ account, domain: tusd8Domain, types: receiveAuthTypes, primaryType: "ReceiveWithAuthorization", message: { from: account, to: CONFIRMPAY, value: inv.amount, validAfter: 0n, validBefore, nonce } });
  return { from: account, validAfter: "0", validBefore: validBefore.toString(), r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: parseInt(sig.slice(130, 132), 16) };
}
async function signRecall(id) {
  if (mode === "demo") {
    const r = await fetch(`${API}/api/demo/sign-recall`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invoiceId: id }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
  }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const signature = await wallet.signTypedData({ account, domain: confirmPayDomain, types: recallTypes, primaryType: "Recall", message: { id, deadline } });
  return { deadline: deadline.toString(), signature };
}
async function postJson(path, body) {
  let r;
  try { r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw new Error(NO_RELAYER); }
  const j = await r.json().catch(() => ({ error: NO_RELAYER })); if (!r.ok) throw new Error(j.error); return j;
}
$("connect").addEventListener("click", () => connect().catch((e) => toast(errText(e))));
async function needWallet() { if (!account) await connect(); if (!account) throw new Error("Connect a wallet first."); }
async function sendTx(params) {
  await pub.simulateContract({ account, ...params });
  const hash = await wallet.writeContract({ account, ...params, type: "legacy" });
  toast("Sent. Waiting for the network…");
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("Transaction failed");
  return hash;
}

// ---------- payee card
async function payeeCard(addr, typedName) {
  const p = await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "payeeOf", args: [addr] });
  if (p.wallet === ZERO) return { html: `<div class="alert bad"><b>⚠ Not a registered payee.</b> This address has no public name. Don't pay unless you're sure.</div>`, ok: false };
  let match = null;
  if (typedName) {
    try { match = await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "confirm", args: [addr, typedName] }); } catch { match = false; }
  }
  const status = !p.active ? `<span class="badge bad">Deactivated</span>` : `<span class="badge ok">✓ Registered name</span>`;
  const since = new Date(Number(p.registeredAt) * 1000).toLocaleDateString();
  const [idReg, agentId, idValid] = await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "identityOf", args: [addr] });
  let idHtml = "";
  if (idReg !== ZERO) idHtml = idValid
    ? ` <a class="badge ok" href="${EXPLORER}/token/${esc(idReg)}/instance/${esc(agentId)}" target="_blank" rel="noopener">✓ ERC-8004 identity #${esc(agentId)}</a>`
    : ` <span class="badge bad">⚠ ERC-8004 identity #${esc(agentId)} no longer points to this wallet</span>`;
  let m = "";
  if (typedName) m = match ? `<div class="alert ok">✓ Matches the name you typed: <b>${esc(typedName)}</b></div>` : `<div class="alert bad"><b>✗ Name mismatch.</b> You typed <b>${esc(typedName)}</b>, but this wallet is registered as <b>${esc(p.name)}</b>. This is how invoice scams work. Don't pay.</div>`;
  return { html: `<div class="payee"><div><div class="big">${esc(p.name)}</div><div class="mono"><a href="${addrLink(addr)}" target="_blank" rel="noopener">${esc(addr)}</a></div><div class="badges">${status}${idHtml} <span class="hint">since ${esc(since)}</span></div></div></div>${m}`, ok: p.active && (match !== false), name: p.name, active: p.active };
}

// ---------- check tab
$("doCheck").addEventListener("click", async () => {
  const name = $("chkName").value.trim(), addr = $("chkAddr").value.trim();
  const out = $("chkResult");
  try {
    if (addr && !isAddress(addr)) throw new Error("That address doesn't look right.");
    if (!name && !addr) throw new Error("Type a name or an address.");
    if (addr) { out.innerHTML = `<div class="card">${(await payeeCard(addr, name || null)).html}</div>`; return; }
    const [w, active] = await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "resolve", args: [name] });
    if (w === ZERO) { out.innerHTML = `<div class="card"><div class="alert warn">No payee is registered under <b>${esc(name)}</b>.</div></div>`; return; }
    out.innerHTML = `<div class="card">${(await payeeCard(w, name)).html}${active ? "" : `<div class="alert bad">This name has been deactivated.</div>`}</div>`;
  } catch (e) { out.innerHTML = `<div class="card"><div class="alert bad">${esc(errText(e))}</div></div>`; }
});

// ---------- vendor tab
$("doReg").addEventListener("click", async () => {
  const out = $("regResult");
  try {
    await needInjected();
    const name = $("regName").value.trim();
    await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "nameKey", args: [name] });
    const hash = await sendTx({ address: REGISTRY, abi: registryAbi, functionName: "register", args: [name, `0x${"00".repeat(32)}`] });
    out.innerHTML = `<div class="alert ok">✓ Registered <b>${esc(name)}</b>. <a href="${txLink(hash)}" target="_blank" rel="noopener">View on explorer</a></div>`;
  } catch (e) { out.innerHTML = `<div class="alert bad">${esc(errText(e))}</div>`; }
});
$("doLink").addEventListener("click", async () => {
  const out = $("linkResult");
  try {
    await needInjected();
    const sim = await pub.simulateContract({ account, address: IDENTITY, abi: identityAbi, functionName: "register", args: [`data:application/json,${JSON.stringify({ type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: $("regName").value.trim() || "ConfirmPay payee", description: "ConfirmPay payee identity" })}`] });
    const h1 = await wallet.writeContract({ ...sim.request, type: "legacy" });
    await pub.waitForTransactionReceipt({ hash: h1 });
    const h2 = await sendTx({ address: REGISTRY, abi: registryAbi, functionName: "linkIdentity", args: [IDENTITY, sim.result] });
    out.innerHTML = `<div class="alert ok">✓ ERC-8004 identity #${esc(sim.result)} created and linked. <a href="${txLink(h2)}" target="_blank" rel="noopener">View on explorer</a></div>`;
  } catch (e) { out.innerHTML = `<div class="alert bad">${esc(errText(e))}</div>`; }
});
$("doInv").addEventListener("click", async () => {
  const out = $("invResult");
  try {
    await needInjected();
    const amt = parseUnits(String($("invAmt").value || "0"), 6);
    if (amt <= 0n) throw new Error("Enter an amount above zero.");
    const payer = $("invPayer").value.trim() || ZERO;
    if (!isAddress(payer)) throw new Error("Payer address doesn't look right.");
    const hours = Math.min(720, Math.max(1, Number($("invHours").value) || 24));
    const memo = $("invMemo").value.trim();
    const salt = keccak256(toHex(`${Date.now()}-${crypto.getRandomValues(new Uint32Array(4)).join("-")}`));
    const payBy = BigInt(Math.floor(Date.now() / 1000) + hours * 3600);
    const id = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoiceId", args: [account, salt] });
    const hash = await sendTx({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "createInvoice", args: [salt, payer, amt, payBy, keccak256(toHex(memo || "invoice"))] });
    const link = `${location.origin}${location.pathname}?invoice=${id}`;
    out.innerHTML = `<div class="alert ok">✓ Invoice created for ${fmt(amt)} tUSD8. Send your customer this link:<div class="mono">${esc(link)}</div><a href="${txLink(hash)}" target="_blank" rel="noopener">View on explorer</a></div>`;
  } catch (e) { out.innerHTML = `<div class="alert bad">${esc(errText(e))}</div>`; }
});

// ---------- pay tab
async function readInvoice(id) {
  const r = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "invoices", args: [id] });
  return { payee: r[0], payer: r[1], amount: r[2], payBy: Number(r[3]), status: STATUS[r[4]], holdEnd: Number(r[5]), paidBy: r[6], refHash: r[7] };
}
function timeline(inv, now) {
  const s = inv.status;
  const paid = ["Held", "Released", "Recalled", "Refunded"].includes(s);
  const cls = (c) => `class="${c}"`;
  return `<div class="timeline"><div ${cls("done")}>Invoice</div><div ${cls(paid ? "done" : "now")}>Paid</div><div ${cls(s === "Held" ? "now" : paid ? "done" : "")}>Hold (10 min)</div><div ${cls(s === "Released" ? "done" : ["Recalled", "Refunded"].includes(s) ? "stop" : "")}>${s === "Recalled" ? "Recalled" : s === "Refunded" ? "Refunded" : "Released"}</div></div>`;
}
async function renderInvoice() {
  const id = $("payId").value.trim();
  const out = $("invCard");
  clearInterval(ticker);
  if (!isHex(id) || id.length !== 66) { out.innerHTML = `<div class="card"><div class="alert bad">That invoice code doesn't look right (it starts with 0x and is 66 characters).</div></div>`; return; }
  const inv = await readInvoice(id);
  if (inv.status === "None") { out.innerHTML = `<div class="card"><div class="alert bad">No invoice with that code exists.</div></div>`; return; }
  const now = Math.floor(Date.now() / 1000);
  const card = await payeeCard(inv.payee, null);
  let body = `<div class="card"><div class="hint">${inv.status === "Open" ? "You'd be paying" : "Payee"}</div>${card.html}<div class="big" style="margin-top:10px">${fmt(inv.amount)} tUSD8</div><div class="hint">Status: <b>${esc(inv.status)}</b>${inv.payer !== ZERO ? ` · only ${esc(short(inv.payer))} may pay` : ""} · expires ${esc(new Date(inv.payBy * 1000).toLocaleString())}</div>${timeline(inv, now)}`;
  if (inv.status === "Open") {
    body += `<label>Type the business name exactly as it appears on your invoice <input id="typedName" placeholder="e.g. Acme Roofing (Demo)" /></label><div id="nameCheck"></div>
      <div class="row"><button id="payGasless">Pay without gas (sign only)</button><button id="payStd" class="secondary">Pay with my own gas</button></div>
      <p class="hint">Your money is held for 10 minutes. During that time you can take it back with one click.</p>`;
  }
  if (inv.status === "Held") {
    body += `<div id="holdBox" class="alert warn"></div><div class="row"><button id="recall" class="danger">Take my money back (no gas needed)</button><button id="release" class="secondary">Release to vendor</button></div>`;
  }
  if (["Released", "Recalled", "Refunded"].includes(inv.status)) {
    const receipt = await pub.readContract({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "receiptHash", args: [id] });
    body += `<div class="alert ${inv.status === "Released" ? "ok" : "warn"}">${inv.status === "Released" ? "✓ Paid to the vendor." : "↩ Money returned to the payer."}<div class="hint">Receipt fingerprint</div><div class="mono">${esc(receipt)}</div></div>`;
  }
  if (lastTx) body += `<div class="hint" style="margin-top:8px">Last transaction: <a href="${txLink(lastTx)}" target="_blank" rel="noopener">${esc(short(lastTx))} on the explorer</a></div>`;
  out.innerHTML = body + `</div>`;

  if (inv.status === "Open") {
    let seq = 0;
    const check = async () => {
      const my = ++seq;
      const n = $("typedName").value.trim();
      if (!n) { $("nameCheck").innerHTML = ""; return false; }
      const c = await payeeCard(inv.payee, n);
      if (my !== seq) return c.ok; // a newer keystroke is being checked; don't show stale results
      $("nameCheck").innerHTML = c.html.includes("Name mismatch") || c.html.includes("Matches") ? c.html.slice(c.html.indexOf('<div class="alert')) : "";
      return c.ok;
    };
    $("typedName").addEventListener("input", () => check().catch(() => {}));
    const nameKey = async () => pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "nameKey", args: [$("typedName").value.trim()] });
    $("payGasless").addEventListener("click", async (ev) => {
      try {
        if (!(await check())) throw new Error("Type the matching business name first.");
        await cfgReady; if (!cfg.relayer) throw new Error(NO_RELAYER);
        await needWallet();
        ev.target.disabled = true;
        const auth = await signPay(id, inv);
        const j = await postJson(`${API}/api/relay`, { invoiceId: id, expectedNameKey: await nameKey(), auth });
        toast("Signed. The relayer is paying the gas…");
        await pub.waitForTransactionReceipt({ hash: j.hash });
        toast("Paid. Money is on hold for 10 minutes.");
        lastTx = j.hash; refreshAcct().catch(() => {});
        renderInvoice();
      } catch (e) { ev.target.disabled = false; toast(errText(e), 7000); }
    });
    $("payStd").addEventListener("click", async (ev) => {
      try {
        if (!(await check())) throw new Error("Type the matching business name first.");
        await needInjected();
        ev.target.disabled = true;
        const allowance = await pub.readContract({ address: TUSD8, abi: tokenAbi, functionName: "allowance", args: [account, CONFIRMPAY] });
        if (allowance < inv.amount) await sendTx({ address: TUSD8, abi: tokenAbi, functionName: "approve", args: [CONFIRMPAY, inv.amount] });
        const hash = await sendTx({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "pay", args: [id, await nameKey()] });
        toast("Paid. Money is on hold for 10 minutes.");
        renderInvoice();
      } catch (e) { ev.target.disabled = false; toast(errText(e), 7000); }
    });
  }
  if (inv.status === "Held") {
    const tick = () => {
      const left = inv.holdEnd - Math.floor(Date.now() / 1000);
      if (left > 0) { $("holdBox").innerHTML = `⏳ On hold. The payer can take it back for <b>${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}</b>.`; $("recall").disabled = false; $("release").disabled = true; }
      else { $("holdBox").innerHTML = "Hold window over. Anyone can now release the money to the vendor."; $("recall").disabled = true; $("release").disabled = false; }
    };
    tick(); ticker = setInterval(tick, 1000);
    const act = (fn) => async (ev) => { try { await needInjected(); ev.target.disabled = true; const h = await sendTx({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: fn, args: [id] }); toast("Done."); renderInvoice(); } catch (e) { ev.target.disabled = false; toast(errText(e), 7000); } };
    $("recall").addEventListener("click", async (ev) => {
      try {
        await cfgReady;
        if (!cfg.relayer) { // no relayer: take it back directly from the wallet (needs a little tQDAY)
          await needInjected(); ev.target.disabled = true;
          await sendTx({ address: CONFIRMPAY, abi: confirmPayAbi, functionName: "recall", args: [id] });
          toast("Done. Your money is back in your wallet."); renderInvoice(); return;
        }
        await needWallet(); ev.target.disabled = true;
        const { deadline, signature } = await signRecall(id);
        const j = await postJson(`${API}/api/relay-recall`, { invoiceId: id, deadline, signature });
        toast("Signed. Taking your money back…");
        await pub.waitForTransactionReceipt({ hash: j.hash });
        toast("Done. Your money is back in your wallet.");
        lastTx = j.hash; refreshAcct().catch(() => {});
        renderInvoice();
      } catch (e) { ev.target.disabled = false; toast(errText(e), 7000); }
    });
    $("release").addEventListener("click", act("release"));
  }
}
$("loadInv").addEventListener("click", () => renderInvoice().catch((e) => toast(errText(e))));

// ---------- activity (eth_getLogs is limited to 1,000 blocks on Aevum, so scan in chunks)
async function loadActivity() {
  const list = $("actList");
  list.innerHTML = "<li>Loading…</li>";
  try {
    const latest = await pub.getBlockNumber();
    const from = latest - 20000n > DEPLOY_BLOCK ? latest - 20000n : DEPLOY_BLOCK;
    const logs = [];
    for (let s = from; s <= latest; s += 1000n) {
      const e = s + 999n > latest ? latest : s + 999n;
      const [a, b] = await Promise.all([
        pub.getContractEvents({ address: CONFIRMPAY, abi: confirmPayAbi, fromBlock: s, toBlock: e }),
        pub.getContractEvents({ address: REGISTRY, abi: registryAbi, fromBlock: s, toBlock: e }),
      ]);
      logs.push(...a, ...b);
    }
    logs.sort((x, y) => Number(y.blockNumber - x.blockNumber) || y.logIndex - x.logIndex);
    const label = (l) => {
      const a = l.args;
      switch (l.eventName) {
        case "PayeeRegistered": return `🪪 <b>${esc(a.name)}</b> registered ${esc(short(a.wallet))}`;
        case "InvoiceCreated": return `🧾 Invoice for ${fmt(a.amount)} tUSD8 from ${esc(short(a.payee))}`;
        case "Held": return `⏳ ${fmt(a.amount)} tUSD8 paid by ${esc(short(a.payer))}, on hold`;
        case "Recalled": return `↩ ${fmt(a.amount)} tUSD8 taken back by ${esc(short(a.payer))}`;
        case "Rejected": return `↩ Vendor refunded ${fmt(a.amount)} tUSD8`;
        case "Released": return `✅ ${fmt(a.amount)} tUSD8 released to ${esc(short(a.payee))}`;
        case "InvoiceCancelled": return `✗ Invoice cancelled`;
        case "IdentityLinked": return `🔗 ${esc(short(a.wallet))} linked ERC-8004 identity #${esc(a.agentId)}`;
        default: return esc(l.eventName);
      }
    };
    list.innerHTML = logs.length ? logs.map((l) => `<li>${label(l)} · <a href="${txLink(l.transactionHash)}" target="_blank" rel="noopener">tx</a>${l.args?.id ? ` · <a href="?invoice=${esc(l.args.id)}">open</a>` : ""}</li>`).join("") : "<li>No activity yet.</li>";
  } catch (e) { list.innerHTML = `<li>${esc(errText(e))}</li>`; }
}
$("loadAct").addEventListener("click", loadActivity);

// deep link
const q = new URLSearchParams(location.search).get("invoice");
if (q) { $("payId").value = q; renderInvoice().catch((e) => toast(errText(e))); }
