# DoraHacks BUIDL form: suggested text for ConfirmPay

Suggested by the build assistant. Review and edit before you submit; nothing here has been submitted.

## Name
ConfirmPay

## One-line tagline
See the registered name before you pay a stablecoin invoice, and get 10 minutes to take it back.

## Tracks
Confirmation of Payee (primary) · Invoice Payments

## Short description (~150 words)
A crypto payment shows a 42-character address, not a name, so fake invoices and lookalike vendors cost people real money, and a sent payment can't be undone. ConfirmPay brings the bank-style "Confirmation of Payee" check and a short clearing window to tUSD8 invoices on QDay Aevum testnet.

Vendors register a public name (plain ASCII, case-insensitive, so homoglyph lookalikes can't register) and can link an ERC-8004 identity. When paying an invoice, the payer sees the vendor's registered name and identity check and types the name on their paperwork. If the name doesn't match, the contract itself refuses the payment (`NameMismatch`), even if someone bypasses the app. Paid money is held for 10 minutes. During the hold, the payer can take it back with one signature and no gas. After the hold, anyone can release it to the vendor. Payers can also pay without gas by signing an EIP-3009 authorization that a rate-limited relayer submits.

Testnet prototype, not audited.

## How it uses QDay Aevum and ERC-8004
- **QDay Aevum testnet (chain 44005):** three contracts are deployed and source-verified on the QDay explorer. Payments use the official tUSD8 test stablecoin (6 decimals). The gasless path uses tUSD8's EIP-3009 `receiveWithAuthorization`, bound to one invoice so the signature can't be redirected. The contracts are built to Aevum's constraints: Solidity 0.8.24 for Shanghai (no `MCOPY`), legacy type-0 transactions, and event reads in 1,000-block chunks.
- **ERC-8004:** we found no canonical ERC-8004 registry on Aevum testnet, so ConfirmPay ships a small, non-upgradeable registry that follows the ERC-8004 Identity Registry interface. A vendor can link an identity to their registered name only if that identity's verified `agentWallet` is the vendor's own wallet. The link is re-checked live on every read and breaks automatically if the identity NFT is transferred. `linkIdentity` accepts any ERC-8004 registry address, so it can move to a canonical registry later.
- **Post-quantum (honest):** Aevum's ML-DSA precompiles aren't live yet, so payments here are not post-quantum. Payees can commit to a future ML-DSA key, and every payment emits a receipt hash for later attestation.

## Links
- Live demo: https://corvuszk-1.github.io/confirmpay/ (sample invoice codes are in the README's "Try it" section)
- GitHub repo: https://github.com/CorvusZK-1/confirmpay
- Demo video: upload `video/ConfirmPay-demo.mp4` (2:25) to the form or to YouTube; it's also in the repo at https://github.com/CorvusZK-1/confirmpay/blob/main/video/ConfirmPay-demo.mp4
- ConfirmPay contract: https://explorer-test.qday.info/address/0x54Fc0DA79Eb0ada1e0EE7917DBEa23E2B2708674
- PayeeRegistry: https://explorer-test.qday.info/address/0x8E83419D8A57410e22dD30310937Ffa3f7D023bd
- ERC-8004 IdentityRegistry: https://explorer-test.qday.info/address/0x55319Ee7748f234C58ebC5EB69406Cad733C82a1
- On-chain evidence (every demo transaction): https://github.com/CorvusZK-1/confirmpay/blob/main/docs/EVIDENCE.md

## Note for judges (optional field)
The hosted page is a static site on GitHub Pages, backed by a gasless relayer on Vercel's free plan (https://confirmpay-relayer.vercel.app). Lookup, the name check, the payee check, the activity feed, wallet payments, and gasless pay and take-back all work there. Gasless actions need a browser wallet holding test tUSD8.
