# syntax=docker/dockerfile:1

# ---- build: compile the static SPA with bun ----
FROM oven/bun:latest AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

# ---- serve: static files via Caddy ----
FROM caddy:latest AS serve
# Pick up Alpine security fixes the base image has not been rebuilt with yet.
RUN apk upgrade --no-cache
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /usr/share/caddy
EXPOSE 80
