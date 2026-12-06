# StopSlop Studio — web server and worker share this image.
FROM node:22-bookworm-slim AS base
# FFmpeg for audio processing; Chromium dependencies and fonts for deterministic Remotion rendering.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg ca-certificates fonts-inter fonts-dejavu-core fonts-liberation fonts-noto-core \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libasound2 libxrandr2 libxkbcommon0 \
      libxfixes3 libxcomposite1 libxdamage1 libpango-1.0-0 libcairo2 libcups2 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json* ./
RUN npm ci || npm install

FROM deps AS build
COPY . .
RUN npm run build
# Download Remotion's headless browser at build time instead of on first render.
RUN npx remotion browser ensure

FROM base AS runtime
ENV NODE_ENV=production STOPSLOP_DATA_DIR=/data
COPY --from=build /app /app
COPY --from=build /root/.cache /root/.cache
VOLUME ["/data"]
EXPOSE 3000
CMD ["npm", "start"]
