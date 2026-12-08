# HAPI Fork 开发指南

## 当前开发基线

本仓库维护 GitHub 上的 `StealHD/hapi`，`upstream` 指向 `tiann/hapi`。`custom` 集成个人改动和上游稳定版本，`main` 跟踪上游主线。分支合入、打包和草稿发布由 [Fork 维护说明](FORK.md) 和[实际工作流](.github/workflows/stealhd.yml)说明。

`custom` 的源码基线 `c183dc61` 支持连接 Mac 桌面已加载的 Codex 会话。开发提交 `0e6cd045` 另外实现了桌面历史索引和项目排序。判断所用分支是否已合入这项扩展，可运行 `git branch -a --contains 0e6cd045`。[桌面同步开发提交](https://github.com/StealHD/hapi/commit/0e6cd045ff8b252b1f3924eb5cfbd1536195b4e8)

| 开发范围 | 实现位置与核对方法 |
| --- | --- |
| CLI、Runner、Hub、Web | 核心通路由 Runner 启动本机 CLI 会话，通过 Socket.IO 接入 Hub。Hub 将会话和消息存入 SQLite，Web 和原生客户端通过 REST 与 SSE 收发数据。终端另有独立的 Socket.IO 通道。[架构](docs/guide/how-it-works.md) · [CLI](cli/README.md) · [Hub](hub/README.md) · [Web](web/README.md) |
| Mac 桌面桥接 | 在 `custom` 上，桌面同步需要单独启用。排查手机看不到会话时，先核对桌面后端是否已加载该用户会话，再看桥接是否附着成功。[桌面命令](cli/src/commands/codexDesktop.ts) · [桌面同步](cli/src/codex/shared/desktopSync.ts) · [桌面会话指南](docs/guide/codex-shared-sessions.md) |
| 开发分支的项目归属 | 在 `0e6cd045` 中，Hub 通过 Runner 索引桌面会话。已登记项目优先按 ID 匹配，缺少项目 ID 的旧会话按登记根目录精确匹配。自动 Codex worktree 单独排除。[该版本的 Hub 索引](https://github.com/StealHD/hapi/blob/0e6cd045ff8b252b1f3924eb5cfbd1536195b4e8/hub/src/sync/desktopIndex.ts) · [该版本的项目匹配](https://github.com/StealHD/hapi/blob/0e6cd045ff8b252b1f3924eb5cfbd1536195b4e8/shared/src/codexProjects.ts) |
| 原生客户端与推送 | iOS、Android 共用 Hub 客户端协议，聊天解析用 Web 生成的固定样本核对。可选的原生推送使用独立 Relay。[客户端协议](docs/api/client-contract/index.md) · [协议样本](shared/fixtures/README.md) · [推送 Relay](relay/README.md) |

## 从仓库根目录验证

新电脑用 `git clone https://github.com/StealHD/hapi.git` 取得个人 Fork，再进入 `hapi/`。根 [package.json](package.json) 锁定 Bun 1.4.4 并定义跨包命令。首次准备依赖用 `bun install --frozen-lockfile`，本地联调 Hub 和 Web 用 `bun run dev`。

| 改动 | 对应命令 |
| --- | --- |
| 开发或产品文档 | `bun run --cwd docs docs:build` 构建 VitePress 站点。根目录的 Markdown 在 GitHub 阅读，另外检查其中的相对链接以及 `git diff --check`。 |
| CLI 或 Runner | `bun run typecheck:cli` 与 `bun run test:cli`。涉及 Runner 端到端协作时加跑 `bun run test:cli:integration`。 |
| Hub | `bun run typecheck:hub` 与 `bun run test:hub`。核对已附着的 Codex 会话标识时可运行 `bun run --cwd hub test ./src/sync/attachedCodex.test.ts`。 |
| Web | `bun run typecheck:web` 与 `bun run test:web`。仅核对列表排序时可运行 `bun run --cwd web test src/components/SessionList.order.test.tsx`。 |
| Shared、Relay 或跨包协议 | 单包测试为 `bun run test:shared`、`bun run test:relay`，Relay 另有 `bun run typecheck:relay`。跨包改动用 `bun typecheck && bun run test`，Shared 的类型由消费它的包一起检查。 |
| 原生协议样本 | 生成器或输入变动时运行 `bun run gen:fixtures`，再用 `git diff -- shared/fixtures` 检查预期变化。原生验收使用 [iOS 检查](ios/README.md)与 [Android 检查](android/README.md)。 |
| Fork 更新与发布脚本 | `bash .github/stealhd/test-update.sh` 在临时仓库验证升级流程。适用范围见 [Fork 维护说明](FORK.md)。 |

## 维护开发记录

[AGENTS.md](AGENTS.md) 是协作入口，[project-controls.json](project-controls.json) 指定现状、架构、接口、Runner 能力和 Fork 决策各自的维护位置。[WORKLOG.md](WORKLOG.md) 每项持久改动记录一次结果，区分本地验证、分支合入和实际部署。

安装 `init-pro` 后，在 HAPI 根目录运行以下命令，可找出当前改动涉及的文档并检查结构。

```sh
INIT_PRO_HOME="${CODEX_HOME:-$HOME/.codex}/skills/init-pro"
python3 "$INIT_PRO_HOME/scripts/controlctl.py" context --project-root . --base HEAD
python3 "$INIT_PRO_HOME/scripts/controlctl.py" check --project-root .
```
