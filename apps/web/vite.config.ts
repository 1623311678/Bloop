/**
 * Vite 配置
 *
 * 关键点：proxy。
 *   前端代码里统一用相对路径 `/api/xxx` 请求后端，
 *   由 dev server 转发到 8787。这样：
 *   1. 浏览器里没有跨域问题（同源请求）
 *   2. 生产部署时只需让 nginx 做同样的转发，前端代码不用改
 *
 * SSE 特别注意：
 *   Vite 的 proxy 会原样透传流式响应，但要确保 `changeOrigin` 和
 *   不缓冲。实测 Vite 6 的 http-proxy 对 SSE 是透传的，无需额外配置。
 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
});
