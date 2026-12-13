/**
 * ============================================================================
 * 根组件：布局与编排
 * ============================================================================
 *
 * 布局结构：
 *   ┌────────┬──────────────────────┐
 *   │ 会话栏 │  消息区（可滚动）     │
 *   │        │──────────────────────│
 *   │        │  输入区（固定在底部） │
 *   └────────┴──────────────────────┘
 *
 * 这个文件只负责「摆位置 + 把状态串起来」，不写复杂逻辑。
 * 所有对话逻辑都在 hooks/useChat.ts。
 */

import { useEffect, useRef, useState } from 'react';
import { Composer } from './components/Composer';
import { MemoryDrawer } from './components/MemoryDrawer';
import { MessageBubble } from './components/MessageBubble';
import { OceanWaves } from './components/OceanWaves';
import { Sidebar } from './components/Sidebar';
import { ThemeToggle } from './components/ThemeToggle';
import { useChat } from './hooks/useChat';

/** 空会话时展示的快捷问题，降低「不知道问什么」的门槛 */
const SUGGESTIONS = [
  '帮我列一份 ReAct Agent 的工作流程',
  '用一句话解释什么是 SSE，以及它和 WebSocket 的区别',
  '写一个 Python 的快速排序，并说明时间复杂度',
];

export function App() {
  const chat = useChat();
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  /** 窄屏抽屉：桌面端不生效，侧栏本来就常驻 */
  const [navOpen, setNavOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const currentConversation = chat.conversations.find((c) => c.id === chat.currentId);

  /** 本会话最后一条助手消息 ID —— 只有它能「重新生成」 */
  const lastAssistantId = [...chat.messages].reverse().find((m) => m.role === 'assistant')?.id;

  /** 最后一条用户消息内容（重新生成时需要作为 query 召回记忆） */
  const lastUserContent = [...chat.messages].reverse().find((m) => m.role === 'user')?.content ?? '';

  /**
   * 自动滚动到底部。
   *
   * 但只有当用户「本来就在底部附近」时才跟随，
   * 否则用户往上翻历史记录时会被强制拽回最底部，体验很差。
   */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 220;
    if (nearBottom || chat.messages.length <= 2) {
      el.scrollTop = el.scrollHeight;
    }
  }, [chat.messages]);

  return (
    <div className="app">
      <Sidebar
        conversations={chat.conversations}
        currentId={chat.currentId}
        onSelect={(id) => void chat.openConversation(id)}
        onNew={() => void chat.newConversation()}
        onDelete={(id) => void chat.removeConversation(id)}
        onOpenMemories={() => setMemoriesOpen(true)}
        open={navOpen}
        onClose={() => setNavOpen(false)}
      />

      <main className="chat">
        <header className="chat__header">
          {/* 窄屏才出现的汉堡按钮：打开会话抽屉 */}
          <button
            type="button"
            className="nav-toggle"
            onClick={() => setNavOpen(true)}
            aria-label="打开会话列表"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <g stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </g>
            </svg>
          </button>
          <div className="chat__titlewrap">
            <h1 className="chat__title">{currentConversation?.title ?? '新对话'}</h1>
            <span className={`status-dot ${chat.streamingId ? 'status-dot--busy' : ''}`}>
              {chat.streamingId ? '生成中' : '就绪'}
            </span>
          </div>
          <ThemeToggle />
        </header>

        <OceanWaves className="chat-wave" />

        {chat.error && (
          <div className="banner">
            <span>{chat.error}</span>
            <button type="button" onClick={chat.clearError}>
              ×
            </button>
          </div>
        )}

        <div className="chat__scroll" ref={scrollRef}>
          <div className="messages">
            {chat.loading && <p className="loading">加载中…</p>}

            {!chat.loading && chat.messages.length === 0 && (
              <div className="empty">
                <h2>开始一段对话</h2>
                <p className="empty__desc">
                  消息会边生成边保存，刷新页面不会丢失。
                  {chat.streamingId ? '' : ' 也可以试试下面这些：'}
                </p>
                <div className="empty__chips">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="chip"
                      onClick={() => void chat.sendMessage(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <OceanWaves className="empty-wave" />
              </div>
            )}

            {chat.messages.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                streaming={chat.streamingId === m.id}
                canRegenerate={m.id === lastAssistantId}
                onRegenerate={() => void chat.regenerate(m.id, lastUserContent)}
              />
            ))}
          </div>
        </div>

        <Composer
          streaming={Boolean(chat.streamingId)}
          disabled={!chat.currentId}
          onSend={(text) => void chat.sendMessage(text)}
          onStop={() => void chat.stopGeneration()}
        />
      </main>

      <MemoryDrawer open={memoriesOpen} onClose={() => setMemoriesOpen(false)} />
    </div>
  );
}
