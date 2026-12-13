/**
 * ============================================================================
 * 日志层：零依赖的极简结构化日志
 * ============================================================================
 *
 * 为什么不用 pino / winston？
 *   Fastify 自带 pino，但业务层（service/repository）拿不到它，
 *   要么全局单例，要么每层注入，都别扭。
 *   本地项目更务实的做法：一个只依赖 console 的 logger，
 *   带时间戳 + 级别 + 模块前缀，出问题时 grep 得动。
 *
 * 关键设计：
 *   - 每条日志带上 `traceId`（请求级），方便把一次请求的所有日志串起来
 *   - 开发环境下彩色/可读，生产环境输出 JSON 方便采集
 *
 * 阅读提示：
 *   等价于前端的 `console.log` 封装，只是支持分级和上下文。
 */

import { isDev } from '../config.js';

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

// 开发环境看 debug，生产环境只看 info 以上，减少噪音
const MIN_LEVEL: Level = isDev ? 'debug' : 'info';

/** ANSI 颜色，让终端里一眼分清级别 */
const COLOR: Record<Level, string> = {
  debug: '\x1b[90m', // 灰
  info: '\x1b[36m', // 青
  warn: '\x1b[33m', // 黄
  error: '\x1b[31m', // 红
};
const RESET = '\x1b[0m';

/** 一次日志调用可以携带的上下文（键值对） */
type Context = Record<string, unknown>;

function format(level: Level, module: string, msg: string, ctx?: Context): string {
  const time = new Date().toISOString();

  if (!isDev) {
    // 生产环境：一行 JSON，方便被日志采集系统解析
    return JSON.stringify({ time, level, module, msg, ...ctx });
  }

  // 开发环境：人类可读
  const ctxStr = ctx && Object.keys(ctx).length ? ' ' + JSON.stringify(ctx) : '';
  return `${COLOR[level]}${time.slice(11, 23)} ${level.toUpperCase().padEnd(5)} [${module}] ${msg}${ctxStr}${RESET}`;
}

/**
 * 创建一个带模块名的 logger。
 * 用法：const log = createLogger('chat'); log.info('开始生成', { conversationId });
 */
export function createLogger(module: string) {
  const emit = (level: Level, msg: string, ctx?: Context) => {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[MIN_LEVEL]) return;
    const line = format(level, module, msg, ctx);
    // warn/error 走 stderr，info/debug 走 stdout，方便分开重定向
    if (level === 'warn' || level === 'error') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  };

  return {
    debug: (msg: string, ctx?: Context) => emit('debug', msg, ctx),
    info: (msg: string, ctx?: Context) => emit('info', msg, ctx),
    warn: (msg: string, ctx?: Context) => emit('warn', msg, ctx),
    error: (msg: string, ctx?: Context) => emit('error', msg, ctx),
    /** 派生子 logger，自动带上额外固定上下文（比如整个请求的 traceId） */
    with: (extra: Context) => {
      const wrap = (level: Level) => (msg: string, ctx?: Context) =>
        emit(level, msg, { ...extra, ...ctx });
      return {
        debug: wrap('debug'),
        info: wrap('info'),
        warn: wrap('warn'),
        error: wrap('error'),
      };
    },
  };
}
