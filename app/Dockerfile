# ConfirmPay web app + gasless relayer.
# Build:  docker build -t confirmpay ./app
# Run:    docker run --rm -p 8787:8787 -e RELAYER_PRIVATE_KEY=0x<TEST-wallet-key> confirmpay
#         (use a throwaway TEST wallet funded with a little tQDAY; never a real wallet)
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY lib ./lib
COPY web ./web
RUN npx esbuild web/main.js --bundle --format=esm --minify --outfile=web/dist-app.js

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/web ./web
COPY lib ./lib
COPY server.mjs ./
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "server.mjs"]
