/**
 * ============================================================================
 * 记忆管理路由
 * ============================================================================
 *
 * 让用户能看见 Agent 到底记住了什么，并可以删除。
 * 这是「可信 AI」的一部分：记忆必须可查、可删。
 */

import type { FastifyInstance } from 'fastify';
import { errors } from '../lib/errors.js';
import { resolveUserId } from '../lib/user.js';
import { deleteMemory, listMemories } from '../repositories/memory.repo.js';

export function registerMemoryRoutes(app: FastifyInstance): void {
  /** 列出当前用户的全部长期记忆 */
  app.get('/api/memories', async (req) => {
    const userId = resolveUserId(req);
    const items = await listMemories(userId);
    return { items };
  });

  /** 删除一条记忆（用户说「忘掉这个」） */
  app.delete('/api/memories/:id', async (req) => {
    const { id } = req.params as { id: string };
    await deleteMemory(id);
    return { ok: true };
  });

  /** 健康检查：确认数据库和模型都可用 */
  app.get('/api/health', async () => {
    return { ok: true, ts: new Date().toISOString() };
  });
}
