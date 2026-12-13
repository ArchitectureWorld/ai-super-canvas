# AI Super Canvas / AI 超级画板

AI Super Canvas 是 Family AI 统一工作台中的**项目画布与对象编辑层**，在独立仓库中演进。用户围绕同一项目展开语义分支，编辑对象、比较成果，再将确认的结论合入主干。科研是项目类型，不是另一套工作台。

Family AI Gateway owns identity, authorization, global Chat and Work. Canvas owns the editable graph, layout, semantic branches and links to runs. It does not duplicate global conversations, schedule devices or maintain a second knowledge base. See the [architecture boundaries](docs/architecture/README.md) and [integration handoff](HANDOFF.md).

| Entry | What is in this repository | What it does not prove |
| --- | --- | --- |
| [`/`](apps/web/src/app/page.tsx) | [Browser prototype](apps/web/src/components/workspace-prototype.tsx) with workspace and layout in localStorage | Server persistence, multi-user sync or live model execution |
| [`/control-plane-test`](apps/web/src/app/control-plane-test/page.tsx) | Local Alpha using the [PostgreSQL repository and deterministic fake runtime](apps/web/src/server/control-plane.ts) for Sessions, Runs, transcript and events | A production identity bridge, real Harness execution or integration of the main canvas UI |
| Family Work → Canvas | The [Family client](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/apps/gateway/src/workExecutionLinks.ts) defines a workflow link; the matching receiver is absent from this revision's [Canvas route tree](apps/web/src/app/api) | An end-to-end link or a completed Work |

## Product direction

The first product slice is **Feature 01: graph-based / organic conversation canvas**. Users can select text in the trunk, create an anchored branch, explore it independently, turn useful results into conclusion cards, and explicitly reintegrate those cards into a new trunk revision.

The longer-term foundation includes AI image workflows, structured asset generation, presentation workflows, CAD workflows, views of agent collaboration, and references to reviewed project knowledge. Focus modes change emphasis inside the same canvas; they do not create separate workspaces.

At the highest product scale, AI Super Canvas becomes a **World Canvas**: a semantic-zoom graph of domains, project portals, capabilities, infrastructure, deliverables, and their typed relationships. It provides a continuous path from “everything I am building” into a specific project, Workflow, Session, and semantic object without copying each project’s source of truth.

## Architecture

Each canvas Chat block is designed to project a persistent `Session` via a `SessionNode`. A `Workflow` contains branchable Sessions; `Run` records a Canvas-side attempt. Linking an existing Family Work does not launch a Run or create a new global conversation.

- [Architecture index](docs/architecture/README.md)
- [Control-plane and Runtime adapter ADR](docs/architecture/adr/0001-canvas-control-plane-and-runtime-adapters.md)
- [Agent and Session domain model](docs/architecture/agent-session-domain-model.md)
- [PostgreSQL schema](docs/architecture/postgres-schema.md)
- [Runtime adapter contract](docs/architecture/runtime-adapter-contract.md)
- [Hermes ACP capability gates](docs/architecture/hermes-acp-capability-gates.md)
- [Development roadmap](docs/architecture/development-roadmap.md)
- [World Canvas product baseline](docs/09-world-canvas.md)
- [World Canvas and multi-scale subgraph design](docs/superpowers/specs/2026-07-23-world-canvas-and-multiscale-subgraphs-design.md)
- [Deep repository review dated 2026-07-22](docs/reviews/2026-07-22-deep-repository-review.md)

## Prerequisites

- Node.js 24.18.0
- pnpm 11.15.1
- Docker Engine with Docker Compose v2
- Git

## Bootstrap for local development

```bash
git clone https://github.com/ArchitectureWorld/ai-super-canvas.git
cd ai-super-canvas
cp .env.example .env
pnpm install --frozen-lockfile
pnpm dev
```

Review `.env` before starting services. At minimum, replace `POSTGRES_PASSWORD` with a long URL-safe random value. Provider keys such as `OPENAI_API_KEY` are optional for the current prototype and must never be committed.

Open `http://127.0.0.1:3000` for the browser prototype. The separate `/control-plane-test` path needs local auth and a migrated database; use synthetic test data only.

## Docker bootstrap

```bash
cp .env.example .env
# Replace POSTGRES_PASSWORD in .env before continuing.
docker compose up --detach postgres
docker build --target test --tag ai-super-canvas:migrator .
docker run --rm \
  --network ai-super-canvas_default \
  --env-file .env \
  --entrypoint sh \
  ai-super-canvas:migrator \
  -eu -c 'export DATABASE_URL="postgres://${POSTGRES_USER:-canvas}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB:-canvas}"; pnpm --filter @ai-super-canvas/db db:migrate'
docker compose up --build --detach app
curl --fail http://127.0.0.1:3000/api/health
curl --fail http://127.0.0.1:3000/api/ready
```

Stop the stack without deleting the persistent PostgreSQL volume:

```bash
docker compose down
```

`/api/health` is the web liveness signal. `/api/ready` checks the shared PostgreSQL
connection with bounded timeouts and returns `503` when the database is unavailable.
Schema migrations must complete before the application starts serving control-plane
requests; see [the Linux / NAS deployment guide](docs/deployment/linux-nas-docker.md).

## Commands and test status

| Area | Exact command | Status and purpose |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | Reproducible workspace bootstrap from the tracked lockfile |
| Development | `pnpm dev` | Starts the local Next.js UI |
| Lint | `pnpm lint` | Required static-analysis gate |
| Typecheck | `pnpm typecheck` | Required TypeScript gate |
| Unit and contract tests | `pnpm test` | Required deterministic unit/contract gate |
| Database integration | `pnpm test:integration:docker` | Authoritative disposable integration gate; requires Docker |
| Production dependency audit | `pnpm audit --prod --audit-level moderate` | Required production advisory gate |
| Build | `pnpm build` | Required workspace production build |
| Browser E2E | `pnpm test:e2e` | Defined, but not yet a required or verified passing gate |

The tracked `Quality` workflow defines `verify` and `integration` jobs. CodeQL runs JavaScript/TypeScript analysis on `main`, pull requests, and a weekly schedule. See the dated [deep repository review](docs/reviews/2026-07-22-deep-repository-review.md) for evidence counts and the distinction between local verification and public CI runs.

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md) before submitting a change.

For security reports, do not open a public issue. Follow [SECURITY.md](SECURITY.md) and contact [@ArchitectureWorld](https://github.com/ArchitectureWorld) through the private reporting route described there.

## Keywords

- Graph-based Conversation / 图谱式会话
- Organic Conversation / 有机式会话
- Unified Workspace / 统一工作台
- World Canvas / 世界画布
- Semantic Zoom / 语义缩放
- Project Graph / 项目图谱
- Semantic Anchor / 语义锚点
- Branching, reintegration, pruning, decay, and trunk reconstruction
