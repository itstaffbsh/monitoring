FROM node:24-alpine AS builder
WORKDIR /app

ARG NPM_REGISTRY=https://registry.npmjs.org
ENV NUXT_TELEMETRY_DISABLED=1

COPY package*.json ./
RUN --mount=type=cache,id=npm-frontend,target=/root/.npm,sharing=locked \
    set -eu; \
    REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"; \
    for attempt in 1 2 3 4 5; do \
      echo "[frontend] npm ci attempt ${attempt}/5 (registry: ${REGISTRY})"; \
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
        echo "[frontend] npm ci failed after 5 attempts (exit ${rc})." >&2; \
        exit "${rc}"; \
      fi; \
      delay=$((attempt * 5)); \
      echo "[frontend] npm ci failed (exit ${rc}), retrying in ${delay}s using cached packages..."; \
      sleep "${delay}"; \
    done

ARG NUXT_PUBLIC_API_BASE=
ENV NUXT_PUBLIC_API_BASE=${NUXT_PUBLIC_API_BASE}

COPY . .
RUN npm run generate

FROM nginx:alpine AS runner
COPY --from=builder /app/.output/public /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 3000
CMD ["nginx", "-g", "daemon off;"]
