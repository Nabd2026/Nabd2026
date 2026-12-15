FROM node:24-slim AS build
WORKDIR /app
COPY package.json ./
COPY packages ./packages
COPY apps/web/package.json apps/web/
RUN npm install --workspace=@nabd/web --include-workspace-root=false --no-audit --no-fund
COPY apps/web ./apps/web
RUN npm run build -w @nabd/web

FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
