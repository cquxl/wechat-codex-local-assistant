# WeChat Codex Router Worker

Cloudflare Worker that receives WeChat Official Account callbacks and replies
with whichever local Codex assistants are online.

## Secrets

Set these Worker secrets:

```powershell
npx wrangler secret put WECHAT_TOKEN
npx wrangler secret put DEVICE_CONFIG
```

`DEVICE_CONFIG` is a JSON array:

```json
[
  {
    "id": "desktop",
    "label": "台式 Codex",
    "baseUrl": "https://desktop-codex.xionglang.top",
    "token": "desktop WEB_APP_TOKEN",
    "permission": "confirm-risky",
    "sessionMode": "isolated"
  },
  {
    "id": "laptop",
    "label": "笔记本 Codex",
    "baseUrl": "https://codex.xionglang.top",
    "token": "laptop WEB_APP_TOKEN",
    "permission": "confirm-risky",
    "sessionMode": "isolated"
  }
]
```

## Deploy

```powershell
cd worker\wechat-router
npx wrangler deploy
```

Then add a Worker route or custom domain:

```text
wechat-router.xionglang.top/*
```

Configure WeChat Official Account:

```text
URL:   https://wechat-router.xionglang.top/wechat
Token: same value as Worker secret WECHAT_TOKEN
Mode:  plaintext or compatible
```
