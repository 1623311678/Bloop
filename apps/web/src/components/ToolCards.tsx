/**
 * ============================================================================
 * 工具调用卡片
 * ============================================================================
 *
 * 一条助手消息可能连着调好几个工具，所以这里是「一列卡片」而不是一张。
 *
 * 三个状态必须一眼可辨：
 *   running —— 正在执行（呼吸光点 + 计时文案）
 *   ok      —— 成功（青色）
 *   error   —— 失败（红色，错误信息会原样展示，因为它是回灌给模型的原话）
 *
 * 默认折叠输出，避免一个工具把整屏聊天记录撑开。
 */

import type { ToolInvocation } from '../api/client';

/** 工具名 → 给人看的名字。新增工具时在这里补一条中文名 */
const TOOL_LABELS: Record<string, string> = {
  get_current_time: '获取当前时间',
  calculator: '计算器',
  search_github_repos: '搜索 GitHub 仓库',
};

/** 把参数压成一行给人看，例如 expression: "1+1" */
function formatArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0) return '（无参数）';
  return entries
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('  ·  ');
}

/** 输出来自工具，可能是 JSON；能解析就美化，不能就原样 */
function formatOutput(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function ToolCards({ calls }: { calls: ToolInvocation[] }) {
  if (calls.length === 0) return null;

  return (
    <div className="tools">
      {calls.map((call) => (
        <div className={`tool tool--${call.status}`} key={call.id}>
          <div className="tool__head">
            <span className="tool__dot" aria-hidden="true" />
            <span className="tool__name">{TOOL_LABELS[call.name] ?? call.name}</span>
            <code className="tool__id">{call.name}</code>
            <span className="tool__ms">
              {call.status === 'running' ? '执行中…' : `${call.ms ?? 0} ms`}
            </span>
          </div>

          <div className="tool__args">{formatArgs(call.args)}</div>

          {call.output && (
            <details className="tool__detail" open={call.status === 'error'}>
              <summary>{call.status === 'error' ? '错误' : '结果'}</summary>
              <pre className="tool__out">{formatOutput(call.output)}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}
