# Bloop

一个**企业级**的 Agent 对话网站，本地运行，由 Ollama 驱动，完全离线、零成本、不依赖任何公司内部服务。

## 它解决了什么

大多数「AI 聊天 demo」只做到「能对话」。一旦用户刷新页面、网络抖动、或者模型吐字慢，体验就崩了。这个项目把那些工程问题都处理了：

| 问题 | 这里怎么解决 |
|---|---|
| 刷新页面，正在生成的回复全丢了 | 生成任务与 HTTP 连接解耦，边生成边落库；刷新后自动续流 |
| 断线重连后文字重复 / 丢失 | 订阅时用 `snapshot`（覆盖）语义回放已生成内容，增量用 `delta`（追加） |
| 用户双击发送，产生两条消息 | 前端生成 `clientMsgId`，数据库唯一索引兜住 |
| 重启服务后消息卡在「生成中」 | 启动时扫描并标记滞留的 streaming 消息为 error |
| 历史太长，模型上下文爆炸 | 滚动摘要 + 滑动窗口，按 token 预算裁剪 |
| Agent 记不住你 | bge-m3 向量 + pgvector 语义召回，长期记忆可查可删 |

## 技术栈

```
┌─────────────────────────────────────────────────────────┐
│  前端  React 19 + Vite + TypeScript（纯 CSS，无 UI 库）  │
│        自研 useChat：SSE 订阅 / 乐观 UI / 断线恢复       │
└──────────────────────────┬──────────────────────────────┘
                           │  HTTP + SSE（同源 /api）
┌──────────────────────────▼──────────────────────────────┐
│  后端  Fastify 5 + TypeScript                            │
│        routes → services → repositories（三层分层）       │
└──────────┬───────────────────────────────┬──────────────┘
           │                               │
    ┌──────▼──────┐                 ┌──────▼──────────┐
    │ Ollama      │                 │ PostgreSQL 17   │
    │ qwen2.5:7b  │                 │ + pgvector      │
    │ bge-m3      │                 │ 会话/消息/记忆   │
    └─────────────┘                 └─────────────────┘
```

## 快速开始

**前置条件**：Node ≥ 20、Docker、[Ollama](https://ollama.com) 且已拉起模型。

```bash
# 1. 确认 Ollama 模型就绪
ollama list                      # 应有 qwen2.5:7b 和 bge-m3
# 如果没有：
#   ollama pull qwen2.5:7b
#   ollama pull bge-m3

# 2. 准备环境变量
cp .env.example .env

# 3. 起数据库并建表
npm run db:up
npm run db:migrate

# 4. 安装依赖
npm install

# 5. 分别启动（两个终端）
npm run dev:server               # http://localhost:8787
npm run dev:web                  # http://localhost:5173
```

打开 <http://localhost:5173> 即可。

> **Docker 没启动？** 如果你用 OrbStack，先 `open -a OrbStack` 等图标变绿；用 Docker Desktop 同理。

## 换成任何第三方模型（零代码改动）

后端模型层是「策略模式」。想换成智谱 / 硅基流动 / OpenRouter / DeepSeek，只改 `.env`：

```bash
LLM_PROVIDER=openai-compat
OPENAI_BASE_URL=https://open.bigmodel.cn/api/paas/v4   # 举例：智谱
OPENAI_API_KEY=你的key
OPENAI_CHAT_MODEL=glm-4.5-flash
OPENAI_EMBED_MODEL=embedding-3                         # 智谱的向量模型
```

重启服务即可。代码里没有任何 provider 名字的硬编码。

## 目录结构

```
bloop/
├── docker-compose.yml            # Postgres + pgvector
├── .env.example                  # 所有可配置项都有注释说明
├── apps/
│   ├── server/
│   │   └── src/
│   │       ├── config.ts         # 环境变量集中校验（zod）
│   │       ├── db/
│   │       │   ├── schema.sql    # 表结构（幂等，可重复执行）
│   │       │   ├── pool.ts       # 连接池 + 慢查询日志 + 事务封装
│   │       │   └── migrate.ts    # 迁移脚本
│   │       ├── llm/              # ★ 模型层（可插拔）
│   │       │   ├── types.ts      #   接口契约
│   │       │   ├── ollama.ts     #   本地实现（NDJSON 解析）
│   │       │   ├── openai-compat.ts  # 第三方实现（SSE 解析）
│   │       │   └── index.ts      #   工厂：按配置产出实例
│   │       ├── repositories/     # 数据访问（唯一写 SQL 的地方）
│   │       ├── services/
│   │       │   ├── chat.service.ts    # ★ 生成任务生命周期（核心）
│   │       │   ├── context.service.ts # ★ token 预算与摘要裁剪
│   │       │   └── memory.service.ts  # ★ 长期记忆召回/抽取
│   │       ├── routes/           # HTTP 接口
│   │       ├── lib/              # errors / logger / tokens / user
│   │       ├── app.ts            # 中间件 + 路由装配
│   │       └── index.ts          # 启动入口
│   └── web/
│       └── src/
│           ├── hooks/useChat.ts  # ★ 前端状态机（SSE/乐观更新/恢复）
│           ├── api/client.ts     # 接口封装 + 类型
│           ├── components/       # Sidebar / Composer / MessageBubble / Markdown / MemoryDrawer
│           └── styles/index.css  # 全部样式（CSS 变量，支持暗色）
```

## 关键设计：为什么这样写

### 1. 刷新不丢——「任务与连接解耦」

错误做法是「HTTP 响应流式返回，连接断了生成就停」。正确做法：

```
发消息 → 落库 → 起后台生成任务（和连接无关）→ 边生成边写库
                    ↓
              SSE 只是「订阅」这个任务的输出
```

`chat.service.ts` 里的 `activeGenerations` 就是这个任务注册表；`subscribe()` 支持三种状态（内存中 / 已结束 / 进程重启残留）。

### 2. snapshot vs delta——防重复的关键

订阅时服务端要先补发「已生成的部分」。如果这也算 `delta`，前端会把库里的内容再加一遍，刷新后文字重复。

所以约定：
- `snapshot` → **覆盖**本地内容
- `delta` → 追加

这是 `GenEvent` 类型定义里特意分开的原因。

### 3. 记忆的两层

| 层 | 时机 | 实现 |
|---|---|---|
| 短期上下文 | 每轮请求 | `context.service.ts`：摘要 + 滑动窗口，按 token 预算裁剪 |
| 长期记忆 | 一轮结束后**异步** | `memory.service.ts`：LLM 抽取事实 → bge-m3 向量化 → pgvector 存储；每轮用当前问题召回 Top-K |

抽取失败绝不影响对话（全部 try/catch 兜住）。记忆可在界面上查看并逐条删除。

### 4. 幂等

`messages` 表的 `(conversation_id, client_msg_id)` 唯一索引 + `createTurn` 里的显式检查。用户双击、网络重试都不会产生两条消息，第二次会拿到 `replay: true` 的历史结果。

## 常用命令

```bash
npm run dev:server      # 只启动后端
npm run dev:web         # 只启动前端
npm run db:up           # 起数据库
npm run db:down         # 停数据库（保留数据）
npm run db:reset        # 清空数据重建
npm run db:migrate      # 建表/更新表结构
npm run build           # 生产构建
```

## 已知边界

- **单实例**：生成任务状态存在进程内存。要上多实例，把 `activeGenerations` 换成 Redis（代码已把这块收敛在一个文件里）。
- **单用户**：`lib/user.ts` 固定返回 `local-user`，预留了 JWT 改造点。
- **token 估算**：用经验规则（中文 1 字≈1 token），不引入模型词表，误差 10~20%，已留安全边际。
- **SSE 代理**：生产部署到 nginx 时需 `proxy_buffering off` 和足够大的 `proxy_read_timeout`。
