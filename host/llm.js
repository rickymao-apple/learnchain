/**
 * Thin wrapper over the Harness `llm` service.
 *
 * Model routing (confirmed decision 15):
 *   strong -> the profile's default model + its default reasoning effort
 *   fast   -> the same provider/model with low reasoning effort
 * Both can be overridden from the bundle config.
 */
export function createLlm(ctx, config = {}) {
  function defaultSelection() {
    try {
      const service = ctx.get('agentDefaultModel')
      const selection = service?.currentSelection?.()
      if (selection && typeof selection.provider === 'string' && typeof selection.model === 'string') {
        return selection
      }
    } catch {
      /* fall through to the built-in default */
    }
    return { provider: 'deepseek-account', model: 'deepseek-flash' }
  }

  function route(kind) {
    const selection = defaultSelection()
    const override = kind === 'fast' ? config.fastModel : config.strongModel
    if (override && typeof override.provider === 'string' && typeof override.model === 'string') {
      return {
        provider: override.provider,
        model: override.model,
        reasoningEffort: override.reasoningEffort,
      }
    }
    if (kind === 'fast') {
      return { provider: selection.provider, model: selection.model, reasoningEffort: 'low' }
    }
    return {
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort,
    }
  }

  function service() {
    const llm = ctx.get('llm')
    if (!llm || typeof llm.stream !== 'function') {
      const error = new Error('模型服务不可用')
      error.code = 'llm-unavailable'
      throw error
    }
    return llm
  }

  /**
   * One completion. Streams text through onText when given.
   * Resolves { text, usage, route }.
   */
  async function complete(options) {
    const {
      system,
      user,
      kind = 'strong',
      maxTokens,
      temperature,
      signal,
      onText,
      history,
      effort,
      timeoutMs = 180000,
    } = options
    const llm = service()
    const target = { ...route(kind) }
    if (typeof effort === 'string' && effort !== '') target.reasoningEffort = effort

    // A reasoning model can stall; never leave the caller waiting forever.
    let timeoutHandle = null
    let composedSignal = signal
    if (typeof timeoutMs === 'number' && timeoutMs > 0) {
      const timeout = AbortSignal.timeout(timeoutMs)
      composedSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      timeoutHandle = timeout
    }
    const messages = Array.isArray(history) ? [...history] : []
    messages.push({ role: 'user', content: [{ type: 'text', text: user }] })

    const request = {
      provider: target.provider,
      model: target.model,
      messages,
      signal: composedSignal,
    }
    if (typeof system === 'string' && system !== '') request.system = system
    if (target.reasoningEffort) request.reasoningEffort = target.reasoningEffort
    if (typeof maxTokens === 'number') request.maxTokens = maxTokens
    if (typeof temperature === 'number') request.temperature = temperature

    let text = ''
    let reasoning = ''
    let usage = null
    let finishReason = null
    for await (const chunk of llm.stream(request)) {
      if (chunk.type === 'text-delta') {
        text += chunk.text
        if (typeof onText === 'function') onText(chunk.text, text)
        continue
      }
      if (chunk.type === 'reasoning-delta') {
        reasoning += chunk.text
        continue
      }
      if (chunk.type === 'usage') {
        usage = chunk.usage
        continue
      }
      if (chunk.type === 'finish') {
        finishReason = chunk.reason?.kind ?? null
        if (chunk.reason?.kind === 'error') {
          const failure = chunk.reason.failure
          const error = new Error(failure?.message ?? '模型调用失败')
          error.code = failure?.code ?? 'llm-failed'
          throw error
        }
      }
    }
    void timeoutHandle
    if (text.trim() === '' && finishReason === 'max-tokens') {
      const error = new Error('模型把输出预算用完了（推理占满），没有留下正文')
      error.code = 'llm-budget-exhausted'
      throw error
    }
    return { text, usage, route: target, reasoningChars: reasoning.length, finishReason }
  }

  return { complete, route, defaultSelection }
}

/** Token totals as a plain flat object so it can be summed into chain.tokens. */
export function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0
  const total =
    typeof usage.totalTokens === 'number'
      ? usage.totalTokens
      : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
  return Number.isFinite(total) ? total : 0
}

/** Tolerant JSON extraction: models add fences, prefixes, or trailing prose. */
export function parseJson(text) {
  if (typeof text !== 'string') return null
  let body = text.trim()
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) body = fence[1].trim()
  const firstBrace = body.search(/[[{]/)
  if (firstBrace > 0) body = body.slice(firstBrace)
  const candidates = [body]
  const lastBrace = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'))
  if (lastBrace > 0) candidates.push(body.slice(0, lastBrace + 1))
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      /* try the next candidate */
    }
  }
  return null
}

/**
 * JSON completion with one repair round.
 *
 * Models occasionally answer in prose or with a broken tail. Instead of failing
 * the whole flow, ask once more with the offending head quoted back and a hard
 * "JSON only" instruction. Usage from both attempts is summed.
 */
export async function completeJson(llm, options) {
  const { prompt, kind = 'strong', maxTokens, temperature, signal, onText, effort, timeoutMs } = options
  const first = await llm.complete({
    system: prompt.system,
    user: prompt.user,
    kind,
    maxTokens,
    temperature,
    signal,
    onText,
    effort,
    timeoutMs,
  })
  const parsedFirst = parseJson(first.text)
  if (parsedFirst !== null) {
    return {
      parsed: parsedFirst,
      usage: first.usage,
      text: first.text,
      attempts: 1,
      reasoningChars: first.reasoningChars,
      finishReason: first.finishReason,
    }
  }

  const repairUser = `${prompt.user}

---
注意：你上一次的回答不是合法 JSON，所以被程序拒绝了。请重新回答，这次只输出 JSON 本身：
不要解释、不要代码块围栏、不要任何前后文字。
你上一次输出的开头是：
${first.text.slice(0, 300)}`
  const second = await llm.complete({
    system: prompt.system,
    user: repairUser,
    kind,
    maxTokens,
    temperature,
    signal,
    effort,
    timeoutMs,
  })
  const parsedSecond = parseJson(second.text)
  const sum = (a, b) => (a == null && b == null ? null : {
    inputTokens: (a?.inputTokens ?? 0) + (b?.inputTokens ?? 0),
    outputTokens: (a?.outputTokens ?? 0) + (b?.outputTokens ?? 0),
    totalTokens: (a?.totalTokens ?? a?.inputTokens ?? 0) + (b?.totalTokens ?? b?.inputTokens ?? 0),
  })
  return {
    parsed: parsedSecond,
    usage: sum(first.usage, second.usage),
    text: parsedSecond === null ? first.text : second.text,
    attempts: 2,
    reasoningChars: (first.reasoningChars ?? 0) + (second.reasoningChars ?? 0),
    finishReason: second.finishReason ?? first.finishReason,
    firstRaw: first.text,
    secondRaw: second.text,
  }
}
