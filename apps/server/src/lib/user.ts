/**
 * ============================================================================
 * 用户身份解析
 * ============================================================================
 *
 * 当前是「单用户本地」模式：所有请求都视为同一个本地用户。
 *
 * 为什么还要单独抽一个函数？
 *   因为「以后接 SSO」这个需求几乎一定会来。
 *   到时候只需要在这里从 header/JWT 解析出真实用户，业务代码零改动。
 */

import type { FastifyRequest } from 'fastify';

/** 本地模式的固定用户 ID（和 schema.sql 里的默认值保持一致） */
export const LOCAL_USER_ID = 'local-user';

export function resolveUserId(_req: FastifyRequest): string {
  // TODO(多用户)：改造成从 Authorization header 解析 JWT
  //   const token = req.headers.authorization?.replace('Bearer ', '');
  //   const payload = verifyJwt(token);
  //   return payload.sub;
  return LOCAL_USER_ID;
}
