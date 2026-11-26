/**
 * HTTP API of LearnChain, mounted on the browser connection channel
 * (`ctx.connection.fetch.register`). Every route answers the Fetch API and is
 * reached by the client as `POST /api/learnchain/<name>`.
 *
 * Response shapes:
 *   success: { ok: true, value: ... }
 *   failure: { ok: false, error: { code, message } }
 * Streaming routes answer `text/event-stream` with `data: <json>\n\n` frames.
 */
import {
  allocateSlug,
  allChapters,
  chapterOrdinal,
  deleteTarget,
  ensureRoot,
  findChapter,
  listTargets,
  loadTarget,
  probeWrite,
  ROOT,
  readDoc,
  readSection,
  saveTarget,
  syncDoubts,
  syncOverview,
  writeDoc,
  writeSection,
  targetDir,
} from './store.js'
import { promises as fsPromises } from 'node:fs'
import pathModule from 'node:path'
import { collectResearch } from './research.js'
import { completeJson, createLlm, parseJson, usageTokens } from './llm.js'
import {
  normalizeChains,
  normalizeClarify,
  normalizeDigest,
  normalizeFeedback,
  normalizePass,
  normalizeQuiz,
} from './normalize.js'
import * as P from './prompts.js'

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function ok(value) {
  return json({ ok: true, value })
}

function fail(code, message, status = 200) {
  return json({ ok: false, error: { code, message } }, status)
}

function toFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : 'learnchain/internal'
  return fail(code, error?.message ?? String(error))
}

function requireString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    const error = new Error(`缺少参数 ${name}`)
    error.code = 'learnchain/bad-request'
    throw error
  }
  return value.trim()
}

function streamResponse(run) {
  const encoder = new TextEncoder()
  const abort = new AbortController()
  const body = new ReadableStream({
    start(controller) {
      let closed = false
      const send = (event) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        } catch {
          closed = true
        }
      }
      ;(async () => {
        try {
          await run(send, abort.signal)
        } catch (error) {
          if (!abort.signal.aborted) send({ type: 'error', message: error?.message ?? String(error) })
        } finally {
          send({ type: 'done' })
          closed = true
          try {
            controller.close()
          } catch {
            /* already closed */
          }
        }
      })()
    },
    cancel() {
      abort.abort()
    },
  })
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  })
}

/* ------------------------------------------------------------------ */
/* chain helpers                                                       */
/* ------------------------------------------------------------------ */

/** Stable ids: assign only where missing, never renumber (the client holds ids). */
function ensureIds(chain) {
  const used = new Set()
  let linkCounter = 0
  let chapterCounter = 0
  const free = (prefix) => {
    for (;;) {
      const candidate = prefix === 'c' ? `c${++linkCounter}` : `ch${++chapterCounter}`
      if (!used.has(candidate)) return candidate
    }
  }
  for (const link of chain.chains ?? []) {
    if (typeof link.id !== 'string' || link.id === '' || used.has(link.id)) {
      const original = link.id
      let candidate = free('c')
      while (used.has(candidate)) candidate = free('c')
      link.id = candidate
      void original
    }
    used.add(link.id)
    for (const chapter of link.chapters ?? []) {
      if (typeof chapter.id !== 'string' || chapter.id === '' || used.has(chapter.id)) {
        chapter.id = free('ch')
      }
      used.add(chapter.id)
      if (!Array.isArray(chapter.sections) || chapter.sections.length === 0) {
        chapter.sections = [{ id: 's1', title: chapter.title }]
      }
      if (typeof chapter.status !== 'string') chapter.status = 'locked'
      if (!Array.isArray(chapter.quiz)) chapter.quiz = []
    }
  }
  const first = chain.chains?.[0]?.chapters?.[0]
  if (first && first.status === 'locked') first.status = 'available'
  return chain
}

function nextLocked(chain) {
  const flat = allChapters(chain).map(({ chapter }) => chapter)
  for (let index = 0; index < flat.length; index += 1) {
    const chapter = flat[index]
    if (chapter.status === 'mastered') continue
    if (chapter.status === 'available' || chapter.status === 'learning') return chapter
    return null
  }
  return null
}

function unlockNext(chain, chapterId) {
  const flat = allChapters(chain).map(({ chapter }) => chapter)
  const index = flat.findIndex((chapter) => chapter.id === chapterId)
  if (index < 0) return null
  const next = flat[index + 1] ?? null
  if (next && next.status === 'locked') next.status = 'available'
  return next
}

function bumpTokens(chain, kind, usage) {
  const amount = usageTokens(usage)
  if (amount <= 0) return 0
  chain.tokens = chain.tokens ?? {}
  chain.tokens[kind] = (chain.tokens[kind] ?? 0) + amount
  return amount
}

/** Models sometimes wrap the whole answer in one code fence; unwrap it. */
function stripOuterFence(raw) {
  const text = String(raw ?? '').trim()
  const fenced = text.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/)
  return (fenced === null ? text : fenced[1]).trim()
}

function guessKind(input) {
  const text = String(input)
  if (/[,\u3001]|以及|和|入门到|从.+到|学会|掌握|系统学|整个|全[部套]/.test(text)) return 'goal'
  if (text.length > 22) return 'goal'
  return 'concept'
}

function slugFromInput(input) {
  return String(input).replace(/[《》"“”]/g, '').slice(0, 40).trim()
}

/* ------------------------------------------------------------------ */
/* routes                                                              */
/* ------------------------------------------------------------------ */

export function createApi({ ctx, config }) {
  const llm = createLlm(ctx, config)
  const disposers = []
  const locks = new Map()

  function register(path, handler, methods = ['POST']) {
    const route = {
      path,
      methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const body = request.method === 'GET' ? {} : await readBody(request)
          return await handler(body, request)
        } catch (error) {
          return toFailure(error)
        }
      },
    }
    const disposer = ctx.connection.fetch.register(route)
    disposers.push(disposer)
  }

  async function readBody(request) {
    try {
      const text = await request.text()
      if (text === '') return {}
      return JSON.parse(text)
    } catch {
      const error = new Error('请求体不是合法 JSON')
      error.code = 'learnchain/bad-request'
      throw error
    }
  }

  /** Serializes mutations of one learning target. */
  async function withChain(slug, mutate) {
    const key = String(slug)
    const previous = locks.get(key) ?? Promise.resolve()
    let release
    const current = new Promise((resolve) => {
      release = resolve
    })
    locks.set(key, previous.then(() => current))
    await previous
    try {
      const chain = await loadTarget(requireString(slug, 'slug'))
      if (chain === null) {
        const error = new Error(`找不到学习目标：${slug}`)
        error.code = 'learnchain/not-found'
        throw error
      }
      const result = await mutate(chain)
      await saveTarget(chain)
      return result
    } finally {
      release()
      if (locks.get(key) === current) locks.delete(key)
    }
  }

  /* --------------------------- library --------------------------- */

  register('/api/learnchain/list', async () => ok({ targets: await listTargets(), root: await ensureRoot() }))

  register('/api/learnchain/open', async (body) => {
    const chain = await loadTarget(requireString(body.slug, 'slug'))
    if (chain === null) {
      const error = new Error(`找不到学习目标：${body.slug}`)
      error.code = 'learnchain/not-found'
      throw error
    }
    return ok({ chain })
  })

  register('/api/learnchain/delete', async (body) => {
    await deleteTarget(requireString(body.slug, 'slug'))
    return ok({ deleted: true })
  })

  register('/api/learnchain/file', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const name = requireString(body.name, 'name')
    const text = await readDoc(slug, name)
    return ok({ text })
  })

  /* --------------------------- clarify ---------------------------- */

  register('/api/learnchain/clarify', async (body) => {
    const input = requireString(body.input, 'input')
    const prompt = P.clarifyPrompt(input)
    const result = await completeJson(llm, {
      prompt,
      kind: 'fast',
      maxTokens: 1600,
      temperature: 0.4,
      effort: 'low',
      timeoutMs: 90000,
    })
    const normalized = normalizeClarify(result.parsed)
    if (normalized.questions.length === 0) {
      return ok({ kind: guessKind(input), questions: [], degraded: true, tokens: usageTokens(result.usage) })
    }
    return ok({
      kind: normalized.kind,
      questions: normalized.questions,
      degraded: false,
      tokens: usageTokens(result.usage),
    })
  })

  /* ------------------------ research + path ----------------------- */

  register('/api/learnchain/start', async (body) => {
    const input = requireString(body.input, 'input')
    const intake = body.intake && typeof body.intake === 'object' ? body.intake : {}
    const kind = body.kind === 'goal' ? 'goal' : 'concept'
    const length = ['short', 'medium', 'long'].includes(body.length) ? body.length : 'medium'

    return streamResponse(async (send, signal) => {
      const title = slugFromInput(input)
      const slug = await allocateSlug(title)
      const chain = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        slug,
        title,
        kind,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        intake,
        research: null,
        chains: [],
        branches: [],
        doubts: [],
        tokens: {},
        settings: { length },
        cursor: null,
      }

      send({ type: 'phase', phase: 'research', message: '开始联网搜索资料…' })
      let research = null
      let material = ''
      let sources = []
      let degraded = false
      try {
        const collected = await collectResearch({
          ctx,
          topic: input,
          signal,
          // Research internals stay on the Host: the panel only shows a coarse stage.
          onProgress: () => {},
        })
        material = collected.material
        sources = collected.sources
        degraded = collected.degraded
      } catch (error) {
        degraded = true
        send({ type: 'phase', phase: 'research', message: '资料不太好找，换个方式继续' })
      }

      send({ type: 'phase', phase: 'digest', message: '提炼学习素材…' })
      if (material !== '') {
        try {
          const prompt = P.digestPrompt({ input, intake, material })
          const result = await completeJson(llm, {
            prompt,
            kind: 'strong',
            maxTokens: 4000,
            effort: 'low',
            timeoutMs: 120000,
            signal,
          })
          bumpTokens(chain, 'research', result.usage)
          const digest = normalizeDigest(result.parsed)
          if (digest !== null) research = { ...digest, sources }
          if (digest === null || (digest.summary === '' && digest.pitfalls.length === 0)) {
            // Details stay in the server log; the panel never shows model output.
            send({ type: 'phase', phase: 'digest', message: '正在整理资料…' })
          }
        } catch (error) {
          send({ type: 'phase', phase: 'digest', message: '资料整理不太顺，继续往下走' })
        }
      }
      if (research === null) {
        research = {
          summary: '',
          howOthersLearn: [],
          pitfalls: [],
          order: [],
          notes: [],
          sources,
          degraded: true,
        }
      }
      chain.research = research

      send({ type: 'phase', phase: 'path', message: '设计学习链…' })
      const pathPrompt = P.pathPrompt({ input, intake, research, kind })
      const pathResult = await completeJson(llm, {
        prompt: pathPrompt,
        kind: 'strong',
        maxTokens: 4000,
        effort: 'low',
        timeoutMs: 120000,
        signal,
      })
      bumpTokens(chain, 'path', pathResult.usage)
      const chains = normalizeChains(pathResult.parsed)
      if (chains.length === 0) {
        const error = new Error('这次没排出可用的学习链，再点一次「开始」重试。')
        error.code = 'learnchain/path-failed'
        throw error
      }
      chain.chains = chains.map((link) => ({
        title: link.title,
        chapters: link.chapters.map((chapter) => ({
          title: chapter.title,
          why: chapter.why,
          minutes: chapter.minutes,
          sections: [],
          quiz: [],
          status: 'locked',
          masteredAt: null,
        })),
      }))

      ensureIds(chain)
      const first = chain.chains[0]?.chapters?.[0]
      chain.cursor = first ? { chainId: chain.chains[0].id, chapterId: first.id, sectionId: 's1' } : null
      await saveTarget(chain)
      await syncOverview(chain)
      await syncDoubts(chain)
      send({ type: 'chain', chain, degraded })
    })
  })

  /* ---------------------------- lesson --------------------------- */

  register('/api/learnchain/lesson', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const chapterId = requireString(body.chapterId, 'chapterId')
    const regenerate = body.regenerate === true

    return streamResponse(async (send, signal) => {
      const chain = await loadTarget(slug)
      if (chain === null) throw Object.assign(new Error('找不到学习目标'), { code: 'learnchain/not-found' })
      const found = findChapter(chain, chapterId)
      if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
      const { chapter } = found
      if (chapter.status === 'locked') {
        throw Object.assign(new Error('这一章还没解锁，先学完前一章'), { code: 'learnchain/locked' })
      }
      const section = chapter.sections?.[0] ?? { id: 's1', title: chapter.title }
      chapter.sections = [section]

      if (!regenerate) {
        const existing = await readSection(chain, chapter, section, 0)
        if (existing !== null && existing.trim() !== '') {
          if (chapter.status === 'available') chapter.status = 'learning'
          chain.cursor = { chainId: found.link.id, chapterId: chapter.id, sectionId: section.id }
          await saveTarget(chain)
          send({ type: 'cached', text: existing })
          return
        }
      }

      if (chapter.status === 'available') chapter.status = 'learning'
      chain.cursor = { chainId: found.link.id, chapterId: chapter.id, sectionId: section.id }
      await saveTarget(chain)
      send({ type: 'start', chapter: { id: chapter.id, title: chapter.title, why: chapter.why, ordinal: chapterOrdinal(chain, chapter.id), total: allChapters(chain).length } })

      const flat = allChapters(chain).map((item) => item.chapter)
      const position = flat.findIndex((item) => item.id === chapter.id)
      let previousTail = ''
      if (position > 0) {
        const previous = flat[position - 1]
        const previousSection = previous.sections?.[0]
        const previousBody = previousSection ? await readSection(chain, previous, previousSection, 0) : null
        if (previousBody !== null) previousTail = previousBody.trim().slice(-600)
      }

      const prompt = P.lessonPrompt({
        chain,
        chapter,
        section,
        sectionIndex: 0,
        sectionCount: 1,
        length: chain.settings?.length ?? 'medium',
        research: chain.research,
        previousTail,
      })
      const result = await llm.complete({
        system: prompt.system,
        user: prompt.user,
        kind: 'strong',
        maxTokens: 4000,
        timeoutMs: 240000,
        signal,
        onText: (delta) => send({ type: 'delta', text: delta }),
      })
      let text = stripOuterFence(result.text)
      if (text === '') throw Object.assign(new Error('模型没有返回正文'), { code: 'learnchain/empty' })
      if (regenerate) {
        const previous = await readSection(chain, chapter, section, 0)
        if (previous !== null && previous.trim() !== '') {
          text = `${text}\n\n---\n\n## 旧版（重新生成前）\n\n${previous}`
        }
      }
      await writeSection(chain, chapter, section, 0, text)
      bumpTokens(chain, 'lesson', result.usage)
      await saveTarget(chain)
      send({ type: 'saved', file: section.file, tokens: usageTokens(result.usage) })
    })
  })

  /* ----------------------------- quiz ---------------------------- */

  register('/api/learnchain/quiz', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const chapterId = requireString(body.chapterId, 'chapterId')
    return withChain(slug, async (chain) => {
      const found = findChapter(chain, chapterId)
      if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
      const { chapter } = found
      if (!Array.isArray(chapter.quiz) || chapter.quiz.length === 0) {
        const section = chapter.sections?.[0] ?? { id: 's1', title: chapter.title }
        const bodyText = (await readSection(chain, chapter, section, 0)) ?? ''
        if (bodyText.trim() === '') throw Object.assign(new Error('这一章还没有正文'), { code: 'learnchain/no-body' })
        const prompt = P.quizPrompt({ chapter, body: bodyText })
        const result = await completeJson(llm, {
          prompt,
          kind: 'fast',
          maxTokens: 3000,
          temperature: 0.5,
          effort: 'low',
          timeoutMs: 120000,
        })
        bumpTokens(chain, 'quiz', result.usage)
        chapter.quiz = normalizeQuiz(result.parsed)
        if (chapter.quiz.length === 0) {
          chain.lastQuizDebug = {
            at: Date.now(),
            attempts: result.attempts ?? 1,
            reasoningChars: result.reasoningChars ?? 0,
            finishReason: result.finishReason ?? null,
            raw: String(result.firstRaw ?? result.text ?? '').slice(0, 900),
            parsed: result.parsed === null ? null : String(JSON.stringify(result.parsed)).slice(0, 400),
          }
        }
      }
      if (chapter.quiz.length === 0) {
        const debug = chain.lastQuizDebug
        const hint = debug === undefined ? '' : `（finish=${debug.finishReason ?? '?'} reasoning=${debug.reasoningChars ?? 0} 字）`
        const error = new Error(`模型这次没能出出可用的题${hint}，点「读完了，来检验」再试一次`)
        error.code = 'learnchain/quiz-empty'
        throw error
      }
      return ok({ quiz: chapter.quiz, debug: chain.lastQuizDebug ?? null })
    })
  })

  /* ---------------------------- grade ---------------------------- */

  register('/api/learnchain/grade', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const chapterId = requireString(body.chapterId, 'chapterId')
    const questionId = requireString(body.questionId, 'questionId')
    const answer = typeof body.answer === 'string' ? body.answer : ''

    const chain = await loadTarget(slug)
    if (chain === null) throw Object.assign(new Error('找不到学习目标'), { code: 'learnchain/not-found' })
    const found = findChapter(chain, chapterId)
    if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
    const question = (found.chapter.quiz ?? []).find((item) => item.id === questionId)
    if (!question) throw Object.assign(new Error('找不到题目'), { code: 'learnchain/not-found' })

    if (question.type === 'single') {
      const index = Number.parseInt(answer, 10)
      const pass = index === question.answer
      return ok({
        pass,
        feedback: pass
          ? question.explain || '答对了。'
          : `不对。正确选项是「${question.options?.[question.answer] ?? ''}」。${question.explain ?? ''}`,
        missing: [],
      })
    }

    if (answer.trim() === '') return ok({ pass: false, feedback: '还没写答案。', missing: [] })
    const prompt = P.gradePrompt({ stem: question.stem, rubric: question.rubric, answer })
    const result = await completeJson(llm, {
      prompt,
      kind: 'fast',
      maxTokens: 1500,
      temperature: 0.2,
      effort: 'low',
      timeoutMs: 90000,
    })
    await withChain(slug, async (fresh) => {
      bumpTokens(fresh, 'grade', result.usage)
      return null
    })
    if (result.parsed === null) {
      return ok({ pass: true, feedback: result.text.trim().slice(0, 400), missing: [], degraded: true })
    }
    return ok({
      pass: normalizePass(result.parsed),
      feedback: normalizeFeedback(result.parsed),
      missing: Array.isArray(result.parsed.missing) ? result.parsed.missing.map(String) : [],
    })
  })

  /* --------------------------- classify -------------------------- */

  register('/api/learnchain/classify', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const chapterId = typeof body.chapterId === 'string' ? body.chapterId : ''
    const text = requireString(body.text, 'text')
    const mode = body.mode === 'quiz' ? 'quiz' : 'reading'

    const chain = await loadTarget(slug)
    const found = chapterId === '' ? null : findChapter(chain ?? { chains: [] }, chapterId)
    const prompt = P.classifyPrompt({
      text,
      mode,
      chapterTitle: found?.chapter?.title ?? '',
    })
    const result = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      kind: 'fast',
      maxTokens: 400,
      temperature: 0,
      effort: 'low',
      timeoutMs: 45000,
    })
    const parsed = parseJson(result.text)
    const intent = ['answer', 'question', 'continue', 'other'].includes(parsed?.intent)
      ? parsed.intent
      : 'other'
    const confidence = typeof parsed?.confidence === 'number' ? parsed.confidence : 0.5
    await withChain(slug, async (fresh) => {
      bumpTokens(fresh, 'grade', result.usage)
      return null
    })
    return ok({ intent, confidence })
  })

  /* ----------------------------- ask ----------------------------- */

  register('/api/learnchain/ask', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const chapterId = requireString(body.chapterId, 'chapterId')
    const question = requireString(body.question, 'question')

    return streamResponse(async (send, signal) => {
      const chain = await loadTarget(slug)
      if (chain === null) throw Object.assign(new Error('找不到学习目标'), { code: 'learnchain/not-found' })
      const found = findChapter(chain, chapterId)
      if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
      const { chapter } = found
      const section = chapter.sections?.[0] ?? { id: 's1', title: chapter.title }
      const context = (await readSection(chain, chapter, section, 0)) ?? ''

      const branch = {
        id: `b${(chain.branches ?? []).length + 1}`,
        chapterId,
        chapterTitle: chapter.title,
        question,
        answer: '',
        status: 'pending',
        createdAt: Date.now(),
      }
      chain.branches = [...(chain.branches ?? []), branch]
      const doubt = {
        id: `d${(chain.doubts ?? []).length + 1}`,
        chapterId,
        chapterTitle: chapter.title,
        text: question,
        answer: '',
        from: 'branch',
        branchId: branch.id,
        resolved: false,
        createdAt: Date.now(),
      }
      chain.doubts = [...(chain.doubts ?? []), doubt]
      await saveTarget(chain)
      send({ type: 'branch', branchId: branch.id, doubtId: doubt.id })

      // Optional top-up search when the question mentions a fact the chapter may not cover.
      let material = ''
      const wantsFacts = /论文|研究|数据|多少|哪一年|谁|例子|案例|最新|公式|定理/.test(question)
      if (wantsFacts) {
        try {
          send({ type: 'phase', phase: 'search', message: '查一下' })
          const collected = await collectResearch({
            ctx,
            topic: `${chain.title} ${question}`.slice(0, 120),
            signal,
            onProgress: () => {},
          })
          material = collected.material.slice(0, 6000)
        } catch {
          material = ''
        }
      }

      const prompt = P.branchPrompt({ question, chain, chapter, body: context, material })
      const result = await llm.complete({
        system: prompt.system,
        user: prompt.user,
        kind: 'strong',
        maxTokens: 1200,
        timeoutMs: 120000,
        signal,
        onText: (delta) => send({ type: 'delta', text: delta }),
      })
      const answer = result.text.trim()
      await withChain(slug, async (fresh) => {
        const savedBranch = (fresh.branches ?? []).find((item) => item.id === branch.id)
        if (savedBranch) {
          savedBranch.answer = answer
          savedBranch.status = 'answered'
        }
        const savedDoubt = (fresh.doubts ?? []).find((item) => item.id === doubt.id)
        if (savedDoubt) savedDoubt.answer = answer
        bumpTokens(fresh, 'branch', result.usage)
        return null
      })
      await syncDoubts(await loadTarget(slug))
      send({ type: 'saved', branchId: branch.id })
    })
  })

  /* --------------------------- progress -------------------------- */

  register('/api/learnchain/progress', async (body) => {
    const slug = requireString(body.slug, 'slug')
    return withChain(slug, async (chain) => {
      const chapterId = typeof body.chapterId === 'string' ? body.chapterId : ''
      const action = typeof body.action === 'string' ? body.action : 'cursor'

      if (action === 'mastered') {
        const found = findChapter(chain, chapterId)
        if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
        found.chapter.status = 'mastered'
        found.chapter.masteredAt = Date.now()
        const next = unlockNext(chain, chapterId)
        chain.cursor = next
          ? { chainId: chain.chains.find((link) => link.chapters.includes(next))?.id, chapterId: next.id, sectionId: 's1' }
          : { chainId: found.link.id, chapterId: found.chapter.id, sectionId: 's1' }
        if (found.chapter.status !== 'mastered') found.chapter.status = 'mastered'
      } else if (action === 'cursor') {
        const found = findChapter(chain, chapterId)
        if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
        if (found.chapter.status === 'locked') throw Object.assign(new Error('这一章还没解锁'), { code: 'learnchain/locked' })
        if (found.chapter.status === 'available') found.chapter.status = 'learning'
        chain.cursor = { chainId: found.link.id, chapterId: found.chapter.id, sectionId: 's1' }
      } else if (action === 'length') {
        const length = ['short', 'medium', 'long'].includes(body.length) ? body.length : 'medium'
        chain.settings = { ...(chain.settings ?? {}), length }
      } else if (action === 'resolveDoubt') {
        const doubt = (chain.doubts ?? []).find((item) => item.id === body.doubtId)
        if (doubt) doubt.resolved = body.resolved !== false
      } else if (action === 'addDoubt') {
        const text = requireString(body.text, 'text')
        chain.doubts = [
          ...(chain.doubts ?? []),
          {
            id: `d${(chain.doubts ?? []).length + 1}`,
            chapterId,
            chapterTitle: findChapter(chain, chapterId)?.chapter?.title ?? '',
            text,
            answer: '',
            from: 'manual',
            resolved: false,
            createdAt: Date.now(),
          },
        ]
      }

      await syncOverview(chain)
      await syncDoubts(chain)
      const masteredAll =
        allChapters(chain).length > 0 &&
        allChapters(chain).every(({ chapter }) => chapter.status === 'mastered')
      return ok({ chain, masteredAll })
    })
  })

  /* ---------------------------- edit ----------------------------- */

  register('/api/learnchain/edit', async (body) => {
    const slug = requireString(body.slug, 'slug')
    const action = requireString(body.action, 'action')
    return withChain(slug, async (chain) => {
      const chapterId = typeof body.chapterId === 'string' ? body.chapterId : ''
      if (action === 'removeChapter') {
        for (const link of chain.chains ?? []) {
          const index = link.chapters.findIndex((chapter) => chapter.id === chapterId)
          if (index >= 0) {
            link.chapters.splice(index, 1)
            break
          }
        }
        chain.chains = (chain.chains ?? []).filter((link) => link.chapters.length > 0)
        ensureIds(chain)
        const firstChapter = chain.chains?.[0]?.chapters?.[0]
        if (chain.cursor?.chapterId === chapterId || chain.cursor?.chapterId === undefined) {
          chain.cursor = firstChapter
            ? { chainId: chain.chains[0].id, chapterId: firstChapter.id, sectionId: 's1' }
            : null
        }
      } else if (action === 'renameChapter') {
        const found = findChapter(chain, chapterId)
        if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
        found.chapter.title = requireString(body.title, 'title').slice(0, 60)
      } else if (action === 'addChapter') {
        const title = requireString(body.title, 'title').slice(0, 60)
        const target = typeof body.afterChapterId === 'string' ? findChapter(chain, body.afterChapterId) : null
        const link =
          target?.link ??
          (chain.chains ?? [])[Math.max(0, (chain.chains ?? []).length - 1)] ??
          { title: '补充章节', chapters: [] }
        if (!chain.chains || chain.chains.length === 0) chain.chains = [link]
        const chapter = {
          title,
          why: typeof body.why === 'string' ? body.why : '',
          minutes: 10,
          sections: [],
          quiz: [],
          status: 'available',
          masteredAt: null,
        }
        if (target === null) {
          link.chapters.push(chapter)
        } else {
          const index = link.chapters.indexOf(target.chapter)
          link.chapters.splice(index + 1, 0, chapter)
        }
        ensureIds(chain)
      } else if (action === 'moveChapter') {
        const direction = body.direction === 'up' ? -1 : 1
        const flat = allChapters(chain)
        const index = flat.findIndex(({ chapter }) => chapter.id === chapterId)
        const swapIndex = index + direction
        if (index >= 0 && swapIndex >= 0 && swapIndex < flat.length) {
          const a = flat[index]
          const b = flat[swapIndex]
          if (a.link === b.link) {
            const list = a.link.chapters
            const ia = list.indexOf(a.chapter)
            const ib = list.indexOf(b.chapter)
            list[ia] = b.chapter
            list[ib] = a.chapter
          } else {
            const listA = a.link.chapters
            const listB = b.link.chapters
            listA[listA.indexOf(a.chapter)] = b.chapter
            listB[listB.indexOf(b.chapter)] = a.chapter
          }
          ensureIds(chain)
        }
      } else if (action === 'resetChapter') {
        const found = findChapter(chain, chapterId)
        if (found === null) throw Object.assign(new Error('找不到章节'), { code: 'learnchain/not-found' })
        found.chapter.sections = []
        found.chapter.quiz = []
        found.chapter.status = 'available'
        found.chapter.masteredAt = null
      } else {
        throw Object.assign(new Error(`未知操作：${action}`), { code: 'learnchain/bad-request' })
      }
      await syncOverview(chain)
      return ok({ chain })
    })
  })

  /* --------------------------- summary --------------------------- */

  register('/api/learnchain/summary', async (body) => {
    const slug = requireString(body.slug, 'slug')
    return streamResponse(async (send, signal) => {
      const chain = await loadTarget(slug)
      if (chain === null) throw Object.assign(new Error('找不到学习目标'), { code: 'learnchain/not-found' })
      const chapters = []
      for (const { chapter } of allChapters(chain)) {
        const section = chapter.sections?.[0]
        const body = section ? await readSection(chain, chapter, section, 0) : null
        chapters.push({ title: chapter.title, body: body ?? '' })
      }
      const prompt = P.summaryPrompt({ chain, chapters })
      const result = await llm.complete({
        system: prompt.system,
        user: prompt.user,
        kind: 'strong',
        maxTokens: 4000,
        timeoutMs: 240000,
        signal,
        onText: (delta) => send({ type: 'delta', text: delta }),
      })
      const text = stripOuterFence(result.text)
      const doubtLines = (chain.doubts ?? [])
        .map((doubt) => `- ${doubt.text}${doubt.answer ? `\n  > ${doubt.answer.split('\n')[0]}` : ''}`)
        .join('\n')
      const full = `${text}\n\n---\n\n## 你问过的问题\n\n${doubtLines === '' ? '（没有记录）' : doubtLines}`
      await writeDoc(slug, '总结.md', `${full}\n`)
      await withChain(slug, async (fresh) => {
        bumpTokens(fresh, 'summary', result.usage)
        return null
      })
      send({ type: 'saved', file: '总结.md' })
    })
  })

  /* ------------------------- stream probe ------------------------ */

  register('/api/learnchain/stream-probe', async () =>
    streamResponse(async (send, signal) => {
      for (let index = 1; index <= 5; index += 1) {
        if (signal.aborted) return
        send({ type: 'tick', index, at: Date.now() })
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
    }),
  )

  /* ---------------------------- hello ---------------------------- */

  /**
   * The browser half reports what it can see (module loaded, panel mounted,
   * viewport, frame clearance, JS errors). Written to a file so the environment
   * can be inspected from outside the app.
   */
  register('/api/learnchain/hello', async (body) => {
    try {
      const file = pathModule.join(ROOT, '.client-log.jsonl')
      const entry = {
        at: new Date().toISOString(),
        event: typeof body.event === 'string' ? body.event.slice(0, 40) : 'unknown',
        env: body.env && typeof body.env === 'object' ? body.env : undefined,
        detail: typeof body.detail === 'string' ? body.detail.slice(0, 600) : undefined,
      }
      await fsPromises.mkdir(ROOT, { recursive: true })
      await fsPromises.appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8')
      const text = await fsPromises.readFile(file, 'utf8')
      if (text.length > 200000) await fsPromises.writeFile(file, text.slice(-100000), 'utf8')
    } catch {
      /* logging must never break the panel */
    }
    return ok({})
  })

  /* --------------------------- feedback -------------------------- */

  /**
   * Debug channel: the panel writes review notes here, the agent reads the file
   * and answers by appending a reply record. Notes and replies fold into one
   * list keyed by note id.
   */
  register('/api/learnchain/feedback', async (body) => {
    try {
      const file = pathModule.join(ROOT, '.feedback.jsonl')
      const at = new Date().toISOString()
      let record
      if (body.kind === 'reply' && typeof body.target === 'string') {
        record = {
          kind: 'reply',
          at,
          id: `r${Date.now().toString(36)}`,
          target: body.target.slice(0, 40),
          text: String(body.text ?? '').slice(0, 4000),
          done: body.done !== false,
        }
      } else {
        record = {
          kind: 'note',
          at,
          id: `f${Date.now().toString(36)}`,
          step: String(body.step ?? '').slice(0, 40),
          tag: String(body.tag ?? '').slice(0, 20),
          text: String(body.text ?? '').slice(0, 4000),
          context: body.context && typeof body.context === 'object' ? body.context : {},
        }
      }
      await fsPromises.mkdir(ROOT, { recursive: true })
      await fsPromises.appendFile(file, `${JSON.stringify(record)}\n`, 'utf8')
      return ok({ saved: true, id: record.id })
    } catch (error) {
      return fail('learnchain/feedback-failed', error?.message ?? String(error))
    }
  })

  register('/api/learnchain/feedback-list', async () => {
    try {
      const file = pathModule.join(ROOT, '.feedback.jsonl')
      const text = await fsPromises.readFile(file, 'utf8')
      const notes = new Map()
      const order = []
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        let record
        try {
          record = JSON.parse(line)
        } catch {
          continue
        }
        if (record.kind === 'note') {
          notes.set(record.id, { ...record, reply: null, done: false })
          order.push(record.id)
        } else if (record.kind === 'reply' && notes.has(record.target)) {
          const note = notes.get(record.target)
          note.reply = record.text
          note.done = record.done === true
        }
      }
      const list = order
        .map((id) => notes.get(id))
        .filter(Boolean)
        .slice(-40)
        .reverse()
      return ok({ notes: list, file })
    } catch {
      return ok({ notes: [], file: pathModule.join(ROOT, '.feedback.jsonl') })
    }
  })

  /* -------------------------- diagnose --------------------------- */

  register('/api/learnchain/diagnose', async () => {
    const checks = []

    try {
      const selection = llm.defaultSelection()
      checks.push({ name: '模型', ok: true, detail: `${selection.provider} / ${selection.model}` })
    } catch (error) {
      checks.push({ name: '模型', ok: false, detail: error?.message ?? String(error) })
    }

    const llmService = (() => {
      try {
        return ctx.get('llm')
      } catch {
        return undefined
      }
    })()
    checks.push({
      name: '模型服务',
      ok: Boolean(llmService && typeof llmService.stream === 'function'),
      detail: llmService === undefined ? 'llm 服务没有挂载' : '可用',
    })

    const webService = (() => {
      try {
        return ctx.get('web')
      } catch {
        return undefined
      }
    })()
    const webOk = Boolean(webService && typeof webService.search === 'function')
    let webDetail = '不可用（会退化成只用模型知识生成路径）'
    if (webOk) {
      try {
        const collected = await webService.search({ query: 'test', maxResults: 1 })
        webDetail = `可用（测试搜索返回 ${collected?.sources?.length ?? 0} 条）`
      } catch (error) {
        webDetail = `搜索失败：${error?.message ?? error}`
      }
    }
    checks.push({ name: '联网搜索', ok: webOk, detail: webDetail })

    try {
      const root = await probeWrite()
      checks.push({ name: '写入学习目录', ok: true, detail: root })
    } catch (error) {
      checks.push({ name: '写入学习目录', ok: false, detail: error?.message ?? String(error) })
    }

    try {
      const targets = await listTargets()
      checks.push({ name: '学习库', ok: true, detail: `${targets.length} 个学习目标` })
    } catch (error) {
      checks.push({ name: '学习库', ok: false, detail: error?.message ?? String(error) })
    }

    let clientLog = []
    try {
      const text = await fsPromises.readFile(pathModule.join(ROOT, '.client-log.jsonl'), 'utf8')
      clientLog = text
        .trim()
        .split('\n')
        .filter((line) => line.trim() !== '')
        .slice(-12)
        .map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return { at: '', event: 'unparsed', detail: line.slice(0, 120) }
          }
        })
    } catch {
      clientLog = []
    }

    return ok({ checks, root: ROOT, version: '0.1.0', clientLog })
  })

  /* ---------------------------- ping ----------------------------- */

  register('/api/learnchain/ping', async () =>
    ok({ ready: true, root: await ensureRoot(), version: '0.1.0' }))

  return {
    dispose() {
      for (const disposer of disposers) {
        try {
          void disposer()
        } catch {
          /* ignore */
        }
      }
      disposers.length = 0
    },
    rootDir: targetDir,
  }
}
