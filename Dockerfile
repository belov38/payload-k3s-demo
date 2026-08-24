# syntax=docker/dockerfile:1.7
# Two images from one Dockerfile:
#   --target runner  -> Next.js standalone server (the app)
#   --target migrate -> Payload CLI with src/ + node_modules, runs `payload migrate`

FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat && corepack enable
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--no-deprecation

# ---------- dependencies ----------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# ---------- production-only dependencies (for the migrate image) ----------
FROM base AS deps-prod
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod

# ---------- build ----------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build does not need a real database, but Payload validates the secret at config load
ENV PAYLOAD_SECRET=build-time-placeholder \
    DATABASE_URL=postgres://build:build@localhost:5432/build
RUN pnpm run build

# ---------- app image ----------
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--no-deprecation \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs \
    && mkdir -p /app/media /app/.next && chown -R nextjs:nodejs /app

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
# Media uploads land in /app/media (Payload default staticDir = collection slug, relative to cwd)
VOLUME ["/app/media"]
CMD ["node", "server.js"]

# ---------- migration image ----------
FROM base AS migrate
ENV NODE_ENV=production
COPY --from=deps-prod /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
USER node
# Call the binary directly: corepack/pnpm would need network at runtime
ENTRYPOINT ["./node_modules/.bin/payload"]
CMD ["migrate"]
