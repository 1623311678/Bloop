/**
 * ============================================================================
 * 记忆服务：长期记忆的「召回」与「写入」
 * ============================================================================
 *
 * 这是上次讨论里「记忆怎么处理」的长期层实现。
 *
 * 两个时机，分开设计（这点很重要）：
 *
 *   写入（Write）
 *     ✗ 不要在对话过程中同步抽取 —— 会拖慢用户等待回复的时间
 *     ✓ 在一轮对话生成结束后，**异步**跑一次抽取任务，失败也不影响对话
 *
 *   召回（Recall）
 *     ✓ 每轮请求前，用用户这句话去向量库找最相关的几条记忆
 *     ✓ 带相似度阈值：召回不相关内容比不召回更糟
 *
 * 阅读提示：
 *   `buildSystemPrompt` 相当于「组装每次请求都要带的全局上下文」，
 *   把召回的记忆拼进 system 提示里。
 */

import { createLogger } from '../lib/logger.js';
import { collectText, getLLM } from '../llm/index.js';
import type { ChatMsg } from '../llm/types.js';
import { saveMemory, searchMemories } from '../repositories/memory.repo.js';
import type { Memory, MemoryKind } from '../repositories/types.js';

const log = createLogger('memory');

/** 基础人设。可以按需调整，这是注入给模型的「第一段话」。 */
const BASE_SYSTEM_PROMPT = `你是一个专业、可靠、表达简洁的中文 AI 助手。
回答原则：
- 直接给出结论，然后再补充必要的解释，不要绕弯子
- 不确定的事情明确说「不确定」，不要编造事实、链接或数据
- 需要分步骤时用有序列表，需要对比时用表格
- 代码用 Markdown 代码块，并标注语言
- 数学表达式直接用纯文本或代码块（如 87459.75），不要使用 LaTeX，前端不渲染 LaTeX
- 用户问「现在几点 / 今天几号」时必须调用 get_current_time，不要复用历史消息里的时间
- 需要精确计算时调用 calculator，不要心算`;

/** 最多召回几条记忆 */
const RECALL_LIMIT = 5;

/**
 * 语义召回：找到和当前问题相关的历史记忆。
 *
 * 任何一步失败都返回空数组，绝不让「记忆功能挂了」导致「对话用不了」。
 */
export async function recallMemories(userId: string, query: string): Promise<Memory[]> {
  if (!query.trim()) return [];
  try {
    const provider = getLLM();
    // 把当前用户输入转成向量（和写入时用的是同一个模型）
    const [embedding] = await provider.embed([query]);
    if (!embedding) return [];

    const memories = await searchMemories({
      userId,
      queryEmbedding: embedding,
      limit: RECALL_LIMIT,
      minSimilarity: 0.35,
    });

    if (memories.length > 0) {
      log.debug('召回记忆', { count: memories.length });
    }
    return memories;
  } catch (err) {
    log.warn('记忆召回失败，跳过（不影响对话）', { message: (err as Error).message });
    return [];
  }
}

/** 把记忆列表格式化成注入 prompt 的一段文本 */
function formatMemories(memories: Memory[]): string {
  if (memories.length === 0) return '';
  const lines = memories.map((m) => {
    const label =
      m.kind === 'preference' ? '偏好' : m.kind === 'event' ? '经历' : '事实';
    return `- [${label}] ${m.content}`;
  });
  return `\n\n【已知关于用户的长期记忆】（供参考，与本次问题无关时请忽略）\n${lines.join('\n')}`;
}

/**
 * 组装本轮的系统提示 = 人设 + 召回的记忆。
 */
export async function buildSystemPrompt(userId: string, query: string): Promise<string> {
  const memories = await recallMemories(userId, query);
  return BASE_SYSTEM_PROMPT + formatMemories(memories);
}

// ---------------------------------------------------------------------------
// 写入：异步抽取
// ---------------------------------------------------------------------------

/** 抽取用的小提示：要求模型输出严格的 JSON，便于解析 */
const EXTRACT_PROMPT = `你是信息抽取器。从下面这轮对话中，提取「值得长期记住」的稳定信息，输出 JSON 数组。

【应该提取】
- fact：用户的身份、职业、项目、技术栈、居住地、环境配置
- preference：用户明确表达的偏好、习惯、禁忌、要求
- event：用户提到的时间安排、已发生或即将发生的事

【不要提取】
- 一次性的任务请求（"帮我写个排序"、"讲个故事"）
- 寒暄和确认（"你好"、"好的"、"谢谢"、"嗯"）
- 纯知识问答的内容（那是模型的输出，不是用户的信息）

【示例】
用户：我是后端工程师，在做电商业务
输出：[{"kind":"fact","content":"用户是后端工程师，负责电商业务"}]

用户：帮我写个快速排序
输出：[]

用户：以后回答尽量简短，别写那么多解释
输出：[{"kind":"preference","content":"用户偏好简短直接的回答，不喜欢长篇解释"}]

用户：下周三我要去杭州出差
输出：[{"kind":"event","content":"用户下周三去杭州出差"}]

【现在抽取】
用户：{{USER}}
助手：{{ASSISTANT}}

只输出 JSON 数组：`;

/** 把流式输出收集成完整字符串（抽取任务用不到流式） */

/** 从模型输出里尽力解析出 JSON 数组 */
function parseMemories(raw: string): { kind: MemoryKind; content: string }[] {
  // 模型有时会包 ```json 代码块，先剥掉
  const cleaned = raw
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();

  // 找到第一个 [ 和最后一个 ]，容忍前后有解释文字
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start < 0 || end < start) return [];

  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (x) =>
          x &&
          typeof x.content === 'string' &&
          x.content.trim().length > 4 &&
          ['fact', 'preference', 'event'].includes(x.kind),
      )
      .map((x) => ({ kind: x.kind as MemoryKind, content: x.content.trim() }));
  } catch {
    return [];
  }
}

/**
 * 一轮对话结束后，异步抽取并保存长期记忆。
 *
 * 调用方不要 await（或 await 也无所谓，它自己会吞掉错误），
 * 目的是「有则更好，没有也不影响主流程」。
 */
export async function extractAndSaveMemories(input: {
  userId: string;
  conversationId: string;
  userContent: string;
  assistantContent: string;
}): Promise<void> {
  // 门槛放低（原来的 8 字过严，会漏掉"我是前端"这类短但关键的信息）
  if (input.userContent.trim().length < 4) return;
  // 用户单方面陈述（助手还没回复）也值得抽取，所以不再要求 assistant 必须有内容

  try {
    const prompt = EXTRACT_PROMPT.replace('{{USER}}', input.userContent).replace(
      '{{ASSISTANT}}',
      input.assistantContent.slice(0, 2000), // 截断，避免抽取任务的上下文过长
    );

    const raw = await collectText([
      { role: 'system', content: '你只输出 JSON，不输出任何其他内容。' },
      { role: 'user', content: prompt },
    ]);

    const items = parseMemories(raw);
    if (items.length === 0) return;

    // 批量向量化后写入；saveMemory 内部用内容哈希去重
    const provider = getLLM();
    const embeddings = await provider.embed(items.map((i) => i.content));

    let saved = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const emb = embeddings[i];
      if (!item || !emb) continue;
      const ok = await saveMemory({
        userId: input.userId,
        conversationId: input.conversationId,
        kind: item.kind,
        content: item.content,
        embedding: emb,
      });
      if (ok) saved += 1;
    }

    if (saved > 0) {
      log.info('已抽取长期记忆', { saved, total: items.length });
    }
  } catch (err) {
    log.warn('记忆抽取失败（不影响对话）', { message: (err as Error).message });
  }
}
