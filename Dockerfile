FROM node:24.18.0-bookworm-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
ENV NEXT_TELEMETRY_DISABLED=1

RUN npm install --global pnpm@11.15.1
WORKDIR /workspace

FROM base AS dependencies

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/federation-auth-bridge/package.json apps/federation-auth-bridge/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/ai/package.json packages/ai/package.json
COPY packages/control-plane/package.json packages/control-plane/package.json

RUN pnpm install --frozen-lockfile

FROM dependencies AS test

COPY . .
RUN chown -R node:node /workspace

USER node

ENTRYPOINT ["pnpm"]

FROM dependencies AS builder

COPY . .
RUN pnpm --filter @ai-super-canvas/web build

FROM dependencies AS federation-auth-bridge-builder

COPY . .
RUN pnpm --filter @ai-super-canvas/federation-auth-bridge build

FROM node:24.18.0-bookworm-slim AS canvas-web-runner

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

WORKDIR /app

COPY --from=builder --chown=node:node /workspace/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /workspace/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /workspace/apps/web/public ./apps/web/public

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((response) => { if (!response.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "apps/web/server.js"]

FROM node:24.18.0-bookworm-slim AS auth-bridge-runner

ENV NODE_ENV=production
WORKDIR /app

RUN apt-get update \
  && apt-get install --no-install-recommends --yes python3 \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 2001 ingress \
  && usermod --append --groups ingress node \
  && install --directory --owner node --group ingress --mode 0750 /run/canvas-federation-auth

COPY --from=federation-auth-bridge-builder --chown=node:node /workspace/apps/federation-auth-bridge/dist/server.mjs ./server.mjs
COPY --from=federation-auth-bridge-builder --chown=node:node /workspace/apps/federation-auth-bridge/runtime/rename_noreplace.py ./rename_noreplace.py

USER node
ENTRYPOINT ["node", "/app/server.mjs"]

# Preserve the default image contract for existing docker build/Compose callers.
FROM canvas-web-runner AS runner
