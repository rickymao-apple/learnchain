/**
 * On-disk store for LearnChain.
 *
 * Layout (human-first, per confirmed decision 16/18):
 *   ~/Documents/DSH学习/<slug>/
 *     .chain.json          machine truth: structure + progress + branches
 *     学习链.md            auto-generated overview (regenerated, user may read)
 *     01-<title>.md        section bodies, written once, never silently overwritten
 *     疑问本.md            auto-generated doubts digest
 *     总结.md              written when the whole chain is mastered
 *
 * Markdown bodies are the source of truth once written: a body file whose
 * mtime is newer than the recorded `generatedAt` counts as user-edited.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { intakeLines } from './prompts.js'

export const ROOT =
  typeof process.env.DSH_LEARNCHAIN_ROOT === 'string' && process.env.DSH_LEARNCHAIN_ROOT !== ''
    ? process.env.DSH_LEARNCHAIN_ROOT
    : path.join(os.homedir(), 'Documents', 'DSH学习')

const CHAIN_FILE = '.chain.json'
const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g

export function safeName(input, maxLength = 60) {
  const cleaned = String(input ?? '')
    .replace(ILLEGAL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const value = cleaned.slice(0, maxLength).trim()
  return value === '' ? '未命名' : value
}

function safeSegment(name) {
  const value = safeName(name)
  if (value === '.' || value === '..') return '未命名'
  return value
}

export function targetDir(slug) {
  return path.join(ROOT, safeSegment(slug))
}

async function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, content, 'utf8')
  await fs.rename(tmp, file)
}

async function readJson(file) {
  try {
    const raw = await fs.readFile(file, 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function ensureRoot() {
  await fs.mkdir(ROOT, { recursive: true })
  return ROOT
}

/** Allocates a unique directory name for a new learning target. */
export async function allocateSlug(title) {
  await ensureRoot()
  const base = safeName(title, 40)
  let candidate = base
  for (let index = 2; index < 200; index += 1) {
    try {
      await fs.access(targetDir(candidate))
      candidate = `${base} (${index})`
    } catch {
      return candidate
    }
  }
  return `${base} (${Date.now()})`
}

export async function loadTarget(slug) {
  const dir = targetDir(slug)
  const chain = await readJson(path.join(dir, CHAIN_FILE))
  if (chain === null || typeof chain !== 'object') return null
  chain.slug = safeSegment(slug)
  return chain
}

export async function saveTarget(chain) {
  const dir = targetDir(chain.slug)
  await fs.mkdir(dir, { recursive: true })
  chain.updatedAt = Date.now()
  await writeAtomic(path.join(dir, CHAIN_FILE), JSON.stringify(chain, null, 2))
  return chain
}

export async function deleteTarget(slug) {
  await fs.rm(targetDir(slug), { recursive: true, force: true })
}

export async function listTargets() {
  await ensureRoot()
  let entries = []
  try {
    entries = await fs.readdir(ROOT, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const chain = await loadTarget(entry.name)
    if (chain === null) continue
    const chapters = (chain.chains ?? []).flatMap((c) => c.chapters ?? [])
    const mastered = chapters.filter((c) => c.status === 'mastered').length
    const current = chapters.find((c) => c.id === chain.cursor?.chapterId) ?? null
    out.push({
      slug: chain.slug,
      title: chain.title ?? chain.slug,
      kind: chain.kind ?? 'concept',
      updatedAt: chain.updatedAt ?? chain.createdAt ?? 0,
      createdAt: chain.createdAt ?? 0,
      totals: { chapters: chapters.length, mastered },
      currentChapter: current === null ? null : { id: current.id, title: current.title },
      tokens: chain.tokens ?? {},
      branches: (chain.branches ?? []).length,
      doubts: (chain.doubts ?? []).filter((d) => !d.resolved).length,
      chainCount: (chain.chains ?? []).length,
    })
  }
  out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return out
}

/** Index of a chapter inside the flattened chapter list (1-based). */
export function chapterOrdinal(chain, chapterId) {
  let index = 0
  for (const link of chain.chains ?? []) {
    for (const chapter of link.chapters ?? []) {
      index += 1
      if (chapter.id === chapterId) return index
    }
  }
  return 0
}

export function allChapters(chain) {
  const out = []
  for (const link of chain.chains ?? []) {
    for (const chapter of link.chapters ?? []) out.push({ link, chapter })
  }
  return out
}

export function findChapter(chain, chapterId) {
  for (const link of chain.chains ?? []) {
    for (const chapter of link.chapters ?? []) {
      if (chapter.id === chapterId) return { link, chapter }
    }
  }
  return null
}

export function sectionFile(chain, chapter, section, sectionIndex) {
  if (typeof section.file === 'string' && section.file !== '') return section.file
  const ordinal = String(chapterOrdinal(chain, chapter.id)).padStart(2, '0')
  const suffix = (chapter.sections ?? []).length > 1 ? `-${sectionIndex + 1}` : ''
  return `${ordinal}${suffix}-${safeName(chapter.title, 40)}.md`
}

export async function readSection(chain, chapter, section, sectionIndex) {
  const file = sectionFile(chain, chapter, section, sectionIndex)
  try {
    return await fs.readFile(path.join(targetDir(chain.slug), file), 'utf8')
  } catch {
    return null
  }
}

export async function writeSection(chain, chapter, section, sectionIndex, body) {
  await fs.mkdir(targetDir(chain.slug), { recursive: true })
  const file = sectionFile(chain, chapter, section, sectionIndex)
  section.file = file
  section.generatedAt = Date.now()
  await writeAtomic(path.join(targetDir(chain.slug), file), body)
  return file
}

export async function readDoc(slug, fileName) {
  try {
    return await fs.readFile(path.join(targetDir(slug), fileName), 'utf8')
  } catch {
    return null
  }
}

export async function writeDoc(slug, fileName, content) {
  await fs.mkdir(targetDir(slug), { recursive: true })
  await writeAtomic(path.join(targetDir(slug), fileName), content)
}

const STATUS_LABEL = {
  locked: '待解锁',
  available: '可开始',
  learning: '进行中',
  mastered: '已掌握',
}

/** Regenerates 学习链.md from the machine state. */
export async function syncOverview(chain) {
  const lines = []
  lines.push(`# ${chain.title}`)
  lines.push('')
  const totals = allChapters(chain)
  const mastered = totals.filter(({ chapter }) => chapter.status === 'mastered').length
  lines.push(`- 类型：${chain.kind === 'goal' ? '学习目标' : '单个概念'}`)
  lines.push(`- 进度：${mastered} / ${totals.length} 章已掌握`)
  lines.push(`- 创建：${new Date(chain.createdAt ?? Date.now()).toLocaleString('zh-CN')}`)
  if (chain.intake && (Array.isArray(chain.intake) ? chain.intake.length > 0 : Object.keys(chain.intake).length > 0)) {
    lines.push('')
    lines.push('## 你的目标')
    for (const line of intakeLines(chain.intake).split('\n')) {
      if (line.trim() !== '') lines.push(line)
    }
  }
  if (chain.research?.summary) {
    lines.push('')
    lines.push('## 研究摘要')
    lines.push('')
    lines.push(chain.research.summary)
    if (Array.isArray(chain.research.pitfalls) && chain.research.pitfalls.length > 0) {
      lines.push('')
      lines.push('常见误区：')
      for (const pitfall of chain.research.pitfalls) lines.push(`- ${pitfall}`)
    }
  }
  lines.push('')
  lines.push('## 学习链')
  for (const link of chain.chains ?? []) {
    lines.push('')
    lines.push(`### ${link.title}`)
    lines.push('')
    for (const chapter of link.chapters ?? []) {
      const mark = chapter.status === 'mastered' ? 'x' : ' '
      const label = STATUS_LABEL[chapter.status] ?? chapter.status ?? ''
      lines.push(`- [${mark}] **${chapter.title}** —— ${chapter.why ?? ''}（${label}）`)
    }
  }
  await writeDoc(chain.slug, '学习链.md', `${lines.join('\n')}\n`)
}

/** Regenerates 疑问本.md from branches + manual doubts. */
export async function syncDoubts(chain) {
  const lines = []
  lines.push(`# 疑问本 · ${chain.title}`)
  lines.push('')
  const doubts = chain.doubts ?? []
  if (doubts.length === 0) {
    lines.push('还没有记录。学习过程中提出的任何问题都会自动记到这里。')
  } else {
    for (const doubt of doubts) {
      const where = doubt.chapterTitle ? `（${doubt.chapterTitle}）` : ''
      lines.push(`## ${doubt.resolved ? '✓' : '·'} ${doubt.text}`)
      lines.push('')
      lines.push(`来源：${doubt.from === 'branch' ? '提问' : '手动标记'}${where} · ${new Date(doubt.createdAt ?? Date.now()).toLocaleString('zh-CN')}`)
      if (doubt.answer) {
        lines.push('')
        lines.push(doubt.answer)
      }
      lines.push('')
    }
  }
  const pending = (chain.branches ?? []).filter((b) => b.status !== 'answered')
  if (pending.length > 0) {
    lines.push('## 待回答')
    for (const branch of pending) lines.push(`- ${branch.question}`)
  }
  await writeDoc(chain.slug, '疑问本.md', `${lines.join('\n')}\n`)
}

/** Round-trips a temp file in the learning root so the UI can prove write access. */
export async function probeWrite() {
  const probe = path.join(ROOT, `.lc-probe-${process.pid}-${Date.now()}`)
  await fs.mkdir(ROOT, { recursive: true })
  await fs.writeFile(probe, 'ok', 'utf8')
  await fs.rm(probe, { force: true })
  return ROOT
}
