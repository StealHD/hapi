# WORKLOG

<!-- init-pro:compact-worklog schema=1 -->

Entries are maintained by `worklogctl.py`; read-only and no-op tasks are not logged.

```json
{
  "control_topics": [
    "architecture",
    "capabilities",
    "context",
    "decisions",
    "instructions",
    "interface",
    "phase",
    "verification"
  ],
  "recorded_on": "2026-12-08",
  "result": "为 GitHub HAPI Fork 建立长期开发入口，按当前源码接入已有架构、客户端协议、Runner 能力和 Fork 维护说明，旧本地开发入口转向本仓库。",
  "status": "completed",
  "task_id": "2026-12-08-hapi-init-pro",
  "unresolved": [],
  "validation": [
    "按源码 0e6cd045、根目录和工作区 package.json 核对 17 个 Bun 脚本和 2 个定向测试路径。",
    "使用锁定的 Bun 1.4.4 构建 VitePress 文档站，核对客户端协议页面的链接与锚点。",
    "验证 87 处本地文档链接和 9 个锚点。旧入口的 7 份历史文件与 9 份本地 HAPI 资料通过内容核对。",
    "init-pro 结构和变更检查通过，5 类源码或配置改动均定位到预期文档。",
    "在 custom 基线 c183dc61 核对 75 处仓库内链接、9 个锚点、17 个 Bun 脚本和 2 个定向测试路径。Bun 1.4.4 文档构建与 init-pro 结构检查通过。"
  ]
}
```

```json
{
  "control_topics": [
    "decisions",
    "instructions",
    "phase",
    "verification"
  ],
  "recorded_on": "2026-12-09",
  "result": "本地 HAPI 主工作目录使用 pr 分支并跟踪 origin/pr。将 custom 的 init-pro 配置和开发文档接入 pr，按该分支的桌面索引、成员客户端和设备视图更新开发入口。",
  "status": "completed",
  "task_id": "2026-12-09-hapi-local-pr",
  "unresolved": [],
  "validation": [
    "对照 pr 源码 44e58f07 和 custom 文档提交 05bdab61 核对合入范围，涉及 8 个配置及文档文件。",
    "Bun 1.4.4 构建 VitePress 成功。Hub 桌面索引 5 个测试、Web 设备筛选 25 个测试通过。",
    "核对 81 处仓库内链接、9 个锚点、17 个 Bun 脚本和 8 个主题的源码路径。init-pro 结构检查通过。"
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
  "recorded_on": "2026-12-09",
  "result": "修复手机会话设置、中止和清空对话的回执。Codex 桌面会话在用户点选设置时接手原线程，校验实际权限并保留待发草稿。Web、iOS 和 Android 展示可用操作与失败原因。",
  "status": "completed",
  "task_id": "2026-12-09-hapi-mobile-session-controls",
  "unresolved": [
    "本机缺少完整 iOS 和 Android 测试工具链，原生设备验收待运行。"
  ],
  "validation": [
    "仓库类型检查、19 项真实 Codex 集成测试及手机尺寸 WebKit 验收通过。WebKit 验证了快速档双向切换、模型空目录、权限重新确认和失败保留草稿。",
    "Hub 全量 2497 项、Shared 全量 648 项、Relay 全量 118 项通过。Web 全量 5228 项通过，存储键登记用例在基线复现失败。CLI 全量有一项 macOS 上的 Linux 平台用例失败和一项并发超时，并发用例单独复跑通过。",
    "iOS HapiClient 模块构建通过。"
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
  "recorded_on": "2026-12-09",
  "result": "手机 Web/PWA 在 Mac 持有 Codex 会话写锁时将待回复和审批设为只读，重新检查原请求后再启用操作。项目行和全局新建入口可直接创建 Codex 会话，历史启动错误收起到诊断详情。",
  "status": "completed",
  "task_id": "2026-12-09-hapi-mobile-approval-quick-project",
  "unresolved": [
    "CLI 全量在基线复现 Cursor 通知规则和 OpenCode Linux 监听器用例失败。Web 全量在基线复现存储键登记用例失败。"
  ],
  "validation": [
    "仓库类型检查、Hub 全量 2506 项、Shared 和 Relay 全量通过。",
    "Codex Runner 定向与本机 app-server 集成共 147 项通过，覆盖独占冲突、共享后台回复和释放后重新检查。",
    "最终 Web 定向 182 项通过。手机尺寸触屏 WebKit 使用模拟 Hub 验证只读审批、重新检查及两个项目会话快捷入口。"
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
  "recorded_on": "2026-12-09",
  "result": "手机 Web/PWA 用右下角主按钮切换发送和中止，有草稿时可在会话菜单中止。Runner 核实当前回合和 Codex 写锁后执行中止。手机项目行距压缩并移除自动原生 App 推广弹层。",
  "status": "completed",
  "task_id": "2026-12-09-hapi-mobile-composer-controls",
  "unresolved": [
    "CLI 全量的 4 项 Cursor 通知规则与 OpenCode Linux 监听器失败及 Web 全量的 1 项设置存储键失败，均在 6a6fb9c9 基线复现。"
  ],
  "validation": [
    "Bun 1.4.4 类型检查、Web 构建和协议样本生成通过。CLI Codex 定向 118 项，Hub 全量 2507 项，Shared 全量 648 项和 Relay 全量 118 项通过。",
    "iPhone 尺寸触屏 WebKit 联调实际 Codex 和隔离的 Hub、Runner。验证连续两轮、原生中断记录、独立写入者冲突、释放后重试、草稿保留及切回桌面工具栏。",
    "在 393 CSS px 视口量出项目行中心距 44 px 和快捷创建热区 44 × 44 px，验证旧推广状态下无弹层及关于页的商店链接。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-09",
  "result": "将 Web 会话的 Codex 桌面协作状态移到标题栏下方，修复状态提示落入手机顶部安全区、标题下移的问题。",
  "status": "completed",
  "task_id": "2026-12-09-hapi-chat-top-safe-area",
  "unresolved": [],
  "validation": [
    "在 393 CSS px 宽的触屏 WebKit 中，对照 3e341e07 和修复构建，分别验证 0 px 和 59 px 顶部安全区。五种协作状态均显示在标题下方，标题上移约 24 px 并与普通会话对齐。",
    "Bun 1.4.4 的 Web 类型检查、构建及会话和标题栏相关的 131 项测试通过。"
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
  "recorded_on": "2026-12-09",
  "result": "Windows 成员 Runner 自动使用已同步的 Codex 正式项目根目录和手动根目录，浏览、路径检查和启动共用同一授权。手机快捷创建页将浏览目录和创建项目放到标题栏，支持选择一个项目的多个目录。",
  "status": "completed",
  "task_id": "2026-12-09-hapi-windows-project-access",
  "unresolved": [
    "Windows 真机和手机真机尚待验收。",
    "CLI 全量 4 项和 Web 全量 1 项失败在 d2dae931 基线复现。首轮 CLI macOS 进程用例超时及 Web Shiki 用例失败均在定向复跑中通过。"
  ],
  "validation": [
    "在隔离的 macOS Hub 和 Runner 中模拟 Windows 项目清单，从 393 × 852 触屏 WebKit 在 StealGM 测试项目行启动真实 Codex 会话，并用操作系统进程信息核对实际工作目录。验证顶栏图标在列表滚动后可操作，浏览和完整创建表单均可打开。",
    "同一个 Runner 验证了多个根、在线撤销、重叠根保留、读取失败退回手动范围、恢复以及关闭同步。验证浏览器自动更新，撤销范围后入口禁用。",
    "Bun 1.4.4 全仓类型检查、Web 构建、Windows x64 成员客户端交叉构建、协议样本一致性通过。最终 CLI 定向 94 项、Web 定向 119 项通过。Hub 2508 项、Shared 648 项和 Relay 118 项通过。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-10",
  "result": "底部操作栏只在手机尺寸的独立 PWA 会话列表启用。列表在不透明的顶部安全区下方滚动，使用可视视口定位底栏。Mac LaunchAgent 提供固定 Wi-Fi 演示预览。",
  "status": "completed",
  "task_id": "2026-12-10-hapi-mobile-pwa-session-dock",
  "unresolved": [
    "iPhone 主屏幕应用的系统状态栏和真机软键盘效果待验收。"
  ],
  "validation": [
    "Bun 1.4.4 的 Web 类型检查和生产构建通过，331 个相关单元测试通过。",
    "Chromium 和 WebKit 共 22 项浏览器测试通过，覆盖普通网页顶栏、PWA 底栏、手机尺寸、模拟软键盘和安全区。",
    "固定局域网地址在预览服务重启后继续返回同一构建。从预览验证顶部工具栏、PWA 搜索和最后一项；模拟的安全区内侧底部留白为 8 CSS px。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-10",
  "result": "手机 PWA 底栏直接打开创建项目表单。筛选面板横向排列显示、主机和排序，最多占可视视口的 35%，列表实时更新。固定 Wi-Fi 预览提供三台在线和一台离线的模拟主机。",
  "status": "completed",
  "task_id": "2026-12-10-hapi-pwa-project-and-live-filters",
  "unresolved": [
    "iPhone 主屏幕 PWA 真机尚待验收。"
  ],
  "validation": [
    "Web 类型检查和构建通过。584 项定向测试以及 Chromium、WebKit 共 38 项浏览器测试通过，覆盖 320px 和 393px 的操作、组合筛选、日期、排序以及普通网页顶栏。",
    "固定预览构建 808ea6943c8826f9 已通过浏览器验收。核对了四台模拟主机、跨主机同名项目、草稿筛选、两种时间排序，以及从底栏和项目行启动会话后返回的 Windows 主机及目录。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-10",
  "result": "手机 PWA 底栏增加统一的「搜索与筛选」入口。搜索框和筛选条件在同一个面板即时作用于列表，收起后保留查询和筛选。",
  "status": "completed",
  "task_id": "2026-12-10-hapi-pwa-search-and-filter-entry",
  "unresolved": [
    "iPhone 主屏幕 PWA 真机软键盘待验收。"
  ],
  "validation": [
    "Web 类型检查和构建通过。363 项定向测试以及 Chromium、WebKit 共 38 项浏览器测试通过，覆盖 320px 与 393px、软键盘模拟、条件保留和普通网页顶栏。",
    "固定预览构建 f49c84829dbe683d 已通过浏览器验收。从同一个面板用 HAPI 关键词、Windows 主机和工作中条件筛选，匹配数由 5 变为 4，再变为 1。"
  ]
}
```

```json
{
  "control_topics": ["verification"],
  "recorded_on": "2026-12-10",
  "result": "手机独立 PWA 会话列表将首行移出状态栏模糊区域，只预留一次底部安全区，并在回到前台时重新测量键盘与底栏的位置。",
  "status": "completed",
  "task_id": "2026-12-10-hapi-pwa-viewport-edges",
  "unresolved": ["iPhone 主屏幕 PWA 的系统合成效果待真机确认。"],
  "validation": [
    "Web 类型检查和 320 项会话列表相关测试通过。",
    "Chromium 和 WebKit 共 28 项浏览器测试通过，覆盖偏短的冷启动视口、键盘弹出及收起、没有 resize 事件的前台恢复、滚动及普通网页。"
  ]
}
```

```json
{
  "control_topics": ["verification"],
  "recorded_on": "2026-12-10",
  "result": "手机 PWA 在列表空白处轻点即可收起搜索与筛选。搜索范围、筛选类别和更多选项加入短过渡，搜索和筛选即时生效。",
  "status": "completed",
  "task_id": "2026-12-10-hapi-pwa-search-panel-interactions",
  "unresolved": [],
  "validation": [
    "Web 类型检查、生产构建、320 项会话列表测试和 Chromium、WebKit 共 26 项浏览器测试通过。",
    "固定 Wi-Fi 预览 0a566138e981bfbe 验证了空白轻点、搜索条件保留和分组切换动效。",
    "2026-12-11 用包含上下安全区和前台恢复修复的生产构建复测，Web 类型检查、320 项相关测试和 Chromium、WebKit 共 28 项回归通过。触屏验收确认点空白收起后保留搜索条件，分组切换过渡为 180 ms，减少动态效果时为 0 ms。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-11",
  "result": "手机 PWA 的搜索面板开关与会话列表分别更新，筛选按钮先反馈选择，上方页面留白支持轻点收起。从浏览返回时先显示底栏，再恢复已筛选的列表和滚动位置。",
  "status": "completed",
  "task_id": "2026-12-11-hapi-pwa-dock-responsiveness",
  "unresolved": [
    "iPhone 主屏幕 PWA 的触控体验待真机确认。"
  ],
  "validation": [
    "Web 生产构建、类型检查和 324 项相关测试通过。",
    "Chromium 和 WebKit 共 30 项回归通过。新增 1140 条模拟会话的用例验证先反馈筛选、浏览返回后保留选择和滚动、轻点上方留白收起。旧 1.2.4 构建在两种浏览器均复现顶部留白点击无效。",
    "回放 1136 条会话并降低浏览器 CPU 速度，验证筛选反馈、浏览返回和连续点击。",
    "固定 Wi-Fi 预览更新到 b1097824334df122，按浏览返回流程验证筛选保留和顶部留白收起。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-11",
  "result": "手机 PWA 折叠项目共用一个会话预览面板，视口和滚动条测量合并到下一动画帧，减少从创建项目、浏览和设置返回时的列表布局开销。",
  "status": "completed",
  "task_id": "2026-12-11-hapi-pwa-list-return-rendering",
  "unresolved": [
    "iPhone 真机的返回接续操作待用户验收。"
  ],
  "validation": [
    "生产构建、Web 类型检查与 327 项定向测试通过。",
    "Chromium 和 WebKit 共 30 项回归通过，覆盖先打开搜索与筛选再从三个入口返回、保留筛选和滚动位置、点顶部留白收起。此前 VPS 构建在两种浏览器均未通过折叠预览数量的回归断言。",
    "以 1137 条会话在同一手机尺寸降速环境对照复测，默认返回稳定后的列表页面元素从 1056 降到 598，归档预览的返回恢复耗时下降。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-11",
  "result": "手机 PWA 经由创建项目、浏览或设置往返时保留同一份实时会话列表、搜索词和滚动位置。切换页面时关闭搜索面板，项目创建页复用已有列表订阅。",
  "status": "completed",
  "task_id": "2026-12-11-hapi-pwa-retain-list-across-dock-pages",
  "unresolved": [
    "用户 iPhone 主屏幕 PWA 的实际触感待真机验收。"
  ],
  "validation": [
    "生产 Web 构建、类型检查和 Chromium、WebKit 的 38 项底栏端到端用例通过。覆盖页面返回、浏览器后退、缓存过期、重新打开面板、停留期间收到会话删除事件及直接打开设置。",
    "用 1138 条会话回放三个入口。原 VPS 版本在六项保留筛选结果的浏览器检查中全部失败，修复后原列表行可直接交互。",
    "Web 全量检查中设置导出的本地存储键分类有一项失败。用原 VPS 版本单独复测也缺少 hapi-device-sections 分类。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-11",
  "result": "手机 PWA 从打开的搜索面板进入创建项目、浏览或设置时，先绘制收起面板的列表，再写入浏览历史。原生右滑返回可直接接续操作，连续点两个目标只进入第一个。",
  "status": "completed",
  "task_id": "2026-12-11-hapi-pwa-back-swipe-snapshot",
  "unresolved": [
    "实际 iPhone 主屏幕 PWA 的手势手感待真机复测。"
  ],
  "validation": [
    "Web 生产构建、类型检查、326 项定向单测和 Chromium、WebKit 共 46 项底栏端到端测试通过。旧 d001b6f6 在三个入口、两种浏览器的六项离开时绘制顺序断言均失败。",
    "以手机尺寸在 Mac 系统 WKWebView 触发原生返回手势。旧 VPS 的三个入口各两次，松手到移除历史截图为 3015–3033 毫秒。候选构建在三个入口各三次为 15–33 毫秒，首次点击均能重新打开搜索。",
    "从 d001b6f6 的已安装 PWA 经重新加载更新，验证筛选保留及点击上方留白收起。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "Web 和 PWA 采用 Liquid Glass 深浅色和浮动导航，最近会话支持按主机、项目原地展开。创建表单支持透过悬浮操作栏滚动，目录选择按来源和主机恢复草稿。纠正切换 Hub 时的地址同步，创建完成只在原页面自动打开会话。",
  "status": "completed",
  "task_id": "2026-12-13-hapi-web-liquid-glass-workspace",
  "unresolved": [
    "WebKit 的纯文本技能补全与部分后台置顶时的 2px 偏移在原版同样复现。iPhone 主屏幕 PWA 的触控手感待真机验收。"
  ],
  "validation": [
    "冻结锁文件安装、四个包的类型检查及 Web 正式构建通过。Web 单测 5277 项通过，另有 1 项已标记的预期失败。",
    "Chrome 和 WebKit 验证切换 Hub、登录恢复、创建草稿隔离、延迟创建、活动视图和键盘布局。旧安装更新到新版后保留自选主题。",
    "已验证隔离 Hub 加载正式资源以及预缓存完整性。通过发布脚本的保护逻辑测试和 31 项客户端相关测试。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "PWA 浏览页从当前按钮展开主机和根目录菜单，空间不足时向上展开。会话发送框按底部安全区留白，键盘弹出后保留 12px。",
  "status": "completed",
  "task_id": "2026-12-13-pwa-workspace-picker-composer-inset",
  "unresolved": [
    "iPhone 主屏幕的实际触控和键盘手感待真机确认。"
  ],
  "validation": [
    "Web 类型检查与生产构建通过，363 项定向单测通过。",
    "Chrome 和 WebKit 共 36 项界面用例通过。验证 320px 大字号、旋转、菜单选择与关闭、创建表单选项，以及键盘弹出和收起时的发送框间距。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "PWA 的会话输入框悬浮在滚动消息上方，底部空白处可滑动消息。输入框随草稿、附件和安全区变化自动留出空间，已读判断和定位使用可阅读区域。",
  "status": "completed",
  "task_id": "2026-12-13-hapi-pwa-floating-composer",
  "unresolved": [
    "WebKit 上从设置页返回列表时偶发 20px 滚动偏差，在本次变更前也可复现。iPhone 真机手感待验收。"
  ],
  "validation": [
    "Web 类型检查和 370 项相关单测通过。",
    "Chrome 和 WebKit 在模拟移动设备上两轮验证发送框安全间距、消息从玻璃层后滚过、输入多行后末行可见及顶栏折射。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "Web 和 PWA 使用 Inkite 品牌。主屏幕、浏览器标签页和最近会话使用飞翼图形，登录页、桌面会话空白区和关于页显示完整字标。四种界面语言同步更新，保留 HAPI 上游项目和原生客户端标识。",
  "status": "completed",
  "task_id": "2026-12-13-inkite-web-brand",
  "unresolved": [
    "已安装的 iPhone 主屏幕图标更新效果待真机确认。"
  ],
  "validation": [
    "Web 正式构建和类型检查通过。全量单测 5279 项通过，另有 1 项已有的预期失败。",
    "Chrome 和 WebKit 的 24 项界面测试通过，已核对深浅色标志、会话标题、九个 PWA 图标声明及 Apple 触控图标。"
  ]
}
```
