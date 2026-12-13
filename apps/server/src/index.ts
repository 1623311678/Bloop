/**
 * ============================================================================
 * 服务入口
 * ============================================================================
 *
 * 启动顺序是有讲究的：
 *   1. 构建 Fastify 应用（此时不连数据库）
 *   2. 预热模型 provider —— 配置有问题时立刻报错退出，而不是等第一个用户
 *   3. 清理上次异常退出遗留的 streaming 消息
 *   4. 监听端口
 *   5. 注册 SIGINT/SIGTERM，优雅关闭连接池
 */

import { buildApp } from './app.js';
import { config } from './config.js';
import { closePool } from './db/pool.js';
import { createLogger } from './lib/logger.js';
import { getLLM } from './llm/index.js';
import { recoverStaleGenerations } from './services/chat.service.js';

const log = createLogger('boot');

async function main(): Promise<void> {
  log.info('正在启动…', { env: config.NODE_ENV, provider: config.LLM_PROVIDER });

  // 预热 provider：构造时会校验配置（比如 openai-compat 必须有 key）
  const llm = getLLM();
  log.info('模型提供方', { name: llm.name });

  // 收尸：把上次进程崩溃留下的 streaming 消息标记为 error
  await recoverStaleGenerations();

  const app = await buildApp();
  await app.listen({ port: config.SERVER_PORT, host: '0.0.0.0' });

  log.info(`✅ API 服务已启动 http://localhost:${config.SERVER_PORT}`);

  // ---- 优雅退出：先停止接新请求，再关闭数据库连接池 ----
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return; // 防止连按两次 Ctrl+C
    shuttingDown = true;
    log.info(`收到 ${signal}，正在关闭…`);
    await app.close();
    await closePool();
    log.info('已安全退出');
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  log.error('启动失败', { message: (err as Error).message });
  process.exit(1);
});
