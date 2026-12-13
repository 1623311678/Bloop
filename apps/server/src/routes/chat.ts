/**
 * ============================================================================
 * 对话路由（核心）
 * ============================================================================
 *
 * 两条独立的接口，而不是「一个 POST 直接返回 SSE」，原因：
 *
 *   1. POST /messages 只负责「落库 + 启动生成」，立即返回 messageId。
 *      前端拿到 ID 就能立刻渲染「用户气泡 + 空白助手气泡」，
 *      体感上零等待（不用等模型吐出第一个字）。
 *
 *   2. GET /messages/:id/stream 单独负责订阅增量。
 *      刷新页面后可以只调第 2 个接口续流，不需要重复提交消息。
 *
 * 这是「刷新不丢对话」在接口层面的关键设计。
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { errors } from '../lib/errors.js';
import { createLogger } from '../lib/logger.js';
import { resolveUserId } from '../lib/user.js';
import { getConversation } from '../repositories/conversation.repo.js';
import { getMessage } from '../repositories/message.repo.js';
import {
  abortGeneration,
  createTurn,
  regenerate,
  subscribe,
  type GenEvent,
} from '../services/chat.service.js';

const log = createLogger('route:chat');

export function registerChatRoutes(app: FastifyInstance): void {
  /**
   * 发一条消息。
   *
   * body:
   *   content      —— 用户输入
   *   clientMsgId  —— 前端生成的随机 ID，用于幂等（防双击/重试重复发送）
   *   regenerate   —— 可选，true 时跳过幂等强制重新生成
   *
   * 返回：
   *   userMessage      —— 已落库的用户消息（含 seq）
   *   assistantMessage —— 已占位的助手消息（status=streaming，content 为空）
   *   replay           —— true 表示这是重复提交，返回的是历史结果
   */
  app.post('/api/conversations/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    const userId = resolveUserId(req);

    const schema = z.object({
      content: z.string().min(1, '消息不能为空').max(20000, '消息过长'),
      clientMsgId: z.string().min(8).max(100),
      regenerate: z.boolean().optional(),
    });
    const body = schema.parse(req.body ?? {});

    const conversation = await getConversation(id);
    if (!conversation) throw errors.notFound('会话不存在');

    const result = await createTurn({
      conversationId: id,
      userId,
      content: body.content,
      clientMsgId: body.clientMsgId,
      regenerate: body.regenerate,
    });

    return result;
  });

  /**
   * 订阅某条助手消息的生成流（SSE）。
   *
   * 事件格式（每条一个 `data: {...}\n\n`）：
   *   {"type":"delta","text":"增量文字"}
   *   {"type":"done","status":"complete|partial|error","usage":{...},"error":"..."}
   *
   * ★ 刷新页面后再次调用即可续流，这是「不丢对话」的核心 ★
   */
  app.get('/api/messages/:id/stream', async (req, reply) => {
    const { id } = req.params as { id: string };

    // 先确认消息存在，不存在就正常返回 404（此时还没切到 SSE 模式）
    const message = await getMessage(id);
    if (!message) throw errors.notFound('消息不存在');

    // 接管响应：告诉 Fastify「剩余部分我自己写」，避免它再动这个 socket
    reply.hijack();
    const raw = reply.raw;

    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // 关掉 nginx/网关的缓冲，否则流式会被「攒批」，一句话等半天才出现
      'X-Accel-Buffering': 'no',
    });
    // 立刻吐一个注释行，让浏览器知道连接已建立（规范允许 `:` 开头的注释行）
    raw.write(': connected\n\n');

    let closed = false;
    let unsubscribe: (() => void) | null = null;

    /** 统一的写事件方法，处理连接已关闭的情况 */
    const writeEvent = (ev: GenEvent) => {
      if (closed) return;
      try {
        raw.write(`data: ${JSON.stringify(ev)}\n\n`);
        if (ev.type === 'done') {
          raw.end();
          closed = true;
        }
      } catch {
        closed = true;
      }
    };

    try {
      unsubscribe = await subscribe(id, writeEvent);
    } catch (err) {
      log.error('订阅失败', { id, message: (err as Error).message });
      writeEvent({ type: 'done', status: 'error', error: (err as Error).message });
      return;
    }

    // 浏览器关闭标签页 / 刷新时，服务端会收到 close 事件，用来退订
    req.raw.on('close', () => {
      closed = true;
      unsubscribe?.();
    });
  });

  /** 用户点击「停止」：中断模型流，保留已生成部分 */
  app.post('/api/messages/:id/abort', async (req) => {
    const { id } = req.params as { id: string };
    const ok = await abortGeneration(id);
    if (!ok) {
      // 任务已经结束（可能在另一个标签页已结束），不算错误
      return { ok: false, reason: '任务已结束或不存在' };
    }
    return { ok: true };
  });

  /**
   * 重新生成一条助手回复。
   * body.query 是当时的用户输入，用于召回记忆（简化实现）。
   */
  app.post('/api/messages/:id/regenerate', async (req) => {
    const { id } = req.params as { id: string };
    const userId = resolveUserId(req);

    const schema = z.object({ query: z.string().min(1) });
    const body = schema.parse(req.body ?? {});

    const message = await getMessage(id);
    if (!message) throw errors.notFound('消息不存在');
    if (message.role !== 'assistant') throw errors.badRequest('只能重新生成助手消息');

    await regenerate({
      conversationId: message.conversationId,
      userId,
      assistantMessageId: id,
      query: body.query,
    });
    return { ok: true };
  });
}
