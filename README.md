# WeChat Codex Local Assistant

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-11-0078D4?logo=windows11&logoColor=white)
![Cloudflare Tunnel](https://img.shields.io/badge/Cloudflare-Tunnel-F38020?logo=cloudflare&logoColor=white)
![WeChat](https://img.shields.io/badge/WeChat-Official%20Account-07C160?logo=wechat&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

把手机微信和一个本地 Win11 编程助手连接起来：微信公众号负责唤起入口，网页 PWA 负责连续对话，本机 Node 服务负责桥接 Codex CLI / Codex app-server / Claude Code CLI，并通过 Cloudflare Tunnel 暴露安全的 HTTPS 入口。

这个项目的目标不是把电脑变成裸露的远程 shell，而是做一个有设备授权、权限分级、任务确认、会话记录、文件预览和健康检查的本地 AI 编程助手。

## Features

- 微信公众号入口：个人订阅号也可用，自动回复专属网页助手链接。
- PWA 聊天窗口：支持手机/电脑浏览器和“添加到桌面”使用。
- 多引擎切换：同一聊天界面内按会话切换 Codex / Claude Code。
- Codex app-server 常驻模式：保留上下文，比每条消息启动一次 `codex exec` 更接近桌面 Codex App。
- Claude Code CLI 接入：可配置 DeepSeek、Claude Code 默认模型或其他本地 CLI 配置模型。
- 笔记本 + 台式机双设备：每台电脑独立 tunnel、独立 token、独立会话和工作区。
- 会话管理：会话列表、搜索、继续旧会话、重命名、删除。
- 文件工作台：文件树、文件预览、复制路径、对当前文件发起解释/审查/任务。
- 附件上传：把手机文件上传到本机 `logs/attachments` 后交给助手处理。
- 任务状态面板：显示当前引擎、工作区、在线状态、任务耗时和最近输出。
- 权限分级：只读、普通任务、危险任务二次确认。
- 设备审批：短期邀请链接、设备批准/拒绝/删除、设备名称和权限编辑。
- 运维页面：健康检查、最近错误日志、Cloudflare 状态、一键重启。
- Windows 启动管理：`codex_wechat status/start/restart/stop` 和 `codex_restart` 简化操作。

## Architecture

```mermaid
flowchart LR
  WeChat["WeChat Official Account"] --> Router["Optional Cloudflare Worker Router"]
  Phone["Phone / Desktop Browser / PWA"] --> Tunnel["Cloudflare Tunnel"]
  Router --> Tunnel
  Tunnel --> Node["Node.js bridge on Win11"]
  Node --> Codex["Codex CLI / app-server"]
  Node --> Claude["Claude Code CLI"]
  Node --> FS["Local workdirs"]
  Node --> DB["logs/web-conversations.json"]
  Node --> Devices["logs/web-devices.json"]
```

## Requirements

- Windows 11
- Node.js 20+
- Git and GitHub CLI, only needed for publishing your fork
- Cloudflare account and `cloudflared`
- WeChat Official Account test account or personal subscription account
- Codex CLI installed and logged in
- Optional: Claude Code CLI installed and configured

## Quick Start

```powershell
npm install
Copy-Item .env.example .env
notepad .env
npm run dev
```

Open locally:

```text
http://localhost:3000/app?key=YOUR_WEB_APP_TOKEN
http://localhost:3000/health?key=YOUR_WEB_APP_TOKEN
```

For WeChat callback, use:

```text
https://YOUR_PUBLIC_DOMAIN/wechat
```

`WECHAT_TOKEN` must match the token configured in the WeChat developer console.

## Core Configuration

```env
PORT=3000
DEVICE_NAME=Win 笔记本
APP_NAME=笔记本 Codex 助手
PWA_SHORT_NAME=笔记本Codex

PUBLIC_BASE_URL=https://codex.example.com
WEB_APP_TOKEN=change-this-long-random-token

CODEX_BIN=codex
CODEX_WORKDIR=E:\Wechat\Codex
CODEX_ENGINE=app-server
CODEX_MODEL=gpt-5.5
ALLOW_CODEX_EXEC=true

CLAUDE_BIN=claude
CLAUDE_WORKDIR=E:\Wechat\Claude Code
CLAUDE_MODEL=
CLAUDE_STREAM=true

TASK_PERMISSION_LEVEL=confirm-risky
ASSISTANT_PROJECTS=Codex=E:\Wechat\Codex;Claude Code=E:\Wechat\Claude Code
```

See `.env.example`, `.env.laptop.example`, and `.env.desktop.example` for complete templates.

## Cloudflare Tunnel

Create a named tunnel:

```powershell
cloudflared tunnel login
cloudflared tunnel create codex-wechat
cloudflared tunnel route dns codex-wechat codex.example.com
```

Example `config.yml`:

```yaml
tunnel: <your-tunnel-id>
credentials-file: C:\Users\YOUR_NAME\.cloudflared\<your-tunnel-id>.json

ingress:
  - hostname: codex.example.com
    service: http://localhost:3000
  - service: http_status:404
```

Run it:

```powershell
cloudflared tunnel run codex-wechat
```

## Windows Service Commands

Install startup task:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-startup-task.ps1
```

Daily commands:

```powershell
codex_wechat status
codex_wechat start
codex_wechat restart
codex_wechat stop
codex_restart
```

## Laptop + Desktop Deployment

Use one project copy per Windows machine.

Laptop example:

```env
DEVICE_NAME=Win 笔记本
PUBLIC_BASE_URL=https://codex.xionglang.top
CLOUDFLARED_TUNNEL_NAME=codex-wechat
STARTUP_TASK_NAME=WechatCodexAssistant
WEB_APP_TOKEN=your-laptop-token
CODEX_WORKDIR=E:\Wechat\Codex
CLAUDE_WORKDIR=E:\Wechat\Claude Code
```

Desktop example:

```env
DEVICE_NAME=实验室台式机
PUBLIC_BASE_URL=https://desktop-codex.xionglang.top
CLOUDFLARED_TUNNEL_NAME=codex-wechat-desktop
STARTUP_TASK_NAME=WechatCodexAssistantDesktop
WEB_APP_TOKEN=your-desktop-token
CODEX_WORKDIR=D:\Wechat\Codex
CLAUDE_WORKDIR=D:\Wechat\Claude Code
```

If one WeChat public account should list both assistants, set:

```env
ASSISTANT_LINKS=笔记本=https://codex.xionglang.top/app;台式机=https://desktop-codex.xionglang.top/app
```

Each device keeps its own `logs/`, conversations, approval list, tokens, workdirs, and Cloudflare tunnel.

## WeChat Notes

Personal subscription accounts cannot reliably push long-running task progress and final results through customer-service messages. This project therefore uses the public account as an entry point and lets the user continue the real conversation inside the PWA page.

Recommended greeting:

```text
Hi，我是你的本地 AI 编程助手。

我已直连本地 Win11 电脑，可在网页聊天窗口里按会话切换 Codex 或 Claude Code，用来处理编程、项目分析、文件整理、代码修改、命令执行和问题排查等任务。

由于个人订阅号无法稳定推送长任务进度和最终结果，请点击下面的专属入口，在微信内网页中和我连续对话。
```

## Security

- Never commit `.env`, `.env.backup`, `logs/`, Cloudflare credentials, WeChat secrets, or GitHub tokens.
- Treat `WEB_APP_TOKEN` and invite links as passwords.
- Keep Cloudflare Tunnel bound to `localhost:3000`; do not expose raw local ports directly.
- Use `TASK_PERMISSION_LEVEL=confirm-risky` for daily use.
- Review all destructive operations before approving them.
- Rotate any token that was pasted into chat, logs, or screenshots.

## Project Layout

```text
wechat-codex-local-assistant/
├── src/
│   ├── server.js              # HTTP server, WeChat callback, PWA UI and API
│   └── codex-app-client.js    # Codex app-server WebSocket client
├── scripts/                   # Windows startup/status/restart helpers
├── worker/wechat-router/      # Optional Cloudflare Worker router
├── public/                    # PWA icons
├── codex-app-protocol/        # Vendored protocol references
├── .env.example
├── .env.laptop.example
├── .env.desktop.example
└── README.md
```

## Development

```powershell
npm run dev
npm run check
```

Runtime state is written under `logs/` and intentionally ignored by git.

## License

MIT
