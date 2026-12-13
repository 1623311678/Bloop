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
      messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
      // options 里的字段对应 Ollama 的采样参数
      options: {
        temperature: params.temperature ?? 0.7,
      },
    };

    log.debug('请求模型', { model: this.chatModel, msgCount: params.messages.length });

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
