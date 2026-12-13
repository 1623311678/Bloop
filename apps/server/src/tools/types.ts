/**
 * ============================================================================
 * 工具层的契约
 * ============================================================================
 *
 * 一个「工具」= 自我介绍（spec）+ 真正干活（execute）。
 *
 * 为什么 spec 和实现放在一起？
 *   模型的调用准确率高度依赖 description 的措辞，
 *   把「给模型看的说明书」和「给人看的代码」绑在同一个文件里，
 *   改行为的时候不会忘同步改描述。
 *
 * 约定：execute 失败就 throw，由注册表统一转成「错误结果」回灌给模型。
 */

import type { ToolSpec } from '../llm/types.js';

export interface Tool {
  /** 给模型看的：名字、用途、参数 schema */
  spec: ToolSpec;
  /** 真正执行。返回值会作为 role:'tool' 的消息内容回灌给模型 */
  execute(args: Record<string, unknown>): Promise<string>;
}

/** 一次执行的产物，交给 Agent 循环去广播 + 落库 */
export interface ToolExecution {
  ok: boolean;
  /** 已经是字符串：要么是工具输出，要么是错误信息 */
  output: string;
  /** 耗时，前端卡片上会显示 */
  ms: number;
}
