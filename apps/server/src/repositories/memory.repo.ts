/**
 * ============================================================================
 * 长期记忆 Repository
 * ============================================================================
 *
 * 这里的核心是 pgvector 的三个操作符：
 *   <=>  余弦距离（越小越相似）    —— 我们用它做语义检索
 *   <->  欧氏距离
 *   <#>  负内积
 *
 * 语义检索的完整逻辑：
 *   1. 把用户这句话用同样的 embedding 模型转成向量
 *   2. `ORDER BY embedding <=> 目标向量` 找到最近的 N 条
 *   3. 相似度 = 1 - 距离，越大越相关
 *
 * 阅读提示：
 *   这相当于「用语义而不是关键词去搜索」。用户说「上次那个脚本」，
 *   即使字面上没有「巡检」二字，也能召回「巡检脚本」那条记忆。
 */

import { createHash } from 'node:crypto';
import { query } from '../db/pool.js';
import type { Memory, MemoryKind } from './types.js';

function mapRow(row: any): Memory {
  return {
    id: row.id,
    userId: row.user_id,
    conversationId: row.conversation_id,
    kind: row.kind,
    content: row.content,
    createdAt: row.created_at.toISOString(),
    similarity: row.similarity !== undefined ? Number(row.similarity) : undefined,
  };
}

/** 内容指纹：用于「同一条记忆被反复抽取」时去重 */
function hashContent(content: string): string {
  return createHash('sha256').update(content.trim()).digest('hex');
}

/**
 * pgvector 不接受普通 JS 数组，需要转成 `[1,2,3]` 这种字符串格式，
 * 并在 SQL 里显式 `::vector` 转换。
 */
function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(',')}]`;
}

/**
 * 写入一条记忆。
 * 如果 (user_id, content_hash) 已存在，则不覆盖（由唯一索引保证）。
 * 返回是否真的新写入了一条。
 */
export async function saveMemory(input: {
  userId: string;
  conversationId?: string | null;
  kind: MemoryKind;
  content: string;
  embedding: number[];
}): Promise<boolean> {
  const hash = hashContent(input.content);
  const { rowCount } = await query(
    `INSERT INTO memories (user_id, conversation_id, kind, content, embedding, content_hash)
     VALUES ($1, $2, $3, $4, $5::vector, $6)
     ON CONFLICT (user_id, content_hash) DO NOTHING`,
    [
      input.userId,
      input.conversationId ?? null,
      input.kind,
      input.content,
      toVectorLiteral(input.embedding),
      hash,
    ],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * 语义检索：找和 queryEmbedding 最相似的前 limit 条记忆。
 *
 * minSimilarity 是一个阈值：太低相关度的记忆注入 prompt 反而会干扰模型，
 * 所以宁可召回少一点。经验值 0.3~0.4（bge-m3 + 余弦）。
 */
export async function searchMemories(input: {
  userId: string;
  queryEmbedding: number[];
  limit?: number;
  minSimilarity?: number;
}): Promise<Memory[]> {
  const limit = input.limit ?? 5;
  const minSimilarity = input.minSimilarity ?? 0.35;

  const { rows } = await query(
    `SELECT *,
            1 - (embedding <=> $1::vector) AS similarity
     FROM memories
     WHERE user_id = $2
       AND embedding IS NOT NULL
       AND 1 - (embedding <=> $1::vector) >= $3
     ORDER BY embedding <=> $1::vector
     LIMIT $4`,
    [toVectorLiteral(input.queryEmbedding), input.userId, minSimilarity, limit],
  );
  return rows.map(mapRow);
}

/** 列出某用户的全部记忆（用于管理页面 / 调试） */
export async function listMemories(userId: string, limit = 100): Promise<Memory[]> {
  const { rows } = await query(
    `SELECT * FROM memories WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return rows.map(mapRow);
}

/** 删除一条记忆 */
export async function deleteMemory(id: string): Promise<void> {
  await query(`DELETE FROM memories WHERE id = $1`, [id]);
}
