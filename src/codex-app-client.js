import { spawn } from 'node:child_process';

export class CodexAppClient {
  constructor(options) {
    this.codexBin = options.codexBin;
    this.workdir = options.workdir;
    this.port = options.port;
    this.model = options.model || null;
    this.sandbox = options.sandbox || 'danger-full-access';
    this.approvalPolicy = options.approvalPolicy || 'never';
    this.turnTimeoutMs = Number(options.turnTimeoutMs || 180000);
    this.onLog = options.onLog || (() => {});

    this.url = `ws://127.0.0.1:${this.port}`;
    this.child = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.activeTurns = new Map();
  }

  async start() {
    if (this.ws?.readyState === WebSocket.OPEN) return;
    await this.startServer();
    await this.connect();
    await this.request('initialize', {
      clientInfo: {
        name: 'wechat-codex-local-assistant',
        title: 'WeChat Codex Local Assistant',
        version: '0.1.0'
      },
      capabilities: {
        experimentalApi: true,
        optOutNotificationMethods: []
      }
    });
  }

  async startServer() {
    if (this.child && !this.child.killed) return;
    if (await isReady(this.port)) {
      this.onLog(`[app-server] using existing server on port ${this.port}`);
      return;
    }

    try {
      this.child = spawn(this.codexBin, ['app-server', '--listen', this.url], {
        cwd: this.workdir,
        shell: needsWindowsCommandShell(this.codexBin),
        windowsHide: true,
        env: {
          ...process.env,
          NO_COLOR: '1'
        }
      });
    } catch (error) {
      this.onLog(`[app-server] failed to start: ${error.message}`);
      this.child = null;
      this.ws = null;
      throw error;
    }

    this.child.stdout.on('data', data => {
      this.onLog(`[app-server stdout] ${data.toString().trim()}`);
    });
    this.child.stderr.on('data', data => {
      this.onLog(`[app-server stderr] ${data.toString().trim()}`);
    });
    this.child.on('error', error => {
      this.onLog(`[app-server] failed to start: ${error.message}`);
      this.child = null;
      this.ws = null;
      for (const pending of this.pending.values()) {
        pending.reject(error);
      }
      this.pending.clear();
    });
    this.child.on('exit', (code, signal) => {
      this.onLog(`[app-server] exited code=${code} signal=${signal}`);
      this.child = null;
      this.ws = null;
    });
  }

  async connect() {
    const deadline = Date.now() + 15000;
    let lastError = null;

    while (Date.now() < deadline) {
      try {
        await this.openWebSocket();
        return;
      } catch (error) {
        lastError = error;
        await delay(300);
      }
    }

    throw lastError || new Error('Timed out connecting to Codex app-server');
  }

  openWebSocket() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out opening ${this.url}`));
      }, 5000);

      ws.onopen = () => {
        clearTimeout(timer);
        this.ws = ws;
        ws.onmessage = event => this.handleMessage(event.data);
        ws.onclose = () => {
          this.ws = null;
          for (const pending of this.pending.values()) {
            pending.reject(new Error('Codex app-server websocket closed'));
          }
          this.pending.clear();
        };
        ws.onerror = () => {};
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`Failed to open ${this.url}`));
      };
    });
  }

  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      this.onLog(`[app-server] non-json message: ${raw}`);
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
      return;
    }

    this.handleNotification(message);
  }

  handleNotification(message) {
    const { method, params } = message;

    if (method === 'turn/started') {
      const turn = this.activeTurns.get(params.threadId);
      if (turn) {
        turn.turnId = params.turn.id;
        turn.onProgress?.('开始处理这一轮。');
      }
      return;
    }

    if (method === 'item/started') {
      const turn = this.activeTurns.get(params.threadId);
      if (!turn) return;
      const text = describeItemStarted(params.item);
      if (text) turn.onProgress?.(text);
      return;
    }

    if (method === 'item/completed') {
      const turn = this.activeTurns.get(params.threadId);
      if (!turn) return;
      const text = describeItemCompleted(params.item);
      if (text) turn.onProgress?.(text);
      return;
    }

    if (method === 'item/commandExecution/outputDelta') {
      const turn = this.activeTurns.get(params.threadId);
      if (!turn) return;
      const delta = params.delta?.trim();
      if (delta) turn.onProgress?.(`命令输出：${truncate(delta, 180)}`);
      return;
    }

    if (method === 'item/agentMessage/delta') {
      const turn = this.activeTurns.get(params.threadId);
      if (!turn) return;
      turn.text += params.delta || '';
      turn.onDelta?.(params.delta || '', turn.text);
      return;
    }

    if (method === 'turn/completed') {
      const turn = this.activeTurns.get(params.threadId);
      if (!turn) return;
      this.activeTurns.delete(params.threadId);
      clearTimeout(turn.timer);
      if (params.turn?.status === 'failed') {
        turn.reject(new Error(params.turn?.error?.message || 'Codex turn failed'));
      } else {
        turn.resolve(turn.text.trim() || 'Codex completed without a text reply.');
      }
      return;
    }

    if (method === 'error') {
      this.onLog(`[app-server error] ${JSON.stringify(params)}`);
      for (const turn of this.activeTurns.values()) {
        const message = params?.error?.message;
        if (message) turn.onProgress?.(message);
      }
    }
  }

  request(method, params) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Codex app-server is not connected');
    }

    const id = this.nextId++;
    const message = { jsonrpc: '2.0', id, method, params };
    this.ws.send(JSON.stringify(message));

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`Codex request timed out: ${method}`));
      }, 30000);
    });
  }

  async startThread(workdir = this.workdir) {
    await this.start();
    const result = await this.request('thread/start', {
      model: this.model,
      cwd: workdir,
      approvalPolicy: this.approvalPolicy,
      sandbox: this.sandbox,
      sessionStartSource: 'startup'
    });
    return result.thread.id;
  }

  async sendTurn(threadId, text, { onDelta, onProgress, workdir = this.workdir } = {}) {
    await this.start();
    return new Promise(async (resolve, reject) => {
      this.activeTurns.set(threadId, {
        text: '',
        turnId: null,
        onDelta,
        onProgress,
        timer: null,
        resolve,
        reject
      });
      const turn = this.activeTurns.get(threadId);
      turn.timer = setTimeout(() => {
        if (!this.activeTurns.has(threadId)) return;
        this.activeTurns.delete(threadId);
        const error = new Error(`Codex app-server turn timed out after ${this.turnTimeoutMs}ms`);
        this.onLog(`[app-server] ${error.message}`);
        this.stop();
        reject(error);
      }, this.turnTimeoutMs);

      try {
        await this.request('turn/start', {
          threadId,
          input: [{ type: 'text', text, text_elements: [] }],
          cwd: workdir,
          approvalPolicy: this.approvalPolicy,
          sandboxPolicy: sandboxPolicy(this.sandbox),
          model: this.model
        });
      } catch (error) {
        const turn = this.activeTurns.get(threadId);
        this.activeTurns.delete(threadId);
        if (turn) {
          clearTimeout(turn.timer);
          turn.reject(error);
        }
        reject(error);
      }
    });
  }

  stop() {
    this.ws?.close();
    this.child?.kill();
    this.ws = null;
    this.child = null;
  }
}

function sandboxPolicy(mode) {
  if (mode === 'danger-full-access') return { type: 'dangerFullAccess' };
  if (mode === 'read-only') return { type: 'readOnly', networkAccess: true };
  return {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: true,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false
  };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function isReady(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

function needsWindowsCommandShell(command) {
  return process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(command || ''));
}

function describeItemStarted(item) {
  if (!item?.type) return null;
  if (item.type === 'agentMessage') return '正在生成回复。';
  if (item.type === 'reasoning') return '正在思考。';
  if (item.type === 'commandExecution') {
    return `exec ${humanCommand(item.command)}`;
  }
  if (item.type === 'mcpToolCall') return `正在调用工具：${item.server}/${item.tool}`;
  if (item.type === 'dynamicToolCall') {
    const name = [item.namespace, item.tool].filter(Boolean).join('/');
    return `正在调用工具：${name}`;
  }
  if (item.type === 'fileChange') return '正在准备文件修改。';
  if (item.type === 'webSearch') return `正在搜索：${item.query}`;
  if (item.type === 'plan') return '正在更新计划。';
  return null;
}

function describeItemCompleted(item) {
  if (!item?.type) return null;
  if (item.type === 'commandExecution') {
    const status = item.exitCode === 0 ? '完成' : `失败(${item.exitCode ?? 'unknown'})`;
    return `exec ${status}`;
  }
  if (item.type === 'mcpToolCall') return `工具完成：${item.server}/${item.tool}`;
  if (item.type === 'dynamicToolCall') {
    const name = [item.namespace, item.tool].filter(Boolean).join('/');
    return `工具完成：${name}`;
  }
  if (item.type === 'fileChange') return '文件修改步骤完成。';
  return null;
}

function truncate(text, maxLength) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function humanCommand(command) {
  const value = String(command || '').replace(/\s+/g, ' ').trim();
  if (/Get-ChildItem|dir\b/i.test(value)) return 'list files';
  if (/Get-Location|pwd\b/i.test(value)) return 'check cwd';
  if (/New-Item|mkdir/i.test(value)) return 'create item';
  if (/Set-Content|Add-Content|Out-File|WriteAllText/i.test(value)) return 'write file';
  return truncate(value, 80);
}
