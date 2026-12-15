# One image for the API and the worker (the start command differs). Runs TypeScript natively (Node type stripping): no build step.
# Validate on node:24-slim; switch to node:26-slim (LTS since Oct 2026) after your own test run.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
# Commit package-lock.json after the first install, then replace with:  npm ci --omit=dev
RUN npm install --omit=dev --workspace=@nabd/api --workspace=@nabd/worker --no-audit --no-fund

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
RUN useradd --system --uid 10001 --no-create-home nabd
COPY --from=deps /app/node_modules ./node_modules
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
COPY tsconfig.base.json package.json ./
COPY db ./db
COPY scripts ./scripts
USER 10001
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/src/main.ts"]
