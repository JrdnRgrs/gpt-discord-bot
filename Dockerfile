# Dependencies are pure JavaScript. Install natively so ARM64 builds skip emulation.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --ignore-scripts; \
    else npm install --omit=dev --ignore-scripts; fi

FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY index.js deploy-commands.js ./
COPY src/ ./src/
USER node
CMD ["node", "index.js"]
