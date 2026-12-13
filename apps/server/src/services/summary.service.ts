/**
 * ============================================================================
 * 中期记忆：会话摘要压缩（滚动摘要）
 * ============================================================================
 *
 * 解决什么问题？
 *   短期记忆（原文全读）受 token 预算限制。聊到 30 轮以后，
 *   buildContext 只能截取最近几条，更早的内容被永久丢弃 ——
 *   模型对前半段对话完全失忆。
 *
 *   中期记忆就是：把「老的原文」压缩成一段摘要，永久保留。
 *   之后 buildContext 只需带「摘要 + 最近原文」，模型仍能掌握全程。
 *
 * 与另外两层的关系：
 *   短期（messages 原文）  ←  最近 K 条，逐字保留
 *   中期（summary 摘要）   ←  更早的内容，压缩成几百字
 *   长期（memories 向量）  ←  跨会话的稳定事实
 *
 * 触发方式：每轮生成结束后异步调用，未达阈值时一条查询就返回，开销极小。
 * 执行策略：一次只压缩「除了最近 KEEP_RECENT 条以外」的消息，
 *           并和已有摘要合并，实现滚动更新。
 *
 * 阅读提示：
 *   可以理解为聊天记录列表的「折叠」：老的折起来变成一句话，新的还展开着。
 */

import { createLogger } from '../lib/logger.js';
import { collectText } from '../llm/index.js';
import { getConversation, updateSummary } from '../repositories/conversation.repo.js';
import { listMessages } from '../repositories/message.repo.js';
import type { Message } from '../repositories/types.js';

const log = createLogger('summary');

/**
 * 未摘要的原文消息超过这个数量才触发压缩。
 * 太小 → 频繁调模型，浪费；
 * 太大 → 摘要滞后，上下文容易超出预算。
 * 12 条 ≈ 6 轮对话，配合 KEEP_RECENT=8 比较平衡。
 */
const TRIGGER_THRESHOLD = 12;

/** 最近这么多条原文始终保留，不参与压缩（保证模型能逐字看到最新对话） */
const KEEP_RECENT = 8;

/** 送进摘要模型的字符上限，防止极端长对话撑爆模型窗口 */
const MAX_INPUT_CHARS = 12_000;

const SUMMARY_PROMPT = `你是一个对话摘要器。请把下面的历史对话压缩成一段简洁的摘要。

要求：
- 必须保留：用户的目标与诉求、已达成的结论、关键事实与数字、未完成的事项
- 必须丢弃：寒暄、重复表述、模型的冗余解释和铺垫
- 用第三人称陈述（"用户…"），控制在 300 字以内
- 直接输出摘要正文，不要任何前言、标题或解释

【已有摘要】（若为"无"，说明这是第一次压缩）
{{PREVIOUS}}

【需要压缩的新对话】
{{DIALOGUE}}

【更新后的摘要】`;

/** 把消息数组拼成纯文本对话 */
function renderDialogue(messages: Message[]): string {
  return messages
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`)
    .join('\n\n');
}

export interface CompressResult {
  compressed: boolean;
  /** 本次压缩覆盖到第几条消息（seq） */
  coveredUntil?: number;
  /** 压缩了多少条消息 */
  messageCount?: number;
}

/**
 * 检查并按需压缩某个会话。
 *
 * @returns 是否真的执行了压缩
 */
export async function compressIfNeeded(conversationId: string): Promise<CompressResult> {
  const conv = await getConversation(conversationId);
  if (!conv) return { compressed: false };

  // 只取「摘要尚未覆盖」的那部分消息
  const all = await listMessages(conversationId, conv.summaryUptoSeq);
  const usable = all.filter(
    (m) =>
      (m.role === 'user' || m.role === 'assistant') &&
      (m.status === 'complete' || m.status === 'partial') &&
      m.content.trim().length > 0,
  );

  if (usable.length <= TRIGGER_THRESHOLD) {
    log.debug('未达压缩阈值', { count: usable.length, threshold: TRIGGER_THRESHOLD });
    return { compressed: false };
  }

  // 保留最近 KEEP_RECENT 条原文，其余参与压缩
  const toCompress = usable.slice(0, usable.length - KEEP_RECENT);
  const last = toCompress[toCompress.length - 1];
  if (!last) return { compressed: false };

  let dialogue = renderDialogue(toCompress);
  if (dialogue.length > MAX_INPUT_CHARS) {
    // 超长时保留靠后的部分（越新的信息越重要）
    dialogue = '…（更早的内容已省略）\n\n' + dialogue.slice(-MAX_INPUT_CHARS);
  }

  const prompt = SUMMARY_PROMPT.replace(
    '{{PREVIOUS}}',
    conv.summary ?? '（无，这是第一次压缩）',
  ).replace('{{DIALOGUE}}', dialogue);

  log.info('开始压缩摘要', {
    conversationId,
    messages: toCompress.length,
    uptoSeq: last.seq,
  });

  const raw = await collectText(
    [
      { role: 'system', content: '你是一个精确的摘要器，只输出摘要正文。' },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.3 },
  );

  const summary = raw.trim();
  if (!summary) {
    log.warn('摘要为空，跳过写入', { conversationId });
    return { compressed: false };
  }

  await updateSummary(conversationId, summary, last.seq);

  log.info('摘要已更新', {
    conversationId,
    chars: summary.length,
    coveredUntilSeq: last.seq,
  });

  return { compressed: true, coveredUntil: last.seq, messageCount: toCompress.length };
}

/**
 * 后台触发版：不 await，失败只记日志。
 * 生成回复的路径上调用它，不应该让摘要任务影响用户等待时间。
 */
export function compressIfNeededAsync(conversationId: string): void {
  void compressIfNeeded(conversationId).catch((err) => {
    log.warn('摘要压缩失败（不影响对话）', { message: (err as Error).message });
  });
}
