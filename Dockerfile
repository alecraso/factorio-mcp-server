# syntax=docker/dockerfile:1

# ---- build: compile TypeScript with devDependencies available ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json README.md ./
COPY src ./src
RUN npm run build

# ---- runtime: production deps + compiled output + vendored static data only ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY static ./static

ENV MCP_TRANSPORT=http
EXPOSE 8787

CMD ["node", "--import", "./dist/tracing.js", "dist/index.js"]
