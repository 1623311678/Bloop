/**
 * ============================================================================
 * API 客户端层
 * ============================================================================
 *
 * 前端访问后端的所有请求都收在这里，组件里不直接写 fetch。
 *
 * 好处：
 *   1. 接口一改只改一个地方
 *   2. 统一错误处理（后端返回的 { error: { code, message } } 统一抛成 ApiError）
 *   3. 类型集中在顶部，组件用起来有自动补全
 *
 * 注意：请求路径都是相对路径 `/api/...`，
 * 由 Vite dev server（开发）或 nginx（生产）转发到后端，前端不需要知道后端地址。
 */

// ---------------------------------------------------------------------------
// 类型定义（和后端 repositories/types.ts 保持一致）
// ---------------------------------------------------------------------------

export type Role = 'user' | 'assistant' | 'system';
export type MessageStatus = 'streaming' | 'complete' | 'partial' | 'error';

/** 一次工具调用（和后端 repositories/types.ts 的 ToolInvocation 一致） */
export interface ToolInvocation {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** running 只出现在实时事件里；落库后是 ok / error */
  status: 'running' | 'ok' | 'error';
  output?: string;
  error?: string;
  ms?: number;
}

export interface Message {
  id: string;
  conversationId: string;
  seq: number;
  role: Role;
  status: MessageStatus;
  content: string;
  clientMsgId: string | null;
  model: string | null;
  usage: Record<string, unknown> | null;
  /** 这一轮生成里发生过的工具调用 */
  toolCalls: ToolInvocation[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  userId: string;
  title: string;
  summary: string | null;
  summaryUptoSeq: number;
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface Memory {
  id: string;
  kind: 'fact' | 'preference' | 'event';
  content: string;
  createdAt: string;
  similarity?: number;
}

/** 后端返回的统一错误结构 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// 底层请求封装
// ---------------------------------------------------------------------------

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError('NETWORK', '网络异常，请确认后端服务已启动', 0);
  }

  if (!res.ok) {
    // 尝试解析后端的标准错误结构，解析不了就退化成状态码
    let code = `HTTP_${res.status}`;
    let message = `请求失败（${res.status}）`;
    try {
      const body = await res.json();
      if (body?.error?.code) code = body.error.code;
      if (body?.error?.message) message = body.error.message;
    } catch {
      /* 响应不是 JSON，保持默认文案 */
    }
    throw new ApiError(code, message, res.status);
  }

  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// 具体接口
// ---------------------------------------------------------------------------

export const api = {
  listConversations: () =>
    request<{ items: Conversation[] }>('/api/conversations'),

  createConversation: (title?: string) =>
    request<{ conversation: Conversation }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(title ? { title } : {}),
    }),

  /** 会话详情 + 全部消息。刷新页面就是靠它恢复全部状态。 */
  getConversation: (id: string) =>
    request<{
      conversation: Conversation;
      messages: Message[];
      inFlightMessageId: string | null;
    }>(`/api/conversations/${id}`),

  deleteConversation: (id: string) =>
    request<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),

  /** 发消息：只负责落库+启动生成，立即返回。流式内容走 SSE 订阅。 */
  sendMessage: (
    conversationId: string,
    content: string,
    clientMsgId: string,
    regenerate = false,
  ) =>
    request<{
      userMessage: Message;
      assistantMessage: Message;
      replay: boolean;
    }>(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, clientMsgId, regenerate }),
    }),

  abortMessage: (messageId: string) =>
    request<{ ok: boolean; reason?: string }>(`/api/messages/${messageId}/abort`, {
      method: 'POST',
    }),

  regenerate: (messageId: string, query: string) =>
    request<{ ok: boolean }>(`/api/messages/${messageId}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  listMemories: () => request<{ items: Memory[] }>('/api/memories'),

  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/memories/${id}`, { method: 'DELETE' }),

  health: () => request<{ ok: boolean; ts: string }>('/api/health'),
};
