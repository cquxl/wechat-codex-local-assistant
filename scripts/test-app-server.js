import 'dotenv/config';
import { CodexAppClient } from '../src/codex-app-client.js';

const client = new CodexAppClient({
  codexBin: process.env.CODEX_BIN,
  workdir: process.env.CODEX_WORKDIR,
  port: Number(process.env.CODEX_APP_SERVER_PORT || 47891),
  model: process.env.CODEX_MODEL || null,
  sandbox: process.env.CODEX_SANDBOX || 'danger-full-access',
  approvalPolicy: 'never',
  onLog: message => console.log(message)
});

try {
  const threadId = await client.startThread();
  console.log('threadId:', threadId);
  const result = await client.sendTurn(threadId, '只回复四个字：测试成功', {
    onDelta: delta => process.stdout.write(delta)
  });
  console.log('\nfinal:', result);
} finally {
  client.stop();
}
