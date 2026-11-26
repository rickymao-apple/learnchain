/**
 * Robustness harness: every fake model answer here is deliberately malformed or
 * off-contract (prose instead of JSON, alias keys, bare-string chapters, letter
 * answers, Chinese booleans). The plugin must still produce a usable chain.
 *
 *   DSH_LEARNCHAIN_ROOT=/tmp/lc-robust node test/harness-robust.mjs
 */
process.env.DSH_LEARNCHAIN_ROOT = process.env.DSH_LEARNCHAIN_ROOT ?? '/tmp/lc-robust'

import { promises as fs } from 'node:fs'
import { createApi } from '../host/api.js'

const ROOT = process.env.DSH_LEARNCHAIN_ROOT
const routes = new Map()
const calls = []

const ANSWERS = {
  clarifyProse: '好的，我先问你几个问题：1. 你现在对条件概率的掌握程度如何？2. 你想用它做什么？3. 你偏好哪种讲法？',
  clarifyJson: JSON.stringify({
    kind: 'concept',
    questions: [
      { text: '你现在对条件概率的掌握程度？', options: ['没学过', '知道公式'] },
      '你想用它做什么？',
    ],
  }),
  digest: JSON.stringify({
    overview: '贝叶斯讲的是用证据更新信念。',
    methods: ['先学条件概率', '再看贝叶斯公式'],
    mistakes: ['把先验当后验'],
    sequence: ['条件概率', '贝叶斯'],
  }),
  path: JSON.stringify({
    learningPath: [
      {
        name: '主线：从条件概率到贝叶斯',
        chapters: [
          '第一直觉',
          { name: '条件概率', duration: '12分钟', reason: '这里是分子分母' },
          { heading: '先验与后验' },
        ],
      },
    ],
  }),
  quiz: JSON.stringify({
    questions: [
      { question: '先验指什么？', options: ['证据后', '证据前', '无关'], correct: 'B' },
      { prompt: '用自己的话说清似然。', type: 'open', criteria: '说清"假设成立时证据出现的可能性"' },
    ],
  }),
  grade: JSON.stringify({ pass: '通过', comment: '说到了关键点。' }),
  classify: JSON.stringify({ intent: 'question', confidence: '0.9' }),
}

let clarifyCalls = 0

function fakeLlmStream(options) {
  const text = (options.messages ?? [])
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .map((block) => block?.text ?? '')
    .join('\n')
  calls.push(text.slice(0, 60))

  let output = '嗯。'
  if (text.includes('澄清问题')) {
    clarifyCalls += 1
    output = clarifyCalls === 1 ? ANSWERS.clarifyProse : ANSWERS.clarifyJson
  } else if (text.includes('请提炼学习素材')) output = ANSWERS.digest
  else if (text.includes('请设计学习链结构')) output = ANSWERS.path
  else if (text.includes('只输出正文 Markdown')) output = '## 一句话说清\n先验 + 证据 → 后验。'
  else if (text.includes('请出 2 道检验题')) output = ANSWERS.quiz
  else if (text.includes('评分要点')) output = ANSWERS.grade
  else if (text.includes('判断他的意图')) output = ANSWERS.classify

  const chunks = output.match(/[\s\S]{1,20}/g) ?? []
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield { type: 'text-delta', index: 0, text: chunk }
      yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 40, totalTokens: 100 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

const ctx = {
  connection: {
    fetch: {
      register(route) {
        routes.set(route.path, route)
        return async () => routes.delete(route.path)
      },
    },
  },
  get(name) {
    if (name === 'llm') return { stream: fakeLlmStream }
    if (name === 'web') {
      return {
        async search() {
          return {
            sources: [{ url: 'https://example.com/x', title: '贝叶斯入门', snippet: '先验与似然' }],
            truncated: false,
          }
        },
        async fetch(request) {
          return { url: request.url, statusCode: 200, body: { kind: 'html', content: `<p>${'正文。'.repeat(200)}</p>` }, truncated: false }
        },
      }
    }
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'fake', model: 'fake', reasoningEffort: 'high' }) }
    return undefined
  },
  effect(fn) {
    fn()
  },
  logger: { info() {}, warn() {} },
}

async function post(pathname, body) {
  const route = routes.get(pathname)
  if (!route) throw new Error(`route missing: ${pathname}`)
  const response = await route.fetch(
    new Request(`http://127.0.0.1:0${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  )
  const type = response.headers.get('content-type') ?? ''
  if (type.includes('text/event-stream')) {
    const text = await response.text()
    return {
      events: text
        .split('\n\n')
        .map((frame) => frame.trim())
        .filter((frame) => frame.startsWith('data:'))
        .map((frame) => JSON.parse(frame.slice(5).trim())),
    }
  }
  return { payload: await response.json() }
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
  createApi({ ctx, config: {} })

  // 1. clarify answers in prose first; the repair round must recover
  const clarify = await post('/api/learnchain/clarify', { input: '贝叶斯定理' })
  const questions = clarify.payload?.value?.questions ?? []
  assert(questions.length === 2, `废话回复后修复成功，拿到 ${questions.length} 个问题`)
  assert(questions[1].text === '你想用它做什么？', '裸字符串问题也被接受')
  assert(clarifyCalls === 2, `澄清调用 ${clarifyCalls} 次（第一次废话 + 一次修复）`)

  // 2. aliased / string-shaped path must still become a chain
  const start = await post('/api/learnchain/start', { input: '贝叶斯定理', intake: [], kind: 'concept' })
  const chain = start.events.find((event) => event.type === 'chain')?.chain
  assert(chain !== undefined, '别名字段的学习链被接受')
  const chapters = chain?.chains?.[0]?.chapters ?? []
  assert(chain?.chains?.length === 1, 'learningPath 别名被识别成 1 条链')
  assert(chain?.chains?.[0]?.title?.includes('主线'), `链标题取自 name 字段：${chain?.chains?.[0]?.title}`)
  assert(chapters.length === 3, `3 个章节（含裸字符串）：${chapters.map((item) => item.title).join(' / ')}`)
  assert(chapters[1].title === '条件概率', 'name 字段被当成章节标题')
  assert(chapters[1].minutes === 12, `"12分钟" 被解析成 ${chapters[1].minutes} 分钟`)
  assert(chapters[1].why === '这里是分子分母', 'reason 字段被当成 why')
  assert(chapters[2].title === '先验与后验', 'heading 字段被当成章节标题')

  // 3. digest aliases feed the research block
  assert(chain?.research?.summary?.includes('贝叶斯'), 'overview 别名被当成 summary')
  assert(chain?.research?.pitfalls?.length === 1, 'mistakes 别名被当成 pitfalls')

  const slug = chain.slug
  const chapterId = chapters[0].id

  // 3.5 — the quiz needs a body on disk first
  const lesson = await post('/api/learnchain/lesson', { slug, chapterId })
  assert(lesson.events.some((event) => event.type === 'saved'), '正文先生成并落盘')

  // 4. quiz with a letter answer
  const quiz = await post('/api/learnchain/quiz', { slug, chapterId })
  const items = quiz.payload?.value?.quiz ?? []
  assert(items.length === 2, `questions 别名出了 ${items.length} 道题`)
  assert(items[0].type === 'single', '有选项的题被判为单选')
  assert(items[0].answer === 1, `答案 "B" 被转成索引 ${items[0].answer}`)
  assert(items[1].type === 'open', 'type=open 被保留')
  assert(items[1].rubric.includes('可能性'), 'criteria 别名被当成 rubric')

  // 5. grade with a Chinese boolean
  const grade = await post('/api/learnchain/grade', {
    slug,
    chapterId,
    questionId: items[1].id,
    answer: '假设成立时证据出现的可能性',
  })
  assert(grade.payload?.value?.pass === true, `"通过" 被判定为 pass=true`)
  assert(grade.payload?.value?.feedback === '说到了关键点。', 'comment 别名被当成 feedback')

  // 6. string confidence in classify must not break the input box
  const classify = await post('/api/learnchain/classify', { slug, chapterId, text: '这里为什么这样？' })
  assert(classify.payload?.value?.intent === 'question', '意图识别正常')
  assert(typeof classify.payload?.value?.confidence === 'number', '字符串置信度被降级成数字')

  console.log(`\n坏模型压测结束，路由 ${routes.size} 条，模型调用 ${calls.length} 次`)
}

main().catch((error) => {
  console.error('robust harness failed:', error)
  process.exitCode = 1
})
