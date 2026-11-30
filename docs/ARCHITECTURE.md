# ConfirmPay architecture

```
                 ┌────────────────────┐   linkIdentity (agentWallet must = payee)   ┌──────────────────────┐
 Vendor ─register─▶   PayeeRegistry    ├────────────────────────────────────────────▶ ERC-8004 Identity     │
                 │ name ⇄ wallet,      │◀── identityOf: live getAgentWallet check ──┤ Registry (any)       │
                 │ ASCII, reserved     │                                             └──────────────────────┘
                 └─────────▲──────────┘
                           │ isConfirmed(payee, nameKey)
 Vendor ─createInvoice─▶ ┌─┴──────────────────────┐ transferFrom / receiveWithAuthorization ┌────────┐
                         │      ConfirmPay         ├────────────────────────────────────────▶│ tUSD8  │
 Payer ─pay────────────▶ │ Open → Held (10 min)    │                                         └────────┘
 Relayer ─payWithAuth──▶ │ recall / recallWithSig  │──▶ refund payer
 Relayer ─recallWithSig▶ │ reject (vendor)         │──▶ refund payer
 Anyone ─release───────▶ │ after hold              │──▶ pay vendor + Released(receiptHash)
                         └─────────────────────────┘
 Browser (viem) ── reads RPC directly; signs EIP-712 ── POST /api/relay, /api/relay-recall ──▶ Relayer (server.mjs)
```

## Components
- **PayeeRegistry** maps a unique normalised name to a wallet, with an `active` flag and an optional ML-DSA-65 key commitment. A name stays reserved after deactivation. It can link an ERC-8004 identity, and `identityOf` re-checks that link live, so it fails safely if the external call fails.
- **ConfirmPay** is the invoice state machine and escrow. Token, registry and hold time are immutable. It uses an EIP-712 domain `("ConfirmPay","1")` for `Recall(bytes32 id,uint256 deadline)`, verified with OpenZeppelin `SignatureChecker`, so EOAs and ERC-1271 smart wallets both work.
- **IdentityRegistry8004** is an ERC-8004 Identity Registry, deployed because Aevum has no canonical one. It is non-upgradeable and has no owner.
- **Relayer** (`app/lib/relayer.mjs` and `app/server.mjs`) is a small Node HTTP service. It only submits `payWithAuthorization` and `recallWithSig`, it checks on-chain state and simulates before sending, and it applies rate limits.
- **Web UI** (`app/web`) is vanilla JS plus viem, bundled with esbuild:
  - a payee card with ERC-8004 badge and a type-the-name check;
  - a timeline with a live hold countdown, gasless take-back and a receipt;
  - an activity feed that reads logs in chunks of at most 1,000 blocks;
  - a mobile layout;
  - all on-chain strings are HTML-escaped.

## Threats considered
| Threat | Mitigation |
|---|---|
| Lookalike vendor name (homoglyphs) | ASCII-only, case-insensitive names. A visually different ASCII lookalike ("Roofinq") can register, but it **won't match** the name the payer types from their real paperwork, so the payment is refused on chain. |
| Fake invoice from a registered scammer | The payee card shows the scammer's own name and no ERC-8004 identity. The name check fails, so `NameMismatch` reverts. |
| Squatting a vendor's invoice ids | id = keccak(payee, salt) |
| Underpay or front-run "mark paid" (a known flaw in the kit's sample) | Exact amount, a named payer if set, one payment per invoice, and `receiveWithAuthorization` (only the target contract can pull) |
| Replaying or redirecting a signature | The EIP-3009 nonce is keccak(contract, chainId, invoiceId). A Recall signature is bound to (id, deadline) and only refunds `paidBy`. |
| Relayer abuse (gas drain) | It only relays at the invoice's own amount and only for real Open/Held invoices. It simulates first, caps per IP, per payer and per day, and has a minimum gas floor. |
| Stuck funds | Release after the hold is permissionless. |
| Compromised admin | None exists: no owner, no upgrade, no pause. |
| Identity transferred to someone else | ERC-8004 clears `agentWallet` on transfer, so `identityOf.valid` becomes false and the UI warns. |

**Known limits:**
- The registry proves *name ⇄ address*, not real-world legitimacy.
- ASCII-only names exclude non-Latin business names. That needs richer ERC-8004 metadata, which is on the roadmap.
- Relayer limits are kept in memory, which suits a single instance.
- The contracts are not audited.

## Aevum specifics
- Shanghai EVM: `tools/check-shanghai.mjs` scans the bytecode for Cancun opcodes, and OpenZeppelin is pinned to 5.0.2.
- Legacy transactions.
- `eth_getLogs` requests are limited to 1,000 blocks.
- HTTPS polling only, because WebSocket isn't available.
- tUSD8 EIP-712 domain is `("tUSD8","2")`.

## Roadmap
- Hybrid/ML-DSA receipt attestation once the Aevum precompiles go live.
- Richer ERC-8004 metadata, such as legal entity, logo and non-Latin display names.
- A vendor dashboard.
- Moving relayer limits to a shared store.
- Optional reputation via the ERC-8004 Reputation Registry.
