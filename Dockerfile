# Lumumba API (staging by default). The VPS builds this image on each
# deploy; secrets and per-server settings (MONGODB_URI, GHANAWORKS_*, FTP_*,
# FRONTEND_URL, ...) come from the VPS panel, never from files in the image
# (.env is excluded by .dockerignore).

# ---- Build: compile TypeScript to dist/ ----
FROM node:24-bookworm-slim AS build
WORKDIR /app

# mongodb-memory-server (tests only) would download MongoDB on install.
ENV MONGOMS_DISABLE_POSTINSTALL=1

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# Production dependencies only, for the final image.
RUN npm ci --omit=dev && npm cache clean --force

# ---- Runtime ----
FROM node:24-bookworm-slim

# ffmpeg + ffprobe for the media worker (watermarks, video qualities); DejaVu for the text;
# tini so FFmpeg child processes and stop signals are handled cleanly.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Which server this image is for. Defaults to staging (open CORS, Swagger
# docs, no HTTPS redirect). For production, build with
# --build-arg APP_ENV=production or set APP_ENV in the VPS panel.
ARG APP_ENV=staging

# Defaults only: any value set in the VPS panel replaces these.
# NODE_ENV=production is Node/Express's fast mode, right for every server;
# the app itself uses APP_ENV. TRUST_PROXY_HOPS=1: the VPS proxy sits in
# front of the app, so rate limits see each user's real IP.
ENV NODE_ENV=production \
    APP_ENV=${APP_ENV} \
    APP_PORT=3000 \
    TRUST_PROXY_HOPS=1 \
    FFMPEG_PATH=ffmpeg \
    FFPROBE_PATH=ffprobe \
    WATERMARK_FONT_PATH=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf \
    WATERMARK_LOGO_PATH=/app/assets/watermark/lumumba-logo-dark.png

COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# Watermark logo (WATERMARK_LOGO_PATH above points at it).
COPY --chown=node:node assets ./assets

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.APP_PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main"]
