HAPI Senmora 客户端
支持 Apple Silicon Mac、Linux x86-64 和 Windows x64。需要本机 Codex 和管理员单独提供的 HTTPS Hub 地址及个人 Key。请勿把 Key 发进聊天或填写在命令中。请勿关闭操作系统的安全保护。

手机验证
已开启两步验证的账号请使用 Hub 网页或主屏幕 PWA。新成员用个人 Key 登录，按提示点「显示二维码」。用手机验证器扫码或手动添加，输入六位码，离线保存恢复码并点「启用并信任此设备」。首次绑定无需管理员发码。现有账号请先升级所有电脑客户端，再开启两步验证。
每台电脑首次执行 auth login 时按提示输入手机上新的六位验证码。已用的验证码不能重复提交，请等下一组。重启、断网重连无需再次输码。网页信任 30 天，电脑 Runner 长期授权，可在「设置 → 账号安全」单独撤销。换绑验证器后，所有电脑都要重新授权。请不要通过聊天发送验证码、激活码、绑定二维码、恢复码或本机配置文件。

首次安装
从 https://github.com/StealHD/hapi/releases/latest 下载对应 ZIP 和 SHA256SUMS。核对 ZIP 的 SHA-256，完整解压，在解压目录中打开终端。可把 PROMPT.txt 发给本机 Codex 协助操作。将下面的 https://hub.example.org 替换为管理员给出的地址（保留端口），项目路径换成自己允许使用的目录。

macOS 首次配置
  ./hapi install https://hub.example.org --workspace-root "/absolute/path/to/project"
  ~/.local/bin/hapi-senmora auth login
  ~/.local/bin/hapi-senmora usage --json >/dev/null
  ~/.local/bin/hapi-senmora runner start --workspace-root "/absolute/path/to/project"
  ~/.local/bin/hapi-senmora runner status

在 Mac 前完成以上步骤。同一次安装可重复指定 --workspace-root，启动时使用相同的项目路径。每个要使用的受保护位置都要明确选择，如“文稿”内的项目。程序从安装路径尝试列出这些目录，系统提示时核对 hapi 及所需位置，由本人允许。此检查不打开项目文件，不把目录内容发到 Hub，不需要完全磁盘访问。安装阶段不保存项目选择，不扩大远程访问范围。

交互安装时未带路径会询问，回车可延后。非交互安装省略路径只安装程序。延后、目录变更或要复检时运行以下命令，不会停止 Runner。
  ~/.local/bin/hapi-senmora runner check-access --workspace-root "/absolute/path/to/project"

拒绝后可在「系统设置 → 隐私与安全 → 文件与文件夹」检查权限，确认项目存在，重试安装或复检。多目录报错按选择顺序定位。目录检查通过仅表示能读取选定目录。登录后请在网页实际验证项目浏览、打开原会话和新建会话，确认都能使用再离开。

Linux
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
  & $Hapi projects enable
  & $Hapi runner start
  & $Hapi runner status

Windows 命令提示符（CMD）
  hapi.exe install https://hub.example.org
  set "HAPI_CMD=%LOCALAPPDATA%\Programs\HAPI-Senmora\hapi-senmora.cmd"
  "%HAPI_CMD%" auth login
  "%HAPI_CMD%" projects enable
  "%HAPI_CMD%" runner start
  "%HAPI_CMD%" runner status

只在自己的交互终端按提示输入 Key。关闭录屏和屏幕共享。每步确认成功再继续。手机打开同一 Hub，按页面提示完成登录，确认电脑在线且可选择指定项目。多个目录可重复指定 --workspace-root。重启电脑后重新执行启动命令。停止时使用同一启动器执行 runner stop。

同步这台设备的正式 Codex 项目
在本机交互终端执行 projects enable，核对显示的 Hub 和 Codex 数据目录后输入 y。程序探测 CODEX_HOME、CC Switch 配置及系统默认目录，也可用 projects enable --home "绝对路径" 选择。WSL 内的 Codex 请在对应发行版安装 Linux 客户端。
  macOS / Linux：~/.local/bin/hapi-senmora projects enable
  Windows CMD："%HAPI_CMD%" projects enable
  Windows PowerShell：& $Hapi projects enable
启用后，Runner 同步正式项目和会话标题。手机点开会话时从原设备读取聊天正文。使用相同启动器执行 projects status 查看本机选择，projects disable 关闭同步。

Windows 启用同步后，手机可以浏览本机 Codex 正式项目的根目录及子目录，并在项目旁点「＋」创建会话。同一项目的多个根目录都可选。「新建项目会话」页的标题栏提供浏览目录和创建项目入口。在线时添加或移除项目，等待目录清单刷新即可生效。要额外开放目录，可以在启动时重复指定 --workspace-root "D:\Projects\MyProject"。关闭同步、清单为空或暂时读不到时，只使用手动指定的目录。没有任何授权目录时，Runner 可以在线，目录浏览和新建会话会显示暂无可用目录。自动授权也会校验工作树的 Git 仓库和生成目录。工作树生成位置在授权范围外时，可以使用普通会话，或手动开放所需目录。Mac 和 Linux 通过 --workspace-root 选择可操作的目录。

Windows 1.2 已启用同步的用户直接更新客户端。新版 Runner 上线后自动使用原来选中的 Codex 数据目录和手动工作区。

检查和安装更新
Mac 请先查看 ~/.local/bin/hapi-senmora --help。没有 --activate 的旧版会直接安装更新，首次切换必须人在电脑旁。支持 --activate 的 Mac 执行 update 只下载和校验，不会更换运行中或下次登录的版本。在电脑旁按输出执行 ~/.local/bin/hapi-senmora update --activate client-vX.Y.Z，使用提示中的实际标签。激活前由新版本逐个检查当前工作区，替换程序可能再次弹窗。旧 Runner 已停止时，激活命令还需加 --workspace-root "/absolute/path/to/project"，完成后仍保持停止。检查失败保留旧版和暂存包，处理后重试。激活后再次确认远程会话可用。Linux 执行 update 直接安装。
  ~/.local/bin/hapi-senmora update --check
  ~/.local/bin/hapi-senmora update
Windows CMD 中执行 "%HAPI_CMD%" update --check 或 "%HAPI_CMD%" update。
Windows 在 PowerShell 中先设置上面的 $Hapi，然后执行
  & $Hapi update --check
  & $Hapi update

更新需要访问 api.github.com 和 GitHub 下载服务，Mac / Linux 需要 /usr/bin/unzip，Windows 需要系统 tar.exe。更新前完成正在运行的会话。运行中的 Runner 将沿用原项目目录，离线的 Runner 可先手动停止。安装程序保留用户目录内的 .hapi-senmora 配置。老版手工包首次迁移需先停止旧 Runner，用同一 Hub 执行一次 install，保留原个人 Key。以后通过固定启动器更新，无需重新下载或登录。
