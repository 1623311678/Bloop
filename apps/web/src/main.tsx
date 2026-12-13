/**
 * 应用入口。
 * React 19 用 createRoot 挂载，StrictMode 会在开发环境提示潜在问题。
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/index.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('找不到 #root 挂载点');

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
