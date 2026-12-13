/**
 * ============================================================================
 * 左侧会话栏
 * ============================================================================
 *
 * 职责：展示全部会话、新建、切换、删除。
 *
 * 交互细节：
 *   - 按「今天 / 昨天 / 更早」分组，长列表不会糊成一坨
 *   - 单行布局：标题占满剩余宽度，时间贴右侧，比上下两行更省空间
 *   - 当前会话有左侧强调条 + 底色，和「新对话」按钮区分开
 *   - 删除按钮 hover 才浮现（桌面防误触）；触屏下常驻半透明
 *   - 窄屏时整个侧栏变成抽屉（.sidebar--open 控制滑入），选中会话后自动收起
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
  /** 抽屉是否展开（仅在 ≤760px 有意义） */
  open: boolean;
  /** 收起抽屉：选中会话 / 点遮罩 / 点关闭时调用 */
  onClose: () => void;
}

/** 把 ISO 时间显示成人话 */
function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  const diff = Date.now() - t;
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;

  if (diff < min) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / min)} 分钟`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时`;

  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

type Bucket = '今天' | '昨天' | '更早';

/** 固定顺序，空分组直接不渲染 */
const BUCKETS: Bucket[] = ['今天', '昨天', '更早'];

/** 以「本地自然日」为界分组，而不是 24 小时滚动窗口 */
function bucketOf(iso: string): Bucket {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = new Date(iso).getTime();
  if (t >= startOfToday) return '今天';
  if (t >= startOfToday - 86_400_000) return '昨天';
  return '更早';
}

export function Sidebar({
  conversations,
  currentId,
  onSelect,
  onNew,
  onDelete,
  onOpenMemories,
  open,
  onClose,
}: Props) {
  /** 选中会话后先切会话、再收起抽屉（窄屏下省一次手动关闭） */
  const select = (id: string) => {
    onSelect(id);
    onClose();
  };

  // 一条消息都没有的空会话不占列表位置，只保留当前正在看的那条，
  // 否则历史遗留的空壳会把真正的会话挤到看不见的地方
  const visible = conversations.filter((c) => c.lastSeq > 0 || c.id === currentId);

  return (
    <>
      {/* 抽屉遮罩：只在窄屏展开时出现，点击即关闭 */}
      {open && <div className="scrim" onClick={onClose} aria-hidden="true" />}

      <aside className={`sidebar ${open ? 'sidebar--open' : ''}`}>
        <div className="sidebar__top">
          <div className="brand">
            <Logo size={38} />
            <span className="brand__name">Bloop</span>
            <button
              type="button"
              className="sidebar__close"
              onClick={onClose}
              aria-label="收起会话列表"
            >
              ×
            </button>
          </div>
          <button type="button" className="btn sidebar__new" onClick={onNew}>
            <span className="sidebar__new-plus">+</span> 新对话
          </button>
        </div>

        <nav className="sidebar__list">
          {visible.length === 0 && (
            <p className="sidebar__empty">还没有会话</p>
          )}

          {BUCKETS.map((bucket) => {
            const items = visible.filter((c) => bucketOf(c.updatedAt) === bucket);
            if (items.length === 0) return null;

            return (
              <div key={bucket} className="sidebar__group">
                <div className="sidebar__group-label">{bucket}</div>
                {items.map((c) => {
                  const active = c.id === currentId;
                  // lastSeq === 0 说明这条会话一条消息都没有，视觉上弱化
                  const empty = c.lastSeq === 0;
                  return (
                    <div
                      key={c.id}
                      className={`conv ${active ? 'conv--active' : ''} ${empty ? 'conv--empty' : ''}`}
                      onClick={() => select(c.id)}
                      role="button"
                      tabIndex={0}
                      title={c.title}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') select(c.id);
                      }}
                    >
                      <span className="conv__title">{c.title}</span>
                      <span className="conv__time">{empty ? '—' : relativeTime(c.updatedAt)}</span>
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
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="sidebar__bottom">
          <button type="button" className="btn btn--ghost" onClick={onOpenMemories}>
            记忆库
          </button>
          <div className="sidebar__hint">本地 Ollama 驱动</div>
        </div>
      </aside>
    </>
  );
}
