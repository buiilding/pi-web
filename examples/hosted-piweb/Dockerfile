FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build
RUN rm -rf .next/cache && find .next -name '*.js.map' -delete && npm prune --omit=dev --ignore-scripts
# Reuse the prebuilt app and include the native terminal helpers for both Macs.
RUN tar -czf /windie-mac.tar.gz \
    -C /app/.next/standalone --exclude=node_modules/@img .next server.js package.json node_modules \
    -C /app .next/static public LICENSE bin/rotate-preview-secrets.js bin/process-lifecycle.js \
    examples/hosted-piweb/device-client.mjs examples/hosted-piweb/device-connector.mjs \
    node_modules/node-pty/prebuilds/darwin-* node_modules/@earendil-works/pi-coding-agent/schemas

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOME=/home/node PORT=30141 PI_WEB_HOSTNAME=0.0.0.0 PI_WEB_NO_OPEN=1 PI_OFFLINE=1
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates git && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /windie-mac.tar.gz ./
COPY --from=build --chown=node:node /app/bin ./bin
COPY --from=build --chown=node:node /app/.next ./.next-seed
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/next.config.ts /app/package.json ./
RUN mkdir /app/.next && chown node:node /app/.next
USER node
CMD ["sleep", "infinity"]
