# 术语表

> 文档状态：产品语言参考。涉及 Account、Agent、Workflow、Session、Run、Artifact、Proposal，以及 Branch/落叶精确生命周期时，以 [`agent-session-domain-model.md`](./architecture/agent-session-domain-model.md) 为准。顶层世界画布与跨项目关系的产品定义见 [`docs/09-world-canvas.md`](./09-world-canvas.md)。

## AI 超级画板

AI Super Canvas：Family AI 统一工作台的项目画布与对象编辑层。仓库名为 `ai-super-canvas`；现有 Family 资源引用的系统标识仍为 `super-canvas`，不对线上协议做展示名替换。

它不是传统绘图软件，也不是普通线性 Chat，而是用于承载对话、素材、文件、任务、结论和 Agent 协作的生长型空间。

## Work 与 Workflow

Family AI Gateway 管理全局 Chat 与 Work。Canvas `Workflow` 是项目内可编辑的主干与分支图；画布中的 Chat 块表示局部 `Session`，不复制全局 Chat。`Run`、外部执行、Harness 原生会话各自有身份，只通过引用关联。详见[双端接口核对](../HANDOFF.md)。

## 世界画布

World Canvas。

AI 超级画板的最高产品尺度。它以图谱方式呈现用户有权访问的领域、项目门户、能力、基础设施、成果及其关系，并通过语义缩放进入项目内部 Workflow/Session 画布。

世界画布是顶层投影，不是第二套工作台，也不是对 `Workspace` 的重新定义。

## 项目门户

Project Portal。

世界画布中代表某个项目的入口和摘要节点。它引用内部 Workflow 或显式登记的外部项目描述，显示目标、状态、最近活动、里程碑和主要成果。

项目门户不复制项目事实源。当前它是产品投影对象；如果未来需要正式 `Project` 聚合，必须通过独立 ADR 引入。

## 语义缩放

Semantic Zoom。

缩放或聚焦时，根据当前信息尺度切换对象的语义投影，而不只是机械改变图形大小。

例如：远景显示领域和核心项目，中景显示项目关系，近景显示项目门户摘要，显式进入后才加载 Workflow、Session、Message 和 Run 细节。

## 世界关系

World Relation。

世界画布中跨项目、跨能力或跨基础设施的有类型关系，例如 `depends_on`、`uses`、`produces`、`evolves_from` 和 `deployed_on`。

世界关系不同于 `SessionEdge`：`SessionEdge` 只描述同一 Workflow 中 SessionNode 的关系，世界关系不能用于表达 Session 亲缘、上下文继承或工具授权。

## 图谱式会话

Graph-based Conversation。

一种非线性 AI 会话结构，强调节点、边、分支、回流和关系网络。

它解决的问题是：传统 AI Chat 把复杂思考压缩成单一时间线。

## 有机式会话

Organic Conversation。

图谱式会话的设计哲学，强调生长、分枝、落叶、代谢、反哺主干。

它将 AI 对话视为一个持续生长的有机体。

## 语义锚点

Semantic Anchor。

用户在画布中选中的、可以被 AI 理解并作为新分支起点的对象。

语义锚点可以是词汇、句子、段落、图片、文件片段、图像局部区域、画布节点或节点关系。

## 主线

Mainline / Trunk。

当前项目、问题或任务的主要推进路径。

主线不是固定不变的，它会随着分支回流持续重构。

## 分支

Branch。

由语义锚点生成的独立探索空间。

分支拥有独立上下文，但保留与原语义锚点的引用关系。

## 叶片

Leaf。

局部探索、想法碎片、资料、试验过程或临时判断。

叶片不一定都要成为最终成果，但可能通过光合作用反哺主干。

## 果实

Fruit。

已经稳定下来的结论、方案、文档、代码、规则或可复用素材。

在产品中通常表现为结论卡、规则卡、任务卡、素材卡等。

## 回流

Feedback / Reintegration。

分支探索产生有效结果后，反向影响主线或其它相关节点的过程。

回流通常需要用户确认，避免分支结果自动污染主线。

## 剪枝

Pruning。

主动移除不合适、不再需要或方向错误的分支。

剪枝不是简单删除，而是对生长方向的控制。

## 落叶

Decay。

低价值、过期或自然失效的分支从当前主线中脱离。

落叶可以保留摘要，也可以进入腐殖化流程。

## 休眠

Dormancy。

暂时不推进，但未来可能恢复的分支状态。

适合那些当前不重要、但未来可能有价值的方向。

## 腐殖化

Humification。

不保留完整分支讨论，但提炼其中可复用的经验、约束、失败原因或局部判断。

这是图谱式 / 有机式会话中最关键的知识代谢机制。

## 根系

Root System。

长期记忆、项目知识库、稳定结论、用户偏好和背景约束。

根系为新的会话和分支提供养分。

## 卡片

Card。

分支探索后的结构化产物。

常见卡片包括：

- 结论卡
- 规则卡
- 任务卡
- 素材卡
- 失败经验卡
- 问题卡
- 决策卡

## 主线重构

Trunk Reconstruction。

主线根据回流内容重新组织问题理解、目标、判断、任务优先级和下一步行动。

这是本系统区别于静态思维导图的重要机制。
