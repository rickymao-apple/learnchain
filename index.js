/**
 * Host half of LearnChain: mounts the HTTP API the learning panel talks to.
 * Everything the client sees goes through `host/api.js`.
 */
import { createApi } from './host/api.js'

export const name = 'learnchain'
export const inject = ['connection', 'llm']

export function apply(ctx, config = {}) {
  const api = createApi({ ctx, config })
  ctx.effect(
    () => () => {
      api.dispose()
    },
    'learnchain: http routes',
  )
  try {
    ctx.logger?.info?.('learnchain: learning panel API mounted at /api/learnchain')
  } catch {
    /* logging is best effort */
  }
}
