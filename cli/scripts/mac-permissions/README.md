# Mac 普通客户端的安装授权验收

在 Apple Silicon Mac 上运行。保留发行包的普通可执行文件，使用项目锁定的 Bun、Python 3 和 ChatGPT 桌面版自带的 Codex CLI。先在仓库根目录安装工作区依赖，备齐 CLI 工具与 `tunwg`，构建 Web。全程使用独立测试配置、回环 Hub 和本机模拟模型。不要赋予完全磁盘访问权限。

## 成员安装包

按照[安装说明](../../../.github/stealhd/client/README.txt)选择一个或多个绝对路径。安装器将程序放到最终路径，先让该程序在自身身份下实际枚举每个选定目录，全部可读才发布启动入口。检查不会打开文件或授予额外的远程工作区。首次允许后可用 `runner check-access` 重试，登录和启动时仍需按安装说明配置。无路径安装会提示尚未检查。

运行[本机归档测试](../../../.github/stealhd/client/smoke.py)时使用临时 HOME，自动检查安装时预检、同版复检和缺失目录的退出码。激活更新前检查运行中的工作区，旧版已停止时显式传入目录。仅暂存不会请求文件夹权限。检查或重连失败时复核原选择、现存进程和暂存文件。

## 完整 Runner

从仓库根目录执行。在场的系统授权检查应复用同一个最终路径和二进制。

```sh
bun run build:web
bun run --cwd hub generate:embedded-web-assets
trial="$(mktemp -d /private/tmp/hapi-permissions.XXXXXXXX)"
bun run --cwd cli scripts/build-executable.ts --target bun-darwin-arm64 --with-web-assets --outdir "$trial"
client="$trial/bun-darwin-arm64/hapi"
python3 cli/scripts/mac-permissions/rehearse.py --client "$client" --gui
```

默认使用私有临时目录。上面的 `--gui` 通过当前用户的临时 LaunchAgent 启动。两次本地目录检查均早于 Hub、桌面会话或模型请求。检测通过后再启动两轮，检查目录、原会话和新会话的本地模拟收发。程序会卸载本次测试服务并清理测试用户目录，不改正式登录项或隐私设置。

### 有人在场的“文稿”验收

```sh
python3 cli/scripts/mac-permissions/rehearse.py --client "$client" --documents
```

该选项将测试项目放到当前用户的“文稿”下，使用临时 GUI 服务。仅在本人在场时运行。核对请求程序、弹窗次数和时间。首次文件夹请求应发生在本地预检阶段，后续重试和会话操作独立记录。如果已拒绝，先检查「系统设置 → 隐私与安全 → 文件与文件夹」及目录权限。禁止重置用户隐私记录。不同签名的整包需单独检查，不保证旧授权延续。

如需验证旧 Runner 与网页分开升级，用 `--runner <已核验的旧版完整程序>` 代替 `--client ... --gui`。这会在隔离目录重建之前的网页和 Hub，验证同一 Runner 持续在线。可信局域网内可另加 `--phone <本机私网IPv4>` 使用临时的单次操作页面。默认不开放局域网入口。
