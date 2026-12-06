# 书源处理文档库

这里记录 Legado TS 的共享书源规则、跨包架构、Android 对照、处理流程、兼容性证据和运行边界。各 package 的当前 API 与宿主细节以 `packages/*/README.md` 和其 `docs/` 为准；根目录 [README](../README.md) 负责项目介绍和最短启动路径；本目录负责需要跨 package 反复查阅的技术事实。

仓库已包含四个可运行单元：`packages/source-core`（平台无关核心）、`packages/source-node`（Node 宿主）、`apps/reader-cli`（交互式终端阅读器）和 `apps/reader-web`（React + Hono Web 应用）。文档中的“目标必须兼容”是验收承诺；只有同时具备 Android 事实证据、脱敏 fixture、golden 输出和 TypeScript 自动断言，才能标记为已验证。

## 仓库实现现状

| 单元 | 说明 |
| --- | --- |
| [`packages/source-core`](../packages/source-core) | 书源导入/导出、规则编译与求值、请求计划、发现/搜索/详情/目录/正文流程；零运行时依赖，宿主能力经端口注入 |
| [`packages/source-node`](../packages/source-node) | HTTP、Cookie、字符集、解析器、QuickJS、字体、归档、并发与兼容性 CLI 等 Node 宿主实现 |
| [`apps/reader-cli`](../apps/reader-cli) | `legado-reader` 交互式 CLI：书源加载、搜索、详情、目录、正文、书架、本地阅读状态和书源管理/检测 |
| [`apps/reader-web`](../apps/reader-web) | React Router SPA、Hono API、Supabase Auth 和 Postgres/Drizzle 阅读应用：书源管理、搜索、来源版本、目录、正文、书架和阅读位置 |

应用自身文档分别在 [`reader-cli docs`](../apps/reader-cli/docs/README.md) 和 [`reader-web docs`](../apps/reader-web/docs/README.md)，本库维护共享规则、流程、兼容性和跨 package 运行边界。

## 按任务进入

| 任务 | 推荐路线 |
| --- | --- |
| 使用终端阅读器 | [CLI README](../apps/reader-cli/README.md) → [CLI 文档](../apps/reader-cli/docs/README.md) |
| 使用 Web 阅读器 | [Web README](../apps/reader-web/README.md) → [开发与部署](../apps/reader-web/docs/development-and-deployment.md) |
| 查看正文读取失败的原因、重试或打开原网页 | [目录与阅读](../apps/reader-web/docs/interaction.md#目录与阅读) |
| 查看目录失败原因、在正文内筛章或了解翻章加载与进度保存 | [目录与阅读](../apps/reader-web/docs/interaction.md#目录与阅读) |
| 换源确认前选择目标章节 | [书源管理与来源切换](../apps/reader-web/docs/interaction.md#书源管理与来源切换) |
| 从书架直接阅读当前进度的下一章 | [书架章节与更新](../apps/reader-web/docs/interaction.md#书架章节刷新) |
| 刷新换源页已找到的书源并查看最新章节 | [书源管理与来源切换](../apps/reader-web/docs/interaction.md#书源管理与来源切换) |
| 集成共享运行时 | [source-core 文档](../packages/source-core/README.md) → [source-node 文档](../packages/source-node/README.md) → [安全与部署](../packages/source-node/docs/security-and-deployment.md) |
| 理解整体边界 | [架构](architecture/README.md) → [Android 规则来源](upstream/android/rules/README.md) → [兼容政策](contracts/compatibility-policy.md) |
| 实现或修改书源 package | [Android 规则来源](upstream/android/rules/README.md) → [处理流程](upstream/android/flows/README.md) → 对应 package 文档 → [兼容性与验证](compatibility/README.md) |
| 查看书源运行时状态 | [状态总览](compatibility/status.md) |
| 导入、编辑或刷新书源 | [导入流程](upstream/android/flows/import-protocol.md) → [订阅流程](upstream/android/flows/source-subscriptions.md) |
| 对照 Android 页面行为 | [Android 功能对照](upstream/android/README.md) |
| 审查兼容性和发布 | [能力清单](compatibility/capabilities.md) → [测试基线](compatibility/conformance-tests.md) → [证据矩阵](compatibility/evidence-matrix.md) → [维护文档](operations/package-maintenance.md) |
| 查阅未实现的历史设计 | [归档](archive/README.md) |
| 查看后续待办 | [后续待办事项](pending-work.md) |
| 查阅上游与外部教程 | [上游资料索引](upstream/README.md) |

## 文档分类

| 分类 | 负责回答的问题 | 入口 |
| --- | --- | --- |
| `upstream` | Android 页面、规则来源和外部教程是什么 | [上游资料索引](upstream/README.md) |
| `contracts` | 跨 package 的兼容承诺和变更门槛是什么 | [兼容政策](contracts/README.md) |
| `architecture` | 各层怎样划分、当前仓库怎样协作 | [架构](architecture/README.md) |
| `compatibility` | 上游要求与实现有哪些差异、证据怎样验证、何时算完成 | [兼容性与验证](compatibility/README.md) |
| `operations` | 怎样处理安全、部署、发布、版本和回退 | [运维与维护](operations/README.md) |
| `archive` | 哪些目标尚未实现或已被现状取代 | [归档](archive/README.md) |

分类按读者要解决的问题确定。主题交叉时只保留一个事实来源：Android 页面、规则语义和外部教程属于 `upstream`，处理顺序属于 `upstream/android/flows`，跨 package 兼容承诺属于 `contracts`，跨 package 接入和当前 API 属于对应 package/app docs，不一致处登记在 `compatibility`，证据与执行状态也属于 `compatibility`。分类 README 只做导航和边界说明，不复制长篇契约。

## 正文完整性规则

核心标准、流程和实现文档必须在正文中写出理解当前主题所需的最小契约：输入字段及所有权、处理顺序、输出结构、合法空结果、状态变化、错误、取消、超时、清理和提交边界。引用源码、测试或其他文档时，引用只承担以下职责：

- 说明 Android 事实、版本差异或证据位置；
- 提供对比实现、测试定位和排查入口；
- 链接到一个已经在当前主题中以最小结构说明过的共享事实源。

读者不打开引用目标时，也必须能够完成当前主题的实现或审查。目录 README 只负责导航；兼容性文档可以以证据索引为主，但 fixture 和断言仍须定义本地最小结构。

不同层的结果不能混用：source-core 工作流使用 `success`、合法空结果 `empty`、`partial`、`failed`、`cancelled` 和 `capability-missing`；应用或存储提交可以另外报告 `stale`、`unknown`、`storage-error` 等状态。具体领域可以增加阶段状态，但必须说明它与所属层结果的映射。

## 文档状态

新增兼容测试机制的要求：以独立测试包保存纯 Kotlin/JVM 或 Java 参考端、TypeScript 执行端和共享案例，从基础工具 API 逐步扩展至书源流程；不依赖 Android 运行环境，不修改或提前拆分原 Android 工程。用户提供的多书源集合用于首批语料；新机制验证稳定且确认等价覆盖后，再清理重复旧测试，保留独有的安全、生命周期与历史缺陷断言。测试与证据规则见[一致性测试基线](compatibility/conformance-tests.md)，独立基础测试机制已实现，入口和使用方式见 [`compatibility-tests`](../packages/compatibility-tests/README.md)；离线 HTML 流程、JSON 分页和真实目录脚本已覆盖搜索、详情、目录、正文及请求轨迹，Kotlin/JVM 离线参考的证据范围单列。后续按已批准计划拆成可验证子任务逐项实施，依据双端结果修复 TS，并记录未覆盖成员和宿主边界；每个完成的子任务本地提交。

后续基础兼容工作按“差异归因与比较入口校准 → 按根因修复 → 扩大方法/重载及真实规则样本覆盖”推进。兼容性修复以固定 Android Java/Kotlin 源码的可观察行为为验收基准，并修改 TS 生产实现；纯 JVM 参考端只用于执行和观察 Android 行为，不作为 TS 功能实现。历史差异及方法清单中的未完成项必须关联同输入、可执行的 Android/JVM 与 TS 案例；缺少案例时先补双端用例，再按结果修复 TS 并更新差异记录。核心验收为 Android 能成功处理的规则在 TS 中得到相同结果、顺序和继续/终止行为；异常类别、文案和堆栈仅在不影响可观察行为时允许按错误语义放宽，Android 合法空结果不能被 TS 抛错替代。原 Android 仓库保持只读，纯 JVM 与既有安全边界继续保留；执行规则见[一致性测试基线](compatibility/conformance-tests.md)和[兼容政策](contracts/compatibility-policy.md)。

当前兼容性计划获准使用仅绑定本机 loopback 地址的临时 HTTP 夹具验证请求行为；这项授权不包含公网目标。

请求差异以固定 Android/OkHttp 参考和 Node 宿主策略分别验证。跨源重定向中的显式 Cookie 已按 OkHttp 行为由 loopback 双端案例及 reader-web 搜索入口覆盖；Node 的 SSRF 与 HTTP host policy 保持独立约束，具体状态见[兼容性状态总览](compatibility/status.md)和[已知差异](compatibility/known-divergences.md)。

双端流程覆盖静态与动态 POST、HTML 正文分页、重定向详情识别、目录排序与去重、跨阶段书籍变量。脚本状态、取消和部分二进制行为已有离线证据。后续按已有差异的下游影响、缺失的 API 分支及真实规则组合，从固定语料选取案例。历史差异按分支关联同输入结果和参考出处，真实宿主证据单列。执行和证据范围见[一致性测试基线](compatibility/conformance-tests.md)。

非 WebView 兼容性覆盖宽松 URL 请求选项、Cookie Map、日期脚本接口、批量正文回存及登录凭据生命周期；这些项目已加入共享案例和固定 Android JVM 参考端对照。登录头流程对照锁定的 Android `BaseSource`、`AnalyzeUrl` 与 `CookieStore` 源码摘录，验证同站注入、Cookie 合并、快照恢复和删除；应用级密钥存储、多实例持久化、动态登录头脚本及 Android 应用网络容器仍需单独取证。各项按同输入验证实际请求、脚本分支或交付结果，证据范围和保留差异见[已知差异](compatibility/known-divergences.md)。

P105 已将 Android 普通与 ByteArray CacheManager 的跨书源 raw key 可见性用于同进程、同用户的 reader-web shared cache；源变量及跨用户缓存仍隔离。该共享层是进程内状态，进程重启和多进程持久化仍由应用宿主负责，验证状态见[兼容性状态总览](compatibility/status.md)和[已知差异](compatibility/known-divergences.md)。

P106 已对齐 Android `refreshJSLib()` 的同库 peer 清理：刷新会重置同一 jsLib 声明的来源级全局状态和远程库响应缓存，同时保留 Java 来源变量与普通 CacheManager 值。全量双端矩阵为 1049 项，其中 1048 项一致、1 项允许差异；剩余项是 QuickJS 闭包跨调用。详情见[兼容性状态总览](compatibility/status.md)和[已知差异](compatibility/known-divergences.md)。

基础双端验证按方法和重载生成场景证据。固定书源语料保留原文、摘要及全部来源位置，脚本片段使用固定上游 Rhino 与离线夹具。复现命令、覆盖分母和观察项说明见[双端测试包](../packages/compatibility-tests/README.md)。

- **源码事实**：可以从当前源码或已有测试核验的行为。
- **兼容要求**：TypeScript 实现必须保持的行为，包括已有书源依赖的历史语义。
- **目标设计**：为独立库、Node、浏览器或 SSR 增加的边界，不能改变规则结果。
- **待验证**：已经发现行为或提出目标，但还没有足够 fixture 和执行证据。
- **实施计划**：实现顺序、依赖和验收门槛，不代表功能已经存在。
- **验证记录**：测试、部署或发布实际执行后的结果和限制。

状态可以在同一篇文档中并存；运行能力的实现程度以[兼容性状态总览](compatibility/status.md)为准，兼容差异以[兼容性与验证](compatibility/README.md)为准，fixture 的执行字段以兼容性目录和机器清单为准。详细行为仍分别见对应主题文档。

## 事实来源规则

字段和默认值以 [Android 书源数据模型](upstream/android/rules/source-schema.md) 为上游来源；字段所有权以 [Android 字段所有权](upstream/android/rules/source-field-ownership.md) 为上游来源；实体边界以 [Android 实体边界](upstream/android/rules/artifact-model.md) 为上游来源；规则语义以 [Android 规则语言](upstream/android/rules/rule-language.md) 为上游来源；请求行为以 [Android URL 与请求规则](upstream/android/rules/url-request-rules.md) 为上游来源；校验状态以 [Android 校验状态](upstream/android/rules/source-check-state.md) 为上游来源；项目采用的跨包政策以[兼容政策](contracts/compatibility-policy.md)为准，当前代码入口以 [source-core 文档](../packages/source-core/README.md) 和 [source-node 文档](../packages/source-node/README.md) 为准。流程和实现文档引用这些事实，不另建同名定义。

Android 上游仓库、两个基线提交及其用途见 [上游资料索引](upstream/README.md)；取证策略与长期基线维护见 [package 维护与迁移证据](operations/package-maintenance.md)。当前 Android 主要事实源是 `app/src/main/java/io/legado/app/model/analyzeRule/`、`app/src/main/java/io/legado/app/model/webBook/`、`app/src/main/java/io/legado/app/data/entities/` 和相关测试。`modules/web/` 是管理界面，不能替代运行时规则引擎。

当前文档已登记主要书源能力和处理流程，且仓库已有 source-core / source-node / reader-cli 实现与自动测试；扩展宿主逐重载、动态登录及部分能力仍有验收阻塞，见 [能力清单](compatibility/capabilities.md#尚不能进入完整实现验收的项目)。不得将“文档覆盖”或“存在实现”解释为“所有能力规格和兼容验证均完成”。

## 新增文档规则

新增文档时先判断它主要回答哪个问题，再放入唯一的主分类：上游 Android 页面、规则来源和外部教程放 `upstream`，跨 package 兼容政策放 `contracts`，完整处理顺序放 `upstream/android/flows`，package/app 当前代码契约放对应 package 或 app docs，标准与实现的不一致以及验证证据放 `compatibility`，运行维护放 `operations`，架构协作放 `architecture`。未实现目标或已被现状取代的历史文档放 `archive`，当前待办放在 `docs/pending-work.md`，不要把它放入历史归档。新增教程、ADR 或运行手册时保留其文档类型，并从总 README 或分类 README 增加入口；不要为了凑编号把不同类型的内容放在一起。
