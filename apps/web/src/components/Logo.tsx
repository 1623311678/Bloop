/**
 * ============================================================================
 * 品牌 Logo：Bloop 小鲨鱼吉祥物
 * ============================================================================
 *
 * 设计说明：
 *   - Q 版水彩小鲨鱼（透明底 PNG），在亮/暗主题下都清晰。
 *   - 资源放在 public/bloop.png，由 Vite 以 /bloop.png 提供。
 *   - size 控制显示尺寸，侧栏 / 其它位置共用；按比例缩放。
 */

export function Logo({ size = 38 }: { size?: number }) {
  return (
    <img
      src="/bloop.png"
      width={size}
      height={size}
      alt="Bloop"
      draggable={false}
      style={{ display: 'block', flex: 'none', objectFit: 'contain' }}
    />
  );
}
