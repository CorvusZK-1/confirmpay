# ConfirmPay relayer (Vercel)
The gasless relayer API from `app/` packaged as Vercel functions: `GET /api/config`, `POST /api/relay`, `POST /api/relay-recall`, `GET /api/healthz`.
`lib/aevum.mjs`, `lib/abis.mjs` and `lib/relayer.mjs` are copies of `app/lib/`. Set `RELAYER_PRIVATE_KEY` (a throwaway **test** wallet with a little tQDAY) as a sensitive environment variable.
Rate limits are kept in memory per function instance, so on serverless they are best-effort; the relayer wallet's small balance is the hard cap.

Deployed at https://confirmpay-relayer.vercel.app. The deployed `lib/handler.mjs` is this file bundled with viem (`esbuild lib/handler.mjs --bundle --platform=node --format=esm --target=node22`), so the deploy needs no install step.
