/**
 * ============================================================================
 * 工具注册表
 * ============================================================================
 *
 * 加一个新工具时，只需要在 TOOLS 数组里加一行 —— 模型那边自动看到它，
 * 不需要改 provider、不需要改 prompt、不需要改前端。
 *
 * 这是 Function Call 相比「往 prompt 里塞约定格式」最大的工程收益：
 * 工具是可枚举、可校验、可单独测试的一等公民。
 */

import type { ToolSpec } from '../llm/types.js';
import { calculator } from './calculator.js';
import { getCurrentTime } from './get-current-time.js';
import { searchGithubRepos } from './search-github-repos.js';
import type { Tool, ToolExecution } from './types.js';

const TOOLS: Tool[] = [getCurrentTime, calculator, searchGithubRepos];

const registry = new Map(TOOLS.map((tool) => [tool.spec.name, tool]));

/** 送给模型的工具清单（每轮生成都会随请求一起发过去） */
export function getToolSpecs(): ToolSpec[] {
  return TOOLS.map((tool) => tool.spec);
}

/**
 * 工具输出的硬上限。
 * 一个不设上限的工具（比如以后接的搜索）能一次吐出几十万字符，
 * 直接把上下文窗口撑爆 —— 这是 Agent 最常见的线上事故之一。
 */
const MAX_OUTPUT_CHARS = 4000;

/**
 * 执行一个工具。
 *
 * 注意这里【永远不抛错】：失败也会包装成一个字符串返回。
 * 因为失败信息本身就是要回灌给模型的「观察结果」（Observation），
 * 模型看到「时区非法」会自己换个参数重试 —— 这就是 Agent 的自愈能力。
 */
export async function executeTool(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
  const startedAt = Date.now();
  const tool = registry.get(name);

  if (!tool) {
    return {
      ok: false,
      output: `未知工具：${name}。当前可用工具：${[...registry.keys()].join('、')}`,
      ms: 0,
    };
  }

  try {
    const raw = await tool.execute(args ?? {});
    const output =
      raw.length > MAX_OUTPUT_CHARS
        ? `${raw.slice(0, MAX_OUTPUT_CHARS)}…（结果过长，已截断）`
        : raw;
    return { ok: true, output, ms: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      output: `工具执行失败：${(err as Error).message}`,
      ms: Date.now() - startedAt,
    };
  }
}
