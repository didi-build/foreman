# The service behind Foreman's app (ADR 0126, ADR 0111). Build from the repo root:
#   docker build -f src/app-server/Dockerfile -t app-server .
# Base image pinned by digest. Dependabot keeps the version and digest current.
FROM node:22.24.0-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ENV NODE_ENV=production
# fetch goes through the egress proxy in HTTPS_PROXY.
ENV NODE_USE_ENV_PROXY=1
WORKDIR /app

# Runtime dependencies only (the service uses pg, yaml and the Anthropic SDK). Scripts are skipped: the dev tooling's hooks are
# not installed.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src/service-kit ./src/service-kit
COPY src/core ./src/core
COPY src/adapters/store-postgres ./src/adapters/store-postgres
COPY src/adapters/bundle-files/files.ts ./src/adapters/bundle-files/files.ts
# The chat's instructions, with their reader, and the Messages API loop it runs on (ADR 0128).
COPY contracts/personas ./contracts/personas
COPY contracts/chat.yaml ./contracts/chat.yaml
# The Team page: its words, and the bot files whose instructions and limits it shows (ADR 0137).
COPY contracts/bots ./contracts/bots
COPY contracts/team-guide.yaml ./contracts/team-guide.yaml
COPY src/adapters/contracts-file/team-guide.ts ./src/adapters/contracts-file/team-guide.ts
COPY src/adapters/contracts-file/chat.ts ./src/adapters/contracts-file/chat.ts
COPY src/adapters/windmill/app-flows.ts ./src/adapters/windmill/app-flows.ts
COPY src/adapters/windmill/client.ts ./src/adapters/windmill/client.ts
COPY src/adapters/contracts-file/personas.ts ./src/adapters/contracts-file/personas.ts
COPY src/agent-images/claude-api/loop.ts ./src/agent-images/claude-api/loop.ts
COPY src/agent-images/shared ./src/agent-images/shared
COPY src/app-server ./src/app-server

USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 8080}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Node says on start that its proxy support is experimental, on a line that is not JSON. Every log
# line is JSON (ADR 0111), so this one warning is off.
CMD ["node", "--disable-warning=UNDICI-EHPA", "src/app-server/main.ts"]
