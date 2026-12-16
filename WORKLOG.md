# WORKLOG

<!-- init-pro:compact-worklog schema=1 -->

Entries are maintained by `worklogctl.py`; read-only and no-op tasks are not logged.


```json
{
  "control_topics": [
    "architecture",
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "在 feat/hapi-device-mfa 实现按账号启用的手机 TOTP、Web/PWA 30 天设备签名续期、独立 Runner 授权、单独撤销和恢复。保留主人 Key 哈希存储，数据库迁移至 v41。原生 App 暂用网页版。",
  "status": "completed",
  "task_id": "2026-12-13-hapi-device-mfa",
  "unresolved": [
    "macOS 上 opencodeBackend 的 Linux ss 用例在原始 adeec846 同样失败。",
    "仅本地实现和隔离验证。尚未发布、升级生产 Runner、迁移线上数据库或绑定真实手机。"
  ],
  "validation": [
    "Bun 类型检查和 Web 构建通过。Hub 2524 项、Web 5293 项、Shared 648 项、Relay 118 项及 Runner 集成 16 项通过。CLI 6327 项通过，另有一项基线失败。",
    "Chrome 与 WebKit 验证新设备、签名刷新和撤销后自动退出。Mac 与 Linux x64 构建成功。Mac 隔离实测备份恢复、Runner 重连、只读 RPC 与撤销。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "仅在独立 PWA 统一会话列表、创建、浏览、设置及设置子页顶栏。标题水平居中，玻璃操作按钮保持原位，滚动内容在标题下方渐隐。普通网页、聊天详情和底栏维持原样。",
  "status": "completed",
  "task_id": "2026-12-13-hapi-pwa-header-visual",
  "unresolved": [
    "仅本地开发和浏览器验证，未在 iPhone 真机验收或部署。"
  ],
  "validation": [
    "Web 类型检查、生产构建和 610 项定向测试通过。最终构建在 Chrome、WebKit 的会话与目录浏览测试全部 110 项通过。",
    "模拟数据覆盖浅色、深色、OLED、Nord 及 320、393、430、1280 像素宽度。WebKit 393 像素下对照 11 种状态，原有顶栏、Logo 和操作按钮边界一致。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-14",
  "result": "成员首次绑定手机验证器可直接通过网页完成。强制绑定的成员在登录后使用五分钟的一次性绑定凭证，其他从未绑定的成员在账号安全中验证本人的个人 Key。主人、换绑与找回沿用原有验证要求。网页提前检查设备存储，分步提示扫码、保存恢复码和最终启用。",
  "status": "completed",
  "task_id": "2026-12-14-member-self-enrollment",
  "unresolved": [
    "macOS 上 CLI 有 6327 项通过，opencodeBackend 的 Linux ss 测试失败，在未改动的 adeec846 同样复现。",
    "未发布客户端或部署本次自助绑定改动。"
  ],
  "validation": [
    "Bun 1.4.4 类型检查、Web 构建、发布保护检查通过。Hub 2527 项、Web 5295 项、Shared 648 项、Relay 118 项、Runner 集成 16 项通过。",
    "隔离 Hub 的 Chromium 和 WebKit 测试通过，覆盖新成员首登、老成员主动开启、换设备验证和撤销。接口测试覆盖一次性凭证过期、跨账号拒绝、密钥重置、并发绑定和旧会话撤销。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-14",
  "result": "独立 PWA 在触屏单栏布局下将会话列表的系统滚动条、自动隐藏滑块和固定控件留白移到右侧。宽屏 PWA、鼠标操作的窄窗口和普通手机浏览器继续使用左侧滚动条。",
  "status": "completed",
  "task_id": "2026-12-14-hapi-phone-pwa-scrollbar",
  "unresolved": [
    "关闭浏览器滚动锚定的 WebKit 桌面用例在会话置顶状态变化后偏移 2 像素，断言要求小于 2 像素。改动前的 3c430d14 和改动后各复现三次。",
    "仅本地验证，未部署或在 iPhone 真机验收。"
  ],
  "validation": [
    "Web 类型检查、生产构建和 327 项相关单元测试通过。",
    "Chromium 与 WebKit 共 8 项位置测试通过，覆盖 iOS 独立模式、标准独立模式、919 与 920 像素切换、普通手机浏览器及桌面 PWA。另有 15 项滚动与布局回归通过，覆盖自动隐藏、底栏返回位置、长列表末行及宽屏点击。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-14",
  "result": "PWA 单选可直接回答原生 Codex 根会话里的异步问题，支持保留备注、折叠面板和排队回执。Mac Runner 核对桌面进程和原问题后投递答案。阻塞输入和权限审批仍由原连接处理。",
  "status": "completed",
  "task_id": "2026-12-14-hapi-native-async-answer",
  "unresolved": [
    "独立桌面唤醒限于已核验的 macOS 客户端版本。未在 iPhone 和真实桌面会话之间完成验收。"
  ],
  "validation": [
    "临时 Hub、手机模式浏览器和两个独立 Codex 进程验证原线程在下一轮调用对应测试工具，模型和桌面唤醒回调使用模拟实现。",
    "Chrome 和 WebKit 移动视口的 8 项测试通过，覆盖一键回答、备注、折叠与重复发送保护。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "本地 pr 收录 PWA 会话输入栏、草稿夹同款浮层、逐题选择后确认、Mac 控制状态、模型与用量详情、历史大纲和顶部滚动修复。Hub 与 Runner 支持同轮多题校验、排队去重和上下文数据。范围限本地，未推送、发布或部署。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-pwa-composer-desktop-questions",
  "unresolved": [
    "全量 CLI 测试中 OpenCode 的 Linux ss 用例在 macOS 上失败，原分支也可复现。隔离验证显式指定 Linux 后该文件的 42 项通过。",
    "移动端使用浏览器模拟验证，尚未在正式环境升级或进行 iPhone 真机复测。"
  ],
  "validation": [
    "全仓类型检查通过。Hub 2578 项、Shared 649 项、Relay 118 项、CLI 相关测试 532 项通过，CLI 相关测试另有 25 项跳过。",
    "Web 构建通过，5322 项单元测试通过，另有 1 项预期失败。Chrome 和 WebKit 共 48 项回归通过，覆盖浮层、玻璃样式、输入框焦点与滚动位置。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "PWA 的强度、会话菜单和上下文详情在最终位置淡入，玻璃背景与草稿夹统一。Mac 控制的会话在输入工具栏显示只读权限、Fast 和模型，复用强度详情，保留原有编辑门禁和隐藏配置。已更新本地模拟预览，未发布或升级正式站与 Runner。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-pwa-popover-host-status",
  "unresolved": [
    "本次修复待 iPhone 真机复测。"
  ],
  "validation": [
    "Web 类型检查和生产构建通过。Web 单元测试 5323 项通过，另有 1 项预期失败。",
    "Chrome 和 WebKit 移动视口 70 项回归通过，含只读查看无写请求、隐藏设置和草稿保留。390 像素宽模拟会话中，三种浮层在两种控制状态下逐帧位置和尺寸变化均为 0 像素。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "PWA 将 Mac 会话原来合并的权限、快速模式、模型拆回三个独立工具。沿用可编辑会话的排序、分组和显示偏好，每个只读按钮显示对应详情，强度入口保留概览。已更新模拟预览，未提交或发布。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-pwa-independent-host-controls",
  "unresolved": [
    "待 iPhone 真机复测。"
  ],
  "validation": [
    "Web 类型检查、生产构建通过，5323 项测试通过，另有 1 项预期失败。Chrome 与 WebKit 的 74 项移动回归通过。",
    "从设置页前移模型、隐藏并恢复权限，两种会话的按钮相对位置及宽度一致。验证分组、独立隐藏、直接切换与收起、刷新保留及只读入口无写入。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "PWA 快速模式以实心和空心闪电表示状态。模型按钮点按时显示浅色背景，已上报的 Codex 推理强度以紫色后缀显示。沿用独立布局与原有控制权。仅更新本地预览。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-pwa-fast-icon-model-caption",
  "unresolved": [
    "待 iPhone 真机复测，未发布。"
  ],
  "validation": [
    "Web 类型检查与构建通过，5323 项单元测试通过，另有 1 项预期失败。Chrome 与 WebKit 移动视口 78 项回归通过，模拟预览验证了开关、只读详情和强度显隐。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "PWA 发送框中的闪电跟随模型按钮，仅在快速模式开启时显示。模型菜单由标准和快速两个选项改为实心或空心闪电开关，保留 Mac 只读状态，普通浏览器继续使用独立控件。仅更新本机模拟预览，未发布。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-pwa-inline-fast-switch",
  "unresolved": [
    "待 iPhone 真机复测。"
  ],
  "validation": [
    "Web 类型检查、生产构建、5323 项单元测试通过，另有 1 项预期失败。Chrome 与 WebKit 手机视口 78 项回归通过。模拟预览实测开关往返、模型和强度保持、布局设置移动及只读限制。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "Mac 控制权提示 4 秒后自动收起，保留其他错误和审批。Codex 额度查询区分账号和限额请求，保留及时返回的额度，Web 展示可用的部分结果。只更新测试预览，未部署正式环境。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-mac-control-quota-partial",
  "unresolved": [
    "正式环境尚未应用本次 Runner 与 Web 修复，待手机真机复测。"
  ],
  "validation": [
    "全仓类型检查及 Web 构建通过。Web 5325 项通过、1 项预期失败，CLI 相关测试 99 项通过。",
    "Mac 上复现账号资料超时丢弃额度，改后单次查询 3.77 秒收到周额度。Chrome 和 WebKit 手机模拟验证了提示自动消失和部分额度显示。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-15",
  "result": "会话设置提交使用延迟显示的玻璃浮层，不再撑高发送区。模型菜单内可直接查看快速模式切换进度。HAPI 增加同账号会话取消归档入口，列表按真实归档状态筛选，恢复时保留原会话与历史保护，不自动启动进程。已更新模拟预览，未发布。",
  "status": "completed",
  "task_id": "2026-12-15-hapi-control-feedback-unarchive",
  "unresolved": [
    "全仓测试在 CLI 阶段失败。使用规范化临时目录复测仍有 macOS 责任归属重执行与 OpenCode Linux ss 两个用例未通过。在基线临时副本中前者通过，后者复现；在副本中为 Linux 测试显式指定平台后相关三个文件 88 项通过。正式环境和 iPhone 真机未验证新功能。"
  ],
  "validation": [
    "全仓类型检查和 Web 构建通过。Web 5338 项通过，另有 1 项预期失败。Hub 2584 项通过、3 项跳过。Shared 649 项、Relay 118 项通过。",
    "Chrome 和 WebKit 手机视口共 82 项通过，另验证菜单、短视口、归档列表长按和详情取消归档均符合预期。"
  ]
}
```

```json
{
  "control_topics": [
    "architecture",
    "capabilities",
    "decisions",
    "interface",
    "phase",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "Hub 自研迁移独立记账，保留历史库文件头并在同一事务核验扩展与 MFA 密钥。候选更新与发布前检查官方迁移和扩展历史。Mac 预下载和明确激活分开，子进程固定版本，连接确认后才切换。独立签名宿主与手机验收工具仅用于本地实验。本分支未提交、未推送、未部署。",
  "status": "partial",
  "task_id": "2026-12-16-senmora-migration-runner-continuity",
  "unresolved": [
    "还需在用户在场时验证真实手机、Mac 文稿权限与跨登录保留。实验宿主的运行时通用模式需要单独加固，正式安装器暂不接入。",
    "Windows 原生、正式库副本、线上升级和生产回退未验证。上游开发版 Web 和 iOS 仅完成冲突预警。"
  ],
  "validation": [
    "全仓类型检查通过。CLI 6458、Hub 2639、Web 5338、Shared 649、Relay 118 项通过，共 46 项跳过，1 项预期失败。Runner 集成 16 项通过、10 项跳过。",
    "历史样本、v42 隔离迁移、失败回滚与旧版密钥恢复通过。发布前检查 70 项、模拟更新与错误发布拦截、文档构建均通过。",
    "WebKit 手机视口两次换版后保持原会话和收发。固定宿主两次更包及回退通过。Mac 成员版实际暂存激活、Linux x86-64 容器和 Wine 11 下 Windows x64 安装测试通过。"
  ]
}
```

```json
{
  "control_topics": [
    "decisions",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "Mac 实验宿主单独锁定 AOT 编译器，在产物交付前实测通用脚本入口关闭。加固包验签、环境和命令校验，子进程逐个回传包摘要，补充临时 GUI 演练。正式构建仍用 Bun 1.4.4，未切换任何正式设备或服务。",
  "status": "completed",
  "task_id": "2026-12-16-mac-host-hardening",
  "unresolved": [
    "此前真实文稿授权结果属于旧实验宿主。本轮加固版使用临时项目，文稿授权及跨登录需在场复验。实验性 AOT 和成员版实机路径待进一步验证，尚未接入正式安装器。"
  ],
  "validation": [
    "类型检查及实验脚本检查通过。定向 48 项，CLI 全量 6463 项通过、43 项跳过，集成 16 项通过、10 项跳过。",
    "完整版和成员版各拒绝 13 个异常样本。完整版直接启动和临时 LaunchAgent 各完成两次升级及回退，8 个 Runner 进程、16 条模拟回复、五类进程包摘要及 MCP 握手、后台自检均通过。"
  ]
}
```

```json
{
  "control_topics": [
    "decisions",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "已按用户选择取消固定宿主、签名功能包及 AOT 编译实验，删除相关源码和本机实验产物。普通 Mac 成员版可在首次安装时选项目检查目录权限，完整版和成员版均可本地复检。激活前使用候选程序检查全部原工作区，失败保留旧进程。未提交、推送或部署。",
  "status": "partial",
  "task_id": "2026-12-16-mac-install-workspace-preflight",
  "unresolved": [
    "还需本人在 Mac 前验证真实文稿提示的时机与次数。临时目录和文件系统拒绝测试不代替系统弹窗。Windows 原生与生产切换未执行。"
  ],
  "validation": [
    "类型检查和 124 项定向测试通过。CLI 全量首次有一项上下文统计失败，重跑该文件 147 项和全量 6455 项通过，43 项跳过。集成 16 项通过、10 项跳过。",
    "Mac 完整版临时 GUI 两次启动共 4 条模拟回复通过。普通成员版在隔离 HTTPS Hub 上验证双目录拒绝后旧进程可用、恢复后免重复下载、停止状态保持。三平台包摘要、Mac 原生和 Linux 容器测试通过。"
  ]
}
```

```json
{
  "control_topics": [
    "decisions",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "正式 Hub 已切至 1.4.6-hub-compat.1。以 pr 的 4dcae621 及本地 Hub 补丁构建，保留 1.4.6 网页与 CLI。历史自研 v41 已识别为官方 v39 加两项独立扩展，原文件头保留 41。未新增提交、标签或 GitHub 发布。",
  "status": "completed",
  "task_id": "2026-12-16-hub-compat-production",
  "unresolved": [
    "Hub 产物包含本地未发布补丁，下一次发布需包含独立迁移逻辑并核对实际运行清单。真实手机网络未另测。恢复写入后不可直接回灌旧快照。"
  ],
  "validation": [
    "Hub 类型检查、2639 项 Hub 测试和 70 项迁移检查通过。生产一致性副本在私有网络中完成升级、重开、旧程序兼容读取和原快照恢复。首次推送选项写回差异已定位，去除演练环境覆盖后配置逐字节一致。",
    "14:24 正式切换，停写 19.28 秒。原 27 张业务表无行差异，1192 条会话及 39806 条消息的内容、设备与 MFA 验证通过。原设备自动重连，已有认证继续有效，34 项公网资源符合原版本。"
  ]
}
```

```json
{
  "control_topics": [
    "decisions",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "本地 pr 收录 e2441740 的 Hub 独立迁移、Mac 工作区预检和升级保护，以及 73ba6234 的手机问答修复。ChatGPT 41015 与 40556 分别核对版本组合，保留线程归属与进程链检查。PWA 单条异步问题的开合不再依赖答题资格，命令和文件审批边界保持。",
  "status": "completed",
  "task_id": "2026-12-16-pr-mobile-card-41015",
  "unresolved": [
    "真实手机选择后的原生回执需用户验证。未来新桌面应用版本仍需单独核对。生产切换和回退证据在本机 HAPI 迭代记录中，此次不推送或发布 GitHub。"
  ],
  "validation": [
    "逐项验证旧版手机问答与控制权功能提交在历史中，已部署的 Hub、Mac 及卡片三个补丁均能在整合树反向校验。四个模块类型检查通过，CLI 6456、Hub 2639、Web 5339、Shared 649、Relay 118 项通过，共 46 项跳过及 1 项预期失败。",
    "额外验证 16 项 Runner 集成、193 项桌面问答含隔离双进程、63 项网页用例、70 项数据库检查及历史 DDL。文档构建与模拟发布流程通过。当前线程仅检查唤醒资格，未代用户发送答案。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "手机 PWA 精简会话项目名，显示实际或已匹配模型的推理档位，支持普通、计划与 Goal 直接选择。Goal 首次发送复用 /goal，保留后续跟进。在线状态预载设备 CLI 额度并显示双环，统一变更、目录、搜索、文件与差异的玻璃提示和重试。仅在 codex/hapi-pwa-session-info 与本机隔离预览验证。",
  "status": "completed",
  "task_id": "2026-12-16-pwa-session-info",
  "unresolved": [
    "未推送或部署。真实 iPhone、订阅额度响应速度及真实目标执行待独立验证。"
  ],
  "validation": [
    "Web 类型检查与构建通过，5350 项通过，1 项原有预期失败。Chrome 和 WebKit 桌面协作问答及浮层回归共 60 项通过。",
    "分支构建在两种浏览器、四档手机宽度与深浅主题共 16 组检查通过。本机模拟 Runner 验证了目标发送与普通跟进、档位和模式切换、文件及目录重试，原 70 条会话与 495 条消息均保留。"
  ]
}
```

```json
{
  "control_topics": [
    "architecture",
    "capabilities",
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "Mac Runner 只读采样已授权桌面会话的轮次状态，变化时主动上报。Hub 按账号、设备、目录和会话隔离内存状态。手机 Web/PWA 列表可直接查看运行中标识、折叠计数并按工作中筛选，保留原有控制权限。",
  "status": "completed",
  "task_id": "2026-12-16-codex-desktop-activity",
  "unresolved": [
    "未推送、发布或部署，待正式环境及手机真机验收。短任务或原生时间连续 15 分钟未更新的任务可能无标识。"
  ],
  "validation": [
    "全仓类型检查和 Web 构建通过。原目录一项 macOS 重执行测试报入口缺失，同源码隔离副本全仓 15221 项通过、46 项跳过、1 项原有预期失败。Runner 集成 16 项通过、10 项跳过。",
    "Chrome 和 WebKit 手机视图用模拟轮次验证列表自动更新、结束清除和刷新恢复，未打开会话。实测单个真实轮次查询中位耗时 0.142 毫秒。",
    "本地 pr 收录前复跑 178 项相关测试及全仓类型检查，全部通过。"
  ]
}
```

```json
{
  "control_topics": [
    "interface",
    "verification"
  ],
  "recorded_on": "2026-12-16",
  "result": "手机 PWA 的 HAPI 与 Mac 控制会话统一显示本轮 Token、模式和模型强度。保留原有菜单与只读边界，新增玻璃面板、分档滑杆、快速模式和独立持续模式。去掉两处下拉箭头，优化闪电、无限符号及粒子动画。Runner 从校验过的原生记录增量提取轮次用量。",
  "status": "completed",
  "task_id": "2026-12-16-mobile-codex-model-usage",
  "unresolved": [
    "实体手机和正式账号持续模式操作待验。正式环境与三平台的发布状态单独记录。"
  ],
  "validation": [
    "17 个原生完成轮次统计与逐响应复算一致。隔离副本全仓 15229 项通过、46 项跳过，另有 1 项原有预期失败。CLI 集成 16 项通过。",
    "全仓类型检查、Web 构建、743 项组件测试和 66 项移动浏览器回归通过。计时调整后复跑 14 项相关交互，Chrome 和 WebKit 各记录 269 帧，两个计时显示一致。",
    "确认手机弹窗字号、附件面板与输入框等宽及滑杆主题色。逐帧核验闪电和持续模式反复切换时的亮度与位置稳定。"
  ]
}
```