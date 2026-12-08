HAPI Senmora 客户端
支持 Apple Silicon Mac、Linux x86-64 和 Windows x64。需要本机 Codex 和管理员单独提供的 HTTPS Hub 地址及个人 Key。请勿把 Key 发进聊天或填写在命令中。请勿关闭操作系统的安全保护。

首次安装
从 https://github.com/StealHD/hapi/releases/latest 下载对应 ZIP 和 SHA256SUMS。核对 ZIP 的 SHA-256，完整解压，在解压目录中打开终端。可把 PROMPT.txt 发给本机 Codex 协助操作。将下面的 https://hub.example.org 替换为管理员给出的地址（保留端口），项目路径换成自己允许使用的目录。

macOS / Linux
  ./hapi install https://hub.example.org
  ~/.local/bin/hapi-senmora auth login
  ~/.local/bin/hapi-senmora usage --json >/dev/null
  ~/.local/bin/hapi-senmora runner start --workspace-root "/absolute/path/to/project"
  ~/.local/bin/hapi-senmora runner status

Windows PowerShell
  .\hapi.exe install https://hub.example.org
  $Hapi = "$env:LOCALAPPDATA\Programs\HAPI-Senmora\hapi-senmora.cmd"
  & $Hapi auth login
  & $Hapi usage --json > $null
  & $Hapi runner start --workspace-root "D:\Projects\MyProject"
  & $Hapi runner status

Windows 命令提示符（CMD）
  hapi.exe install https://hub.example.org
  set "HAPI_CMD=%LOCALAPPDATA%\Programs\HAPI-Senmora\hapi-senmora.cmd"
  "%HAPI_CMD%" auth login
  "%HAPI_CMD%" runner start --workspace-root "D:\Projects\MyProject"
  "%HAPI_CMD%" runner status

只在自己的交互终端按提示输入 Key。关闭录屏和屏幕共享。每步确认成功再继续。手机打开同一 Hub，用自己的 Key 登录，确认电脑在线且可选择指定项目。多个目录可重复指定 --workspace-root。重启电脑后重新执行启动命令。停止时使用同一启动器执行 runner stop。

同步这台设备的正式 Codex 项目
在本机交互终端执行 projects enable，核对显示的 Hub 和 Codex 数据目录后输入 y。程序探测 CODEX_HOME、CC Switch 配置及系统默认目录，也可用 projects enable --home "绝对路径" 选择。WSL 内的 Codex 请在对应发行版安装 Linux 客户端。
  macOS / Linux：~/.local/bin/hapi-senmora projects enable
  Windows CMD："%HAPI_CMD%" projects enable
  Windows PowerShell：& $Hapi projects enable
启用后每次上线都会同步项目名称和会话标题。手机点开会话时才从原设备读取聊天正文。文件操作和执行任务仍由 --workspace-root 授权。使用相同启动器执行 projects status 查看本机选择，projects disable 关闭同步。升级旧客户端后也需要首次确认。

检查和安装更新
  ~/.local/bin/hapi-senmora update --check
  ~/.local/bin/hapi-senmora update
Windows CMD 中执行 "%HAPI_CMD%" update --check 或 "%HAPI_CMD%" update。
Windows 在 PowerShell 中先设置上面的 $Hapi，然后执行
  & $Hapi update --check
  & $Hapi update

更新需要访问 api.github.com 和 GitHub 下载服务，Mac / Linux 需要 /usr/bin/unzip，Windows 需要系统 tar.exe。更新前完成正在运行的会话。运行中的 Runner 将沿用原项目目录，离线的 Runner 可先手动停止。安装程序保留用户目录内的 .hapi-senmora 配置。老版手工包首次迁移需先停止旧 Runner，用同一 Hub 执行一次 install，保留原个人 Key。以后通过固定启动器更新，无需重新下载或登录。
