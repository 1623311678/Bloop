/**
 * ============================================================================
 * 会话路由
 * ============================================================================
 *
 * RESTful 风格的会话管理接口。前端「左侧会话列表」全部由这里驱动。
 *
 * 约定：
 *   - 当前是「单用户本地」模式，userId 由 resolveUserId 统一取，
 *     以后接 SSO 只需要改那一个函数。
 *   - 所有接口都返回 JSON，错误格式统一为 { error: { code, message } }。
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { errors } from '../lib/errors.js';
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
} from '../repositories/conversation.repo.js';
import { listMessages } from '../repositories/message.repo.js';
import { findInFlightMessage } from '../services/chat.service.js';
import { resolveUserId } from '../lib/user.js';

export function registerConversationRoutes(app: FastifyInstance): void {
  /** 会话列表 */
  app.get('/api/conversations', async (req) => {
    const userId = resolveUserId(req);
    const items = await listConversations(userId);
    return { items };
  });

  /** 新建会话 */
  app.post('/api/conversations', async (req) => {
    const userId = resolveUserId(req);
    const schema = z.object({ title: z.string().max(100).optional() });
    const body = schema.parse(req.body ?? {});
    const conversation = await createConversation(userId, body.title ?? '新对话');
    return { conversation };
  });

  /**
   * 会话详情 + 全部消息。
   *
   * ★ 前端刷新页面时调用的就是它 ★
   *   返回消息里如果有 status='streaming' 的助手消息，
   *   前端再去订阅 /api/messages/:id/stream 续流。
   */
  app.get('/api/conversations/:id', async (req) => {
    const { id } = req.params as { id: string };
    const conversation = await getConversation(id);
    if (!conversation) throw errors.notFound('会话不存在');

    const messages = await listMessages(id);
    // 额外告诉前端「当前有没有在生成」，省一次判断
    const inFlight = await findInFlightMessage(id);

    return {
      conversation,
      messages,
      inFlightMessageId: inFlight?.id ?? null,
    };
  });

  /** 只拉消息（用于轮询/补拉） */
  app.get('/api/conversations/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    const { afterSeq } = req.query as { afterSeq?: string };
    const messages = await listMessages(id, afterSeq ? Number(afterSeq) : 0);
    return { messages };
  });

  /** 删除会话（消息由数据库外键级联删除） */
  app.delete('/api/conversations/:id', async (req) => {
    const { id } = req.params as { id: string };
    const conversation = await getConversation(id);
    if (!conversation) throw errors.notFound('会话不存在');
    await deleteConversation(id);
    return { ok: true };
  });
}
