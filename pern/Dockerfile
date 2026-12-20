# Claim Companion (PERN) for Render. Build context is the repository root: render.yaml sets it.
FROM node:24-bookworm-slim AS client
WORKDIR /app/pern/client
COPY pern/client/package*.json ./
RUN npm ci --no-audit --no-fund
COPY pern/client ./
RUN npm run build

FROM node:24-bookworm-slim
# Tesseract reads photos of bills. English is all the sample bills need.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/pern/server
COPY pern/server/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
COPY pern/server ./
COPY pern/fixtures /app/pern/fixtures
COPY sample_data /app/sample_data
COPY --from=client /app/pern/client/dist /app/pern/client/dist
ENV NODE_ENV=production HOST=0.0.0.0
USER node
EXPOSE 10000
CMD ["node", "src/index.js"]
