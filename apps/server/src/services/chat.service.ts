/**
 * ============================================================================
 * 对话核心服务：生成任务的「生命周期管理」
 * ============================================================================
 *
 * ★ 这是整个项目最核心的文件，也是「刷新页面不丢对话」的实现所在。 ★
 *
 * 【核心思想】把「生成任务」和「HTTP 连接」解耦
 *
 *   错误做法：
 *     用户发消息 → HTTP 响应流式返回 → 连接断开 = 生成终止
 *     后果：用户刷新页面，生成白跑，已生成的内容全丢。
 *
 *   正确做法：
 *     用户发消息 → 服务端起一个生成任务（和连接无关）→ 边生成边落库
 *                 ↓
 *                 HTTP SSE 只是「订阅」这个任务的输出
 *     后果：连接断了任务继续跑；刷新后重新订阅，先补发已落库部分，再续接实时增量。
 *
 * 【状态存放】
 *   当前用进程内 Map。单实例部署完全够用。
 *   如果要上多实例（>1 个服务端进程），把这个 Map 换成 Redis：
 *     - buffer 存 Redis String，订阅用 Redis Pub/Sub
 *   代码结构不需要变，只改这一个文件。
 *
 * 阅读提示（给前端同学）：
 *   可以理解为「一个全局的订阅中心」：
 *     - `createTurn` 相当于 dispatch 一个 action 并启动一个后台任务
 *     - `subscribe` 相当于 useSelector 订阅，返回退订函数
 *     - `abortGeneration` 相当于 cancel
 */

import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { errors } from '../lib/errors.js';
import { withTransaction } from '../db/pool.js';
import { getLLM } from '../llm/index.js';
import type { ChatMsg, TokenUsage, ToolCall } from '../llm/types.js';
import {
  appendMessageTx,
  findByClientMsgId,
  findInFlight,
  getMessage,
  listMessages,
  updateMessage,
} from '../repositories/message.repo.js';
import { updateTitle } from '../repositories/conversation.repo.js';
import type { Message, ToolInvocation } from '../repositories/types.js';
import { buildContext } from './context.service.js';
import { buildSystemPrompt, extractAndSaveMemories } from './memory.service.js';
import { compressIfNeededAsync } from './summary.service.js';
import { executeTool, getToolSpecs } from '../tools/index.js';

const log = createLogger('chat');

/** 落库节流间隔：生成过程中至少每 500ms 把已生成内容写一次库 */
const FLUSH_INTERVAL_MS = 500;

/**
 * Agent 循环的最大轮数。
 *
 * 一轮 = 模型说一次话（可能带工具调用）+ 我们把工具结果回灌。
 * 设上限的原因：模型可能陷入「调工具 → 看到结果 → 再调同一个工具」的死循环，
 * 没有上限就是无限的 token 账单（本地模型则是无限转风扇）。
 * 4 轮足够覆盖「查时间 → 算数 → 作答」这种两三步的任务。
 */
const MAX_TOOL_STEPS = 4;

/**
 * 送给前端的事件（和 routes 层的 SSE 字段一一对应）。
 *
 * 为什么区分 snapshot 和 delta？
 *   订阅瞬间要先把「已经生成的部分」一次性补给前端。
 *   如果这步用 delta，前端会把「已生成内容」当新内容【追加】到它本地已有的内容上，
 *   刷新页面时就会出现文字重复（库里 20 字 + 回放 25 字 = 45 字）。
 *   所以回放统一用 snapshot —— 前端语义是【覆盖】。
 */
export type GenEvent =
  /**
   * 回放：订阅瞬间把「已经生成的内容 + 已经发生的工具调用」一次性补给前端。
   * 语义是【覆盖】，不是追加（刷新后文字不会重复的关键）。
   */
  | { type: 'snapshot'; text: string; toolCalls: ToolInvocation[] }
  | { type: 'delta'; text: string }
  /** 工具调用状态变化：一次调用会发 running（开始）和 ok/error（结束）两条 */
  | { type: 'tool'; call: ToolInvocation }
  | { type: 'done'; status: 'complete' | 'partial' | 'error'; usage?: TokenUsage; error?: string };

/** 一个正在进行的生成任务的全部状态 */
interface GenerationState {
  messageId: string;
  conversationId: string;
  userId: string;
  /** 最新的用户输入，用于召回长期记忆 */
  query: string;
  /** 已生成的完整文本（内存中的权威版本） */
  buffer: string;
  /** 本轮生成里发生过的工具调用（实时事件的权威版本） */
  toolCalls: ToolInvocation[];
  status: 'streaming' | 'complete' | 'partial' | 'error';
  usage?: TokenUsage;
  error?: string;
  abortController: AbortController;
  /** 当前挂在这个任务上的所有订阅者（每个浏览器标签页一个） */
  subscribers: Set<(ev: GenEvent) => void>;
  startedAt: number;
}

/** messageId -> 任务状态 */
const activeGenerations = new Map<string, GenerationState>();
/** conversationId -> messageId（同一会话同时只允许一个生成任务） */
const conversationLock = new Map<string, string>();

/** 把事件广播给所有订阅者。单个订阅者抛错不能影响其他订阅者。 */
function broadcast(state: GenerationState, ev: GenEvent): void {
  for (const cb of state.subscribers) {
    try {
      cb(ev);
    } catch (err) {
      log.warn('订阅者回调异常，已忽略', { message: (err as Error).message });
    }
  }
}

/** 多轮生成要累加用量，否则工具调用那几轮的 token 就白花了 */
function mergeUsage(a?: TokenUsage, b?: TokenUsage): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
  };
}

/** 当前模型名，写入消息表方便对比 */
function currentModelName(): string {
  return config.LLM_PROVIDER === 'ollama'
    ? config.OLLAMA_CHAT_MODEL
    : config.OPENAI_CHAT_MODEL ?? 'unknown';
}

// ---------------------------------------------------------------------------
// 对外 API
// ---------------------------------------------------------------------------

export interface CreateTurnResult {
  userMessage: Message;
  assistantMessage: Message;
  /** true = 这是一次重复提交，返回的是历史结果，没有重新调模型 */
  replay: boolean;
}

/**
 * 创建一轮对话：写入用户消息 + 创建助手占位 + 启动生成任务。
 *
 * @param input.regenerate 为 true 时跳过幂等检查，强制重新生成
 */
export async function createTurn(input: {
  conversationId: string;
  userId: string;
  content: string;
  clientMsgId: string;
  regenerate?: boolean;
}): Promise<CreateTurnResult> {
  const { conversationId, userId, content, clientMsgId } = input;

  // ---- 1. 幂等：同一条消息重复提交，直接返回历史结果 ----
  if (!input.regenerate) {
    const existing = await findByClientMsgId(conversationId, clientMsgId);
    if (existing) {
      const after = await listMessages(conversationId, existing.seq);
      const assistant = after.find((m) => m.role === 'assistant');
      if (assistant) {
        log.info('命中幂等，返回历史结果', { clientMsgId });
        return { userMessage: existing, assistantMessage: assistant, replay: true };
      }
    }
  }

  // ---- 2. 同一会话不允许并发生成 ----
  if (conversationLock.has(conversationId)) {
    throw errors.conflict('该会话正在生成回复，请等待完成或先点击停止');
  }

  // ---- 3. 事务写入用户消息 + 助手占位消息 ----
  const { userMessage, assistantMessage } = await withTransaction(async (client) => {
    const u = await appendMessageTx(client, {
      conversationId,
      role: 'user',
      content,
      status: 'complete',
      clientMsgId,
    });
    // 助手消息先以空内容 + streaming 状态占位，
    // 这样刷新页面时前端能立刻看到「那条消息正在生成」。
    const a = await appendMessageTx(client, {
      conversationId,
      role: 'assistant',
      content: '',
      status: 'streaming',
      model: currentModelName(),
    });
    return { userMessage: u, assistantMessage: a };
  });

  // ---- 4. 第一条用户消息自动生成标题 ----
  if (userMessage.seq === 1) {
    const title = content.trim().replace(/\s+/g, ' ').slice(0, 20) || '新对话';
    await updateTitle(conversationId, title);
  }

  // ---- 5. 启动生成任务（不等待它完成） ----
  startGeneration({
    messageId: assistantMessage.id,
    conversationId,
    userId,
    query: content,
  });

  return { userMessage, assistantMessage, replay: false };
}

/**
 * 订阅某条助手消息的生成过程。
 *
 * 三种情况都要正确处理，这是「刷新恢复」的关键：
 *   A. 任务还在内存里 → 回放已生成部分，然后挂上实时流
 *   B. 任务已结束、消息已落库 → 直接把完整内容吐一次就结束
 *   C. 库里是 streaming 但内存没有 → 进程重启导致的残留，标记失败
 *
 * @returns 取消订阅的函数
 */
export async function subscribe(
  messageId: string,
  onEvent: (ev: GenEvent) => void,
): Promise<() => void> {
  // --- 情况 A：还在内存里 ---
  const state = activeGenerations.get(messageId);
  if (state) {
    if (state.buffer || state.toolCalls.length > 0) {
      // 用 snapshot 语义：前端覆盖本地内容，避免刷新后文字重复
      onEvent({ type: 'snapshot', text: state.buffer, toolCalls: state.toolCalls });
    }
    if (state.status !== 'streaming') {
      onEvent({
        type: 'done',
        status: state.status as 'complete' | 'partial' | 'error',
        usage: state.usage,
        error: state.error,
      });
      return () => {};
    }
    state.subscribers.add(onEvent);
    return () => {
      state.subscribers.delete(onEvent);
    };
  }

  // --- 情况 B / C：看数据库 ---
  const msg = await getMessage(messageId);
  if (!msg) throw errors.notFound('消息不存在');

  if (msg.status === 'streaming') {
    // 内存里没有、库里却是 streaming → 生成进程已经不在了
    const reason = '生成进程已终止（服务可能重启过），请重新发送';
    await updateMessage(messageId, { status: 'error', error: reason });
    onEvent({ type: 'done', status: 'error', error: reason });
    return () => {};
  }

  if (msg.content || msg.toolCalls.length > 0) {
    onEvent({ type: 'snapshot', text: msg.content, toolCalls: msg.toolCalls });
  }
  onEvent({
    type: 'done',
    status: msg.status as 'complete' | 'partial' | 'error',
    usage: (msg.usage as TokenUsage | null) ?? undefined,
    error: msg.error ?? undefined,
  });
  return () => {};
}

/** 用户点击「停止」：中断模型流，保留已生成部分 */
export async function abortGeneration(messageId: string): Promise<boolean> {
  const state = activeGenerations.get(messageId);
  if (!state) return false;
  log.info('用户中断生成', { messageId });
  state.abortController.abort();
  return true;
}

/** 查询某会话当前是否有在生成的助手消息（路由层用来返回 409 之类） */
export function getActiveMessageId(conversationId: string): string | null {
  return conversationLock.get(conversationId) ?? null;
}

/**
 * 重新生成：把某条用户消息之后的助手回复作废并重跑。
 * 简化实现：直接在原助手消息上重新生成（保留 seq，前端体验更连贯）。
 */
export async function regenerate(input: {
  conversationId: string;
  userId: string;
  assistantMessageId: string;
  query: string;
}): Promise<void> {
  if (conversationLock.has(input.conversationId)) {
    throw errors.conflict('该会话正在生成回复');
  }
  await updateMessage(input.assistantMessageId, {
    content: '',
    status: 'streaming',
    error: null,
  });
  startGeneration({
    messageId: input.assistantMessageId,
    conversationId: input.conversationId,
    userId: input.userId,
    query: input.query,
  });
}

// ---------------------------------------------------------------------------
// 内部：生成主循环
// ---------------------------------------------------------------------------

function startGeneration(input: {
  messageId: string;
  conversationId: string;
  userId: string;
  query: string;
}): void {
  const state: GenerationState = {
    ...input,
    buffer: '',
    toolCalls: [],
    status: 'streaming',
    abortController: new AbortController(),
    subscribers: new Set(),
    startedAt: Date.now(),
  };

  activeGenerations.set(input.messageId, state);
  conversationLock.set(input.conversationId, input.messageId);

  // 故意不 await，让路由立刻返回，前端可以马上来订阅
  void runGeneration(state);
}

async function runGeneration(state: GenerationState): Promise<void> {
  const trace = createLogger('gen').with({ msgId: state.messageId.slice(0, 8) });
  let lastFlush = Date.now();

  /** 节流落库：把内存 buffer 写进数据库 */
  const flush = async (force = false) => {
    if (!force && Date.now() - lastFlush < FLUSH_INTERVAL_MS) return;
    lastFlush = Date.now();
    await updateMessage(state.messageId, { content: state.buffer });
  };

  try {
    // 组装上下文：系统提示（含长期记忆）+ 历史 + 预算裁剪
    const systemPrompt = await buildSystemPrompt(state.userId, state.query);
    const ctx = await buildContext(state.conversationId, systemPrompt);
    trace.info('开始生成', { usedTokens: ctx.usedTokens, truncated: ctx.truncated });

    const provider = getLLM();
    /** 工具清单：每轮请求都带上，模型才知道自己能干什么 */
    const tools = getToolSpecs();
    /** 这一轮对话维护的消息数组，会随着工具执行不断变长 */
    let messages: ChatMsg[] = ctx.messages;

    // ---- Agent 循环：模型要工具就执行，把结果回灌，再问一遍 ----
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      const calls: ToolCall[] = [];
      let roundText = '';

      for await (const ev of provider.streamChat({
        messages,
        tools,
        signal: state.abortController.signal,
      })) {
        if (ev.type === 'delta') {
          roundText += ev.text;
          state.buffer += ev.text;
          broadcast(state, { type: 'delta', text: ev.text });
          await flush(); // 内部自带节流判断
        } else if (ev.type === 'tool_call') {
          calls.push({
            id: `call_${state.messageId.slice(0, 8)}_${step}_${calls.length}`,
            name: ev.name,
            args: ev.args,
          });
        } else if (ev.type === 'done') {
          state.usage = mergeUsage(state.usage, ev.usage);
        }
      }

      // 用户点了停止，或者模型这轮没想用工具 → 收工
      if (state.abortController.signal.aborted || calls.length === 0) break;

      // 最后一轮还想要工具：明确告诉模型「没有下一轮了」，逼它基于现有信息作答
      if (step === MAX_TOOL_STEPS - 1) {
        const note = '\n\n（已达到工具调用轮数上限，以上为当前能给出的结论。）';
        trace.warn('达到工具调用上限', { steps: step + 1, calls: calls.length });
        state.buffer += note;
        broadcast(state, { type: 'delta', text: note });
        break;
      }

      // ---- 逐个执行工具，把结果回灌给模型 ----
      const toolMessages: ChatMsg[] = [];
      for (const call of calls) {
        if (state.abortController.signal.aborted) break;

        const invocation: ToolInvocation = {
          id: call.id!,
          name: call.name,
          args: call.args,
          status: 'running',
        };
        state.toolCalls.push(invocation);
        broadcast(state, { type: 'tool', call: invocation });

        trace.info('调用工具', { name: call.name, args: call.args });
        const result = await executeTool(call.name, call.args);

        // 原地改这条记录：前端按 id upsert，不会多出一个卡片
        invocation.status = result.ok ? 'ok' : 'error';
        invocation.output = result.output;
        invocation.ms = result.ms;
        if (!result.ok) invocation.error = result.output;

        broadcast(state, { type: 'tool', call: { ...invocation } });

        toolMessages.push({
          role: 'tool',
          content: result.output,
          toolName: call.name,
          toolCallId: call.id,
        });
      }

      // 工具记录立刻落库：刷新页面也能看到「它调过什么、结果是什么」
      await updateMessage(state.messageId, {
        content: state.buffer,
        toolCalls: state.toolCalls,
      });

      // 关键一步：把「模型的调用意图 + 工具结果」接进上下文，再问模型一次
      messages = [
        ...messages,
        { role: 'assistant', content: roundText, toolCalls: calls },
        ...toolMessages,
      ];
    }

    const aborted = state.abortController.signal.aborted;
    const finalStatus = aborted ? 'partial' : 'complete';

    // 强制落库最终结果
    await updateMessage(state.messageId, {
      content: state.buffer,
      status: finalStatus,
      usage: state.usage ?? null,
      toolCalls: state.toolCalls,
    });

    state.status = finalStatus;
    trace.info('生成结束', {
      status: finalStatus,
      chars: state.buffer.length,
      ms: Date.now() - state.startedAt,
      usage: state.usage,
    });

    broadcast(state, { type: 'done', status: finalStatus, usage: state.usage });

    // 异步抽取长期记忆：故意不 await，失败也绝不影响本次对话
    if (state.buffer.trim().length > 0) {
      void extractAndSaveMemories({
        userId: state.userId,
        conversationId: state.conversationId,
        userContent: state.query,
        assistantContent: state.buffer,
      });

      // 异步检查中期摘要：未达阈值时只有一次查询开销，达到才会调模型压缩
      compressIfNeededAsync(state.conversationId);
    }
  } catch (err) {
    const aborted = state.abortController.signal.aborted;
    const status = aborted ? 'partial' : 'error';
    const message = aborted ? undefined : (err as Error).message;

    trace.error('生成失败', { aborted, message });

    // 失败也要把已生成的部分留住，不要整条消息丢掉
    await updateMessage(state.messageId, {
      content: state.buffer,
      status,
      error: message ?? null,
      usage: state.usage ?? null,
    });

    state.status = status;
    state.error = message;
    broadcast(state, { type: 'done', status, usage: state.usage, error: message });
  } finally {
    // 无论成败都要释放锁，否则这个会话将永久无法再发消息
    state.subscribers.clear();
    activeGenerations.delete(state.messageId);
    conversationLock.delete(state.conversationId);
  }
}

/**
 * 服务启动时的「收尸」：
 * 上次进程异常退出时，可能有消息永远停在 streaming 状态。
 * 这里把它们标记为 error，避免前端一直转圈。
 */
export async function recoverStaleGenerations(): Promise<void> {
  const { failStaleStreaming } = await import('../repositories/message.repo.js');
  const count = await failStaleStreaming();
  if (count > 0) {
    log.warn('清理了滞留的生成中消息', { count });
  }
}

/** 供路由层查询：某会话是否有在跑的任务 */
export async function findInFlightMessage(conversationId: string): Promise<Message | null> {
  return findInFlight(conversationId);
}
