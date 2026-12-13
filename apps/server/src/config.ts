/**
 * ============================================================================
 * 配置层：把环境变量集中读取并做类型校验
 * ============================================================================
 *
 * 为什么要单独一个文件？
 *   1. 环境变量是字符串，业务代码里到处 parseInt/判断会很乱；
 *      这里统一转成带类型的对象，其他地方拿到的就是 string/number，不用再管。
 *   2. 启动时就做校验（用 zod）。缺配置直接报错退出，
 *      而不是等到用户发第一条消息才崩 —— 这是「企业级」和「玩具项目」的分水岭。
 *
 * 阅读提示（给前端同学）：
 *   这个文件相当于前端的 `constants.ts` + 环境变量读取，只是多了类型校验。
 */

import 'dotenv/config';
import { z } from 'zod';

/**
 * 用 zod 定义每个环境变量的规则。
 * .default() 表示「没配就用默认值」，这样本地开发几乎零配置。
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SERVER_PORT: z.coerce.number().default(8787),

  // 数据库连接串。注意端口是 5433（docker-compose 里做了端口映射）
  DATABASE_URL: z
    .string()
    .default('postgres://agent:agent_local_pwd@localhost:5433/agent_chat'),

  /**
   * 模型实现的选择器。
   * 用「策略模式」的入口：这里只决定用哪个 provider 文件，
   * 上层业务代码完全不关心底下是 Ollama 还是第三方 API。
   */
  LLM_PROVIDER: z.enum(['ollama', 'openai-compat']).default('ollama'),

  // --- Ollama 相关（本地免费方案） ---
  OLLAMA_BASE_URL: z.string().default('http://localhost:11434'),
  OLLAMA_CHAT_MODEL: z.string().default('qwen2.5:14b-instruct'),
  OLLAMA_EMBED_MODEL: z.string().default('bge-m3'),

  // --- 第三方 OpenAI 兼容网关（可选项） ---
  OPENAI_BASE_URL: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_CHAT_MODEL: z.string().optional(),
  OPENAI_EMBED_MODEL: z.string().optional(),

  // 每轮送给模型的历史 token 预算
  CONTEXT_TOKEN_BUDGET: z.coerce.number().default(6000),
});

/**
 * 解析 + 校验。失败时直接把问题打出来并退出进程。
 * 这样运维一眼就知道少了哪个配置，不用猜。
 */
const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('[config] 环境变量校验失败，请检查 .env 文件：');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;

/** 给业务代码用的便捷判断，避免到处写字符串比较 */
export const isDev = config.NODE_ENV === 'development';
