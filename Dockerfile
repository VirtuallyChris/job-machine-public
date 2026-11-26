# Job Machine -- runs on any Docker host (a NAS, a home server, a PC).
#
# The image holds the whole app: compiled code, the page, and config/
# (search tuning and the company watchlist). GitHub Actions tests every push
# to main, builds this, and publishes it to GHCR; Watchtower on the NAS pulls
# it within a minute. Data (/data) and profile/ (the accomplishments bank and
# application answers, kept out of git) are mounted from the NAS.

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS build
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
# No install scripts: nothing from a package runs during install.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p tsconfig.json \
 && npm prune --omit=dev --ignore-scripts

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df

# tzdata: the daily scan runs at your local hour (TZ in compose).
RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /app/profile && chown 1000:10 /data

WORKDIR /app
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/dist ./dist
COPY package.json ./
COPY static ./static
COPY config ./config
# COPY keeps the source file modes; readable by whatever user runs it.
RUN chmod -R a+rX /app

# Set by the workflow: shown in Settings as the running version.
ARG APP_VERSION=""
ARG APP_BUILT_AT=""
ENV NODE_ENV=production SRC_DIR=/app DATA_DIR=/data PORT=8790 HOST=0.0.0.0 \
    APP_VERSION=$APP_VERSION APP_BUILT_AT=$APP_BUILT_AT

# Non-root. compose sets your NAS account (1000:10).
USER 1000:10
VOLUME ["/data"]
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s --start-period=1m --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8790)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
