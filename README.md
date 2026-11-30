# ConfirmPay

**See the name before you send the money, and get 10 minutes to take it back.**

ConfirmPay brings bank-style **Confirmation of Payee** to stablecoin invoices on **QDay Aevum testnet (chain 44005)**. Payments are in **tUSD8** (`0x456569838f1d43009A91ebA4263147Afd7233483`, 6 decimals). Test tokens only.

Built for the QDay Aevum Builder Challenge #1. Tracks: **Confirmation of Payee** (primary) and **Invoice Payments**.

- **Try it live:** https://corvuszk-1.github.io/confirmpay/ (see [Try it](#try-it) for sample invoice codes)
- Demo video (2:25): [video/ConfirmPay-demo.mp4](video/ConfirmPay-demo.mp4)
- Live testnet contracts, source verified: [Deployments](#deployments-aevum-testnet-44005)
- Every demo transaction with explorer links: [docs/EVIDENCE.md](docs/EVIDENCE.md)
- Design and threat model: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Demo video script: [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md)

## Try it
Open **https://corvuszk-1.github.io/confirmpay/**. You can do the read-only checks without a wallet:

| Paste this invoice code in **Pay an invoice** | What you'll see |
|---|---|
| `0xb30b9a4d65320fe84857c13bfea0f5807901182b3188984cb8023904d038fd20` | A real invoice from **Acme Roofing (Demo)**, with its ERC-8004 identity check. Type `Acme Roofing (Demo)` to get the green match. |
| `0xd9c43a20059d0755fd589dc70a8b1d215148bde19e5ef0d04b14a6075cf2fd14` | A fake invoice from the lookalike **Acme Roofinq (Demo)**. Type the name on your paperwork, `Acme Roofing (Demo)`, and it shows a mismatch. If you try to pay anyway, the contract refuses (`NameMismatch`). |

Both are 0.10 tUSD8, open to any payer, and valid until Jan 30, 2027, 4 PM PT (unless someone pays them first). **Check a payee** and **Activity** also work without a wallet.

To pay, register a name or create an invoice, connect MetaMask or Rabby; the page adds Aevum testnet (chain 44005) for you. You need test tUSD8 and a little tQDAY from the Aevum faucet.

**Gasless pay on the hosted page:** the page is a static site on GitHub Pages, and it calls a hosted relayer at https://confirmpay-relayer.vercel.app (Vercel free Hobby plan, code in [relayer-vercel/](relayer-vercel/)). "Pay without gas" and the gasless take-back work there with a browser wallet that holds test tUSD8 but no tQDAY. The relayer pays gas from its own throwaway test wallet, `0xf756e4458E54032A54caAE63f4A8c0d6874Ff953`, which holds only a small amount of tQDAY. On serverless, the relayer's rate limits are kept per function instance, so they are best-effort; the wallet's small balance is the hard cap. If the relayer is down or out of gas, "Pay with my own gas" still works. To check a relayer end to end: `node app/scripts/relay-e2e.mjs https://confirmpay-relayer.vercel.app` (uses test keys from `~/.secrets`).

## The problem
A crypto payment shows a 42-character address, not a name. Fake invoices, lookalike names and copy-paste mistakes cost real money, and a confirmed transfer can't be undone. Banks solve the first part with *Confirmation of Payee* and the second with clearing windows. ConfirmPay brings both on chain, enforced by the contract rather than by the app.

## How it works (for a payer)
1. **Open the invoice.** The payee card shows the vendor's **registered name** (from `PayeeRegistry`, not from the PDF) and, if linked, a **✓ ERC-8004 identity** whose verified wallet matches.
2. **Type the name on your paperwork.** If it doesn't match, the app shows a red warning. Even if someone bypasses the app, the contract refuses with `NameMismatch` and nothing moves.
3. **Pay, with or without gas.** With *Pay without gas* you only sign (EIP-3009 `ReceiveWithAuthorization`, bound to this one invoice), and the relayer pays the gas.
4. **10-minute hold.** The money sits in ConfirmPay. During the hold you can **take it back with one signature, still no gas** (`recallWithSig`). The vendor can also refund.
5. **Released.** After the hold, anyone can release the money to the vendor. A receipt hash anyone can recompute is emitted.

States: `Open → Held → Released | Recalled | Refunded`, or `Open → Cancelled`.

## For a vendor
Register a public name once (`PayeeRegistry.register`). Names are 3–64 printable **ASCII** characters and case-insensitive, so Cyrillic or other homoglyph lookalikes can't be registered, and a name stays reserved even after deactivation. Optionally create an **ERC-8004 identity** and link it (`linkIdentity`). The link is accepted only if the identity's verified `agentWallet` is your wallet, and it is re-checked live on every read. Create invoices with an amount, an optional named payer, an expiry and a hash of the off-chain details. Then share the link.

## Safety properties (enforced on chain, all tested)
- **Name check:** payment is refused if the confirmed name isn't the payee's active registered name. This also applies on the gasless path.
- **One payment per invoice**, exact amount, by the named payer if there is one. Invoice ids are bound to the payee address, so nobody can squat them.
- **Signatures can't be redirected:** the EIP-3009 nonce is bound to one invoice, and `receiveWithAuthorization` blocks front-running. The take-back signature `Recall(id, deadline)` only ever refunds the original payer.
- **Hold window:** recall is allowed only by the payer and only inside the window. Release is allowed only after it, by anyone, so funds can't get stuck.
- **ERC-8004 link** breaks automatically if the identity NFT is transferred, because the registry clears `agentWallet`.
- **No admin keys, no upgrades, no pause.** Money is conserved; a 6-decimal fuzz test covers both recall and release.

Relayer (`app/lib/relayer.mjs`) rules:
- It only calls `payWithAuthorization` and `recallWithSig`.
- It only acts on real, open (or held) invoices, at the invoice's own amount, under 1,000 tUSD8.
- Signatures must expire within 1 hour.
- It simulates first and never sends a failing transaction.
- Caps: 10 per IP per hour, 5 per payer per day, 30 per hour and 100 per day in total. It stops when its gas drops below 0.002 tQDAY.
- The server also limits every API caller to 60 requests a minute.
- The hosted demo uses its own throwaway test wallet for gas, holding only a small amount of tQDAY.
- Limits are kept in memory, which suits a single server.

## Deployments (Aevum testnet 44005)
| Contract | Address |
|---|---|
| ConfirmPay (10-min hold, gasless take-back) | [0x54Fc0DA79Eb0ada1e0EE7917DBEa23E2B2708674](https://explorer-test.qday.info/address/0x54Fc0DA79Eb0ada1e0EE7917DBEa23E2B2708674) |
| PayeeRegistry (with ERC-8004 links) | [0x8E83419D8A57410e22dD30310937Ffa3f7D023bd](https://explorer-test.qday.info/address/0x8E83419D8A57410e22dD30310937Ffa3f7D023bd) |
| IdentityRegistry8004 (ERC-8004 identity registry) | [0x55319Ee7748f234C58ebC5EB69406Cad733C82a1](https://explorer-test.qday.info/address/0x55319Ee7748f234C58ebC5EB69406Cad733C82a1) |

Deployed from block 4539633, legacy (type 0) transactions, source verified on the QDay explorer. The earlier v1 (without gasless take-back or ERC-8004) is also listed in EVIDENCE.md.

**About ERC-8004:** we found no canonical ERC-8004 registry deployed on Aevum testnet, so we ship a small, non-upgradeable registry that follows the ERC-8004 Identity Registry interface:
- ERC-721 identities, with `register`, `setAgentURI` and `get/setMetadata`;
- a reserved `agentWallet`, changeable only with an EIP-712/ERC-1271 proof and cleared on transfer.

`PayeeRegistry.linkIdentity` accepts **any** ERC-8004 registry address.

## Run it
Contracts (Foundry):
```bash
forge test                                                              # unit + fuzz, Shanghai EVM
forge test --match-path "test/fork/*" --fork-url https://rpc-test.qday.info  # against the real tUSD8
node tools/check-shanghai.mjs                                           # no Cancun opcodes in bytecode
./deploy.sh                                                             # needs a funded TEST wallet in ~/.secrets
```

Web app + relayer (Node 20+):
```bash
cd app && npm install && npm run build
npm test            # relayer safety tests
npm start           # http://127.0.0.1:8787
```
Environment variables:

| Variable | What it does |
|---|---|
| `RELAYER_PRIVATE_KEY` | A **test** wallet holding some tQDAY. The relayer pays gas from it. |
| `PORT` / `HOST` | Defaults: 8787 / 127.0.0.1. |
| `TRUSTED_IP_HEADER` | The client-IP header to trust when the app runs behind a proxy. |
| `DEMO_MODE=1` | Localhost only. Adds a server-held test buyer wallet, so the flow can be shown without a browser extension. |

Static copy of the page (what GitHub Pages serves): `cd app && npm run build`, then publish `web/index.html`, `web/style.css` and `web/dist-app.js` (renamed `app.js`).

Docker:
```bash
docker build -t confirmpay ./app
docker run --rm -p 8787:8787 -e RELAYER_PRIVATE_KEY=0x<test-wallet-key> confirmpay
```

The page has four tabs:
- **Pay an invoice:** payee card, type-the-name check, gasless or normal pay, live hold countdown, gasless take-back, release, and the receipt.
- **Check a payee.**
- **I'm a vendor:** claim a name, link an ERC-8004 identity, and create an invoice link.
- **Activity:** an on-chain event feed that reads at most 1,000 blocks per request, to respect the RPC limit.

It works in a desktop browser with MetaMask or Rabby, and on phones.

Reproduce the whole on-chain demo: `cd app && npm start & node scripts/onchain-demo.mjs`.

## Post-quantum readiness (honest)
Aevum accounts use ordinary ECDSA today, and the ML-DSA/hybrid precompiles are **not live**, so a payment here is **not** post-quantum. Two things prepare for that:
- payees can register a hash commitment to a future ML-DSA-65 key;
- every payment emits a receipt hash that can later be attested with a hybrid or ML-DSA signature.

No precompile is called.

## Aevum specifics honoured
- Solidity 0.8.24 compiled for **Shanghai**, with OpenZeppelin 5.0.2, chosen because later versions emit `MCOPY`.
- Legacy (type 0) transactions.
- `eth_getLogs` requests in chunks of 1,000 blocks.
- HTTPS polling only.
- tUSD8 math uses 6 decimals.

## Layout
```
src/            ConfirmPay.sol, PayeeRegistry.sol, IdentityRegistry8004.sol, IERC3009.sol
test/           unit/fuzz tests (mock tUSD8), Extensions.t.sol (take-back, ERC-8004), fork/ (real tUSD8)
script/, deploy.sh, tools/check-shanghai.mjs
relayer-vercel/ the same relayer as Vercel functions (hosted demo)
app/            server.mjs (web + relayer), lib/ (chain config, ABIs, relayer), web/ (UI), scripts/ (demo), Dockerfile
docs/           ARCHITECTURE.md, EVIDENCE.md, VIDEO_SCRIPT.md
video/          headless recorder for the demo video
```

## Credits / licenses
MIT. The contract and app code is original and was written during the challenge window. It uses Foundry, forge-std, OpenZeppelin Contracts 5.0.2 (MIT) and viem (MIT). Chain parameters and the tUSD8 EIP-712 domain follow the official Aevum Starter Kit (MIT, PQA Labs); no starter-kit code is copied. The ERC-8004 interface follows the ERC-8004 specification.

## Status
Testnet prototype; **not audited**. Do not use it with real funds.
