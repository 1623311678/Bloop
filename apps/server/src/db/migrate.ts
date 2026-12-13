/**
 * ============================================================================
 * 数据库迁移脚本
 * ============================================================================
 *
 * 做什么？
 *   读取同目录的 schema.sql，整段执行。
 *   因为 schema.sql 里全部用了 `CREATE ... IF NOT EXISTS`，
 *   所以可以重复执行，不会报错，也不需要维护「已执行到第几版」的迁移记录表。
 *
 * 这是有意为之的简化：
 *   真正接入生产环境的复杂演进时应该换成正式的迁移工具（如 node-pg-migrate / Prisma Migrate），
 *   但本地项目用一个幂等的 schema.sql 已经够用，且零学习成本。
 *
 * 执行：`npm run db:migrate`（或根目录 `npm run db:migrate`）
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, closePool } from './pool.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('migrate');

async function main(): Promise<void> {
  // ESM 里没有 __dirname，用 fileURLToPath 换算当前文件所在目录
  const here = dirname(fileURLToPath(import.meta.url));
  const schemaPath = join(here, 'schema.sql');

  log.info('读取 schema', { path: schemaPath });
  const sql = await readFile(schemaPath, 'utf8');

  log.info('执行建表语句…');
  // 整段 SQL 一次性执行；pg 客户端支持多语句
  await pool.query(sql);

  // 建完表做个健康检查，确认关键表和扩展都在
  const { rows: tables } = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name IN ('conversations', 'messages', 'memories')
     ORDER BY table_name`,
  );
  const { rows: ext } = await pool.query<{ extname: string }>(
    `SELECT extname FROM pg_extension WHERE extname = 'vector'`,
  );

  log.info('迁移完成', {
    tables: tables.map((t) => t.table_name),
    pgvector: ext.length > 0 ? '已启用' : '未启用',
  });

  if (tables.length !== 3) {
    log.error('表数量不符合预期，请检查 schema.sql');
    process.exitCode = 1;
  }
  if (ext.length === 0) {
    log.error('pgvector 扩展未启用，请确认使用的是 pgvector 镜像');
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    log.error('迁移失败', { message: (err as Error).message });
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
