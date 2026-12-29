FROM node:24-alpine AS builder
WORKDIR /app

ARG NPM_REGISTRY=https://registry.npmjs.org

COPY package*.json ./
RUN --mount=type=cache,id=npm-backend,target=/root/.npm,sharing=locked \
    set -eu; \
    REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"; \
    for attempt in 1 2 3 4 5; do \
      echo "[backend:builder] npm ci attempt ${attempt}/5 (registry: ${REGISTRY})"; \
      rc=0; \
      NODE_OPTIONS="--dns-result-order=ipv4first" npm ci \
        --registry="${REGISTRY}" \
        --prefer-offline \
        --no-audit \
        --no-fund \
        --maxsockets=4 \
        --fetch-retries=5 \
        --fetch-retry-mintimeout=15000 \
        --fetch-retry-maxtimeout=120000 \
        --fetch-timeout=300000 || rc=$?; \
      if [ "${rc}" -eq 0 ]; then \
        exit 0; \
      fi; \
      if [ "${attempt}" -eq 5 ]; then \
        echo "[backend:builder] npm ci failed after 5 attempts (exit ${rc})." >&2; \
        exit "${rc}"; \
      fi; \
      delay=$((attempt * 5)); \
      echo "[backend:builder] npm ci failed (exit ${rc}), retrying in ${delay}s using cached packages..."; \
      sleep "${delay}"; \
    done

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

ARG NPM_REGISTRY=https://registry.npmjs.org

COPY package*.json ./
RUN --mount=type=cache,id=npm-backend,target=/root/.npm,sharing=locked \
    set -eu; \
    REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"; \
    for attempt in 1 2 3 4 5; do \
      echo "[backend:runner] npm ci --omit=dev attempt ${attempt}/5 (registry: ${REGISTRY})"; \
      rc=0; \
      NODE_OPTIONS="--dns-result-order=ipv4first" npm ci --omit=dev \
        --registry="${REGISTRY}" \
        --prefer-offline \
        --no-audit \
        --no-fund \
        --maxsockets=4 \
        --fetch-retries=5 \
        --fetch-retry-mintimeout=15000 \
        --fetch-retry-maxtimeout=120000 \
        --fetch-timeout=300000 || rc=$?; \
      if [ "${rc}" -eq 0 ]; then \
        exit 0; \
      fi; \
      if [ "${attempt}" -eq 5 ]; then \
        echo "[backend:runner] npm ci --omit=dev failed after 5 attempts (exit ${rc})." >&2; \
        exit "${rc}"; \
      fi; \
      delay=$((attempt * 5)); \
      echo "[backend:runner] npm ci --omit=dev failed (exit ${rc}), retrying in ${delay}s using cached packages..."; \
      sleep "${delay}"; \
    done

COPY --from=builder /app/dist ./dist

EXPOSE 4000
CMD ["node", "dist/index.js"]
