# AI Super Canvas · 项目画布交接

2026-12-13 · 走读版本：[Canvas c562c03](https://github.com/ArchitectureWorld/ai-super-canvas/commit/c562c034bf37cf0370e207f8817e1f2efea164a2)、[Family AI 54572e8](https://github.com/ArchitectureWorld/family-ai-platform/commit/54572e8c9f6823315212b3c78e63a349f684e1e0)。本次只校正文档，不改协议、数据库、身份配置或部署。

**下一步是让已授权的用户从原 Work 打开同一份项目画布，而不是新建一个 Work 或直接运行模型。** 仓库可以独立迭代，用户看到的项目入口仍在 Family AI 统一工作台。见[权责与领域边界](docs/architecture/README.md)。

## 先分清三条链路

1. **浏览器画布**：[`/`](apps/web/src/app/page.tsx) 加载 [WorkspacePrototype](apps/web/src/components/workspace-prototype.tsx)。项目和布局在浏览器中。能编辑、刷新后还在，不等于服务端已保存。
2. **本地验证页**：[`/control-plane-test`](apps/web/src/app/control-plane-test/control-plane-test-client.tsx) 通过[控制面 API](apps/web/src/app/api/control-plane/handlers.ts) 初始化、建根 Session、发起 Run、读取 transcript 和按 `after` 分页的 JSON 事件。[默认组装](apps/web/src/server/control-plane.ts) 使用本地身份、[PostgreSQL](packages/db/src/repositories/postgres-control-plane-repository.ts)、[SessionService](packages/control-plane/src/session-service.ts)、[RunEventPump](packages/control-plane/src/run-event-pump.ts) 和 `DeterministicFakeRuntime`。启动会触发孤立 Run 对账，不保证原生进程恢复。浏览器可能保留待重试正文，只用合成输入。
3. **跨仓项目链接**：[Family 路由](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/apps/gateway/src/chatWorkRoutes.ts) 和[客户端](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/apps/gateway/src/workExecutionLinks.ts) 已定义调用，但此版本 [Canvas 路由](apps/web/src/app/api) 没有对应接收端，[Next 配置](apps/web/next.config.ts)也没有该路径的转写。[Family 服务测试](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/apps/gateway/test/workExecutionLinksService.test.ts) 使用替身；不能据此报告两端已联通。其他分支及部署可能不同，实施前应查明是否已有可复用接收端。

## 对齐真实协议，不用同名字段猜关联

| 边界 | 源码约定 |
| --- | --- |
| 用户 → Gateway | 对 `/api/v1/work-conversations/:workRef/execution-links` 使用 `POST` 创建或 `GET` 列表；解除使用 `DELETE /api/v1/work-conversations/:workRef/execution-links/:linkRef`。创建命令使用 `protocolVersion: 1`、幂等键和选定的消息、附件引用。浏览器不指定授权主体。 |
| Gateway → Canvas（待接收） | `POST /api/v1/integrations/family-workflows`，请求体为 `{ actor, work }`。主体为 `actor-context/1.0`，工作包为 `family-work-to-canvas/1.1`，包含来源 Work、代理引用、标题、目标、摘要、选定引用、`sourceSequence` 和幂等键。不复制完整聊天或本地路径。 |
| Canvas → Gateway（预期） | `family-workflow-result/1.0` 含 `workflow`、`rootSession`、`deepLink`。Gateway 用 `externalResource` 保存 Workflow 引用；资源系统标识为 `super-canvas`，不是仓库名。结果只表示建立了链接。 |
| 解除关联（待接收） | `DELETE /api/v1/integrations/family-workflows/{workflowId}`，请求体是 actor 本身。Family 使用 linkRef 查到 workflowId，在 Canvas 确认后才撤销本端链接。不得删除原 Work 或 Workflow。 |

以 [Family 类型定义](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/packages/contracts/src/integrations.ts) 为准。`sourceSequence` 是来源 Work 的序号，不是画布修订号或 Run 事件游标。[Provider 调用](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/apps/gateway/src/chatWorkProvider.ts)及 [Broker](https://github.com/ArchitectureWorld/family-ai-platform/blob/54572e8c9f6823315212b3c78e63a349f684e1e0/packages/provider-adapter-sdk/src/brokerProvider.ts)使用的 `externalSessionRef` 不等于执行链接中的 `rootSession`。画布 [RuntimeAdapter](packages/ai/src/runtime/contract.ts) 的 `canvasSessionId`、`canvasRunId` 和外部引用须分开对账。

## 下一次验收顺序（未执行）

1. **身份先行**：验证可信服务来源、主体和家庭绑定、有效期、作用域、Work 访问权与画布成员权限。不能只校验 JSON 形状，或把外部身份映射到本地测试账号。错主体、过期、撤销、越界引用均不可打开。
2. **打开和复用**：以真实 Gateway 对接实际接收端。相同意图重试返回同一目标；同键异载荷拒绝。模拟 Canvas 已创建、Family 未落库时断线，恢复后只存在一条有效关联。两个终端打开同一 Workflow 和根 Session，不复制全局历史。
3. **解除和失败**：失败不伪报撤销成功；链接状态不能代替实时授权。成功后旧链接不能重新取得权限，原项目与图仍在。检查错误主体、失效链接及重复解除。
4. **成果另验**：由原 Work 关联一次真实 Blender 执行。核对所选设备、能力版本、授权、执行及原生会话引用、成果版本与摘要，并实际重新打开文件。离线、版本不符、断线未回执分别显示，不自动换端、重复写入或标成功。此项不是现有链接响应的一部分。

本次为源码和文档检查，不代替 [贡献指南](CONTRIBUTING.md) 所列构建、数据库集成或浏览器测试。
