/**
 * ============================================================================
 * 极简 Markdown 渲染
 * ============================================================================
 *
 * 为什么不用 marked / react-markdown？
 *   1. 依赖体积大，而且 react-markdown 生态的插件链很重
 *   2. **安全**：第三方渲染库如果配置不当，模型输出里的 HTML 会被执行（XSS）
 *
 * 这里的做法：全部用 React 元素渲染，不用 innerHTML，
 * 天然免疫 XSS —— 模型吐出的任何 HTML 标签都只会被当作纯文本显示。
 *
 * 支持范围（覆盖模型回复 95% 的场景）：
 *   - 代码块 ```lang
 *   - 行内代码 `code`
 *   - 粗体 **text**
 *   - 链接 [text](https://...)，只允许 http/https
 *   - 换行（保留原始换行）
 *   - LaTeX 降级：\(...\) / \times 等转成普通文本（不引入 KaTeX）
 */

import type { ReactNode } from 'react';

/** 代码块组件：带语言标签和复制按钮 */
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="codeblock">
      <div className="codeblock__bar">
        <span className="codeblock__lang">{lang || 'text'}</span>
        <button
          type="button"
          className="codeblock__copy"
          onClick={() => {
            // clipboard API 在非 https 的 localhost 也可用
            void navigator.clipboard?.writeText(code);
          }}
        >
          复制
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** 模型偶尔会吐 LaTeX（尤其在算式上）。这里做轻量降级，避免原始 \(...\) 直接展示给用户 */
function normalizeLatex(text: string): string {
  if (!/\\[([\]]/.test(text)) return text;
  return text
    .replace(/\\\(/g, '')
    .replace(/\\\)/g, '')
    .replace(/\\\[/g, '')
    .replace(/\\\]/g, '')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
    .replace(/\\sqrt\{([^{}]+)\}/g, '√($1)')
    .replace(/\\(times|div|cdot|pm|mp|approx|leq|geq|neq)/g, (_m, cmd: string) => {
      const symbols: Record<string, string> = {
        times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', approx: '≈', leq: '≤', geq: '≥', neq: '≠',
      };
      return symbols[cmd] ?? cmd;
    })
    .replace(/\\text\{([^{}]*)\}/g, '$1')
    .replace(/\^\{([^{}]+)\}/g, '^$1')
    .replace(/_\{([^{}]+)\}/g, '_$1')
    .replace(/\\[,;:!]/g, '');
}

/** 行内格式：`代码`、**粗体**、[文字](https://...) */
function renderInline(text: string): ReactNode[] {
  // 用捕获组切分，split 的结果会保留分隔符本身
  const tokens = text.split(
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g,
  );
  return tokens.map((token, i) => {
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return <code key={i}>{token.slice(1, -1)}</code>;
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return <strong key={i}>{token.slice(2, -2)}</strong>;
    }
    const link = token.match(/^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (link) {
      return (
        <a key={i} href={link[2]} target="_blank" rel="noreferrer noopener">
          {link[1]}
        </a>
      );
    }
    return <span key={i}>{token}</span>;
  });
}

export function Markdown({ text }: { text: string }) {
  if (!text) return null;

  // 按代码块切分：奇数下标是代码块，偶数下标是普通文本
  const parts = text.split(/```/);

  return (
    <div className="md">
      {parts.map((part, index) => {
        if (index % 2 === 1) {
          // 代码块：第一行可能是语言标识
          const firstLineBreak = part.indexOf('\n');
          const maybeLang = firstLineBreak >= 0 ? part.slice(0, firstLineBreak).trim() : '';
          const isLangLine = /^[a-zA-Z0-9+#-]*$/.test(maybeLang);
          const lang = isLangLine ? maybeLang : '';
          const code = isLangLine ? part.slice(firstLineBreak + 1) : part;
          return <CodeBlock key={index} lang={lang} code={code.replace(/\n$/, '')} />;
        }
        if (!part.trim()) return null;
        // 普通文本：保留换行，逐个段落渲染
        return <p key={index}>{renderInline(normalizeLatex(part))}</p>;
      })}
    </div>
  );
}
