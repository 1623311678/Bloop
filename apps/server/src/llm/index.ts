/**
 * ============================================================================
 * 模型层工厂：根据配置产出唯一实例
 * ============================================================================
 *
 * 这是整个「可插拔模型」设计的收口点。
 * 全项目任何地方需要模型能力，都从这里 import，不直接 import 具体实现。
 *
 * 单例的原因：
 *   provider 的构造里会做配置校验，每次 new 会重复校验；
 *   且未来 provider 可能持有连接/缓存，复用同一个实例更合理。
 */

import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { OllamaProvider } from './ollama.js';
import { OpenAICompatProvider } from './openai-compat.js';
import type { ChatMsg, LLMProvider } from './types.js';

const log = createLogger('llm');

let instance: LLMProvider | null = null;

export function getLLM(): LLMProvider {
  if (instance) return instance;

  switch (config.LLM_PROVIDER) {
    case 'ollama':
      instance = new OllamaProvider();
      log.info('模型提供方已就绪', {
        provider: instance.name,
        chatModel: config.OLLAMA_CHAT_MODEL,
        embedModel: config.OLLAMA_EMBED_MODEL,
      });
      break;

    case 'openai-compat':
      instance = new OpenAICompatProvider();
      log.info('模型提供方已就绪', {
        provider: instance.name,
        chatModel: config.OPENAI_CHAT_MODEL,
      });
      break;

    default:
      // zod 已经限制过枚举，理论上到不了这里；写出来是为了将来加 provider 时编译器能提醒
      throw new Error(`未知的 LLM_PROVIDER: ${config.LLM_PROVIDER as string}`);
  }

  return instance;
}

export type { LLMProvider };

/**
 * 把流式对话收集成完整字符串。
 *
 * 用于那些「不需要用户实时看到」的内部任务：
 *   - 中期记忆：会话摘要压缩
 *   - 长期记忆：事实抽取
 *
 * 这些任务用流式没有意义，反而让代码更啰嗦；统一收在这里，
 * 各 service 不用各自重复写一遍 for await。
 */
export async function collectText(
  messages: ChatMsg[],
  opts?: { temperature?: number; signal?: AbortSignal },
): Promise<string> {
  const provider = getLLM();
  let out = '';
  for await (const ev of provider.streamChat({
    messages,
    temperature: opts?.temperature,
    signal: opts?.signal,
  })) {
    if (ev.type === 'delta') out += ev.text;
  }
  return out;
}
