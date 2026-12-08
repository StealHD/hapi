# HAPI 个人版维护说明

这是 [tiann/hapi](https://github.com/tiann/hapi) 的公开 Fork。默认分支 `custom` 从官方稳定版 v0.37.3 起步，保留上游源码与许可证。

## 分支和 PR

| 分支 | 用途 |
| --- | --- |
| `main` | 跟踪上游 main，仅允许自动快进。上游尚未发布的提交留在这里。 |
| `custom` | 默认分支，集成官方稳定版和个人 PR，两种平台的安装包都从这里生成。 |
| `feature/sync` | 预留给指定项目的会话同步。 |
| `feature/lock` | 预留给手机和桌面切换时的会话占用处理。 |

两个功能分支在建立 Fork 时预留。稳定分支与开发分支的实现差异和验证命令见[开发指南](DEVELOPMENT.md)。个人功能以最新的 `custom` 为集成基线，PR 目标选 **StealHD/hapi 的 custom**。例如开发同步功能时可运行以下命令。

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

## 取用安装包

在 [Releases](https://github.com/StealHD/hapi/releases) 中登录有写入权限的账号，打开包含对应提交短哈希的草稿。两个包均包含 CLI、Hub 和 Web。

| 文件 | 适用环境 |
| --- | --- |
| `hapi-darwin-arm64.tar.gz` | Apple Silicon Mac |
| `hapi-linux-x64-baseline.tar.gz` | Linux x86-64 服务器 |
| `SHA256SUMS` | 两个压缩包的 SHA-256 校验值 |

将三个文件下载到同一目录，运行 `shasum -a 256 -c SHA256SUMS` 或 `sha256sum -c SHA256SUMS`。确认校验通过后，在不同的空目录解压各自的包，运行 `./hapi --version`。同一上游版本的多个个人构建可能显示相同版本号，以 Release 的提交哈希区分。

安装和回滚由使用者单独执行。建议 Mac Runner 和 Linux Hub 使用同一份构建对应的两个包，替换前保留原程序并备份数据。直接安装官方包会换回官方代码。工作流不连接运行中的设备，不发布 npm 包，也不上传任何本机聊天记录。公开仓库的 Actions 记录和附件可能被他人读取，请勿提交私密数据。
