# HAPI 个人版维护说明

这是 [tiann/hapi](https://github.com/tiann/hapi) 的公开 Fork。默认分支 `custom` 从官方稳定版 v0.37.3 起步，保留上游源码与许可证。

## 成员客户端下载和更新

成员首次安装时，私下向管理员获取 HTTPS Hub 地址和个人 Key。打开 [最新版](https://github.com/StealHD/hapi/releases/latest) 核对 `client-v` 版本，下载对应 ZIP 和 [SHA256SUMS](https://github.com/StealHD/hapi/releases/latest/download/SHA256SUMS)。下面的固定链接在首次正式发布后生效。

| 系统 | 最新客户端 |
| --- | --- |
| Windows x64 | [HAPI-Windows-x64.zip](https://github.com/StealHD/hapi/releases/latest/download/HAPI-Windows-x64.zip) |
| macOS Apple Silicon | [HAPI-Mac-Apple-Silicon.zip](https://github.com/StealHD/hapi/releases/latest/download/HAPI-Mac-Apple-Silicon.zip) |
| Linux x86-64 | [HAPI-Linux-x86_64.zip](https://github.com/StealHD/hapi/releases/latest/download/HAPI-Linux-x86_64.zip) |

按[安装说明](.github/stealhd/client/README.txt)执行，也可以把 [PROMPT.txt](.github/stealhd/client/PROMPT.txt) 发给本机 Codex。仅在自己的交互终端输入个人 Key。旧的 `ae5b6482` 手工包需要在结束会话并停止旧 Runner 后，用相同地址执行一次 `install`，保留原有配置和机器身份。

macOS 和 Linux 用 `~/.local/bin/hapi-senmora update --check` 检查，去掉 `--check` 安装。Windows 使用以下 PowerShell 命令。

```powershell
$Hapi = "$env:LOCALAPPDATA\Programs\HAPI-Senmora\hapi-senmora.cmd"
& $Hapi update --check
& $Hapi update
```

更新由用户主动触发。客户端核对 GitHub Release 中的 SHA-256 和二进制版本，切换版本目录，保留 `~/.hapi-senmora`。有会话或正在启动任务时会退出，空闲后再试。已停止的 Runner 保持停止。运行中的 Runner 会使用原项目目录重连，连接失败时恢复旧版并尝试重启。若恢复失败，检查 `runner status` 后用原来的项目路径启动。程序目录保留旧版，确认无需回退后可以清理非当前版本。

## 管理员发布成员客户端

代码合到本仓库的 `pr` 并完成测试后，推送一个递增的 `client-vX.Y.Z` 标签。以下示例用于首次正式发布，先确认 `pr` 指向预期提交。

```bash
git log -1 --oneline pr
git push origin pr
git tag client-v1.0.0 pr
git push origin refs/tags/client-v1.0.0
```

[客户端发布工作流](.github/workflows/client-release.yml) 检查标签与远端 `pr` 的关系、类型和相关测试，构建三个 ZIP，分别在对应系统验证安装。发布任务核对 GitHub 上传后的文件摘要，全部通过才把草稿设为正式最新版。失败时检查 Actions 和同名草稿，不能覆盖已发布的版本。`custom` 的整合包保持草稿，避免占用客户端的最新版链接。仅更新兼容的 Hub 或网页时无需打客户端标签。工作流不访问 VPS，也不需要个人 Key 或服务器凭据。

在已安装锁定依赖并准备好 `bun run download:tunwg` 的本地工作区，运行 `bun .github/stealhd/client/package.ts client-v0.0.0` 可试打包到 `cli/dist-exe/client/client-v0.0.0`。`bash .github/stealhd/client/test-publish.sh` 用模拟的 GitHub CLI 验证发布、降级拦截和摘要异常，不会上传文件。

## 分支和 PR

| 分支 | 用途 |
| --- | --- |
| `main` | 跟踪上游 main，仅允许自动快进。上游尚未发布的提交留在这里。 |
| `custom` | 默认分支，集成官方稳定版和个人 PR，生成两个平台的整合包草稿。 |
| `pr` | 成员客户端的集成分支。仅推送正式客户端标签时发布三端安装包。 |
| `feature/sync` | 预留给指定项目的会话同步。 |
| `feature/lock` | 预留给手机和桌面切换时的会话占用处理。 |

两个功能分支初始指向同一个 `custom` 提交，尚未实现功能。每次开发前先同步最新的 `custom`。在 GitHub 创建 PR 时确认目标是 **StealHD/hapi 的 custom**，避免默认投到上游。以同步功能为例：

```bash
git fetch origin
git switch feature/sync
git merge origin/custom
# 完成修改、提交并推送后
gh pr create --repo StealHD/hapi --base custom --head feature/sync --draft
```

## 官方更新和构建

[HAPI custom 工作流](https://github.com/StealHD/hapi/actions/workflows/stealhd.yml) 每天按北京时间 09:17 调度，实际启动时间取决于 GitHub 排队情况。也可以在 Actions 选择 **Run workflow**，分支选 `custom`。

1. 单独检查 `main`，只有可以快进时才从官方同步。分叉时停止这一步并报错。
2. 读取上游最新正式 Release，仅接受 `vX.Y.Z`。定时检查发现已有该版本时跳过构建，手动执行可以重建当前版本。
3. 在临时工作区合并官方版本，保留个人的 `.github/workflows`，避免引入上游 npm 发布、签名或自动审查流程。升级时需要人工查看上游 CI 的变化。
4. 使用仓库锁定的 Bun 版本和依赖，执行类型检查、CLI、Web、Hub、Shared、Relay、包装器一致性和 Runner 集成测试，另行构建两个平台的独立可执行文件。
5. 只有全部验证成功且远端基线没有变化，才把自动合并的提交推到 `custom`，并在 [Releases](https://github.com/StealHD/hapi/releases) 生成草稿。同一提交重复执行会复用已有完整草稿。

面向 `custom` 的 PR 只做验证。合入或直接推送到 `custom` 会触发测试和打包。直接推送的代码此时已经进入分支，建议个人改动走 PR 并等检查通过再合入。自动更新使用 GitHub 自带的短期令牌，不需要配置个人密钥、模型密钥或服务器凭据。

## 失败时怎么处理

维护工作流时可在仓库根目录运行 `bash .github/stealhd/test-update.sh`。脚本在临时目录用本地 Git 仓库和模拟的 GitHub 接口验证升级、冲突、校验失败和并发更新，结束后自动清理。CI 也会运行此检查。

- **代码冲突**。在失败运行的 Summary 或 `codex-handoff` 附件里查看上游版本、基线和冲突文件。把运行链接交给 Codex，要求从最新 `custom` 建独立分支，合并指定官方版本，保留个人工作流，解决冲突后向本 Fork 的 `custom` 提交草稿 PR。工作流不会自行启动模型。
- **测试或打包失败**。自动升级会停在候选提交，保留原来的 `custom`。查看失败任务后重跑或提交修复。工作流中的中间产物可能来自未通过测试的候选版本，请以全部检查通过的 Release 草稿为准。
- **发布失败或构建时分支前进**。检查远端分支和已有草稿，在最新 `custom` 上手动执行。未完成的同名草稿需要先核对和清理。工作流不会强制推送，也不会替换已发布的安装包。

## 管理员取用整合包草稿

在 [Releases](https://github.com/StealHD/hapi/releases) 中登录有写入权限的账号，打开包含对应提交短哈希的草稿。两个包均包含 CLI、Hub 和 Web。

| 文件 | 适用环境 |
| --- | --- |
| `hapi-darwin-arm64.tar.gz` | Apple Silicon Mac |
| `hapi-linux-x64-baseline.tar.gz` | Linux x86-64 服务器 |
| `SHA256SUMS` | 两个压缩包的 SHA-256 校验值 |

将三个文件下载到同一目录，运行 `shasum -a 256 -c SHA256SUMS` 或 `sha256sum -c SHA256SUMS`。确认校验通过后，在不同的空目录解压各自的包，运行 `./hapi --version`。同一上游版本的多个个人构建可能显示相同版本号，以 Release 的提交哈希区分。

安装和回滚由使用者单独执行。建议 Mac Runner 和 Linux Hub 使用同一份构建对应的两个包，替换前保留原程序并备份数据。直接安装官方包会换回官方代码。工作流不连接运行中的设备，不发布 npm 包，也不上传任何本机聊天记录。公开仓库的 Actions 记录和附件可能被他人读取，请勿提交私密数据。
