/**
 * ============================================================================
 * 工具 1：get_current_time（最经典的「模型不可能自己知道」的信息）
 * ============================================================================
 *
 * 为什么这是第一个该做的工具？
 *   模型不知道现在几点，也不知道今天是几号（训练数据有截止时间）。
 *   这类「确定性事实」是 Function Call 最没有争议的用武之地，
 *   也最适合验证整条链路通不通：协议 → 循环 → 落库 → 前端卡片。
 */

import type { Tool } from './types.js';

export const getCurrentTime: Tool = {
  spec: {
    name: 'get_current_time',
    description:
      '获取此刻准确的日期与时间。当用户问「现在几点」「今天几号」「今天星期几」，或任何需要知道当前时刻才能回答的问题时，必须调用本工具，不要凭记忆猜。',
    parameters: {
      type: 'object',
      properties: {
        timezone: {
          type: 'string',
          description:
            'IANA 时区名，例如 Asia/Shanghai、America/New_York、UTC。不传则使用服务器本地时区',
        },
      },
    },
  },

  async execute(args) {
    // 模型给的参数不可信：可能传错类型、传空串，甚至传个不存在的时区
    const raw = args.timezone;
    const tz =
      typeof raw === 'string' && raw.trim()
        ? raw.trim()
        : Intl.DateTimeFormat().resolvedOptions().timeZone;

    const now = new Date();

    let local: string;
    try {
      local = new Intl.DateTimeFormat('zh-CN', {
        timeZone: tz,
        dateStyle: 'full',
        timeStyle: 'medium',
      }).format(now);
    } catch {
      // 时区非法属于「模型参数错」，把错误原文回灌，模型通常会自己改正重试
      return JSON.stringify({ error: `无效的时区：${tz}` });
    }

    return JSON.stringify({
      timezone: tz,
      /** 例：2026年12月13日星期日 12:03:41 */
      local,
      /** 例：2026-12-13T04:03:41.000Z */
      iso: now.toISOString(),
      unixMs: now.getTime(),
    });
  },
};
