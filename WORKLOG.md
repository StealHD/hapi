# WORKLOG

<!-- init-pro:compact-worklog schema=1 -->

Entries are maintained by `worklogctl.py`; read-only and no-op tasks are not logged.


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
