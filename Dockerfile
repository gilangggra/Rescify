# syntax=docker/dockerfile:1

# ---- Build stage: typecheck, build client, compile server ----
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ---- Runtime stage: only production deps + build output ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist

# Server reads process.env.PORT (default 3000)
EXPOSE 3000
CMD ["node", "dist/server/server/index.js"]
