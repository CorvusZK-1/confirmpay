// Headless screen recording of the local ConfirmPay demo with on-screen captions (no voice).
// Needs: server running with DEMO_MODE=1 on 127.0.0.1:8787, and video/ids.json from app/scripts/video-setup.mjs.
import fs from "node:fs";
import { chromium } from "playwright-core";
const ids = JSON.parse(fs.readFileSync(new URL("./ids.json", import.meta.url), "utf8"));
const BASE = "http://127.0.0.1:8787";
const W = 1600, H = 900;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--force-device-scale-factor=1"] });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: new URL("./raw/", import.meta.url).pathname, size: { width: W, height: H } } });
await ctx.addInitScript(() => {
  if (location.hostname === "127.0.0.1") document.addEventListener("DOMContentLoaded", () => { document.body.style.zoom = "1.22"; });
  window.__cap = (text, sub) => {
    let el = document.getElementById("__cap");
    if (!el) {
      el = document.createElement("div"); el.id = "__cap";
      el.style.cssText = "position:fixed;left:50%;bottom:28px;transform:translateX(-50%);max-width:1100px;width:calc(100% - 80px);background:rgba(5,8,15,.92);color:#fff;border:1px solid #3a4a70;border-radius:14px;padding:14px 22px;font:600 24px/1.35 system-ui,sans-serif;text-align:center;z-index:99999;box-shadow:0 8px 30px rgba(0,0,0,.5)";
      document.documentElement.appendChild(el);
    }
    el.innerHTML = text + (sub ? `<div style="font-weight:400;font-size:17px;color:#b8c3dc;margin-top:4px">${sub}</div>` : "");
    el.style.display = text ? "block" : "none";
  };
  window.__card = (html) => {
    let el = document.getElementById("__card");
    if (!el) { el = document.createElement("div"); el.id = "__card"; el.style.cssText = "position:fixed;inset:0;background:#0b1020;color:#e8ecf5;z-index:100000;display:flex;align-items:center;justify-content:center;text-align:center;font-family:system-ui,sans-serif;padding:60px"; document.documentElement.appendChild(el); }
    el.innerHTML = html; el.style.display = html ? "flex" : "none";
  };
});
const page = await ctx.newPage();
const wait = (ms) => page.waitForTimeout(ms);
const cap = (t, s = "") => page.evaluate(([t, s]) => window.__cap(t, s), [t, s]);
const card = (h) => page.evaluate((h) => window.__card(h), h);
const slowType = async (sel, text) => { await page.click(sel); await page.fill(sel, ""); await page.type(sel, text, { delay: 70 }); };
const tab = (name) => page.click(`nav button[data-tab="${name}"]`);

// 0. Title (≈8s)
await page.goto(BASE + "/");
await card(`<div><div style="font-size:64px;font-weight:800">✓ ConfirmPay</div><div style="font-size:30px;margin-top:12px">See the name before you pay — and get 10 minutes to take it back.</div><div style="font-size:20px;color:#9aa6bf;margin-top:28px">Confirmation of Payee for tUSD8 invoices · QDay Aevum testnet (chain 44005)<br>Real on-chain transactions · test tokens only</div></div>`);
await wait(6000);
// 1. Problem (≈9s)
await card(`<div style="max-width:980px"><div style="font-size:40px;font-weight:700">The problem</div><div style="font-size:28px;margin-top:20px;line-height:1.5">A crypto payment shows a 42-character address, not a name.<br>Fake invoices and lookalike names steal real money,<br>and a confirmed transfer can't be undone.</div><div style="font-size:22px;color:#9aa6bf;margin-top:24px">Banks fix this with <b>Confirmation of Payee</b> and clearing windows. ConfirmPay brings both on chain.</div></div>`);
await wait(8000);
await card("");

// 2. Scam invoice (≈30s)
await cap("A customer gets an invoice that claims to be from their roofer.", "Step 1 — a scam invoice from a lookalike name");
await page.click("#connect"); await wait(1500);
await slowType("#payId", ids.scam); await wait(400);
await page.click("#loadInv"); await page.waitForSelector("#typedName", { timeout: 20000 }); await wait(2500);
await cap("ConfirmPay shows who really gets the money: “Acme Roofinq” — with a q.", "Its own registered name — and no ERC-8004 identity");
await wait(4500);
await cap("The customer types the name from their real paperwork…");
await slowType("#typedName", "Acme Roofing (Demo)");
await page.waitForFunction(() => /Name mismatch/.test(document.body.innerText), null, { timeout: 20000 }); await wait(1200);
await cap("✗ Name mismatch — the app warns before anything is signed.", "The on-chain registry is the source of truth, not the invoice PDF");
await wait(4500);
await cap("Pay is blocked. Even if someone bypasses this app, the contract itself refuses.", "ConfirmPay checks the name on chain and reverts with NameMismatch — nothing moves");
await page.click("#payGasless"); await wait(5000);

// 3. Real invoice, gasless pay (≈35s)
await cap("Now the real invoice from Acme Roofing.", "Step 2 — pay the right payee, without gas");
await slowType("#payId", ids.real); await page.click("#loadInv");
await page.waitForSelector("#typedName", { timeout: 20000 }); await wait(2500);
await cap("✓ Registered name  ✓ ERC-8004 identity whose verified wallet matches.", "Two independent on-chain checks on the payee card");
await wait(5000);
await slowType("#typedName", "acme roofing (demo)");
await page.waitForFunction(() => /Matches the name you typed/.test(document.body.innerText), null, { timeout: 20000 }); await wait(800);
await cap("Name matches (case doesn't matter; non-ASCII lookalikes can't even register).");
await wait(3500);
await cap("Pay without gas: the buyer only signs. A relayer submits it and pays the gas.", "Demo wallet = a TEST wallet signed by the local server; in real use your own wallet signs");
await page.click("#payGasless");
await page.waitForSelector("#holdBox", { timeout: 60000 }); await wait(2000);
await cap("Paid — and held for 10 minutes. The countdown is enforced by the contract.", "Status: Held · funds sit in ConfirmPay, not with the vendor yet");
await wait(6000);

// 4. Gasless take-back (≈20s)
await cap("Changed your mind, or spotted a problem? Take it back — still no gas.", "Step 3 — the payer signs a Recall; only the payer's signature works");
await wait(2500);
await page.click("#recall");
await page.waitForFunction(() => /Money returned/.test(document.body.innerText), null, { timeout: 60000 }); await wait(2000);
await cap("↩ Money returned to the payer, on chain. Here is the transaction.", "Explorer link under the card");
await wait(5000);

// 5. Released invoice + receipt (≈15s)
await cap("If nobody objects, after 10 minutes anyone can release the money to the vendor.", "Step 4 — a payment that completed earlier today");
await slowType("#payId", process.env.USE_RUN1 ? ids.releasedRun1 : ids.released); await page.click("#loadInv");
await page.waitForFunction(() => /Paid to the vendor/.test(document.body.innerText), null, { timeout: 30000 }); await wait(2500);
await cap("✓ Released, with a receipt fingerprint anyone can recompute from chain data.");
await wait(5000);

// 6. Activity (≈10s)
await tab("activity"); await page.waitForFunction(() => document.querySelectorAll("#actList li").length > 3, null, { timeout: 60000 });
await cap("Every step is a real Aevum testnet event: registrations, identity links, payments, take-backs, releases.");
await wait(7000);

// 7. Explorer (≈10s)
const recallLink = await page.evaluate(() => [...document.querySelectorAll("#actList a")].find((a) => a.href.includes("/tx/"))?.href);
await page.goto(`https://explorer-test.qday.info/address/0x54Fc0DA79Eb0ada1e0EE7917DBEa23E2B2708674`, { waitUntil: "domcontentloaded" }).catch(() => {});
await wait(4000);
await cap("ConfirmPay on the QDay explorer — source verified.", "0x54Fc…8674 · PayeeRegistry 0x8E83…23bd · ERC-8004 IdentityRegistry 0x5531…82a1");
await wait(6000);

// 8. Close (≈14s)
await card(`<div style="max-width:1050px;text-align:left"><div style="font-size:40px;font-weight:800;text-align:center">Safety built into the contract</div><ul style="font-size:24px;line-height:1.7;margin-top:20px">
<li>Name must match the registry, or the payment is refused (also on the gasless path)</li>
<li>ERC-8004 identity link, re-checked live; breaks if the identity is transferred</li>
<li>10-minute hold · payer can take it back, gasless · one payment per invoice, exact amount</li>
<li>Relayer can't redirect money: signatures are bound to one invoice; caps, rate limits, simulation first</li>
<li>No admin keys, no upgrades, no pause · 40+ tests · verified contracts</li></ul>
<div style="font-size:20px;color:#9aa6bf;text-align:center;margin-top:16px">ConfirmPay · QDay Aevum Builder Challenge #1 · Confirmation of Payee + Invoice Payments</div></div>`);
await wait(9000);
await ctx.close(); await browser.close();
console.log("recorded");
