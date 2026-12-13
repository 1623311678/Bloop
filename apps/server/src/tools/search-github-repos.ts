/**
 * ============================================================================
 * 工具 3：search_github_repos（第一个外部 HTTP 工具）
 * ============================================================================
 *
 * 和 calculator 的区别：
 *   1. 有网络 I/O —— 必须设超时，否则一个慢请求能把整轮生成拖死
 *   2. 会限流 —— GitHub 未鉴权 API 有频率限制，要把 403/429 翻译成人话
 *   3. 返回巨大 —— 只挑模型真正需要的字段，别把整个 JSON 塞进上下文
 *
 * 这里不把 URL 暴露给模型：spec 只有 keywords / limit，
 * 接口地址和排序规则写死在 execute 里，避免模型构造任意请求。
 */

import type { Tool } from './types.js';

interface GithubRepo {
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  language: string | null;
  updated_at: string;
}

export const searchGithubRepos: Tool = {
  spec: {
    name: 'search_github_repos',
    description:
      '按关键词搜索 GitHub 开源仓库，返回按 star 数排序的前几个结果。当用户想找某个方向的开源项目、库、框架或参考实现时调用。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词，例如 "react state management"、"fastify sse"',
        },
        limit: {
          type: 'integer',
          description: '返回条数，1-10，默认 5',
        },
      },
      required: ['query'],
    },
  },

  async execute(args) {
    // 模型给的参数不可信：可能空串、超长、传数字
    const query = String(args.query ?? '').trim();
    if (!query) throw new Error('query 不能为空');
    if (query.length > 200) throw new Error('query 过长（最多 200 字符）');

    const rawLimit = Number(args.limit ?? 5);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(10, Math.max(1, Math.trunc(rawLimit)))
      : 5;

    const url =
      'https://api.github.com/search/repositories' +
      `?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${limit}`;

    const res = await fetch(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'bloop-local-agent',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 403 || res.status === 429) {
      throw new Error('GitHub API 触发限流，请稍后再试');
    }
    if (!res.ok) throw new Error(`GitHub API 返回 ${res.status}`);

    const data = (await res.json()) as {
      total_count?: number;
      items?: GithubRepo[];
    };
    const items = Array.isArray(data.items) ? data.items : [];

    return JSON.stringify({
      query,
      total: data.total_count ?? items.length,
      repos: items.map((repo) => ({
        name: repo.full_name,
        url: repo.html_url,
        description: repo.description,
        stars: repo.stargazers_count,
        language: repo.language,
        updatedAt: repo.updated_at,
      })),
    });
  },
};
