/**
 * ============================================================================
 * 数据访问层的共享类型
 * ============================================================================
 *
 * 数据库返回的是 snake_case（last_seq），前端/业务用的是 camelCase（lastSeq）。
 * 这个文件定义「映射之后」的类型，各 repository 负责转换。
 *
 * 这样做的收益：
 *   如果哪天数据库列改名，只需要改 repository 里的映射，业务代码不受影响。
 */

/** 消息角色 */
export type MessageRole = 'user' | 'assistant' | 'system';

/** 消息状态（和 schema.sql 里的 CHECK 约束一一对应） */
export type MessageStatus = 'streaming' | 'complete' | 'partial' | 'error';

/** 会话 */
export interface Conversation {
  id: string;
  userId: string;
  title: string;
  /** 滚动摘要，null 表示还没压缩过 */
  summary: string | null;
  /** 摘要已覆盖到第几条消息 */
  summaryUptoSeq: number;
  /** 会话内消息计数器 */
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
}

/** 消息 */
export interface Message {
  id: string;
  conversationId: string;
  /** 会话内序号，从 1 开始 */
  seq: number;
  role: MessageRole;
  status: MessageStatus;
  content: string;
  /** 幂等键，仅用户消息有 */
  clientMsgId: string | null;
  model: string | null;
  /** token 用量等，结构自由 */
  usage: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 长期记忆 */
export type MemoryKind = 'fact' | 'preference' | 'event';

export interface Memory {
  id: string;
  userId: string;
  conversationId: string | null;
  kind: MemoryKind;
  content: string;
  createdAt: string;
  /** 语义相似度（仅检索结果里有，范围 0~1，越大越相似） */
  similarity?: number;
}
