# WORKLOG

<!-- init-pro:compact-worklog schema=1 -->

Entries are maintained by `worklogctl.py`; read-only and no-op tasks are not logged.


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

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "放大 Inkite 主屏幕图标，保留自适应图标的安全边距。为安装清单和 Apple 触控图标生成按内容命名的 PNG，补齐两个默认 Apple 地址。",
  "status": "completed",
  "task_id": "2026-12-13-inkite-pwa-icon-refresh",
  "unresolved": [
    "已安装的 iPhone 主屏幕图标更新仍需真机确认。"
  ],
  "validation": [
    "Web 和 Vite 配置类型检查通过，PWA 更新及标题相关测试 17 项通过。",
    "生产构建核对 9 个清单图标和 Apple 图标的尺寸、内容摘要、旧 URL 与离线预缓存，安装入口和范围保持不变。",
    "自适应图标在 192 和 512 两种尺寸的翼尖均在圆形安全区以内。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "最近会话、主机分组、项目列表、主机筛选和会话标题使用主机目录的在线状态，绿实点表示在线，灰空心点表示离线。未知主机不显示状态，读屏仍可获取说明。",
  "status": "completed",
  "task_id": "2026-12-13-inkite-session-host-presence",
  "unresolved": [],
  "validation": [
    "Web 类型检查、生产构建、22 个文件的 445 项单元测试和 12 项 Chrome、WebKit 浏览器回归通过。",
    "本地预览模拟主机断线与重连，核对已停止会话、主机折叠、320 像素长名称、桌面主机筛选和聊天标题。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "会话搜索面板按可见视口确定高度，切换显示、主机和排序时固定标签与首排选项的位置。长列表在面板内滚动，更多筛选保留展开动画。",
  "status": "completed",
  "task_id": "2026-12-13-stable-session-filter-height",
  "unresolved": [],
  "validation": [
    "Web 类型检查与生产构建通过，Chrome、WebKit 共 22 项相关浏览器回归通过。",
    "在 393 像素宽的两台主机场景复现标签原先下移 50 像素。修复后在 320 和 393 像素宽的预览中，用初始坐标连续点选均无偏移。",
    "模拟短视口、零匹配和减少动态效果，复测切换主机以及清空和重新筛选。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "底部四个入口共用随当前主题变化的半透明选中胶囊。深色模式下加深选中区域，图标和文字使用主题色，保留玻璃滑动效果。",
  "status": "completed",
  "task_id": "2026-12-13-inkite-dock-selection",
  "unresolved": [],
  "validation": [
    "Web 类型检查和生产构建通过。Chrome 与 WebKit 共 30 项相关回归通过，覆盖窄屏、快速切换、减少动态效果和无 WebGL 场景。",
    "本地预览检查四个入口的选中位置，以及深色、浅色、OLED 和高对比度下的显示。"
  ]
}
```

```json
{
  "control_topics": [
    "verification"
  ],
  "recorded_on": "2026-12-13",
  "result": "会话筛选、创建项目、设置、会话文件、定时发送和终端的分段单选按钮与底栏共用选中胶囊的颜色、阴影和内边距。保留原生单选框与标签键盘操作，限制动画画布引起的横向滚动。",
  "status": "completed",
  "task_id": "2026-12-13-inkite-glass-segment-selection",
  "unresolved": [],
  "validation": [
    "Web 类型检查、生产构建及 59 个文件的 770 项单元测试通过。Chrome 与 WebKit 的 36 项相关浏览器回归通过。",
    "本地预览按深色、浅色、OLED、Nord 检查 80 个选中位置及配色，覆盖 320 像素窄屏和 125% 字号。复测快速连点、高对比度、减少动态效果和筛选面板横向滚动。"
  ]
}
```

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
