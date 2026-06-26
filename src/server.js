import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import { CodexAppClient } from './codex-app-client.js';

const port = Number(process.env.PORT || 3000);
const token = process.env.WECHAT_TOKEN || '';
const allowedOpenId = process.env.ALLOWED_OPENID || '';
const codexBin = process.env.CODEX_BIN || 'codex';
const codexWorkdir = process.env.CODEX_WORKDIR || process.cwd();
const codexTimeoutMs = Number(process.env.CODEX_TIMEOUT_MS || 600000);
const codexModel = process.env.CODEX_MODEL || '';
const codexProgressIntervalMs = Number(process.env.CODEX_PROGRESS_INTERVAL_MS || 45000);
const codexMaxProgressMessages = Number(process.env.CODEX_MAX_PROGRESS_MESSAGES || 5);
const codexProgressDelayMs = Number(process.env.CODEX_PROGRESS_DELAY_MS || 12000);
const codexQueueNotice = process.env.CODEX_QUEUE_NOTICE === 'true';
const codexSandbox = process.env.CODEX_SANDBOX || '';
const codexBypassSandbox = process.env.CODEX_BYPASS_SANDBOX === 'true';
const codexEngine = process.env.CODEX_ENGINE || 'app-server';
const codexAppServerEnabled = process.env.CODEX_APP_SERVER_ENABLED !== 'false';
const codexAppServerPort = Number(process.env.CODEX_APP_SERVER_PORT || 47891);
const allowCodexExec = process.env.ALLOW_CODEX_EXEC === 'true';
const codexDisplayMode = process.env.CODEX_DISPLAY_MODE || 'wechat';
const codexTerminal = process.env.CODEX_TERMINAL || 'wt';
const wechatAppId = process.env.WECHAT_APPID || '';
const wechatAppSecret = process.env.WECHAT_APPSECRET || '';
const wechatReplyMode = process.env.WECHAT_REPLY_MODE || 'chat';
const webAppToken = process.env.WEB_APP_TOKEN || '';
const publicBaseUrl = process.env.PUBLIC_BASE_URL || 'https://codex.xionglang.top';
const webAppVersion = '2026-05-07-mobile-composer-v10';
const deviceName = process.env.DEVICE_NAME || '本地 Win11 电脑';
const appName = process.env.APP_NAME || '熊浪的 AI 编程助手';
const pwaShortName = process.env.PWA_SHORT_NAME || 'Codex助手';
const assistantLinks = parseAssistantLinks(process.env.ASSISTANT_LINKS || '');
const taskPermissionLevel = process.env.TASK_PERMISSION_LEVEL || 'confirm-risky';

const claudeBin = process.env.CLAUDE_BIN || 'claude';
const claudeWorkdir = process.env.CLAUDE_WORKDIR || codexWorkdir;
const claudeModel = process.env.CLAUDE_MODEL || '';
const claudeTimeoutMs = Number(process.env.CLAUDE_TIMEOUT_MS || 180000);
const claudePermissionMode = process.env.CLAUDE_PERMISSION_MODE || 'auto';
const claudeMaxBudgetUsd = process.env.CLAUDE_MAX_BUDGET_USD || '';
const claudeEffort = process.env.CLAUDE_EFFORT || '';
const claudeStream = process.env.CLAUDE_STREAM !== 'false';
const claudeBare = process.env.CLAUDE_BARE === 'true';
const claudeAddDirs = parsePathList(process.env.CLAUDE_ADD_DIRS || '');
const assistantProjects = parseProjectList(process.env.ASSISTANT_PROJECTS || '');
const codexModelOptions = [
  'gpt-5.5',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.3-codex',
  'gpt-5.2'
];
const claudeModelOptions = [
  'deepseek-v4-pro',
  'sonnet',
  'opus',
  'claude-sonnet-4-6',
  'claude-opus-4-5'
];

function normalizeEngine(value) {
  const text = String(value || '').trim().toLowerCase();
  if (['claude', 'claude-code', 'claude-cli'].includes(text)) return 'claude-cli';
  if (['codex', 'app-server', 'codex-app-server'].includes(text)) return 'app-server';
  return codexEngine === 'claude-cli' ? 'claude-cli' : 'app-server';
}

function engineLabel(engine) {
  return normalizeEngine(engine) === 'claude-cli' ? 'Claude Code' : 'Codex';
}

function engineModel(engine) {
  return normalizeEngine(engine) === 'claude-cli'
    ? (claudeModel || 'deepseek-v4-pro')
    : (codexModel || 'codex default');
}

function defaultModelForEngine(engine) {
  return normalizeEngine(engine) === 'claude-cli'
    ? (claudeModel || claudeModelOptions[0])
    : (codexModel || codexModelOptions[0]);
}

function modelOptionsForEngine(engine) {
  return normalizeEngine(engine) === 'claude-cli' ? claudeModelOptions : codexModelOptions;
}

function normalizeModelForEngine(engine, value) {
  const model = String(value || '').trim();
  if (!model) return defaultModelForEngine(engine);
  const options = modelOptionsForEngine(engine);
  return options.includes(model) ? model : defaultModelForEngine(engine);
}

function engineWorkdir(engine) {
  return normalizeEngine(engine) === 'claude-cli' ? claudeWorkdir : codexWorkdir;
}

function parseProjectList(value) {
  const items = String(value || '')
    .split(';')
    .map(item => item.trim())
    .filter(Boolean);
  const projects = [];
  for (const item of items) {
    const separator = item.indexOf('=');
    const name = separator >= 0 ? item.slice(0, separator).trim() : '';
    const workdir = separator >= 0 ? item.slice(separator + 1).trim() : item;
    if (!workdir) continue;
    projects.push({
      id: sanitizeProjectId(name || path.basename(workdir) || `project-${projects.length + 1}`),
      name: name || path.basename(workdir) || workdir,
      workdir
    });
  }
  const defaults = [
    { id: 'codex', name: 'Codex 工作区', workdir: codexWorkdir },
    { id: 'claude', name: 'Claude 工作区', workdir: claudeWorkdir }
  ];
  for (const item of defaults) {
    if (item.workdir && !projects.some(project => project.workdir.toLowerCase() === item.workdir.toLowerCase())) {
      projects.push(item);
    }
  }
  return projects;
}

function parseAssistantLinks(value) {
  return String(value || '')
    .split(';')
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => {
      const separator = item.indexOf('=');
      const label = separator >= 0 ? item.slice(0, separator).trim() : '';
      const url = separator >= 0 ? item.slice(separator + 1).trim() : item;
      return url ? { label: label || '助手入口', url } : null;
    })
    .filter(Boolean);
}

function parsePathList(value) {
  return String(value || '')
    .split(';')
    .map(item => item.trim())
    .filter(Boolean);
}

function needsWindowsCommandShell(command) {
  return process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(command || ''));
}

function spawnCli(command, args, options = {}) {
  if (needsWindowsCommandShell(command)) {
    const commandLine = [quoteCmdArg(command), ...args.map(quoteCmdArg)].join(' ');
    return spawn(commandLine, {
      ...options,
      shell: true
    });
  }
  return spawn(command, args, {
    ...options,
    shell: false
  });
}

async function resolveCliCommand(configuredCommand, fallbackCommand) {
  const configured = String(configuredCommand || '').trim() || fallbackCommand;
  const configuredResult = await commandExists(configured);
  if (configuredResult.ok) return configuredResult.path || configured;

  if (fallbackCommand && configured.toLowerCase() !== String(fallbackCommand).toLowerCase()) {
    const fallbackResult = await commandExists(fallbackCommand);
    if (fallbackResult.ok) {
      console.warn(`[cli] ${configured} not found; falling back to ${fallbackResult.path || fallbackCommand}`);
      return fallbackResult.path || fallbackCommand;
    }
  }

  return configured;
}

async function refreshCodexAppClientCommand() {
  codexAppClient.codexBin = await resolveCliCommand(codexBin, 'codex');
}

function sanitizeProjectId(value) {
  return String(value || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'project';
}

function getProject(projectId, engine = codexEngine) {
  const cleanId = sanitizeProjectId(projectId);
  return assistantProjects.find(project => project.id === cleanId) ||
    assistantProjects.find(project => project.id === (normalizeEngine(engine) === 'claude-cli' ? 'claude' : 'codex')) ||
    assistantProjects[0] ||
    { id: 'default', name: '默认工作区', workdir: engineWorkdir(engine) };
}

function normalizeRelativeFilePath(value) {
  return String(value || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(part => part && part !== '.' && part !== '..')
    .join('/');
}

function resolveProjectPath(projectId, relativePath, engine = codexEngine) {
  const project = getProject(projectId, engine);
  const root = path.resolve(project.workdir);
  const cleanRelative = normalizeRelativeFilePath(relativePath);
  const target = path.resolve(root, cleanRelative);
  const rootLower = root.toLowerCase();
  const targetLower = target.toLowerCase();
  if (targetLower !== rootLower && !targetLower.startsWith(rootLower + path.sep.toLowerCase())) {
    throw new Error('path is outside project workdir');
  }
  return { project, root, relativePath: cleanRelative, target };
}

function formatRelativePathForClient(root, target) {
  const relative = path.relative(root, target).replace(/\\/g, '/');
  return relative === '' ? '' : relative;
}

let accessTokenCache = null;

const parser = new XMLParser({ ignoreAttributes: false });
const builder = new XMLBuilder({ ignoreAttributes: false, cdataPropName: '__cdata' });
const sessionStateFile = path.join(process.cwd(), 'logs', 'codex-session.json');
const webConversationsFile = path.join(process.cwd(), 'logs', 'web-conversations.json');
const webAccessFile = path.join(process.cwd(), 'logs', 'web-access.json');
const adminAuditFile = path.join(process.cwd(), 'logs', 'admin-audit.json');
const attachmentsDir = path.join(process.cwd(), 'logs', 'attachments');
const restartScriptFile = path.join(process.cwd(), 'scripts', 'restart-background.ps1');
const deviceCookieName = 'codex_device';
const adminCookieName = 'codex_admin';
const inviteTtlMs = Number(process.env.WEB_INVITE_TTL_MS || 24 * 60 * 60 * 1000);
const adminSessionTtlMs = Number(process.env.ADMIN_SESSION_TTL_MS || 7 * 24 * 60 * 60 * 1000);
const userQueues = new Map();
const codexAppClient = new CodexAppClient({
  codexBin,
  workdir: codexWorkdir,
  port: codexAppServerPort,
  model: codexModel || null,
  sandbox: codexSandbox || 'danger-full-access',
  approvalPolicy: 'never',
  turnTimeoutMs: codexTimeoutMs,
  onLog: logCodexAppServer
});

function logCodexAppServer(message) {
  if (!message) return;
  if (message.includes('<html>') || message.includes('<svg') || message.length > 2000) {
    const firstLine = message.split(/\r?\n/, 1)[0];
    console.log(`${firstLine} ... <suppressed long app-server log>`);
    return;
  }
  console.log(message);
}

function verifyWechatSignature(query) {
  if (!token) return false;
  const { signature, timestamp, nonce } = query;
  if (!signature || !timestamp || !nonce) return false;

  const digest = sha1([token, timestamp, nonce].sort().join(''));
  if (digest.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(signature));
}

function sha1(value) {
  return crypto.createHash('sha1')
    .update(value)
    .digest('hex');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => {
      chunks.push(chunk);
      const total = chunks.reduce((sum, buf) => sum + buf.length, 0);
      if (total > 1024 * 1024) {
        req.destroy(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (process.env.DEBUG_WECHAT_XML === 'true') {
        const hex = buf.toString('hex').slice(0, 200);
        console.log(`[readBody] raw (${buf.length} bytes): ${hex}`);
        console.log(`[readBody] utf8: ${buf.toString('utf8').slice(0, 200)}`);
      }
      resolve(buf.toString('utf8'));
    });
    req.on('error', reject);
  });
}

function textReply(toUser, fromUser, content) {
  return builder.build({
    xml: {
      ToUserName: { __cdata: toUser },
      FromUserName: { __cdata: fromUser },
      CreateTime: Math.floor(Date.now() / 1000),
      MsgType: { __cdata: 'text' },
      Content: { __cdata: content.slice(0, 1800) }
    }
  });
}

function assistantAppUrl() {
  const url = new URL('/app', publicBaseUrl);
  if (webAppToken) url.searchParams.set('key', webAppToken);
  return url.toString();
}

function healthPageUrl() {
  const url = new URL('/health', publicBaseUrl);
  if (webAppToken) url.searchParams.set('key', webAppToken);
  return url.toString();
}

function assistantLinkText() {
  if (assistantLinks.length) {
    return assistantLinks
      .map(link => `${link.label}：${link.url}`)
      .join('\n');
  }
  return `${deviceName}助手：${assistantAppUrl()}`;
}

function assistantIntroText() {
  return [
    `Hi，我是${appName}。`,
    '',
    `当前入口直连：${deviceName}。你可以在网页聊天窗口里按会话切换 Codex 或 Claude Code，用来处理编程、项目分析、文件整理、代码修改、命令执行和问题排查等任务。`,
    '',
    `Codex 模型：${codexModel || 'Codex 默认模型'}`,
    `Codex 工作目录：${codexWorkdir}`,
    `Claude Code 模型：${claudeModel || 'DeepSeek V4 Pro'}`,
    `Claude Code 工作目录：${claudeWorkdir}`,
    `默认引擎：${engineLabel(codexEngine)}`,
    '',
    '请选择入口：',
    '',
    assistantLinkText(),
    '',
    `${deviceName}健康检查：`,
    healthPageUrl(),
    '',
    '进入助手后可保留会话记录、创建新会话、继续旧会话；右上角下拉框可切换 Codex / Claude；左侧会话可右键或长按进行重命名、删除。'
  ].join('\n');
}

async function assistantIntroTextWithInvite(fromUser = '') {
  const invite = await createInvite(fromUser ? `wechat:${fromUser}` : 'wechat');
  return [
    `Hi，我是${appName}。`,
    '',
    `当前入口直连：${deviceName}。你可以在网页聊天窗口里按会话切换 Codex 或 Claude Code，用来处理编程、项目分析、文件整理、代码修改、命令执行和问题排查等任务。`,
    '',
    `Codex 模型：${codexModel || 'Codex 默认模型'}`,
    `Codex 工作目录：${codexWorkdir}`,
    `Claude Code 模型：${claudeModel || 'DeepSeek V4 Pro'}`,
    `Claude Code 工作目录：${claudeWorkdir}`,
    `默认引擎：${engineLabel(codexEngine)}`,
    '',
    `当前设备（${deviceName}）的短期邀请入口：`,
    '',
    inviteUrl(invite),
    ...(assistantLinks.length ? ['', '其他入口：', assistantLinkText()] : []),
    '',
    '进入助手后可保留会话记录、创建新会话、继续旧会话；右上角下拉框可切换 Codex / Claude；左侧会话可右键或长按进行重命名、删除。',
    '',
    '如果这是新设备，页面会提示等待审批；请在电脑端管理页批准后继续使用。'
  ].join('\n');
}

function isHighRiskPrompt(prompt) {
  const highRiskPatterns = [
    /reset\s+--hard/i,
    /remove-item/i,
    /\brm\s+-rf\b/i,
    /格式化/,
    /删除.*全部/,
    /清空/,
    /转账/,
    /付款/,
    /发邮件/,
    /上传.*密钥/,
    /生产环境.*部署/
  ];
  return highRiskPatterns.some(pattern => pattern.test(prompt));
}

function classifyTaskRisk(prompt) {
  const text = String(prompt || '');
  if (isHighRiskPrompt(text)) {
    return {
      level: 'high',
      label: '高风险任务',
      reason: '包含删除、清空、付款、发邮件、生产部署或敏感信息相关操作。'
    };
  }

  const writePatterns = [
    /修改/,
    /改一下/,
    /修复/,
    /创建/,
    /新建/,
    /写入/,
    /保存/,
    /替换/,
    /重命名/,
    /移动/,
    /安装/,
    /执行/,
    /运行/,
    /npm\s+(install|i|run)/i,
    /git\s+(commit|push|pull|merge|rebase)/i,
    /powershell|cmd|bash|脚本|命令/i
  ];
  if (writePatterns.some(pattern => pattern.test(text))) {
    return {
      level: 'medium',
      label: '需要确认的任务',
      reason: '可能修改文件、安装依赖、运行命令或改变本机状态。'
    };
  }

  return {
    level: 'low',
    label: '低风险任务',
    reason: '看起来主要是读取、总结、解释或问答。'
  };
}

function taskPermissionDecision(prompt, confirmed = false) {
  return taskPermissionDecisionForLevel(prompt, confirmed, taskPermissionLevel);
}

function normalizeDevicePermission(value) {
  const text = String(value || '').trim().toLowerCase();
  if (['readonly', 'read-only', 'safe-readonly', '只读'].includes(text)) return 'readonly';
  if (['full', 'trusted', '完全信任'].includes(text)) return 'full';
  return 'confirm-risky';
}

function devicePermissionLabel(value) {
  const permission = normalizeDevicePermission(value);
  if (permission === 'readonly') return '只读问答';
  if (permission === 'full') return '完全信任';
  return '普通任务';
}

function normalizeDeviceSessionMode(value) {
  const text = String(value || '').trim().toLowerCase();
  if (['shared', 'personal-shared', 'owner', '个人共享'].includes(text)) return 'shared';
  if (['temporary', 'temp', 'private', '临时会话'].includes(text)) return 'temporary';
  return 'isolated';
}

function deviceSessionModeLabel(value) {
  const mode = normalizeDeviceSessionMode(value);
  if (mode === 'shared') return '个人共享';
  if (mode === 'temporary') return '临时会话';
  return '设备独立';
}

function taskPermissionDecisionForLevel(prompt, confirmed = false, level = taskPermissionLevel) {
  const risk = classifyTaskRisk(prompt);
  const permission = normalizeDevicePermission(level);
  if (permission === 'full') return { action: 'allow', risk, permission };
  if (permission === 'readonly' && risk.level !== 'low') {
    return { action: 'block', risk, permission, message: '当前设备权限为“只读问答”，只允许低风险读取、总结、解释类任务。请在管理页提升此设备权限后再执行。' };
  }
  if (permission === 'confirm-risky' && risk.level !== 'low' && !confirmed) {
    return { action: 'confirm', risk, permission };
  }
  return { action: 'allow', risk, permission };
}

async function getWechatAccessToken() {
  if (!wechatAppId || !wechatAppSecret) return null;
  if (accessTokenCache && accessTokenCache.expiresAt > Date.now() + 60_000) {
    return accessTokenCache.token;
  }

  const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
  url.searchParams.set('grant_type', 'client_credential');
  url.searchParams.set('appid', wechatAppId);
  url.searchParams.set('secret', wechatAppSecret);

  const response = await fetch(url);
  const data = await response.json();
  if (!data.access_token) {
    throw new Error(`Failed to get WeChat access_token: ${JSON.stringify(data)}`);
  }

  accessTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 7200) * 1000
  };
  return accessTokenCache.token;
}

async function sendWechatText(openId, content) {
  const accessToken = await getWechatAccessToken();
  if (!accessToken) {
    console.log('[wechat] async result:', content);
    return;
  }

  const chunks = splitWechatText(content);
  for (const [index, chunk] of chunks.entries()) {
    const url = new URL('https://api.weixin.qq.com/cgi-bin/message/custom/send');
    url.searchParams.set('access_token', accessToken);

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        touser: openId,
        msgtype: 'text',
        text: { content: chunks.length > 1 ? `(${index + 1}/${chunks.length})\n${chunk}` : chunk }
      })
    });

    const data = await response.json();
    if (data.errcode !== 0) {
      console.error('[wechat] custom send failed:', data);
      return;
    }
    console.log(`[wechat] custom send ok (${index + 1}/${chunks.length})`);
  }
}

function splitWechatText(content) {
  const text = String(content || '').trim() || '<empty>';
  const maxLength = 1600;
  const naturalParts = splitNaturalText(text, maxLength);
  if (naturalParts.length) return naturalParts;

  const chunks = [];
  for (let index = 0; index < text.length; index += maxLength) {
    chunks.push(text.slice(index, index + maxLength));
  }
  return chunks;
}

function splitNaturalText(text, maxLength) {
  if (text.length <= maxLength) return [text];

  const blocks = text
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean);

  if (blocks.length <= 1) return [];

  const chunks = [];
  let current = '';
  for (const block of blocks) {
    if (block.length > maxLength) return [];
    const next = current ? `${current}\n\n${block}` : block;
    if (next.length > maxLength) {
      chunks.push(current);
      current = block;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function runCodex(prompt, sessionId = null, model = '') {
  return new Promise(async (resolve) => {
    console.log(`[codex] starting task in ${codexWorkdir}`);

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'wechat-codex-'));
    const lastMessageFile = path.join(tempDir, 'last-message.txt');
    const command = await resolveCliCommand(codexBin, 'codex');
    const args = sessionId
      ? ['exec', 'resume', ...codexResumeOptions(model), '--output-last-message', lastMessageFile, sessionId, prompt]
      : ['exec', ...codexExecOptions(model), '--color', 'never', '--output-last-message', lastMessageFile, prompt];
    const child = spawnCli(command, args, {
      cwd: codexWorkdir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NO_COLOR: '1'
      }
    });

    let output = '';
    let errorOutput = '';
    const timer = setTimeout(() => {
      child.kill();
      rm(tempDir, { recursive: true, force: true }).catch(() => {});
      resolve({ text: 'Codex task timed out.', sessionId });
    }, codexTimeoutMs);

    child.stdout.on('data', data => {
      output += data.toString();
    });
    child.stderr.on('data', data => {
      errorOutput += data.toString();
    });
    child.on('error', error => {
      clearTimeout(timer);
      console.error('[codex] failed to start:', error);
      rm(tempDir, { recursive: true, force: true }).catch(() => {});
      resolve({ text: `Failed to start Codex: ${error.message}`, sessionId });
    });
    child.on('close', async code => {
      clearTimeout(timer);
      const combinedOutput = [output, errorOutput].join('\n');
      const nextSessionId = extractSessionId(combinedOutput) || sessionId;
      const lastMessage = await readFile(lastMessageFile, 'utf8').catch(() => '');
      const text = lastMessage.trim() || output.trim() || summarizeCodexError(errorOutput) || `Codex exited with code ${code}.`;
      console.log(`[codex] finished with code ${code}`);
      if (text) console.log(`[codex] output:\n${text.slice(0, 4000)}`);
      if (errorOutput.trim()) console.log(`[codex] stderr:\n${errorOutput.slice(0, 2000)}`);
      rm(tempDir, { recursive: true, force: true }).catch(() => {});
      resolve({ text: text || `Codex exited with code ${code}.`, sessionId: nextSessionId });
    });
  });
}

function runClaudeCode(prompt, sessionId, isNew, callbacks = {}, workdir = claudeWorkdir, model = '') {
  return new Promise(async (resolve) => {
    const startedAt = Date.now();
    console.log(`[claude] starting task in ${workdir}`);
    const command = await resolveCliCommand(claudeBin, 'claude');

    const args = claudeStream
      ? ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
      : ['-p', prompt, '--output-format', 'text'];
    if (isNew) {
      args.push('--session-id', sessionId);
    } else {
      args.push('--resume', sessionId);
    }
    const selectedModel = normalizeModelForEngine('claude-cli', model || claudeModel);
    if (selectedModel) args.push('--model', selectedModel);
    const addDirs = Array.from(new Set([...claudeAddDirs, attachmentsDir]));
    if (addDirs.length) args.push('--add-dir', ...addDirs);
    if (claudePermissionMode) args.push('--permission-mode', claudePermissionMode);
    if (claudeMaxBudgetUsd) args.push('--max-budget-usd', claudeMaxBudgetUsd);
    if (claudeEffort) args.push('--effort', claudeEffort);
    if (claudeBare) args.push('--bare');

    const child = spawnCli(command, args, {
      cwd: workdir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NO_COLOR: '1'
      }
    });

    let output = '';
    let rawOutput = '';
    let errorOutput = '';
    let lineBuffer = '';
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const timer = setTimeout(() => {
      child.kill();
      resolve({ text: 'Claude Code task timed out.', sessionId });
    }, claudeTimeoutMs);

    child.stdout.on('data', data => {
      const chunk = stdoutDecoder.write(data);
      rawOutput += chunk;
      if (!claudeStream) {
        output += chunk;
        return;
      }
      lineBuffer += chunk;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() || '';
      for (const line of lines) {
        handleClaudeStreamLine(line, callbacks, value => {
          output += value;
        });
      }
    });
    child.stderr.on('data', data => {
      errorOutput += stderrDecoder.write(data);
    });
    child.on('error', error => {
      clearTimeout(timer);
      console.error('[claude] failed to start:', error);
      resolve({ text: `Failed to start Claude Code: ${error.message}`, sessionId });
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (claudeStream) {
        const remaining = stdoutDecoder.end();
        if (remaining) {
          rawOutput += remaining;
          lineBuffer += remaining;
        }
        if (lineBuffer.trim()) {
          handleClaudeStreamLine(lineBuffer, callbacks, value => {
            output += value;
          });
        }
      } else {
        const remaining = stdoutDecoder.end();
        rawOutput += remaining;
        output += remaining;
      }
      errorOutput += stderrDecoder.end();
      const parsedRaw = claudeStream ? extractClaudeTextFromRawStream(rawOutput) : '';
      const text = output.trim()
        || parsedRaw
        || errorOutput.trim()
        || (code === 0
          ? 'Claude Code 本轮没有返回可显示文本。附件已经上传成功，但当前模型/CLI 可能没有输出图片解析结果；请换成文字文件，或改用支持图片视觉的模型后再试。'
          : `Claude Code exited with code ${code}.`);
      console.log(`[claude] finished with code ${code} in ${Date.now() - startedAt}ms`);
      if (text) console.log(`[claude] output:\n${text.slice(0, 4000)}`);
      if (!output.trim() && rawOutput.trim()) console.log(`[claude] raw stdout:\n${rawOutput.slice(0, 4000)}`);
      if (errorOutput.trim()) console.log(`[claude] stderr:\n${errorOutput.slice(0, 2000)}`);
      resolve({ text: text || `Claude Code exited with code ${code}.`, sessionId });
    });
  });
}

function handleClaudeStreamLine(line, callbacks, appendText) {
  const raw = String(line || '').trim();
  if (!raw) return;

  let message;
  try {
    message = parseClaudeStreamJsonLine(raw);
  } catch {
    return;
  }

  if (message.type === 'system' && message.subtype === 'status' && message.status) {
    callbacks.onProgress?.(`Claude Code ${message.status}`);
    return;
  }

  if (message.type === 'stream_event') {
    const event = message.event || {};
    const delta = event.delta || {};
    if (event.type === 'content_block_delta' && delta.type === 'text_delta' && delta.text) {
      appendText(delta.text);
      callbacks.hasTextDelta = true;
      callbacks.onDelta?.(delta.text);
      return;
    }
    if (event.type === 'content_block_delta' && delta.type === 'thinking_delta') {
      callbacks.onProgress?.('Claude Code 正在思考。');
      return;
    }
    if (event.type === 'content_block_start' && event.content_block?.type === 'thinking') {
      callbacks.onProgress?.('Claude Code 正在思考。');
      return;
    }
    if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
      callbacks.onProgress?.(`正在调用工具：${event.content_block.name || 'tool'}`);
      return;
    }
    if (event.type === 'message_stop') {
      callbacks.onProgress?.('Claude Code 正在收尾。');
      return;
    }
  }

  if (message.type === 'assistant' && !callbacks.hasTextDelta) {
    const text = extractClaudeAssistantText(message.message, false);
    if (text) {
      appendText(text);
      callbacks.hasTextDelta = true;
      callbacks.onDelta?.(text);
      return;
    }
    const fallbackText = extractClaudeAssistantText(message.message, true);
    if (fallbackText) {
      callbacks.fallbackText = fallbackText;
    }
  }

  if (message.type === 'result' && message.result && !callbacks.hasTextDelta) {
    appendText(String(message.result));
    callbacks.hasTextDelta = true;
    return;
  }

  if (message.type === 'result' && !callbacks.hasTextDelta && callbacks.fallbackText) {
    appendText(callbacks.fallbackText);
    callbacks.hasTextDelta = true;
  }
}

function parseClaudeStreamJsonLine(raw) {
  const text = String(raw || '').trim().replace(/^data:\s*/, '');
  return JSON.parse(text);
}

function extractClaudeTextFromRawStream(rawOutput) {
  const chunks = [];
  for (const line of String(rawOutput || '').split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    let message;
    try {
      message = parseClaudeStreamJsonLine(raw);
    } catch {
      continue;
    }
    const direct = extractClaudeAssistantText(message, false);
    if (direct) chunks.push(direct);
    const nested = extractClaudeAssistantText(message.message, false);
    if (nested) chunks.push(nested);
    if (typeof message.result === 'string' && message.result.trim()) chunks.push(message.result.trim());
    if (message.result && typeof message.result === 'object') {
      const resultText = extractClaudeAssistantText(message.result, false)
        || extractClaudeAssistantText(message.result.message, false)
        || (typeof message.result.text === 'string' ? message.result.text : '');
      if (resultText.trim()) chunks.push(resultText.trim());
    }
    const event = message.event || {};
    const deltaText = event.delta?.text || event.content_block?.text;
    if (typeof deltaText === 'string' && deltaText.trim()) chunks.push(deltaText);
  }
  return chunks.join('').trim();
}

function extractClaudeAssistantText(message, includeThinking = false) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  const textBlocks = blocks
    .map(block => {
      if (!block || typeof block !== 'object') return '';
      if (block.type === 'text') return block.text || '';
      if (typeof block.text === 'string') return block.text;
      return '';
    })
    .filter(Boolean);
  if (textBlocks.length) return textBlocks.join('\n').trim();
  if (!includeThinking) return '';

  const thinkingBlocks = blocks
    .map(block => typeof block?.thinking === 'string' ? extractFinalThinkingAnswer(block.thinking) : '')
    .filter(Boolean);
  return thinkingBlocks.join('\n').trim();
}

function extractFinalThinkingAnswer(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const parts = text
    .split(/\n{2,}/)
    .map(part => part.trim())
    .filter(Boolean);
  return parts.at(-1) || text;
}

async function runConversationTurn(openId, prompt) {
  if (codexEngine === 'app-server') {
    return runAppServerConversationTurn(openId, prompt);
  }
  if (codexEngine === 'claude-cli') {
    return runClaudeConversationTurn(openId, prompt);
  }

  let progressCount = 0;
  const progressTimer = setInterval(() => {
    progressCount += 1;
    if (progressCount > codexMaxProgressMessages) {
      clearInterval(progressTimer);
      return;
    }
    sendWechatText(openId, `Codex 还在处理第 ${progressCount} 轮，请稍等。`).catch(error => {
      console.error('[wechat] progress send failed:', error);
    });
  }, codexProgressIntervalMs);

  const state = await readSessionState();
  try {
    const current = state[openId] || {};
    const result = await runCodex(prompt, current.sessionId || null);
    if (result.sessionId) {
      state[openId] = {
        sessionId: result.sessionId,
        updatedAt: new Date().toISOString(),
        workdir: codexWorkdir
      };
      await writeSessionState(state);
    }
    return result.text;
  } finally {
    clearInterval(progressTimer);
  }
}

async function runClaudeConversationTurn(openId, prompt) {
  const state = await readSessionState();
  const current = state[openId] || {};
  const isNew = !current.sessionId;
  const sessionId = current.sessionId || crypto.randomUUID();

  const result = await runClaudeCode(prompt, sessionId, isNew);

  state[openId] = {
    sessionId: result.sessionId,
    updatedAt: new Date().toISOString(),
    workdir: claudeWorkdir,
    engine: 'claude-cli'
  };
  await writeSessionState(state);

  return result.text;
}

async function runAppServerConversationTurn(openId, prompt) {
  if (!codexAppServerEnabled) {
    const state = await readSessionState();
    const current = state[openId] || {};
    const result = await runCodex(prompt, current.sessionId || null);
    state[openId] = {
      ...current,
      sessionId: result.sessionId || current.sessionId || null,
      updatedAt: new Date().toISOString(),
      workdir: codexWorkdir,
      engine: 'app-server',
      transport: 'codex-cli'
    };
    await writeSessionState(state);
    return result.text;
  }
  const state = await readSessionState();
  const current = state[openId] || {};
  let threadId = current.threadId;
  const progress = createWechatProgressReporter(openId);

  if (!threadId) {
    await refreshCodexAppClientCommand();
    threadId = await codexAppClient.startThread();
    state[openId] = {
      ...current,
      threadId,
      updatedAt: new Date().toISOString(),
      workdir: codexWorkdir,
      engine: 'app-server'
    };
    await writeSessionState(state);
  }

  const result = await sendAppServerTurnWithThreadRecovery(openId, state, threadId, prompt, progress);
  threadId = result.threadId;

  state[openId] = {
    ...state[openId],
    threadId,
    updatedAt: new Date().toISOString(),
    workdir: codexWorkdir,
    engine: 'app-server'
  };
  await writeSessionState(state);

  return result.text.trim() || '这一轮已完成。';
}

async function runAppServerWebConversationTurn(sessionKey, prompt, onProgress, workdir = codexWorkdir, model = '') {
  if (!codexAppServerEnabled) {
    onProgress?.('app-server 已关闭，使用 Codex CLI 执行。');
    const state = await readSessionState();
    const current = state[sessionKey] || {};
    let heartbeatCount = 0;
    const heartbeat = setInterval(() => {
      heartbeatCount += 1;
      onProgress?.(`Codex CLI 仍在处理，请稍等（${heartbeatCount * 15}s）。`);
    }, 15000);
    try {
      const result = await runCodex(prompt, current.sessionId || null, model);
      state[sessionKey] = {
        ...current,
        sessionId: result.sessionId || current.sessionId || null,
        updatedAt: new Date().toISOString(),
        workdir,
        engine: 'app-server',
        surface: 'web',
        transport: 'codex-cli'
      };
      await writeSessionState(state);
      return result.text?.trim() || '这一轮已完成。';
    } finally {
      clearInterval(heartbeat);
    }
  }
  const state = await readSessionState();
  const current = state[sessionKey] || {};
  let threadId = current.threadId;

  try {
    if (!threadId) {
      await refreshCodexAppClientCommand();
      threadId = await codexAppClient.startThread(workdir);
      state[sessionKey] = {
        ...current,
        threadId,
        updatedAt: new Date().toISOString(),
        workdir,
        engine: 'app-server',
        surface: 'web'
      };
      await writeSessionState(state);
    }

    const result = await sendAppServerTurnWithThreadRecovery(sessionKey, state, threadId, prompt, onProgress, workdir);
    state[sessionKey] = {
      ...state[sessionKey],
      threadId: result.threadId,
      updatedAt: new Date().toISOString(),
      workdir,
      engine: 'app-server',
      surface: 'web'
    };
    await writeSessionState(state);
    return result.text.trim() || '这一轮已完成。';
  } catch (error) {
    onProgress?.('app-server 不稳定，正在切换到 Codex CLI 兜底执行。');
    const current = state[sessionKey] || {};
    const fallback = await runCodex(prompt, current.sessionId || null, model);
    state[sessionKey] = {
      ...current,
      sessionId: fallback.sessionId || current.sessionId || null,
      updatedAt: new Date().toISOString(),
      workdir,
      engine: 'app-server',
      surface: 'web',
      transport: 'codex-cli'
    };
    await writeSessionState(state);
    return fallback.text?.trim() || `app-server failed: ${error.message || error}`;
  }
}

async function runClaudeWebConversationTurn(sessionKey, prompt, onProgress, workdir = claudeWorkdir, model = '') {
  const state = await readSessionState();
  const current = state[sessionKey] || {};
  const isNew = !current.sessionId;
  const sessionId = current.sessionId || crypto.randomUUID();

  onProgress?.('Claude Code 正在处理。');
  const result = await runClaudeCode(prompt, sessionId, isNew, {
    onProgress,
    onDelta: delta => onProgress?.({ type: 'delta', data: delta })
  }, workdir, model);

  state[sessionKey] = {
    ...current,
    sessionId: result.sessionId,
    updatedAt: new Date().toISOString(),
    workdir,
    engine: 'claude-cli',
    surface: 'web'
  };
  await writeSessionState(state);
  return result.text.trim() || '这一轮已完成。';
}

async function sendAppServerTurnWithThreadRecovery(openId, state, threadId, prompt, progress, workdir = codexWorkdir) {
  try {
    const text = await sendAppServerTurn(threadId, prompt, progress, workdir);
    return { threadId, text };
  } catch (error) {
    if (!isThreadNotFoundError(error)) throw error;

    console.log(`[codex] saved thread missing, starting a new app-server thread for ${openId}`);
    await refreshCodexAppClientCommand();
    const nextThreadId = await codexAppClient.startThread(workdir);
    state[openId] = {
      ...(state[openId] || {}),
      threadId: nextThreadId,
      updatedAt: new Date().toISOString(),
      workdir,
      engine: 'app-server'
    };
    await writeSessionState(state);

    const text = await sendAppServerTurn(nextThreadId, prompt, progress, workdir);
    return { threadId: nextThreadId, text };
  }
}

function sendAppServerTurn(threadId, prompt, progress, workdir = codexWorkdir) {
  return codexAppClient.sendTurn(threadId, prompt, {
    onProgress: message => {
      progress(message);
    },
    onDelta: () => {},
    workdir
  });
}

function isThreadNotFoundError(error) {
  return /thread not found/i.test(String(error?.message || error));
}

function createWechatProgressReporter(openId) {
  let lastMessage = '';
  let lastSentAt = 0;
  let count = 0;
  const startedAt = Date.now();
  return message => {
    if (Date.now() - startedAt < codexProgressDelayMs) return;
    const text = compactProgressText(message);
    if (!text || text === lastMessage) return;
    const now = Date.now();
    if (now - lastSentAt < 6000) return;
    if (count >= codexMaxProgressMessages) return;
    lastMessage = text;
    lastSentAt = now;
    count += 1;
    sendWechatText(openId, `↳ response ${count}/${codexMaxProgressMessages}: ${text}`).catch(error => {
      console.error('[wechat] progress send failed:', error);
    });
  };
}

function compactProgressText(message) {
  const text = String(message || '').trim();
  if (!text) return '';
  const reconnecting = text.match(/Reconnecting\.\.\.\s*(\d+)\/(\d+)/i);
  if (reconnecting) return `reconnecting ${reconnecting[1]}/${reconnecting[2]}`;
  if (text.includes('开始处理')) return 'started';
  if (text.includes('正在思考')) return 'thinking';
  if (text.includes('正在生成回复')) return 'writing';
  if (text.startsWith('exec ')) return text.slice(0, 120);
  if (text.includes('正在执行命令')) return `exec ${text.split('：').slice(1).join('：')}`.slice(0, 120);
  if (text.includes('命令完成')) return `done`;
  if (text.includes('正在调用工具')) return `tool ${text.split('：').slice(1).join('：')}`.slice(0, 120);
  if (text.includes('工具完成')) return `tool done ${text.split('：').slice(1).join('：')}`.slice(0, 120);
  return text.slice(0, 120);
}

function webProgressReporter(sendEvent) {
  let lastMessage = '';
  let lastSentAt = 0;
  let count = 0;
  const startedAt = Date.now();
  return message => {
    if (message && typeof message === 'object' && message.type) {
      sendEvent(message.type, message.data || '');
      return;
    }
    if (Date.now() - startedAt < 500) return;
    const text = compactProgressText(message);
    if (!text || text === lastMessage) return;
    const now = Date.now();
    if (now - lastSentAt < 1200) return;
    if (count >= 20) return;
    lastMessage = text;
    lastSentAt = now;
    count += 1;
    sendEvent('progress', `response ${count}: ${text}`);
  };
}

async function resetConversation(openId) {
  const state = await readSessionState();
  delete state[openId];
  await writeSessionState(state);
}

async function resetWebConversationSessions(userKey, conversationId) {
  const state = await readSessionState();
  const suffix = `:${conversationId}`;
  const prefix = `web:${userKey}:`;
  for (const key of Object.keys(state)) {
    if (key.startsWith(prefix) && key.endsWith(suffix)) delete state[key];
  }
  await writeSessionState(state);
}

async function parseJsonBody(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

async function readWebAccessState() {
  const raw = await readFile(webAccessFile, 'utf8').catch(() => '{}');
  try {
    const parsed = JSON.parse(raw);
    return {
      invites: parsed && typeof parsed.invites === 'object' ? parsed.invites : {},
      devices: parsed && typeof parsed.devices === 'object' ? parsed.devices : {}
    };
  } catch {
    return { invites: {}, devices: {} };
  }
}

async function writeWebAccessState(state) {
  await mkdir(path.dirname(webAccessFile), { recursive: true });
  await writeFile(webAccessFile, JSON.stringify({
    invites: state.invites || {},
    devices: state.devices || {}
  }, null, 2), 'utf8');
}

async function readAdminAuditLog() {
  const raw = await readFile(adminAuditFile, 'utf8').catch(() => '[]');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAdminAuditLog(items) {
  await mkdir(path.dirname(adminAuditFile), { recursive: true });
  await writeFile(adminAuditFile, JSON.stringify(items.slice(-500), null, 2), 'utf8');
}

async function appendAdminAudit(req, action, details = {}) {
  const items = await readAdminAuditLog();
  items.push({
    at: Date.now(),
    action,
    ip: clientIp(req),
    userAgent: userAgent(req),
    details
  });
  await writeAdminAuditLog(items);
}

function parseCookies(req) {
  const header = req?.headers?.cookie || '';
  return header.split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .reduce((cookies, part) => {
      const index = part.indexOf('=');
      if (index <= 0) return cookies;
      cookies[part.slice(0, index)] = decodeURIComponent(part.slice(index + 1));
      return cookies;
    }, {});
}

function setDeviceCookie(res, deviceId) {
  res.setHeader('Set-Cookie', `${deviceCookieName}=${encodeURIComponent(deviceId)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);
}

function appendSetCookie(res, cookie) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookie]);
  }
}

function adminCookieSignature(issuedAt) {
  return crypto.createHmac('sha256', webAppToken || 'local-admin')
    .update(String(issuedAt))
    .digest('hex');
}

function createAdminCookieValue() {
  const issuedAt = Date.now();
  return `${issuedAt}.${adminCookieSignature(issuedAt)}`;
}

function setAdminCookie(res) {
  appendSetCookie(res, `${adminCookieName}=${encodeURIComponent(createAdminCookieValue())}; Path=/; Max-Age=${Math.floor(adminSessionTtlMs / 1000)}; HttpOnly; SameSite=Lax`);
}

function clearAdminCookie(res) {
  appendSetCookie(res, `${adminCookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
}

function hasValidAdminCookie(req) {
  if (!webAppToken) return true;
  const value = parseCookies(req)[adminCookieName];
  if (!value) return false;
  const [issuedAtText, signature] = String(value).split('.');
  const issuedAt = Number(issuedAtText);
  if (!Number.isFinite(issuedAt) || !signature) return false;
  if (Date.now() - issuedAt > adminSessionTtlMs) return false;
  const expected = adminCookieSignature(issuedAt);
  if (expected.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

function clientIp(req) {
  return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '')
    .split(',')[0]
    .trim();
}

function userAgent(req) {
  return String(req.headers['user-agent'] || '').slice(0, 500);
}

function inferDeviceName(req) {
  const ua = userAgent(req);
  if (/MicroMessenger/i.test(ua) && /Android/i.test(ua)) return '微信 Android';
  if (/MicroMessenger/i.test(ua) && /(iPhone|iPad)/i.test(ua)) return '微信 iPhone';
  if (/MicroMessenger/i.test(ua)) return '微信设备';
  if (/Windows/i.test(ua)) return 'Windows 浏览器';
  if (/Android/i.test(ua)) return 'Android 浏览器';
  if (/(iPhone|iPad)/i.test(ua)) return 'iOS 浏览器';
  return '未命名设备';
}

function createInviteCode() {
  return crypto.randomBytes(12).toString('hex');
}

async function createInvite(createdBy = 'wechat', permission = 'confirm-risky', sessionMode = 'isolated') {
  const state = await readWebAccessState();
  const code = createInviteCode();
  const now = Date.now();
  state.invites[code] = {
    code,
    createdBy,
    permission: normalizeDevicePermission(permission),
    sessionMode: normalizeDeviceSessionMode(sessionMode),
    createdAt: now,
    expiresAt: now + inviteTtlMs,
    usedBy: [],
    disabled: false
  };
  await writeWebAccessState(cleanupWebAccessState(state));
  return state.invites[code];
}

function inviteUrl(invite) {
  const url = new URL('/invite', publicBaseUrl);
  url.searchParams.set('code', invite.code);
  return url.toString();
}

function adminPageUrl(includeKey = true) {
  const url = new URL('/admin', publicBaseUrl);
  if (includeKey && webAppToken) url.searchParams.set('key', webAppToken);
  return url.toString();
}

function cleanupWebAccessState(state) {
  const now = Date.now();
  for (const [code, invite] of Object.entries(state.invites || {})) {
    if (!invite || invite.expiresAt < now - 7 * 24 * 60 * 60 * 1000) {
      delete state.invites[code];
    }
  }
  return state;
}

function tokenBypassAllowed(url, req) {
  if (!webAppToken) return true;
  if (url.searchParams.get('key') === webAppToken) return true;
  if (req) {
    try {
      const referer = req.headers.referer || req.headers.referrer || '';
      if (referer) {
        const refUrl = new URL(referer);
        if ((refUrl.pathname === '/app' || refUrl.pathname === '/health' || refUrl.pathname === '/admin') &&
            refUrl.searchParams.get('key') === webAppToken) {
          return true;
        }
      }
    } catch {}
  }
  return false;
}

async function getApprovedDevice(req) {
  const deviceId = parseCookies(req)[deviceCookieName];
  if (!deviceId) return null;
  const state = await readWebAccessState();
  const device = state.devices[deviceId];
  if (!device || device.status !== 'approved') return null;
  device.permission = normalizeDevicePermission(device.permission);
  device.sessionMode = normalizeDeviceSessionMode(device.sessionMode);
  device.lastSeenAt = Date.now();
  device.lastIp = clientIp(req);
  device.lastUserAgent = userAgent(req);
  state.devices[deviceId] = device;
  await writeWebAccessState(state);
  return device;
}

function webUserKeyFromDevice(device) {
  const mode = normalizeDeviceSessionMode(device?.sessionMode);
  if (mode === 'shared') return 'shared:owner';
  if (mode === 'temporary') return `temporary:${device.id}`;
  return `device:${device.id}`;
}

async function requireWebAppAccess(url, req) {
  if (tokenBypassAllowed(url, req)) return { ok: true, via: 'token', userKey: webAppToken || 'local' };
  const device = await getApprovedDevice(req);
  if (device) return { ok: true, via: 'device', userKey: webUserKeyFromDevice(device), device };
  return { ok: false };
}

function requireWebAppToken(url, req) {
  return tokenBypassAllowed(url, req);
}

async function requireAdminAccess(url, req) {
  return tokenBypassAllowed(url, req) || hasValidAdminCookie(req);
}

async function webUserKeyFromRequest(url, req) {
  const access = await requireWebAppAccess(url, req);
  return access.userKey || webUserKeyFromUrl(url);
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, contentType, content, cacheControl = 'no-store') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl
  });
  res.end(content);
}

function sendBinary(res, status, contentType, content, cacheControl = 'no-store') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl
  });
  res.end(content);
}

function renderWebManifest() {
  return JSON.stringify({
    name: appName,
    short_name: pwaShortName,
    description: `直连${deviceName}的 Codex 和 Claude Code 网页助手。`,
    start_url: `/app?v=${webAppVersion}`,
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#f5f7f8',
    theme_color: '#13b66b',
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any maskable'
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable'
      },
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any maskable'
      }
    ],
    shortcuts: [
      {
        name: `进入${pwaShortName}`,
        short_name: pwaShortName,
        url: `/app?v=${webAppVersion}`,
        icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }]
      },
      {
        name: '健康检查',
        short_name: '状态',
        url: '/health',
        icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }]
      }
    ]
  }, null, 2);
}

function renderIconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#13b66b"/>
  <rect x="108" y="156" width="296" height="200" rx="58" fill="#fff"/>
  <path d="M177 232l-51 40 51 40M335 232l51 40-51 40M286 205l-60 134" fill="none" stroke="#0b5f3a" stroke-width="32" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="210" cy="142" r="18" fill="#fff"/>
  <path d="M210 142v-34h92v34" fill="none" stroke="#fff" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}

function renderOfflinePage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#13b66b">
  <title>助手离线</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f7f8; color: #17202a; }
    .panel { width: min(92vw, 420px); padding: 24px; border: 1px solid #e4e8eb; border-radius: 16px; background: #fff; box-shadow: 0 14px 34px rgba(17, 24, 39, .08); }
    h1 { margin: 0 0 10px; font-size: 22px; }
    p { margin: 0; color: #65717c; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="panel">
    <h1>当前无法连接助手</h1>
    <p>请确认 Win11 电脑、Node 服务和 Cloudflare Tunnel 正在运行，然后刷新页面。</p>
  </div>
</body>
</html>`;
}

function renderServiceWorker() {
  return `const CACHE_NAME = 'xionglang-ai-assistant-${webAppVersion}';
const CORE_ASSETS = ['/icon.svg', '/icon-192.png', '/icon-512.png', '/offline'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(CORE_ASSETS)).catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline')));
    return;
  }

  if (['/icon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest'].includes(url.pathname)) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
  }
});`;
}

function writeStreamEvent(res, type, data) {
  res.write(`${JSON.stringify({ type, data })}\n`);
}

function sendTextDownload(res, filename, content, contentType = 'text/plain; charset=utf-8') {
  const asciiName = safeAsciiFilename(filename);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store'
  });
  res.end(content);
}

async function handleWebConversations(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  const userKey = access.userKey;
  if (req.method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim().toLowerCase();
    let conversations = await listWebConversations(userKey);
    if (query) {
      conversations = conversations.filter(conversation => {
        const haystack = [
          conversation.title,
          ...(conversation.messages || []).map(message => message.text)
        ].join('\n').toLowerCase();
        return haystack.includes(query);
      });
    }
    sendJson(res, 200, { conversations });
    return;
  }

  if (req.method === 'POST') {
    const body = await parseJsonBody(req).catch(() => ({}));
    const conversation = await ensureWebConversation(userKey);
    if (body.engine) {
      conversation.engine = normalizeEngine(body.engine);
      await setWebConversationEngine(userKey, conversation.id, conversation.engine);
    }
    if (body.projectId) {
      await setWebConversationProject(userKey, conversation.id, body.projectId);
      conversation.projectId = getProject(body.projectId, conversation.engine).id;
    }
    sendJson(res, 200, { conversation });
    return;
  }

  res.writeHead(405);
  res.end('method not allowed');
}

async function handleDeleteWebConversation(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const id = sanitizeConversationId(url.pathname.split('/').pop());
  if (!id) {
    sendJson(res, 400, { error: 'conversation id is required' });
    return;
  }
  const userKey = access.userKey;
  await deleteWebConversation(userKey, id);
  await resetWebConversationSessions(userKey, id);
  sendJson(res, 200, { ok: true });
}

async function handleUpdateWebConversation(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const id = sanitizeConversationId(url.pathname.split('/').pop());
  if (!id) {
    sendJson(res, 400, { error: 'conversation id is required' });
    return;
  }
  const body = await parseJsonBody(req).catch(() => ({}));
  const userKey = access.userKey;
  let conversation = body.engine
    ? await setWebConversationEngine(userKey, id, body.engine)
    : await ensureWebConversation(userKey, id);
  if (typeof body.projectId === 'string') {
    conversation = await setWebConversationProject(userKey, id, body.projectId);
  }
  if (typeof body.model === 'string') {
    conversation = await setWebConversationModel(userKey, id, body.model, body.engine || conversation.engine);
  }
  if (typeof body.title === 'string') {
    conversation = await setWebConversationTitle(userKey, id, body.title);
  }
  sendJson(res, 200, { conversation });
}

async function handleExportWebConversation(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const id = sanitizeConversationId(url.pathname.split('/').slice(-2, -1)[0]);
  if (!id) {
    sendJson(res, 400, { error: 'conversation id is required' });
    return;
  }
  const conversation = await getWebConversation(access.userKey, id);
  if (!conversation) {
    sendJson(res, 404, { error: 'conversation not found' });
    return;
  }
  const markdown = renderConversationMarkdown(conversation);
  const filename = `${safeFilename(conversation.title || 'conversation')}-${id}.md`;
  sendTextDownload(res, filename, markdown, 'text/markdown; charset=utf-8');
}

async function handleStatus(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  sendJson(res, 200, {
    ...(await collectRuntimeStatus()),
    time: new Date().toISOString()
  });
}

async function handleProjects(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  sendJson(res, 200, { projects: assistantProjects });
}

async function handleFileList(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  try {
    const { project, root, relativePath, target } = resolveProjectPath(
      url.searchParams.get('projectId'),
      url.searchParams.get('path') || '',
      url.searchParams.get('engine') || codexEngine
    );
    const info = await stat(target);
    if (!info.isDirectory()) {
      sendJson(res, 400, { error: 'path is not a directory' });
      return;
    }

    const entries = await readdir(target, { withFileTypes: true });
    const visible = entries
      .filter(entry => entry.name !== '.git' && entry.name !== 'node_modules')
      .map(entry => {
        const fullPath = path.join(target, entry.name);
        return {
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
          path: formatRelativePathForClient(root, fullPath)
        };
      })
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
      })
      .slice(0, 300);

    const items = await Promise.all(visible.map(async item => {
      const itemInfo = await stat(path.join(root, item.path)).catch(() => null);
      return {
        ...item,
        size: itemInfo?.size || 0,
        updatedAt: itemInfo?.mtime?.toISOString() || null
      };
    }));

    sendJson(res, 200, {
      project: { id: project.id, name: project.name, workdir: project.workdir },
      path: relativePath,
      parent: relativePath ? normalizeRelativeFilePath(path.posix.dirname(relativePath)) : '',
      truncated: entries.length > visible.length,
      items
    });
  } catch (error) {
    sendJson(res, 400, { error: error.message || String(error) });
  }
}

async function handleFilePreview(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  try {
    const { project, root, relativePath, target } = resolveProjectPath(
      url.searchParams.get('projectId'),
      url.searchParams.get('path') || '',
      url.searchParams.get('engine') || codexEngine
    );
    if (!relativePath) {
      sendJson(res, 400, { error: 'file path is required' });
      return;
    }
    const info = await stat(target);
    if (!info.isFile()) {
      sendJson(res, 400, { error: 'path is not a file' });
      return;
    }
    const maxPreviewBytes = 512 * 1024;
    if (info.size > maxPreviewBytes) {
      sendJson(res, 200, {
        project: { id: project.id, name: project.name, workdir: project.workdir },
        path: formatRelativePathForClient(root, target),
        size: info.size,
        updatedAt: info.mtime?.toISOString() || null,
        text: '',
        truncated: true,
        binary: false,
        message: `文件超过 ${formatBytesServer(maxPreviewBytes)}，已跳过网页预览。可以直接让助手读取并处理该文件。`
      });
      return;
    }
    const buffer = await readFile(target);
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    const binary = sample.includes(0);
    if (binary) {
      sendJson(res, 200, {
        project: { id: project.id, name: project.name, workdir: project.workdir },
        path: formatRelativePathForClient(root, target),
        size: info.size,
        updatedAt: info.mtime?.toISOString() || null,
        text: '',
        truncated: false,
        binary: true,
        message: '疑似二进制文件，网页不直接预览。'
      });
      return;
    }
    sendJson(res, 200, {
      project: { id: project.id, name: project.name, workdir: project.workdir },
      path: formatRelativePathForClient(root, target),
      size: info.size,
      updatedAt: info.mtime?.toISOString() || null,
      text: buffer.toString('utf8'),
      truncated: false,
      binary: false
    });
  } catch (error) {
    sendJson(res, 400, { error: error.message || String(error) });
  }
}

async function handleHealth(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  const [status, logs, storage, processes, cloudflare] = await Promise.all([
    collectRuntimeStatus(),
    collectRecentLogs(),
    collectStorageStatus(),
    collectProcessStatus(),
    collectCloudflareStatus()
  ]);

  sendJson(res, 200, {
    ok: status.bridge === 'online',
    status,
    processes,
    cloudflare,
    storage,
    logs,
    checkedAt: new Date().toISOString()
  });
}

async function handleDiagnostics(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  sendJson(res, 200, await collectDiagnostics());
}

async function handleRestart(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  const body = await parseJsonBody(req).catch(() => ({}));
  if (body.confirm !== 'restart') {
    sendJson(res, 400, { error: 'confirm must be "restart"' });
    return;
  }

  await appendAdminAudit(req, 'service.restart', {});
  sendJson(res, 202, {
    ok: true,
    message: 'Restart scheduled. The assistant may be unavailable for a few seconds.'
  });

  setTimeout(() => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      restartScriptFile
    ], {
      cwd: process.cwd(),
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
  }, 1000);
}

async function collectRuntimeStatus() {
  let codexReady = false;
  let codexState = 'standby';
  let codexMessage = 'app-server will start on first task';
  if (codexAppClient.child || codexAppClient.ws) {
    try {
      const response = await fetch(`http://127.0.0.1:${codexAppServerPort}/readyz`, {
        signal: AbortSignal.timeout(1500)
      });
      codexReady = response.ok;
      codexState = response.ok ? 'online' : 'offline';
      codexMessage = response.ok ? 'ready' : `HTTP ${response.status}`;
    } catch (error) {
      codexState = 'offline';
      codexMessage = error.message || String(error);
    }
  }

  return {
    bridge: 'online',
    deviceName,
    appName,
    pwaShortName,
    engine: normalizeEngine(codexEngine),
    codex: codexReady ? 'online' : codexState,
    codexMessage,
    claude: 'standby',
    claudeMessage: 'runs via claude -p on each task',
    model: engineModel(codexEngine),
    workdir: engineWorkdir(codexEngine),
    codexModel: codexModel || 'codex default',
    claudeModel: claudeModel || 'deepseek-v4-pro',
    codexWorkdir,
    claudeWorkdir,
    permissionLevel: taskPermissionLevel,
    permissionMode: claudePermissionMode,
    publicBaseUrl,
    port,
    nodeVersion: process.version,
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime())
  };
}

async function collectProcessStatus() {
  const cloudflared = await getCloudflaredProcesses();
  return {
    node: {
      pid: process.pid,
      listeningPort: port
    },
    cloudflared,
    startupTask: 'WechatCodexAssistant'
  };
}

async function collectCloudflareStatus() {
  const appUrl = new URL('/app', publicBaseUrl);
  if (webAppToken) appUrl.searchParams.set('key', webAppToken);

  const processes = await getCloudflaredProcesses();
  let publicReachable = false;
  let publicStatus = 'not checked';
  try {
    const response = await fetch(appUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(5000)
    });
    publicReachable = response.ok;
    publicStatus = `HTTP ${response.status}`;
  } catch (error) {
    publicStatus = error.message || String(error);
  }

  return {
    processRunning: processes.running,
    pids: processes.pids,
    publicReachable,
    publicStatus,
    publicUrl: appUrl.toString()
  };
}

async function collectDiagnostics() {
  const [status, storage, processes, cloudflare] = await Promise.all([
    collectRuntimeStatus(),
    collectStorageStatus(),
    collectProcessStatus(),
    collectCloudflareStatus()
  ]);
  const checks = [];
  const add = (level, title, detail, suggestion = '') => {
    checks.push({ level, title, detail, suggestion });
  };

  add('ok', 'Node 服务', `本机 HTTP 服务运行在端口 ${port}，PID ${process.pid}。`);

  if (allowCodexExec) {
    add('ok', '执行开关', 'ALLOW_CODEX_EXEC=true，网页可以向本机助手发送任务。');
  } else {
    add('bad', '执行开关关闭', 'ALLOW_CODEX_EXEC=false，聊天页不能真正执行任务。', '在 .env 中设置 ALLOW_CODEX_EXEC=true，然后运行 codex_wechat restart。');
  }

  if (webAppToken && !['change-this-long-random-token', 'change-me'].includes(webAppToken)) {
    add('ok', '网页访问密钥', 'WEB_APP_TOKEN 已配置。');
  } else {
    add('bad', '网页访问密钥', 'WEB_APP_TOKEN 未配置或仍是示例值。', '在 .env 中设置一个长随机字符串，避免网页入口被猜到。');
  }

  if (/^https:\/\//i.test(publicBaseUrl) && !/example\.com/i.test(publicBaseUrl)) {
    add('ok', '公网地址', `PUBLIC_BASE_URL=${publicBaseUrl}`);
  } else {
    add('bad', '公网地址', `PUBLIC_BASE_URL 当前为 ${publicBaseUrl || '<empty>'}。`, '设置为你的 Cloudflare 域名，例如 https://codex.xionglang.top。');
  }

  if (wechatReplyMode === 'web-link') {
    add('ok', '微信公众号回复模式', 'WECHAT_REPLY_MODE=web-link，适合个人订阅号使用网页连续对话。');
  } else {
    add('warn', '微信公众号回复模式', `当前 WECHAT_REPLY_MODE=${wechatReplyMode}。`, '个人订阅号建议使用 web-link；认证服务号才更适合 customer-service 异步消息。');
  }

  if (token) {
    add('ok', '微信 Token', 'WECHAT_TOKEN 已配置。');
  } else {
    add('bad', '微信 Token', 'WECHAT_TOKEN 为空，微信服务器校验会失败。', '把公众号后台“消息推送”的 Token 填入 .env。');
  }

  const codexDir = await stat(codexWorkdir).catch(() => null);
  add(codexDir?.isDirectory?.() ? 'ok' : 'bad', 'Codex 工作目录', codexDir?.isDirectory?.() ? codexWorkdir : `${codexWorkdir} 不存在。`, '确认目录存在，或修改 CODEX_WORKDIR。');

  const claudeDir = await stat(claudeWorkdir).catch(() => null);
  add(claudeDir?.isDirectory?.() ? 'ok' : 'warn', 'Claude 工作目录', claudeDir?.isDirectory?.() ? claudeWorkdir : `${claudeWorkdir} 不存在。`, '如果要使用 Claude Code，请确认 CLAUDE_WORKDIR 存在。');

  const codexCommand = await commandExists(codexBin);
  add(codexCommand.ok ? 'ok' : 'bad', 'Codex CLI', codexCommand.ok ? `找到 ${codexCommand.path}` : `找不到 ${codexBin}。`, '确认 Codex CLI 已安装，并把 CODEX_BIN 设置为正确路径。');

  const claudeCommand = await commandExists(claudeBin);
  add(claudeCommand.ok ? 'ok' : 'warn', 'Claude Code CLI', claudeCommand.ok ? `找到 ${claudeCommand.path}` : `找不到 ${claudeBin}。`, '如果要使用 Claude Code，请确认 CLAUDE_BIN 指向 claude.exe。');

  add(processes.cloudflared?.running ? 'ok' : 'bad', 'Cloudflared 进程', processes.cloudflared?.running ? `运行中，PID: ${(processes.cloudflared.pids || []).join(', ')}` : '未检测到 cloudflared 进程。', '运行 codex_wechat start 或 codex_wechat restart。');

  add(cloudflare.publicReachable ? 'ok' : 'bad', '公网隧道访问', cloudflare.publicReachable ? cloudflare.publicStatus : cloudflare.publicStatus || '公网访问失败。', '检查 cloudflared tunnel run codex-wechat 是否运行，Cloudflare DNS 是否仍指向 tunnel。');

  if (storage.deviceCount > 0) {
    add('ok', '设备授权库', `已记录 ${storage.deviceCount} 台设备。`);
  } else {
    add('warn', '设备授权库', '还没有批准任何设备。', '从公众号发送消息获取邀请链接，用手机打开后在 /admin 批准。');
  }

  const conversationSize = storage.conversationFile?.sizeBytes || 0;
  add(conversationSize < 10 * 1024 * 1024 ? 'ok' : 'warn', '会话库体积', `当前 ${formatBytesServer(conversationSize)}。`, '如果超过 10 MB，建议导出重要会话后清理旧会话。');

  const bad = checks.filter(item => item.level === 'bad').length;
  const warn = checks.filter(item => item.level === 'warn').length;
  return {
    ok: bad === 0,
    summary: bad ? `${bad} 个失败，${warn} 个警告` : warn ? `${warn} 个警告` : '全部通过',
    checks,
    checkedAt: new Date().toISOString(),
    status
  };
}

async function commandExists(command) {
  if (!command) return { ok: false, path: '' };
  if (/[\\/:]/.test(command)) {
    const info = await stat(command).catch(() => null);
    if (info?.isFile?.()) return { ok: true, path: await normalizeWindowsCommandPath(command) };
    return { ok: false, path: command };
  }
  if (process.platform !== 'win32') return { ok: false, path: '' };
  const safe = String(command).replace(/'/g, "''");
  const output = await runPowerShell(`(Get-Command '${safe}' -ErrorAction SilentlyContinue).Source`).catch(() => '');
  const found = output.trim();
  return { ok: Boolean(found), path: found ? await normalizeWindowsCommandPath(found) : '' };
}

async function normalizeWindowsCommandPath(commandPath) {
  const value = String(commandPath || '');
  if (process.platform !== 'win32' || !value || path.extname(value)) return value;
  for (const extension of ['.cmd', '.exe', '.bat']) {
    const candidate = `${value}${extension}`;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile?.()) return candidate;
  }
  return value;
}

function formatBytesServer(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

async function getCloudflaredProcesses() {
  if (process.platform !== 'win32') {
    return { running: false, pids: [], note: 'process check is implemented for Windows only' };
  }
  const command = 'Get-Process cloudflared -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id';
  const result = await runPowerShell(command).catch(() => '');
  const pids = result
    .split(/\r?\n/)
    .map(line => Number(line.trim()))
    .filter(Boolean);
  return { running: pids.length > 0, pids };
}

function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', command], {
      windowsHide: true,
      timeout: 5000
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
        return;
      }
      resolve(stdout || '');
    });
  });
}

async function collectStorageStatus() {
  const [conversationFile, sessionFile, accessFile, auditFile] = await Promise.all([
    fileInfo(webConversationsFile),
    fileInfo(sessionStateFile),
    fileInfo(webAccessFile),
    fileInfo(adminAuditFile)
  ]);
  const conversations = await readWebConversations();
  const access = await readWebAccessState();
  const audit = await readAdminAuditLog();
  let conversationCount = 0;
  let messageCount = 0;
  for (const user of Object.values(conversations)) {
    for (const conversation of user.conversations || []) {
      conversationCount += 1;
      messageCount += (conversation.messages || []).length;
    }
  }
  return {
    conversationFile,
    sessionFile,
    accessFile,
    auditFile,
    conversationCount,
    messageCount,
    inviteCount: Object.keys(access.invites || {}).length,
    deviceCount: Object.keys(access.devices || {}).length,
    auditCount: audit.length
  };
}

async function fileInfo(filePath) {
  const info = await stat(filePath).catch(() => null);
  return {
    path: filePath,
    exists: Boolean(info),
    sizeBytes: info?.size || 0,
    updatedAt: info?.mtime?.toISOString() || null
  };
}

async function collectRecentLogs() {
  const startupDir = path.join(process.cwd(), 'logs', 'startup');
  const files = await readdir(startupDir, { withFileTypes: true }).catch(() => []);
  const logFiles = files
    .filter(entry => entry.isFile() && entry.name.endsWith('.log'))
    .map(entry => path.join(startupDir, entry.name));

  const summaries = [];
  const errorLines = [];
  for (const filePath of logFiles) {
    const info = await fileInfo(filePath);
    const lines = await tailLines(filePath, 80);
    const errors = lines.filter(line => /error|err|failed|unauthorized|exception|timeout/i.test(line)).slice(-10);
    summaries.push({
      file: filePath,
      sizeBytes: info.sizeBytes,
      updatedAt: info.updatedAt,
      tail: lines.slice(-12)
    });
    for (const line of errors) {
      errorLines.push({ file: filePath, line });
    }
  }

  return {
    startup: summaries,
    recentErrors: errorLines.slice(-30)
  };
}

async function tailLines(filePath, maxLines) {
  const raw = await readFile(filePath, 'utf8').catch(() => '');
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(-maxLines);
}

function renderWebApp() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#13b66b">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="${escapeHtml(pwaShortName)}">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/icon-192.png">
  <title>${engineTitle()}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f5f7f8;
      color: #17202a;
    }
    .app { min-height: 100%; height: 100%; display: flex; flex-direction: column; }
    html { --keyboard-offset: 0px; }
    header {
      position: sticky; top: 0; z-index: 2;
      display: flex; align-items: center; gap: 12px;
      padding: calc(12px + env(safe-area-inset-top)) 16px 12px;
      background: #ffffff;
      border-bottom: 1px solid #e4e8eb;
    }
    .title { flex: 1; min-width: 0; }
    .logo {
      width: 40px; height: 40px; border-radius: 10px;
      display: grid; place-items: center;
      background: #13b66b; color: white; font-weight: 800;
      font-family: Consolas, monospace;
    }
    h1 { font-size: 18px; line-height: 1.2; margin: 0; }
    .sub { font-size: 12px; color: #65717c; margin-top: 2px; }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-top: 4px;
      color: #65717c;
      font-size: 12px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #aab4bd;
    }
    .dot.online { background: #13b66b; }
    .dot.offline { background: #e05252; }
    .exit {
      width: 52px;
      height: 34px;
      border: 1px solid #d5dce1;
      background: #ffffff;
      color: #39444e;
      font-size: 14px;
      font-weight: 600;
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .health-link {
      width: 52px;
      height: 34px;
      border: 1px solid #d5dce1;
      border-radius: 8px;
      display: grid;
      place-items: center;
      text-decoration: none;
      background: #ffffff;
      color: #39444e;
      font-size: 14px;
      font-weight: 600;
    }
    .engine-select {
      height: 34px;
      border: 1px solid #d5dce1;
      border-radius: 8px;
      padding: 0 10px;
      background: #ffffff;
      color: #39444e;
      font: inherit;
      font-weight: 600;
    }
    .project-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 16px;
      background: #ffffff;
      border-bottom: 1px solid #e4e8eb;
      color: #65717c;
      font-size: 13px;
    }
    .project-select {
      min-width: 220px;
      max-width: 520px;
      height: 32px;
      border: 1px solid #d5dce1;
      border-radius: 8px;
      padding: 0 10px;
      background: #fff;
      font: inherit;
      color: #17202a;
    }
    .mobile-tabs {
      display: none;
    }
    .shell {
      flex: 1;
      min-height: 0;
      display: flex;
    }
    .sidebar {
      width: 260px;
      border-right: 1px solid #e4e8eb;
      background: #ffffff;
      padding: 10px;
      overflow-y: auto;
    }
    .side-top {
      display: flex;
      gap: 8px;
      margin-bottom: 10px;
    }
    .new-chat {
      width: 100%;
      height: 36px;
      background: #13b66b;
      color: #ffffff;
    }
    .search {
      width: 100%;
      height: 36px;
      margin-bottom: 10px;
      border: 1px solid #d5dce1;
      border-radius: 8px;
      padding: 0 10px;
      font: inherit;
      background: #f9fbfc;
    }
    .chat-item {
      width: 100%;
      min-height: 44px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: #17202a;
      text-align: left;
      padding: 8px 10px;
      margin-bottom: 4px;
      font-size: 14px;
      font-weight: 600;
    }
    .chat-item.active { background: #eef8f2; color: #087d47; }
    .chat-time {
      display: block;
      margin-top: 2px;
      color: #7b8791;
      font-size: 11px;
      font-weight: 400;
    }
    .context-menu {
      position: fixed;
      z-index: 10;
      min-width: 120px;
      padding: 6px;
      border: 1px solid #d5dce1;
      border-radius: 8px;
      background: #ffffff;
      box-shadow: 0 10px 26px rgba(0,0,0,.12);
      display: none;
    }
    .context-menu button {
      width: 100%;
      height: 34px;
      border-radius: 6px;
      background: transparent;
      color: #17202a;
      text-align: left;
      padding: 0 10px;
      font-weight: 600;
    }
    .context-menu button:hover { background: #eef8f2; }
    .context-menu .danger { color: #c73b3b; }
    .chat-panel {
      flex: 1;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: #f5f7f8;
    }
    .install-guide {
      display: none;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin: 12px 16px 0;
      padding: 12px 14px;
      border: 1px solid #ccebdd;
      border-radius: 10px;
      background: #eef8f2;
      color: #174e36;
      line-height: 1.5;
      font-size: 13px;
    }
    .install-guide.show { display: flex; }
    .install-guide strong { display: block; margin-bottom: 2px; color: #0b5f3a; }
    .install-guide button {
      width: 32px;
      min-width: 32px;
      height: 32px;
      border-radius: 8px;
      background: #d9f2e6;
      color: #0b5f3a;
      font-size: 18px;
      line-height: 1;
    }
    .task-panel {
      margin: 12px 16px 0;
      padding: 12px 14px;
      border: 1px solid #e0e6ea;
      border-radius: 10px;
      background: #ffffff;
      box-shadow: 0 6px 18px rgba(15, 23, 42, .04);
    }
    .task-panel.toggleable {
      cursor: pointer;
      user-select: none;
    }
    .task-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 8px;
    }
    .task-title {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      font-weight: 700;
    }
    .task-state-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #aab4bd;
    }
    .task-state-dot.running { background: #13b66b; }
    .task-state-dot.error { background: #c73b3b; }
    .task-elapsed {
      display: flex;
      align-items: center;
      gap: 8px;
      color: #65717c;
      font-size: 12px;
      white-space: nowrap;
    }
    .task-toggle {
      display: none;
      color: #7b8791;
      font-size: 13px;
      font-weight: 700;
    }
    .task-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .task-cell {
      min-width: 0;
      padding: 8px 10px;
      border-radius: 8px;
      background: #f7fafb;
      color: #65717c;
      font-size: 12px;
    }
    .task-cell strong {
      display: block;
      margin-top: 3px;
      color: #17202a;
      font-size: 13px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .task-progress {
      margin-top: 8px;
      color: #4f5b66;
      font-size: 12px;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .file-panel {
      margin: 12px 16px 0;
      border: 1px solid #e0e6ea;
      border-radius: 10px;
      background: #ffffff;
      overflow: hidden;
    }
    .file-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      border-bottom: 1px solid #e8edf1;
    }
    .file-title {
      min-width: 0;
      font-weight: 700;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .file-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .file-actions button {
      width: auto;
      min-width: 52px;
      height: 30px;
      padding: 0 10px;
      background: #eef2f5;
      color: #39444e;
      font-size: 13px;
    }
    .file-actions button.primary {
      background: #13b66b;
      color: #fff;
    }
    .file-body {
      display: grid;
      grid-template-columns: minmax(220px, 34%) minmax(0, 1fr);
      min-height: 220px;
      max-height: 360px;
    }
    .file-list {
      border-right: 1px solid #e8edf1;
      overflow: auto;
      background: #fbfcfd;
    }
    .file-row {
      width: 100%;
      min-height: 34px;
      display: grid;
      grid-template-columns: 22px minmax(0, 1fr) auto;
      align-items: center;
      gap: 6px;
      padding: 7px 10px;
      border: 0;
      border-radius: 0;
      background: transparent;
      color: #17202a;
      text-align: left;
      font-size: 13px;
      font-weight: 500;
    }
    .file-row:hover,
    .file-row.active { background: #eef8f2; }
    .file-row .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .file-row .meta {
      color: #7b8791;
      font-size: 11px;
      font-weight: 400;
    }
    .file-preview {
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .file-meta {
      padding: 8px 10px;
      border-bottom: 1px solid #e8edf1;
      color: #65717c;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .file-content {
      flex: 1;
      margin: 0;
      padding: 10px;
      overflow: auto;
      white-space: pre;
      color: #17202a;
      background: #ffffff;
      font-family: Consolas, "SFMono-Regular", monospace;
      font-size: 12px;
      line-height: 1.5;
    }
    main {
      flex: 1;
      min-width: 0;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
    }
    .msg {
      max-width: min(88%, 760px);
      border-radius: 8px;
      padding: 10px 12px;
      white-space: pre-wrap;
      line-height: 1.55;
      font-size: 15px;
      overflow-wrap: anywhere;
    }
    .user { align-self: flex-end; background: #95ec69; }
    .assistant { align-self: flex-start; background: #ffffff; border: 1px solid #e4e8eb; }
    .assistant.markdown { white-space: normal; }
    .assistant.markdown p { margin: 0 0 10px; }
    .assistant.markdown p:last-child { margin-bottom: 0; }
    .assistant.markdown ul,
    .assistant.markdown ol { margin: 6px 0 10px 20px; padding: 0; }
    .assistant.markdown li { margin: 3px 0; }
    .assistant.markdown code:not(pre code) { background: #eef2f5; border-radius: 4px; padding: 1px 4px; font-family: Consolas, "SFMono-Regular", monospace; font-size: .92em; }
    .code-block { margin: 8px 0; border: 1px solid #dbe3e8; border-radius: 8px; overflow: hidden; background: #111820; }
    .code-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 8px; background: #1b2733; color: #c7d2dc; font-size: 12px; }
    .copy-code { width: auto; min-width: 46px; height: 26px; border-radius: 6px; background: #324253; color: #fff; font-size: 12px; padding: 0 8px; }
    .code-block pre { margin: 0; padding: 10px; overflow-x: auto; white-space: pre; color: #e8edf2; font-family: Consolas, "SFMono-Regular", monospace; font-size: 13px; line-height: 1.5; }
    .progress {
      align-self: flex-start;
      max-width: min(88%, 760px);
      color: #5d6873;
      font-size: 12px;
      padding: 4px 8px;
      border-left: 3px solid #13b66b;
      background: #eef8f2;
      border-radius: 4px;
    }
    form {
      position: sticky; bottom: 0;
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 8px;
      padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
      background: #ffffff;
      border-top: 1px solid #e4e8eb;
    }
    .composer-box {
      min-width: 0;
      display: flex;
      flex-direction: column;
      border: 1px solid #d5dce1;
      border-radius: 14px;
      background: #f9fbfc;
      overflow: hidden;
    }
    textarea {
      width: 100%;
      min-height: 44px; max-height: 130px;
      resize: none;
      border: 0;
      border-radius: 0;
      padding: 10px 12px 6px;
      font: inherit;
      color: #17202a;
      caret-color: #13b66b;
      outline: none;
      background: transparent;
      line-height: 1.45;
      overflow-y: auto;
    }
    .composer-tools {
      min-height: 34px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 8px 7px;
      color: #65717c;
      font-size: 12px;
    }
    .composer-spacer { flex: 1; }
    .tool-button,
    .tool-chip {
      width: auto;
      min-width: 30px;
      height: 30px;
      border-radius: 8px;
      border: 0;
      background: transparent;
      color: #65717c;
      padding: 0 7px;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
    }
    .tool-button {
      display: grid;
      place-items: center;
      font-size: 20px;
      line-height: 1;
    }
    .tool-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 150px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    button.tool-chip {
      justify-content: center;
    }
    .tool-chip.permission {
      color: #d64b2a;
      background: #fff4ef;
    }
    .tool-chip select {
      max-width: 128px;
      border: 0;
      outline: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      font-weight: 700;
    }
    .voice-button.listening,
    .voice-button.requesting {
      color: #ffffff;
      background: #13b66b;
    }
    .voice-button.requesting {
      animation: voicePulse 1s ease-in-out infinite;
    }
    .voice-button svg {
      width: 18px;
      height: 18px;
      stroke: currentColor;
      stroke-width: 2;
      fill: none;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    @keyframes voicePulse {
      0%, 100% { opacity: 1; }
      50% { opacity: .68; }
    }
    .composer-popover {
      position: fixed;
      z-index: 20;
      min-width: 170px;
      max-width: min(320px, calc(100vw - 24px));
      padding: 8px;
      border: 1px solid #dbe3e8;
      border-radius: 10px;
      background: #ffffff;
      box-shadow: 0 12px 30px rgba(15, 23, 42, .16);
      color: #17202a;
      font-size: 13px;
      line-height: 1.45;
      display: none;
    }
    .composer-popover.show { display: block; }
    .model-option {
      width: 100%;
      min-height: 34px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-radius: 7px;
      background: transparent;
      color: #17202a;
      padding: 0 9px;
      text-align: left;
      font-size: 13px;
    }
    .model-option.active {
      background: #eef8f2;
      color: #087d47;
    }
    .attachment-pill {
      max-width: 180px;
      height: 26px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 0 8px;
      border-radius: 7px;
      background: #eef2f5;
      color: #39444e;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .attachment-pill button {
      width: 18px;
      min-width: 18px;
      height: 18px;
      display: grid;
      place-items: center;
      border-radius: 50%;
      background: #dfe6eb;
      color: #39444e;
      padding: 0;
      font-size: 13px;
      line-height: 1;
    }
    .toast {
      position: fixed;
      left: 50%;
      bottom: calc(82px + env(safe-area-inset-bottom));
      z-index: 30;
      max-width: min(520px, calc(100vw - 28px));
      transform: translateX(-50%);
      padding: 9px 12px;
      border-radius: 10px;
      background: rgba(23, 32, 42, .92);
      color: #fff;
      font-size: 13px;
      line-height: 1.45;
      box-shadow: 0 10px 24px rgba(0,0,0,.18);
      display: none;
    }
    .toast.show { display: block; }
    button {
      width: 64px;
      border: 0;
      border-radius: 8px;
      background: #13b66b;
      color: white;
      font-weight: 700;
      font-size: 15px;
    }
    button:disabled { background: #aab4bd; }
    .stop {
      width: 64px;
      min-width: 64px;
      background: #c73b3b;
      display: none;
    }
    @media (max-width: 720px) {
      header {
        display: grid;
        grid-template-columns: 40px minmax(0, 1fr);
        align-items: center;
        gap: 8px 10px;
        padding: calc(8px + env(safe-area-inset-top)) 10px 8px;
      }
      .logo {
        width: 34px;
        height: 34px;
        border-radius: 9px;
        grid-row: 1 / span 2;
        font-size: 15px;
      }
      .title { min-width: 0; }
      h1 {
        font-size: 18px;
        line-height: 1.15;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .sub,
      .status {
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .sub { display: none; }
      .header-actions {
        grid-column: 1 / -1;
        display: grid;
        grid-template-columns: 74px 1fr 64px;
        gap: 8px;
      }
      .project-bar {
        padding: 6px 10px;
        display: grid;
        grid-template-columns: 42px minmax(0, 1fr);
      }
      body.mobile-view-chat .project-bar { display: none; }
      .project-select {
        min-width: 0;
        width: 100%;
      }
      .mobile-tabs {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        padding: 6px 10px;
        background: #ffffff;
        border-bottom: 1px solid #e4e8eb;
      }
      .mobile-tab {
        width: 100%;
        height: 34px;
        border: 1px solid #d5dce1;
        background: #f7fafb;
        color: #39444e;
        font-size: 15px;
      }
      .mobile-tab.active {
        border-color: #13b66b;
        background: #13b66b;
        color: #ffffff;
      }
      .health-link,
      .engine-select,
      .exit {
        width: 100%;
        height: 36px;
        font-size: 15px;
      }
      .shell {
        flex-direction: column;
        min-height: 0;
      }
      .chat-panel { min-height: 0; }
      body.mobile-view-sessions .chat-panel { display: none; }
      body.mobile-view-chat .sidebar,
      body.mobile-view-chat .file-panel { display: none; }
      body.mobile-view-files .sidebar,
      body.mobile-view-files main { display: none; }
      body.mobile-view-files .task-panel { display: none; }
      body.mobile-view-files .install-guide { display: none !important; }
      .install-guide {
        margin: 6px 10px 0;
        padding: 8px 10px;
        font-size: 12px;
        border-radius: 8px;
      }
      body.mobile-view-chat .install-guide.show { display: none; }
      .task-panel {
        margin: 6px 10px 0;
        padding: 8px 10px;
        border-radius: 8px;
        box-shadow: none;
      }
      .task-panel.toggleable .task-toggle { display: inline; }
      .task-panel.collapsed .task-head { margin-bottom: 0; }
      .task-panel.collapsed .task-grid { display: none; }
      .task-panel.collapsed .task-progress {
        margin-top: 4px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .task-panel.expanded .task-toggle::after { content: '收起'; }
      .task-panel.collapsed .task-toggle::after { content: '展开'; }
      .task-title {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .task-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .file-panel {
        margin: 8px 10px 0;
      }
      .file-head {
        align-items: flex-start;
        flex-direction: column;
      }
      .file-actions {
        width: 100%;
        justify-content: flex-start;
      }
      .file-actions button {
        min-width: 0;
        flex: 1 1 auto;
      }
      .file-body {
        grid-template-columns: 1fr;
        max-height: 420px;
      }
      .file-list {
        max-height: 150px;
        border-right: 0;
        border-bottom: 1px solid #e8edf1;
      }
      .file-content {
        max-height: 220px;
      }
      .sidebar {
        width: 100%;
        max-height: 132px;
        border-right: 0;
        border-bottom: 1px solid #e4e8eb;
        display: grid;
        grid-template-columns: minmax(104px, 34%) minmax(0, 1fr);
        grid-template-rows: 38px 66px;
        gap: 8px;
        padding: 8px;
        overflow: hidden;
      }
      .side-top {
        min-width: 0;
        margin-bottom: 0;
      }
      .new-chat {
        height: 38px;
        font-size: 15px;
      }
      .search {
        min-width: 0;
        height: 38px;
        margin-bottom: 0;
      }
      #chatList {
        grid-column: 1 / -1;
        display: flex;
        gap: 8px;
        overflow-x: auto;
        overflow-y: hidden;
        padding-bottom: 2px;
        scrollbar-width: none;
      }
      #chatList::-webkit-scrollbar { display: none; }
      .chat-item {
        flex: 0 0 176px;
        width: 176px;
        min-height: 58px;
        margin-bottom: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        background: #ffffff;
        border: 1px solid #e4e8eb;
      }
      .chat-item.active { border-color: #ccebdd; }
      main {
        flex: 1;
        padding: 10px 10px;
        gap: 10px;
      }
      .msg {
        max-width: 92%;
        font-size: 16px;
        line-height: 1.55;
        padding: 10px 12px;
      }
      .progress { max-width: 92%; }
      form {
        grid-template-columns: minmax(0, 1fr) 58px;
        gap: 8px;
        padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
      }
      body.mobile-view-chat.keyboard-open form {
        position: fixed;
        left: 0;
        right: 0;
        bottom: var(--keyboard-offset);
        z-index: 30;
        box-shadow: 0 -8px 22px rgba(15, 23, 42, .08);
      }
      body.mobile-view-chat.keyboard-open main {
        padding-bottom: 132px;
      }
      .composer-box {
        border-radius: 16px;
        min-height: 86px;
      }
      body.mobile-view-chat.composer-focused .composer-box {
        min-height: 58px;
        box-shadow: 0 0 0 2px rgba(19, 182, 107, .12);
      }
      textarea {
        min-height: 46px;
        padding: 10px 10px 6px;
        font-size: 16px;
      }
      body.mobile-view-chat.composer-focused textarea {
        min-height: 64px;
        padding: 16px 12px;
        font-size: 18px;
      }
      .composer-tools {
        gap: 4px;
        padding: 0 7px 7px;
        overflow-x: auto;
        scrollbar-width: none;
      }
      .composer-tools::-webkit-scrollbar { display: none; }
      .tool-chip { max-width: 118px; }
      .tool-chip select { max-width: 92px; }
      form button {
        width: 58px;
        min-width: 58px;
        height: 42px;
        font-size: 16px;
      }
    }
  </style>
</head>
<body>
  <div class="app">
    <header>
      <div class="logo">&lt;/&gt;</div>
        <div class="title">
          <h1>${engineTitle()}</h1>
          <div class="sub">${escapeHtml(deviceName)} · Codex + Claude Code：按会话切换 · 默认 ${engineLabel(codexEngine)}</div>
          <div class="status"><span class="dot" id="statusDot"></span><span id="statusText">检查连接中...</span></div>
        </div>
      <div class="header-actions">
        <a class="health-link" id="healthLink" href="/health" target="_blank" rel="noopener">状态</a>
        <select class="engine-select" id="engineSelect" title="切换当前会话引擎">
          <option value="claude-cli">Claude</option>
          <option value="app-server">Codex</option>
        </select>
        <button class="exit" id="exit" type="button">退出</button>
      </div>
    </header>
      <div class="project-bar">
        <span>项目</span>
        <select class="project-select" id="projectSelect" title="切换当前会话工作目录"></select>
      </div>
      <div class="mobile-tabs" id="mobileTabs">
        <button class="mobile-tab" id="tabSessions" type="button">会话</button>
        <button class="mobile-tab" id="tabFiles" type="button">文件</button>
        <button class="mobile-tab" id="tabChat" type="button">聊天</button>
      </div>
      <div class="shell">
        <aside class="sidebar">
          <div class="side-top">
            <button class="new-chat" id="newChat" type="button">新会话</button>
          </div>
          <input class="search" id="search" type="search" placeholder="搜索会话记录">
          <div id="chatList"></div>
          <div class="context-menu" id="contextMenu">
            <button id="renameChat" type="button">重命名</button>
            <button id="exportChat" type="button">导出 Markdown</button>
            <button class="danger" id="deleteChat" type="button">删除</button>
          </div>
        </aside>
        <section class="chat-panel">
          <div class="install-guide" id="installGuide">
            <div>
              <strong>建议添加到桌面</strong>
              <span id="installGuideText">添加后可以像 App 一样从手机桌面打开，不用每次从公众号链接进入。</span>
            </div>
            <button id="installGuideClose" type="button" aria-label="关闭安装提示">×</button>
          </div>
          <div class="task-panel" id="taskPanel">
            <div class="task-head">
              <div class="task-title"><span class="task-state-dot" id="taskDot"></span><span id="taskTitle">任务待命</span></div>
              <div class="task-elapsed"><span id="taskElapsed">未运行</span><span class="task-toggle" id="taskToggle"></span></div>
            </div>
            <div class="task-grid">
              <div class="task-cell">引擎<strong id="taskEngine">-</strong></div>
              <div class="task-cell">项目<strong id="taskProject">-</strong></div>
              <div class="task-cell">电脑<strong id="taskComputer">检查中</strong></div>
              <div class="task-cell">状态<strong id="taskState">standby</strong></div>
            </div>
            <div class="task-progress" id="taskProgress">等待你的下一条消息。</div>
          </div>
          <div class="file-panel" id="filePanel">
            <div class="file-head">
              <div class="file-title" id="fileTitle">文件：当前项目根目录</div>
              <div class="file-actions">
                <button id="fileUp" type="button">上级</button>
                <button id="fileRefresh" type="button">刷新</button>
                <button id="fileCopyPath" type="button">复制路径</button>
                <button id="fileAskExplain" class="primary" type="button">解释文件</button>
                <button id="fileAskReview" type="button">审查文件</button>
                <button id="fileAskCustom" type="button">按输入框处理</button>
              </div>
            </div>
            <div class="file-body">
              <div class="file-list" id="fileList"></div>
              <div class="file-preview">
                <div class="file-meta" id="fileMeta">选择左侧文件查看预览。点击目录可进入。</div>
                <pre class="file-content" id="fileContent"></pre>
              </div>
            </div>
          </div>
          <main id="messages"></main>
        </section>
      </div>
      <form id="form">
        <div class="composer-box">
          <textarea id="input" rows="1" placeholder="给助手发送消息"></textarea>
          <div class="composer-tools">
            <button class="tool-button" id="attachButton" type="button" title="添加文件或图片">+</button>
            <button class="tool-chip" id="modelChip" type="button" title="当前模型">模型</button>
            <button class="tool-button voice-button" id="voiceButton" type="button" title="语音输入" aria-label="语音输入">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><path d="M12 19v3"></path><path d="M8 22h8"></path></svg>
            </button>
            <span class="composer-spacer"></span>
          </div>
        </div>
        <input id="fileInput" type="file" multiple hidden>
        <div class="composer-popover" id="permissionPopover"></div>
        <div class="composer-popover" id="modelPopover"></div>
        <div class="toast" id="toast"></div>
        <button class="stop" id="stop" type="button">停止</button>
        <button id="send" type="submit">发送</button>
      </form>
  </div>
    <script>
      const key = new URLSearchParams(location.search).get('key') || '';
      const messages = document.getElementById('messages');
      const chatList = document.getElementById('chatList');
      const contextMenu = document.getElementById('contextMenu');
      const renameChat = document.getElementById('renameChat');
      const exportChat = document.getElementById('exportChat');
      const deleteChat = document.getElementById('deleteChat');
      const newChat = document.getElementById('newChat');
      const search = document.getElementById('search');
      const form = document.getElementById('form');
      const input = document.getElementById('input');
      const send = document.getElementById('send');
      const stop = document.getElementById('stop');
      const exit = document.getElementById('exit');
      const engineSelect = document.getElementById('engineSelect');
      const projectSelect = document.getElementById('projectSelect');
      const attachButton = document.getElementById('attachButton');
      const voiceButton = document.getElementById('voiceButton');
      const modelChip = document.getElementById('modelChip');
      const fileInput = document.getElementById('fileInput');
      const permissionPopover = document.getElementById('permissionPopover');
      const modelPopover = document.getElementById('modelPopover');
      const toast = document.getElementById('toast');
      const statusDot = document.getElementById('statusDot');
      const statusText = document.getElementById('statusText');
      const healthLink = document.getElementById('healthLink');
      const tabSessions = document.getElementById('tabSessions');
      const tabFiles = document.getElementById('tabFiles');
      const tabChat = document.getElementById('tabChat');
      const installGuide = document.getElementById('installGuide');
      const installGuideText = document.getElementById('installGuideText');
      const installGuideClose = document.getElementById('installGuideClose');
      const taskDot = document.getElementById('taskDot');
      const taskTitle = document.getElementById('taskTitle');
      const taskElapsed = document.getElementById('taskElapsed');
      const taskEngine = document.getElementById('taskEngine');
      const taskProject = document.getElementById('taskProject');
      const taskComputer = document.getElementById('taskComputer');
      const taskState = document.getElementById('taskState');
      const taskProgress = document.getElementById('taskProgress');
      const taskPanel = document.getElementById('taskPanel');
      const fileTitle = document.getElementById('fileTitle');
      const fileList = document.getElementById('fileList');
      const fileMeta = document.getElementById('fileMeta');
      const fileContent = document.getElementById('fileContent');
      const fileUp = document.getElementById('fileUp');
      const fileRefresh = document.getElementById('fileRefresh');
      const fileCopyPath = document.getElementById('fileCopyPath');
      const fileAskExplain = document.getElementById('fileAskExplain');
      const fileAskReview = document.getElementById('fileAskReview');
      const fileAskCustom = document.getElementById('fileAskCustom');
      const activeKey = 'codex-web-active-conversation:' + key;
      const installGuideKey = 'codex-web-install-guide-dismissed';
      const mobileViewKey = 'codex-web-mobile-view:' + key;
      const defaultEngine = '${normalizeEngine(codexEngine)}';
      const appVersion = '${webAppVersion}';
      const appVersionKey = 'codex-web-app-version';
      let conversations = [];
      let projects = [];
      let activeId = localStorage.getItem(activeKey) || '';
      let searchTerm = '';
      let contextConversationId = '';
      let longPressTimer = null;
      let currentController = null;
      let currentTask = null;
      let isSending = false;
      let messageQueue = [];
      let taskTimer = null;
      let lastRuntimeStatus = null;
      let currentDir = '';
      let selectedFile = null;
      let recognition = null;
      let recognitionRunning = false;
      let voiceBaseText = '';
      let voiceTranscript = '';
      let toastTimer = null;
      let pendingAttachments = [];
      const modelOptions = {
        'app-server': ${JSON.stringify(codexModelOptions)},
        'claude-cli': ${JSON.stringify(claudeModelOptions)}
      };

      if ('serviceWorker' in navigator) {
        const previousVersion = localStorage.getItem(appVersionKey);
        localStorage.setItem(appVersionKey, appVersion);
        if (previousVersion && previousVersion !== appVersion && !sessionStorage.getItem(appVersionKey + ':reloaded')) {
          sessionStorage.setItem(appVersionKey + ':reloaded', appVersion);
          navigator.serviceWorker.getRegistrations()
            .then(registrations => Promise.all(registrations.map(registration => registration.unregister())))
            .then(() => location.reload())
            .catch(() => location.reload());
        } else {
          navigator.serviceWorker.register('/sw.js?v=' + encodeURIComponent(appVersion)).catch(() => {});
        }
      }

      function isStandaloneApp() {
        return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
      }

      function isWechatBrowser() {
        return /MicroMessenger/i.test(navigator.userAgent || '');
      }

      function initInstallGuide() {
        if (!installGuide || localStorage.getItem(installGuideKey) === 'true' || isStandaloneApp()) return;
        const mobile = window.matchMedia('(max-width: 720px)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
        if (!mobile) return;
        installGuideText.textContent = isWechatBrowser()
          ? '微信内请点右上角菜单，先选择“在浏览器打开”，再在浏览器菜单中选择“添加到桌面”。'
          : '点浏览器菜单，选择“添加到主屏幕”或“安装应用”，以后可从桌面直接打开。';
        installGuide.classList.add('show');
      }

      installGuideClose?.addEventListener('click', () => {
        localStorage.setItem(installGuideKey, 'true');
        installGuide.classList.remove('show');
      });

      function setMobileView(view) {
        const next = ['sessions', 'files', 'chat'].includes(view) ? view : 'chat';
        document.body.classList.remove('mobile-view-sessions', 'mobile-view-files', 'mobile-view-chat');
        document.body.classList.add('mobile-view-' + next);
        tabSessions?.classList.toggle('active', next === 'sessions');
        tabFiles?.classList.toggle('active', next === 'files');
        tabChat?.classList.toggle('active', next === 'chat');
        localStorage.setItem(mobileViewKey, next);
      }

      function initMobileView() {
        const view = localStorage.getItem(mobileViewKey) || 'chat';
        setMobileView(view);
        initMobileTaskPanel();
      }

      function isMobileLayout() {
        return window.matchMedia('(max-width: 720px)').matches;
      }

      function autosizeInput() {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 130) + 'px';
      }

      function updateKeyboardOffset() {
        if (!window.visualViewport || !isMobileLayout()) {
          document.documentElement.style.setProperty('--keyboard-offset', '0px');
          document.body.classList.remove('keyboard-open');
          return;
        }
        const viewport = window.visualViewport;
        const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
        document.documentElement.style.setProperty('--keyboard-offset', offset + 'px');
        document.body.classList.toggle('keyboard-open', offset > 80);
        if (offset > 80 && document.activeElement === input) {
          setTimeout(() => {
            input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            messages.scrollTop = messages.scrollHeight;
          }, 50);
        }
      }

      function initMobileTaskPanel() {
        if (!taskPanel || !isMobileLayout()) return;
        taskPanel.classList.add('toggleable', 'collapsed');
        taskPanel.classList.remove('expanded');
      }

      function updateComposerMeta() {
        if (modelChip) {
          const model = activeConversation().models?.[activeEngine()]
            || (activeEngine() === 'claude-cli'
              ? (lastRuntimeStatus?.claudeModel || lastRuntimeStatus?.model || 'Claude')
              : (lastRuntimeStatus?.codexModel || lastRuntimeStatus?.model || 'Codex'));
          modelChip.textContent = String(model || '模型');
          modelChip.title = '当前模型：' + String(model || '默认模型');
        }
      }

      function showPopover(anchor, popover, html) {
        hidePopovers();
        popover.innerHTML = html;
        const rect = anchor.getBoundingClientRect();
        popover.classList.add('show');
        const popRect = popover.getBoundingClientRect();
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - popRect.width - 8));
        const top = Math.max(8, rect.top - popRect.height - 8);
        popover.style.left = left + 'px';
        popover.style.top = top + 'px';
      }

      function hidePopovers() {
        permissionPopover?.classList.remove('show');
        modelPopover?.classList.remove('show');
      }

      function showToast(message, ms = 2600) {
        if (!toast) return;
        toast.textContent = message;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
      }

      function activeModel() {
        const engine = activeEngine();
        return activeConversation().models?.[engine]
          || (engine === 'claude-cli'
            ? (lastRuntimeStatus?.claudeModel || lastRuntimeStatus?.model || 'deepseek-v4-pro')
            : (lastRuntimeStatus?.codexModel || lastRuntimeStatus?.model || 'gpt-5.5'));
      }

      async function setActiveModel(model) {
        const engine = activeEngine();
        const conversation = activeConversation();
        conversation.models = conversation.models || {};
        conversation.models[engine] = model;
        updateComposerMeta();
        hidePopovers();
        await fetch(apiUrl('/api/conversations/' + encodeURIComponent(activeId)), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, engine })
        }).catch(() => {});
      }

      function renderAttachmentPills() {
        document.querySelectorAll('.attachment-pill').forEach(el => el.remove());
        for (const item of pendingAttachments) {
          const pill = document.createElement('span');
          pill.className = 'attachment-pill';
          pill.title = item.path;
          const name = document.createElement('span');
          name.textContent = '附件 ' + item.name;
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = '×';
          remove.title = '移除附件';
          remove.addEventListener('click', () => {
            pendingAttachments = pendingAttachments.filter(entry => entry.path !== item.path);
            renderAttachmentPills();
            showToast('已移除附件。', 1400);
          });
          pill.append(name, remove);
          document.querySelector('.composer-tools')?.insertBefore(pill, document.querySelector('.composer-spacer'));
        }
      }

      async function uploadFiles(files) {
        for (const file of files) {
          showToast('正在上传：' + file.name, 1800);
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(reader.error || new Error('read failed'));
            reader.readAsDataURL(file);
          }).catch(error => {
            showToast('读取附件失败：' + (error.message || error));
            return '';
          });
          if (!dataUrl) continue;
          const response = await fetch(apiUrl('/api/attachments'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: file.name, type: file.type, data: dataUrl })
          }).catch(error => ({ ok: false, text: async () => error.message || String(error) }));
          if (!response.ok) {
            showToast('上传附件失败：' + await response.text(), 3600);
            continue;
          }
          const payload = await response.json();
          pendingAttachments.push(payload.attachment);
        }
        renderAttachmentPills();
        if (files.length) showToast('附件已添加，发送下一条消息时会带上。');
      }

      function attachmentPromptPrefix() {
        if (!pendingAttachments.length) return '';
        const lines = pendingAttachments.map(item => '- ' + item.name + ': ' + item.path);
        pendingAttachments = [];
        renderAttachmentPills();
        return '我已上传以下附件到当前设备本地，请按需读取/查看：\\n' + lines.join('\\n') + '\\n\\n';
      }

      function apiUrl(path) {
        return key ? path + '?key=' + encodeURIComponent(key) : path;
      }

      async function fetchJson(url, options = {}, timeoutMs = 12000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const requestOptions = { ...options };
        if (!requestOptions.signal) requestOptions.signal = controller.signal;
        try {
          const response = await fetch(url, requestOptions);
          if (!response.ok) throw new Error(await response.text());
          return response.json();
        } finally {
          clearTimeout(timer);
        }
      }

      async function loadConversations() {
        const url = apiUrl('/api/conversations') + (searchTerm ? '&q=' + encodeURIComponent(searchTerm) : '');
        const data = await fetchJson(url);
        conversations = Array.isArray(data.conversations) ? data.conversations : [];
        if (!activeId || !conversations.some(item => item.id === activeId)) activeId = conversations[0]?.id || '';
        if (!activeId && searchTerm) return;
        if (!activeId) {
          const created = await createConversation();
          activeId = created.id;
        }
        localStorage.setItem(activeKey, activeId);
      }

      async function loadProjects() {
        try {
          const data = await fetchJson(apiUrl('/api/projects'));
          projects = Array.isArray(data.projects) ? data.projects : [];
          projectSelect.innerHTML = '';
          for (const project of projects) {
            const option = document.createElement('option');
            option.value = project.id;
            option.textContent = project.name + ' · ' + project.workdir;
            projectSelect.appendChild(option);
          }
          if (!projects.length) {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = '暂无可用项目';
            projectSelect.appendChild(option);
          }
        } catch (error) {
          projects = [];
          projectSelect.innerHTML = '';
          const option = document.createElement('option');
          option.value = '';
          option.textContent = error?.name === 'AbortError' ? '项目加载超时' : '项目加载失败';
          projectSelect.appendChild(option);
          console.warn('[app] load projects failed', error);
        }
      }

      async function createConversation() {
        const data = await fetchJson(apiUrl('/api/conversations'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ engine: defaultEngine, projectId: projectSelect.value || '' })
        });
        const conversation = data.conversation;
        conversations.unshift(conversation);
        activeId = conversation.id;
        engineSelect.value = normalizeEngine(conversation.engine || defaultEngine);
        localStorage.setItem(activeKey, activeId);
        return conversation;
      }

      function activeConversation() {
        return conversations.find(item => item.id === activeId) || { messages: [] };
      }

      function findConversation(id) {
        return conversations.find(item => item.id === id);
      }

      function appendLocalMessage(conversationId, role, text) {
        const conversation = findConversation(conversationId);
        if (!conversation) return;
        conversation.messages = Array.isArray(conversation.messages) ? conversation.messages : [];
        conversation.messages.push({ role, text: String(text || ''), at: Date.now() });
        conversation.updatedAt = Date.now();
        conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        renderConversationList();
      }

      function replaceLastLocalAssistantMessage(conversationId, text) {
        const conversation = findConversation(conversationId);
        if (!conversation) return appendLocalMessage(conversationId, 'assistant', text);
        conversation.messages = Array.isArray(conversation.messages) ? conversation.messages : [];
        for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
          if (conversation.messages[index].role === 'assistant') {
            conversation.messages[index].text = String(text || '');
            conversation.messages[index].at = Date.now();
            conversation.updatedAt = Date.now();
            renderConversationList();
            return;
          }
        }
        appendLocalMessage(conversationId, 'assistant', text);
      }

      function normalizeEngine(value) {
        return value === 'app-server' ? 'app-server' : 'claude-cli';
      }

      function engineDisplayName(value) {
        return normalizeEngine(value) === 'app-server' ? 'Codex' : 'Claude Code';
      }

      function activeEngine() {
        return normalizeEngine(activeConversation().engine || engineSelect.value);
      }

      function activeProjectId() {
        return activeConversation().projectId || projectSelect.value || projects[0]?.id || '';
      }

      function activeProject() {
        const id = activeProjectId();
        return projects.find(project => project.id === id) || projects[0] || null;
      }

      function syncProjectSelect() {
        const id = activeProjectId();
        if (id) projectSelect.value = id;
        updateTaskPanel();
      }

      function formatElapsed(ms) {
        const seconds = Math.max(0, Math.floor(ms / 1000));
        const minutes = Math.floor(seconds / 60);
        const rest = seconds % 60;
        return minutes ? minutes + '分' + String(rest).padStart(2, '0') + '秒' : rest + '秒';
      }

      function setTaskRunning(message) {
        const project = activeProject();
        currentTask = {
          startedAt: Date.now(),
          engine: activeEngine(),
          projectName: project?.name || '-',
          workdir: project?.workdir || '',
          status: 'running',
          progress: message || '正在处理。'
        };
        if (taskTimer) clearInterval(taskTimer);
        taskTimer = setInterval(updateTaskPanel, 1000);
        updateTaskPanel();
      }

      function setTaskProgress(message) {
        if (!currentTask) return;
        currentTask.progress = message || currentTask.progress;
        updateTaskPanel();
      }

      function finishTask(status, message) {
        if (taskTimer) clearInterval(taskTimer);
        taskTimer = null;
        if (currentTask) {
          currentTask.status = status;
          currentTask.finishedAt = Date.now();
          currentTask.progress = message || currentTask.progress;
        }
        updateTaskPanel();
      }

      function updateTaskPanel() {
        if (taskPanel) {
          taskPanel.classList.toggle('toggleable', isMobileLayout());
          if (!isMobileLayout()) taskPanel.classList.remove('collapsed', 'expanded');
          else if (!taskPanel.classList.contains('collapsed') && !taskPanel.classList.contains('expanded')) {
            taskPanel.classList.add('collapsed');
          }
        }
        const engine = currentTask?.engine || activeEngine();
        const project = activeProject();
        const status = currentTask?.status || 'standby';
        const running = status === 'running';
        const error = status === 'error';
        taskDot.className = 'task-state-dot' + (running ? ' running' : error ? ' error' : '');
        taskTitle.textContent = running ? '任务运行中' : status === 'done' ? '最近任务完成' : error ? '最近任务失败' : '任务待命';
        taskEngine.textContent = engineDisplayName(engine);
        taskProject.textContent = currentTask?.projectName || project?.name || '-';
        taskProject.title = currentTask?.workdir || project?.workdir || '';
        taskComputer.textContent = lastRuntimeStatus?.bridge === 'online' ? '在线' : lastRuntimeStatus ? '离线' : '检查中';
        taskState.textContent = running ? 'running' : status;
        if (running && currentTask?.startedAt) {
          taskElapsed.textContent = formatElapsed(Date.now() - currentTask.startedAt);
        } else if (currentTask?.finishedAt && currentTask?.startedAt) {
          taskElapsed.textContent = '耗时 ' + formatElapsed(currentTask.finishedAt - currentTask.startedAt);
        } else {
          taskElapsed.textContent = '未运行';
        }
        taskProgress.textContent = currentTask?.progress || '等待你的下一条消息。';
      }

      function formatBytesClient(bytes) {
        const value = Number(bytes || 0);
        if (value < 1024) return value + ' B';
        if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
        return (value / 1024 / 1024).toFixed(1) + ' MB';
      }

      function fileApiUrl(path, params = {}) {
        const query = new URLSearchParams();
        if (key) query.set('key', key);
        query.set('projectId', activeProjectId());
        query.set('engine', activeEngine());
        for (const [name, value] of Object.entries(params)) {
          query.set(name, value || '');
        }
        return path + '?' + query.toString();
      }

      function resetFilePreview(message = '选择左侧文件查看预览。点击目录可进入。') {
        selectedFile = null;
        fileMeta.textContent = message;
        fileContent.textContent = '';
      }

      async function loadFileList(dir = currentDir) {
        currentDir = dir || '';
        selectedFile = null;
        fileTitle.textContent = '文件：' + (currentDir || '当前项目根目录');
        fileList.innerHTML = '<button class="file-row" type="button"><span>…</span><span class="name">加载中</span><span class="meta"></span></button>';
        resetFilePreview('正在读取目录。');
        try {
          const data = await fetchJson(fileApiUrl('/api/files', { path: currentDir }));
          currentDir = data.path || '';
          fileTitle.textContent = '文件：' + (currentDir || data.project?.name || '当前项目根目录');
          fileList.innerHTML = '';
          if (currentDir) {
            const up = document.createElement('button');
            up.type = 'button';
            up.className = 'file-row';
            up.innerHTML = '<span>↩</span><span class="name">..</span><span class="meta">上级</span>';
            up.addEventListener('click', () => loadFileList(data.parent || ''));
            fileList.appendChild(up);
          }
          if (!data.items?.length) {
            fileList.innerHTML += '<button class="file-row" type="button"><span>∅</span><span class="name">空目录</span><span class="meta"></span></button>';
          }
          for (const item of data.items || []) {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'file-row';
            const icon = item.type === 'directory' ? '📁' : item.type === 'file' ? '📄' : '·';
            const meta = item.type === 'file' ? formatBytesClient(item.size) : '目录';
            row.innerHTML = '<span>' + icon + '</span><span class="name"></span><span class="meta"></span>';
            row.querySelector('.name').textContent = item.name;
            row.querySelector('.meta').textContent = meta;
            row.title = item.path;
            row.addEventListener('click', () => {
              fileList.querySelectorAll('.file-row').forEach(el => el.classList.remove('active'));
              row.classList.add('active');
              if (item.type === 'directory') loadFileList(item.path);
              else if (item.type === 'file') previewFile(item.path);
              else resetFilePreview('暂不支持预览该类型。');
            });
            fileList.appendChild(row);
          }
          if (data.truncated) {
            const note = document.createElement('button');
            note.type = 'button';
            note.className = 'file-row';
            note.innerHTML = '<span>…</span><span class="name">目录项过多，仅显示前 300 项</span><span class="meta"></span>';
            fileList.appendChild(note);
          }
          resetFilePreview('选择左侧文件查看预览。当前目录：' + (currentDir || '/'));
        } catch (error) {
          fileList.innerHTML = '';
          resetFilePreview('读取目录失败：' + (error.message || error));
        }
      }

      async function previewFile(filePath) {
        selectedFile = filePath;
        fileMeta.textContent = '正在预览：' + filePath;
        fileContent.textContent = '';
        try {
          const data = await fetchJson(fileApiUrl('/api/files/preview', { path: filePath }));
          selectedFile = data.path || filePath;
          const bits = [
            data.path,
            formatBytesClient(data.size),
            data.binary ? '二进制' : '文本',
            data.truncated ? '未展开大文件' : ''
          ].filter(Boolean);
          fileMeta.textContent = bits.join(' · ');
          fileContent.textContent = data.message || data.text || '<空文件>';
        } catch (error) {
          fileMeta.textContent = '预览失败：' + (error.message || error);
          fileContent.textContent = '';
        }
      }

      function selectedFileTaskPrefix() {
        if (!selectedFile) {
          alert('请先在文件面板中选择一个文件。');
          return '';
        }
        return '当前项目工作目录中有文件：' + selectedFile + '\\n';
      }

      function askAboutSelectedFile(kind) {
        const prefix = selectedFileTaskPrefix();
        if (!prefix) return;
        let prompt = '';
        if (kind === 'explain') {
          prompt = prefix + '请读取并解释这个文件的主要功能、关键结构和可能需要注意的地方。';
        } else if (kind === 'review') {
          prompt = prefix + '请审查这个文件，重点找潜在 bug、风险、可维护性问题和必要的测试建议。先不要修改文件。';
        } else {
          const custom = input.value.trim();
          if (!custom) {
            alert('请先在输入框写明你希望如何处理当前文件。');
            input.focus();
            return;
          }
          input.value = '';
          autosizeInput();
          prompt = prefix + custom;
        }
        sendMessage(prompt);
      }

      function showContextMenu(event, conversationId) {
        event.preventDefault();
        contextConversationId = conversationId;
        const x = Math.min(event.clientX || 12, window.innerWidth - 132);
        const y = Math.min(event.clientY || 120, window.innerHeight - 90);
        contextMenu.style.left = x + 'px';
        contextMenu.style.top = y + 'px';
        contextMenu.style.display = 'block';
      }

      function hideContextMenu() {
        contextMenu.style.display = 'none';
      }

      async function renameConversation(id) {
        const item = conversations.find(conversation => conversation.id === id);
        if (!item) return;
        const name = prompt('输入新的会话名称：', item.title || '新会话');
        if (name === null) return;
        const title = name.trim();
        if (!title) return;
        const data = await fetchJson(apiUrl('/api/conversations/' + encodeURIComponent(id)), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title })
        });
        Object.assign(item, data.conversation || {});
        renderConversationList();
        renderHistory();
      }

      async function deleteConversation(id) {
        const item = conversations.find(conversation => conversation.id === id);
        if (!item) return;
        if (!confirm('删除会话“' + (item.title || '新会话') + '”？此操作不可撤销。')) return;
        await fetch(apiUrl('/api/conversations/' + encodeURIComponent(id)), { method: 'DELETE' });
        if (activeId === id) activeId = '';
        await loadConversations();
        renderConversationList();
        renderHistory();
      }

      function exportConversation(id) {
        if (!id) return;
        location.href = apiUrl('/api/conversations/' + encodeURIComponent(id) + '/export');
      }

      function renderConversationList() {
        chatList.innerHTML = '';
        for (const item of conversations) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'chat-item' + (item.id === activeId ? ' active' : '');
          button.textContent = '[' + engineDisplayName(item.engine).replace(' Code', '') + '] ' + (item.title || '新会话');
          const time = document.createElement('span');
          time.className = 'chat-time';
          time.textContent = new Date(item.updatedAt || Date.now()).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
          button.appendChild(time);
          button.addEventListener('click', () => {
            hideContextMenu();
            activeId = item.id;
            localStorage.setItem(activeKey, activeId);
            engineSelect.value = activeEngine();
            setMobileView('chat');
            renderConversationList();
            renderHistory();
          });
          button.addEventListener('contextmenu', event => showContextMenu(event, item.id));
          button.addEventListener('pointerdown', event => {
            if (event.pointerType === 'mouse') return;
            clearTimeout(longPressTimer);
            longPressTimer = setTimeout(() => showContextMenu(event, item.id), 650);
          });
          button.addEventListener('pointerup', () => clearTimeout(longPressTimer));
          button.addEventListener('pointercancel', () => clearTimeout(longPressTimer));
          chatList.appendChild(button);
        }
      }

      function addBubble(className, text) {
        const el = document.createElement('div');
        el.className = className;
        setBubbleText(el, text);
        messages.appendChild(el);
        messages.scrollTop = messages.scrollHeight;
        return el;
      }

      function setBubbleText(el, text) {
        if (el.classList.contains('assistant')) {
          el.classList.add('markdown');
          try {
            el.innerHTML = renderMarkdown(text);
            wireCopyButtons(el);
          } catch (error) {
            console.warn('Markdown render failed', error);
            el.classList.remove('markdown');
            el.textContent = text;
          }
        } else {
          el.textContent = text;
        }
      }

      function escapeHtml(value) {
        return String(value || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function inlineMarkdown(value) {
        return escapeHtml(value)
          .replace(new RegExp('\`([^\`]+)\`', 'g'), '<code>$1</code>')
          .replace(new RegExp('\\\\*\\\\*([^*]+)\\\\*\\\\*', 'g'), '<strong>$1</strong>');
      }

      function renderMarkdown(value) {
        const text = String(value || '');
        const parts = [];
        let rest = text;
        const codeRe = /\`\`\`([a-zA-Z0-9_-]*)\\n?([\\s\\S]*?)\`\`\`/m;
        while (rest) {
          const match = rest.match(codeRe);
          if (!match) {
            parts.push(renderMarkdownText(rest));
            break;
          }
          parts.push(renderMarkdownText(rest.slice(0, match.index)));
          const lang = match[1] || 'text';
          const code = match[2] || '';
          parts.push('<div class="code-block"><div class="code-head"><span>' + escapeHtml(lang) + '</span><button type="button" class="copy-code">复制</button></div><pre><code>' + escapeHtml(code) + '</code></pre></div>');
          rest = rest.slice(match.index + match[0].length);
        }
        return parts.join('');
      }

      function renderMarkdownText(text) {
        const blocks = String(text || '').trim().split(/\\n{2,}/).filter(Boolean);
        if (!blocks.length) return '';
        return blocks.map(block => {
          const lines = block.split(/\\n/);
          if (lines.every(line => /^\\s*[-*]\\s+/.test(line))) {
            return '<ul>' + lines.map(line => '<li>' + inlineMarkdown(line.replace(/^\\s*[-*]\\s+/, '')) + '</li>').join('') + '</ul>';
          }
          if (lines.every(line => /^\\s*\\d+[.)]\\s+/.test(line))) {
            return '<ol>' + lines.map(line => '<li>' + inlineMarkdown(line.replace(/^\\s*\\d+[.)]\\s+/, '')) + '</li>').join('') + '</ol>';
          }
          return '<p>' + inlineMarkdown(block).replace(/\\n/g, '<br>') + '</p>';
        }).join('');
      }

      function wireCopyButtons(root) {
        root.querySelectorAll('.copy-code').forEach(button => {
          button.addEventListener('click', async () => {
            const code = button.closest('.code-block')?.querySelector('code')?.textContent || '';
            await navigator.clipboard.writeText(code).catch(() => {});
            const old = button.textContent;
            button.textContent = '已复制';
            setTimeout(() => button.textContent = old, 1000);
          });
        });
      }

      function renderHistory() {
        messages.innerHTML = '';
        if (searchTerm && !activeId) {
          addBubble('msg assistant', '没有找到匹配的会话记录。');
          return;
        }
        const conversation = activeConversation();
        engineSelect.value = activeEngine();
        syncProjectSelect();
        updateComposerMeta();
        input.placeholder = '给 ' + engineDisplayName(activeEngine()) + ' 发消息';
        const history = Array.isArray(conversation.messages) ? conversation.messages : [];
        if (!history.length) {
          addBubble('msg assistant', '已连接。当前引擎：' + engineDisplayName(activeEngine()) + '。可用右上角下拉框切换 Claude / Codex；点“新会话”开启新会话；点“退出”删除当前会话。');
          return;
        }
        for (const item of history) {
          addBubble(item.role === 'user' ? 'msg user' : 'msg assistant', item.text);
        }
      }

      async function refreshConversations() {
        const previous = activeId;
        await loadConversations();
        if (previous && conversations.some(item => item.id === previous)) activeId = previous;
        localStorage.setItem(activeKey, activeId);
        renderConversationList();
      }

      function setBusy(value) {
        send.disabled = false;
        input.disabled = false;
        newChat.disabled = value;
        exit.disabled = value;
        engineSelect.disabled = value;
        projectSelect.disabled = value;
        stop.style.display = value ? 'block' : 'none';
      }

      async function updateStatus() {
        try {
          const data = await fetchJson(apiUrl('/api/status'));
          lastRuntimeStatus = data;
          const online = data.bridge === 'online';
          const engineName = data.engine === 'claude-cli' ? 'Claude Code' : 'Codex';
          const engineState = data.engine === 'claude-cli' ? data.claude : data.codex;
          statusDot.className = 'dot ' + (online ? 'online' : 'offline');
          statusText.textContent = online
            ? '电脑在线 · ' + engineName + ' ' + engineState + ' · ' + data.model
            : '电脑离线';
          updateComposerMeta();
        } catch (error) {
          lastRuntimeStatus = { bridge: 'offline', error: error?.message || String(error || '') };
          statusDot.className = 'dot offline';
          statusText.textContent = error?.name === 'AbortError'
            ? '连接超时，请刷新或检查隧道'
            : '电脑离线或接口不可用';
          updateComposerMeta();
        }
        updateTaskPanel();
      }

      async function sendMessage(text, confirmed = false, echo = true, queuedConversationId = activeId) {
        if (isSending && !confirmed) {
          const queuedId = queuedConversationId || activeId;
          if (echo) {
            addBubble('msg user', text);
            appendLocalMessage(queuedId, 'user', text);
          }
          const notice = addBubble('progress', '已加入队列，当前回复结束后自动发送。');
          messageQueue.push({ text, confirmed, echo: false, conversationId: queuedId, notice });
          return;
        }
        isSending = true;
        try {
          await runMessage(text, confirmed, echo, queuedConversationId || activeId);
        } finally {
          isSending = false;
          const next = messageQueue.shift();
          if (next) {
            if (next.notice?.isConnected) next.notice.remove();
            setTimeout(() => sendMessage(next.text, next.confirmed, next.echo, next.conversationId), 0);
          }
        }
      }

      async function runMessage(text, confirmed = false, echo = true, conversationId = activeId) {
        const sendingId = conversationId || activeId;
        let receivedAnswer = false;
        if (echo) {
          addBubble('msg user', text);
          appendLocalMessage(sendingId, 'user', text);
        }
        const initialProgress = engineDisplayName(activeEngine()) + ' 收到，正在处理。';
        const progress = addBubble('progress', initialProgress);
        setTaskRunning(initialProgress);
        setBusy(true);
        currentController = new AbortController();
        try {
          const response = await fetch(apiUrl('/api/chat'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: currentController.signal,
            body: JSON.stringify({ message: text, conversationId: sendingId, confirmed, engine: activeEngine(), projectId: activeProjectId(), model: activeModel() })
          });
          if (response.status === 409) {
            const data = await response.json();
            progress.remove();
            const ok = confirm((data.message || '这个任务需要确认。') + '\\n\\n确认后 Codex 才会继续执行。');
            if (ok) {
              setTaskProgress('已确认，继续执行。');
              await runMessage(text, true, false, sendingId);
            } else {
              addBubble('msg assistant', '已取消：' + (data.risk?.label || '需要确认的任务'));
              finishTask('stopped', '已取消：' + (data.risk?.label || '需要确认的任务'));
            }
            return;
          }
          if (!response.ok || !response.body) throw new Error(await response.text());
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let assistantBubble = null;
          let assistantText = '';
          const processStreamLine = line => {
            const trimmed = String(line || '').trim();
            if (!trimmed) return;
            try {
              handleStreamEvent(JSON.parse(trimmed));
            } catch (error) {
              console.warn('Bad stream event', trimmed, error);
            }
          };
          const handleStreamEvent = event => {
            if (event.type === 'progress' || event.type === 'status') {
              progress.textContent = event.data;
              setTaskProgress(event.data);
            }
            if (event.type === 'engine') {
              engineSelect.value = normalizeEngine(event.data);
              if (currentTask) currentTask.engine = normalizeEngine(event.data);
              updateTaskPanel();
            }
            if (event.type === 'delta') {
              if (progress.isConnected) progress.remove();
              setTaskProgress('正在生成回复。');
              assistantText += event.data || '';
              if (!assistantBubble) assistantBubble = addBubble('msg assistant', assistantText);
              else setBubbleText(assistantBubble, assistantText);
            }
            if (event.type === 'answer') {
              if (progress.isConnected) progress.remove();
              receivedAnswer = true;
              const finalText = event.data || assistantText || 'Task completed, but no text was returned.';
              if (assistantBubble) setBubbleText(assistantBubble, finalText);
              else assistantBubble = addBubble('msg assistant', finalText);
              replaceLastLocalAssistantMessage(sendingId, finalText);
              finishTask('done', '任务完成。');
            }
            if (event.type === 'error') {
              progress.remove();
              addBubble('msg assistant', '任务失败：' + event.data);
              finishTask('error', '任务失败：' + event.data);
            }
          };
          while (true) {
            const result = await reader.read();
            if (result.done) break;
            buffer += decoder.decode(result.value, { stream: true });
            const lines = buffer.split('\\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
              processStreamLine(line);
            }
          }
          const remaining = buffer + decoder.decode();
          for (const line of remaining.split('\\n')) processStreamLine(line);
          await refreshConversations();
          if (activeId === sendingId) {
            if (receivedAnswer) renderConversationList();
            else renderHistory();
          }
        } catch (error) {
          progress.remove();
          let recoveredFromHistory = false;
          try {
            await refreshConversations();
            const conversation = findConversation(sendingId);
            const lastMessage = Array.isArray(conversation?.messages) ? conversation.messages[conversation.messages.length - 1] : null;
            if (lastMessage?.role === 'assistant') {
              activeId = sendingId;
              renderHistory();
              recoveredFromHistory = true;
            }
          } catch {}
          if (recoveredFromHistory) return;
          if (error.name === 'AbortError') {
            addBubble('msg assistant', '已停止接收当前任务输出。后台任务可能还会在本机完成。');
            finishTask('stopped', '已停止接收输出。');
          } else {
            addBubble('msg assistant', '请求失败：' + (error.message || error));
            finishTask('error', '请求失败：' + (error.message || error));
          }
        } finally {
          currentController = null;
          if (currentTask?.status === 'running') finishTask('done', '任务已结束。');
          setBusy(false);
          input.focus();
        }
      }

      form.addEventListener('submit', event => {
        event.preventDefault();
        const text = input.value.trim();
        const prefix = attachmentPromptPrefix();
        if (!text && !prefix) return;
        input.value = '';
        autosizeInput();
        sendMessage(prefix + text);
      });

      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        if (!send.disabled) form.requestSubmit();
      });

      input.addEventListener('input', autosizeInput);
      input.addEventListener('focus', () => {
        setMobileView('chat');
        document.body.classList.add('composer-focused');
        setTimeout(updateKeyboardOffset, 80);
      });
      input.addEventListener('blur', () => {
        setTimeout(() => {
          document.body.classList.remove('composer-focused');
          updateKeyboardOffset();
        }, 120);
      });
      window.visualViewport?.addEventListener('resize', updateKeyboardOffset);
      window.visualViewport?.addEventListener('scroll', updateKeyboardOffset);
      window.addEventListener('resize', updateKeyboardOffset);

      document.addEventListener('click', event => {
        if (event.target.closest('.composer-popover') || event.target.closest('.tool-chip')) return;
        hidePopovers();
      });

      taskPanel?.addEventListener('click', () => {
        if (!isMobileLayout()) return;
        const expanded = taskPanel.classList.toggle('expanded');
        taskPanel.classList.toggle('collapsed', !expanded);
      });

      window.addEventListener('resize', () => {
        if (!taskPanel) return;
        if (isMobileLayout()) {
          taskPanel.classList.add('toggleable');
          if (!taskPanel.classList.contains('expanded')) taskPanel.classList.add('collapsed');
        } else {
          taskPanel.classList.remove('toggleable', 'collapsed', 'expanded');
        }
      });

      newChat.addEventListener('click', async () => {
        setBusy(true);
        try {
          engineSelect.value = defaultEngine;
          await createConversation();
          await refreshConversations();
          renderHistory();
          setMobileView('chat');
          input.focus();
        } finally {
          setBusy(false);
        }
      });

      stop.addEventListener('click', () => {
        currentController?.abort();
      });

      engineSelect.addEventListener('change', async () => {
        if (!activeId) return;
        const engine = normalizeEngine(engineSelect.value);
        const conversation = activeConversation();
        conversation.engine = engine;
        input.placeholder = '给 ' + engineDisplayName(engine) + ' 发消息';
        updateComposerMeta();
        updateTaskPanel();
        renderConversationList();
        addBubble('progress', '已切换当前会话引擎：' + engineDisplayName(engine));
        await fetch(apiUrl('/api/conversations/' + encodeURIComponent(activeId)), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ engine })
        }).catch(() => {});
      });

      projectSelect.addEventListener('change', async () => {
        if (!activeId) return;
        const conversation = activeConversation();
        conversation.projectId = projectSelect.value;
        updateTaskPanel();
        currentDir = '';
        await loadFileList('');
        addBubble('progress', '已切换当前会话项目。下一条消息会在新工作目录中执行。');
        await fetch(apiUrl('/api/conversations/' + encodeURIComponent(activeId)), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: projectSelect.value })
        }).catch(() => {});
      });

      modelChip.addEventListener('click', () => {
        const engine = activeEngine();
        const current = activeModel();
        const html = (modelOptions[engine] || []).map(model =>
          '<button type="button" class="model-option' + (model === current ? ' active' : '') + '" data-model="' + escapeHtml(model) + '">' +
          '<span>' + escapeHtml(model) + '</span><span>' + (model === current ? '✓' : '') + '</span></button>'
        ).join('');
        showPopover(modelChip, modelPopover, html);
        modelPopover.querySelectorAll('.model-option').forEach(button => {
          button.addEventListener('click', () => setActiveModel(button.dataset.model || ''));
        });
      });

      attachButton.addEventListener('click', () => {
        const picker = document.createElement('input');
        picker.type = 'file';
        picker.multiple = true;
        picker.style.position = 'fixed';
        picker.style.left = '-9999px';
        picker.addEventListener('change', async () => {
          const files = Array.from(picker.files || []);
          picker.remove();
          await uploadFiles(files);
        });
        document.body.appendChild(picker);
        picker.click();
      });

      fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = '';
        await uploadFiles(files);
      });

      voiceButton.addEventListener('click', () => {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) {
          showToast('当前浏览器不支持网页语音输入，可用键盘自带语音。', 3600);
          return;
        }
        if (!recognition) {
          recognition = new SpeechRecognition();
          recognition.lang = 'zh-CN';
          recognition.interimResults = true;
          recognition.continuous = false;
          recognition.onstart = () => {
            recognitionRunning = true;
            voiceTranscript = '';
            setMobileView('chat');
            document.body.classList.add('composer-focused');
            input.focus({ preventScroll: true });
            voiceButton.classList.add('listening');
            showToast('正在听，请开始说话。', 1800);
          };
          recognition.onresult = event => {
            const text = Array.from(event.results)
              .map(result => result[0]?.transcript || '')
              .join('')
              .replace(/\s+/g, ' ')
              .trim();
            if (text) {
              voiceTranscript = text;
              const nextValue = [voiceBaseText, voiceTranscript].filter(Boolean).join(voiceBaseText ? '\\n' : '');
              input.value = nextValue;
              autosizeInput();
              input.focus({ preventScroll: true });
              input.setSelectionRange(input.value.length, input.value.length);
              updateKeyboardOffset();
            }
          };
          recognition.onend = () => {
            recognitionRunning = false;
            voiceButton.classList.remove('listening');
            input.placeholder = '给 ' + engineDisplayName(activeEngine()) + ' 发消息';
            input.focus({ preventScroll: true });
            showToast(voiceTranscript.trim() ? '语音已转成文字。' : '没有识别到文字，请重试或使用键盘语音。', 2200);
          };
          recognition.onerror = event => {
            recognitionRunning = false;
            voiceButton.classList.remove('listening');
            input.placeholder = '给 ' + engineDisplayName(activeEngine()) + ' 发消息';
            if (event.error === 'not-allowed') {
              showToast('麦克风权限被拒绝。请到系统设置里允许此桌面应用/浏览器使用麦克风，或使用键盘自带语音。', 5600);
            } else {
              showToast('语音输入失败：' + event.error, 3000);
            }
          };
        }
        if (recognitionRunning) {
          try {
            recognition.stop();
          } catch {}
          recognitionRunning = false;
          voiceButton.classList.remove('listening');
          input.placeholder = '给 ' + engineDisplayName(activeEngine()) + ' 发消息';
          showToast('已停止语音输入。', 1400);
          input.focus();
          return;
        }
        setMobileView('chat');
        voiceBaseText = input.value.trim();
        voiceTranscript = '';
        document.body.classList.add('composer-focused');
        input.placeholder = '正在听，请说话...';
        input.focus({ preventScroll: true });
        voiceButton.classList.add('listening');
        showToast('正在听，请开始说话。', 1800);
        try {
          recognition.start();
        } catch (error) {
          recognitionRunning = false;
          input.placeholder = '给 ' + engineDisplayName(activeEngine()) + ' 发消息';
          voiceButton.classList.remove('listening');
          if (/already started/i.test(error.message || '')) {
            recognitionRunning = true;
            voiceButton.classList.add('listening');
            showToast('语音输入正在进行中，再点一次可停止。', 2200);
          } else {
            showToast('语音输入无法启动：' + (error.message || error), 3600);
          }
          input.focus();
        }
      });

      fileUp.addEventListener('click', () => {
        const parent = currentDir ? currentDir.split('/').slice(0, -1).join('/') : '';
        loadFileList(parent);
      });

      fileRefresh.addEventListener('click', () => loadFileList(currentDir));

      fileCopyPath.addEventListener('click', async () => {
        if (!selectedFile) {
          alert('请先选择一个文件。');
          return;
        }
        await navigator.clipboard.writeText(selectedFile).catch(() => {});
        fileMeta.textContent = '已复制相对路径：' + selectedFile;
      });

      fileAskExplain.addEventListener('click', () => askAboutSelectedFile('explain'));
      fileAskReview.addEventListener('click', () => askAboutSelectedFile('review'));
      fileAskCustom.addEventListener('click', () => askAboutSelectedFile('custom'));

      tabSessions?.addEventListener('click', () => setMobileView('sessions'));
      tabFiles?.addEventListener('click', () => setMobileView('files'));
      tabChat?.addEventListener('click', () => setMobileView('chat'));

      document.addEventListener('click', event => {
        if (!contextMenu.contains(event.target)) hideContextMenu();
      });

      renameChat.addEventListener('click', async () => {
        const id = contextConversationId;
        hideContextMenu();
        await renameConversation(id).catch(error => addBubble('msg assistant', '重命名失败：' + (error.message || error)));
      });

      exportChat.addEventListener('click', () => {
        const id = contextConversationId;
        hideContextMenu();
        exportConversation(id);
      });

      deleteChat.addEventListener('click', async () => {
        const id = contextConversationId;
        hideContextMenu();
        await deleteConversation(id).catch(error => addBubble('msg assistant', '删除失败：' + (error.message || error)));
      });

      search.addEventListener('input', async () => {
        searchTerm = search.value.trim();
        try {
          await loadConversations();
          renderConversationList();
          renderHistory();
        } catch (error) {
          addBubble('msg assistant', '搜索失败：' + (error.message || error));
        }
      });

      exit.addEventListener('click', async () => {
        if (!confirm('退出会删除当前会话记录并重置对应 Codex 会话，继续吗？')) return;
        const conversationId = activeId;
        setBusy(true);
        try {
          await fetch(apiUrl('/api/conversations/' + encodeURIComponent(conversationId)), { method: 'DELETE' });
          activeId = '';
          await loadConversations();
          renderConversationList();
          renderHistory();
        } finally {
          setBusy(false);
        }
      });

      (async () => {
        initInstallGuide();
        initMobileView();
        if (healthLink) healthLink.href = apiUrl('/health');
        updateTaskPanel();
        setInterval(updateStatus, 15000);

        await updateStatus();
        await loadProjects();

        try {
          await loadConversations();
        } catch (error) {
          console.warn('[app] load conversations failed', error);
          addBubble('msg assistant', '加载会话失败：' + (error.message || error));
        }

        renderConversationList();
        renderHistory();

        try {
          await loadFileList('');
        } catch (error) {
          console.warn('[app] load files failed', error);
        }

        updateTaskPanel();
      })().catch(error => {
        console.error('[app] init failed', error);
        lastRuntimeStatus = { bridge: 'offline', error: error?.message || String(error || '') };
        statusDot.className = 'dot offline';
        statusText.textContent = '页面初始化失败：' + (error?.message || error);
        updateTaskPanel();
      });
    </script>
</body>
</html>`;
}

function renderHealthPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(appName)} Health</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f5f7f8;
      color: #17202a;
    }
    header {
      padding: 18px 20px;
      background: #ffffff;
      border-bottom: 1px solid #e4e8eb;
      position: sticky;
      top: 0;
    }
    h1 { margin: 0; font-size: 20px; }
    .sub { margin-top: 4px; color: #65717c; font-size: 13px; }
    main {
      padding: 16px;
      display: grid;
      gap: 14px;
      max-width: 1100px;
      margin: 0 auto;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e4e8eb;
      border-radius: 8px;
      padding: 14px;
    }
    .label { color: #65717c; font-size: 12px; }
    .value { margin-top: 6px; font-size: 18px; font-weight: 700; overflow-wrap: anywhere; }
    .ok { color: #0b8f52; }
    .bad { color: #c73b3b; }
    .warn { color: #9b6a00; }
    pre {
      margin: 8px 0 0;
      padding: 10px;
      background: #111820;
      color: #e8edf2;
      border-radius: 6px;
      overflow-x: auto;
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
    }
    button {
      border: 0;
      border-radius: 8px;
      background: #13b66b;
      color: white;
      padding: 9px 12px;
      font-weight: 700;
    }
    button.danger { background: #c73b3b; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    .diagnostics { display: grid; gap: 10px; margin-top: 10px; }
    .check { border: 1px solid #e4e8eb; border-radius: 8px; padding: 12px; background: #ffffff; }
    .check-head { display: flex; justify-content: space-between; gap: 10px; font-weight: 800; }
    .pill { border-radius: 999px; padding: 3px 8px; font-size: 12px; font-weight: 800; background: #eef2f5; color: #46515c; }
    .pill.ok { background: #e8f7ef; color: #087d47; }
    .pill.warn { background: #fff7df; color: #9b6a00; }
    .pill.bad { background: #fff1f1; color: #c73b3b; }
    .check-detail { margin-top: 6px; color: #46515c; line-height: 1.55; overflow-wrap: anywhere; }
    .check-suggestion { margin-top: 6px; color: #65717c; font-size: 13px; line-height: 1.5; }
  </style>
</head>
<body>
  <header>
    <h1>${engineTitle()}健康检查</h1>
    <div class="sub" id="checkedAt">加载中...</div>
  </header>
  <main>
    <div class="actions">
      <button id="refresh" type="button">刷新状态</button>
      <button class="danger" id="restart" type="button">重启服务</button>
    </div>
    <section class="grid" id="cards"></section>
    <section class="card">
      <div class="label">自动诊断</div>
      <div class="sub" id="diagSummary">加载中...</div>
      <div class="diagnostics" id="diagnostics"></div>
    </section>
    <section class="card">
      <div class="label">最近错误</div>
      <pre id="errors">加载中...</pre>
    </section>
    <section class="card">
      <div class="label">启动日志</div>
      <pre id="logs">加载中...</pre>
    </section>
  </main>
  <script>
    const key = new URLSearchParams(location.search).get('key') || '';
    const cards = document.getElementById('cards');
    const errors = document.getElementById('errors');
    const logs = document.getElementById('logs');
    const checkedAt = document.getElementById('checkedAt');
    const diagnostics = document.getElementById('diagnostics');
    const diagSummary = document.getElementById('diagSummary');
    const refresh = document.getElementById('refresh');
    const restart = document.getElementById('restart');

    function card(label, value, cls = '') {
      const div = document.createElement('div');
      div.className = 'card';
      div.innerHTML = '<div class="label"></div><div class="value"></div>';
      div.children[0].textContent = label;
      div.children[1].textContent = value;
      if (cls) div.children[1].className += ' ' + cls;
      return div;
    }

    function render(data) {
      const status = data.status || {};
      const storage = data.storage || {};
      const cloudflare = data.cloudflare || {};
      const cloudflared = data.processes?.cloudflared || {};
      cards.innerHTML = '';
      cards.append(
        card('Device', status.deviceName || ''),
        card('Bridge', status.bridge || 'unknown', status.bridge === 'online' ? 'ok' : 'bad'),
        card('Default Engine', status.engine || 'unknown'),
        card('Codex', status.codex || 'standby', status.codex === 'online' ? 'ok' : status.codex === 'standby' ? 'warn' : 'bad'),
        card('Claude Code', status.claude || 'standby', status.claude === 'online' ? 'ok' : status.claude === 'standby' ? 'warn' : 'bad'),
        card('Cloudflared Process', cloudflared.running ? 'running ' + (cloudflared.pids || []).join(', ') : 'stopped', cloudflared.running ? 'ok' : 'bad'),
        card('Public Tunnel', cloudflare.publicReachable ? cloudflare.publicStatus : cloudflare.publicStatus || 'unknown', cloudflare.publicReachable ? 'ok' : 'bad'),
        card('Codex Model', status.codexModel || ''),
        card('Claude Model', status.claudeModel || ''),
        card('Codex Workdir', status.codexWorkdir || ''),
        card('Claude Workdir', status.claudeWorkdir || ''),
        card('Permission', status.permissionLevel || ''),
        card('Uptime', (status.uptimeSeconds || 0) + 's'),
        card('Conversations', String(storage.conversationCount ?? 0)),
        card('Messages', String(storage.messageCount ?? 0)),
        card('Devices', String(storage.deviceCount ?? 0)),
        card('Invites', String(storage.inviteCount ?? 0)),
        card('Audit Events', String(storage.auditCount ?? 0)),
        card('Conversation DB', formatBytes(storage.conversationFile?.sizeBytes || 0)),
        card('Access DB', formatBytes(storage.accessFile?.sizeBytes || 0)),
        card('Audit DB', formatBytes(storage.auditFile?.sizeBytes || 0)),
        card('Node PID', String(status.pid || ''))
      );
      checkedAt.textContent = '检查时间：' + new Date(data.checkedAt).toLocaleString('zh-CN');
      const recentErrors = data.logs?.recentErrors || [];
      errors.textContent = recentErrors.length
        ? recentErrors.map(item => '[' + shortName(item.file) + '] ' + item.line).join('\\n')
        : '暂无最近错误。';
      const startup = data.logs?.startup || [];
      logs.textContent = startup.length
        ? startup.map(item => '## ' + shortName(item.file) + '\\n' + (item.tail || []).join('\\n')).join('\\n\\n')
        : '暂无启动日志。';
    }

    function renderDiagnostics(data) {
      diagSummary.textContent = data.summary || '未知';
      diagnostics.innerHTML = '';
      for (const item of data.checks || []) {
        const div = document.createElement('div');
        div.className = 'check';
        div.innerHTML =
          '<div class="check-head"><span class="title"></span><span class="pill"></span></div>' +
          '<div class="check-detail"></div>' +
          '<div class="check-suggestion"></div>';
        div.querySelector('.title').textContent = item.title || '检查项';
        const pill = div.querySelector('.pill');
        pill.className = 'pill ' + (item.level || '');
        pill.textContent = item.level === 'bad' ? '失败' : item.level === 'warn' ? '警告' : '通过';
        div.querySelector('.check-detail').textContent = item.detail || '';
        const suggestion = div.querySelector('.check-suggestion');
        if (item.suggestion) suggestion.textContent = '建议：' + item.suggestion;
        else suggestion.style.display = 'none';
        diagnostics.appendChild(div);
      }
    }

    function shortName(value) {
      return String(value || '').split(/[\\\\/]/).pop();
    }

    function formatBytes(bytes) {
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    }

    function api(path) {
      return key ? path + '?key=' + encodeURIComponent(key) : path;
    }

    async function load() {
      const response = await fetch(api('/api/health'));
      if (!response.ok) throw new Error(await response.text());
      render(await response.json());
      const diagnosticResponse = await fetch(api('/api/diagnostics'));
      if (!diagnosticResponse.ok) throw new Error(await diagnosticResponse.text());
      renderDiagnostics(await diagnosticResponse.json());
    }

    refresh.addEventListener('click', () => load().catch(error => {
      errors.textContent = '加载失败：' + (error.message || error);
    }));

    restart.addEventListener('click', async () => {
      if (!key) {
        alert('只有管理员 key 入口可以远程重启服务。');
        return;
      }
      const text = prompt('重启会短暂中断微信助手。请输入 restart 确认：');
      if (text !== 'restart') return;
      restart.disabled = true;
      try {
        const response = await fetch(api('/api/restart'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: 'restart' })
        });
        if (!response.ok) throw new Error(await response.text());
        checkedAt.textContent = '已发送重启指令，10 秒后自动刷新...';
        setTimeout(() => load().finally(() => { restart.disabled = false; }), 10000);
      } catch (error) {
        restart.disabled = false;
        errors.textContent = '重启失败：' + (error.message || error);
      }
    });

    load().catch(error => {
      checkedAt.textContent = '加载失败';
      errors.textContent = error.message || String(error);
      logs.textContent = '';
    });
  </script>
</body>
</html>`;
}

function engineTitle() {
  return appName;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAccessPage(title, bodyHtml) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f7f8; color: #17202a; }
    main { max-width: 980px; margin: 0 auto; padding: 24px 16px; }
    .panel { background: #fff; border: 1px solid #e4e8eb; border-radius: 10px; padding: 20px 22px; box-shadow: 0 8px 22px rgba(0,0,0,.04); }
    h1 { font-size: 22px; margin: 0 0 10px; }
    p { line-height: 1.65; color: #46515c; }
    .muted { color: #7b8791; font-size: 13px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 14px; }
    a, button { border: 0; border-radius: 8px; background: #13b66b; color: #fff; text-decoration: none; padding: 10px 14px; font: inherit; font-weight: 700; cursor: pointer; }
    button.secondary, a.secondary { background: #eef2f5; color: #17202a; }
    button.danger { background: #fff1f1; color: #bd2c2c; }
    code { background: #eef2f5; padding: 2px 5px; border-radius: 5px; word-break: break-all; }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 16px 0; }
    .toolbar select { height: 42px; border: 1px solid #d5dce1; border-radius: 8px; padding: 0 10px; font: inherit; background: #fff; }
    .invite-box { margin: 10px 0 0; padding: 10px 12px; border-radius: 8px; background: #f7faf9; border: 1px solid #dfe8e3; display: none; }
    .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin: 14px 0; }
    .summary-card { padding: 12px; border: 1px solid #e4e8eb; border-radius: 10px; background: #fbfcfd; }
    .summary-card .label { color: #65717c; font-size: 12px; }
    .summary-card .value { margin-top: 4px; font-size: 22px; font-weight: 800; }
    .section-title { margin: 20px 0 8px; font-size: 17px; }
    .device-list { display: grid; gap: 10px; margin-top: 14px; }
    .device-card, .invite-card, .audit-card { display: grid; grid-template-columns: minmax(0, 1fr) 160px; gap: 14px; padding: 14px; border: 1px solid #e4e8eb; border-radius: 10px; background: #fbfcfd; }
    .device-main { min-width: 0; }
    .device-id { font-family: Consolas, "SFMono-Regular", monospace; font-weight: 700; word-break: break-all; }
    .device-meta { display: flex; flex-wrap: wrap; gap: 8px 14px; margin-top: 8px; color: #46515c; font-size: 13px; }
    .ua { margin-top: 8px; color: #7b8791; font-size: 13px; line-height: 1.45; word-break: break-word; }
    .device-side { display: flex; flex-direction: column; align-items: stretch; gap: 8px; }
    .badge { align-self: flex-start; border-radius: 999px; padding: 4px 9px; font-size: 12px; font-weight: 700; background: #eef2f5; color: #46515c; }
    .badge.pending { background: #fff7df; color: #936500; }
    .badge.approved { background: #e8f7ef; color: #087d47; }
    .badge.rejected { background: #fff1f1; color: #bd2c2c; }
    .actions { display: grid; gap: 8px; margin-top: auto; }
    .empty { padding: 24px; text-align: center; color: #7b8791; border: 1px dashed #ccd5dc; border-radius: 10px; }
    @media (max-width: 720px) {
      main { padding: 14px 10px; }
      .panel { padding: 14px; }
      .toolbar { display: grid; grid-template-columns: 1fr; }
      .toolbar a, .toolbar button { width: 100%; text-align: center; }
      .device-card, .invite-card, .audit-card { grid-template-columns: 1fr; }
      .device-side { flex-direction: row; flex-wrap: wrap; align-items: center; }
      .actions { width: 100%; grid-template-columns: repeat(3, 1fr); }
      .actions button { padding: 9px 8px; }
    }
    .inline-form { display: grid; grid-template-columns: minmax(0, 1fr) 132px auto; gap: 8px; margin-top: 12px; }
    .inline-form input,
    .inline-form select { height: 38px; border: 1px solid #d5dce1; border-radius: 8px; padding: 0 10px; font: inherit; background: #fff; min-width: 0; }
    @media (max-width: 720px) { .inline-form { grid-template-columns: 1fr; } }
  </style>
</head>
<body><main>${bodyHtml}</main></body>
</html>`;
}

function renderPendingPage(device) {
  return renderAccessPage('等待审批', `
    <div class="panel">
      <h1>等待电脑端审批</h1>
      <p>这台设备已提交访问申请。请在电脑上打开管理页，确认设备信息后点击批准。</p>
      <p class="muted">设备 ID：<code>${escapeHtml(device.id)}</code></p>
      <p class="muted">状态：<span id="status">${escapeHtml(device.status || 'pending')}</span></p>
      <div class="row">
        <a class="secondary" href="/pending">刷新状态</a>
      </div>
    </div>
    <script>
      async function poll() {
        try {
          const res = await fetch('/api/device/status');
          const data = await res.json();
          document.getElementById('status').textContent = data.status || 'pending';
          if (data.status === 'approved') location.href = '/app';
        } catch {}
      }
      setInterval(poll, 3000);
      poll();
    </script>
  `);
}

function renderInviteInvalidPage(message) {
  return renderAccessPage('邀请不可用', `
    <div class="panel">
      <h1>邀请链接不可用</h1>
      <p>${escapeHtml(message)}</p>
      <p class="muted">请回到公众号重新发送任意消息，获取新的入口。</p>
    </div>
  `);
}

function renderAdminPage() {
  return renderAccessPage('Codex 设备管理', `
    <div class="panel">
      <h1>设备审批</h1>
      <p>批准后，该设备可以不带长期 key 访问网页助手。拒绝或删除后，设备需要重新通过邀请链接申请。</p>
      <div class="toolbar">
        <a class="secondary" href="/health" target="_blank" rel="noopener">健康检查</a>
        <a class="secondary" href="/app">进入助手</a>
        <button class="secondary" type="button" onclick="exportAllConversations()">备份会话</button>
        <button class="secondary" type="button" onclick="cleanupConversations()">清理旧会话</button>
        <select id="invitePermission" title="短期邀请默认权限">
          <option value="readonly">只读问答</option>
          <option value="confirm-risky" selected>普通任务</option>
          <option value="full">完全信任</option>
        </select>
        <select id="inviteSessionMode" title="短期邀请会话模式">
          <option value="isolated" selected>设备独立</option>
          <option value="shared">个人共享</option>
          <option value="temporary">临时会话</option>
        </select>
        <button type="button" onclick="createInvite()">生成短期邀请</button>
        <button class="secondary" type="button" onclick="logoutAdmin()">退出管理</button>
      </div>
      <div class="invite-box muted" id="inviteBox"></div>
      <div class="summary" id="summary"></div>
      <h2 class="section-title">设备</h2>
      <div class="device-list" id="devices"><div class="empty">加载中...</div></div>
      <h2 class="section-title">短期邀请</h2>
      <div class="device-list" id="invites"><div class="empty">加载中...</div></div>
      <h2 class="section-title">最近操作</h2>
      <div class="device-list" id="audits"><div class="empty">加载中...</div></div>
    </div>
    <script>
      const api = path => path;
      let editingDevice = false;
      function short(text, n = 72) {
        text = String(text || '');
        return text.length > n ? text.slice(0, n) + '...' : text;
      }
      async function action(id, action) {
        const res = await fetch(api('/api/admin/devices/' + encodeURIComponent(id)), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action })
        });
        if (!res.ok) alert(await res.text());
        await load();
      }
      async function saveDevice(id) {
        const name = document.getElementById('name-' + id).value;
        const permission = document.getElementById('permission-' + id).value;
        const sessionMode = document.getElementById('sessionMode-' + id).value;
        const res = await fetch(api('/api/admin/devices/' + encodeURIComponent(id)), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update', name, permission, sessionMode })
        });
        if (!res.ok) {
          alert(await res.text());
          return;
        }
        const button = document.getElementById('save-' + id);
        if (button) {
          const oldText = button.textContent;
          button.textContent = '已保存';
          button.disabled = true;
          setTimeout(() => {
            button.textContent = oldText;
            button.disabled = false;
          }, 1200);
        }
        editingDevice = false;
        await load();
      }
      function permissionLabel(value) {
        if (value === 'readonly') return '只读问答';
        if (value === 'full') return '完全信任';
        return '普通任务';
      }
      function sessionModeLabel(value) {
        if (value === 'shared') return '个人共享';
        if (value === 'temporary') return '临时会话';
        return '设备独立';
      }
      async function createInvite() {
        const permission = document.getElementById('invitePermission').value;
        const sessionMode = document.getElementById('inviteSessionMode').value;
        const res = await fetch(api('/api/admin/invites'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ permission, sessionMode })
        });
        const data = await res.json();
        if (!res.ok) {
          alert(data.error || '生成失败');
          return;
        }
        const box = document.getElementById('inviteBox');
        box.style.display = 'block';
        box.innerHTML = '短期邀请：<br><code>' + data.url + '</code><br><span>默认权限：' + permissionLabel(data.invite.permission) + '；会话：' + sessionModeLabel(data.invite.sessionMode) + '；有效期至：' + new Date(data.expiresAt).toLocaleString() + '</span>';
        await load();
      }
      async function inviteAction(code, action) {
        const res = await fetch(api('/api/admin/invites/' + encodeURIComponent(code)), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action })
        });
        if (!res.ok) {
          alert(await res.text());
          return;
        }
        await load();
      }
      async function logoutAdmin() {
        await fetch('/api/admin/logout', { method: 'POST' });
        location.href = '/';
      }
      function exportAllConversations() {
        location.href = api('/api/admin/conversations/export');
      }
      async function cleanupConversations() {
        const input = prompt('清理多少天以前的会话？最小 7 天。建议先点“备份会话”。', '90');
        if (input === null) return;
        const days = Number(input);
        if (!Number.isFinite(days) || days < 7) {
          alert('天数必须大于等于 7。');
          return;
        }
        if (!confirm('将删除 ' + days + ' 天以前未更新的会话。确认继续？')) return;
        const res = await fetch(api('/api/admin/conversations/cleanup'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: 'cleanup', days })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(data.error || '清理失败');
          return;
        }
        alert('已清理会话：' + data.removedConversations + ' 个。');
        await load();
      }
      async function load() {
        const [deviceRes, inviteRes, auditRes] = await Promise.all([
          fetch(api('/api/admin/devices')),
          fetch(api('/api/admin/invites')),
          fetch(api('/api/admin/audit'))
        ]);
        const data = await deviceRes.json();
        const inviteData = await inviteRes.json();
        const auditData = await auditRes.json();
        const devices = data.devices || [];
        const invites = inviteData.invites || [];
        const audits = auditData.items || [];
        const pending = devices.filter(device => device.status === 'pending').length;
        const approved = devices.filter(device => device.status === 'approved').length;
        const activeInvites = invites.filter(invite => !invite.disabled && !invite.expired).length;
        document.getElementById('summary').innerHTML =
          '<div class="summary-card"><div class="label">待审批设备</div><div class="value">' + pending + '</div></div>' +
          '<div class="summary-card"><div class="label">已批准设备</div><div class="value">' + approved + '</div></div>' +
          '<div class="summary-card"><div class="label">有效邀请</div><div class="value">' + activeInvites + '</div></div>' +
          '<div class="summary-card"><div class="label">操作记录</div><div class="value">' + audits.length + '</div></div>';
        const rows = (data.devices || []).map(device => {
          const approve = device.status === 'pending' ? '<button onclick="action(\\'' + device.id + '\\', \\'approve\\')">批准</button>' : '';
          const reject = device.status === 'pending' ? '<button class="secondary" onclick="action(\\'' + device.id + '\\', \\'reject\\')">拒绝</button>' : '';
          const remove = '<button class="danger" onclick="action(\\'' + device.id + '\\', \\'delete\\')">删除</button>';
          const requestedAt = new Date(device.requestedAt || device.createdAt || Date.now()).toLocaleString();
          const lastSeenAt = device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : '暂无';
          const permission = device.permission || 'confirm-risky';
          const sessionMode = device.sessionMode || 'isolated';
          const name = device.name || '未命名设备';
          return '<section class="device-card">' +
            '<div class="device-main">' +
              '<div><strong>' + name + '</strong></div>' +
              '<div class="device-id">' + device.id + '</div>' +
              '<div class="device-meta">' +
                '<span>来源：' + (device.createdBy || '未知') + '</span>' +
                '<span>权限：' + permissionLabel(permission) + '</span>' +
                '<span>会话：' + sessionModeLabel(sessionMode) + '</span>' +
                '<span>IP：' + (device.lastIp || device.requestIp || '未知') + '</span>' +
                '<span>申请：' + requestedAt + '</span>' +
                '<span>最近在线：' + lastSeenAt + '</span>' +
              '</div>' +
              '<div class="ua">' + short(device.userAgent || device.lastUserAgent || '未知设备', 160) + '</div>' +
              '<div class="inline-form" data-device-editor="true">' +
                '<input id="name-' + device.id + '" value="' + name.replace(/"/g, '&quot;') + '" placeholder="设备名称">' +
                '<select id="permission-' + device.id + '">' +
                  '<option value="readonly"' + (permission === 'readonly' ? ' selected' : '') + '>只读问答</option>' +
                  '<option value="confirm-risky"' + (permission === 'confirm-risky' ? ' selected' : '') + '>普通任务</option>' +
                  '<option value="full"' + (permission === 'full' ? ' selected' : '') + '>完全信任</option>' +
                '</select>' +
                '<select id="sessionMode-' + device.id + '">' +
                  '<option value="isolated"' + (sessionMode === 'isolated' ? ' selected' : '') + '>设备独立</option>' +
                  '<option value="shared"' + (sessionMode === 'shared' ? ' selected' : '') + '>个人共享</option>' +
                  '<option value="temporary"' + (sessionMode === 'temporary' ? ' selected' : '') + '>临时会话</option>' +
                '</select>' +
                '<button type="button" id="save-' + device.id + '" class="secondary" onclick="saveDevice(\\'' + device.id + '\\')">保存</button>' +
              '</div>' +
            '</div>' +
            '<div class="device-side">' +
              '<span class="badge ' + device.status + '">' + device.status + '</span>' +
              '<div class="actions">' + approve + reject + remove + '</div>' +
            '</div>' +
          '</section>';
        }).join('');
        document.getElementById('devices').innerHTML = rows || '<div class="empty">暂无设备申请</div>';

        document.getElementById('invites').innerHTML = invites.map(invite => {
          const expired = invite.expired ? '已过期' : '有效';
          const disabled = invite.disabled ? '已停用' : expired;
          const badgeClass = invite.disabled || invite.expired ? 'rejected' : 'approved';
          const createdAt = new Date(invite.createdAt || Date.now()).toLocaleString();
          const expiresAt = new Date(invite.expiresAt || Date.now()).toLocaleString();
          const url = invite.url || '';
          const disable = invite.disabled ? '' : '<button class="secondary" onclick="inviteAction(\\'' + invite.code + '\\', \\'disable\\')">停用</button>';
          const remove = '<button class="danger" onclick="inviteAction(\\'' + invite.code + '\\', \\'delete\\')">删除</button>';
          return '<section class="invite-card">' +
            '<div class="device-main">' +
              '<div class="device-id">' + invite.code + '</div>' +
              '<div class="device-meta">' +
                '<span>权限：' + permissionLabel(invite.permission) + '</span>' +
                '<span>会话：' + sessionModeLabel(invite.sessionMode) + '</span>' +
                '<span>创建：' + createdAt + '</span>' +
                '<span>过期：' + expiresAt + '</span>' +
                '<span>使用设备：' + ((invite.usedBy || []).length) + '</span>' +
              '</div>' +
              '<div class="ua"><code>' + url + '</code></div>' +
            '</div>' +
            '<div class="device-side">' +
              '<span class="badge ' + badgeClass + '">' + disabled + '</span>' +
              '<div class="actions">' + disable + remove + '</div>' +
            '</div>' +
          '</section>';
        }).join('') || '<div class="empty">暂无短期邀请</div>';

        document.getElementById('audits').innerHTML = audits.slice(0, 20).map(item => {
          const at = new Date(item.at || Date.now()).toLocaleString();
          return '<section class="audit-card">' +
            '<div class="device-main">' +
              '<div><strong>' + (item.action || 'unknown') + '</strong></div>' +
              '<div class="device-meta">' +
                '<span>时间：' + at + '</span>' +
                '<span>IP：' + (item.ip || '未知') + '</span>' +
              '</div>' +
              '<div class="ua">' + short(JSON.stringify(item.details || {}), 220) + '</div>' +
            '</div>' +
          '</section>';
        }).join('') || '<div class="empty">暂无操作记录</div>';
      }
      load();
      document.addEventListener('focusin', event => {
        if (event.target.closest('[data-device-editor="true"]')) editingDevice = true;
      });
      document.addEventListener('focusout', event => {
        if (event.target.closest('[data-device-editor="true"]')) {
          setTimeout(() => {
            if (!document.activeElement?.closest?.('[data-device-editor="true"]')) editingDevice = false;
          }, 200);
        }
      });
      document.addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.target.id?.startsWith('name-')) {
          event.preventDefault();
          saveDevice(event.target.id.slice('name-'.length));
        }
      });
      setInterval(() => {
        if (!editingDevice) load();
      }, 5000);
    </script>
  `);
}

async function handleInvite(req, res, url) {
  const approved = await getApprovedDevice(req);
  if (approved) {
    res.writeHead(302, { Location: '/app' });
    res.end();
    return;
  }

  const code = String(url.searchParams.get('code') || '').trim();
  const state = cleanupWebAccessState(await readWebAccessState());
  const invite = state.invites[code];
  if (!invite || invite.disabled || invite.expiresAt < Date.now()) {
    await writeWebAccessState(state);
    res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(renderInviteInvalidPage('这个邀请链接已经过期或不存在。'));
    return;
  }

  let deviceId = parseCookies(req)[deviceCookieName];
  if (!deviceId || !state.devices[deviceId]) {
    deviceId = crypto.randomBytes(16).toString('hex');
  }

  const now = Date.now();
  const current = state.devices[deviceId] || {};
  const device = {
    ...current,
    id: deviceId,
    name: current.name || inferDeviceName(req),
    permission: normalizeDevicePermission(current.permission || invite.permission || 'confirm-risky'),
    sessionMode: normalizeDeviceSessionMode(current.sessionMode || invite.sessionMode || 'isolated'),
    status: current.status === 'approved' ? 'approved' : 'pending',
    createdBy: invite.createdBy || 'invite',
    inviteCode: code,
    requestedAt: current.requestedAt || now,
    lastSeenAt: now,
    requestIp: current.requestIp || clientIp(req),
    lastIp: clientIp(req),
    userAgent: userAgent(req),
    lastUserAgent: userAgent(req)
  };
  state.devices[deviceId] = device;
  invite.usedBy = Array.from(new Set([...(invite.usedBy || []), deviceId]));
  state.invites[code] = invite;
  await writeWebAccessState(state);
  setDeviceCookie(res, deviceId);

  if (device.status === 'approved') {
    res.writeHead(302, { Location: '/app' });
    res.end();
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(renderPendingPage(device));
}

async function handlePending(req, res) {
  const deviceId = parseCookies(req)[deviceCookieName];
  const state = await readWebAccessState();
  const device = state.devices[deviceId];
  if (!device) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(renderInviteInvalidPage('当前设备还没有提交访问申请。'));
    return;
  }
  if (device.status === 'approved') {
    res.writeHead(302, { Location: '/app' });
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(renderPendingPage(device));
}

async function handleDeviceStatus(req, res) {
  const deviceId = parseCookies(req)[deviceCookieName];
  const state = await readWebAccessState();
  const device = state.devices[deviceId];
  sendJson(res, 200, {
    deviceId: deviceId || '',
    status: device?.status || 'unknown'
  });
}

async function handleAdminDevices(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const state = await readWebAccessState();
  const devices = Object.values(state.devices || {})
    .map(device => ({
      ...device,
      permission: normalizeDevicePermission(device.permission),
      sessionMode: normalizeDeviceSessionMode(device.sessionMode)
    }))
    .sort((a, b) => (b.lastSeenAt || b.requestedAt || 0) - (a.lastSeenAt || a.requestedAt || 0));
  sendJson(res, 200, { devices });
}

async function handleAdminInvites(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const state = cleanupWebAccessState(await readWebAccessState());
  await writeWebAccessState(state);
  const now = Date.now();
  const invites = Object.values(state.invites || {})
    .map(invite => ({
      ...invite,
      permission: normalizeDevicePermission(invite.permission),
      sessionMode: normalizeDeviceSessionMode(invite.sessionMode),
      expired: Number(invite.expiresAt || 0) < now,
      url: inviteUrl(invite)
    }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  sendJson(res, 200, { invites });
}

async function handleAdminCreateInvite(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const body = await parseJsonBody(req).catch(() => ({}));
  const invite = await createInvite('admin', body.permission || 'confirm-risky', body.sessionMode || 'isolated');
  await appendAdminAudit(req, 'invite.create', {
    code: invite.code,
    permission: invite.permission,
    sessionMode: invite.sessionMode,
    expiresAt: invite.expiresAt
  });
  sendJson(res, 200, {
    invite,
    url: inviteUrl(invite),
    expiresAt: new Date(invite.expiresAt).toISOString()
  });
}

async function handleAdminInviteAction(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const code = sanitizeConversationId(url.pathname.split('/').pop());
  const body = await parseJsonBody(req).catch(() => ({}));
  const action = String(body.action || '').toLowerCase();
  const state = await readWebAccessState();
  const invite = state.invites[code];
  if (!invite) {
    sendJson(res, 404, { error: 'invite not found' });
    return;
  }
  if (action === 'disable') {
    invite.disabled = true;
    invite.disabledAt = Date.now();
    state.invites[code] = invite;
  } else if (action === 'delete') {
    delete state.invites[code];
  } else {
    sendJson(res, 400, { error: 'unknown action' });
    return;
  }
  await writeWebAccessState(state);
  await appendAdminAudit(req, `invite.${action}`, { code });
  sendJson(res, 200, { ok: true });
}

async function handleAdminDeviceAction(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const deviceId = sanitizeConversationId(url.pathname.split('/').pop());
  const body = await parseJsonBody(req).catch(() => ({}));
  const action = String(body.action || '').toLowerCase();
  const state = await readWebAccessState();
  const device = state.devices[deviceId];
  if (!device) {
    sendJson(res, 404, { error: 'device not found' });
    return;
  }
  if (action === 'approve') {
    device.status = 'approved';
    device.approvedAt = Date.now();
    state.devices[deviceId] = device;
  } else if (action === 'update') {
    device.name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 40) || device.name || '未命名设备';
    device.permission = normalizeDevicePermission(body.permission || device.permission);
    device.sessionMode = normalizeDeviceSessionMode(body.sessionMode || device.sessionMode);
    device.updatedAt = Date.now();
    state.devices[deviceId] = device;
  } else if (action === 'reject') {
    device.status = 'rejected';
    device.rejectedAt = Date.now();
    state.devices[deviceId] = device;
  } else if (action === 'delete') {
    delete state.devices[deviceId];
  } else {
    sendJson(res, 400, { error: 'unknown action' });
    return;
  }
  await writeWebAccessState(state);
  await appendAdminAudit(req, `device.${action}`, {
    deviceId,
    name: device.name,
    permission: device.permission,
    sessionMode: device.sessionMode
  });
  sendJson(res, 200, { ok: true });
}

async function handleAdminAudit(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const items = (await readAdminAuditLog())
    .sort((a, b) => (b.at || 0) - (a.at || 0))
    .slice(0, 80);
  sendJson(res, 200, { items });
}

async function handleAdminExportConversations(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const state = await readWebConversations();
  const payload = {
    exportedAt: new Date().toISOString(),
    version: 1,
    conversations: state
  };
  await appendAdminAudit(req, 'conversations.export', {});
  sendTextDownload(res, `web-conversations-${dateStamp()}.json`, JSON.stringify(payload, null, 2), 'application/json; charset=utf-8');
}

async function handleAdminCleanupConversations(req, res, url) {
  if (!await requireAdminAccess(url, req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const body = await parseJsonBody(req).catch(() => ({}));
  const days = Math.max(7, Math.min(3650, Number(body.days || 90)));
  if (body.confirm !== 'cleanup') {
    sendJson(res, 400, { error: 'confirm must be "cleanup"' });
    return;
  }
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const state = await readWebConversations();
  let removedConversations = 0;
  let removedUsers = 0;
  for (const [userKey, user] of Object.entries(state)) {
    const conversations = Array.isArray(user?.conversations) ? user.conversations : [];
    const kept = conversations.filter(conversation => Number(conversation.updatedAt || 0) >= cutoff);
    removedConversations += conversations.length - kept.length;
    if (kept.length) {
      state[userKey] = { ...user, conversations: kept };
    } else {
      delete state[userKey];
      removedUsers += 1;
    }
  }
  if (removedConversations > 0 || removedUsers > 0) await writeWebConversations(state);
  await appendAdminAudit(req, 'conversations.cleanup', { days, removedConversations, removedUsers });
  sendJson(res, 200, { ok: true, days, removedConversations, removedUsers });
}

async function handleWebChat(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  if (!allowCodexExec) {
    sendJson(res, 403, { error: 'Codex execution is disabled.' });
    return;
  }

  const body = await parseJsonBody(req);
  const message = String(body.message || '').trim();
  if (!message) {
    sendJson(res, 400, { error: 'message is required' });
    return;
  }

  const userKey = access.userKey;
  const conversation = await ensureWebConversation(userKey, body.conversationId || url.searchParams.get('conversationId'));
  const conversationId = conversation.id;
  let selectedEngine = normalizeEngine(body.engine || conversation.engine);
  const selectedModel = normalizeModelForEngine(selectedEngine, body.model || getConversationModel(conversation, selectedEngine));
  if (selectedModel !== getConversationModel(conversation, selectedEngine)) {
    await setWebConversationModel(userKey, conversationId, selectedModel, selectedEngine);
  }
  const selectedProject = getProject(body.projectId || conversation.projectId, selectedEngine);
  if (conversation.projectId !== selectedProject.id) {
    await setWebConversationProject(userKey, conversationId, selectedProject.id);
  }
  if (/^(切换|使用|switch)\s*(codex|app-server)$/i.test(message) || /切换.*codex/i.test(message)) {
    selectedEngine = 'app-server';
    await setWebConversationEngine(userKey, conversationId, selectedEngine);
    await appendWebMessage(userKey, conversationId, 'user', message);
    const text = '已切换到 Codex。后续消息会发送给本机 Codex app-server。';
    await appendWebMessage(userKey, conversationId, 'assistant', text);
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no'
    });
    writeStreamEvent(res, 'engine', selectedEngine);
    writeStreamEvent(res, 'answer', text);
    res.end();
    return;
  }
  if (/^(切换|使用|switch)\s*(claude|claude-code|claude-cli)$/i.test(message) || /切换.*claude/i.test(message)) {
    selectedEngine = 'claude-cli';
    await setWebConversationEngine(userKey, conversationId, selectedEngine);
    await appendWebMessage(userKey, conversationId, 'user', message);
    const text = '已切换到 Claude Code。后续消息会发送给 Claude Code CLI。';
    await appendWebMessage(userKey, conversationId, 'assistant', text);
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no'
    });
    writeStreamEvent(res, 'engine', selectedEngine);
    writeStreamEvent(res, 'answer', text);
    res.end();
    return;
  }
  await setWebConversationEngine(userKey, conversationId, selectedEngine);
  const sessionKey = `web:${userKey}:${selectedEngine}:${selectedProject.id}:${conversationId}`;
  if (/^(退出|结束|关闭|exit|quit)$/i.test(message)) {
    await resetWebConversationSessions(userKey, conversationId);
    await deleteWebConversation(userKey, conversationId);
    sendJson(res, 200, { text: `已退出当前 ${engineLabel(selectedEngine)} 会话。下次发消息会开启新会话。` });
    return;
  }

  const devicePermission = access.via === 'device'
    ? normalizeDevicePermission(access.device?.permission)
    : taskPermissionLevel;
  const permission = taskPermissionDecisionForLevel(message, body.confirmed === true, devicePermission);
  if (permission.action === 'block') {
    sendJson(res, 403, {
      error: permission.message,
      risk: permission.risk
    });
    return;
  }
  if (permission.action === 'confirm') {
    sendJson(res, 409, {
      requiresConfirmation: true,
      risk: permission.risk,
      message: `${permission.risk.label}：${permission.risk.reason}`
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no'
  });
  const selectedEngineLabel = engineLabel(selectedEngine);
  writeStreamEvent(res, 'status', `${selectedEngineLabel} 收到，正在处理。`);
  await appendWebMessage(userKey, conversationId, 'user', message);

  try {
    const runner = selectedEngine === 'claude-cli'
      ? () => runClaudeWebConversationTurn(
          sessionKey,
          message,
          webProgressReporter((type, data) => writeStreamEvent(res, type, data)),
          selectedProject.workdir,
          selectedModel
        )
      : () => runAppServerWebConversationTurn(
          sessionKey,
          message,
          webProgressReporter((type, data) => writeStreamEvent(res, type, data)),
          selectedProject.workdir,
          selectedModel
        );
    const text = await enqueueUserTask(sessionKey, runner);
    await appendWebMessage(userKey, conversationId, 'assistant', text);
    writeStreamEvent(res, 'answer', text);
  } catch (error) {
    writeStreamEvent(res, 'error', error.message || String(error));
  } finally {
    res.end();
  }
}

async function handleAttachmentUpload(req, res, url) {
  const access = await requireWebAppAccess(url, req);
  if (!access.ok) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const body = await parseJsonBody(req).catch(() => ({}));
  const name = sanitizeAttachmentName(body.name || 'attachment');
  const base64 = String(body.data || '').replace(/^data:[^,]+,/, '');
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length) {
    sendJson(res, 400, { error: 'empty attachment' });
    return;
  }
  if (bytes.length > 10 * 1024 * 1024) {
    sendJson(res, 413, { error: 'attachment is larger than 10 MB' });
    return;
  }
  const userDir = path.join(attachmentsDir, sanitizeConversationId(access.userKey).slice(0, 32) || 'local');
  await mkdir(userDir, { recursive: true });
  const fileName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${name}`;
  const filePath = path.join(userDir, fileName);
  await writeFile(filePath, bytes);
  sendJson(res, 200, {
    ok: true,
    attachment: {
      name,
      path: filePath,
      size: bytes.length,
      type: String(body.type || '')
    }
  });
}

function sanitizeAttachmentName(value) {
  return path.basename(String(value || 'attachment'))
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'attachment';
}

function enqueueUserTask(openId, task) {
  const previous = userQueues.get(openId) || Promise.resolve();
  const hadPendingTask = userQueues.has(openId);
  if (hadPendingTask && codexQueueNotice) {
    sendWechatText(openId, '上一轮 Codex 还没完成；这条消息已排队，完成后继续处理。').catch(error => {
      console.error('[wechat] queue notice failed:', error);
    });
  }
  const next = previous.then(task, task);
  userQueues.set(openId, next.finally(() => {
    if (userQueues.get(openId) === next) userQueues.delete(openId);
  }));
  return next;
}

async function readSessionState() {
  const raw = await readFile(sessionStateFile, 'utf8').catch(() => '{}');
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function writeSessionState(state) {
  await mkdir(path.dirname(sessionStateFile), { recursive: true });
  await writeFile(sessionStateFile, JSON.stringify(state, null, 2), 'utf8');
}

async function readWebConversations() {
  const raw = await readFile(webConversationsFile, 'utf8').catch(() => '{}');
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeWebConversations(state) {
  await mkdir(path.dirname(webConversationsFile), { recursive: true });
  await writeFile(webConversationsFile, JSON.stringify(state, null, 2), 'utf8');
}

function webUserKeyFromUrl(url) {
  return url.searchParams.get('key') || 'local';
}

function sanitizeConversationId(value) {
  return String(value || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80);
}

function safeFilename(value) {
  return String(value || 'conversation')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'conversation';
}

function safeAsciiFilename(value) {
  return String(value || 'download')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]+/g, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'download';
}

function dateStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function createWebConversation() {
  const now = Date.now();
  return {
    id: now.toString(36) + Math.random().toString(36).slice(2, 8),
    title: '新会话',
    engine: normalizeEngine(),
    projectId: getProject('', normalizeEngine()).id,
    models: {
      'app-server': defaultModelForEngine('app-server'),
      'claude-cli': defaultModelForEngine('claude-cli')
    },
    updatedAt: now,
    messages: []
  };
}

function renameConversationFromMessage(conversation, text) {
  if (conversation.title !== '新会话') return;
  conversation.title = String(text || '').replace(/\s+/g, ' ').slice(0, 24) || '新会话';
}

function ensureConversationModels(conversation) {
  conversation.models = conversation.models && typeof conversation.models === 'object' ? conversation.models : {};
  conversation.models['app-server'] = normalizeModelForEngine('app-server', conversation.models['app-server']);
  conversation.models['claude-cli'] = normalizeModelForEngine('claude-cli', conversation.models['claude-cli']);
  return conversation.models;
}

function getConversationModel(conversation, engine) {
  return ensureConversationModels(conversation)[normalizeEngine(engine)];
}

async function getWebConversation(userKey, conversationId) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  return (Array.isArray(user.conversations) ? user.conversations : [])
    .find(item => item.id === conversationId) || null;
}

function renderConversationMarkdown(conversation) {
  const lines = [
    `# ${conversation.title || '新会话'}`,
    '',
    `- 导出时间：${new Date().toLocaleString('zh-CN')}`,
    `- 会话 ID：${conversation.id || ''}`,
    `- 引擎：${engineLabel(conversation.engine)}`,
    `- 项目：${getProject(conversation.projectId, conversation.engine).name}`,
    `- 工作目录：${getProject(conversation.projectId, conversation.engine).workdir}`,
    ''
  ];
  for (const message of conversation.messages || []) {
    lines.push(`## ${message.role === 'user' ? '用户' : '助手'} - ${new Date(message.at || Date.now()).toLocaleString('zh-CN')}`);
    lines.push('');
    lines.push(String(message.text || '').trim() || '<empty>');
    lines.push('');
  }
  return lines.join('\n');
}

async function listWebConversations(userKey) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];
  for (const conversation of user.conversations) {
    conversation.engine = normalizeEngine(conversation.engine);
    conversation.projectId = getProject(conversation.projectId, conversation.engine).id;
    ensureConversationModels(conversation);
  }
  user.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return user.conversations;
}

async function ensureWebConversation(userKey, conversationId = '') {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];

  let conversation = null;
  const cleanId = sanitizeConversationId(conversationId);
  if (cleanId) conversation = user.conversations.find(item => item.id === cleanId);
  if (!conversation) {
    conversation = createWebConversation();
    user.conversations.unshift(conversation);
  }
  conversation.engine = normalizeEngine(conversation.engine);
  conversation.projectId = getProject(conversation.projectId, conversation.engine).id;
  ensureConversationModels(conversation);

  user.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  state[userKey] = user;
  await writeWebConversations(state);
  return conversation;
}

async function setWebConversationEngine(userKey, conversationId, engine) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];
  let conversation = user.conversations.find(item => item.id === conversationId);
  if (!conversation) {
    conversation = createWebConversation();
    conversation.id = conversationId || conversation.id;
    user.conversations.unshift(conversation);
  }
  conversation.engine = normalizeEngine(engine);
  conversation.projectId = getProject(conversation.projectId, conversation.engine).id;
  ensureConversationModels(conversation);
  conversation.updatedAt = Date.now();
  state[userKey] = user;
  await writeWebConversations(state);
  return conversation;
}

async function setWebConversationTitle(userKey, conversationId, title) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];
  let conversation = user.conversations.find(item => item.id === conversationId);
  if (!conversation) {
    conversation = createWebConversation();
    conversation.id = conversationId || conversation.id;
    user.conversations.unshift(conversation);
  }
  conversation.title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 48) || '新会话';
  conversation.engine = normalizeEngine(conversation.engine);
  conversation.projectId = getProject(conversation.projectId, conversation.engine).id;
  conversation.updatedAt = Date.now();
  user.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  state[userKey] = user;
  await writeWebConversations(state);
  return conversation;
}

async function setWebConversationProject(userKey, conversationId, projectId) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];
  let conversation = user.conversations.find(item => item.id === conversationId);
  if (!conversation) {
    conversation = createWebConversation();
    conversation.id = conversationId || conversation.id;
    user.conversations.unshift(conversation);
  }
  conversation.engine = normalizeEngine(conversation.engine);
  conversation.projectId = getProject(projectId, conversation.engine).id;
  conversation.updatedAt = Date.now();
  user.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  state[userKey] = user;
  await writeWebConversations(state);
  return conversation;
}

async function setWebConversationModel(userKey, conversationId, model, engine) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];
  let conversation = user.conversations.find(item => item.id === conversationId);
  if (!conversation) {
    conversation = createWebConversation();
    conversation.id = conversationId || conversation.id;
    user.conversations.unshift(conversation);
  }
  const selectedEngine = normalizeEngine(engine || conversation.engine);
  conversation.engine = normalizeEngine(conversation.engine);
  conversation.projectId = getProject(conversation.projectId, conversation.engine).id;
  ensureConversationModels(conversation);
  conversation.models[selectedEngine] = normalizeModelForEngine(selectedEngine, model);
  conversation.updatedAt = Date.now();
  user.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  state[userKey] = user;
  await writeWebConversations(state);
  return conversation;
}

async function appendWebMessage(userKey, conversationId, role, text) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = Array.isArray(user.conversations) ? user.conversations : [];
  let conversation = user.conversations.find(item => item.id === conversationId);
  if (!conversation) {
    conversation = createWebConversation();
    conversation.id = conversationId || conversation.id;
    user.conversations.unshift(conversation);
  }
  conversation.engine = normalizeEngine(conversation.engine);
  conversation.projectId = getProject(conversation.projectId, conversation.engine).id;

  conversation.messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  conversation.messages.push({ role, text: String(text || ''), at: Date.now() });
  conversation.messages = conversation.messages.slice(-300);
  conversation.updatedAt = Date.now();
  if (role === 'user') renameConversationFromMessage(conversation, text);
  user.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  state[userKey] = user;
  await writeWebConversations(state);
  return conversation;
}

async function deleteWebConversation(userKey, conversationId) {
  const state = await readWebConversations();
  const user = state[userKey] || { conversations: [] };
  user.conversations = (user.conversations || []).filter(item => item.id !== conversationId);
  state[userKey] = user;
  await writeWebConversations(state);
}

function extractSessionId(text) {
  const match = text.match(/session id:\s*([0-9a-f-]{36})/i);
  return match?.[1] || null;
}

async function openVisibleCodexTask(prompt) {
  const taskRoot = path.join(process.cwd(), 'logs', 'visible-tasks');
  await mkdir(taskRoot, { recursive: true });
  const taskDir = await mkdtemp(path.join(taskRoot, 'task-'));
  const promptFile = path.join(taskDir, 'prompt.txt');
  const scriptFile = path.join(taskDir, 'run-codex.ps1');

  await writeFile(promptFile, `\uFEFF${prompt}`, 'utf8');
  const codexArgs = [
    'exec',
    ...codexExecOptions(),
    '-'
  ].map(quotePwsh).join(' ');
  await writeFile(scriptFile, [
    '$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
    '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new()',
    'chcp 65001 | Out-Null',
    `Set-Location -LiteralPath ${quotePwsh(codexWorkdir)}`,
    'Write-Host "WeChat Codex task started." -ForegroundColor Green',
    `Write-Host "Workdir: ${codexWorkdir}"`,
    `Write-Host "Sandbox: ${codexBypassSandbox ? 'bypass' : codexSandbox || 'codex default'}"`,
    'Write-Host ""',
    `Get-Content -LiteralPath ${quotePwsh(promptFile)} -Raw -Encoding UTF8 | & ${quotePwsh(codexBin)} ${codexArgs}`,
    'Write-Host ""',
    'Write-Host "Task finished. You can close this window." -ForegroundColor Green'
  ].join('\r\n'), 'utf8');

  const command = codexTerminal === 'wt' ? 'wt.exe' : process.env.ComSpec || 'cmd.exe';
  const args = codexTerminal === 'wt'
    ? [
        '-w',
        '0',
        'new-tab',
        '--title',
        'WeChat Codex',
        'powershell.exe',
        '-NoExit',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptFile
      ]
    : [
        '/d',
        '/s',
        '/c',
        [
          'start',
          '"WeChat Codex"',
          'powershell.exe',
          '-NoExit',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          quoteCmdArg(scriptFile)
        ].join(' ')
      ];

  const child = spawn(command, args, {
    cwd: codexWorkdir,
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();
  console.log(`[codex] opened visible task window: ${scriptFile}`);
}

function quotePwsh(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function codexExecOptions(model = '') {
  const options = ['--cd', codexWorkdir, '--skip-git-repo-check'];
  const selectedModel = normalizeModelForEngine('app-server', model || codexModel);
  if (selectedModel) options.push('--model', selectedModel);
  if (codexBypassSandbox) {
    options.push('--dangerously-bypass-approvals-and-sandbox');
  } else if (codexSandbox) {
    options.push('--sandbox', codexSandbox);
  }
  return options;
}

function codexResumeOptions(model = '') {
  const options = ['--skip-git-repo-check', '--color', 'never'];
  const selectedModel = normalizeModelForEngine('app-server', model || codexModel);
  if (selectedModel) options.push('--model', selectedModel);
  if (codexBypassSandbox) {
    options.push('--dangerously-bypass-approvals-and-sandbox');
  }
  return options;
}

function quoteCmdArg(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function summarizeCodexError(errorOutput) {
  const lines = errorOutput
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !line.includes('<html>'))
    .filter(line => !line.includes('<script>'))
    .filter(line => !line.includes('<svg'));
  return lines.slice(-8).join('\n');
}

async function handlePost(req, res, query) {
  if (!verifyWechatSignature(query)) {
    res.writeHead(403);
    res.end('invalid signature');
    return;
  }

  const body = await readBody(req);
  const message = parser.parse(body).xml;
  const fromUser = message.FromUserName;
  const toUser = message.ToUserName;
  const msgType = message.MsgType;
  const content = String(message.Content || '').trim();

  console.log(`[wechat] from=${fromUser} type=${msgType} content=${content}`);

  if (allowedOpenId && fromUser !== allowedOpenId) {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(textReply(fromUser, toUser, '此助手只接受已授权账号的任务。'));
    return;
  }

  if (msgType !== 'text' || !content) {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(textReply(fromUser, toUser, '请发送文本任务。'));
    return;
  }

  if (!allowCodexExec) {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(textReply(fromUser, toUser, `已收到测试消息。你的 OpenID 是：${fromUser}`));
    return;
  }

  if (wechatReplyMode === 'web-link') {
    const replyXml = textReply(fromUser, toUser, await assistantIntroTextWithInvite(fromUser));
    console.log(`[wechat] web-link reply (${replyXml.length} bytes): ${replyXml.slice(0, 200)}`);
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(replyXml);
    return;
  }

  if (isHighRiskPrompt(content)) {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(textReply(fromUser, toUser, '这个任务包含高风险操作，请回到电脑上手动确认。'));
    return;
  }

  if (/^(退出|结束|关闭|exit|quit)$/i.test(content)) {
    await resetConversation(fromUser);
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(textReply(fromUser, toUser, '已退出当前 Codex 会话。下次发消息会开启新会话。'));
    return;
  }

  if (codexDisplayMode === 'visible-cmd' || codexDisplayMode === 'both') {
    openVisibleCodexTask(content)
      .catch(error => sendWechatText(fromUser, `打开本机 Codex 窗口失败：${error.message}`));
  }

  if (codexDisplayMode === 'wechat' || codexDisplayMode === 'both') {
    console.log('[wechat] enqueuing task for', fromUser);
    enqueueUserTask(fromUser, () => runConversationTurn(fromUser, content))
      .then(result => {
        console.log('[wechat] task done, sending async result:', result?.slice(0, 100));
        return sendWechatText(fromUser, result);
      })
      .catch(error => {
        console.error('[wechat] task failed:', error);
        return sendWechatText(fromUser, `Codex 任务失败：${error.message}`);
      });
  }

  res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
  const state = await readSessionState();
  const hasConversation = Boolean(state[fromUser]?.threadId || state[fromUser]?.sessionId);
  const modeText = codexDisplayMode === 'visible-cmd'
    ? '任务已发送到本机 Codex 窗口。'
    : hasConversation
      ? ''
      : 'Codex 收到，我正在处理；回复会直接发在这里。发送”退出”结束当前会话。';
  console.log('[wechat] passive reply modeText:', JSON.stringify(modeText));
  if (!modeText) {
    res.end('');
    return;
  }
  res.end(textReply(fromUser, toUser, modeText));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (url.pathname === '/manifest.webmanifest' && req.method === 'GET') {
      sendText(res, 200, 'application/manifest+json; charset=utf-8', renderWebManifest(), 'public, max-age=3600');
      return;
    }

    if (url.pathname === '/sw.js' && req.method === 'GET') {
      sendText(res, 200, 'application/javascript; charset=utf-8', renderServiceWorker(), 'no-cache');
      return;
    }

    if (url.pathname === '/icon.svg' && req.method === 'GET') {
      sendText(res, 200, 'image/svg+xml; charset=utf-8', renderIconSvg(), 'public, max-age=86400');
      return;
    }

    if ((url.pathname === '/icon-192.png' || url.pathname === '/icon-512.png') && req.method === 'GET') {
      const iconPath = path.join(process.cwd(), 'public', url.pathname.slice(1));
      const icon = await readFile(iconPath).catch(() => null);
      if (!icon) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      sendBinary(res, 200, 'image/png', icon, 'public, max-age=86400');
      return;
    }

    if (url.pathname === '/offline' && req.method === 'GET') {
      sendText(res, 200, 'text/html; charset=utf-8', renderOfflinePage(), 'public, max-age=3600');
      return;
    }

    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderAccessPage(appName, `
        <div class="panel">
          <h1>${escapeHtml(appName)}</h1>
          <p>当前服务直连：${escapeHtml(deviceName)}。请从公众号获取短期邀请入口。已批准设备可以直接打开 <a href="/app">进入助手</a>。</p>
        </div>
      `));
      return;
    }

    if (url.pathname === '/invite' && req.method === 'GET') {
      await handleInvite(req, res, url);
      return;
    }

    if (url.pathname === '/pending' && req.method === 'GET') {
      await handlePending(req, res);
      return;
    }

    if (url.pathname === '/admin' && req.method === 'GET') {
      if (!await requireAdminAccess(url, req)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('unauthorized');
        return;
      }
      if (webAppToken && url.searchParams.get('key') === webAppToken) {
        setAdminCookie(res);
        res.writeHead(302, { Location: '/admin' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderAdminPage());
      return;
    }

    if (url.pathname === '/app' && req.method === 'GET') {
      const access = await requireWebAppAccess(url, req);
      if (!access.ok) {
        const deviceId = parseCookies(req)[deviceCookieName];
        const state = await readWebAccessState();
        if (deviceId && state.devices[deviceId]?.status === 'pending') {
          res.writeHead(302, { Location: '/pending' });
          res.end();
          return;
        }
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderInviteInvalidPage('当前设备尚未授权。请从公众号获取短期邀请入口，或使用管理员 key 打开。'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderWebApp());
      return;
    }

    if (url.pathname === '/health' && req.method === 'GET') {
      const access = await requireWebAppAccess(url, req);
      if (!access.ok) {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderInviteInvalidPage('当前设备尚未授权，无法查看健康检查页面。'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderHealthPage());
      return;
    }

    if (url.pathname === '/api/device/status' && req.method === 'GET') {
      await handleDeviceStatus(req, res);
      return;
    }

    if (url.pathname === '/api/admin/devices' && req.method === 'GET') {
      await handleAdminDevices(req, res, url);
      return;
    }

    if (url.pathname === '/api/admin/invites' && req.method === 'GET') {
      await handleAdminInvites(req, res, url);
      return;
    }

    if (url.pathname === '/api/admin/invites' && req.method === 'POST') {
      await handleAdminCreateInvite(req, res, url);
      return;
    }

    if (url.pathname === '/api/admin/audit' && req.method === 'GET') {
      await handleAdminAudit(req, res, url);
      return;
    }

    if (url.pathname === '/api/admin/conversations/export' && req.method === 'GET') {
      await handleAdminExportConversations(req, res, url);
      return;
    }

    if (url.pathname === '/api/admin/conversations/cleanup' && req.method === 'POST') {
      await handleAdminCleanupConversations(req, res, url);
      return;
    }

    if (url.pathname === '/api/admin/logout' && req.method === 'POST') {
      clearAdminCookie(res);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname.startsWith('/api/admin/invites/') && req.method === 'POST') {
      await handleAdminInviteAction(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/api/admin/devices/') && req.method === 'POST') {
      await handleAdminDeviceAction(req, res, url);
      return;
    }

    if (url.pathname === '/api/chat' && req.method === 'POST') {
      await handleWebChat(req, res, url);
      return;
    }
    if (url.pathname === '/api/attachments' && req.method === 'POST') {
      await handleAttachmentUpload(req, res, url);
      return;
    }

    if (url.pathname === '/api/status' && req.method === 'GET') {
      await handleStatus(req, res, url);
      return;
    }

    if (url.pathname === '/api/projects' && req.method === 'GET') {
      await handleProjects(req, res, url);
      return;
    }

    if (url.pathname === '/api/files' && req.method === 'GET') {
      await handleFileList(req, res, url);
      return;
    }

    if (url.pathname === '/api/files/preview' && req.method === 'GET') {
      await handleFilePreview(req, res, url);
      return;
    }

    if (url.pathname === '/api/health' && req.method === 'GET') {
      await handleHealth(req, res, url);
      return;
    }

    if (url.pathname === '/api/diagnostics' && req.method === 'GET') {
      await handleDiagnostics(req, res, url);
      return;
    }

    if (url.pathname === '/api/restart' && req.method === 'POST') {
      await handleRestart(req, res, url);
      return;
    }

    if (url.pathname === '/api/conversations' && (req.method === 'GET' || req.method === 'POST')) {
      await handleWebConversations(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/api/conversations/') && req.method === 'PATCH') {
      await handleUpdateWebConversation(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/api/conversations/') && url.pathname.endsWith('/export') && req.method === 'GET') {
      await handleExportWebConversation(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/api/conversations/') && req.method === 'DELETE') {
      await handleDeleteWebConversation(req, res, url);
      return;
    }

    if (url.pathname !== '/wechat') {
      res.writeHead(404);
      res.end('not found');
      return;
    }

    const query = Object.fromEntries(url.searchParams.entries());

    if (req.method === 'GET') {
      if (!verifyWechatSignature(query)) {
        res.writeHead(403);
        res.end('invalid signature');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(query.echostr || '');
      return;
    }

    if (req.method === 'POST') {
      await handlePost(req, res, query);
      return;
    }

    res.writeHead(405);
    res.end('method not allowed');
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end('internal server error');
  }
});

server.listen(port, () => {
  console.log(`WeChat assistant listening on http://localhost:${port}/wechat`);
  console.log(`Engine: ${codexEngine}`);
  if (codexEngine === 'claude-cli') {
    console.log(`Claude Code binary: ${claudeBin}`);
    console.log(`Claude workdir: ${claudeWorkdir}`);
    console.log(`Claude model: ${claudeModel || 'default (deepseek-v4-pro)'}`);
    console.log(`Claude permission mode: ${claudePermissionMode}`);
  } else {
    console.log(`Codex workdir: ${codexWorkdir}`);
    console.log(`Codex model: ${codexModel || 'codex default'}`);
    console.log(`Codex display mode: ${codexDisplayMode}`);
    console.log(`Codex terminal: ${codexTerminal}`);
  }
  console.log(`Execution enabled: ${allowCodexExec}`);
});
