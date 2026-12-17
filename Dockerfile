# ==============================================================================
# Stage 1: Install dependencies & build Vite frontend bundle
# ==============================================================================
FROM node:22-slim AS builder

WORKDIR /app

# Optional public Google OAuth Client ID override during Vite build
ARG VITE_GOOGLE_CLIENT_ID=""

ENV VITE_GOOGLE_CLIENT_ID=${VITE_GOOGLE_CLIENT_ID}

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build && npm prune --omit=dev

# ==============================================================================
# Stage 2: Minimal production runtime (Cloud Run Service & DB Deploy Job)
# ==============================================================================
FROM node:22-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/server.ts ./server.ts
COPY --from=builder --chown=node:node /app/src/db ./src/db
COPY --from=builder --chown=node:node /app/src/lib ./src/lib
COPY --from=builder --chown=node:node /app/src/server ./src/server
COPY --from=builder --chown=node:node /app/src/shared ./src/shared
COPY --from=builder --chown=node:node /app/scripts/deploy-db.ts ./scripts/deploy-db.ts

USER node
EXPOSE 3000

CMD ["node", "server.ts"]
