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

/**
 * 消息角色。
 *
 * 'tool' 是 Agent 循环的关键一环：模型说「我要调用某个工具」，
 * 宿主要真的去执行，然后把结果以 role:'tool' 的身份回灌给模型，
 * 模型才能接着往下推理。少了它，模型就只是个会聊天的文本机。
 */
export type Role = 'user' | 'assistant' | 'system' | 'tool';

/** 送给模型的一条消息 */
export interface ChatMsg {
  role: Role;
  content: string;
  /** role === 'tool'：这是哪个工具的执行结果（Ollama 用它做匹配） */
  toolName?: string;
  /** role === 'tool'：对应哪次调用（OpenAI 协议必需，Ollama 可忽略） */
  toolCallId?: string;
  /** role === 'assistant'：这一轮模型发起了哪些工具调用（回灌时必须带上） */
  toolCalls?: ToolCall[];
}

/**
 * 模型发起的一次工具调用。
 * 注意 arguments 是「模型生成的 JSON」，不保证符合 schema —— 必须自己校验。
 */
export interface ToolCall {
  /** 调用的唯一 ID，OpenAI 用 tool_call_id 回灌时需要，Ollama 只按顺序匹配 */
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

/**
 * 工具的参数描述（JSON Schema 的一个够用子集）。
 * 为什么不直接上完整的 JSON Schema 类型库：手写这两层足够，
 * 少一个依赖，而且读代码的人一眼能看懂模型到底拿到了什么。
 */
export interface ToolParameterSchema {
  type: 'object';
  properties: Record<
    string,
    {
      type: 'string' | 'number' | 'integer' | 'boolean';
      description?: string;
      /** 枚举值，模型只能从里面挑 */
      enum?: string[];
    }
  >;
  required?: string[];
}

/**
 * 一个工具的「自我介绍」。
 * 模型能不能正确调用，90% 取决于 description 写得够不够像人话。
 */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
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
  /** 模型决定调用某个工具（一轮可能来多个） */
  | { type: 'tool_call'; name: string; args: Record<string, unknown> }
  /** 生成结束，附带用量统计 */
  | { type: 'done'; usage?: TokenUsage };

export interface StreamChatParams {
  messages: ChatMsg[];
  /** 中断信号：用户点「停止」时上层会 abort 这个 signal */
  signal?: AbortSignal;
  temperature?: number;
  /**
   * 可用的工具清单。不传 = 纯聊天模式（模型不知道有工具，也就不会调用）。
   */
  tools?: ToolSpec[];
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
