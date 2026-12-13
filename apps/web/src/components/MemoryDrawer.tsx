/**
 * ============================================================================
 * 记忆库抽屉
 * ============================================================================
 *
 * 让用户能看到「Agent 记住了我什么」，并且可以删除。
 * 这是「可信 AI」的基本要求：记忆必须可见、可控。
 */

import { useEffect, useState } from 'react';
import { api, type Memory } from '../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
}

const KIND_LABEL: Record<Memory['kind'], string> = {
  fact: '事实',
  preference: '偏好',
  event: '经历',
};

export function MemoryDrawer({ open, onClose }: Props) {
  const [items, setItems] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    api
      .listMemories()
      .then((res) => setItems(res.items))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  return (
    <div className="drawer" role="dialog" aria-label="记忆库">
      <div className="drawer__panel">
        <div className="drawer__head">
          <h2>记忆库</h2>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            ×
          </button>
        </div>
        <p className="drawer__desc">
          这些是模型在历史对话里自动提取的长期记忆，会作为背景注入每一轮对话。
        </p>

        {loading && <p className="drawer__empty">加载中…</p>}
        {!loading && items.length === 0 && (
          <p className="drawer__empty">还没有记忆。多聊几轮后会自动积累。</p>
        )}

        <ul className="memlist">
          {items.map((m) => (
            <li key={m.id} className="memlist__item">
              <span className={`memlist__kind memlist__kind--${m.kind}`}>
                {KIND_LABEL[m.kind]}
              </span>
              <span className="memlist__content">{m.content}</span>
              <button
                type="button"
                className="memlist__del"
                title="忘记这条"
                onClick={async () => {
                  await api.deleteMemory(m.id);
                  setItems((prev) => prev.filter((x) => x.id !== m.id));
                }}
              >
                忘记
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="drawer__backdrop" onClick={onClose} />
    </div>
  );
}
