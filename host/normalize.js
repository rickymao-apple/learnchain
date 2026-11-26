/**
 * Model output is not a contract. These normalizers accept the shapes a real
 * model actually produces (aliases, bare strings, letter answers, 1-based
 * indexes) and turn them into the one shape the rest of the plugin uses.
 */

function pick(value, ...keys) {
  for (const key of keys) {
    const candidate = value?.[key]
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return ''
}

function firstArray(...candidates) {
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length > 0) return candidate
  }
  return null
}

const MAX_CHAPTERS = 24

/** Accepts {chains|learningPath|path|units|chain} or a bare chapter list. */
export function normalizeChains(parsed) {
  if (parsed === null || parsed === undefined) return []
  let links = firstArray(
    parsed?.chains,
    parsed?.learningPath,
    parsed?.learning_path,
    parsed?.path,
    parsed?.units,
    parsed?.chain,
    parsed?.stages,
  )
  if (links === null && Array.isArray(parsed?.chapters)) {
    links = [{ title: '学习路径', chapters: parsed.chapters }]
  }
  if (links === null && Array.isArray(parsed)) links = parsed
  if (links === null) return []

  const out = []
  for (const link of links) {
    const chapterSource =
      firstArray(link?.chapters, link?.steps, link?.sections, link?.items) ??
      (Array.isArray(link) ? link : null)
    if (chapterSource === null) continue
    const chapters = []
    for (const chapter of chapterSource) {
      if (chapters.length >= MAX_CHAPTERS) break
      if (typeof chapter === 'string') {
        const title = chapter.trim()
        if (title !== '') chapters.push({ title: title.slice(0, 60), why: '', minutes: 10 })
        continue
      }
      if (!chapter || typeof chapter !== 'object') continue
      const title = pick(chapter, 'title', 'name', 'heading', 'chapter', 'topic', 'label')
      if (title === '') continue
      const why = pick(chapter, 'why', 'reason', 'goal', 'purpose', 'description', 'summary')
      const rawMinutes = chapter.minutes ?? chapter.duration ?? chapter.minutesEstimate ?? chapter.min
      const minutes = typeof rawMinutes === 'number' ? rawMinutes : Number.parseInt(String(rawMinutes ?? ''), 10)
      chapters.push({
        title: title.slice(0, 60),
        why: why.slice(0, 160),
        minutes: Number.isFinite(minutes) ? Math.min(60, Math.max(3, Math.round(minutes))) : 10,
      })
    }
    if (chapters.length === 0) continue
    out.push({
      title: pick(link, 'title', 'name', 'heading', 'label') || `第 ${out.length + 1} 条链`,
      chapters,
    })
  }
  return out
}

export function normalizeAnswerIndex(value, optionCount) {
  const upperBound = Math.max(1, optionCount || 4)
  if (typeof value === 'number' && Number.isFinite(value)) {
    const index = Math.round(value)
    if (index >= 0 && index < upperBound) return index
    if (index >= 1 && index <= upperBound) return index - 1
    return 0
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    const letter = trimmed.match(/(?:选项|option)?\s*([A-Da-d])\b/)
    if (letter) return Math.min(upperBound - 1, Math.max(0, letter[1].toUpperCase().charCodeAt(0) - 65))
    const number = Number.parseInt(trimmed, 10)
    if (Number.isFinite(number)) return normalizeAnswerIndex(number, upperBound)
  }
  return 0
}

/** Accepts {quiz|questions} or a bare list; drops items without a stem. */
export function normalizeQuiz(parsed) {
  const items = firstArray(parsed?.quiz, parsed?.questions, parsed?.checks, Array.isArray(parsed) ? parsed : null)
  if (items === null) return []
  const out = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const stem = pick(item, 'stem', 'question', 'prompt', 'text')
    if (stem === '') continue
    const options = Array.isArray(item.options) ? item.options.map((option) => String(option)) : []
    const declaredType = typeof item.type === 'string' ? item.type.toLowerCase() : ''
    const type = declaredType === 'open' || declaredType === 'short' || declaredType === 'free' || options.length < 2 ? 'open' : 'single'
    out.push({
      id: `q${out.length + 1}`,
      type,
      stem,
      options,
      answer: normalizeAnswerIndex(item.answer ?? item.correct ?? item.correctIndex ?? item.correctOption, options.length),
      explain: pick(item, 'explain', 'explanation', 'rationale', 'why'),
      rubric: pick(item, 'rubric', 'criteria', 'grading', 'expectation'),
    })
    if (out.length >= 4) break
  }
  return out
}

/** Accepts boolean, "true"/"是"/"通过", or {pass:...}. */
export function normalizePass(value) {
  if (value === null || value === undefined) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'object') return normalizePass(value.pass ?? value.ok ?? value.correct)
  if (typeof value === 'number') return value >= 0.6
  const text = String(value).trim().toLowerCase()
  if (['true', 'yes', 'y', '1', 'pass', 'passed', '通过', '是', '对', '答对'].includes(text)) return true
  if (['false', 'no', 'n', '0', 'fail', 'failed', '不通过', '否', '错', '答错'].includes(text)) return false
  return text.startsWith('pass') || text.startsWith('通过')
}

export function normalizeFeedback(parsed) {
  if (parsed === null || parsed === undefined) return ''
  if (typeof parsed === 'string') return parsed.trim().slice(0, 600)
  return pick(parsed, 'feedback', 'comment', 'explanation', 'message', 'reason').slice(0, 600)
}

/** Accepts {questions:[{text,options}]} or a bare list of strings. */
export function normalizeClarify(parsed) {
  const items = firstArray(parsed?.questions, parsed?.items, parsed?.clarify, Array.isArray(parsed) ? parsed : null)
  if (items === null) return { kind: 'concept', questions: [] }
  const questions = []
  for (const item of items) {
    if (questions.length >= 5) break
    if (typeof item === 'string') {
      const text = item.trim()
      if (text !== '') questions.push({ id: `q${questions.length + 1}`, text, options: [] })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const text = pick(item, 'text', 'question', 'prompt', 'title')
    if (text === '') continue
    const options = Array.isArray(item.options)
      ? item.options.map((option) => (typeof option === 'string' ? option : pick(option, 'text', 'label', 'value'))).filter(Boolean)
      : []
    questions.push({ id: pick(item, 'id') || `q${questions.length + 1}`, text, options })
  }
  const kind = parsed?.kind === 'goal' ? 'goal' : 'concept'
  return { kind, questions }
}

/** Accepts the shapes a digest answer may take. */
export function normalizeDigest(parsed) {
  if (parsed === null || typeof parsed !== 'object') return null
  const strings = (value) =>
    Array.isArray(value)
      ? value.map((item) => (typeof item === 'string' ? item : pick(item, 'claim', 'text', 'point', 'pitfall', 'step'))).filter(Boolean)
      : []
  return {
    summary: pick(parsed, 'summary', 'overview', 'gist'),
    howOthersLearn: Array.isArray(parsed.howOthersLearn)
      ? parsed.howOthersLearn.map((item) => (typeof item === 'string' ? { claim: item } : { claim: pick(item, 'claim', 'method', 'text'), source: pick(item, 'source') })).filter((item) => item.claim !== '')
      : strings(parsed.howOthersLearn ?? parsed.methods),
    pitfalls: strings(parsed.pitfalls ?? parsed.mistakes ?? parsed.gotchas),
    order: strings(parsed.order ?? parsed.sequence ?? parsed.steps),
    notes: strings(parsed.notes ?? parsed.extras),
  }
}
