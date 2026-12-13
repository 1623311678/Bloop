/**
 * ============================================================================
 * Ollama 实现（本地免费方案，默认）
 * ============================================================================
 *
 * Ollama 的 HTTP API 和 OpenAI 不完全一样，所以单独实现：
 *   - 对话：POST /api/chat，返回 **NDJSON**（每行一个 JSON），不是 SSE
 *   - 向量：POST /api/embed
 *
 * 为什么不用 Ollama 的 /v1/chat/completions（OpenAI 兼容层）？
 *   也能用，但原生 API 多返回了 prompt_eval_count/eval_count 等字段，
 *   拿 token 用量更准；而且少一层兼容层，出问题时更好排查。
 *
 * 阅读提示：
 *   `async *` 是 JS 的「异步生成器」，可以像读文件流一样一段段 yield 数据。
 *   前端同学可以理解为：它不是一次性 return 整个结果，而是「吐出一点、再吐一点」。
 */

import { config } from '../config.js';
import { errors } from '../lib/errors.js';
import { createLogger } from '../lib/logger.js';
import type { ChatMsg, LLMProvider, StreamChatParams, StreamEvent } from './types.js';

const log = createLogger('llm:ollama');

/**
 * ChatMsg → Ollama 的消息结构。
 *
 * 三种情况要区分开，混用会直接导致模型「忘记自己调过工具」：
 *   1. 普通消息：只发 role + content
 *   2. 工具结果（role:'tool'）：必须带 tool_name，Ollama 靠它匹配是哪次调用
 *   3. 模型的调用意图（assistant + toolCalls）：回灌时必须原样带回去，
 *      否则模型上下文里就没有「我调用过某个工具」这件事
 */
function toOllamaMessage(m: ChatMsg): Record<string, unknown> {
  if (m.role === 'tool') {
    return { role: 'tool', content: m.content, tool_name: m.toolName };
  }
  if (m.toolCalls?.length) {
    return {
      role: m.role,
      content: m.content,
      tool_calls: m.toolCalls.map((tc) => ({ function: { name: tc.name, arguments: tc.args } })),
    };
  }
  return { role: m.role, content: m.content };
}

export class OllamaProvider implements LLMProvider {
  readonly name = 'ollama';
  private readonly baseUrl: string;
  private readonly chatModel: string;
  private readonly embedModel: string;

  constructor() {
    this.baseUrl = config.OLLAMA_BASE_URL.replace(/\/+$/, ''); // 去掉结尾的斜杠
    this.chatModel = config.OLLAMA_CHAT_MODEL;
    this.embedModel = config.OLLAMA_EMBED_MODEL;
  }

  /**
   * 流式对话。
   *
   * Ollama 返回的响应体长这样（每个 \n 一行）：
   *   {"message":{"role":"assistant","content":"你"},"done":false}
   *   {"message":{"role":"assistant","content":"好"},"done":false}
   *   {"done":true,"prompt_eval_count":42,"eval_count":7}
   */
  async *streamChat(params: StreamChatParams): AsyncGenerator<StreamEvent, void, void> {
    const body = {
      model: this.chatModel,
      messages: params.messages.map(toOllamaMessage),
      stream: true,
      // options 里的字段对应 Ollama 的采样参数
      options: {
        temperature: params.temperature ?? 0.7,
      },
      // 没有工具就不带这个字段：模型看不到 tools 也就不会硬编调用
      ...(params.tools?.length
        ? { tools: params.tools.map((t) => ({ type: 'function', function: t })) }
        : {}),
    };

    log.debug('请求模型', {
      model: this.chatModel,
      msgCount: params.messages.length,
      toolCount: params.tools?.length ?? 0,
    });

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: params.signal,
      });
    } catch (err) {
      // AbortError 是用户主动中断，不算错误，直接结束
      if ((err as Error).name === 'AbortError') return;
      throw errors.modelError(`无法连接 Ollama（${this.baseUrl}），请确认服务已启动`, {
        cause: (err as Error).message,
      });
    }

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw errors.modelError(`Ollama 返回错误 ${res.status}`, { body: text.slice(0, 500) });
    }

    // 逐块读取响应体，按行切分 NDJSON
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // 一个 chunk 里可能包含多行，也可能只有半行，所以要循环切分
        let newlineIndex: number;
        while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);
          if (!line) continue; // 空行跳过

          let obj: any;
          try {
            obj = JSON.parse(line);
          } catch {
            log.warn('无法解析的行，已跳过', { line: line.slice(0, 100) });
            continue;
          }

          // 正常增量
          const delta = obj?.message?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            yield { type: 'delta', text: delta };
          }

          // 模型决定调用工具：Ollama 会把整组 tool_calls 一次性给全
          // （不像文本那样逐字流式），所以这里直接按数组解析
          const calls = obj?.message?.tool_calls;
          if (Array.isArray(calls)) {
            for (const call of calls) {
              const name = call?.function?.name;
              if (typeof name !== 'string' || !name) continue;

              // arguments 正常是对象，但有些实现会序列化成字符串，两种都兜住
              let args: unknown = call?.function?.arguments;
              if (typeof args === 'string') {
                try {
                  args = JSON.parse(args);
                } catch {
                  args = {};
                }
              }

              yield {
                type: 'tool_call',
                name,
                args: (args ?? {}) as Record<string, unknown>,
              };
            }
          }

          // 结束标记
          if (obj?.done === true) {
            yield {
              type: 'done',
              usage: {
                promptTokens: obj.prompt_eval_count ?? 0,
                completionTokens: obj.eval_count ?? 0,
              },
            };
            return;
          }
        }
      }

      // 流被提前关闭（既没收到 done 也没读满），补一个 done 事件，
      // 避免上层以为还有下文
      yield { type: 'done' };
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      throw errors.modelError('读取模型流失败', { cause: (err as Error).message });
    } finally {
      // 确保连接被释放，即使上层 break 掉循环
      reader.cancel().catch(() => {});
    }
  }

  /**
   * 文本向量化。
   * 返回示例：{"embeddings": [[0.01, -0.23, ...], [...]]}
   */
  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.embedModel, input: texts }),
      });
    } catch (err) {
      throw errors.modelError(`无法连接 Ollama embed 接口`, {
        cause: (err as Error).message,
      });
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw errors.modelError(`Ollama embed 返回错误 ${res.status}`, {
        body: text.slice(0, 500),
      });
    }

    const json = (await res.json()) as { embeddings?: number[][] };
    if (!json.embeddings || !Array.isArray(json.embeddings)) {
      throw errors.modelError('Ollama embed 返回结构异常', { body: JSON.stringify(json).slice(0, 300) });
    }
    return json.embeddings;
  }
}

/** 把数据库里的消息转换成模型要的格式（小工具，避免各实现重复写） */
export function toChatMsgs(
  rows: { role: string; content: string }[],
): ChatMsg[] {
  return rows
    .filter((r) => r.role === 'user' || r.role === 'assistant' || r.role === 'system')
    .map((r) => ({ role: r.role as ChatMsg['role'], content: r.content }));
}
