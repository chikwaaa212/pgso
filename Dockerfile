# syntax=docker/dockerfile:1

# ─────────────────────────────────────────────────────────────────────────────
# PGSO-PSMS production image.
#
# LibreOffice Calc is installed in the runtime stage so the PAR/ICS/RIS preview
# (`/api/.../issuances/:id/pdf`) can render the official Excel template to PDF
# on the server. Without it those routes return 503 and the UI falls back to the
# HTML form — the exact problem this image fixes.
# ─────────────────────────────────────────────────────────────────────────────

FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Keep only runtime dependencies in the final image.
RUN npx prisma generate \
  && npm run build \
  && npm prune --omit=dev

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=10000 \
    HOSTNAME=0.0.0.0 \
    HOME=/tmp \
    LIBREOFFICE_SOFFICE=/usr/bin/soffice

# LibreOffice + fonts used by the government templates (Arial-compatible
# Liberation/Carlito and DejaVu for symbols). `--no-install-recommends` keeps
# the image from pulling the full desktop suite.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    openssl \
    libreoffice-calc \
    fonts-liberation \
    fonts-dejavu-core \
    fonts-crosextra-carlito \
  && rm -rf /var/lib/apt/lists/* \
  && fc-cache -f \
  && npm install -g prisma@5.22.0 \
  && npm cache clean --force

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json
COPY --from=builder /app/next.config.ts ./next.config.ts
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next ./.next

# Never run the web process as root. `/app` is owned by `node` and `/tmp` is
# writable, which is where LibreOffice profiles and the PDF disk cache live.
RUN chown -R node:node /app
USER node

EXPOSE 10000

# Fail the deploy early if LibreOffice is missing from the image.
RUN soffice --version

CMD ["npm", "start"]
