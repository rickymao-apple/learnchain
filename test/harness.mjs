/**
 * Offline harness: drives host/api.js with fake llm/web/connection so the whole
 * learning loop can be exercised without a browser or a real model.
 *
 *   DSH_LEARNCHAIN_ROOT=/tmp/lc-test node test/harness.mjs
 */
process.env.DSH_LEARNCHAIN_ROOT = process.env.DSH_LEARNCHAIN_ROOT ?? '/tmp/lc-harness'

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createApi } from '../host/api.js'

const ROOT = process.env.DSH_LEARNCHAIN_ROOT
const routes = new Map()
let prompts = []

const FAKE_RESEARCH = '贝叶斯定理讲的是：看到新证据后如何更新信念。难点在于先验从哪来、似然怎么估。学会的标志是能用它解释一个日常判断。'
const FAKE_PATH = JSON.stringify({
  chains: [
    {
      title: '从条件概率到贝叶斯',
      chapters: [
        { title: '为什么直觉会骗你', why: '先建立一个必须被解决的问题', minutes: 10 },
        { title: '条件概率到底在说什么', why: '贝叶斯的分子分母都在这里', minutes: 14 },
        { title: '先验、似然、后验', why: '三个词对应公式里的三块', minutes: 12 },
      ],
    },
  ],
})
const FAKE_CLARIFY = JSON.stringify({
  kind: 'concept',
  questions: [
    { id: 'q1', text: '你现在对条件概率的掌握程度？', options: ['完全没学过', '知道公式', '能算题'] },
    { id: 'q2', text: '你想用它做什么？', options: ['看懂 A/B 测试', '应付考试', '纯粹好奇'] },
    { id: 'q3', text: '你偏好哪种讲法？', options: ['先看例子', '先推公式'] },
  ],
})
const FAKE_QUIZ = JSON.stringify({
  quiz: [
    {
      type: 'single',
      stem: '贝叶斯里「先验」指的是什么？',
      options: ['看到证据后的概率', '看到证据前对假设的信念', '证据出现的概率', '假设本身的真值'],
      answer: 1,
      explain: '先验是更新之前的信念；后验才是看到证据之后的。',
    },
    { type: 'open', stem: '用你自己的话说清「似然」是什么。', rubric: '说清是「假设成立时证据出现的可能性」，且不是后验。' },
  ],
})
const FAKE_GRADE = JSON.stringify({ pass: true, feedback: '说到了关键：假设成立的前提下证据出现的可能性。', missing: [] })
const FAKE_CLASSIFY_QUESTION = JSON.stringify({ intent: 'question', confidence: 0.9 })
const FAKE_CLASSIFY_ANSWER = JSON.stringify({ intent: 'answer', confidence: 0.8 })

function fakeLlmStream(options) {
  const text = (options.messages ?? [])
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .map((block) => block?.text ?? '')
    .join('\n')
  prompts.push(text)

  let output
  if (text.includes('真正的澄清问题') || text.includes('澄清问题')) output = FAKE_CLARIFY
  else if (text.includes('请提炼学习素材')) output = FAKE_RESEARCH_JSON
  else if (text.includes('请设计学习链结构')) output = FAKE_PATH
  else if (text.includes('只输出正文 Markdown')) output = FAKE_LESSON
  else if (text.includes('请出 2 道检验题')) output = FAKE_QUIZ
  else if (text.includes('评分要点')) output = FAKE_GRADE
  else if (text.includes('判断他的意图')) output = text.includes('「继续」') ? FAKE_CLASSIFY_ANSWER : FAKE_CLASSIFY_QUESTION
  else if (text.includes('他的问题：')) output = FAKE_BRANCH
  else if (text.includes('汇总笔记')) output = FAKE_SUMMARY
  else output = '这是一段示例正文。'

  const chunks = output.match(/[\s\S]{1,18}/g) ?? []
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      for (const chunk of chunks) {
        yield { type: 'text-delta', index: 0, text: chunk }
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: output } }
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

const FAKE_RESEARCH_JSON = JSON.stringify({
  summary: FAKE_RESEARCH,
  howOthersLearn: [{ claim: '先学条件概率再学贝叶斯', source: '1' }],
  pitfalls: ['把先验当成后验', '忽略基础概率'],
  order: ['条件概率', '贝叶斯公式', '实际例子'],
  notes: [],
})
const FAKE_LESSON = '## 一句话说清\n先验 + 证据 → 后验。\n\n## 为什么是这样\n因为…\n\n下一步：做一道题。'
const FAKE_BRANCH = '先验就是更新之前的信念。比如你本来觉得下雨概率 20%。\n\n回到主线：继续看刚才的条件概率部分。'
const FAKE_SUMMARY = '## 骨架\n贝叶斯是信念更新。\n\n## 什么时候会错\n忽略基础概率。'

const ctx = {
  connection: {
    fetch: {
      register(route) {
        routes.set(route.path, route)
        return async () => {
          routes.delete(route.path)
        }
      },
    },
  },
  get(name) {
    if (name === 'llm') return { stream: fakeLlmStream }
    if (name === 'web') {
      return {
        async search() {
          return {
            sources: [
              { url: 'https://example.com/a', title: '贝叶斯入门', snippet: '先验与似然' },
              { url: 'https://example.org/b', title: 'Bayes explained', snippet: 'intuition' },
            ],
            truncated: false,
          }
        },
        async fetch(request) {
          return {
            url: request.url,
            statusCode: 200,
            body: { kind: 'html', content: `<html><body><p>${'贝叶斯定理的正文。'.repeat(80)}</p></body></html>` },
            truncated: false,
          }
        },
      }
    }
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake-model', reasoningEffort: 'high' }) }
    return undefined
  },
  effect(fn) {
    fn()
  },
  logger: { info() {}, warn() {} },
}

function request(pathname, body) {
  return new Request(`http://127.0.0.1:0${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
}

async function post(pathname, body) {
  const route = routes.get(pathname)
  if (!route) throw new Error(`route missing: ${pathname}`)
  const response = await route.fetch(request(pathname, body))
  const type = response.headers.get('content-type') ?? ''
  if (type.includes('text/event-stream')) {
    const text = await response.text()
    const events = text
      .split('\n\n')
      .map((frame) => frame.trim())
      .filter((frame) => frame.startsWith('data:'))
      .map((frame) => JSON.parse(frame.slice(5).trim()))
    return { events, type }
  }
  const payload = await response.json()
  return { payload, type }
}

function assert(condition, message) {
  if (!condition) {
    console.error(`✗ ${message}`)
    process.exitCode = 1
    return false
  }
  console.log(`✓ ${message}`)
  return true
}

async function main() {
  await fs.rm(ROOT, { recursive: true, force: true })
  const api = createApi({ ctx, config: {} })
  assert(routes.size > 0, `注册了 ${routes.size} 条路由`)

  const ping = await post('/api/learnchain/ping')
  assert(ping.payload?.ok === true, 'ping 正常')

  const clarify = await post('/api/learnchain/clarify', { input: '贝叶斯定理' })
  assert(
    clarify.payload?.value?.questions?.length === 3,
    `clarify 返回 ${clarify.payload?.value?.questions?.length} 个问题`,
  )

  const start = await post('/api/learnchain/start', {
    input: '贝叶斯定理',
    intake: { q1: '知道公式', q2: '看懂 A/B 测试' },
    kind: 'concept',
  })
  const chainEvent = start.events.find((event) => event.type === 'chain')
  if (chainEvent === undefined) {
    console.error('start events:', JSON.stringify({count: start.events.length, tail: start.events.slice(-4)}, null, 2))
  }
  assert(chainEvent !== undefined, 'start 流式返回了链')
  const chain = chainEvent.chain
  const slug = chain.slug
  assert(chain.chains.length === 1 && chain.chains[0].chapters.length === 3, `链结构 1 条 / 3 章（slug=${slug}）`)
  assert(chain.chains[0].chapters[0].status === 'available', '第一章已解锁')
  assert(chain.chains[0].chapters[1].status === 'locked', '第二章仍锁定')
  assert(chain.tokens.research > 0 && chain.tokens.path > 0, `token 已累计：${JSON.stringify(chain.tokens)}`)

  const files = await fs.readdir(path.join(ROOT, slug))
  assert(files.includes('.chain.json') && files.includes('学习链.md') && files.includes('疑问本.md'), `落盘：${files.join(', ')}`)

  const chapter1 = chain.chains[0].chapters[0].id
  const chapter2 = chain.chains[0].chapters[1].id

  const lesson = await post('/api/learnchain/lesson', { slug, chapterId: chapter1 })
  const deltas = lesson.events.filter((event) => event.type === 'delta')
  assert(deltas.length > 1, `lesson 流式输出 ${deltas.length} 个增量`)
  const saved = lesson.events.find((event) => event.type === 'saved')
  assert(saved !== undefined, `lesson 落盘为 ${saved?.file}`)
  const bodyFile = await fs.readFile(path.join(ROOT, slug, saved.file), 'utf8')
  assert(bodyFile.includes('先验'), '正文文件内容正确')

  const cached = await post('/api/learnchain/lesson', { slug, chapterId: chapter1 })
  assert(cached.events.some((event) => event.type === 'cached'), '第二次读同一章走缓存，不再调模型')

  const quiz = await post('/api/learnchain/quiz', { slug, chapterId: chapter1 })
  assert(quiz.payload?.value?.quiz?.length === 2, `出题 2 道（${quiz.payload?.value?.quiz?.map((q) => q.type).join('/')}）`)

  const wrong = await post('/api/learnchain/grade', { slug, chapterId: chapter1, questionId: 'q1', answer: '0' })
  assert(wrong.payload?.value?.pass === false, '单选答错被判错')
  const right = await post('/api/learnchain/grade', { slug, chapterId: chapter1, questionId: 'q1', answer: '1' })
  assert(right.payload?.value?.pass === true, '单选答对被判对')
  const open = await post('/api/learnchain/grade', { slug, chapterId: chapter1, questionId: 'q2', answer: '假设成立时证据出现的可能性' })
  assert(open.payload?.value?.pass === true, '开放题由模型判定通过')

  const classifyQuestion = await post('/api/learnchain/classify', { slug, chapterId: chapter1, text: '这里先验是什么意思？' })
  assert(classifyQuestion.payload?.value?.intent === 'question', '提问被识别为 question')

  const ask = await post('/api/learnchain/ask', { slug, chapterId: chapter1, question: '先验是什么意思？' })
  assert(ask.events.some((event) => event.type === 'delta'), '支线回答流式输出')
  const reopened = await post('/api/learnchain/open', { slug })
  assert(reopened.payload?.value?.chain?.branches?.length === 1, '支线已记录')
  assert(reopened.payload?.value?.chain?.doubts?.length === 1, '支线自动进了不懂本')
  const doubtsMd = await fs.readFile(path.join(ROOT, slug, '疑问本.md'), 'utf8')
  assert(doubtsMd.includes('先验是什么意思'), '疑问本.md 同步写入')

  const lockedAttempt = await post('/api/learnchain/progress', { slug, chapterId: chapter2, action: 'cursor' })
  assert(lockedAttempt.payload?.ok === false, '锁定章节不能直接进入')

  const mastered = await post('/api/learnchain/progress', { slug, chapterId: chapter1, action: 'mastered' })
  assert(mastered.payload?.value?.chain?.chains?.[0]?.chapters?.[1]?.status === 'available', '通过第一章后第二章解锁')
  assert(mastered.payload?.value?.chain?.cursor?.chapterId === chapter2, 'cursor 指向下一章')

  const chapter3 = chain.chains[0].chapters[2].id
  const lockedLesson = await post('/api/learnchain/lesson', { slug, chapterId: chapter3 })
  assert(
    lockedLesson.events.some((event) => event.type === 'error' && String(event.message).includes('还没解锁')),
    '锁定章节的正文接口被拒绝',
  )

  const lesson2 = await post('/api/learnchain/lesson', { slug, chapterId: chapter2 })
  assert(lesson2.events.some((event) => event.type === 'saved'), '第二章正文落盘')
  const lessonPrompts = prompts.filter((text) => text.includes('只输出正文 Markdown'))
  const lastLessonPrompt = lessonPrompts[lessonPrompts.length - 1] ?? ''
  assert(lastLessonPrompt.includes('上一章讲完后留下的印象'), '第二章 prompt 带上一章承接段')
  assert(lastLessonPrompt.includes('下一步：做一道题。'), '承接内容取自上一章正文结尾')

  const edited = await post('/api/learnchain/edit', { slug, action: 'addChapter', title: '自己补的一章', afterChapterId: chapter2 })
  assert(edited.payload?.value?.chain?.chains?.[0]?.chapters?.length === 4, '可以新增章节')

  // --- chain editing: stable ids, reorder, rename, remove ---
  const orderBefore = edited.payload.value.chain.chains[0].chapters.map((chapter) => chapter.id)
  assert(
    orderBefore.every((id) => typeof id === 'string' && /^ch\d+$/.test(id)),
    `新章节拿到了 id：${orderBefore.join(',')}`,
  )

  const moved = await post('/api/learnchain/edit', { slug, action: 'moveChapter', chapterId: orderBefore[1], direction: 'up' })
  const orderAfter = moved.payload.value.chain.chains[0].chapters.map((chapter) => chapter.id)
  assert(
    orderAfter[0] === orderBefore[1] && orderAfter[1] === orderBefore[0],
    '重排只交换位置，章节 id 保持稳定',
  )
  assert(
    orderAfter.length === orderBefore.length && new Set(orderAfter).size === orderAfter.length,
    '重排后 id 仍然唯一',
  )

  const renamed = await post('/api/learnchain/edit', { slug, action: 'renameChapter', chapterId: orderAfter[0], title: '重命名后的标题' })
  assert(
    renamed.payload.value.chain.chains[0].chapters.some((chapter) => chapter.title === '重命名后的标题'),
    '重命名生效',
  )

  const removed = await post('/api/learnchain/edit', { slug, action: 'removeChapter', chapterId: orderAfter[0] })
  assert(
    removed.payload.value.chain.chains[0].chapters.every((chapter) => chapter.id !== orderAfter[0]),
    '删除章节生效',
  )
  assert(
    removed.payload.value.chain.cursor === null ||
      removed.payload.value.chain.cursor.chapterId !== orderAfter[0],
    '删除当前章节后 cursor 被修复，不会指向已删除的章',
  )
  assert(removed.payload.value.chain.chains[0].chapters.length === 3, '删除后剩 3 章')

  const feedbackOne = await post('/api/learnchain/feedback', {
    kind: 'note',
    step: 'workbench',
    tag: '太长',
    text: '这一段太书面了，换成我踢球能懂的说法',
    context: { screen: 'workbench', chapter: '第一章' },
  })
  assert(feedbackOne.payload?.ok === true, '反馈条目写入成功')
  const feedbackId = feedbackOne.payload.value.id
  assert(typeof feedbackId === 'string' && feedbackId.startsWith('f'), `反馈 id 正确：${feedbackId}`)

  await post('/api/learnchain/feedback', {
    kind: 'reply',
    target: feedbackId,
    text: '已改：换成点球的例子',
    done: true,
  })
  const folded = await post('/api/learnchain/feedback-list', {})
  const notes = folded.payload?.value?.notes ?? []
  assert(notes.length === 1, `折叠出 ${notes.length} 条反馈`)
  assert(notes[0].reply === '已改：换成点球的例子', '回复被折叠到对应条目')
  assert(notes[0].done === true, '已处理标记生效')
  assert(notes[0].tag === '太长', '标签保留')
  const feedbackLeft = (await fs.readdir(ROOT)).filter((name) => name.includes('.feedback'))
  assert(feedbackLeft.length === 1, '反馈存在数据目录的隐藏文件里')

  const diag = await post('/api/learnchain/diagnose')
  const checks = diag.payload?.value?.checks ?? []
  assert(checks.length >= 4, `自检返回 ${checks.length} 项`)
  assert(checks.every((check) => typeof check.name === 'string' && typeof check.ok === 'boolean'), '自检每项都有 name/ok')
  assert(checks.find((check) => check.name === '写入学习目录')?.ok === true, '自检确认学习目录可写')
  const probeLeft = (await fs.readdir(ROOT)).filter((name) => name.includes('.lc-probe'))
  assert(probeLeft.length === 0, '自检没有残留临时文件')

  const list = await post('/api/learnchain/list')
  assert(list.payload?.value?.targets?.length === 1, '学习库列出 1 个目标')
  assert(list.payload.value.targets[0].totals.mastered === 1, `列表进度 1/${list.payload.value.targets[0].totals.chapters}`)

  const summary = await post('/api/learnchain/summary', { slug })
  assert(summary.events.some((event) => event.type === 'saved'), '汇总笔记生成')
  const summaryText = await fs.readFile(path.join(ROOT, slug, '总结.md'), 'utf8')
  assert(summaryText.includes('你问过的问题'), '总结.md 包含疑问汇总')

  api.dispose()
  assert(routes.size === 0, 'dispose 后路由已移除')

  console.log(`\n模型调用次数：${prompts.length}`)
  console.log(`落盘目录：${path.join(ROOT, slug)}`)
}

main().catch((error) => {
  console.error('harness failed:', error)
  process.exitCode = 1
})
