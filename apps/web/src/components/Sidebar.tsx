/**
 * ============================================================================
 * 左侧会话栏
 * ============================================================================
 *
 * 职责：展示全部会话、新建、切换、删除。
 *
 * 交互细节：
 *   - 当前会话高亮
 *   - 删除按钮只在 hover 时出现（避免误触）
 *   - 时间显示相对时间（刚刚 / 5 分钟前 / 昨天）
 */

import type { Conversation } from '../api/client';
import { Logo } from './Logo';

interface Props {
  conversations: Conversation[];
  currentId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onOpenMemories: () => void;
}

/** 把 ISO 时间显示成人话 */
function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  const diff = Date.now() - t;
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;

  if (diff < min) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / min)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return '昨天';

  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function Sidebar({
  conversations,
  currentId,
  onSelect,
  onNew,
  onDelete,
  onOpenMemories,
}: Props) {
  return (
    <aside className="sidebar">
      <div className="sidebar__top">
        <div className="brand">
          <Logo size={40} />
          <span className="brand__name">Bloop</span>
        </div>
        <button type="button" className="btn btn--ghost sidebar__new" onClick={onNew}>
          ＋ 新对话
        </button>
      </div>

      <nav className="sidebar__list">
        {conversations.length === 0 && (
          <p className="sidebar__empty">还没有会话</p>
        )}
        {conversations.map((c) => (
          <div
            key={c.id}
            className={`conv ${c.id === currentId ? 'conv--active' : ''}`}
            onClick={() => onSelect(c.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSelect(c.id);
            }}
          >
            <div className="conv__main">
              <span className="conv__title">{c.title}</span>
              <span className="conv__time">{relativeTime(c.updatedAt)}</span>
            </div>
            <button
              type="button"
              className="conv__del"
              title="删除会话"
              onClick={(e) => {
                // 阻止冒泡，否则会同时触发「切换到该会话」
                e.stopPropagation();
                if (window.confirm(`删除会话「${c.title}」？此操作不可恢复。`)) {
                  onDelete(c.id);
                }
              }}
            >
              ×
            </button>
          </div>
        ))}
      </nav>

      <div className="sidebar__bottom">
        <button type="button" className="btn btn--ghost" onClick={onOpenMemories}>
          记忆库
        </button>
        <div className="sidebar__hint">本地 Ollama 驱动</div>
      </div>
    </aside>
  );
}
