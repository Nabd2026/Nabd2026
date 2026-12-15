FROM node:24-slim AS deps
WORKDIR /app
COPY reference-implementation/package.json ./
COPY reference-implementation/packages/core/package.json packages/core/
COPY reference-implementation/packages/db/package.json packages/db/
COPY reference-implementation/apps/api/package.json apps/api/
COPY reference-implementation/apps/worker/package.json apps/worker/
COPY reference-implementation/apps/web/package.json apps/web/
RUN npm install --no-audit --no-fund
COPY reference-implementation/packages ./packages
COPY reference-implementation/apps ./apps
COPY reference-implementation/tsconfig.base.json reference-implementation/package.json ./
RUN npm run build:web

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
RUN useradd --system --uid 10001 --no-create-home nabd
COPY --from=deps /app/node_modules ./node_modules
COPY reference-implementation/packages ./packages
COPY reference-implementation/apps/api ./apps/api
COPY reference-implementation/apps/worker ./apps/worker
COPY reference-implementation/tsconfig.base.json reference-implementation/package.json ./
COPY reference-implementation/db ./db
COPY reference-implementation/scripts ./scripts
COPY --from=deps /app/apps/web/dist ./apps/web/dist
USER 10001
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/src/main.ts"]
