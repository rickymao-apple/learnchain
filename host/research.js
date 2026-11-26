/**
 * Server-side research: several searches, pick the useful sources, fetch a few
 * bodies, and flatten everything into one material block for the digest prompt.
 *
 * Depth (confirmed decision 4) = standard: a handful of queries, a few full
 * pages, roughly 30–60s.
 */

const QUERY_TEMPLATES = [
  (topic) => `${topic} 是什么 原理 通俗解释`,
  (topic) => `${topic} 学习路径 学习顺序 怎么学`,
  (topic) => `${topic} 常见误区 难点 初学者`,
  (topic) => `${topic} explained intuition tutorial`,
  (topic) => `${topic} 教材 章节 推荐 大纲`,
]

const MAX_PAGES = 4
const PAGE_CHARS = 3500
const TOTAL_CHARS = 14000
const FETCH_TIMEOUT_MS = 12000

function stripHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function isUselessUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return true
  return /\.(pdf|zip|rar|dmg|exe|mp4|mp3|png|jpe?g|svg|gif)(\?|#|$)/i.test(url)
}

/**
 * @returns {Promise<{material: string, sources: Array, degraded: boolean, queries: string[], fetched: number}>}
 */
export async function collectResearch({ ctx, topic, signal, onProgress }) {
  const report = typeof onProgress === 'function' ? onProgress : () => {}
  const web = (() => {
    try {
      return ctx.get('web')
    } catch {
      return undefined
    }
  })()

  if (!web || typeof web.search !== 'function') {
    report({ phase: 'search-unavailable', message: '联网搜索不可用，改用模型自身知识设计路径' })
    return { material: '', sources: [], degraded: true, queries: [], fetched: 0 }
  }

  const queries = QUERY_TEMPLATES.map((build) => build(topic))
  const seen = new Set()
  const sources = []

  for (let index = 0; index < queries.length; index += 1) {
    if (signal?.aborted) break
    const query = queries[index]
    report({ phase: 'search', index, total: queries.length, message: query, queries })
    try {
      const result = await web.search({ query, maxResults: 6 }, signal)
      for (const source of result?.sources ?? []) {
        if (isUselessUrl(source.url) || seen.has(source.url)) continue
        seen.add(source.url)
        sources.push({
          url: source.url,
          title: source.title ?? hostOf(source.url),
          snippet: source.snippet ?? source.summary ?? '',
          host: hostOf(source.url),
        })
      }
    } catch (error) {
      report({ phase: 'search-failed', message: `搜索失败：${error?.message ?? error}` })
    }
  }

  if (sources.length === 0) {
    return { material: '', sources: [], degraded: true, queries, fetched: 0 }
  }

  // Prefer a spread of hosts so one site cannot dominate the material.
  const picked = []
  const hostCount = new Map()
  for (const source of sources) {
    const count = hostCount.get(source.host) ?? 0
    if (count >= 2) continue
    hostCount.set(source.host, count + 1)
    picked.push(source)
    if (picked.length >= MAX_PAGES) break
  }

  const pages = []
  let fetched = 0
  if (typeof web.fetch === 'function') {
    for (let index = 0; index < picked.length; index += 1) {
      if (signal?.aborted) break
      const source = picked[index]
      report({ phase: 'fetch', index, total: picked.length, message: `读取 ${source.host}` })
      try {
        const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
        const composed =
          typeof AbortSignal.any === 'function' && signal ? AbortSignal.any([signal, timeout]) : timeout
        const result = await web.fetch({ url: source.url }, composed)
        const body = result?.body
        if (!body || typeof body.content !== 'string') continue
        const text = body.kind === 'html' ? stripHtml(body.content) : body.content
        if (text.length < 200) continue
        fetched += 1
        pages.push({
          title: source.title,
          url: source.url,
          host: source.host,
          text: text.slice(0, PAGE_CHARS),
        })
      } catch (error) {
        report({ phase: 'fetch-failed', message: `读取失败：${source.host}` })
      }
    }
  }

  const parts = []
  parts.push(`== 搜索关键词 ==\n${queries.join('\n')}`)
  parts.push(
    `== 搜索结果（${sources.length} 条候选，节选前 ${Math.min(sources.length, 24)} 条）==\n` +
      sources
        .slice(0, 24)
        .map((source, index) => `${index + 1}. [${source.title}](${source.url})\n   ${String(source.snippet ?? '').slice(0, 400)}`)
        .join('\n'),
  )
  if (pages.length > 0) {
    parts.push(
      `== 网页正文 ==\n` +
        pages
          .map(
            (page, index) =>
              `--- [${index + 1}] ${page.title} (${page.url}) ---\n${page.text}`,
          )
          .join('\n\n'),
    )
  }

  let material = parts.join('\n\n')
  if (material.length > TOTAL_CHARS) material = `${material.slice(0, TOTAL_CHARS)}\n…（已截断）`

  report({ phase: 'done', message: `完成：${sources.length} 条结果，${fetched} 篇正文`, queries })
  return {
    material,
    sources: sources.slice(0, 24).map((source) => ({ title: source.title, url: source.url })),
    degraded: pages.length === 0,
    queries,
    fetched,
  }
}
