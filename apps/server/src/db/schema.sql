/**
 * ============================================================================
 * 数据库表结构（schema）
 * ============================================================================
 *
 * 设计原则：
 *   1. 所有「会话内顺序」相关问题都用 `seq`（整数序号）解决，不用时间戳排序。
 *      原因：并发写入、多端同时发消息时，时间戳会撞甚至乱序，seq 永远可靠。
 *   2. 消息用一张表 + `role` + `status` 区分，不为 tool_call 单独建表。
 *      理由：Agent 的消息类型会持续增加，单表扩展最省事。
 *   3. 幂等：`client_msg_id` 唯一索引兜住「用户双击发送 / 网络重试」。
 *   4. 长期记忆单独一张表，带向量列，用 pgvector 做语义检索。
 *
 * 执行方式：`npm run db:migrate`（脚本会读取本文件并执行）
 * ============================================================================
 */

-- pgvector 扩展：提供 vector 类型和相似度检索能力
CREATE EXTENSION IF NOT EXISTS vector;

-- gen_random_uuid() 需要这个扩展（PG13+ 内置了 pgcrypto 的部分函数，保险起见还是启用）
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 会话表
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS conversations (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- 用户标识。当前是「单用户本地」模式，固定写 'local-user'；
  -- 以后接 SSO 时这里存真实用户 ID，结构不用改。
  user_id       TEXT        NOT NULL DEFAULT 'local-user',

  title         TEXT        NOT NULL DEFAULT '新对话',

  -- 滚动摘要：当历史消息超出 token 预算时，早期内容被压缩成这一段文字
  summary       TEXT,

  -- 摘要已经覆盖到第几条消息（seq）。小于等于这个 seq 的消息不再原文送给模型。
  summary_upto_seq INTEGER NOT NULL DEFAULT 0,

  -- 会话内消息序号计数器。每次插入消息时 +1 并返回，保证 seq 连续且并发安全。
  last_seq      INTEGER     NOT NULL DEFAULT 0,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 按用户查会话列表时走这个索引
CREATE INDEX IF NOT EXISTS idx_conversations_user
  ON conversations (user_id, updated_at DESC);

-- ---------------------------------------------------------------------------
-- 消息表
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,

  -- 会话内顺序号，从 1 开始递增
  seq             INTEGER     NOT NULL,

  -- 'user' | 'assistant' | 'system'
  role            TEXT        NOT NULL CHECK (role IN ('user', 'assistant', 'system')),

  /**
   * 消息状态：
   *   streaming —— 正在生成中（刷新页面后靠这个字段判断要不要续流）
   *   complete  —— 生成完整结束
   *   partial   —— 用户主动中断，保留了已生成部分
   *   error     —— 生成失败
   */
  status          TEXT        NOT NULL DEFAULT 'complete'
                  CHECK (status IN ('streaming', 'complete', 'partial', 'error')),

  content         TEXT        NOT NULL DEFAULT '',

  /**
   * 幂等键：前端为每条用户消息生成一个随机 ID。
   * 同一个 client_msg_id 重复提交（双击/重试）只会写入一次。
   */
  client_msg_id   TEXT,

  -- 冗余存模型名，方便对比不同模型的回复质量
  model           TEXT,

  -- token 用量 / 耗时等元信息，结构随需求变，所以用 JSONB 而不是拆列
  usage           JSONB,

  /**
   * 本轮生成里发生过的工具调用（数组，按发生顺序）：
   *   [{ id, name, args, status: 'ok'|'error', output, error, ms }]
   *
   * 为什么不单开一张 tool_calls 表：
   *   工具调用永远跟着「那一条助手消息」走，没有跨消息的独立查询需求；
   *   塞进 JSONB 一次读出来，既不破坏「单表 + seq」的顺序模型，
   *   也省掉一次 JOIN。将来真要做「某工具被调用多少次」的统计时再拆表。
   */
  tool_calls      JSONB       NOT NULL DEFAULT '[]',

  -- 生成失败时的错误信息
  error           TEXT,

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- 同一会话内 seq 唯一
  UNIQUE (conversation_id, seq),

  -- 同一会话内 client_msg_id 唯一（NULL 不参与唯一性判断，所以 assistant 消息不受影响）
  UNIQUE (conversation_id, client_msg_id)
);

-- 拉取某个会话的全部消息时走这个索引
CREATE INDEX IF NOT EXISTS idx_messages_conversation_seq
  ON messages (conversation_id, seq);

-- 增量迁移：给已经存在的库补上工具调用列（幂等，可重复执行）
ALTER TABLE messages ADD COLUMN IF NOT EXISTS tool_calls JSONB NOT NULL DEFAULT '[]';

-- ---------------------------------------------------------------------------
-- 长期记忆表
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS memories (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- 记忆按用户维度隔离（不是按会话），这样跨会话也能记住你
  user_id         TEXT        NOT NULL DEFAULT 'local-user',

  -- 记忆来源会话，方便回溯
  conversation_id UUID,

  /**
   * 记忆类型，参考业界做法（Mem0 / Letta 的分层）：
   *   fact       —— 客观事实（"用户在做 Gulu 项目"）
   *   preference —— 偏好（"喜欢简单直接的方案"）
   *   event      —— 发生过的事（"上周三讨论了巡检脚本"）
   */
  kind            TEXT        NOT NULL DEFAULT 'fact'
                  CHECK (kind IN ('fact', 'preference', 'event')),

  content         TEXT        NOT NULL,

  -- 语义向量。bge-m3 输出 1024 维；如果换模型维度不同，需要同步改这里和写入代码。
  embedding       vector(1024),

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- 去重：同一条记忆被反复抽取时，用内容哈希做唯一约束
  content_hash    TEXT
);

-- 同一用户下，相同内容的记忆只存一条
CREATE UNIQUE INDEX IF NOT EXISTS uq_memories_user_hash
  ON memories (user_id, content_hash);

-- HNSW 近似最近邻索引：让「语义相似度检索」在几万条记忆时也能毫秒级返回。
-- vector_cosine_ops = 用余弦距离，适配 embedding 模型（向量已归一化时等价于点积）。
CREATE INDEX IF NOT EXISTS idx_memories_embedding
  ON memories USING hnsw (embedding vector_cosine_ops);
