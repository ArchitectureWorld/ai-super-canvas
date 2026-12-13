# AI Super Canvas · 项目画布与对象编辑层

2026-12-13 更新跨系统边界。2026-07-15 Agent Session Graph 的局部领域决策继续适用。架构定位不是上线声明；当前两端源码与验收缺口见[交接](../../HANDOFF.md)。

## 谁决定什么

| 问题 | 权威与边界 |
| --- | --- |
| 谁在做什么？ | Family AI Gateway 负责身份、入口绑定、全局 Chat / Work、授权与面向用户的状态。个人代理人理解目标、拆解和汇总；家庭共同事务由家庭管家处理。 |
| 项目如何展开？ | AI Super Canvas 在 Family AI 统一工作台中承载项目、研究及对象编辑；科研是项目类型。Canvas 持有图、布局、语义锚点、分支、修订、提案和运行引用。独立仓库不等于第二套全局工作台。 |
| 资源和执行由谁负责？ | Manager 管设备、能力版本、策略与资源匹配；Tool Hub 提供可复用的专项能力与软件集成，不调度。Harness 持有原生会话与执行凭据，专项程序持有业务对象及证据，Canvas 不改它们的内部库。 |
| 结论在哪里生效？ | 授权用户确认 Proposal 后才能改画布主干。ME-System 对个人知识（ME-Who）和项目知识（ME-Brain）负责。画布只按授权引用证据或提交待审候选，不能把聊天、图边或已接受的提案直接变成知识事实。 |

## 项目内控制面

- 一个 `Workflow` 包括多个可分支的 `Session`。v1 的一个 `SessionNode` 投影一个 `Session`。图内 Chat 块不是 Family 主对话。
- `Run` 表示一次本域运行尝试，既不是全局 Work，也不是外部执行回执。运行引用保留作用域和来源；禁止用原生会话 ID 充当画布主键。
- 本地 Alpha 可独立运行。接入 Family 时，先在可信边界核验主体与授权，再检查画布资源权限。无映射、授权过期或撤销时拒绝，不退回测试账号。
- RuntimeAdapter 隔离实现。Hermes ACP、Letta、LangGraph 的引入受能力验证约束，不预设任一实现已在生产接通。

## 架构图（画布域，非全局身份或调度拓扑）

```text
Account / Workspace
├── AgentIdentity
│   └── AgentBinding ───────────────┐
│                                   │
└── Workflow                        │
    ├── TrunkRevision               │
    ├── BranchAnchor                │
    └── SessionNode ── Session ─────┼── RuntimeAdapter
                         ├── Run     │      ├── Hermes ACP（候选主线）
                         ├── Event   │      ├── Letta（备用候选）
                         ├── Message │      └── LangGraph（专项）
                         └── Artifact/Proposal
```

## 权威文档顺序

跨系统归属以本页为准；已实现接口以当前类型、路由和迁移为准。画布内部设计按以下顺序阅读：

1. [ADR-0001：Canvas 控制面与可替换 Runtime](./adr/0001-canvas-control-plane-and-runtime-adapters.md)
2. [Agent-Session 领域模型](./agent-session-domain-model.md)
3. [PostgreSQL 数据库草图](./postgres-schema.md)
4. [RuntimeAdapter 契约](./runtime-adapter-contract.md)
5. [Hermes ACP 能力闸门](./hermes-acp-capability-gates.md)
6. [主线与备用线发展路线](./development-roadmap.md)
7. [首阶段实施计划](../superpowers/plans/2026-07-15-agent-session-control-plane-foundation.md)

较早的 `docs/00`—`docs/09` 仍保留产品背景、植物语义、统一工作台、动态生长和世界画布研究价值；其中与 Agent、Conversation、Branch、Session、Run、模型管理、权限或开发优先级冲突的部分，以本目录为准。

## 产品层级补充：World Canvas

[`docs/09-world-canvas.md`](../09-world-canvas.md) 定义顶层世界画布、项目门户、语义缩放和跨项目关系的产品基线；其详细设计见 [`2026-07-23-world-canvas-and-multiscale-subgraphs-design.md`](../superpowers/specs/2026-07-23-world-canvas-and-multiscale-subgraphs-design.md)。

该产品层不得改变本目录的领域不变量：

- 世界画布是账号可见资源的顶层投影，不重新定义 `Workspace`；
- 项目门户是引用和摘要投影，不立即新增与 `Workflow` 冲突的事实源；
- `SessionEdge` 仍不得跨 Workflow；跨项目关系必须使用独立模型；
- 世界关系不授予权限，也不能直接修改 Session、Run、Artifact 或 TrunkRevision；
- 如需正式 `Project` 聚合，必须另写 ADR、数据库迁移和授权规则；
- 世界画布的长期方向不得打乱当前 S1–S4 依赖顺序。

## 当前仓库与目标架构的距离

首页仍只在浏览器本地保存画布；单独的 `/control-plane-test` 已有 PostgreSQL 持久化、SessionService、RunEventPump 与 DeterministicFakeRuntime。后者并不证明首页已迁移、真实模型已执行或多端已接入。Family 已有执行链接客户端，但此版本画布路由尚无对应接收端。

世界画布同样不能建立在浏览器 localStorage 项目副本之上。只读种子原型可以先验证尺度和导航，但正式项目门户、关系、权限过滤和 Context Compiler 必须读取服务器事实源。

## 明确不做

- 不把 `Account`、`Agent`、`Session`、`Run` 合并成同一对象；
- 不把 Hermes Session ID 当作 Canvas 主键；
- 不直接读取或修改 Hermes profile 的内部 Session 文件；
- 不让 Agent 绕过 Proposal/人工确认直接改写主干；
- 不把个人 Agent 的私有记忆自动复制进共享 Workflow；
- 不用 `.env` 代替产品级模型注册表、权限和运行快照；
- 不在验证两种 Runtime Adapter 之前重写完整 Agent 内核；
- 不用世界画布关系绕过 Workspace 授权或伪造 Session 亲缘。
