# ConfirmPay demo video script (~2:30, judge-focused on Confirmation of Payee)

Format: screen capture of the local web demo with on-screen captions; no narration needed (an optional voice-over line is given for each beat if one is added later). Every on-screen transaction is a real QDay Aevum testnet transaction.

| Time | Screen | Caption (on screen) | Optional voice-over |
|---|---|---|---|
| 0:00–0:07 | Title card | ConfirmPay — See the name before you pay, and get 10 minutes to take it back. QDay Aevum testnet, real transactions, test tokens. | "ConfirmPay brings bank-style Confirmation of Payee to stablecoin invoices on QDay." |
| 0:07–0:15 | Problem card | A crypto payment shows an address, not a name. Fake invoices and lookalike names steal money, and transfers can't be undone. | "Invoice fraud works because payers can't see who they're really paying." |
| 0:15–0:45 | **Beat 1 – scam invoice.** Open a fake invoice from "Acme Roofinq (Demo)". Type the real name from the paperwork. Red mismatch. Pay is blocked. | ConfirmPay shows who really gets the money… ✗ Name mismatch… Even if someone bypasses this app, the contract itself refuses (NameMismatch). | "The payee card comes from the on-chain registry, not the PDF. The contract refuses a payment if the name doesn't match." |
| 0:45–1:20 | **Beat 2 – real invoice, gasless.** Payee card shows ✓ Registered name and ✓ ERC-8004 identity. Type the name (lower case works). "Pay without gas". Status becomes Held with a 10:00 countdown. | Two independent on-chain checks… The buyer only signs; a relayer pays the gas… Held for 10 minutes. | "The buyer holds no gas at all. They sign an EIP-3009 authorization bound to this one invoice, and our relayer submits it." |
| 1:20–1:40 | **Beat 3 – take it back.** Click "Take my money back (no gas needed)". Status Recalled, explorer link. | Changed your mind? Take it back, still no gas… Money returned to the payer, on chain. | "During the hold, the payer can recall with one signature. Only the payer's signature works." |
| 1:40–1:55 | **Beat 4 – completed payment.** Open an invoice released after its hold. Receipt fingerprint. | After 10 minutes anyone can release the money to the vendor… receipt anyone can recompute. | "If nobody objects, the vendor gets paid, with a verifiable receipt." |
| 1:55–2:05 | **Activity tab** | Every step is a real Aevum testnet event. | |
| 2:05–2:15 | **Explorer**: verified ConfirmPay contract | ConfirmPay on the QDay explorer, source verified. | |
| 2:15–2:25 | Closing card: safety list | Name check enforced on chain · ERC-8004 link re-checked live · 10-min hold with gasless take-back · relayer can't redirect money · no admin keys · tests · verified contracts. | "Simple to use, enforced by the contract, and ready for QDay's quantum-safe future." |

Notes for the live Demo Day call (if top 5): run `DEMO_MODE=1 npm start`, open the page, follow the same four beats. Pre-create one fresh invoice with `node scripts/video-setup.mjs` right before the call.
