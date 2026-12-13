/**
 * ============================================================================
 * 工具闭环自检脚本
 * ============================================================================
 *
 * 用法（在 apps/server 目录下）：
 *   npx tsx --env-file=../../.env scripts/verify-tools.ts
 *
 * 临时换模型跑（模型还没下完时很有用）：
 *   OLLAMA_CHAT_MODEL=qwen2.5:7b npx tsx --env-file=../../.env scripts/verify-tools.ts
 *
 * 它验证三件事：
 *   1. 两个工具本身的正确性（纯函数，不依赖模型）
 *   2. 模型是否会把「现在几点」识别成工具调用（协议层）
 *   3. 工具结果回灌后，模型能不能基于观察结果作答（循环层）
 *
 * 注意：这里【故意不连数据库】，只测协议与循环，
 * 落库与 SSE 用真实发消息验证。
 */

import { config } from '../src/config.js';
import { getLLM } from '../src/llm/index.js';
import type { ChatMsg } from '../src/llm/types.js';
import { executeTool, getToolSpecs } from '../src/tools/index.js';

function line(title: string): void {
  console.log(`\n${'─'.repeat(64)}\n${title}\n${'─'.repeat(64)}`);
}

async function testToolsDirectly(): Promise<void> {
  line('1. 工具本体（不经过模型）');

  const cases = ['1+1', '(1234 * 567) / 8', '2^10', '-3 + 5 * (2 - 8)', '10 / 0', '2 +'];
  for (const expr of cases) {
    const r = await executeTool('calculator', { expression: expr });
    console.log(`  calculator ${expr.padEnd(22)} → ${r.ok ? '✅' : '❌'} ${r.output}`);
  }

  const tz = await executeTool('get_current_time', { timezone: 'Asia/Shanghai' });
  console.log(`  get_current_time       → ${tz.ok ? '✅' : '❌'} ${tz.output}`);

  const bad = await executeTool('get_current_time', { timezone: 'Mars/Olympus' });
  console.log(`  非法时区（应回灌错误） → ${bad.ok ? '✅' : '❌'} ${bad.output}`);

  const unknown = await executeTool('nope', {});
  console.log(`  未知工具（应回灌错误） → ${unknown.ok ? '✅' : '❌'} ${unknown.output}`);
}

async function testAgentLoop(): Promise<void> {
  line(`2. Agent 循环（model=${config.OLLAMA_CHAT_MODEL}）`);

  const provider = getLLM();
  const tools = getToolSpecs();
  let messages: ChatMsg[] = [{ role: 'user', content: '现在几点了？另外帮我算一下 (1234*567)/8' }];

  for (let step = 0; step < 4; step++) {
    const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
    let text = '';

    for await (const ev of provider.streamChat({ messages, tools })) {
      if (ev.type === 'delta') text += ev.text;
      else if (ev.type === 'tool_call') {
        calls.push({ id: `call_${step}_${calls.length}`, name: ev.name, args: ev.args });
      }
    }

    console.log(`  [step ${step}] 文本：${text ? text.slice(0, 120) : '（无）'}`);
    for (const c of calls) console.log(`            调用：${c.name}(${JSON.stringify(c.args)})`);

    if (calls.length === 0) {
      console.log('\n  ✅ 循环正常结束（模型不再请求工具）');
      return;
    }

    const toolMsgs: ChatMsg[] = [];
    for (const c of calls) {
      const r = await executeTool(c.name, c.args);
      console.log(`            结果：${r.output.slice(0, 160)}  (${r.ms}ms)`);
      toolMsgs.push({ role: 'tool', content: r.output, toolName: c.name, toolCallId: c.id });
    }

    messages = [...messages, { role: 'assistant', content: text, toolCalls: calls }, ...toolMsgs];
  }

  console.log('\n  ⚠️ 到达 4 轮上限仍未收尾');
}

(async () => {
  await testToolsDirectly();
  await testAgentLoop();
  console.log('\n完成。');
})();
