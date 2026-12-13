/**
 * ============================================================================
 * 工具 2：calculator（证明「模型不擅长的计算」交给确定性代码）
 * ============================================================================
 *
 * 为什么不用 eval？
 *   表达式是【模型生成的外部输入】。把它丢进 eval，等于让模型拥有了执行
 *   任意 JS 的能力 —— 一句话就能读环境变量、发请求、删文件。
 *   所以这里用最朴素的「调度场算法」自己算，只认数字和四则运算。
 *
 * 支持：数字、+ - * / % ^、括号、一元正负号
 * 不支持（故意的）：函数调用、变量、幂以外的运算符
 */

import type { Tool } from './types.js';

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'op'; value: string }
  | { kind: 'paren'; value: '(' | ')' };

/** 运算符优先级，数字越大越先算。u-/u+ 是一元正负号 */
const PRECEDENCE: Record<string, number> = {
  '+': 1,
  '-': 1,
  '*': 2,
  '/': 2,
  '%': 2,
  '^': 3,
  'u-': 4,
  'u+': 4,
};

/** 把字符串切成 token。遇到任何不认识的字符直接报错，不做「猜你想写什么」 */
function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i]!;

    if (ch === ' ') {
      i += 1;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[0-9.]/.test(expr[i]!)) i += 1;
      const raw = expr.slice(start, i);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error(`无法解析的数字：${raw}`);
      tokens.push({ kind: 'num', value });
      continue;
    }

    if ('+-*/%^'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ kind: 'paren', value: ch });
      i += 1;
      continue;
    }

    throw new Error(`不支持的字符：${ch}`);
  }

  return tokens;
}

/** 调度场算法：中缀表达式 → 后缀表达式（逆波兰） */
function toRpn(tokens: Token[]): Token[] {
  const out: Token[] = [];
  const stack: Token[] = [];
  let prev: Token | null = null;

  for (const tok of tokens) {
    if (tok.kind === 'num') {
      out.push(tok);
      prev = tok;
      continue;
    }

    if (tok.kind === 'op') {
      // 出现在开头 / 运算符后面 / 左括号后面 → 这是一元正负号，不是减号
      const isUnary =
        (tok.value === '-' || tok.value === '+') &&
        (prev === null ||
          prev.kind === 'op' ||
          (prev.kind === 'paren' && prev.value === '('));
      const op = isUnary ? `u${tok.value}` : tok.value;

      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        if (top.kind !== 'op') break;
        const p1 = PRECEDENCE[op] ?? 5;
        const p2 = PRECEDENCE[top.value] ?? 5;
        // 普通运算符左结合（同级要弹出）；一元运算符右结合（同级不动）
        const shouldPop = p2 > p1 || (p2 === p1 && !op.startsWith('u'));
        if (!shouldPop) break;
        out.push(stack.pop()!);
      }

      stack.push({ kind: 'op', value: op });
      prev = tok;
      continue;
    }

    if (tok.value === '(') {
      stack.push(tok);
    } else {
      let matched = false;
      while (stack.length > 0) {
        const top = stack.pop()!;
        if (top.kind === 'paren' && top.value === '(') {
          matched = true;
          break;
        }
        out.push(top);
      }
      if (!matched) throw new Error('括号不匹配');
    }
    prev = tok;
  }

  while (stack.length > 0) {
    const top = stack.pop()!;
    if (top.kind === 'paren') throw new Error('括号不匹配');
    out.push(top);
  }

  return out;
}

/** 计算后缀表达式 */
function evalRpn(rpn: Token[]): number {
  const stack: number[] = [];

  for (const tok of rpn) {
    if (tok.kind === 'num') {
      stack.push(tok.value);
      continue;
    }
    if (tok.kind !== 'op') throw new Error('表达式结构异常');

    if (tok.value === 'u-') {
      const a = stack.pop();
      if (a === undefined) throw new Error('表达式不完整');
      stack.push(-a);
      continue;
    }
    if (tok.value === 'u+') {
      const a = stack.pop();
      if (a === undefined) throw new Error('表达式不完整');
      stack.push(a);
      continue;
    }

    const b = stack.pop();
    const a = stack.pop();
    if (a === undefined || b === undefined) throw new Error('表达式不完整');

    switch (tok.value) {
      case '+':
        stack.push(a + b);
        break;
      case '-':
        stack.push(a - b);
        break;
      case '*':
        stack.push(a * b);
        break;
      case '/':
        if (b === 0) throw new Error('除数不能为 0');
        stack.push(a / b);
        break;
      case '%':
        if (b === 0) throw new Error('取模的除数不能为 0');
        stack.push(a % b);
        break;
      case '^':
        stack.push(a ** b);
        break;
      default:
        throw new Error(`未知运算符：${tok.value}`);
    }
  }

  if (stack.length !== 1) throw new Error('表达式不完整');
  return stack[0]!;
}

export const calculator: Tool = {
  spec: {
    name: 'calculator',
    description:
      '精确计算一个算术表达式。涉及多位数的加减乘除、乘方、取余时请调用本工具，不要自己心算（大数容易算错）。只支持数字、+ - * / % ^ 和括号，不支持函数。',
    parameters: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: '要计算的表达式，例如 (1234 * 567) / 8 或 2^10',
        },
      },
      required: ['expression'],
    },
  },

  async execute(args) {
    const expr = args.expression;
    if (typeof expr !== 'string' || !expr.trim()) {
      return JSON.stringify({ error: '缺少参数 expression' });
    }
    if (expr.length > 200) {
      return JSON.stringify({ error: '表达式过长（上限 200 字符）' });
    }

    try {
      const result = evalRpn(toRpn(tokenize(expr)));
      if (!Number.isFinite(result)) {
        return JSON.stringify({ error: `计算结果不是有限数：${result}` });
      }
      return JSON.stringify({ expression: expr, result });
    } catch (err) {
      // 参数错/语法错都走这里：错误信息回灌给模型，它通常能自己修正重算
      return JSON.stringify({ error: (err as Error).message });
    }
  },
};
