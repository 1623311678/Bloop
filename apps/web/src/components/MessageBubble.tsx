/**
 * ============================================================================
 * 消息气泡
 * ============================================================================
 *
 * 视觉规则（参考主流 AI 产品）：
 *   - 用户消息：右对齐、浅灰圆角气泡
 *   - 助手消息：左对齐、无气泡、直接排版（阅读长文更舒服）
 *   - 生成中：末尾一个闪烁光标
 *   - 中断/失败：顶部一条状态条，说明发生了什么
 *
 * 状态语义很重要：用户必须能一眼分清
 *   "生成中" / "完整" / "被我中断了" / "出错了"
 */

import type { Message } from '../api/client';
import { Markdown } from './Markdown';

interface Props {
  message: Message;
  /** 这条消息正在生成 */
  streaming: boolean;
  /** 这是本会话最后一条助手消息（只有它能重新生成） */
  canRegenerate: boolean;
  onRegenerate?: () => void;
}

export function MessageBubble({ message, streaming, canRegenerate, onRegenerate }: Props) {
  const isUser = message.role === 'user';

  return (
    <div className={`msg ${isUser ? 'msg--user' : 'msg--assistant'}`}>
      {/* 助手消息的操作栏：模型名 + 操作按钮 */}
      {!isUser && (
        <div className="msg__meta">
          <span className="msg__model">{message.model ?? 'assistant'}</span>
          {!streaming && message.content && (
            <div className="msg__actions">
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(message.content)}
              >
                复制
              </button>
              {canRegenerate && onRegenerate && (
                <button type="button" onClick={onRegenerate}>
                  重新生成
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className={`msg__body ${isUser ? 'msg__body--user' : ''}`}>
        {message.content ? (
          isUser ? <p className="msg__plain">{message.content}</p> : <Markdown text={message.content} />
        ) : streaming ? (
          // 还没吐出第一个字：显示思考中
          <p className="msg__thinking">正在思考…</p>
        ) : (
          <p className="msg__empty">（无内容）</p>
        )}

        {/* 生成中的光标 */}
        {streaming && <span className="cursor" aria-label="生成中" />}
      </div>

      {/* 状态条：中断 / 失败 */}
      {message.status === 'partial' && (
        <div className="msg__status msg__status--warn">已被中断，以上是已生成的部分</div>
      )}
      {message.status === 'error' && (
        <div className="msg__status msg__status--error">
          生成失败{message.error ? `：${message.error}` : ''}
        </div>
      )}
    </div>
  );
}
