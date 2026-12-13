/**
 * ============================================================================
 * 上下文预算管理
 * ============================================================================
 *
 * 这是「记忆怎么处理」的短期层：每轮请求到底该把哪些历史送给模型。
 *
 * 为什么不能全量塞进去？
 *   1. 成本：token 越多越贵（即使是本地模型，也越慢）
 *   2. 效果：长上下文里早期信息会被稀释，模型反而抓不住重点
 *   3. 硬限制：模型有上下文窗口，超了直接截断或者报错
 *
 * 策略（从优先到次要）：
 *   1. 滚动摘要（summary）—— 把很久以前的对话压缩成一段话，始终带上
 *   2. 原文窗口   —— 摘要覆盖之后的最近消息，从新往旧装，直到填满预算
 *   3. 系统提示   —— 固定的角色设定和当前记忆，始终保留
 *
 * 阅读提示：
 *   可以理解为「消息列表的分页 + 折叠」：老的折叠成摘要，新的展开显示。
 */

import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { estimateMessagesTokens } from '../lib/tokens.js';
import { getConversation } from '../repositories/conversation.repo.js';
import { listMessages } from '../repositories/message.repo.js';
import type { ChatMsg } from '../llm/types.js';

const log = createLogger('context');

export interface BuildContextResult {
  /** 最终送给模型的消息数组（已包含 system 提示与摘要） */
  messages: ChatMsg[];
  /** 估算的 token 数 */
  usedTokens: number;
  /** 是否因为超预算丢弃了部分历史 */
  truncated: boolean;
}

/**
 * 构建一次对话请求的上下文。
 *
 * @param conversationId 会话 ID
 * @param systemPrompt   固定的系统提示（角色设定 + 长期记忆注入）
 */
export async function buildContext(
  conversationId: string,
  systemPrompt: string,
): Promise<BuildContextResult> {
  const conv = await getConversation(conversationId);
  if (!conv) throw new Error(`会话不存在: ${conversationId}`);

  // 只取摘要还没覆盖到的原文消息，且排除失败/正在生成的消息
  const all = await listMessages(conversationId, conv.summaryUptoSeq);
  const usable = all.filter(
    (m) =>
      (m.role === 'user' || m.role === 'assistant') &&
      (m.status === 'complete' || m.status === 'partial') &&
      m.content.trim().length > 0,
  );

  const budget = config.CONTEXT_TOKEN_BUDGET;

  // 系统提示 + 摘要固定占用一部分预算
  const fixedParts: ChatMsg[] = [{ role: 'system', content: systemPrompt }];
  if (conv.summary) {
    fixedParts.push({
      role: 'system',
      content: `【此前对话的摘要】\n${conv.summary}`,
    });
  }
  const fixedTokens = estimateMessagesTokens(fixedParts);

  // 剩余预算给原文；至少保留 30% 预算，避免系统提示太长导致完全没历史
  const historyBudget = Math.max(budget - fixedTokens, Math.floor(budget * 0.3));

  // 从【新】往【旧】累加，保证最近的消息一定在
  const picked: ChatMsg[] = [];
  let used = 0;
  let truncated = false;

  for (let i = usable.length - 1; i >= 0; i--) {
    const m = usable[i];
    if (!m) continue;
    const cost = estimateMessagesTokens([m]);
    if (used + cost > historyBudget) {
      truncated = true;
      break;
    }
    picked.push({ role: m.role, content: m.content });
    used += cost;
  }
  // 上面是倒序压入的，翻转回正常时间顺序
  picked.reverse();

  const messages = [...fixedParts, ...picked];
  const usedTokens = fixedTokens + used;

  log.debug('上下文已构建', {
    conversationId,
    total: usable.length,
    picked: picked.length,
    usedTokens,
    budget,
    truncated,
  });

  return { messages, usedTokens, truncated };
}
