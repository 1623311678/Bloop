/**
 * ============================================================================
 * 输入区
 * ============================================================================
 *
 * 交互约定（和主流产品一致）：
 *   - Enter 发送，Shift + Enter 换行
 *   - 生成中：发送按钮变成「停止」
 *   - 生成中允许继续输入（草稿不丢），但不允许发送
 *   - 输入框随内容高度自适应，超过一定高度后内部滚动
 */

import { useEffect, useRef, useState } from 'react';

interface Props {
  /** 是否正在生成 */
  streaming: boolean;
  disabled: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  /** 当前会话切换时清空草稿（可选行为，这里保留草稿） */
  placeholder?: string;
}

export function Composer({ streaming, disabled, onSend, onStop, placeholder }: Props) {
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /** 随内容自动调整高度，最大 220px */
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const submit = () => {
    const value = text.trim();
    if (!value || streaming || disabled) return;
    onSend(value);
    setText('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 中文输入法组合态下按 Enter 不应该发送
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="composer">
      <div className="composer__box">
        <textarea
          ref={textareaRef}
          className="composer__input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder ?? '输入消息…'}
          rows={1}
          disabled={disabled}
        />
        {streaming ? (
          <button type="button" className="btn btn--stop" onClick={onStop}>
            停止
          </button>
        ) : (
          <button
            type="button"
            className="btn btn--send"
            onClick={submit}
            disabled={!text.trim() || disabled}
          >
            发送
          </button>
        )}
      </div>
      <div className="composer__hint">
        {streaming ? (
          '模型正在输出，可继续输入下一条'
        ) : (
          <>
            <span className="hint-kbd">Enter 发送 · Shift+Enter 换行 · </span>
            内容由本地模型生成，可能有误
          </>
        )}
      </div>
    </div>
  );
}
