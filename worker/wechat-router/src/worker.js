const DEFAULT_TIMEOUT_MS = 5000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/wechat') {
      return new Response('not found', { status: 404 });
    }

    if (request.method === 'GET') {
      if (!await verifyWechatSignature(url.searchParams, env.WECHAT_TOKEN)) {
        return new Response('invalid signature', { status: 403 });
      }
      return new Response(url.searchParams.get('echostr') || '', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }

    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405 });
    }

    if (!await verifyWechatSignature(url.searchParams, env.WECHAT_TOKEN)) {
      return new Response('invalid signature', { status: 403 });
    }

    const xml = await request.text();
    const message = parseWechatMessage(xml);
    const fromUser = message.FromUserName || '';
    const toUser = message.ToUserName || '';
    const content = (message.Content || '').trim();

    const reply = await buildReply(content, env);
    return new Response(textReply(fromUser, toUser, reply), {
      headers: { 'Content-Type': 'application/xml; charset=utf-8' }
    });
  }
};

async function buildReply(content, env) {
  const devices = parseDevices(env.DEVICE_CONFIG);
  if (!devices.length) {
    return '设备入口尚未配置。请在 Worker Secret DEVICE_CONFIG 中配置笔记本和台式机。';
  }

  const results = await Promise.all(devices.map(device => inspectDevice(device)));
  const online = results.filter(item => item.online);
  const offline = results.filter(item => !item.online);
  const title = env.ROUTER_TITLE || 'Codex 设备入口';

  const lines = [
    title,
    '',
    content ? `收到：${content}` : '请选择一个在线设备进入助手。'
  ];

  if (online.length) {
    lines.push('', '在线设备：');
    for (const item of online) {
      lines.push(`${item.label}：${item.url}`);
    }
  }

  if (offline.length) {
    lines.push('', '离线或不可用：');
    for (const item of offline) {
      lines.push(`${item.label}：${item.reason}`);
    }
  }

  lines.push('', '首次打开新设备时，如页面提示等待审批，请在对应电脑管理页批准该手机设备。');
  return lines.join('\n').slice(0, 1800);
}

async function inspectDevice(device) {
  const label = device.label || device.id || device.baseUrl;
  const baseUrl = normalizeBaseUrl(device.baseUrl);
  if (!baseUrl) return { label, online: false, reason: 'baseUrl 未配置' };

  const token = device.token || '';
  const statusUrl = withKey(`${baseUrl}/api/status`, token);
  const status = await fetchJson(statusUrl, { timeoutMs: DEFAULT_TIMEOUT_MS });
  if (!status.ok) {
    return { label, online: false, reason: status.reason };
  }

  const invite = await createInvite(baseUrl, token, device);
  return {
    label,
    online: true,
    status: status.data,
    url: invite.url || `${baseUrl}/app`,
    reason: ''
  };
}

async function createInvite(baseUrl, token, device) {
  if (!token) return { url: `${baseUrl}/app` };

  const response = await fetchJson(withKey(`${baseUrl}/api/admin/invites`, token), {
    timeoutMs: DEFAULT_TIMEOUT_MS,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        permission: device.permission || 'confirm-risky',
        sessionMode: device.sessionMode || 'isolated'
      })
    }
  });

  if (response.ok && response.data?.url) {
    return { url: response.data.url };
  }
  return { url: `${baseUrl}/app` };
}

async function fetchJson(url, { timeoutMs = DEFAULT_TIMEOUT_MS, init = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init.headers || {})
      }
    });
    const text = await response.text();
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    return { ok: true, data: text ? JSON.parse(text) : {} };
  } catch (error) {
    return { ok: false, reason: error?.name === 'AbortError' ? '请求超时' : (error?.message || String(error)) };
  } finally {
    clearTimeout(timer);
  }
}

function parseDevices(value) {
  try {
    const devices = JSON.parse(value || '[]');
    return Array.isArray(devices)
      ? devices
          .map(device => ({
            ...device,
            baseUrl: normalizeBaseUrl(device.baseUrl)
          }))
          .filter(device => device.baseUrl)
      : [];
  } catch {
    return [];
  }
}

function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function withKey(url, key) {
  const target = new URL(url);
  if (key) target.searchParams.set('key', key);
  return target.toString();
}

async function verifyWechatSignature(searchParams, token) {
  if (!token) return false;
  const signature = searchParams.get('signature') || '';
  const timestamp = searchParams.get('timestamp') || '';
  const nonce = searchParams.get('nonce') || '';
  if (!signature || !timestamp || !nonce) return false;

  const raw = [token, timestamp, nonce].sort().join('');
  const digest = await sha1(raw);
  return digest === signature;
}

async function sha1(value) {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(hash)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

function parseWechatMessage(xml) {
  const result = {};
  for (const field of ['ToUserName', 'FromUserName', 'CreateTime', 'MsgType', 'Content', 'Event']) {
    const match = xml.match(new RegExp(`<${field}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${field}>|<${field}>([\\s\\S]*?)</${field}>`));
    if (match) result[field] = match[1] || match[2] || '';
  }
  return result;
}

function textReply(toUser, fromUser, content) {
  return [
    '<xml>',
    `<ToUserName><![CDATA[${toUser}]]></ToUserName>`,
    `<FromUserName><![CDATA[${fromUser}]]></FromUserName>`,
    `<CreateTime>${Math.floor(Date.now() / 1000)}</CreateTime>`,
    '<MsgType><![CDATA[text]]></MsgType>',
    `<Content><![CDATA[${safeCdata(content)}]]></Content>`,
    '</xml>'
  ].join('');
}

function safeCdata(value) {
  return String(value || '').replace(/\]\]>/g, ']]]]><![CDATA[>');
}
