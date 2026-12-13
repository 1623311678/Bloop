/**
 * ============================================================================
 * token 估算工具
 * ============================================================================
 *
 * 为什么需要「估算」而不是精确计数？
 *   精确计数要用对应模型自己的 tokenizer（qwen 的、deepseek 的各不相同），
 *   引入体积巨大的词表不划算。
 *
 *   实际工程里，估算误差 10~20% 完全可接受 —— 因为我们留了安全边际，
 *   且超预算的后果只是「模型上下文截断」，不是崩溃。
 *
 * 估算规则（经验值）：
 *   - 中文/日文/韩文：1 个字 ≈ 1 token
 *   - 英文/数字/符号：4 个字符 ≈ 1 token
 */

/** 判断是否是 CJK 字符（中日韩统一表意文字 + 假名 + 谚文） */
const CJK_REGEX = /[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/;

export function estimateTokens(text: string): number {
  if (!text) return 0;

  let cjk = 0;
  let other = 0;
  // 用 for...of 遍历是按「码点」而不是 UTF-16 单元，中文/emoji 都算 1 个
  for (const ch of text) {
    if (CJK_REGEX.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk + other / 4);
}

/** 估算一组消息的总 token（每条消息额外加一点点角色开销） */
export function estimateMessagesTokens(messages: { content: string }[]): number {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0);
}
