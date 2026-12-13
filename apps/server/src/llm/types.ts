/**
 * ============================================================================
 * 模型层的「契约」（接口定义）
 * ============================================================================
 *
 * 为什么先定义接口？
 *   上层（chat service）只依赖这个接口，不依赖具体是哪家模型。
 *   今天用本地 Ollama，明天想换成智谱/OpenRouter，只需要新增一个实现文件，
 *   业务代码一行不用改。这是企业级架构里最基本的一条：依赖抽象，不依赖实现。
 *
 * 阅读提示（给前端同学）：
 *   相当于 TypeScript 里定义了一个 `interface LLMProvider`，
 *   然后 Ollama / OpenAI 各自 `implements` 它，调用方只认这个 interface。
 */

export type Role = 'user' | 'assistant' | 'system';

/** 送给模型的一条消息 */
export interface ChatMsg {
  role: Role;
  content: string;
}

/** token 用量，用于成本/性能统计 */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

/**
 * 流式输出的「事件」。
 * 用带 type 字段的联合类型而不是纯字符串，是因为真实场景里还需要
 * 「工具调用」「思考过程」等事件，预留扩展位。
 */
export type StreamEvent =
  /** 增量文本：模型又吐出几个字 */
  | { type: 'delta'; text: string }
  /** 生成结束，附带用量统计 */
  | { type: 'done'; usage?: TokenUsage };

export interface StreamChatParams {
  messages: ChatMsg[];
  /** 中断信号：用户点「停止」时上层会 abort 这个 signal */
  signal?: AbortSignal;
  temperature?: number;
}

/**
 * 模型提供方必须实现的能力。
 *
 * 只有两个方法，因为真实需求就这些：
 *   - streamChat：流式对话（网站核心）
 *   - embed：把文本转成向量（长期记忆的语义检索）
 */
export interface LLMProvider {
  /** 提供方名字，仅用于日志/展示 */
  readonly name: string;

  /**
   * 流式对话。用 AsyncGenerator 而不是回调，是因为调用方可以：
   *   `for await (const ev of provider.streamChat(...)) { ... }`
   * 写法最像同步代码，且天然支持中断（break 即可）。
   */
  streamChat(params: StreamChatParams): AsyncGenerator<StreamEvent, void, void>;

  /** 批量把文本转成向量。返回的数组顺序与入参一致。 */
  embed(texts: string[]): Promise<number[][]>;
}
