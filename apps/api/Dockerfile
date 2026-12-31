# syntax=docker/dockerfile:1
# Production image for the API. Multi-stage, non-root, no secrets in the image.

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
ENV PNPM_HOME="/pnpm" \
    PATH="/pnpm:$PATH" \
    CI=true \
    HUSKY=0
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/schemas/package.json packages/schemas/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/tool-sdk/package.json packages/tool-sdk/package.json
COPY packages/media-core/package.json packages/media-core/package.json
COPY packages/components/package.json packages/components/package.json
COPY packages/composition/package.json packages/composition/package.json
COPY packages/font-core/package.json packages/font-core/package.json
COPY packages/job-queue/package.json packages/job-queue/package.json
COPY packages/analysis-core/package.json packages/analysis-core/package.json
COPY packages/agent-core/package.json packages/agent-core/package.json
COPY workers/agent-worker/package.json workers/agent-worker/package.json
COPY workers/media-worker/package.json workers/media-worker/package.json
COPY workers/render-worker/package.json workers/render-worker/package.json
COPY workers/ai-worker/package.json workers/ai-worker/package.json
# pnpm 10 runs dependency scripts only for pnpm.onlyBuiltDependencies.
# argon2 must build here. --ignore-scripts would skip that native module too.
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig.base.json ./
COPY tools/schema tools/schema
COPY prompts prompts
COPY apps/api apps/api
COPY packages/domain packages/domain
COPY packages/schemas packages/schemas
# Both language bindings are build inputs for the schema drift gate.
COPY workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_generated.py workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_generated.py
COPY workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_v1_1_generated.py workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_v1_1_generated.py
COPY workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_v1_2_generated.py workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_v1_2_generated.py
COPY workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_v1_3_generated.py workers/ai-worker/src/editagent_ai_worker/contracts/media_analysis_v1_3_generated.py
COPY packages/font-core packages/font-core
COPY packages/shared packages/shared
COPY packages/agent-core packages/agent-core
COPY packages/tool-sdk packages/tool-sdk
COPY packages/job-queue packages/job-queue
COPY packages/analysis-core packages/analysis-core
RUN pnpm --filter @editagent/api... build \
    && find /app -type f \( -name '*.test.ts' -o -name '*.test.js' -o -name '*.test.js.map' -o -name '*.test.d.ts' -o -name '*.test.d.ts.map' \) -delete \
    && pnpm --filter @editagent/api --prod deploy --legacy /out \
    && rm -f /out/node_modules/.pnpm/node_modules/@editagent/api

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    && groupadd --system --gid 10001 editagent \
    && useradd --system --uid 10001 --gid 10001 --home-dir /home/editagent --create-home --shell /usr/sbin/nologin editagent
WORKDIR /app
COPY --from=build --chown=10001:10001 /out/ ./
USER 10001:10001
ENV NODE_ENV=production
EXPOSE 3001
HEALTHCHECK --interval=5s --timeout=5s --start-period=20s --retries=20 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'3001')+'/health').then((response)=>process.exit(response.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
