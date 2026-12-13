/**
 * ============================================================================
 * 错误处理层：统一错误类型 + 错误码
 * ============================================================================
 *
 * 为什么需要这个？
 *   如果每个路由自己 `throw new Error('xxx')`，最终前端只会收到 500，
 *   也分不清是「用户没权限」「消息重复」还是「模型挂了」。
 *
 *   统一成一个 AppError，带上：
 *     - code：机器可读的错误码（前端可以 switch）
 *     - status：HTTP 状态码
 *     - message：给人看的文案
 *
 * 阅读提示：
 *   等价于前端的 `class ApiError extends Error { code, status }`，
 *   然后用一个全局的「顶层 try/catch」把错误序列化成统一 JSON。
 */

export type ErrorCode =
  | 'BAD_REQUEST' // 参数不合法
  | 'NOT_FOUND' // 资源不存在
  | 'CONFLICT' // 冲突（比如重复消息）
  | 'RATE_LIMITED' // 触发限流
  | 'MODEL_ERROR' // 模型调用失败
  | 'INTERNAL'; // 兜底

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  /** 附加信息，会一起返回给前端，便于排查 */
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, status?: number, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status ?? DEFAULT_STATUS[code];
    this.details = details;
  }
}

/** 每种错误码对应的默认 HTTP 状态码 */
const DEFAULT_STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  MODEL_ERROR: 502,
  INTERNAL: 500,
};

/** 常用错误构造器，让调用处读起来更短 */
export const errors = {
  badRequest: (msg: string, details?: unknown) =>
    new AppError('BAD_REQUEST', msg, 400, details),
  notFound: (msg = '资源不存在') => new AppError('NOT_FOUND', msg, 404),
  conflict: (msg: string) => new AppError('CONFLICT', msg, 409),
  modelError: (msg: string, details?: unknown) =>
    new AppError('MODEL_ERROR', msg, 502, details),
  internal: (msg = '服务内部错误', details?: unknown) =>
    new AppError('INTERNAL', msg, 500, details),
};
