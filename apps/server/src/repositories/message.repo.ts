/**
 * ============================================================================
 * 消息 Repository
 * ============================================================================
 *
 * 消息是整个系统的核心数据。这里承载了三个关键设计：
 *
 *   1. seq 序号     —— 保证顺序永远可靠（不依赖时间戳）
 *   2. clientMsgId  —— 幂等（双击/重试不会重复写入）
 *   3. status       —— 生命周期状态，刷新页面后靠它判断「要不要续流」
 *
 * 阅读提示：
 *   `appendMessage` 会开启事务，因为「取序号 + 插入」必须原子，
 *   否则并发时可能拿到重复 seq。
 */

import type pg from 'pg';
import { query, withTransaction } from '../db/pool.js';
import { nextSeq } from './conversation.repo.js';
import type { Message, MessageRole, MessageStatus, ToolInvocation } from './types.js';

/** 数据库行 → 业务对象 */
function mapRow(row: any): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: row.seq,
    role: row.role,
    status: row.status,
    content: row.content,
    clientMsgId: row.client_msg_id,
    model: row.model,
    usage: row.usage,
    error: row.error,
    // 老数据可能没有这个字段（迁移前写入的），兜一个空数组
    toolCalls: (row.tool_calls as ToolInvocation[] | null) ?? [],
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface AppendMessageInput {
  conversationId: string;
  role: MessageRole;
  content: string;
  status?: MessageStatus;
  clientMsgId?: string | null;
  model?: string | null;
  /**
   * token 用量等元信息。类型用 object 而不是具体的 TokenUsage，
   * 是因为这一层只负责写库，不该和模型层的类型耦合。
   */
  usage?: object | null;
  error?: string | null;
  toolCalls?: ToolInvocation[];
}

/**
 * 在【已开启的事务】里追加一条消息。
 * 这里不自己开事务，便于上层把「插入用户消息 + 创建助手占位」放在一起。
 */
export async function appendMessageTx(
  client: pg.PoolClient,
  input: AppendMessageInput,
): Promise<Message> {
  // 先原子拿 seq（会给会话行加锁，保证并发安全）
  const seq = await nextSeq(input.conversationId, client);

  const { rows } = await client.query(
    `INSERT INTO messages
       (conversation_id, seq, role, status, content, client_msg_id, model, usage, error, tool_calls)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      input.conversationId,
      seq,
      input.role,
      input.status ?? 'complete',
      input.content,
      input.clientMsgId ?? null,
      input.model ?? null,
      input.usage ?? null,
      input.error ?? null,
      // JSONB 列：node-postgres 不会自动序列化对象数组，必须手动 stringify
      JSON.stringify(input.toolCalls ?? []),
    ],
  );
  return mapRow(rows[0]);
}

/** 独立追加一条消息（自带事务）。适合「只有一条插入」的场景。 */
export async function appendMessage(input: AppendMessageInput): Promise<Message> {
  return withTransaction((client) => appendMessageTx(client, input));
}

/**
 * 幂等查询：按 clientMsgId 找已存在的那条用户消息。
 * 用于「用户重复提交同一条消息」时直接返回旧结果，不再调模型。
 */
export async function findByClientMsgId(
  conversationId: string,
  clientMsgId: string,
): Promise<Message | null> {
  const { rows } = await query(
    `SELECT * FROM messages WHERE conversation_id = $1 AND client_msg_id = $2`,
    [conversationId, clientMsgId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** 拉取会话的全部消息（按 seq 升序） */
export async function listMessages(
  conversationId: string,
  afterSeq = 0,
): Promise<Message[]> {
  const { rows } = await query(
    `SELECT * FROM messages
     WHERE conversation_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [conversationId, afterSeq],
  );
  return rows.map(mapRow);
}

/** 按 ID 查单条消息 */
export async function getMessage(id: string): Promise<Message | null> {
  const { rows } = await query(`SELECT * FROM messages WHERE id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

/**
 * 更新消息内容/状态。
 *
 * 这是流式生成过程中会被高频调用的方法：
 * 生成过程中按批次把 content 写库，这样即使进程崩溃，
 * 已生成的部分也不会丢。
 */
export async function updateMessage(
  id: string,
  patch: {
    content?: string;
    status?: MessageStatus;
    usage?: object | null;
    error?: string | null;
    toolCalls?: ToolInvocation[];
  },
): Promise<void> {
  // 用 COALESCE 实现「只更新传了的字段」，避免为每种组合写一条 SQL
  await query(
    `UPDATE messages
     SET content    = COALESCE($2, content),
         status     = COALESCE($3, status),
         usage      = COALESCE($4, usage),
         error      = COALESCE($5, error),
         tool_calls = COALESCE($6, tool_calls),
         updated_at = now()
     WHERE id = $1`,
    [
      id,
      patch.content ?? null,
      patch.status ?? null,
      patch.usage ?? null,
      patch.error ?? null,
      // 传 undefined 表示「这轮不改工具记录」；传数组（哪怕是 []）才覆盖
      patch.toolCalls === undefined ? null : JSON.stringify(patch.toolCalls),
    ],
  );
}

/**
 * 找到会话里还在生成中的消息。
 * 刷新页面后，前端拿到消息列表，如果发现有 streaming 的，就可以来续流。
 */
export async function findInFlight(conversationId: string): Promise<Message | null> {
  const { rows } = await query(
    `SELECT * FROM messages
     WHERE conversation_id = $1 AND status = 'streaming'
     ORDER BY seq DESC
     LIMIT 1`,
    [conversationId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/**
 * 把某个会话里「因进程重启而滞留」的 streaming 消息标记为 error。
 *
 * 为什么需要？
 *   服务端崩溃/重启时，内存里正在跑的生成任务消失了，
 *   但数据库里这些消息还停在 streaming。如果不清理，
 *   前端会一直以为还在生成、反复尝试续流。
 *   所以启动时执行一次「收尸」。
 */
export async function failStaleStreaming(): Promise<number> {
  const { rowCount } = await query(
    `UPDATE messages
     SET status = 'error',
         error = '服务重启，生成被中断',
         updated_at = now()
     WHERE status = 'streaming'`,
  );
  return rowCount ?? 0;
}
