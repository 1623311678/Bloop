/**
 * ============================================================================
 * useChat：对话状态机（前端核心）
 * ============================================================================
 *
 * ★ 这是前端最重要的文件，所有「刷新保留 / 流式 / 中断」逻辑都在这里。 ★
 *
 * 【三段式生命周期】
 *
 *   1. sendMessage
 *      乐观插入用户消息 + 空白助手气泡 → POST 落库 → 拿到真实 messageId
 *      → 打开 SSE 订阅
 *
 *   2. subscribe（SSE）
 *      - snapshot 事件：用服务端给的全量文本【覆盖】本地内容
 *        （这是刷新后不会文字重复的关键）
 *      - delta 事件：追加
 *      - done 事件：更新最终状态并断开
 *
 *   3. 刷新恢复
 *      从 URL 读会话 ID → GET 会话详情拿到全部消息
 *      → 如果发现 inFlightMessageId（还在生成），自动重新订阅 SSE 续流
 *
 * 阅读提示：
 *   `EventSource` 是浏览器内置的 SSE 客户端，只能发 GET。
 *   所以后端才把「发消息」和「订阅流」拆成两个接口。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type Conversation, type Message, type ToolInvocation } from '../api/client';

/** SSE 事件（和后端 GenEvent 一一对应） */
type StreamEvent =
  | { type: 'snapshot'; text: string; toolCalls: ToolInvocation[] }
  | { type: 'delta'; text: string }
  | { type: 'tool'; call: ToolInvocation }
  | { type: 'done'; status: Message['status']; usage?: Record<string, unknown>; error?: string };

export interface UseChatState {
  conversations: Conversation[];
  currentId: string | null;
  messages: Message[];
  /** 正在生成中的助手消息 ID，null 表示空闲 */
  streamingId: string | null;
  /** 首屏/切会话加载中 */
  loading: boolean;
  /** 全局错误提示 */
  error: string | null;
}

export function useChat() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /** 当前打开的 SSE 连接。同一时刻只允许一个。 */
  const esRef = useRef<EventSource | null>(null);

  /** 关掉当前 SSE 连接（幂等） */
  const closeStream = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
  }, []);

  /**
   * currentId 的 ref 版本。
   * 为什么需要？`reloadMessages` 会被 SSE 的 onerror 回调调用，
   * 而那个闭包可能在多次渲染之后才触发；用 ref 保证它永远读到最新会话 ID。
   */
  const currentIdRef = useRef<string | null>(null);
  useEffect(() => {
    currentIdRef.current = currentId;
  }, [currentId]);

  /** 只重新拉消息（不改当前会话），用于 SSE 异常后的兜底 */
  const reloadMessages = useCallback(async () => {
    const id = currentIdRef.current;
    if (!id) return;
    try {
      const data = await api.getConversation(id);
      setMessages(data.messages);
    } catch {
      /* 静默失败：下一次操作会再次触发 */
    }
  }, []);

  /**
   * 订阅某条助手消息的生成流。
   *
   * 注意 snapshot/delta 的语义区别（重复强调，这是最容易写错的地方）：
   *   snapshot → 覆盖本地内容
   *   delta    → 追加
   */
  const subscribe = useCallback(
    (messageId: string) => {
      closeStream();

      const es = new EventSource(`/api/messages/${messageId}/stream`);
      esRef.current = es;
      setStreamingId(messageId);

      const finish = () => {
        es.close();
        if (esRef.current === es) esRef.current = null;
        setStreamingId((cur) => (cur === messageId ? null : cur));
      };

      es.onmessage = (e: MessageEvent<string>) => {
        let ev: StreamEvent;
        try {
          ev = JSON.parse(e.data);
        } catch {
          return;
        }

        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === messageId);
          if (idx === -1) return prev;
          const cur = prev[idx]!;
          const next = prev.slice();

          if (ev.type === 'snapshot') {
            // 覆盖，不是追加
            next[idx] = {
              ...cur,
              content: ev.text,
              toolCalls: ev.toolCalls ?? [],
              status: 'streaming',
            };
          } else if (ev.type === 'delta') {
            next[idx] = { ...cur, content: cur.content + ev.text, status: 'streaming' };
          } else if (ev.type === 'tool') {
            // 按 id upsert：同一次调用会发 running 和 ok/error 两条，只更新不新增
            const list = cur.toolCalls ?? [];
            const at = list.findIndex((t) => t.id === ev.call.id);
            const toolCalls =
              at === -1
                ? [...list, ev.call]
                : list.map((t, i) => (i === at ? ev.call : t));
            next[idx] = { ...cur, toolCalls, status: 'streaming' };
          } else if (ev.type === 'done') {
            next[idx] = {
              ...cur,
              status: ev.status,
              error: ev.error ?? null,
              usage: ev.usage ?? cur.usage,
            };
          }
          return next;
        });

        if (ev.type === 'done') finish();
      };

      // SSE 异常断开（后端重启/网络抖动）：不自动重连，
      // 而是重新拉一次会话详情，让「服务端真实状态」说话。
      es.onerror = () => {
        finish();
        void reloadMessages();
      };
    },
    [closeStream, reloadMessages],
  );



  /** 切换/加载会话。刷新页面后恢复状态就靠它。 */
  const openConversation = useCallback(
    async (id: string) => {
      closeStream();
      setLoading(true);
      setError(null);
      try {
        const data = await api.getConversation(id);
        setMessages(data.messages);
        setCurrentId(id);
        setConversations((prev) => {
          // 把该会话挪到最前面（最近活跃）
          const rest = prev.filter((c) => c.id !== id);
          return [data.conversation, ...rest];
        });

        // ★ 刷新恢复的关键：如果后端说还有消息在生成，自动续流 ★
        if (data.inFlightMessageId) {
          subscribe(data.inFlightMessageId);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载会话失败');
      } finally {
        setLoading(false);
      }
    },
    [closeStream, subscribe],
  );

  // ---- 初始化：读 URL 里的会话 ID，或打开最近一个会话 ----
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const { items } = await api.listConversations();
        if (cancelled) return;

        if (items.length === 0) {
          // 首次使用：自动建一个会话
          const { conversation } = await api.createConversation();
          if (cancelled) return;
          setConversations([conversation]);
          setCurrentId(conversation.id);
          setMessages([]);
          setLoading(false);
          return;
        }

        setConversations(items);

        // 优先恢复 URL 里指定的会话（刷新后保持在同一会话）
        const fromUrl = new URLSearchParams(window.location.search).get('c');
        const target = items.find((c) => c.id === fromUrl) ?? items[0]!;
        await openConversation(target.id);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : '初始化失败，请确认后端已启动');
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // openConversation 内部依赖是稳定的；初始化只跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 组件卸载时关掉 SSE，避免连接泄漏
  useEffect(() => closeStream, [closeStream]);

  /**
   * 发送消息。
   *
   * 乐观 UI：先在本地插入两个气泡（用户消息 + 空白助手消息），
   * 让用户立刻看到反馈；POST 返回后再用真实数据替换。
   */
  const sendMessage = useCallback(
    async (content: string) => {
      const text = content.trim();
      if (!text || !currentId || streamingId) return;

      setError(null);

      // 前端生成的幂等键：双击/重试不会产生两条消息
      const clientMsgId = crypto.randomUUID();

      const optimisticUser: Message = {
        id: `tmp-user-${clientMsgId}`,
        conversationId: currentId,
        seq: -1,
        role: 'user',
        status: 'complete',
        content: text,
        clientMsgId,
        model: null,
        usage: null,
        toolCalls: [],
        error: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const optimisticAssistant: Message = {
        ...optimisticUser,
        id: `tmp-assistant-${clientMsgId}`,
        role: 'assistant',
        content: '',
        status: 'streaming',
      };

      setMessages((prev) => [...prev, optimisticUser, optimisticAssistant]);

      try {
        const res = await api.sendMessage(currentId, text, clientMsgId);

        // 用服务端真实数据替换临时气泡
        setMessages((prev) => {
          const rest = prev.filter(
            (m) => m.id !== optimisticUser.id && m.id !== optimisticAssistant.id,
          );
          return [...rest, res.userMessage, res.assistantMessage];
        });

        // 同步会话列表（标题可能被自动生成）
        setConversations((prev) =>
          prev.map((c) =>
            c.id === currentId ? { ...c, updatedAt: new Date().toISOString() } : c,
          ),
        );

        subscribe(res.assistantMessage.id);
      } catch (err) {
        // 请求失败：移除乐观气泡，提示错误
        setMessages((prev) =>
          prev.filter((m) => m.id !== optimisticUser.id && m.id !== optimisticAssistant.id),
        );
        setError(err instanceof ApiError ? err.message : '发送失败');
      }
    },
    [currentId, streamingId, subscribe],
  );

  /** 用户点「停止」 */
  const stopGeneration = useCallback(async () => {
    const id = streamingId;
    if (!id) return;
    try {
      await api.abortMessage(id);
      // 后端会广播 done(partial)，SSE 收到后自动收尾；
      // 如果 SSE 已经断了，这里补一次刷新
      if (!esRef.current) void reloadMessages();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '停止失败');
    }
  }, [streamingId, reloadMessages]);

  /** 重新生成某条助手回复 */
  const regenerate = useCallback(
    async (assistantMessageId: string, query: string) => {
      if (streamingId) return;
      try {
        // 先本地清空，给用户即时反馈
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMessageId ? { ...m, content: '', status: 'streaming' } : m,
          ),
        );
        await api.regenerate(assistantMessageId, query);
        subscribe(assistantMessageId);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '重新生成失败');
      }
    },
    [streamingId, subscribe],
  );

  /** 新建会话 */
  const newConversation = useCallback(async () => {
    closeStream();

    // 已经有一条空会话（lastSeq === 0）时直接切过去，
    // 避免每点一次「新对话」都往库里塞一条空壳
    const blank = conversations.find((c) => c.lastSeq === 0);
    if (blank) {
      setCurrentId(blank.id);
      setMessages([]);
      setStreamingId(null);
      return;
    }

    try {
      const { conversation } = await api.createConversation();
      setConversations((prev) => [conversation, ...prev]);
      setCurrentId(conversation.id);
      setMessages([]);
      setStreamingId(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '新建会话失败');
    }
  }, [closeStream, conversations]);

  /** 删除会话 */
  const removeConversation = useCallback(
    async (id: string) => {
      try {
        await api.deleteConversation(id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (id === currentId) {
          closeStream();
          const rest = conversations.filter((c) => c.id !== id);
          if (rest[0]) await openConversation(rest[0].id);
          else {
            setCurrentId(null);
            setMessages([]);
          }
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '删除会话失败');
      }
    },
    [currentId, conversations, closeStream, openConversation],
  );

  // ---- URL 同步：刷新后停留在同一个会话 ----
  useEffect(() => {
    if (!currentId) return;
    const url = new URL(window.location.href);
    url.searchParams.set('c', currentId);
    // replaceState 而不是 pushState：不产生额外历史记录，后退键才符合直觉
    window.history.replaceState(null, '', url.toString());
  }, [currentId]);

  return {
    // 状态
    conversations,
    currentId,
    messages,
    streamingId,
    loading,
    error,
    // 操作
    sendMessage,
    stopGeneration,
    regenerate,
    newConversation,
    openConversation,
    removeConversation,
    clearError: () => setError(null),
  };
}
