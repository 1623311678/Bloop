/**
 * ============================================================================
 * 海浪 / 浪花装饰层
 * ============================================================================
 *
 * 实现方式：
 *   - 三层 .waves__layer 叠在一起，用 CSS mask 贴一张「波浪」SVG 并横向平铺；
 *   - 每层不同的速度 / 方向 / 透明度，滚动起来就有层次感；
 *   - 颜色统一取 var(--accent)，亮暗主题自动适配，不用写死色值。
 *
 * 只做装饰：aria-hidden + pointer-events:none，绝不拦截鼠标事件。
 */

export function OceanWaves({ className = '' }: { className?: string }) {
  return (
    <div className={`waves ${className}`} aria-hidden="true">
      <div className="waves__layer waves__layer--back" />
      <div className="waves__layer waves__layer--mid" />
      <div className="waves__layer waves__layer--front" />
    </div>
  );
}
