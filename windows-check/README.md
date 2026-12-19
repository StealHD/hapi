# Windows x64 桌面答题测试版

只用于 Windows 11 x64、已登录且来自 Microsoft Store 的 OpenAI.Codex 26.1215.2850.0。此包不会替换正式 Runner。未做代码签名，遇到 Windows 安全拦截请停止，不要绕过防护。

## 准备

从 [本次独立预发布](https://github.com/StealHD/hapi/releases/tag/windows-preview-20261220.1) 下载 HAPI-Windows-Check-x64.zip 与 SHA256SUMS。核对 ZIP 的 SHA-256，解压到新的本地目录。可将包内 PROMPT.txt 给 Windows Codex 处理电脑端准备。

先用 PowerShell 运行 Check-Desktop.ps1 做只读兼容性检查。脚本核对商店包及四个文件摘要。失败时不要关闭桌面、降级或重装。不要改正式 Runner、正式 Hub、Web 或手机 App 的配置。

## 一次验收

1. 等当前工作完成并保存，正常退出原来的桌面程序。在资源管理器双击 Start-4G.cmd 打开独立的测试窗口。不要从即将退出的 Codex 内置终端托管它。只在本机验证可用 Start.cmd，按一次回车。不要用管道输入。
2. 入口核对安装包及进程，以协作方式打开桌面。看到本机引导页确认连接后，在不含敏感文件的已登记本地测试项目根目录新建普通会话，发送页面给出的完整首句一次。不要使用已有工作会话、WSL 或临时会话。保持新会话打开。
3. 使用手机系统相机扫本机引导页的二维码，不分享二维码和地址。按页面的两句提示先核对验收码，再回答选色题。每条消息、每次答题只发一次。等待确认时不要重发。没有二维码就没有验证手机通道，本机收发不能代替手机验收。
4. 确认桌面原会话收到了选择，待答提示消失，手机恢复浏览。正常退出本次协作桌面，等窗口显示清理结果。不要强制终止、不要再按回车中断测试。需要恢复日常使用时从原快捷方式启动桌面。测试结果只看包旁的 Result 文本，分享前检查隐私。

## 范围与限制

内置临时 Hub、Web 和测试 Runner。只将选中的一条新会话提供给测试页面。使用本机桌面账号、真实模型、权限和资料目录，可能消耗额度，测试对话保留在本机。单独的协作启动参数可能影响扩展、沙箱和依赖环境变量的模型，不用它处理日常工作。不要批准测试对话内的命令、文件操作或额外权限。

Start-4G.cmd 会通过 relay.hapi.run 请求临时公网 HTTPS 入口，测试内容和项目状态可能经中继传输。一次性邀请十分钟有效，测试页面约三十分钟后关闭。无法验证证书或确认本轮页面时不会生成手机二维码。启动器不结束已有桌面进程，也不会停止正式 Runner。运行中的普通桌面需要正常退出才能使用协作入口。

## 从本标签构建

在独立 Linux 或 macOS 检出中使用 Bun 1.4.4、Go 1.25.14、Git、Bash、OpenSSL、Python 3 和 shasum。使用通用临时路径，避免编入个人路径。

```sh
bun install --frozen-lockfile
bun run download:tunwg
bun run build:web
bun run --cwd hub generate:embedded-web-assets
bash windows-check/build.sh
python3 windows-check/package.py
```

构建时仅在源码副本中应用 acceptance-only.patch 和 launch-hooks.patch，限制会话范围，衔接临时启动、授权和退出。Start.exe 内固定本次引擎摘要，ZIP 内的 VERSION 标识源码提交。不同构建可能产生不同文件摘要。
