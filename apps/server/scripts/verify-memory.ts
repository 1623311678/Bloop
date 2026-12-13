/**
 * 三层记忆验证脚本（临时，验证完即删）
 *
 * 验证内容：
 *   1. 中期：造 20 条消息 → compressIfNeeded → 确认 summary 写入
 *   2. 长期：用带明确个人信息的对话 → extractAndSaveMemories → 确认 memories 落库
 *   3. 协同：buildContext 输出里能否看到 摘要 + 记忆 + 最近原文
 */

import { compressIfNeeded } from '../src/services/summary.service.js';
import { extractAndSaveMemories, buildSystemPrompt } from '../src/services/memory.service.js';
import { buildContext } from '../src/services/context.service.js';
import { appendMessage } from '../src/repositories/message.repo.js';
import { createConversation, getConversation } from '../src/repositories/conversation.repo.js';
import { closePool } from '../src/db/pool.js';

const USER = 'local-user';

/** 一批有明显主题、内容可被摘要的对话 */
const DIALOG: [string, string][] = [
  ['user', '我在做一个叫 Gulu 的情感陪伴 App，技术栈是 React Native'],
  ['assistant', '了解，Gulu 用 React Native 开发。这个项目目前进展到哪一步了？'],
  ['user', '现在在实现消息列表页面，用的 Zustand 管理状态'],
  ['assistant', 'Zustand 很适合这种中等复杂度的状态管理场景。'],
  ['user', '我的毕业设计要做一个人脸识别的考勤系统'],
  ['assistant', '人脸识别考勤系统需要处理图像采集和活体检测，你打算用什么模型？'],
  ['user', '打算用 Python + OpenCV + dlib'],
  ['assistant', 'OpenCV 配合 dlib 是经典的组合，注意 dlib 编译比较耗时。'],
  ['user', '我还有一门课要求写一个编译器，前端部分用 Flex，后端用 LLVM'],
  ['assistant', '那是编译原理课程。Flex 做词法分析，LLVM 做代码生成。'],
  ['user', '我最近在研究 P2P 文件传输，想做一个局域网共享工具'],
  ['assistant', '局域网 P2P 可以用 UDP 广播发现节点，TCP 传文件。'],
  ['user', '以后回答尽量简短，不要长篇大论的铺垫'],
  ['assistant', '好的，我会保持简洁。'],
  ['user', '我住在杭州，但是在北京工作，每周往返'],
  ['assistant', '了解，你在北京工作、家在杭州。'],
  ['user', '帮我看看这个 React 组件为什么渲染两次'],
  ['assistant', '通常是 useEffect 依赖没写对，或者 StrictMode 双重渲染导致的。'],
  ['user', '谢谢，今天就到这里'],
  ['assistant', '好的，随时可以继续。'],
];

async function main() {
  // ============ 1. 造数据 ============
  const conv = await createConversation(USER, '【验证】三层记忆');
  console.log(`\n[1] 创建会话 ${conv.id}`);

  for (const [role, content] of DIALOG) {
    await appendMessage({
      conversationId: conv.id,
      role: role as 'user' | 'assistant',
      content,
      status: 'complete',
    });
  }
  console.log(`    已写入 ${DIALOG.length} 条消息`);

  // ============ 2. 中期：压缩 ============
  console.log('\n[2] 触发中期摘要压缩…');
  const r = await compressIfNeeded(conv.id);
  console.log('    结果:', JSON.stringify(r));

  const after = await getConversation(conv.id);
  console.log('    summary =', after.summary);
  console.log('    summary_upto_seq =', after.summaryUptoSeq, '/ last_seq =', after.lastSeq);

  // ============ 3. 长期：抽取 ============
  console.log('\n[3] 触发长期记忆抽取…');
  await extractAndSaveMemories({
    userId: USER,
    conversationId: conv.id,
    userContent: '我在做一个叫 Gulu 的情感陪伴 App，技术栈是 React Native。我住在杭州，在北京工作，每周往返。以后回答尽量简短',
    assistantContent: '了解，Gulu 用 React Native；你在北京工作、家在杭州；我会保持简洁。',
  });
  console.log('    抽取完成');

  // ============ 4. 协同：看最终上下文 ============
  console.log('\n[4] 组装最终上下文（模拟下一轮请求）…');
  const sys = await buildSystemPrompt(USER, '我的 Gulu 项目用什么状态管理？');
  const ctx = await buildContext(conv.id, sys);
  console.log(`    usedTokens=${ctx.usedTokens} truncated=${ctx.truncated} 消息数=${ctx.messages.length}`);
  for (const m of ctx.messages) {
    const preview = m.content.length > 70 ? m.content.slice(0, 70) + '…' : m.content;
    console.log(`    [${m.role}] ${preview}`);
  }

  console.log('\n✅ 验证完成，会话 ID:', conv.id);
}

main()
  .catch((e) => { console.error('❌', e); process.exitCode = 1; })
  .finally(() => closePool());
