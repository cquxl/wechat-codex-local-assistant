# Laptop Upgrade Notes

Use the current desktop codebase to upgrade the laptop, but keep each machine's
identity and tunnel separate.

## What to Copy

Copy the project code, but do not copy these desktop-specific paths:

```text
.env
logs/
node_modules/
dist/
C:\Users\xionglang\.cloudflared\config.yml
```

The laptop should use `.env.laptop.example` as its starting `.env`.

## Laptop Values

Keep these values on the laptop:

```env
DEVICE_NAME=Win 笔记本
APP_NAME=笔记本 Codex 助手
PWA_SHORT_NAME=笔记本Codex
PUBLIC_BASE_URL=https://codex.xionglang.top
CLOUDFLARED_TUNNEL_NAME=codex-wechat
STARTUP_TASK_NAME=WechatCodexAssistant
```

Set these to the laptop's real local paths and secrets:

```env
WEB_APP_TOKEN=the-laptop-token-used-by-the-worker
WECHAT_TOKEN=the-worker-wechat-token
CODEX_WORKDIR=...
CLAUDE_WORKDIR=...
ASSISTANT_PROJECTS=...
```

## Cloudflared Config

The laptop's Cloudflare Tunnel config should point `codex.xionglang.top` to the
laptop Node service:

```yaml
tunnel: <laptop codex-wechat tunnel id>
credentials-file: C:\Users\xionglang\.cloudflared\<laptop tunnel id>.json

ingress:
  - hostname: codex.xionglang.top
    service: http://localhost:3000
  - service: http_status:404
```

Do not reuse the desktop tunnel id:

```text
8e229cc6-c623-4242-b913-dac2227a7c16
```

## Expected WeChat Behavior

After the Worker router is configured as the WeChat callback:

```text
https://wechat-router.xionglang.top/wechat
```

WeChat replies based on online devices:

```text
台式 Codex：online when desktop-codex.xionglang.top is healthy
笔记本 Codex：online when codex.xionglang.top is healthy
```

If both are online, both invitation links appear.
