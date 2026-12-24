# Reference container for ADR 0111. Build from the repo root:
#   docker build -f src/sample-service/Dockerfile -t sample-service .
# Base image pinned by digest. Dependabot keeps the version and digest current.
FROM node:22.24.0-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ENV NODE_ENV=production
WORKDIR /app

# Only what the service runs. No node_modules: the service kit uses Node built-ins only.
# package.json tells Node the .ts files are ES modules.
COPY package.json ./
COPY src/service-kit ./src/service-kit
COPY src/sample-service ./src/sample-service

USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 8080}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/sample-service/main.ts"]
