# Windows 手机答题测试包

`windows-preview-20261220.5` 供受邀的 Windows 11 x64 用户使用。登录 Microsoft Store 版 Codex，保持原桌面和正式 Runner 运行。无需安装 HAPI、部署服务器或更改防护策略。测试程序未做代码签名，遇到系统拦截时请停止。

## 后台准备

下载本版 HAPI-Windows-Check-x64.zip 和 SHA256SUMS。核实 SHA-256 后解压到全新目录，复查内部清单和 VERSION。可以把包内的 PROMPT.txt 交给 Windows Codex 在后台完成以下检查。

1. 在解压目录运行 `Start.exe --check`。它用临时配置检查当前商店包、完整性以及内置 CLI 的能力。成功输出 PREFLIGHT READY。
2. 运行 `Start.exe --check-phone`。这一步只向 wincheck.senmora.top 做匿名 HTTPS 和 WebSocket 回声检查，不使用接入码、桌面会话或模型。成功输出 PHONE READY。
3. 两项检查都应退出 0，并显示 CLEANUP PASS 和 DESCENDANTS final=0。没有邀请也能预检。预检不打开界面。

## 本人验收

1. 拿到本次专用的 Windows 接入码后，再双击 Start-Phone.cmd。按提示粘贴接入码并按回车。输入时字符隐藏。接入码独立签发，有效期内只允许建立一次连接，不能使用正式 Runner 的密钥或账号密码。没有接入码时请勿尝试登录或重复运行。
2. 保持测试窗口打开。等引导页确认公网连接，出现本轮首句后，在已登记、不含敏感文件的本地测试项目里新建普通 Codex 对话。把完整首句发送一次。不要使用已有工作会话、临时会话或 WSL。
3. 手机用系统相机扫码，Wi-Fi 或移动网络均可。按引导页面先验证原会话上下文，再发选色题。若卡片折叠，点输入框上方的「待回复 1」。选择绿色并确认发送一次。排队时不要重复发送，原桌面忙时需等这一轮正常结束才能处理。
4. 确认桌面收到一次选择，手机已恢复浏览。仅在独立测试窗口按回车结束，等到清理完成。可以继续在原来的 Codex 工作。

手机链接是另一个一次性邀请，十分钟有效。打开配对链接也会消耗它。若显示 PHONE BLOCKED 或网络断开，保留正式程序和所有保护设置，不再新建测试会话。Start.cmd 直接回车可做单独的本机测试，不能作为公网验收结果。

## 范围和隐私

一轮只支持一台测试电脑，Windows 主动连接固定 HTTPS 服务，本机没有向局域网或公网开放监听端口。连接前后分别验证本轮页面和来源，手机经过配对只能访问本轮的单一测试会话。没有终端、文件管理、权限审批或浏览其他会话的入口。执行测试会使用真实模型额度，对话会保留在本机。请勿批准命令、文件或额外权限。

测试流量经 Cloudflare 的 wincheck.senmora.top 转发。连接使用 HTTPS 和 WSS，服务端处理测试会话流量。服务不主动保存会话正文，只记录接入码已使用的摘要。手机页面约 30 分钟后关闭。连接断开不会自动重发消息或答案。不要分享接入码、二维码、配对链接、密钥或完整对话。可查看程序旁的 Result 文本，分享前检查隐私。

## 从源码构建

在独立 Linux 或 macOS 检出中使用 Bun 1.4.4、Go 1.25.14、Git、Bash、OpenSSL、Python 3 和 shasum。使用通用临时路径，避免将个人路径打进程序。

```sh
bun install --frozen-lockfile
bun run download:tunwg
bun run build:web
bun run --cwd hub generate:embedded-web-assets
bash windows-check/build.sh
python3 windows-check/package.py
```

构建仅在源码副本中应用 acceptance-only.patch，限制单条测试会话的访问范围。Start.exe 内固定本次引擎摘要，VERSION 标明预发布版本、基线提交和引擎 SHA-256。通用运行时仍包含上游工具，手机入口不启动临时隧道。
