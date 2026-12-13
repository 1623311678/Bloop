/**
 * ============================================================================
 * OpenAI 兼容实现（可对接任意第三方网关）
 * ============================================================================
 *
 * 只要对方实现了 OpenAI 的 `/chat/completions` + `/embeddings` 协议，
 * 就能用这个实现，例如：
 *   - 智谱 GLM（https://open.bigmodel.cn/api/paas/v4）
 *   - 硅基流动 SiliconFlow
 *   - OpenRouter（含大量 :free 免费模型）
 *   - DeepSeek 官方
 *   - 甚至你自己搭的 one-api / new-api 网关
 *
 * 切换方法：改 .env 里的 LLM_PROVIDER=openai-compat + 填 BASE_URL/API_KEY/MODEL，
 * 代码零改动。
 *
 * 协议差异注意：
 *   OpenAI 用 SSE（`data: {...}` 逐行），和 Ollama 的 NDJSON 不一样，
 *   所以这里是独立的解析逻辑。
 */

import { config } from '../config.js';
import { errors } from '../lib/errors.js';
import { createLogger } from '../lib/logger.js';
import type { ChatMsg, LLMProvider, StreamChatParams, StreamEvent } from './types.js';

const log = createLogger('llm:openai');

/** ChatMsg → OpenAI 协议消息（工具部分和 Ollama 的字段名不同） */
function toOpenAIMessage(m: ChatMsg): Record<string, unknown> {
  if (m.role === 'tool') {
    return { role: 'tool', content: m.content, tool_call_id: m.toolCallId };
  }
  if (m.toolCalls?.length) {
    return {
      role: m.role,
      content: m.content,
      tool_calls: m.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        // OpenAI 协议里 arguments 必须是「JSON 字符串」，不能是对象
        function: { name: tc.name, arguments: JSON.stringify(tc.args) },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

/** 把攒好的 tool_calls 片段变成一个事件；没有函数名说明只是空壳，丢弃 */
function toToolCallEvent(entry: { name: string; argsText: string }): StreamEvent | null {
  if (!entry.name) return null;
  let args: Record<string, unknown> = {};
  if (entry.argsText.trim()) {
    try {
      args = JSON.parse(entry.argsText) as Record<string, unknown>;
    } catch {
      // 解析失败就传空对象：工具会报「缺少参数」，错误信息回灌后模型会重来
      args = {};
    }
  }
  return { type: 'tool_call', name: entry.name, args };
}

export class OpenAICompatProvider implements LLMProvider {
  readonly name = 'openai-compat';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly chatModel: string;
  private readonly embedModel: string;

  constructor() {
    // 启动时就校验必要配置，避免运行时才炸
    if (!config.OPENAI_BASE_URL || !config.OPENAI_API_KEY || !config.OPENAI_CHAT_MODEL) {
      throw errors.internal(
        'LLM_PROVIDER=openai-compat 时必须配置 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_CHAT_MODEL',
      );
    }
    this.baseUrl = config.OPENAI_BASE_URL.replace(/\/+$/, '');
    this.apiKey = config.OPENAI_API_KEY;
    this.chatModel = config.OPENAI_CHAT_MODEL;
    // 没配向量模型就复用对话模型名（有些网关两者同名）
    this.embedModel = config.OPENAI_EMBED_MODEL || config.OPENAI_CHAT_MODEL;
  }

  /**
   * 流式对话，解析 SSE。
   *
   * 响应体大致长这样：
   *   data: {"choices":[{"delta":{"content":"你"}}]}
   *   data: {"choices":[{"delta":{"content":"好"}}]}
   *   data: [DONE]
   */
  async *streamChat(params: StreamChatParams): AsyncGenerator<StreamEvent, void, void> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.chatModel,
          messages: params.messages.map(toOpenAIMessage),
          stream: true,
          temperature: params.temperature ?? 0.7,
          ...(params.tools?.length
            ? { tools: params.tools.map((t) => ({ type: 'function', function: t })) }
            : {}),
        }),
        signal: params.signal,
      });
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      throw errors.modelError(`无法连接模型网关 ${this.baseUrl}`, {
        cause: (err as Error).message,
      });
    }

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw errors.modelError(`模型网关返回错误 ${res.status}`, { body: text.slice(0, 500) });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let usage: StreamEvent & { type: 'done' } = { type: 'done' };

    /**
     * OpenAI 的 tool_calls 是【按 index 分片】流式返回的：
     *   {"tool_calls":[{"index":0,"function":{"name":"calc","arguments":"{\"expr"}}]}
     *   {"tool_calls":[{"index":0,"function":{"arguments":"ession\":\"1+1\"}"}}]}
     * 所以必须自己按 index 攒成完整 JSON，不能来一片算一次。
     */
    const pendingCalls = new Map<number, { name: string; argsText: string }>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIndex: number;
        while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
          const rawLine = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);

          // SSE 每一行形如 `data: {...}`，也有空行和注释行需要跳过
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;

          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            for (const entry of pendingCalls.values()) {
              const ev = toToolCallEvent(entry);
              if (ev) yield ev;
            }
            pendingCalls.clear();
            yield usage;
            return;
          }

          let obj: any;
          try {
            obj = JSON.parse(payload);
          } catch {
            continue;
          }

          const delta = obj?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            yield { type: 'delta', text: delta };
          }

          // 攒 tool_calls 分片
          const fragments = obj?.choices?.[0]?.delta?.tool_calls;
          if (Array.isArray(fragments)) {
            for (const frag of fragments) {
              const index = typeof frag?.index === 'number' ? frag.index : pendingCalls.size;
              const entry = pendingCalls.get(index) ?? { name: '', argsText: '' };
              const name = frag?.function?.name;
              if (typeof name === 'string' && name) entry.name = name;
              const argsText = frag?.function?.arguments;
              if (typeof argsText === 'string') entry.argsText += argsText;
              pendingCalls.set(index, entry);
            }
          }

          // 部分网关把用量放在最后一个 chunk 的 usage 字段
          if (obj?.usage) {
            usage = {
              type: 'done',
              usage: {
                promptTokens: obj.usage.prompt_tokens ?? 0,
                completionTokens: obj.usage.completion_tokens ?? 0,
              },
            };
          }
        }
      }

      // 流意外结束也要把攒到的调用吐出去，并兜一个 done
      for (const entry of pendingCalls.values()) {
        const ev = toToolCallEvent(entry);
        if (ev) yield ev;
      }
      yield usage;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      throw errors.modelError('读取模型流失败', { cause: (err as Error).message });
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.embedModel, input: texts }),
      });
    } catch (err) {
      throw errors.modelError(`无法连接向量接口`, { cause: (err as Error).message });
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw errors.modelError(`向量接口返回错误 ${res.status}`, { body: text.slice(0, 500) });
    }

    const json = (await res.json()) as { data?: { embedding: number[] }[] };
    if (!json.data) {
      log.error('向量返回结构异常', { body: JSON.stringify(json).slice(0, 300) });
      throw errors.modelError('向量接口返回结构异常');
    }

    // OpenAI 的 data 数组可能乱序，按 index 排回入参顺序
    const sorted = [...json.data].sort(
      (a: any, b: any) => (a.index ?? 0) - (b.index ?? 0),
    );
    return sorted.map((d) => d.embedding);
  }
}
