/**
 * ============================================================================
 * 主题切换按钮（浅色 / 深色）
 * ============================================================================
 *
 * 为什么不用 CSS 的 prefers-color-scheme：
 *   系统主题是「全局」的，用户白天用着浅色系统，不代表希望这个应用也是浅色。
 *   所以改成手动切换，用户自己说了算，默认浅色。
 *
 * 主题如何生效：
 *   - 真正的色值全在 index.css 的 :root 与 [data-theme='dark'] 里；
 *   - 本组件只做一件事：把当前主题写到 <html data-theme="..."> 上；
 *   - 选择同时存进 localStorage，下次打开保持住。
 *
 * 首屏防闪：
 *   index.html 的 <head> 里有一段内联脚本，会在 React 挂载前先把 data-theme
 *   写对，避免「先渲染浅色再跳深色」的白屏闪烁。
 */

import { useEffect, useState } from 'react';

type Theme = 'light' | 'dark';

/** localStorage 的 key，与 index.html 内联脚本保持一致 */
const STORAGE_KEY = 'bloop-theme';

/**
 * 计算初始主题。
 *
 * 优先级：localStorage 里的用户选择 > <html data-theme>（内联脚本已写好）> 浅色。
 * 直接读 DOM 而不是 props，是为了让「刷新后首屏」与 React 状态完全一致。
 */
function readInitialTheme(): Theme {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return document.documentElement.getAttribute('data-theme') === 'dark'
    ? 'dark'
    : 'light';
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);

  /** 状态一变就同步到 DOM 与 localStorage（CSS 只认 data-theme） */
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      aria-label={isDark ? '切换到浅色主题' : '切换到深色主题'}
      title={isDark ? '切换到浅色主题' : '切换到深色主题'}
    >
      {/* 图标随当前主题变化：浅色显示太阳，深色显示月亮 */}
      {isDark ? (
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" fill="currentColor" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" fill="currentColor" />
          <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2" />
            <path d="M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4l-1.6 1.6M7 17l-1.6 1.6" />
          </g>
        </svg>
      )}
      <span>{isDark ? '深色' : '浅色'}</span>
    </button>
  );
}
