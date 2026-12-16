# HAPI Fork 开发指南

## 当前开发基线

本地日常开发使用 `pr` 分支，跟踪 `StealHD/hapi` 的 `origin/pr`。`custom` 是默认分支，集成选定的个人改动和上游稳定版本。`main` 跟踪 `tiann/hapi` 主线。[分支维护说明](FORK.md)

以下入口按 `pr` 的源码提交 `44e58f07` 核对。成员客户端也在这条分支集成，推送 `client-vX.Y.Z` 标签会触发三端安装包的发布流程。[成员客户端发布工作流](.github/workflows/client-release.yml)

| 开发范围 | 实现位置与核对方法 |
| --- | --- |
| CLI、Runner、Hub、Web | 核心通路由 Runner 启动本机 CLI 会话，通过 Socket.IO 接入 Hub。Hub 将会话和消息存入 SQLite，Web 和原生客户端通过 REST 与 SSE 收发数据。终端另有独立的 Socket.IO 通道。[架构](docs/guide/how-it-works.md) · [CLI](cli/README.md) · [Hub](hub/README.md) · [Web](web/README.md) |
| Mac 桌面会话 | 启用桌面协作后，Runner 通告 `CodexDesktop` 能力。Hub 从 Runner 取得会话索引。有项目 ID 的会话按 ID 匹配，缺少 ID 的旧会话按已登记的项目根目录匹配。[Runner 能力通告](cli/src/agent/sessionFactory.ts) · [Hub 索引](hub/src/sync/desktopIndex.ts) · [项目匹配](shared/src/codexProjects.ts) |
| 成员设备的项目同步 | 成员在本机确认 Codex 数据目录后，Runner 按需读取项目和会话历史。排查网页上缺少项目时，先核对所选设备及其项目同步设置。[本机设置](cli/src/member/projectPreferences.ts) · [项目读取](cli/src/member/projectReader.ts) · [网页设备列表](web/src/components/DeviceProjectList.tsx) |
| 原生客户端与推送 | iOS、Android 共用 Hub 客户端协议，聊天解析用 Web 生成的固定样本核对。可选的原生推送使用独立 Relay。[客户端协议](docs/api/client-contract/index.md) · [协议样本](shared/fixtures/README.md) · [推送 Relay](relay/README.md) |

## 从仓库根目录验证

新电脑用 `git clone --branch pr https://github.com/StealHD/hapi.git` 取得开发分支，再进入 `hapi/`。在已有仓库用 `git status -sb` 核对当前分支及其跟踪分支。根目录的 [package.json](package.json) 锁定 Bun 1.4.4 并定义跨包命令。首次准备依赖用 `bun install --frozen-lockfile`，本地联调 Hub 和 Web 用 `bun run dev`。

| 改动 | 对应命令 |
| --- | --- |
| 开发或产品文档 | `bun run --cwd docs docs:build` 构建 VitePress 站点。根目录的 Markdown 在 GitHub 阅读，另外检查其中的相对链接以及 `git diff --check`。 |
| CLI 或 Runner | `bun run typecheck:cli` 与 `bun run test:cli`。涉及 Runner 端到端协作时加跑 `bun run test:cli:integration`。 |
| Hub | `bun run typecheck:hub` 与 `bun run test:hub`。核对桌面索引时可运行 `bun run --cwd hub test ./src/sync/desktopIndex.test.ts`。 |
| Web | `bun run typecheck:web` 与 `bun run test:web`。核对会话列表的设备筛选时可运行 `bun run --cwd web test src/components/SessionList.machine-filter.test.tsx`。 |
| Shared、Relay 或跨包协议 | 单包测试为 `bun run test:shared`、`bun run test:relay`，Relay 另有 `bun run typecheck:relay`。跨包改动用 `bun typecheck && bun run test`，Shared 的类型由消费它的包一起检查。 |
| 原生协议样本 | 生成器或输入变动时运行 `bun run gen:fixtures`，再用 `git diff -- shared/fixtures` 检查预期变化。原生验收使用 [iOS 检查](ios/README.md)与 [Android 检查](android/README.md)。 |
| Fork 更新与发布脚本 | `bash .github/stealhd/test-update.sh` 在临时仓库验证升级流程。适用范围见 [Fork 维护说明](FORK.md)。 |

## 跨版本验收

- Hub 迁移在完整 Git 检出中运行 `bash .github/stealhd/check-schema.sh`。新增扩展只追加自研脚本和摘要。候选测试、历史样本来源和隔离恢复见 [Fork 数据库维护](FORK.md#hub-数据库怎样跟进官方)。
- 升级前按[设备实际安装的提交判断范围](FORK.md#先判断设备是否需要更新)。Mac 的普通客户端先在安装路径[验证工作区权限](cli/scripts/mac-permissions/README.md)，激活前需检查所有原工作区。所有测试都使用独立的 Hub、配置与测试项目。

## 维护开发记录

[AGENTS.md](AGENTS.md) 是协作入口，[project-controls.json](project-controls.json) 指定现状、架构、接口、Runner 能力和 Fork 决策各自的维护位置。[WORKLOG.md](WORKLOG.md) 每项持久改动记录一次结果，区分本地验证、分支合入和实际部署。

安装 `init-pro` 后，在 HAPI 根目录运行以下命令，可找出当前改动涉及的文档并检查结构。

```sh
INIT_PRO_HOME="${CODEX_HOME:-$HOME/.codex}/skills/init-pro"
python3 "$INIT_PRO_HOME/scripts/controlctl.py" context --project-root . --base HEAD
python3 "$INIT_PRO_HOME/scripts/controlctl.py" check --project-root .
```
