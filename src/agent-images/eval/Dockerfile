# The weekly test job's image (ADR 0117, D-432). Build from the repo root:
#   docker build -f src/agent-images/eval/Dockerfile -t foreman-eval .
# A job, not a service: it listens on no port and has no health endpoint. It runs every planned
# case of the weekly model test set on every planned model through its egress proxy, scores each
# answer with the runner's own checks, prints one result line and exits.
# Node, the Anthropic SDK (the Messages API loop), the TypeScript compiler (Triage's repo map,
# parsed, never run) and the YAML parser (the cases, the bot files and the persona files). For the
# building jobs (ADR 0141) also git and the OpenCode CLI, as their own image has them
# (../opencode/Dockerfile). It holds no credential: the proxy adds each provider's key.
# Base image pinned by digest. Dependabot keeps the version and digest current.
FROM node:22.24.0-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ENV NODE_ENV=production

# git and the OpenCode CLI with its read-only config home, by the same steps as the OpenCode image,
# so a building case runs on what a real run has. test/agent-image-dockerfiles.test.ts keeps the
# two equal.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY src/agent-images/opencode/cli/package.json src/agent-images/opencode/cli/package-lock.json /opt/opencode/
RUN npm ci --prefix /opt/opencode --omit=dev --ignore-scripts \
  && echo "aab0a58cd7fc5a1f17495b76c08e79989d331653d8b63156aca2f6e9e36d1173  /opt/opencode/node_modules/opencode-linux-x64/bin/opencode" | sha256sum -c - \
  && install -D -m 0555 /opt/opencode/node_modules/opencode-linux-x64/bin/opencode /opt/opencode/bin/opencode \
  && rm -rf /opt/opencode/node_modules \
  && npm cache clean --force
ENV FOREMAN_OPENCODE_CLI=/opt/opencode/bin/opencode
RUN mkdir -p /opt/opencode/xdg-config/opencode \
  && printf 'node_modules\n' > /opt/opencode/xdg-config/opencode/.gitignore \
  && chmod -R a-w /opt/opencode/xdg-config
ENV FOREMAN_OPENCODE_CONFIG_HOME=/opt/opencode/xdg-config

WORKDIR /app

# The three packages at the root's exact versions, from the image's own lockfile (deps/), which
# also tells Node the .ts files are ES modules. Install scripts are skipped.
COPY src/agent-images/eval/deps/package.json src/agent-images/eval/deps/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# The data the job reads: the cases with their trees, and the bot files with the persona files
# their runs' instructions are composed with (ADR 0119 slice 2), as the runner reads them.
COPY eval/cases ./eval/cases
COPY contracts/bots ./contracts/bots
COPY contracts/personas ./contracts/personas
COPY contracts/chat.yaml ./contracts/chat.yaml

# The core whole: the runner's builders and checks reach most of its files through each other.
COPY src/core ./src/core
COPY src/eval ./src/eval
COPY src/service-kit/config.ts ./src/service-kit/config.ts
COPY src/service-kit/logger.ts ./src/service-kit/logger.ts
COPY src/adapters/agent-runtime/kubernetes/task.ts ./src/adapters/agent-runtime/kubernetes/task.ts
COPY src/adapters/agent-runtime/kubernetes/manifests.ts ./src/adapters/agent-runtime/kubernetes/manifests.ts
COPY src/adapters/agent-runtime/kubernetes/names.ts ./src/adapters/agent-runtime/kubernetes/names.ts
COPY src/adapters/bundle-files/files.ts ./src/adapters/bundle-files/files.ts
COPY src/adapters/contracts-file/bot-files.ts ./src/adapters/contracts-file/bot-files.ts
COPY src/adapters/contracts-file/chat.ts ./src/adapters/contracts-file/chat.ts
COPY src/adapters/contracts-file/eval-routes.ts ./src/adapters/contracts-file/eval-routes.ts
COPY src/adapters/contracts-file/personas.ts ./src/adapters/contracts-file/personas.ts
COPY src/adapters/repo-map/typescript.ts ./src/adapters/repo-map/typescript.ts
COPY src/egress-proxy/hosts.ts ./src/egress-proxy/hosts.ts
COPY src/egress-proxy/lookup.ts ./src/egress-proxy/lookup.ts
COPY src/egress-proxy/providers.ts ./src/egress-proxy/providers.ts
COPY src/egress-proxy/state-api.ts ./src/egress-proxy/state-api.ts
COPY src/agent-images/opencode ./src/agent-images/opencode
COPY src/agent-images/shared ./src/agent-images/shared
COPY src/agent-images/claude-api/image.ts ./src/agent-images/claude-api/image.ts
COPY src/agent-images/claude-api/loop.ts ./src/agent-images/claude-api/loop.ts
COPY src/agent-images/claude-api/discussion.ts ./src/agent-images/claude-api/discussion.ts
COPY src/agent-images/claude-api/discussion-turns.ts ./src/agent-images/claude-api/discussion-turns.ts
COPY src/agent-images/claude-api/files.ts ./src/agent-images/claude-api/files.ts
COPY src/agent-images/claude-api/prompts.ts ./src/agent-images/claude-api/prompts.ts
COPY src/agent-images/claude-api/browser-tools.ts ./src/agent-images/claude-api/browser-tools.ts
COPY src/agent-images/claude-api/verdict.ts ./src/agent-images/claude-api/verdict.ts
COPY src/agent-images/eval/main.ts ./src/agent-images/eval/main.ts
COPY src/agent-images/eval/builder.ts ./src/agent-images/eval/builder.ts
COPY src/agent-images/eval/image.ts ./src/agent-images/eval/image.ts
COPY src/agent-images/eval/plan.ts ./src/agent-images/eval/plan.ts
COPY src/agent-images/eval/result.ts ./src/agent-images/eval/result.ts
COPY src/agent-images/eval/stand-ins.ts ./src/agent-images/eval/stand-ins.ts
COPY src/agent-images/eval/week.ts ./src/agent-images/eval/week.ts

# The node user (1000), the runAsUser the Kubernetes runtime sets.
USER node
CMD ["node", "src/agent-images/eval/main.ts"]
