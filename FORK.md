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

macOS 和 Linux 用 `~/.local/bin/hapi-senmora update --check` 检查。Linux 去掉 `--check` 安装。Mac 先查看 `hapi-senmora --help`，只有列出 `--activate` 的客户端才支持分步更新，旧版执行 `update` 会立即切换，请在电脑旁完成首次升级。

支持分步更新的 Mac 在执行 `~/.local/bin/hapi-senmora update` 时只下载并核对 ZIP。下次登录仍启动原版本。在电脑旁按输出执行 `~/.local/bin/hapi-senmora update --activate client-vX.Y.Z`，用实际标签替换示例。激活前再次检查 GitHub 当前标签和文件摘要。升级整包仍可能需要在 Mac 允许访问“文稿”，请用手机实际打开一次已有会话和新建会话。

Windows 使用以下 PowerShell 命令。

```powershell
$Hapi = "$env:LOCALAPPDATA\Programs\HAPI-Senmora\hapi-senmora.cmd"
& $Hapi update --check
& $Hapi update
```

更新由用户主动触发。客户端核对 GitHub Release 中的 SHA-256 和二进制版本，切换版本目录，保留 `~/.hapi-senmora`。有会话或正在启动任务时会退出，空闲后再试。已停止的 Runner 保持停止。运行中的 Runner 会使用原项目目录重连，连接失败时恢复旧版并尝试重启。若恢复失败，检查 `runner status` 后用原来的项目路径启动。程序目录保留旧版，确认无需回退后可以清理非当前版本。

## 先判断设备是否需要更新

网页和兼容的 Hub 可单独部署。发布前对每台待评估的 Mac 从**实际安装提交**比较到目标，不使用上一个发布标签代替设备版本。在完整检出根目录运行以下只读命令，第一条适用于带有 `commit` 和 `build.json` 的本机完整版，第二条用于已从成员版 `hapi-senmora --version` 核实安装提交的场景。

```sh
bun scripts/tooling/runner-update-plan.ts HEAD
bun scripts/tooling/runner-update-plan.ts client-v1.4.6 41db2c8888ff6829b9a411d49ff466077f202f96
```

指定目标只检查已提交的树，开发期可将目标换为 `--worktree` 纳入本地差异。工具不切换设备。`keep` 保留当前程序、进程、链接和启动项。`stage-only` 表示客户端、协议或构建依赖有变化，可准备候选包。`review` 或来源验证失败时保留原版并核对未知路径。出现 `checkOldRunnerCompatibility` 时在隔离环境验证旧 Runner 仍可重连、浏览、收发和启动会话，新增能力按设备实际声明启用。版本报告分别列出服务器和各设备的构建。

Mac 的普通安装包支持 `install <https://hub> --workspace-root <绝对路径>`。由最终路径的程序在登录前读取所选目录。未指定路径时可在终端选择或延后，未检查不代表远程可用。复检用 `runner check-access --workspace-root <目录>`，无需停止现有进程。授权后启动时仍需传入工作区参数。仅检查所选目录，首次访问其他受保护区域仍可能出现提示。

有运行中的 Runner 时，明确激活的候选在旧进程停止前复查所有原工作区。已停止时给 `update --activate client-vX.Y.Z` 追加 `--workspace-root <绝对路径>`，激活成功后不自动启动。拒绝或超时保留旧版和暂存文件。替换程序可能重新请求权限，请在 Mac 旁完成切换。[隔离验收说明](cli/scripts/mac-permissions/README.md)。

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
| `pr` | 本地日常开发和成员客户端的集成分支，跟踪 `origin/pr`。推送正式客户端标签时发布三端安装包。 |
| `feature/sync` | 预留给指定项目的会话同步。 |
| `feature/lock` | 预留给手机和桌面切换时的会话占用处理。 |

日常在 `pr` 开发。准备向 `StealHD/hapi` 的 `custom` 提交 PR 时，先核对要合入的范围。下面的命令列出 `pr` 从共同基线以来的文件改动。各模块的验证命令见[开发指南](DEVELOPMENT.md)。

```bash
git fetch origin
git switch pr
git status -sb
git diff --stat origin/custom...pr
```

## 官方更新和构建

[HAPI custom 工作流](https://github.com/StealHD/hapi/actions/workflows/stealhd.yml) 每天按北京时间 09:17 调度，实际启动时间取决于 GitHub 排队情况。也可以在 Actions 选择 **Run workflow**，分支选 `custom`。

1. 单独检查 `main`，只有可以快进时才从官方同步。分叉时停止这一步并报错。
2. 读取上游最新正式 Release，仅接受 `vX.Y.Z`。定时检查发现已有该版本时跳过构建，手动执行可以重建当前版本。
3. 在临时工作区合并官方版本，保留个人的 `.github/workflows`，避免引入上游 npm 发布、签名或自动审查流程。升级时需要人工查看上游 CI 的变化。
4. 使用仓库锁定的 Bun 版本和依赖，执行类型检查、CLI、Web、Hub、Shared、Relay、包装器一致性和 Runner 集成测试，另行构建两个平台的独立可执行文件。
5. 只有全部验证成功且远端基线没有变化，才把自动合并的提交推到 `custom`，并在 [Releases](https://github.com/StealHD/hapi/releases) 生成草稿。同一提交重复执行会复用已有完整草稿。

面向 `custom` 的 PR 只做验证。合入或直接推送到 `custom` 会触发测试和打包。直接推送的代码此时已经进入分支，建议个人改动走 PR 并等检查通过再合入。自动更新使用 GitHub 自带的短期令牌，不需要配置个人密钥、模型密钥或服务器凭据。

## Hub 数据库怎样跟进官方

`PRAGMA user_version` 由官方迁移阶梯维护。自研 DDL 追加到 [Senmora 迁移](hub/src/store/senmora/migrations.ts)，用 [校验清单](hub/src/store/senmora/schema-lock.json) 锁定 ID 和 SHA-256。新表使用 `senmora_` 前缀，尽量用关联表扩展已有数据。保留既有成员和 MFA 表名。修正已发布的迁移应新增一步，避免旧库和新库执行同名的不同脚本。

| 来源 | 官方进度 | 扩展处理 |
| --- | --- | --- |
| 空库、官方库 | 按核对过的官方阶梯建库或升级 | 补齐未完成的扩展 |
| 历史自研 v40 | v39 | 核对并登记账号，补齐 MFA 和推送设备关联 |
| 历史自研 v41 | v39 | 核对既有账号、MFA 和推送关联后登记，原数据保留 |
| 已登记库 | 同时核对版本和结构 | 仅执行后续步骤，核对扩展历史、约束和索引 |

当前稳定基线仍为官方 v39。旧自研库首次登记时，保留原有 v40 或 v41 文件头，在首条扩展记录的 `legacy_header` 留下来源。读取时核对结构并从真实官方进度 v39 补迁，避免用低版本号覆盖旧库。以后接入相应官方版本时，由官方迁移在同一事务内更新文件头。新建库和新扩展不再占用自研文件头编号。仅看 `user_version` 或 `integrity_check` 无法判断兼容性。发现缺表、缺列、冲突的索引、历史摘要不匹配或密钥无法解密时，先保全原库和诊断结果，不改号、不建空授权表。

### 更新前检查

1. 分别核对 `custom` 和 `pr` 相对上游正式标签的共同基线与冲突。开发分支仅作预警。发布分支的数据库、账号、原生会话与 PWA 需要单独验证。
2. 正式基线变更时，核对官方提交、版本和 DDL，更新校验清单中的 `upstream`、`version` 及对应结构检查和测试。成员发布和 Fork 候选验证都会运行 `bash .github/stealhd/check-schema.sh`，检查官方编号、迁移顺序、历史脚本和结构差异。失败时查看作业标出的路径、ID 及测试名。
3. 历史样本固定在 [生成器](hub/scripts/generate-schema-fixtures.ts) 列出的四个提交。常规验证使用检入的 DDL。完整历史演练需要本地有这四个对象，缺少预警提交时用 `git fetch --no-tags --no-write-fetch-head --refmap= upstream 4e171e54c6828e4aac9b8e6bcfea080f2c285fc8` 获取。运行 `bun hub/scripts/generate-schema-fixtures.ts --check`，只用合成数据确认历史建库、真实上游升级及旧版恢复。
4. 切换前在授权范围内做一致性快照，另存关联的配置和密钥。默认 MFA 密钥为数据库文件名加 `.mfa-key`，也可能由 `HAPI_MFA_KEY_FILE` 指定。先在隔离副本演练，关闭外部通知和真实设备接入。检查账号空间、登录、设备、会话、消息、待投递记录及推送绑定。
5. 切换时暂停写入，保存最终一致快照，验证后再恢复写入。若失败，恢复配套程序、数据库、密钥和配置。恢复写入后需先保全新增数据。不要用原版 Hub 直接打开自研生产库。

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
