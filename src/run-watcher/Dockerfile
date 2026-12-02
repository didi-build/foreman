# The run watcher container (D-330, ADR 0111). Build from the repo root:
#   docker build -f src/run-watcher/Dockerfile -t run-watcher .
# Base image pinned by digest. Dependabot keeps the version and digest current.
FROM node:22.23.5-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

ENV NODE_ENV=production
WORKDIR /app

# Only what the service runs. No node_modules: the watcher uses Node built-ins only.
# package.json tells Node the .ts files are ES modules.
COPY package.json ./
COPY src/service-kit ./src/service-kit
COPY src/adapters/windmill/client.ts ./src/adapters/windmill/client.ts
COPY src/adapters/windmill/run-watcher-flows.ts ./src/adapters/windmill/run-watcher-flows.ts
# The Jobs' names, labels and conditions, and the read-only list and watch (D-330).
COPY src/adapters/agent-runtime/kubernetes/client.ts ./src/adapters/agent-runtime/kubernetes/client.ts
COPY src/adapters/agent-runtime/kubernetes/job-state.ts ./src/adapters/agent-runtime/kubernetes/job-state.ts
COPY src/adapters/agent-runtime/kubernetes/job-watch.ts ./src/adapters/agent-runtime/kubernetes/job-watch.ts
COPY src/adapters/agent-runtime/kubernetes/names.ts ./src/adapters/agent-runtime/kubernetes/names.ts
COPY src/run-watcher ./src/run-watcher

USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 8080}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/run-watcher/main.ts"]
