/**
 * ============================================================================
 * 数据库连接池
 * ============================================================================
 *
 * 为什么用「连接池」而不是每次查询新建连接？
 *   建立 TCP + 认证 + SSL 握手一次要几十毫秒。对话场景一秒可能好几次查询，
 *   每次新建连接会直接把延迟拖垮。连接池复用已建立的连接。
 *
 * 阅读提示（给前端同学）：
 *   相当于前端里「复用同一个 axios 实例」，而不是每次请求都 new 一个。
 *   `pool.query()` 返回 Promise，用法和 fetch 很像。
 */

import pg from 'pg';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('db');

/**
 * pg 库默认把 int8/numeric 当成字符串返回（防止精度丢失）。
 * 我们的 seq 是 int4，不受影响；这里显式声明一下，让类型更好推断。
 */
const { Pool } = pg;

export const pool = new Pool({
  connectionString: config.DATABASE_URL,

  // 池里最多同时保持多少个连接。本地单机 10 个足够。
  max: 10,

  // 拿不到连接时最多等多久（毫秒），超时抛错而不是无限挂起
  connectionTimeoutMillis: 5_000,

  // 连接空闲多久后被回收
  idleTimeoutMillis: 30_000,
});

// 池级别的错误通常意味着数据库挂了或网络断了，必须记下来
pool.on('error', (err) => {
  log.error('连接池异常', { message: err.message });
});

/**
 * 带日志的查询封装。
 * 直接调 pool.query 也可以，但包一层能统一记录慢查询，排查性能问题很省事。
 */
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  const start = Date.now();
  try {
    const result = await pool.query<T>(sql, params as any[]);
    const ms = Date.now() - start;
    // 超过 200ms 的查询记为 warn，方便发现没走索引的慢 SQL
    if (ms > 200) {
      log.warn('慢查询', { ms, rows: result.rowCount, sql: sql.trim().slice(0, 120) });
    } else {
      log.debug('查询完成', { ms, rows: result.rowCount });
    }
    return result;
  } catch (err) {
    log.error('查询失败', {
      message: (err as Error).message,
      sql: sql.trim().slice(0, 120),
    });
    throw err;
  }
}

/**
 * 事务封装。
 * 需要「多条 SQL 要么全成功要么全失败」时用（比如：插入用户消息 + 创建助手占位消息）。
 *
 * 用法：
 *   const result = await withTransaction(async (client) => {
 *     await client.query(...);
 *     return something;
 *   });
 */
export async function withTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    // 无论成功失败都必须把连接还回池子，否则池子很快会被耗尽
    client.release();
  }
}

/** 优雅关闭：进程退出前把连接都放掉，避免 PG 侧报错 */
export async function closePool(): Promise<void> {
  await pool.end();
}
