/**
 * ============================================================================
 * 应用装配：中间件 + 路由 + 错误处理
 * ============================================================================
 *
 * 这个文件把「一个 HTTP 服务该有的横切关注点」一次装好：
 *   - CORS
 *   - 请求/响应日志（含耗时）
 *   - 统一错误响应格式
 *   - 路由注册
 *
 * 不在这里写任何业务逻辑 —— 业务在 services，数据在 repositories。
 */

import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { ZodError } from 'zod';
import { AppError } from './lib/errors.js';
import { createLogger } from './lib/logger.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerConversationRoutes } from './routes/conversations.js';
import { registerMemoryRoutes } from './routes/memories.js';

const log = createLogger('http');

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    // 用自己的 logger（见 lib/logger.ts），Fastify 内置的 pino 就关掉
    logger: false,
    // 单条消息上限 1MB，足够长文本；防止恶意超大请求打爆内存
    bodyLimit: 1024 * 1024,
  });

  /**
   * CORS：本地开发前端在 5173，后端在 8787，跨端口必须放开。
   * 生产环境应该收紧成具体域名，这里注释说明一下。
   */
  await app.register(cors, {
    origin: true,
    // 生产环境改成：origin: ['https://your-domain.com']
  });

  // ---- 请求日志：记录每个请求的耗时，便于发现慢接口 ----
  const starts = new WeakMap<object, number>();
  app.addHook('onRequest', async (req) => {
    starts.set(req, Date.now());
  });
  app.addHook('onResponse', async (req, reply) => {
    const ms = Date.now() - (starts.get(req) ?? Date.now());
    const level = reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn' : 'info';
    log[level](`${req.method} ${req.url} → ${reply.statusCode}`, { ms });
  });

  /**
   * 统一错误处理。
   *
   * 三类错误分开处理：
   *   1. AppError    —— 我们主动抛的业务错误，状态码和 code 都已知
   *   2. ZodError    —— 参数校验失败，返回 400 + 具体字段
   *   3. 其他异常    —— 兜底 500，并且打印完整堆栈（这是排查线上问题的唯一线索）
   */
  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof AppError) {
      reply.status(err.status).send({
        error: { code: err.code, message: err.message, details: err.details },
      });
      return;
    }

    if (err instanceof ZodError) {
      reply.status(400).send({
        error: {
          code: 'BAD_REQUEST',
          message: '请求参数不合法',
          // 只暴露字段和原因，不回显完整输入（避免日志里出现敏感内容）
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
      return;
    }

    // Fastify 自身抛的 4xx（比如 JSON 解析失败）有 statusCode
    const status = (err as any).statusCode ?? 500;
    if (status >= 500) {
      log.error('未处理的异常', {
        url: req.url,
        message: err.message,
        stack: err.stack?.split('\n').slice(0, 5).join('\n'),
      });
    }
    reply.status(status).send({
      error: {
        code: status >= 500 ? 'INTERNAL' : 'BAD_REQUEST',
        message: status >= 500 ? '服务内部错误' : err.message,
      },
    });
  });

  // ---- 路由 ----
  registerConversationRoutes(app);
  registerChatRoutes(app);
  registerMemoryRoutes(app);

  // 根路径给个友好的提示，方便确认服务起来了
  app.get('/', async () => ({
    name: 'bloop-api',
    docs: '见 README.md',
    endpoints: [
      'GET  /api/health',
      'GET  /api/conversations',
      'POST /api/conversations',
      'GET  /api/conversations/:id',
      'POST /api/conversations/:id/messages',
      'GET  /api/messages/:id/stream',
      'POST /api/messages/:id/abort',
      'POST /api/messages/:id/regenerate',
      'GET  /api/memories',
    ],
  }));

  return app;
}
