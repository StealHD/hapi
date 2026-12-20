# Windows 手机答题测试包

`windows-preview-20261220.3` 适用于 Windows 11 x64 和来自 Microsoft Store 的 OpenAI.Codex x64。请保持日常使用的 Codex 打开。启动测试、在手机上答题和结束测试都不需要退出或重开 Codex，也不需要改动正式 Runner。

## 准备

1. 核对随包提供的 SHA256SUMS 中的 ZIP 摘要，将 HAPI-Windows-Check-x64.zip 解压到新的本地目录。核对包内 SHA256SUMS 和 VERSION。请勿混用旧版文件。
2. 在该目录的命令提示符运行 `Start.exe --check`。出现 `PREFLIGHT READY`、退出码为 0 且临时目录清理通过后才能继续。可以将同目录的 PROMPT.txt 发给 Windows Codex 代为准备。
3. 保持 Codex 正常打开。若没有运行，请从平时的入口打开并登录。出现 `PREFLIGHT BLOCKED` 或系统拦截时请停下，保留原程序和安全设置。测试包未签名，不要求修改执行策略、运行下载的 PowerShell 脚本或降级。

预检用 Windows 系统接口核对当前用户的商店包、发布者、架构、签名来源、主入口和安装完整性，再用已校验的内置 CLI 和独立临时目录检查接口。预检不读取真实会话，不使用模型，也不开启中继。正式开始测试时再次核对安装。

## 手机答题

1. 在资源管理器双击 Start-Phone.cmd，保持测试窗口和原桌面都打开。只做本机浏览器验证可选 Start.cmd，按一次回车进入。
2. 在当前 Codex 里选择已登记且不含敏感文件的本地测试项目，在项目根目录新建普通对话。用聊天输入框发送本机引导页的完整首句一次。不要用现有工作会话、临时会话、WSL 或自动创建的会话。保持新对话打开。
3. 用手机系统相机扫引导页的二维码，在手机里按引导先核对验收码，再发送选色问题。卡片出现就可以选择绿色并确认发送一次。即使桌面还在运行也可以提交。如果显示排队，请勿重复提交。
4. 核对桌面原会话收到同一个选择、手机待答提示消失并恢复浏览。测试窗口会显示「原会话已收到匹配的答案」和「已恢复浏览」。只有入队、HTTP 200 或进程退出都不能证明已收到答案。
5. 在独立测试窗口按回车结束，等临时服务清理完毕。要提前取消也可在该窗口按回车。原桌面保持打开。结果在包旁的 Result 文本中，分享前请检查隐私。

## 如何判断结果

- `FINAL` 行中的 `context=true answerReceipt=true returned=true` 分别表示验收码已从原会话读回、所有提交均有题目和选项相符的原生回执、会话恢复浏览。请分别查看三个字段，字段间还会有其他诊断信息。
- `queued` 表示进入队列，`sending` 表示正在投递，`unconfirmed` 或 `PARTIAL` 表示未确认。普通队列可能要等当前轮结束才处理。若桌面持续等待而手机只有排队提示，请保留 Result 文本，不要重复答题或关闭桌面。
- 只有手机实际扫码并完成操作才能确认手机链路。若无法核实临时 HTTPS 地址或证书，程序仅开放本机入口。

## 范围与隐私

测试包启动临时 Hub、Web 和 Runner，只向配对页面提供本次选中的一条新对话。真实测试使用本机桌面账号、模型、权限和资料目录，可能消耗额度。对话保留在本机。请不要批准文件、命令或其他权限请求。

手机可使用 Wi-Fi 或移动网络。手机模式会向 relay.hapi.run 申请临时 HTTPS 入口，测试内容及项目状态可能经中继传输。配对码十分钟内有效且只能用一次。不要分享页面、二维码、邀请码或登录资料。测试页面约三十分钟后停止服务。

## 从本地源码构建

在独立 Linux 或 macOS 检出中使用 Bun 1.4.4、Go 1.25.14、Git、Bash、OpenSSL、Python 3 和 shasum。建议使用通用临时路径，避免编入个人路径。

```sh
bun install --frozen-lockfile
bun run download:tunwg
bun run build:web
bun run --cwd hub generate:embedded-web-assets
bash windows-check/build.sh
python3 windows-check/package.py
```

构建时仅在源码副本中应用 acceptance-only.patch，限制单条测试会话的访问范围。Start.exe 内固定本次引擎摘要，ZIP 内 VERSION 标明预发布版本、基线提交和引擎 SHA-256。
