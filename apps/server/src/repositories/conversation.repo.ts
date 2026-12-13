/**
 * ============================================================================
 * 会话 Repository
 * ============================================================================
 *
 * 职责：所有和 conversations 表打交道的事都在这里。
 * 业务层（service）不写 SQL，只调用这里的方法 —— 这是分层的意义：
 * 以后换 ORM 或改表结构，只改这一层。
 *
 * 阅读提示（给前端同学）：
 *   相当于把「访问 /api/conversations」的请求都收在一个文件里，
 *   只是这里的「后端」是数据库。
 */

import type pg from 'pg';
import { query } from '../db/pool.js';
import type { Conversation } from './types.js';

/** 数据库行 → 业务对象（snake_case → camelCase） */
function mapRow(row: any): Conversation {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    summary: row.summary,
    summaryUptoSeq: row.summary_upto_seq,
    lastSeq: row.last_seq,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** 新建会话 */
export async function createConversation(
  userId: string,
  title = '新对话',
): Promise<Conversation> {
  const { rows } = await query(
    `INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING *`,
    [userId, title],
  );
  return mapRow(rows[0]);
}

/** 列出某用户的所有会话（最近更新的在前） */
export async function listConversations(
  userId: string,
  limit = 50,
): Promise<Conversation[]> {
  const { rows } = await query(
    `SELECT * FROM conversations
     WHERE user_id = $1
     ORDER BY updated_at DESC
     LIMIT $2`,
    [userId, limit],
  );
  return rows.map(mapRow);
}

/** 按 ID 查单个会话，不存在返回 null */
export async function getConversation(id: string): Promise<Conversation | null> {
  const { rows } = await query(`SELECT * FROM conversations WHERE id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

/**
 * 原子地拿下一个序号。
 *
 * 为什么不用 `SELECT MAX(seq)+1`？
 *   两条消息并发插入时会拿到同一个 max，撞 UNIQUE 约束。
 *   这里用 `UPDATE ... last_seq = last_seq + 1 RETURNING`，
 *   数据库会给这一行加行锁，并发请求天然串行化，拿到的一定不重复。
 *
 * 注意：必须在插入消息的同一事务里调用（见 services/chat.service.ts）。
 */
export async function nextSeq(
  conversationId: string,
  client?: pg.PoolClient,
): Promise<number> {
  const sql = `UPDATE conversations
               SET last_seq = last_seq + 1, updated_at = now()
               WHERE id = $1
               RETURNING last_seq`;
  // 有事务就用事务的连接，否则走连接池
  const result = client
    ? await client.query(sql, [conversationId])
    : await query(sql, [conversationId]);

  const row = result.rows[0];
  if (!row) throw new Error(`会话不存在: ${conversationId}`);
  return row.last_seq as number;
}

/** 更新标题（第一条用户消息后可以自动生成标题） */
export async function updateTitle(id: string, title: string): Promise<void> {
  await query(
    `UPDATE conversations SET title = $2, updated_at = now() WHERE id = $1`,
    [id, title],
  );
}

/**
 * 写入滚动摘要。
 * uptoSeq 表示「summary 已经代表到这个序号为止的内容」。
 */
export async function updateSummary(
  id: string,
  summary: string,
  uptoSeq: number,
): Promise<void> {
  await query(
    `UPDATE conversations
     SET summary = $2, summary_upto_seq = $3, updated_at = now()
     WHERE id = $1`,
    [id, summary, uptoSeq],
  );
}

/** 删除会话（消息由外键 ON DELETE CASCADE 自动清掉） */
export async function deleteConversation(id: string): Promise<void> {
  await query(`DELETE FROM conversations WHERE id = $1`, [id]);
}
