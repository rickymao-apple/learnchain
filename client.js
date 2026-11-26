/**
 * Browser half of LearnChain.
 *
 * Registers the 「学习」 sidebar panel and the full-page learning workbench.
 * All data comes from /api/learnchain/* (host/api.js); nothing here touches
 * session logs or other plugins' state.
 */
window.__ModuleLoader__.load({
  id: '@local/learnchain',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useMemo, useCallback } = React

    const PANEL_ID = 'learnchain'
    const API = 'api/learnchain' // relative: safe under a mounted prefix

    // Diagnostics are only switched on while developing this plugin; shipping
    // builds leave them off so a page load costs nothing extra.
    const PROBES_ENABLED = false

    const reported = new Set()

    /** Fire-and-forget telemetry so the environment is inspectable from outside. */
    function reportClient(event, detail) {
      try {
        fetch(`${API}/hello`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            event,
            detail: typeof detail === 'string' ? detail.slice(0, 600) : undefined,
            env: envSnapshot(),
          }),
        }).catch(() => {})
      } catch {
        /* never let telemetry break the panel */
      }
    }

    function reportOnce(key, event, detail) {
      const signature = `${event}:${key}`
      if (reported.has(signature)) return
      reported.add(signature)
      reportClient(event, detail)
    }

    /** The panel follows the Harness theme, not the OS: read the surface token. */
    function detectDarkTheme() {
      try {
        const value = window
          .getComputedStyle(document.documentElement)
          .getPropertyValue('--dsw-alias-bg-base')
          .trim()
        const parts = value.match(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
        if (parts !== null) {
          const luminance = 0.2126 * Number(parts[1]) + 0.7152 * Number(parts[2]) + 0.0722 * Number(parts[3])
          return luminance < 120
        }
      } catch {
        /* fall through */
      }
      try {
        return window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
      } catch {
        return false
      }
    }

    function envSnapshot() {
      try {
        const root = document.documentElement
        const style = window.getComputedStyle(root)
        return {
          pathname: window.location.pathname,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          dpr: window.devicePixelRatio || 1,
          dark: window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : null,
          clearance: style.getPropertyValue('--dsh-frame-top-clearance').trim(),
          platform: root.getAttribute('data-platform') || '',
          theme: root.getAttribute('data-theme') || '',
          reactMajor: (React.version || '').split('.')[0] || '',
        }
      } catch {
        return {}
      }
    }

    /* ------------------------------------------------------------ */
    /* transport                                                     */
    /* ------------------------------------------------------------ */

    async function call(path, body) {
      const response = await fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      if (!response.ok) {
        let detail = ''
        try {
          detail = (await response.text()).slice(0, 160)
        } catch {
          detail = ''
        }
        reportOnce(`${path}:${response.status}`, 'call-rejected', `${path} → HTTP ${response.status} ${detail}`)
        throw new Error(`Host 拒绝了这个请求（HTTP ${response.status}）${detail === '' ? '' : `：${detail}`}`)
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        throw new Error('Host 没有返回 JSON')
      }
      if (!payload || payload.ok !== true) {
        throw new Error(payload?.error?.message ?? '请求失败')
      }
      return payload.value
    }

    async function stream(path, body, onEvent, signal) {
      const response = await fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal,
      })
      if (!response.ok) {
        let detail = ''
        try {
          detail = (await response.text()).slice(0, 160)
        } catch {
          detail = ''
        }
        throw new Error(`Host 拒绝了这个请求（HTTP ${response.status}）${detail === '' ? '' : `：${detail}`}`)
      }
      const type = response.headers.get('content-type') ?? ''
      if (!type.includes('text/event-stream')) {
        const payload = await response.json()
        if (!payload || payload.ok !== true) throw new Error(payload?.error?.message ?? '请求失败')
        onEvent({ type: 'buffered', value: payload.value })
        return payload.value
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let last = null
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let cut = buffer.indexOf('\n\n')
        while (cut >= 0) {
          const frame = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (raw === '') continue
            let event
            try {
              event = JSON.parse(raw)
            } catch {
              continue
            }
            last = event
            onEvent(event)
          }
          cut = buffer.indexOf('\n\n')
        }
      }
      return last
    }

    /* ------------------------------------------------------------ */
    /* styles                                                        */
    /* ------------------------------------------------------------ */

    const CSS = `
.lc-root{position:relative;box-sizing:border-box;height:100%;min-height:0;padding-top:8px;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:15px;line-height:1.65;
--lc-accent:#6c5ce7;--lc-accent-2:#00bfa5;--lc-accent-3:#ff9f1c;
--lc-accent-soft:color-mix(in srgb,var(--lc-accent) 14%,transparent);
--lc-grad:linear-gradient(135deg,#6c5ce7 0%,#8b7bff 46%,#00bfa5 100%)}
.lc-dark{--lc-accent:#9b8cff;--lc-accent-2:#2fe0c4;--lc-accent-3:#ffb547;
--lc-accent-soft:color-mix(in srgb,var(--lc-accent) 20%,transparent);
--lc-grad:linear-gradient(135deg,#7b6bff 0%,#a894ff 46%,#2fe0c4 100%)}
.lc-root *{box-sizing:border-box}
.lc-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.lc-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:9px;padding:7px 13px;font-size:13.5px;cursor:pointer;transition:border-color .15s,background .15s,transform .12s,box-shadow .15s}
.lc-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
.lc-btn:disabled{opacity:.45;cursor:not-allowed}
.lc-btn-primary{background:var(--lc-grad);border-color:transparent;color:#fff;box-shadow:0 3px 14px color-mix(in srgb,var(--lc-accent) 30%,transparent)}
.lc-btn-primary:hover:not(:disabled){filter:brightness(1.07);transform:translateY(-1px);box-shadow:0 6px 20px color-mix(in srgb,var(--lc-accent) 36%,transparent)}
.lc-btn-ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary);padding:4px 8px}
.lc-btn-ghost:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
.lc-btn-sm{padding:3px 9px;font-size:12px;border-radius:6px}
.lc-header{display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;background:var(--dsw-alias-bg-base)}
.lc-brand-mark{width:26px;height:26px;flex:none;border-radius:8px;background:var(--lc-grad);color:#fff;display:grid;place-items:center;font-size:13px;font-weight:700;box-shadow:0 3px 10px color-mix(in srgb,var(--lc-accent) 34%,transparent)}
.lc-header-title{font-weight:660;font-size:16.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:34vw}
.lc-header-meta{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.lc-progress{height:3px;flex:none;background:var(--dsw-alias-border-l1)}
.lc-progress i{display:block;height:100%;background:var(--lc-grad);border-radius:0 2px 2px 0;transition:width .45s cubic-bezier(.2,.8,.2,1)}
.lc-body{flex:1;min-height:0;display:flex;overflow:hidden;position:relative}
.lc-rail{width:300px;height:100%;border-right:1px solid var(--dsw-alias-border-l2);overflow-y:auto;padding:16px 14px 60px;background:var(--dsw-alias-bg-layer-1)}
.lc-main{flex:1;min-width:0;overflow-y:auto;padding:38px 24px 200px;position:relative}
.lc-aside{width:320px;height:100%;border-left:1px solid var(--dsw-alias-border-l2);overflow-y:auto;padding:16px;background:var(--dsw-alias-bg-layer-1)}
.lc-center{max-width:700px;margin:0 auto}
.lc-composer{flex:none;padding:0 24px 20px;background:linear-gradient(180deg,transparent,var(--dsw-alias-bg-base) 40%)}
.lc-composer-inner{max-width:700px;margin:0 auto;display:flex;flex-direction:column;gap:10px;padding:12px 14px 13px;border-radius:18px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 30px rgba(0,0,0,.10)}
.lc-composer-row{display:flex;gap:8px;align-items:flex-end}
.lc-input{flex:1;resize:none;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:12px;padding:12px 15px;font-size:15px;font-family:inherit;line-height:1.65;min-height:50px;max-height:180px;outline:none;transition:border-color .15s,box-shadow .15s}
.lc-input:focus{border-color:var(--lc-accent);box-shadow:0 0 0 3px var(--lc-accent-soft)}
.lc-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-base)}
.lc-seg button{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;padding:5px 10px;cursor:pointer}
.lc-seg button.lc-seg-on{background:var(--lc-grad);color:#fff;font-weight:620}
.lc-seg button+button{border-left:1px solid var(--dsw-alias-border-l1)}
.lc-rail-link{font-size:12.5px;color:var(--lc-accent);letter-spacing:.06em;margin:22px 0 11px;font-weight:700;display:flex;align-items:center;gap:8px}
.lc-rail-link::after{content:'';flex:1;height:1px;background:var(--dsw-alias-border-l1)}
.lc-rail-link:first-child{margin-top:2px}
.lc-node{position:relative;padding:12px 30px 12px 42px;border-radius:14px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-card-fill);cursor:pointer;margin-bottom:8px;transition:border-color .12s,background .12s}
.lc-node::after{content:'';position:absolute;left:19px;bottom:-9px;height:9px;width:1px;background:var(--dsw-alias-border-l2)}
.lc-node:hover:not(.lc-node-locked){border-color:color-mix(in srgb,var(--lc-accent) 45%,var(--dsw-alias-border-l2));background:var(--dsw-alias-bg-layer-1);transform:translateY(-1px);box-shadow:0 4px 16px rgba(0,0,0,.08)}
.lc-node-on{border-color:color-mix(in srgb,var(--lc-accent) 55%,transparent);background:linear-gradient(180deg,var(--lc-accent-soft),transparent 70%),var(--dsw-alias-bg-layer-1);box-shadow:0 0 0 1px color-mix(in srgb,var(--lc-accent) 18%,transparent)}
.lc-node-locked{opacity:.55;cursor:default;background:transparent;border-style:dashed}
.lc-node-dot{position:absolute;left:10px;top:10px;width:22px;height:22px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);display:grid;place-items:center;font-size:10.5px;font-weight:660;line-height:1;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.lc-node-dot-mastered{background:var(--lc-accent-2);border-color:transparent;color:#fff}
.lc-node-dot-on{background:var(--lc-grad);border-color:transparent;color:#fff;box-shadow:0 0 0 3px color-mix(in srgb,var(--lc-accent) 22%,transparent)}
.lc-node-dot-available{border-color:var(--lc-accent);color:var(--lc-accent);background:var(--lc-accent-soft)}
.lc-node-title{font-size:14.5px;font-weight:540;line-height:1.45}
.lc-node-sub{font-size:12.5px;color:var(--dsw-alias-label-secondary);margin-top:3px;display:flex;gap:6px;align-items:center}
.lc-spur{position:relative;margin:-2px 0 10px 40px;padding-left:12px;display:flex;flex-direction:column;gap:4px}
.lc-spur::before{content:'';position:absolute;left:2px;top:2px;bottom:2px;width:1px;background:var(--dsw-alias-border-l2)}
.lc-spur-chip{font-size:12px;padding:4px 10px;border-radius:999px;border:1px dashed color-mix(in srgb,var(--lc-accent-3) 60%,transparent);color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px;background:color-mix(in srgb,var(--lc-accent-3) 10%,transparent)}
.lc-spur-chip:hover{color:var(--dsw-alias-label-primary);border-style:solid}
.lc-h1{font-size:32px;font-weight:720;line-height:1.24;margin:0 0 14px;letter-spacing:-.024em}
.lc-why{font-size:15.5px;line-height:1.72;color:var(--dsw-alias-label-secondary);margin:0;max-width:56ch}
.lc-prose{font-size:17px;line-height:1.95;letter-spacing:.004em;word-break:break-word}
.lc-prose h2{font-size:22px;font-weight:670;margin:40px 0 14px;letter-spacing:-.015em;position:relative;padding-left:14px}
.lc-prose h2::before{content:'';position:absolute;left:0;top:.22em;bottom:.22em;width:3px;border-radius:3px;background:var(--lc-grad)}
.lc-prose h3{font-size:17px;font-weight:640;margin:24px 0 8px}
.lc-prose p{margin:0 0 1.15em}
.lc-prose ul,.lc-prose ol{margin:0 0 12px;padding-left:22px}
.lc-prose li{margin:6px 0}
.lc-prose code{font-family:ui-monospace,Menlo,monospace;font-size:13.5px;background:var(--dsw-alias-interactive-bg-hover);padding:2px 6px;border-radius:5px}
.lc-prose pre{background:var(--dsw-alias-card-fill);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px;overflow-x:auto;margin:0 0 14px}
.lc-prose pre code{background:transparent;padding:0;font-size:13.5px;line-height:1.7}
.lc-prose blockquote{border-left:3px solid var(--lc-accent);margin:0 0 14px;padding:4px 0 4px 14px;color:var(--dsw-alias-label-secondary);background:var(--lc-accent-soft);border-radius:0 8px 8px 0}
.lc-prose strong{font-weight:640}
.lc-prose hr{border:0;border-top:1px solid var(--dsw-alias-border-l1);margin:20px 0}
.lc-formula{margin:0 0 14px;padding:10px 14px;border-radius:8px;background:var(--dsw-alias-card-fill);border:1px solid var(--dsw-alias-border-l1);font-family:ui-monospace,Menlo,monospace;font-size:13px;text-align:center;overflow-x:auto;white-space:pre-wrap;letter-spacing:.01em}
.lc-inline-formula{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;background:var(--dsw-alias-interactive-bg-hover);padding:1px 5px;border-radius:4px}
.lc-prose a{color:var(--dsw-alias-brand-primary);text-decoration:none}
.lc-prose a:hover{text-decoration:underline}
.lc-prose table{border-collapse:collapse;margin:0 0 14px;font-size:13px}
.lc-prose th,.lc-prose td{border:1px solid var(--dsw-alias-border-l1);padding:5px 9px;text-align:left}
.lc-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px 18px;background:var(--dsw-alias-card-fill);margin-bottom:14px}
.lc-quiz{border:1px solid color-mix(in srgb,var(--lc-accent) 22%,var(--dsw-alias-border-l1));border-radius:20px;padding:24px 26px;margin-top:36px;background:var(--dsw-alias-card-fill);box-shadow:0 12px 36px rgba(0,0,0,.10)}
.lc-quiz-tag{font-size:12px;font-weight:700;letter-spacing:.09em;color:var(--lc-accent);text-transform:uppercase;margin-bottom:11px}
.lc-stem{font-size:16.5px;font-weight:570;margin-bottom:14px;line-height:1.65}
.lc-option{display:block;width:100%;text-align:left;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:14px;padding:13px 16px;margin-bottom:10px;font-size:15.5px;cursor:pointer;font-family:inherit;line-height:1.55;transition:border-color .12s,transform .12s,box-shadow .12s}
.lc-option:hover:not(:disabled){border-color:var(--lc-accent);transform:translateX(3px);box-shadow:0 4px 14px color-mix(in srgb,var(--lc-accent) 16%,transparent)}
.lc-option:disabled{cursor:default}
.lc-option-right{border-color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
.lc-option-wrong{border-color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.lc-feedback{border-radius:11px;padding:12px 14px;font-size:14.5px;line-height:1.7;margin-top:12px;background:var(--dsw-alias-interactive-bg-hover)}
.lc-feedback-bad{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.lc-feedback-good{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
.lc-cover{position:relative;margin:0 0 34px;padding:26px 28px 24px;border-radius:22px;overflow:hidden;
background:linear-gradient(135deg,color-mix(in srgb,var(--lc-accent) 13%,transparent) 0%,color-mix(in srgb,var(--lc-accent-2) 9%,transparent) 60%,transparent 100%);
border:1px solid color-mix(in srgb,var(--lc-accent) 20%,var(--dsw-alias-border-l1))}
.lc-cover::before{content:'';position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--lc-grad)}
.lc-cover-top{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.lc-cover-step{font-size:12.5px;font-weight:700;letter-spacing:.06em;color:var(--lc-accent);background:var(--dsw-alias-bg-base);border:1px solid color-mix(in srgb,var(--lc-accent) 35%,transparent);border-radius:999px;padding:3px 11px}
.lc-cover-total{font-size:12.5px;color:var(--dsw-alias-label-secondary);letter-spacing:.02em}
.lc-tag{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;padding:4px 10px;border-radius:999px;border:1px solid color-mix(in srgb,var(--lc-accent) 28%,var(--dsw-alias-border-l1));color:var(--dsw-alias-label-secondary);line-height:1.5;background:var(--lc-accent-soft)}
.lc-lib{position:relative;max-width:820px;margin:0 auto;padding:52px 32px 80px}
.lc-lib::before{content:'';position:absolute;left:-60px;top:-80px;width:560px;height:340px;pointer-events:none;z-index:0;background:radial-gradient(closest-side,color-mix(in srgb,var(--lc-accent) 18%,transparent),transparent 75%);filter:blur(4px)}
.lc-lib > *{position:relative;z-index:1}
.lc-dots{display:flex;align-items:center;gap:6px;margin-left:auto}
.lc-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-border-l2);cursor:pointer;transition:width .18s,background .18s}
.lc-dot-done{background:color-mix(in srgb,var(--lc-accent) 55%,transparent)}
.lc-dot-on{width:24px;border-radius:5px;background:var(--lc-grad)}
.lc-q{font-size:22px;font-weight:660;line-height:1.45;margin:4px 0 20px;letter-spacing:-.012em}
.lc-q-options{display:flex;flex-direction:column;gap:9px}
.lc-q-option{text-align:left;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:14px;padding:14px 17px;font-size:15.5px;font-family:inherit;cursor:pointer;transition:border-color .12s,transform .12s,background .12s,box-shadow .12s;line-height:1.5}
.lc-q-option:hover:not(:disabled){border-color:var(--lc-accent);transform:translateX(3px)}
.lc-q-option-on{border-color:var(--lc-accent);background:var(--lc-accent-soft);box-shadow:0 0 0 2px color-mix(in srgb,var(--lc-accent) 20%,transparent)}
.lc-lib-title{font-size:32px;font-weight:720;margin:0 0 8px;letter-spacing:-.025em;background:var(--lc-grad);-webkit-background-clip:text;background-clip:text;color:transparent;display:inline-block}
.lc-lib-sub{color:var(--dsw-alias-label-secondary);font-size:15px;line-height:1.7;margin-bottom:26px}
.lc-hero{display:flex;gap:10px;align-items:stretch;margin-bottom:8px}
.lc-hero-input{flex:1;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:14px;padding:15px 18px;font-size:17px;outline:none;font-family:inherit;transition:border-color .15s,box-shadow .15s}
.lc-hero-input:focus{border-color:var(--lc-accent);box-shadow:0 0 0 4px var(--lc-accent-soft)}
.lc-lib-hint{font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:30px}
.lc-target{display:flex;align-items:center;gap:15px;border:1px solid var(--dsw-alias-border-l1);border-radius:15px;padding:16px 18px;margin-bottom:11px;cursor:pointer;background:var(--dsw-alias-card-fill);transition:border-color .14s,box-shadow .14s,transform .14s}
.lc-target .lc-btn-ghost{opacity:0;transition:opacity .12s}
.lc-target:hover .lc-btn-ghost{opacity:1}
.lc-target:hover{border-color:color-mix(in srgb,var(--lc-accent) 45%,var(--dsw-alias-border-l2));box-shadow:0 8px 26px rgba(0,0,0,.12);transform:translateY(-2px)}
.lc-target-main{flex:1;min-width:0}
.lc-target-title{font-size:15px;font-weight:580;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lc-target-sub{font-size:13px;color:var(--dsw-alias-label-secondary);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lc-ring{width:40px;height:40px;flex:none;border-radius:50%;display:grid;place-items:center;padding:3px;background:var(--dsw-alias-border-l2)}
.lc-ring-inner{width:100%;height:100%;border-radius:50%;background:var(--dsw-alias-bg-base);display:grid;place-items:center;font-size:10.5px;font-weight:650;line-height:1;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.lc-phase{display:flex;flex-direction:column;gap:7px;margin-top:6px}
.lc-phase-row{display:flex;gap:9px;align-items:flex-start;font-size:12.5px;color:var(--dsw-alias-label-secondary)}
.lc-phase-row-on{color:var(--dsw-alias-label-primary)}
.lc-spin{width:12px;height:12px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);animation:lc-spin .8s linear infinite;flex:none;margin-top:4px}
@keyframes lc-spin{to{transform:rotate(360deg)}}
.lc-branch{border:1px solid color-mix(in srgb,var(--lc-accent-3) 40%,var(--dsw-alias-border-l2));border-left:4px solid var(--lc-accent-3);border-radius:12px;padding:16px 18px;margin-bottom:18px;background:linear-gradient(180deg,color-mix(in srgb,var(--lc-accent-3) 8%,transparent),transparent 60%),var(--dsw-alias-card-fill)}
.lc-branch-q{font-size:13px;color:var(--dsw-alias-label-secondary);margin-bottom:8px}
.lc-branch-a{font-size:13.5px;line-height:1.7}
.lc-doubt{border-bottom:1px solid var(--dsw-alias-border-l1);padding:11px 2px;font-size:13.5px;line-height:1.6;cursor:pointer;position:relative}
.lc-doubt .lc-doubt-action{opacity:0;transition:opacity .12s}
.lc-doubt:hover .lc-doubt-action{opacity:1}
.lc-doubt:hover{color:var(--dsw-alias-label-primary)}
.lc-doubt-q{display:flex;gap:6px;line-height:1.5}
.lc-doubt-a{color:var(--dsw-alias-label-secondary);margin-top:6px;line-height:1.6;font-size:12px;white-space:pre-wrap}
.lc-empty{color:var(--dsw-alias-label-secondary);font-size:14px;padding:10px 2px;line-height:1.75}
.lc-error{border:1px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);border-radius:9px;padding:9px 12px;font-size:12.5px;margin-bottom:12px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.lc-askline{display:flex;gap:8px;align-items:center}
.lc-dim{color:var(--dsw-alias-label-secondary)}
.lc-actions{display:flex;gap:8px;align-items:center;margin-top:20px;flex-wrap:wrap}
.lc-toast{position:absolute;left:50%;transform:translateX(-50%);bottom:20px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:6px 16px;font-size:12px;box-shadow:0 6px 24px rgba(0,0,0,.16)}
.lc-node-more{position:absolute;right:5px;top:7px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1;padding:2px 5px;border-radius:5px;cursor:pointer;opacity:0;transition:opacity .12s}
.lc-node:hover .lc-node-more,.lc-node-on .lc-node-more{opacity:1}
.lc-node-more:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.lc-menu{margin:0 0 6px 30px;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-overlay);display:flex;flex-direction:column;gap:1px;box-shadow:0 8px 24px rgba(0,0,0,.12)}
.lc-menu-item{border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;font-size:13.5px;padding:7px 10px;border-radius:7px;cursor:pointer;font-family:inherit}
.lc-menu-item:hover{background:var(--dsw-alias-bg-layer-2)}
.lc-menu-danger{color:var(--dsw-alias-state-error-primary)}
.lc-rail-input{width:calc(100% - 30px);border:1px solid var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:6px;padding:3px 6px;font-size:12.5px;font-family:inherit;outline:none}
.lc-rail-add{margin:2px 0 14px 40px;border:1px dashed var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font-size:11.5px;padding:3px 9px;border-radius:6px;cursor:pointer;font-family:inherit}
.lc-rail-add:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.lc-drawer{position:absolute;top:0;bottom:0;z-index:20;display:flex;box-shadow:0 0 40px rgba(0,0,0,.18)}
.lc-drawer-left{left:0}
.lc-drawer-right{right:0}
.lc-backdrop{position:absolute;inset:0;z-index:19;background:rgba(0,0,0,.18)}
.lc-diag-row{display:flex;gap:8px;align-items:baseline;font-size:13.5px;padding:4px 0;line-height:1.55}
.lc-diag-ok{color:var(--dsw-alias-state-success-primary);flex:none;font-weight:700}
.lc-diag-bad{color:var(--dsw-alias-state-error-primary);flex:none;font-weight:700}
.lc-diag-name{flex:none;width:96px;font-weight:550}
.lc-diag-detail{color:var(--dsw-alias-label-secondary);min-width:0;word-break:break-word}
.lc-debug-fab{position:absolute;right:16px;bottom:16px;z-index:40;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border-radius:999px;padding:7px 14px;font-size:12px;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.18);font-family:inherit}
.lc-debug-fab:hover{border-color:var(--dsw-alias-brand-primary)}
.lc-debug{position:absolute;right:16px;bottom:16px;z-index:40;width:392px;max-height:76vh;display:flex;flex-direction:column;gap:8px;padding:13px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 12px 40px rgba(0,0,0,.24);overflow:auto}
.lc-debug-head{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600}
.lc-debug-head button{margin-left:auto}
.lc-debug-context{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.lc-debug-tags{display:flex;flex-wrap:wrap;gap:5px}
.lc-debug-tag{border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);border-radius:999px;font-size:11px;padding:2px 9px;cursor:pointer;font-family:inherit}
.lc-debug-tag-on{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.lc-debug-input{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:9px;padding:8px 10px;font-size:12.5px;font-family:inherit;line-height:1.55;resize:vertical;outline:none}
.lc-debug-input:focus{border-color:var(--dsw-alias-brand-primary)}
.lc-debug-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lc-debug-list{display:flex;flex-direction:column;gap:7px;border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px;margin-top:2px}
.lc-debug-note{font-size:11.5px;line-height:1.55}
.lc-debug-note-head{display:flex;align-items:center;gap:6px;margin-bottom:2px}
.lc-debug-note-text{color:var(--dsw-alias-label-primary);white-space:pre-wrap}
.lc-debug-reply{margin-top:3px;padding:5px 8px;border-radius:7px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
.lc-debug-picked{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;padding:5px 7px;border-radius:8px;border:1px dashed var(--dsw-alias-border-l2)}
.lc-debug-sel{font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`

    /* ------------------------------------------------------------ */
    /* math: a small LaTeX -> readable plain-text pass               */
    /* ------------------------------------------------------------ */

    const MATH_SYMBOLS = {
      mid: '∣', cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓',
      le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
      infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
      pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ',
      epsilon: 'ε', varepsilon: 'ε', lambda: 'λ', mu: 'μ', sigma: 'σ', phi: 'φ',
      varphi: 'φ', psi: 'ψ', omega: 'ω', rho: 'ρ', tau: 'τ', eta: 'η', xi: 'ξ', zeta: 'ζ',
      Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', Phi: 'Φ', Lambda: 'Λ', Theta: 'Θ',
      cap: '∩', cup: '∪', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', emptyset: '∅',
      to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔',
      forall: '∀', exists: '∃', sim: '∼', propto: '∝', perp: '⊥', angle: '∠',
      ldots: '…', cdots: '⋯', dots: '…', quad: ' ', qquad: '  ',
      left: '', right: '', displaystyle: '', mathbb: '', mathrm: '', text: '', operatorname: '',
    }

    const SUPERSCRIPT = {
      0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹',
      '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', x: 'ˣ',
    }
    const SUBSCRIPT = {
      0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉',
      '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', i: 'ᵢ', n: 'ₙ',
    }

    function mapScript(text, table, marker) {
      const plain = String(text).trim()
      if (/^[A-Za-z0-9.]+$/.test(plain)) {
        let out = ''
        let ok = true
        for (const character of plain) {
          const mapped = table[character]
          if (mapped === undefined) {
            ok = false
            break
          }
          out += mapped
        }
        if (ok) return out
      }
      return `${marker}(${plain})`
    }

    function wrapMathTerm(term) {
      const plain = String(term).trim()
      if (plain === '') return ''
      if (/^[A-Za-z0-9.]+$/.test(plain)) return plain
      if (/^\(.*\)$/.test(plain)) return plain
      if (/[+\-=<>]/.test(plain)) return `(${plain})`
      return plain
    }

    /** Turns LaTeX the model emits into something a reader can parse at a glance. */
    function prettyMath(source) {
      let out = String(source == null ? '' : source).trim()
      for (let pass = 0; pass < 4; pass += 1) {
        out = out.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, top, bottom) => {
          return `${wrapMathTerm(top)}/${wrapMathTerm(bottom)}`
        })
      }
      out = out.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
      out = out.replace(/\\(?:text|mathrm|operatorname|mathbb|mathbf)\s*\{([^{}]*)\}/g, '$1')
      out = out.replace(/\\([a-zA-Z]+)/g, (whole, name) => {
        const mapped = MATH_SYMBOLS[name]
        return mapped === undefined ? name : mapped
      })
      out = out.replace(/\^\{([^{}]*)\}/g, (_, body) => mapScript(body, SUPERSCRIPT, '^'))
      out = out.replace(/\^([A-Za-z0-9+\-=()])/g, (_, body) => mapScript(body, SUPERSCRIPT, '^'))
      out = out.replace(/_\{([^{}]*)\}/g, (_, body) => mapScript(body, SUBSCRIPT, '_'))
      out = out.replace(/_([A-Za-z0-9+\-=()])/g, (_, body) => mapScript(body, SUBSCRIPT, '_'))
      return out
        .replace(/[{}]/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s*([=+×·÷∣∩∪→⇒≈≤≥≠∝∼])\s*/g, ' $1 ')
        .replace(/\s*\/\s*/g, '/')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s+/g, ' ')
        .trim()
    }

    /* ------------------------------------------------------------ */
    /* markdown (deliberately small; no raw HTML, no other deps)     */
    /* ------------------------------------------------------------ */

    function inline(text, keyPrefix) {
      const nodes = []
      const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\)|\$[^$\n]+\$)/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index))
        const token = match[0]
        const key = `${keyPrefix}-i${index++}`
        if (token.startsWith('**')) nodes.push(h('strong', { key }, token.slice(2, -2)))
        else if (token.startsWith('`')) nodes.push(h('code', { key }, token.slice(1, -1)))
        else if (token.startsWith('[')) {
          const split = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
          if (split) {
            nodes.push(
              h(
                'a',
                { key, href: split[2], target: '_blank', rel: 'noreferrer noopener' },
                split[1],
              ),
            )
          } else nodes.push(token)
        } else if (token.startsWith('$')) nodes.push(h('code', { key, className: 'lc-inline-formula' }, prettyMath(token.slice(1, -1))))
        else nodes.push(h('em', { key }, token.slice(1, -1)))
        last = match.index + token.length
      }
      if (last < text.length) nodes.push(text.slice(last))
      return nodes
    }

    function renderMarkdown(source) {
      if (typeof source !== 'string' || source === '') return null
      const lines = source.replace(/\r\n/g, '\n').split('\n')
      const blocks = []
      let index = 0
      let key = 0
      while (index < lines.length) {
        const line = lines[index]
        if (line.trim() === '') {
          index += 1
          continue
        }
        if (line.trim().startsWith('$$')) {
          const trimmed = line.trim()
          const collected = []
          let remaining = trimmed.slice(2)
          if (remaining.endsWith('$$') && remaining.length > 2) {
            collected.push(remaining.slice(0, -2))
            index += 1
          } else {
            if (remaining.trim() !== '') collected.push(remaining.trim())
            index += 1
            while (index < lines.length && !lines[index].trim().endsWith('$$')) {
              collected.push(lines[index].trim())
              index += 1
            }
            if (index < lines.length) {
              const tail = lines[index].trim().slice(0, -2)
              if (tail.trim() !== '') collected.push(tail.trim())
              index += 1
            }
          }
          blocks.push(h('div', { key: `b${key++}`, className: 'lc-formula' }, prettyMath(collected.join(' '))))
          continue
        }
        if (/^```/.test(line.trim())) {
          const language = line.trim().slice(3).trim()
          const code = []
          index += 1
          while (index < lines.length && !/^```/.test(lines[index].trim())) {
            code.push(lines[index])
            index += 1
          }
          index += 1
          blocks.push(
            h(
              'pre',
              { key: `b${key++}` },
              h('code', { 'data-language': language }, code.join('\n')),
            ),
          )
          continue
        }
        const heading = line.match(/^(#{1,4})\s+(.*)$/)
        if (heading) {
          const level = heading[1].length
          const tag = level <= 2 ? 'h2' : 'h3'
          blocks.push(h(tag, { key: `b${key++}` }, inline(heading[2], `h${key}`)))
          index += 1
          continue
        }
        if (/^\s*([-*_])\s*\1\s*\1[\s\S]*$/.test(line.trim()) && line.trim().replace(/[\s\-*_]/g, '') === '') {
          blocks.push(h('hr', { key: `b${key++}` }))
          index += 1
          continue
        }
        if (/^\s*>\s?/.test(line)) {
          const quote = []
          while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
            quote.push(lines[index].replace(/^\s*>\s?/, ''))
            index += 1
          }
          blocks.push(
            h('blockquote', { key: `b${key++}` }, h('p', null, inline(quote.join(' '), `q${key}`))),
          )
          continue
        }
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = []
          while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
            items.push(h('li', { key: `li${key++}` }, inline(lines[index].replace(/^\s*[-*+]\s+/, ''), `li${key}`)))
            index += 1
          }
          blocks.push(h('ul', { key: `b${key++}` }, items))
          continue
        }
        if (/^\s*\d+[.)]\s+/.test(line)) {
          const items = []
          while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
            items.push(h('li', { key: `li${key++}` }, inline(lines[index].replace(/^\s*\d+[.)]\s+/, ''), `li${key}`)))
            index += 1
          }
          blocks.push(h('ol', { key: `b${key++}` }, items))
          continue
        }
        const paragraph = []
        while (
          index < lines.length &&
          lines[index].trim() !== '' &&
          !/^(#{1,4})\s+/.test(lines[index]) &&
          !/^```/.test(lines[index].trim()) &&
          !/^\s*[-*+]\s+/.test(lines[index]) &&
          !/^\s*\d+[.)]\s+/.test(lines[index]) &&
          !/^\s*>\s?/.test(lines[index])
        ) {
          paragraph.push(lines[index])
          index += 1
        }
        blocks.push(h('p', { key: `b${key++}` }, inline(paragraph.join(' '), `p${key}`)))
      }
      return blocks
    }

    /* ------------------------------------------------------------ */
    /* small UI atoms                                                */
    /* ------------------------------------------------------------ */

    function useElapsed(active) {
      const [seconds, setSeconds] = useState(0)
      useEffect(() => {
        if (!active) {
          setSeconds(0)
          return undefined
        }
        const started = Date.now()
        setSeconds(0)
        const timer = window.setInterval(() => {
          setSeconds(Math.max(0, Math.round((Date.now() - started) / 1000)))
        }, 1000)
        return () => window.clearInterval(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [active])
      return seconds
    }

    function Spinner() {
      return h('span', { className: 'lc-spin', 'aria-hidden': true })
    }

    function PanelIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 18
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 36 36',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', {
          d: 'M12 21.5H15M23 21.5H26',
          stroke: 'currentColor',
          strokeWidth: 2.4,
          strokeLinecap: 'round',
        }),
        h('rect', { x: 3.5, y: 17, width: 9, height: 9, rx: 2.6, stroke: 'currentColor', strokeWidth: 2.4 }),
        h('rect', { x: 14, y: 17, width: 9, height: 9, rx: 2.6, fill: 'currentColor' }),
        h('rect', { x: 24.5, y: 17, width: 9, height: 9, rx: 2.6, stroke: 'currentColor', strokeWidth: 2.4 }),
        h('path', { d: 'M18.5 17V12.5', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', opacity: 0.55 }),
        h('circle', { cx: 18.5, cy: 9.5, r: 2.2, fill: 'currentColor', opacity: 0.55 }),
      )
    }

    function Dot(props) {
      const status = props.status ?? 'locked'
      let cls = 'lc-node-dot'
      if (status === 'mastered') cls += ' lc-node-dot-mastered'
      else if (status === 'available') cls += ' lc-node-dot-available'
      if (props.active) cls += ' lc-node-dot-on'
      const label = status === 'mastered' ? '✓' : String(props.number ?? '')
      return h('span', { className: cls }, label)
    }

    function formatTokens(value) {
      if (!value || value <= 0) return '0'
      if (value >= 10000) return `${(value / 1000).toFixed(1)}k`
      return String(value)
    }

    function totalTokens(tokens) {
      if (!tokens) return 0
      return Object.values(tokens).reduce((sum, item) => sum + (typeof item === 'number' ? item : 0), 0)
    }

    function formatTime(value) {
      if (!value) return ''
      try {
        return new Date(value).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
      } catch {
        return ''
      }
    }

    /* ------------------------------------------------------------ */
    /* library                                                       */
    /* ------------------------------------------------------------ */

    function Library(props) {
      const { targets, onOpen, onStart, onDelete, busy, error, reportContext } = props
      useEffect(() => {
        reportContext?.({ screen: 'library', targets: targets.length })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [targets.length])
      const [text, setText] = useState('')
      const [focused, setFocused] = useState(false)
      const [placeholderIndex, setPlaceholderIndex] = useState(0)
      const [diag, setDiag] = useState(null)
      const [diagBusy, setDiagBusy] = useState(false)
      // Rotate what the box suggests: what they are already learning first, then
      // a starter list — one concept at a time, like a search engine.
      const placeholderPool = (() => {
        const seen = new Set()
        const pool = []
        const push = (value) => {
          const clean = String(value ?? '').trim()
          if (clean === '' || seen.has(clean)) return
          seen.add(clean)
          pool.push(clean)
        }
        for (const target of targets) push(target.title)
        for (const seed of [
          '贝叶斯定理',
          '期权 Delta',
          '现金流量折现',
          '博弈论里的纳什均衡',
          '粤语九声',
          '杜邦分析',
          '为什么债券价格和利率反向',
          '信号与系统里的卷积',
          '相对论的时间膨胀',
        ]) {
          push(seed)
        }
        return pool
      })()

      useEffect(() => {
        if (focused || text.trim() !== '' || placeholderPool.length < 2) return undefined
        const timer = window.setInterval(() => {
          setPlaceholderIndex((index) => (index + 1) % placeholderPool.length)
        }, 2400)
        return () => window.clearInterval(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [focused, text, placeholderPool.length])

      const active = targets.filter((target) => target.totals.mastered < target.totals.chapters)
      const done = targets.filter((target) => target.totals.chapters > 0 && target.totals.mastered === target.totals.chapters)

      async function runDiagnose() {
        setDiagBusy(true)
        try {
          const value = await call('/diagnose', {})
          setDiag(value)
        } catch (problem) {
          setDiag({ checks: [{ name: '自检本身失败', ok: false, detail: problem.message }], root: '' })
        } finally {
          setDiagBusy(false)
        }
      }

      function submit() {
        const value = text.trim()
        if (value === '' || busy) return
        onStart(value)
      }

      return h(
        'div',
        { className: 'lc-main' },
        h(
          'div',
          { className: 'lc-lib' },
          h('h1', { className: 'lc-lib-title' }, '想学点什么？'),
          h(
            'div',
            { className: 'lc-hero', style: { marginTop: 26 } },
            h('input', {
              className: 'lc-hero-input',
              value: text,
              placeholder: placeholderPool.length === 0 ? '想学什么？' : `试试：${placeholderPool[placeholderIndex % placeholderPool.length]}`,
              onChange: (event) => setText(event.target.value),
              onFocus: () => setFocused(true),
              onBlur: () => setFocused(false),
              onKeyDown: (event) => {
                if (event.key === 'Enter') submit()
              },
              disabled: busy,
            }),
            h(
              'button',
              {
                className: 'lc-btn lc-btn-primary',
                style: { padding: '0 24px', fontSize: 15.5, fontWeight: 650, minHeight: 54 },
                onClick: submit,
                disabled: busy || text.trim() === '',
              },
              busy ? '准备中…' : '开始',
            ),
          ),
          error ? h('div', { className: 'lc-error' }, error) : null,
          active.length > 0
            ? h(
                'div',
                null,
                h('div', { className: 'lc-rail-link' }, '进行中'),
                active.map((target) =>
                  h(
                    'div',
                    {
                      key: target.slug,
                      className: 'lc-target',
                      onClick: () => onOpen(target.slug),
                    },
                    h(
                      'div',
                      { className: 'lc-ring', style: ringStyle(target) },
                      h('div', { className: 'lc-ring-inner' }, `${target.totals.mastered}/${target.totals.chapters}`),
                    ),
                    h(
                      'div',
                      { className: 'lc-target-main' },
                      h('div', { className: 'lc-target-title' }, target.title),
                      h(
                        'div',
                        { className: 'lc-target-sub' },
                        [
                          target.currentChapter ? `下一章：${target.currentChapter.title}` : '还没开始',
                          `${target.chainCount} 条链`,
                          target.doubts > 0 ? `${target.doubts} 个疑问` : '',
                          formatTime(target.updatedAt),
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      ),
                    ),
                    h(
                      'button',
                      {
                        className: 'lc-btn lc-btn-ghost lc-btn-sm',
                        onClick: (event) => {
                          event.stopPropagation()
                          onDelete(target.slug)
                        },
                        title: '删除这个学习目标',
                      },
                      '删除',
                    ),
                  ),
                ),
              )
            : null,
          done.length > 0
            ? h(
                'div',
                null,
                h('div', { className: 'lc-rail-link' }, '已完成'),
                done.map((target) =>
                  h(
                    'div',
                    {
                      key: target.slug,
                      className: 'lc-target',
                      onClick: () => onOpen(target.slug),
                    },
                    h(
                      'div',
                      { className: 'lc-ring', style: { background: 'var(--lc-accent-2)' } },
                      h('div', { className: 'lc-ring-inner' }, '✓'),
                    ),
                    h(
                      'div',
                      { className: 'lc-target-main' },
                      h('div', { className: 'lc-target-title' }, target.title),
                      h('div', { className: 'lc-target-sub' }, `${target.totals.chapters} 章全部掌握 · ${formatTime(target.updatedAt)}`),
                    ),
                  ),
                ),
              )
            : null,
          active.length === 0 && done.length === 0
            ? h('div', { className: 'lc-empty' }, '还没有学习链。上面输入一个概念开始。学习数据会存到 ~/Documents/DSH学习/。')
            : null,
          diag !== null
            ? h(
                'div',
                { className: 'lc-card', style: { marginTop: 22 } },
                h('div', { className: 'lc-quiz-tag' }, '环境自检'),
                (diag.checks ?? []).map((check) =>
                  h(
                    'div',
                    { key: check.name, className: 'lc-diag-row' },
                    h('span', { className: check.ok ? 'lc-diag-ok' : 'lc-diag-bad' }, check.ok ? '✓' : '✗'),
                    h('span', { className: 'lc-diag-name' }, check.name),
                    h('span', { className: 'lc-diag-detail' }, check.detail ?? ''),
                  ),
                ),
                diag.root ? h('div', { className: 'lc-dim', style: { fontSize: 11.5, marginTop: 8 } }, `学习目录：${diag.root}`) : null,
                Array.isArray(diag.clientLog) && diag.clientLog.length > 0
                  ? h(
                      'div',
                      { style: { marginTop: 12 } },
                      h('div', { className: 'lc-quiz-tag' }, '浏览器端上报'),
                      diag.clientLog.slice(-6).map((entry, index) =>
                        h(
                          'div',
                          { key: `${index}-${entry.event ?? ''}`, className: 'lc-diag-row' },
                          h('span', { className: 'lc-diag-name' }, entry.event ?? '?'),
                          h(
                            'span',
                            { className: 'lc-diag-detail' },
                            [
                              entry.env?.viewport ? `${entry.env.viewport} dpr${entry.env.dpr}` : '',
                              entry.env?.clearance !== undefined && entry.env?.clearance !== ''
                                ? `安全区 ${entry.env.clearance}`
                                : '安全区 未定义',
                              entry.env?.dark === true ? '深色' : entry.env?.dark === false ? '浅色' : '',
                              entry.detail ?? '',
                            ]
                              .filter(Boolean)
                              .join(' · '),
                          ),
                        ),
                      ),
                    )
                  : null,
              )
            : null,
          h(
            'div',
            { style: { marginTop: 26, display: 'flex', gap: 10, alignItems: 'center' } },
            h(
              'button',
              { className: 'lc-btn lc-btn-ghost lc-btn-sm', onClick: runDiagnose, disabled: diagBusy },
              diagBusy ? '检查中…' : '环境自检',
            ),
            h('span', { className: 'lc-dim', style: { fontSize: 11.5 } }, '出问题的时候点这里，能看出是模型、联网还是写文件坏了'),
          ),
        ),
      )
    }

    function ringStyle(target) {
      const total = Math.max(1, target.totals.chapters)
      const ratio = target.totals.mastered / total
      return {
        background: `conic-gradient(var(--lc-accent) ${Math.round(ratio * 360)}deg, var(--dsw-alias-border-l1) 0deg)`,
      }
    }

    /* ------------------------------------------------------------ */
    /* intake (clarify → research → chain)                           */
    /* ------------------------------------------------------------ */

    function Intake(props) {
      const { input, onCancel, onChain, onError, reportContext } = props
      const [questions, setQuestions] = useState(null)
      const [kind, setKind] = useState('concept')
      const [answers, setAnswers] = useState({})
      const [phase, setPhase] = useState('clarify')
      const [stage, setStage] = useState('research')
      const [step, setStep] = useState(0)
      const [error, setError] = useState('')
      const abortRef = useRef(null)

      useEffect(() => {
        let alive = true
        call('/clarify', { input })
          .then((value) => {
            if (!alive) return
            setQuestions(Array.isArray(value.questions) ? value.questions : [])
            if (value.kind === 'goal') setKind('goal')
            setPhase('ask')
          })
          .catch((problem) => {
            if (!alive) return
            setQuestions([])
            setPhase('ask')
            setError(`澄清问题生成失败，可以直接开始：${problem.message}`)
          })
        return () => {
          alive = false
          abortRef.current?.abort()
        }
      }, [input])

      const intake = useMemo(() => {
        const out = []
        for (const [index, question] of (questions ?? []).entries()) {
          const value = answers[question.id ?? index]
          if (typeof value === 'string' && value.trim() !== '') {
            out.push({ q: question.text ?? `问题 ${index + 1}`, a: value.trim() })
          }
        }
        return out
      }, [questions, answers])


      async function start() {
        setPhase('build')
        setError('')
        setStage('research')
        const controller = new AbortController()
        abortRef.current = controller
        try {
          const last = await stream(
            '/start',
            { input, intake, kind, length: 'medium' },
            (event) => {
              if (event.type === 'phase') {
                if (event.phase === 'path') setStage('path')
                else if (event.phase === 'digest' || event.phase === 'search' || event.phase === 'fetch') setStage('digest')
                else setStage('research')
              } else if (event.type === 'chain') {
                onChain(event.chain)
              } else if (event.type === 'error') {
                setError(event.message)
                setPhase('ask')
              }
            },
            controller.signal,
          )
          if (last && last.type === 'buffered' && last.value?.chain) onChain(last.value.chain)
        } catch (problem) {
          if (!controller.signal.aborted) {
            setError(problem.message)
            setPhase('ask')
          }
        }
      }

      const buildSeconds = useElapsed(phase === 'build')
      useEffect(() => {
        reportContext?.({ screen: 'intake', phase, stage, input })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [phase, stage])
      const busy = phase === 'build'
      const total = (questions ?? []).length
      const current = total === 0 ? 0 : Math.min(step, total - 1)
      const question = total === 0 ? null : questions[current]
      const key = question === null ? null : question.id ?? current
      const answer = key === null ? '' : answers[key] ?? ''

      function pick(value) {
        if (key === null) return
        setAnswers((previous) => ({ ...previous, [key]: value }))
        // one tap should move on: answering should not require a second click
        if (current < total - 1) window.setTimeout(() => setStep((value2) => Math.min(total - 1, value2 + 1)), 160)
      }

      return h(
        'div',
        { className: 'lc-main' },
        h(
          'div',
          { className: 'lc-lib' },
          h('h1', { className: 'lc-lib-title' }, input),
          error ? h('div', { className: 'lc-error', style: { marginTop: 18 } }, error) : null,

          phase === 'clarify'
            ? h(
                'div',
                { className: 'lc-cover', style: { marginTop: 26 } },
                h('div', { className: 'lc-cover-top' }, h('span', { className: 'lc-cover-step' }, '准备中')),
                h(
                  'div',
                  { style: { display: 'flex', gap: 10, alignItems: 'center', fontSize: 15 } },
                  h(Spinner),
                  h('span', { className: 'lc-dim' }, '正在针对这个主题想几个问题…'),
                ),
              )
            : null,

          phase === 'build' ? h(BuildStatus, { stage, seconds: buildSeconds }) : null,

          phase === 'ask' && question !== null
            ? h(
                'div',
                { className: 'lc-cover', style: { marginTop: 26 } },
                h(
                  'div',
                  { className: 'lc-cover-top' },
                  h('span', { className: 'lc-cover-step' }, `问题 ${current + 1} / ${total}`),
                  h(
                    'div',
                    { className: 'lc-dots' },
                    questions.map((item, index) =>
                      h('span', {
                        key: index,
                        className: `lc-dot ${index === current ? 'lc-dot-on' : index < current ? 'lc-dot-done' : ''}`,
                        onClick: () => setStep(index),
                      }),
                    ),
                  ),
                ),
                h('div', { className: 'lc-q' }, question.text),
                h(
                  'div',
                  { className: 'lc-q-options' },
                  (question.options ?? []).map((option) =>
                    h(
                      'button',
                      {
                        key: option,
                        className: `lc-q-option ${answer === option ? 'lc-q-option-on' : ''}`,
                        onClick: () => pick(option),
                        disabled: busy,
                      },
                      option,
                    ),
                  ),
                ),
                h('input', {
                  className: 'lc-input lc-q-free',
                  style: { marginTop: 12, width: '100%', flex: 'none' },
                  placeholder: '或者自己写一句…',
                  value: (question.options ?? []).includes(answer) ? '' : answer,
                  disabled: busy,
                  onChange: (event) => setAnswers((previous) => ({ ...previous, [key]: event.target.value })),
                }),
                h(
                  'div',
                  { className: 'lc-actions' },
                  h('button', { className: 'lc-btn', onClick: () => setStep((value) => Math.max(0, value - 1)), disabled: current === 0 }, '← 上一个'),
                  h(
                    'button',
                    { className: 'lc-btn lc-btn-ghost', onClick: () => setStep((value) => Math.min(total - 1, value + 1)), disabled: current === total - 1 },
                    '跳过这题',
                  ),
                  current < total - 1
                    ? h('button', { className: 'lc-btn lc-btn-primary', onClick: () => setStep((value) => Math.min(total - 1, value + 1)) }, '下一个 →')
                    : h('button', { className: 'lc-btn lc-btn-primary', onClick: start }, '开始生成学习链'),
                  h(
                    'button',
                    { className: 'lc-btn lc-btn-ghost', style: { marginLeft: 'auto' }, onClick: start },
                    '什么都不问，直接开始',
                  ),
                ),
              )
            : null,

          phase === 'ask' && question === null
            ? h(
                'div',
                { className: 'lc-actions', style: { marginTop: 26 } },
                h('button', { className: 'lc-btn lc-btn-primary', onClick: start }, '开始生成学习链'),
                h('button', { className: 'lc-btn lc-btn-ghost', onClick: onCancel }, '取消'),
              )
            : null,

          phase === 'build'
            ? h(
                'div',
                { className: 'lc-actions' },
                h('span', { className: 'lc-askline lc-dim' }, h(Spinner), ` 已用 ${buildSeconds} 秒`),
                h('button', { className: 'lc-btn lc-btn-ghost', onClick: onCancel }, '放下，先去别处'),
              )
            : null,
        ),
      )

    }

    const BUILD_STEPS = [
      { key: 'research', label: '搜集资料' },
      { key: 'digest', label: '整理资料' },
      { key: 'path', label: '排学习链' },
    ]

    function BuildStatus(props) {
      const { stage, seconds } = props
      const activeIndex = Math.max(0, BUILD_STEPS.findIndex((step) => step.key === stage))
      return h(
        'div',
        { className: 'lc-card' },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 12 } },
          h('div', { className: 'lc-quiz-tag', style: { marginBottom: 0 } }, '正在准备你的学习链'),
          h('span', { className: 'lc-dim', style: { fontSize: 11.5, marginLeft: 'auto' } }, `已用 ${seconds} 秒`),
        ),
        h(
          'div',
          { className: 'lc-phase' },
          BUILD_STEPS.map((step, index) =>
            h(
              'div',
              {
                key: step.key,
                className: `lc-phase-row ${index === activeIndex ? 'lc-phase-row-on' : ''}`,
                style: { opacity: index > activeIndex ? 0.45 : 1 },
              },
              index === activeIndex
                ? h(Spinner)
                : h('span', { style: { width: 12, flex: 'none', textAlign: 'center' } }, index < activeIndex ? '✓' : '·'),
              h('span', null, step.label),
            ),
          ),
        ),
      )
    }

    /* ------------------------------------------------------------ */
    /* chain rail                                                    */
    /* ------------------------------------------------------------ */

    function ChainRail(props) {
      const { chain, currentChapterId, onSelect, onOpenBranch, actions } = props
      const [menuFor, setMenuFor] = useState(null)
      const [renaming, setRenaming] = useState(null) // {id, value}
      const [adding, setAdding] = useState(null) // {linkId, value}

      const nodes = []
      let ordinal = 0
      for (const link of chain.chains ?? []) {
        nodes.push(h('div', { key: `link-${link.id}`, className: 'lc-rail-link' }, link.title))
        for (const chapter of link.chapters ?? []) {
          ordinal += 1
          const branches = (chain.branches ?? []).filter((branch) => branch.chapterId === chapter.id)
          const isMenu = menuFor === chapter.id
          const isRenaming = renaming !== null && renaming.id === chapter.id
          nodes.push(
            h(
              'div',
              {
                key: chapter.id,
                className: `lc-node ${chapter.id === currentChapterId ? 'lc-node-on' : ''} ${chapter.status === 'locked' ? 'lc-node-locked' : ''}`,
                onClick: () => {
                  if (isRenaming) return
                  if (chapter.status !== 'locked') onSelect(chapter.id)
                },
                title: chapter.why ?? '',
              },
              h(Dot, { status: chapter.status, active: chapter.id === currentChapterId, number: ordinal }),
              isRenaming
                ? h('input', {
                    className: 'lc-rail-input',
                    autoFocus: true,
                    value: renaming.value,
                    onClick: (event) => event.stopPropagation(),
                    onChange: (event) => setRenaming({ id: chapter.id, value: event.target.value }),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') {
                        const value = renaming.value.trim()
                        setRenaming(null)
                        if (value !== '' && value !== chapter.title) actions.rename(chapter.id, value)
                      } else if (event.key === 'Escape') {
                        setRenaming(null)
                      }
                    },
                  })
                : h('div', { className: 'lc-node-title' }, chapter.title),
              h(
                'div',
                { className: 'lc-node-sub' },
                chapter.status === 'mastered'
                  ? '已掌握'
                  : chapter.status === 'locked'
                    ? '还要先学前面的'
                    : `${chapter.minutes ?? 10} 分钟`,
                chapter.quiz && chapter.quiz.length > 0 ? ' · 已出题' : '',
              ),
              h(
                'button',
                {
                  className: 'lc-node-more',
                  title: '编辑这一章',
                  onClick: (event) => {
                    event.stopPropagation()
                    setMenuFor(isMenu ? null : chapter.id)
                  },
                },
                '⋯',
              ),
            ),
          )
          if (isMenu) {
            const item = (label, onClick, danger) =>
              h(
                'button',
                {
                  key: label,
                  className: `lc-menu-item ${danger ? 'lc-menu-danger' : ''}`,
                  onClick: (event) => {
                    event.stopPropagation()
                    setMenuFor(null)
                    onClick()
                  },
                },
                label,
              )
            nodes.push(
              h(
                'div',
                { key: `menu-${chapter.id}`, className: 'lc-menu' },
                item('上移', () => actions.move(chapter.id, 'up')),
                item('下移', () => actions.move(chapter.id, 'down')),
                item('重命名', () => setRenaming({ id: chapter.id, value: chapter.title })),
                item('重讲这一章', () => actions.regenerate(chapter.id)),
                chapter.status === 'mastered'
                  ? null
                  : item('标记这章已掌握', () => actions.master(chapter.id)),
                item('删除这一章', () => actions.remove(chapter.id), true),
              ),
            )
          }
          if (branches.length > 0) {
            nodes.push(
              h(
                'div',
                { key: `br-${chapter.id}`, className: 'lc-spur' },
                branches.map((branch) =>
                  h(
                    'button',
                    {
                      key: branch.id,
                      className: 'lc-spur-chip',
                      onClick: (event) => {
                        event.stopPropagation()
                        onOpenBranch(branch)
                      },
                      title: branch.question,
                    },
                    `↳ ${branch.question}`,
                  ),
                ),
              ),
            )
          }
        }
        const isAdding = adding !== null && adding.linkId === link.id
        nodes.push(
          isAdding
            ? h('input', {
                key: `add-${link.id}`,
                className: 'lc-rail-input lc-rail-add-input',
                style: { marginLeft: 30 },
                autoFocus: true,
                placeholder: '新章节标题，回车确认',
                value: adding.value,
                onChange: (event) => setAdding({ linkId: link.id, value: event.target.value }),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    const value = adding.value.trim()
                    setAdding(null)
                    if (value !== '') actions.add(link.chapters[link.chapters.length - 1]?.id, value)
                  } else if (event.key === 'Escape') {
                    setAdding(null)
                  }
                },
              })
            : h(
                'button',
                {
                  key: `addbtn-${link.id}`,
                  className: 'lc-rail-add',
                  onClick: () => setAdding({ linkId: link.id, value: '' }),
                },
                '＋ 在这一链末尾加一节',
              ),
        )
      }
      return h('div', { className: 'lc-rail' }, nodes)
    }

    /* ------------------------------------------------------------ */
    /* quiz                                                          */
    /* ------------------------------------------------------------ */

    function QuizCard(props) {
      const { chapter, quiz, onMastered, slug, state, setState } = props
      const [busy, setBusy] = useState(false)
      const [justMastered, setJustMastered] = useState(false)

      const singleQuestions = quiz.filter((question) => question.type === 'single')
      const openQuestions = quiz.filter((question) => question.type === 'open')

      const allPassed =
        quiz.length > 0 &&
        quiz.every((question) => {
          const entry = state[question.id]
          return entry && entry.pass === true
        })

      async function choose(question, index) {
        const pass = index === question.answer
        setState((previous) => ({
          ...previous,
          [question.id]: { chosen: index, pass, feedback: '' },
        }))
        try {
          const value = await call('/grade', {
            slug,
            chapterId: chapter.id,
            questionId: question.id,
            answer: String(index),
          })
          setState((previous) => ({
            ...previous,
            [question.id]: { chosen: index, pass: value.pass, feedback: value.feedback },
          }))
        } catch (problem) {
          setState((previous) => ({
            ...previous,
            [question.id]: { chosen: index, pass, feedback: problem.message },
          }))
        }
      }

      async function gradeOpen(question) {
        const entry = state[question.id]
        const answer = entry?.draft ?? ''
        if (answer.trim() === '') return
        setState((previous) => ({ ...previous, [question.id]: { ...previous[question.id], busy: true } }))
        try {
          const value = await call('/grade', { slug, chapterId: chapter.id, questionId: question.id, answer })
          setState((previous) => ({
            ...previous,
            [question.id]: { draft: answer, chooser: previous[question.id]?.chooser, busy: false, pass: value.pass, feedback: value.feedback },
          }))
        } catch (problem) {
          setState((previous) => ({
            ...previous,
            [question.id]: { ...previous[question.id], busy: false, feedback: problem.message },
          }))
        }
      }

      async function master() {
        setBusy(true)
        try {
          await onMastered(chapter.id)
          setJustMastered(true)
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        { className: 'lc-quiz' },
        h('div', { className: 'lc-quiz-tag' }, '这一章的检验'),
        singleQuestions.map((question) => {
          const entry = state[question.id]
          return h(
            'div',
            { key: question.id, style: { marginBottom: 20 } },
            h('div', { className: 'lc-stem' }, question.stem),
            (question.options ?? []).map((option, index) => {
              let cls = 'lc-option'
              if (entry && typeof entry.chosen === 'number') {
                if (index === question.answer) cls += ' lc-option-right'
                else if (index === entry.chosen) cls += ' lc-option-wrong'
              }
              return h(
                'button',
                {
                  key: index,
                  className: cls,
                  disabled: Boolean(entry && typeof entry.chosen === 'number'),
                  onClick: () => choose(question, index),
                },
                `${String.fromCharCode(65 + index)}. ${option}`,
              )
            }),
            entry && entry.feedback
              ? h('div', { className: `lc-feedback ${entry.pass ? 'lc-feedback-good' : 'lc-feedback-bad'}` }, entry.feedback)
              : null,
          )
        }),
        openQuestions.map((question) => {
          const entry = state[question.id] ?? {}
          return h(
            'div',
            { key: question.id, style: { marginBottom: 20 } },
            h('div', { className: 'lc-stem' }, question.stem),
            h('textarea', {
              className: 'lc-input',
              rows: 4,
              placeholder: '用你自己的话说清楚，不用术语也行…',
              value: entry.draft ?? '',
              onChange: (event) =>
                setState((previous) => ({
                  ...previous,
                  [question.id]: { ...previous[question.id], draft: event.target.value, chooser: true },
                })),
            }),
            h(
              'div',
              { style: { display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' } },
              h(
                'button',
                { className: 'lc-btn lc-btn-sm', onClick: () => gradeOpen(question), disabled: entry.busy },
                entry.busy ? '判定中…' : '提交这道',
              ),
              entry.feedback
                ? h('span', { className: 'lc-dim', style: { fontSize: 12 } }, entry.pass ? '通过' : '还没过')
                : null,
            ),
            entry.feedback
              ? h('div', { className: `lc-feedback ${entry.pass ? 'lc-feedback-good' : 'lc-feedback-bad'}` }, entry.feedback)
              : null,
          )
        }),
        h(
          'div',
          { className: 'lc-actions' },
          h(
            'button',
            {
              className: `lc-btn ${allPassed ? 'lc-btn-primary' : ''}`,
              disabled: !allPassed || busy || justMastered,
              onClick: master,
              title: allPassed ? '' : '把上面每道题都过了才能通过这一章',
            },
            justMastered ? '这一章已掌握 ✓' : allPassed ? '本章通过，解锁下一章' : '全部通过才能继续',
          ),
          h(
            'button',
            {
              className: 'lc-btn lc-btn-ghost lc-btn-sm',
              onClick: () => onMastered(chapter.id, true),
              title: '已经懂了，直接跳过检验',
            },
            '这章我会了，直接过',
          ),
        ),
      )
    }

    /* ------------------------------------------------------------ */
    /* doubts aside                                                  */
    /* ------------------------------------------------------------ */

    function DoubtsAside(props) {
      const { chain, onResolve, expandedBranch, onCloseBranch } = props
      const doubts = chain.doubts ?? []
      const open = doubts.filter((doubt) => !doubt.resolved)
      const closed = doubts.filter((doubt) => doubt.resolved)
      const [expanded, setExpanded] = useState(null)

      return h(
        'div',
        { className: 'lc-aside' },
        h('div', { className: 'lc-rail-link', style: { marginTop: 0 } }, `不懂本 · ${open.length}`),
        open.length === 0
          ? h('div', { className: 'lc-empty' }, '你问过的每个问题都会自动记到这里。')
          : open.map((doubt) =>
              h(
                'div',
                { key: doubt.id, className: 'lc-doubt', onClick: () => setExpanded(expanded === doubt.id ? null : doubt.id) },
                h('div', { className: 'lc-doubt-q' }, h('span', { className: 'lc-dim' }, '·'), h('span', null, doubt.text)),
                expanded === doubt.id && doubt.answer ? h('div', { className: 'lc-doubt-a' }, doubt.answer) : null,
                h(
                  'button',
                  {
                    className: 'lc-btn lc-btn-ghost lc-btn-sm lc-doubt-action',
                    title: '这条我已经懂了',
                    onClick: (event) => {
                      event.stopPropagation()
                      onResolve(doubt.id, true)
                    },
                  },
                  '✓ 已懂',
                ),
              ),
            ),
        closed.length > 0
          ? h(
              'div',
              null,
              h('div', { className: 'lc-rail-link' }, `已懂 · ${closed.length}`),
              closed.slice(0, 20).map((doubt) => h('div', { key: doubt.id, className: 'lc-doubt lc-dim' }, doubt.text)),
            )
          : null,
        expandedBranch
          ? h(
              'div',
              { className: 'lc-card', style: { marginTop: 16 } },
              h('div', { className: 'lc-quiz-tag' }, '侧枝'),
              h('div', { className: 'lc-branch-q' }, expandedBranch.question),
              h('div', { className: 'lc-branch-a', style: { whiteSpace: 'pre-wrap' } }, expandedBranch.answer || '（正在回答…）'),
              h('button', { className: 'lc-btn lc-btn-sm', style: { marginTop: 10 }, onClick: onCloseBranch }, '收起'),
            )
          : null,
      )
    }

    /* ------------------------------------------------------------ */
    /* workbench                                                     */
    /* ------------------------------------------------------------ */

    function Workbench(props) {
      const { chain: initialChain, onBack, onChainChange, reportContext } = props
      const [chain, setChain] = useState(initialChain)
      const [chapterId, setChapterId] = useState(initialChain.cursor?.chapterId ?? firstChapterId(initialChain))
      const [lesson, setLesson] = useState({ status: 'idle', text: '' })
      const [quiz, setQuiz] = useState(null)
      const [quizState, setQuizState] = useState({})
      const [quizBusy, setQuizBusy] = useState(false)
      const [branch, setBranch] = useState(null)
      const [error, setError] = useState('')
      const [composer, setComposer] = useState('')
      const [mode, setMode] = useState('auto')
      const [chooser, setChooser] = useState(null)
      const [sending, setSending] = useState(false)
      const [showAside, setShowAside] = useState(false)
      const [showRail, setShowRail] = useState(false)
      const [toast, setToast] = useState('')
      const bodyRef = useRef(null)
      const abortRef = useRef(null)

      const chapter = useMemo(() => findChapter(chain, chapterId), [chain, chapterId])
      const lessonSeconds = useElapsed(lesson.status === 'loading')
      useEffect(() => {
        reportContext?.({
          screen: 'workbench',
          slug: chain.slug,
          chapter: chapter ? chapter.chapter.title : '',
          lesson: lesson.status,
          quiz: quiz === null ? 0 : quiz.length,
          branch: branch !== null,
          mastered: (chain.chains ?? []).flatMap((link) => link.chapters ?? []).filter((item) => item.status === 'mastered').length,
          total: (chain.chains ?? []).flatMap((link) => link.chapters ?? []).length,
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [chain.slug, chapterId, lesson.status, quiz, branch])

      function applyChain(next) {
        if (!next) return
        setChain(next)
        onChainChange?.(next)
      }

      function showToast(message) {
        setToast(message)
        window.setTimeout(() => setToast(''), 2400)
      }

      const regenerateRef = useRef(null)

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') {
            setShowRail(false)
            setShowAside(false)
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [])

      useEffect(() => {
        if (!chapterId) return
        const force = regenerateRef.current === chapterId
        if (force) regenerateRef.current = null
        openChapter(chapterId, force)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [chapterId])

      useEffect(() => () => abortRef.current?.abort(), [])

      async function selectChapter(nextId) {
        setShowRail(false)
        if (nextId === chapterId) return
        abortRef.current?.abort()
        setQuiz(null)
        setBranch(null)
        setError('')
        setChapterId(nextId)
      }

      async function openChapter(id, force) {
        const found = findChapter(chain, id)
        if (found === null) return
        if (found.chapter.status === 'locked') {
          showToast('这一章还没解锁')
          return
        }
        setError('')
        setLesson({ status: 'loading', text: '' })
        setQuiz(null)
        const controller = new AbortController()
        abortRef.current = controller
        try {
          await call('/progress', { slug: chain.slug, chapterId: id, action: 'cursor' })
            .then((value) => applyChain(value.chain))
            .catch(() => {})
          await stream(
            '/lesson',
            { slug: chain.slug, chapterId: id, regenerate: force === true },
            (event) => {
              if (event.type === 'cached') setLesson({ status: 'ready', text: event.text })
              else if (event.type === 'start') setLesson({ status: 'loading', text: '' })
              else if (event.type === 'delta') {
                setLesson((previous) => ({ status: 'loading', text: previous.text + event.text }))
                scheduleScroll()
              } else if (event.type === 'saved') setLesson((previous) => ({ status: 'ready', text: previous.text }))
              else if (event.type === 'error') {
                setError(event.message)
                setLesson((previous) => ({ status: previous.text ? 'ready' : 'idle', text: previous.text }))
              }
            },
            controller.signal,
          )
          setLesson((previous) => (previous.status === 'loading' ? { status: 'ready', text: previous.text } : previous))
        } catch (problem) {
          if (!controller.signal.aborted) {
            setError(problem.message)
            setLesson({ status: 'idle', text: '' })
          }
        }
      }

      function scheduleScroll() {
        window.requestAnimationFrame(() => {
          const element = bodyRef.current
          if (!element) return
          const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 260
          if (nearBottom) element.scrollTop = element.scrollHeight
        })
      }

      async function startQuiz() {
        if (!chapter) return
        setQuizBusy(true)
        setError('')
        try {
          const value = await call('/quiz', { slug: chain.slug, chapterId: chapter.chapter.id })
          setQuiz(value.quiz ?? [])
          window.requestAnimationFrame(() => {
            const element = bodyRef.current
            if (element) element.scrollTop = element.scrollHeight
          })
        } catch (problem) {
          setError(problem.message)
        } finally {
          setQuizBusy(false)
        }
      }

      async function markMastered(id, skip) {
        try {
          const value = await call('/progress', { slug: chain.slug, chapterId: id, action: 'mastered' })
          applyChain(value.chain)
          const next = value.chain.cursor?.chapterId
          if (next && next !== id) {
            showToast('已解锁下一章')
            setQuiz(null)
            setBranch(null)
            setChapterId(next)
          } else {
            showToast('整条链都学完了 🎉')
          }
          if (value.masteredAll) generateSummary()
        } catch (problem) {
          setError(problem.message)
        }
      }

      async function generateSummary() {
        showToast('正在生成汇总笔记…')
        try {
          await stream('/summary', { slug: chain.slug }, () => {}, undefined)
          showToast('汇总笔记已写进 总结.md')
        } catch (problem) {
          setError(`汇总笔记生成失败：${problem.message}`)
        }
      }

      async function ask(text) {
        if (!chapter) return
        setBranch({ question: text, answer: '', status: 'streaming' })
        const controller = new AbortController()
        abortRef.current = controller
        try {
          await stream(
            '/ask',
            { slug: chain.slug, chapterId: chapter.chapter.id, question: text },
            (event) => {
              if (event.type === 'delta') {
                setBranch((previous) => (previous ? { ...previous, answer: previous.answer + event.text } : previous))
              } else if (event.type === 'phase') {
                setBranch((previous) => (previous ? { ...previous, phase: event.message } : previous))
              } else if (event.type === 'error') {
                setBranch((previous) => (previous ? { ...previous, status: 'error', answer: previous.answer || event.message } : previous))
              }
            },
            controller.signal,
          )
          setBranch((previous) => (previous ? { ...previous, status: 'done' } : previous))
          const fresh = await call('/open', { slug: chain.slug })
          applyChain(fresh.chain)
        } catch (problem) {
          if (!controller.signal.aborted) {
            setBranch((previous) => (previous ? { ...previous, status: 'error', answer: previous.answer || problem.message } : previous))
          }
        }
      }

      async function send() {
        const text = composer.trim()
        if (text === '' || sending) return
        setComposer('')
        setSending(true)
        setError('')
        try {
          let intent = mode === 'ask' ? 'question' : mode === 'answer' ? 'answer' : null
          if (intent === null) {
            const value = await call('/classify', {
              slug: chain.slug,
              chapterId: chapter?.chapter.id ?? '',
              text,
              mode: quiz ? 'quiz' : 'reading',
            })
            if (value.confidence < 0.55 && value.intent !== 'continue') {
              setChooser({ text, intent: value.intent })
              return
            }
            intent = value.intent
          }
          await dispatch(text, intent)
        } catch (problem) {
          setError(problem.message)
        } finally {
          setSending(false)
        }
      }

      async function gradeExternal(text) {
        if (!chapter || quiz === null) return false
        const target = quiz.find((question) => question.type === 'open' && !(quizState[question.id]?.pass))
        if (!target) return false
        setQuizState((previous) => ({
          ...previous,
          [target.id]: { ...previous[target.id], draft: text, busy: true },
        }))
        try {
          const value = await call('/grade', {
            slug: chain.slug,
            chapterId: chapter.chapter.id,
            questionId: target.id,
            answer: text,
          })
          setQuizState((previous) => ({
            ...previous,
            [target.id]: { draft: text, busy: false, pass: value.pass, feedback: value.feedback },
          }))
        } catch (problem) {
          setQuizState((previous) => ({
            ...previous,
            [target.id]: { ...previous[target.id], busy: false, feedback: problem.message },
          }))
        }
        return true
      }

      async function dispatch(text, intent) {
        if (intent === 'continue') {
          if (quiz === null) await startQuiz()
          else showToast('先在题目里选一个答案')
          return
        }
        if (intent === 'answer') {
          if (quiz === null) {
            await ask(text)
            return
          }
          const graded = await gradeExternal(text)
          if (!graded) showToast('选择题直接点选项；开放题可以在这里直接写答案。')
          return
        }
        await ask(text)
      }

      function closeBranch() {
        setBranch(null)
        scheduleScroll()
      }

      async function resolveDoubt(id, resolved) {
        try {
          const value = await call('/progress', { slug: chain.slug, doubtId: id, action: 'resolveDoubt', resolved })
          applyChain(value.chain)
        } catch (problem) {
          setError(problem.message)
        }
      }

      async function chainEdit(action, body) {
        try {
          const value = await call('/edit', { slug: chain.slug, action, ...body })
          applyChain(value.chain)
          if (action === 'removeChapter' && body.chapterId === chapterId) {
            const next = value.chain.cursor?.chapterId ?? firstChapterId(value.chain)
            if (next) {
              setQuiz(null)
              setQuizState({})
              setBranch(null)
              setChapterId(next)
            }
          }
        } catch (problem) {
          setError(problem.message)
        }
      }

      const railActions = {
        move: (id, direction) => chainEdit('moveChapter', { chapterId: id, direction }),
        remove: (id) => {
          const found = findChapter(chain, id)
          const title = found === null ? '这一章' : found.chapter.title
          if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(`删除「${title}」？正文文件会留在磁盘上，可以手动找回来。`)) return
          }
          chainEdit('removeChapter', { chapterId: id })
        },
        rename: (id, title) => chainEdit('renameChapter', { chapterId: id, title }),
        regenerate: (id) => {
          if (id === chapterId) openChapter(id, true)
          else {
            regenerateRef.current = id
            setChapterId(id)
          }
          showToast('正在用另一种讲法重写这一章…')
        },
        master: (id) => markMastered(id, true),
        add: (afterChapterId, title) => chainEdit('addChapter', { afterChapterId, title }),
      }

      async function openBranch(branchItem) {
        setShowAside(true)
        setBranch({ question: branchItem.question, answer: branchItem.answer, status: 'done' })
      }

      async function changeLength(length) {
        try {
          const value = await call('/progress', { slug: chain.slug, action: 'length', length })
          applyChain(value.chain)
          showToast(`篇幅已切换：${length === 'short' ? '短' : length === 'long' ? '长' : '中等'}（下一节生效）`)
        } catch (problem) {
          setError(problem.message)
        }
      }

      const totals = useMemo(() => {
        const chapters = (chain.chains ?? []).flatMap((link) => link.chapters ?? [])
        return {
          chapters,
          mastered: chapters.filter((item) => item.status === 'mastered').length,
          total: chapters.length,
        }
      }, [chain])

      const currentOrdinal = chapter ? ordinalOf(chain, chapter.chapter.id) : 0

      return h(
        'div',
        { className: 'lc-root' },
        h(
          'div',
          { className: 'lc-header' },
          h('button', { className: 'lc-btn lc-btn-ghost lc-btn-sm', onClick: onBack }, '← 学习库'),
          h('span', { className: 'lc-brand-mark', 'aria-hidden': true }, '链'),
          h('div', { className: 'lc-header-title' }, chain.title),
          h(
            'div',
            { className: 'lc-header-meta' },
            h('span', null, `${totals.mastered}/${totals.total} 章`),
            h('span', { className: 'lc-tag' }, `token ${formatTokens(totalTokens(chain.tokens))}`),
            h(
              'button',
              {
                className: 'lc-btn lc-btn-ghost lc-btn-sm',
                title: '讲解篇幅（下一节生效）：点一下切换 短 → 中 → 长',
                onClick: () => {
                  const order = ['short', 'medium', 'long']
                  const current = chain.settings?.length ?? 'medium'
                  const next = order[(order.indexOf(current) + 1) % order.length]
                  changeLength(next)
                },
              },
              `篇幅 ${(chain.settings?.length ?? 'medium') === 'short' ? '短' : (chain.settings?.length ?? 'medium') === 'long' ? '长' : '中'}`,
            ),
            h(
              'button',
              {
                className: 'lc-btn lc-btn-ghost lc-btn-sm',
                onClick: () => setShowRail((value) => !value),
                title: '打开学习路径',
              },
              `路径 ${totals.mastered}/${totals.total}`,
            ),
            h(
              'button',
              {
                className: 'lc-btn lc-btn-ghost lc-btn-sm',
                onClick: () => setShowAside((value) => !value),
                title: '打开不懂本',
              },
              `不懂本 ${(chain.doubts ?? []).filter((doubt) => !doubt.resolved).length}`,
            ),
          ),
        ),
        h('div', { className: 'lc-progress' }, h('i', { style: { width: `${Math.round((totals.mastered / Math.max(1, totals.total)) * 100)}%` } })),
        h(
          'div',
          { className: 'lc-body' },
          showRail || showAside
            ? h('div', {
                className: 'lc-backdrop',
                onClick: () => {
                  setShowRail(false)
                  setShowAside(false)
                },
              })
            : null,
          showRail
            ? h(
                'div',
                { className: 'lc-drawer lc-drawer-left' },
                h(ChainRail, { chain, currentChapterId: chapterId, onSelect: selectChapter, onOpenBranch: openBranch, actions: railActions }),
              )
            : null,
          h(
            'div',
            { className: 'lc-main', ref: bodyRef },
            h(
              'div',
              { className: 'lc-center' },
              error ? h('div', { className: 'lc-error' }, error) : null,
              branch ? h(BranchCard, { branch, onClose: closeBranch }) : null,
              chapter
                ? h(
                    'div',
                    { className: 'lc-cover' },
                    h(
                      'div',
                      { className: 'lc-cover-top' },
                      h('span', { className: 'lc-cover-step' }, `第 ${currentOrdinal} 章`),
                      h('span', { className: 'lc-cover-total' }, `共 ${totals.total} 章`),
                    ),
                    h('h1', { className: 'lc-h1' }, chapter.chapter.title),
                    chapter.chapter.why ? h('div', { className: 'lc-why' }, chapter.chapter.why) : null,
                  )
                : null,
              lesson.status === 'loading' && lesson.text === ''
                ? h(
                    'div',
                    { className: 'lc-card', style: { display: 'flex', gap: 10, alignItems: 'center' } },
                    h(Spinner),
                    h('span', { className: 'lc-dim' }, `正在写这一节… 已用 ${lessonSeconds} 秒`),
                  )
                : null,
              lesson.text !== '' ? h('div', { className: 'lc-prose' }, renderMarkdown(lesson.text)) : null,
              lesson.status === 'loading' && lesson.text !== ''
                ? h('div', { className: 'lc-dim', style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 } }, h(Spinner), '继续写…')
                : null,
              lesson.status === 'ready'
                ? h(
                    'div',
                    { className: 'lc-actions' },
                    quiz === null
                      ? h(
                          'button',
                          { className: 'lc-btn lc-btn-primary', onClick: startQuiz, disabled: quizBusy },
                          quizBusy ? '出题中…' : '读完了，来检验',
                        )
                      : null,
                    h(
                      'button',
                      { className: 'lc-btn lc-btn-ghost lc-btn-sm', onClick: () => openChapter(chapterId, true) },
                      '换个讲法重讲这节',
                    ),
                    chapter && chapter.chapter.status === 'mastered'
                      ? h('span', { className: 'lc-tag' }, '✓ 已掌握')
                      : null,
                  )
                : null,
              quiz !== null && chapter
                ? h(QuizCard, {
                    key: `${chapter.chapter.id}-quiz`,
                    slug: chain.slug,
                    chapter: chapter.chapter,
                    quiz,
                    state: quizState,
                    setState: setQuizState,
                    onMastered: markMastered,
                  })
                : null,
            ),
          ),
          showAside
            ? h(
                'div',
                { className: 'lc-drawer lc-drawer-right' },
                h(DoubtsAside, {
                  chain,
                  onResolve: resolveDoubt,
                  expandedBranch: branch,
                  onCloseBranch: closeBranch,
                }),
              )
            : null,
        ),
        chooser
          ? h(
              'div',
              { className: 'lc-composer' },
              h(
                'div',
                { className: 'lc-composer-inner' },
                h('div', { className: 'lc-dim', style: { fontSize: 12.5 } }, `「${chooser.text}」—— 这是要答题，还是在提问？`),
                h(
                  'div',
                  { style: { display: 'flex', gap: 8 } },
                  h(
                    'button',
                    {
                      className: 'lc-btn lc-btn-sm',
                      onClick: () => {
                        const text = chooser.text
                        setChooser(null)
                        dispatch(text, 'answer')
                      },
                    },
                    '我在答题',
                  ),
                  h(
                    'button',
                    {
                      className: 'lc-btn lc-btn-primary lc-btn-sm',
                      onClick: () => {
                        const text = chooser.text
                        setChooser(null)
                        ask(text)
                      },
                    },
                    '我在提问',
                  ),
                  h('button', { className: 'lc-btn lc-btn-ghost lc-btn-sm', onClick: () => setChooser(null) }, '算了'),
                ),
              ),
            )
          : h(
              'div',
              { className: 'lc-composer' },
              h(
                'div',
                { className: 'lc-composer-inner' },
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, alignItems: 'center' } },
                  h(
                    'div',
                    { className: 'lc-seg' },
                    ['auto', 'answer', 'ask'].map((value) =>
                      h(
                        'button',
                        {
                          key: value,
                          className: mode === value ? 'lc-seg-on' : '',
                          onClick: () => setMode(value),
                        },
                        value === 'auto' ? '自动' : value === 'answer' ? '我在答题' : '我要提问',
                      ),
                    ),
                  ),
                  h(
                    'span',
                    { className: 'lc-dim', style: { fontSize: 11.5, marginLeft: 'auto', textAlign: 'right' } },
                    mode === 'ask'
                      ? '提问会挂成侧枝，不影响主线'
                      : quiz
                        ? '答题请点上面的选项；开放题在题目下方写'
                        : '随时可以问，不会被当成答题',
                  ),
                ),
                h(
                  'div',
                  { className: 'lc-composer-row' },
                  h('textarea', {
                    className: 'lc-input',
                    rows: 2,
                    placeholder: mode === 'ask' ? '这里任何疑问都可以问，比如「先验概率为什么要这么设？」' : '读到哪里不懂，直接问；或者输入「继续」',
                    value: composer,
                    onChange: (event) => setComposer(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        send()
                      }
                    },
                    disabled: sending,
                  }),
                  h(
                    'button',
                    { className: 'lc-btn lc-btn-primary', onClick: send, disabled: sending || composer.trim() === '' },
                    sending ? '…' : '发送',
                  ),
                ),
              ),
            ),
        toast ? h('div', { className: 'lc-toast' }, toast) : null,
      )
    }

    function BranchCard(props) {
      const { branch, onClose } = props
      return h(
        'div',
        { className: 'lc-branch' },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
          h('span', { className: 'lc-quiz-tag', style: { marginBottom: 0 } }, '支线 · 灵机一动'),
          branch.status === 'streaming' ? h(Spinner) : null,
          branch.phase ? h('span', { className: 'lc-dim', style: { fontSize: 11 } }, branch.phase) : null,
          h('button', { className: 'lc-btn lc-btn-ghost lc-btn-sm', style: { marginLeft: 'auto' }, onClick: onClose }, '回到主线 →'),
        ),
        h('div', { className: 'lc-branch-q' }, branch.question),
        h('div', { className: 'lc-branch-a' }, branch.answer === '' ? '（正在回答…）' : branch.answer),
      )
    }

    function firstChapterId(chain) {
      for (const link of chain.chains ?? []) {
        for (const chapter of link.chapters ?? []) return chapter.id
      }
      return null
    }

    function findChapter(chain, chapterId) {
      for (const link of chain.chains ?? []) {
        for (const chapter of link.chapters ?? []) {
          if (chapter.id === chapterId) return { link, chapter }
        }
      }
      return null
    }

    function ordinalOf(chain, chapterId) {
      let index = 0
      for (const link of chain.chains ?? []) {
        for (const chapter of link.chapters ?? []) {
          index += 1
          if (chapter.id === chapterId) return index
        }
      }
      return 0
    }

    /* ------------------------------------------------------------ */
    /* debug dock: write a change request from any step              */
    /* ------------------------------------------------------------ */

    const DEBUG_TAGS = ['太长', '太短', '太浅', '例子不对', '顺序不对', '这里不懂', '不好看']

    function describeContext(context) {
      if (!context || context.screen === undefined) return '当前：面板首页'
      if (context.screen === 'library') return `当前：学习库 · ${context.targets ?? 0} 个目标`
      if (context.screen === 'intake') return `当前：新学习流程 · ${context.phase ?? ''}${context.stage ? ' · ' + context.stage : ''}`
      if (context.screen === 'workbench') {
        const parts = ['学习工作台']
        if (context.chapter) parts.push(context.chapter)
        if (context.lesson) parts.push(context.lesson === 'loading' ? '生成正文中' : context.lesson === 'ready' ? '读正文' : '未加载')
        if (typeof context.quiz === 'number') parts.push(context.quiz > 0 ? `检验题 ${context.quiz} 道` : '没在做题')
        if (typeof context.mastered === 'number' && typeof context.total === 'number') parts.push(`${context.mastered}/${context.total} 章`)
        if (context.branch) parts.push('支线开着')
        return `当前：${parts.join(' · ')}`
      }
      return `当前：${context.screen}`
    }

    /** A short, human-readable path to the element the user pointed at. */
    function selectorOf(element, root) {
      const parts = []
      let node = element
      while (node && node !== root && parts.length < 4) {
        const tag = node.tagName ? node.tagName.toLowerCase() : ''
        const classes = (node.getAttribute && node.getAttribute('class')) || ''
        const first = classes.split(/\s+/).filter(Boolean).slice(0, 2).join('.')
        parts.unshift(first === '' ? tag : `${tag}.${first}`)
        node = node.parentElement
      }
      return parts.join(' > ')
    }

    function DebugDock(props) {
      const { context, containerRef } = props
      const [picking, setPicking] = useState(false)
      const [picked, setPicked] = useState(null)
      const [open, setOpen] = useState(false)
      const [text, setText] = useState('')
      const [tag, setTag] = useState('')
      const [notes, setNotes] = useState([])
      const [busy, setBusy] = useState(false)
      const [sent, setSent] = useState('')

      useEffect(() => {
        if (!picking) return undefined
        const root = containerRef && containerRef.current
        if (!root) return undefined
        const onClick = (event) => {
          const target = event.target
          if (target && target.closest && target.closest('.lc-debug')) return
          event.preventDefault()
          event.stopPropagation()
          const box = target && target.getBoundingClientRect ? target.getBoundingClientRect() : null
          setPicked({
            selector: selectorOf(target, root),
            text: String(target.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
            size: box ? `${Math.round(box.width)}x${Math.round(box.height)}` : '',
            at: box ? `${Math.round(box.x)},${Math.round(box.y)}` : '',
          })
          setPicking(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setPicking(false)
        }
        root.addEventListener('click', onClick, true)
        window.addEventListener('keydown', onKey)
        return () => {
          root.removeEventListener('click', onClick, true)
          window.removeEventListener('keydown', onKey)
        }
      }, [picking, containerRef])

      async function loadNotes() {
        try {
          const value = await call('/feedback-list', {})
          setNotes(Array.isArray(value.notes) ? value.notes : [])
        } catch {
          /* silent */
        }
      }

      useEffect(() => {
        if (open) loadNotes()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open])

      async function send() {
        const body = text.trim()
        if (body === '' || busy) return
        setBusy(true)
        setSent('')
        try {
          await call('/feedback', {
            kind: 'note',
            step: context?.screen ?? 'unknown',
            tag,
            text: body,
            context: { ...(context ?? {}), picked: picked ?? undefined },
          })
          setText('')
          setTag('')
          setPicked(null)
          setSent('已发给我，我下一步就改')
          await loadNotes()
        } catch (problem) {
          setSent(`发送失败：${problem.message}`)
        } finally {
          setBusy(false)
        }
      }

      const raised = context?.screen === 'workbench'
      const anchorStyle = { bottom: raised ? 132 : 16 }

      if (!open) {
        return h(
          'button',
          {
            className: 'lc-debug-fab',
            style: anchorStyle,
            title: '调试：在任意一步告诉我要怎么改',
            onClick: () => setOpen(true),
          },
          '⌨ 说怎么改',
        )
      }

      return h(
        'div',
        { className: 'lc-debug', style: anchorStyle },
        h(
          'div',
          { className: 'lc-debug-head' },
          h('span', null, '调试 · 直接说这里要怎么改'),
          h(
            'button',
            { className: 'lc-btn lc-btn-ghost lc-btn-sm', onClick: () => setOpen(false) },
            '收起',
          ),
        ),
        h('div', { className: 'lc-debug-context' }, describeContext(context)),
        picked !== null
          ? h(
              'div',
              { className: 'lc-debug-picked' },
              h('span', { className: 'lc-debug-tag lc-debug-tag-on' }, `已选中 ${picked.size}`),
              h('code', { className: 'lc-debug-sel' }, picked.selector),
              picked.text ? h('span', { className: 'lc-dim' }, `「${picked.text}」`) : null,
              h(
                'button',
                { className: 'lc-btn lc-btn-ghost lc-btn-sm', onClick: () => setPicked(null) },
                '清掉',
              ),
            )
          : null,
        h(
          'div',
          { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          h(
            'button',
            {
              className: `lc-btn lc-btn-sm ${picking ? 'lc-btn-primary' : ''}`,
              onClick: () => setPicking((value) => !value),
            },
            picking ? '点你要说的地方…（Esc 取消）' : '⌖ 点哪说哪',
          ),
          h('span', { className: 'lc-dim', style: { fontSize: 11 } }, 'UI 问题就点它，我能看到是哪个元素'),
        ),
        h(
          'div',
          { className: 'lc-debug-tags' },
          DEBUG_TAGS.map((item) =>
            h(
              'button',
              {
                key: item,
                className: `lc-debug-tag ${tag === item ? 'lc-debug-tag-on' : ''}`,
                onClick: () => setTag(tag === item ? '' : item),
              },
              item,
            ),
          ),
        ),
        h('textarea', {
          className: 'lc-debug-input',
          rows: 3,
          placeholder: '比如：这段太书面了，用我踢球能懂的说法 / 这题太简单 / 先别讲公式，先给个例子',
          value: text,
          onChange: (event) => setText(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send()
          },
        }),
        h(
          'div',
          { className: 'lc-debug-actions' },
          h(
            'button',
            { className: 'lc-btn lc-btn-primary lc-btn-sm', onClick: send, disabled: busy || text.trim() === '' },
            busy ? '发送中…' : '发给我（⌘↵）',
          ),
          sent ? h('span', { className: 'lc-dim', style: { fontSize: 11.5 } }, sent) : null,
          h(
            'button',
            {
              className: 'lc-btn lc-btn-ghost lc-btn-sm',
              style: { marginLeft: 'auto' },
              onClick: loadNotes,
            },
            '刷新',
          ),
        ),
        notes.length > 0
          ? h(
              'div',
              { className: 'lc-debug-list' },
              notes.slice(0, 8).map((note) =>
                h(
                  'div',
                  { key: note.id, className: 'lc-debug-note' },
                  h(
                    'div',
                    { className: 'lc-debug-note-head' },
                    h('span', { className: note.done ? 'lc-diag-ok' : 'lc-diag-bad' }, note.done ? '✓ 已处理' : '· 待处理'),
                    note.tag ? h('span', { className: 'lc-debug-tag lc-debug-tag-on' }, note.tag) : null,
                    h('span', { className: 'lc-dim', style: { fontSize: 11, marginLeft: 'auto' } }, note.step ?? ''),
                  ),
                  h('div', { className: 'lc-debug-note-text' }, note.text),
                  note.reply
                    ? h('div', { className: 'lc-debug-reply' }, `我：${note.reply}`)
                    : null,
                ),
              ),
            )
          : null,
      )
    }

    /* ------------------------------------------------------------ */
    /* root                                                          */
    /* ------------------------------------------------------------ */

    function LearnApp() {
      const [screen, setScreen] = useState({ name: 'library' })
      const rootRef = useRef(null)
      const [padTop, setPadTop] = useState(null)
      const [targets, setTargets] = useState([])
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [context, setContext] = useState({ screen: 'library' })
      const [dark, setDark] = useState(() => detectDarkTheme())

      const refresh = useCallback(async () => {
        try {
          const value = await call('/list', {})
          setTargets(Array.isArray(value.targets) ? value.targets : [])
        } catch (problem) {
          setError(problem.message)
        }
      }, [])

      useEffect(() => {
        const timer = window.setInterval(() => {
          const next = detectDarkTheme()
          setDark((previous) => (previous === next ? previous : next))
        }, 1500)
        return () => window.clearInterval(timer)
      }, [])

      useEffect(() => {
        const started = Date.now()
        call('/list', {})
          .then((value) => {
            const count = Array.isArray(value?.targets) ? value.targets.length : -1
            reportOnce('list-ok', 'api-probe', `/list ok in ${Date.now() - started}ms targets=${count}`)
          })
          .catch((problem) => reportOnce('list-fail', 'api-probe-failed', problem.message))
        refresh()
      }, [refresh])

      useEffect(() => {
        // Do not guess the window chrome: measure where the panel really starts
        // and only add padding when the top edge is under the title bar.
        let top = null
        let padReported = null
        let clearance = 0
        try {
          clearance = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-top-clearance')) || 0
        } catch {
          clearance = 0
        }
        try {
          const element = rootRef.current
          if (element && typeof element.getBoundingClientRect === 'function') {
            top = Math.round(element.getBoundingClientRect().top)
            const need = Math.max(0, Math.min(72, Math.round(clearance - top)))
            padReported = need
            setPadTop(need)
          }
        } catch {
          top = null
        }
        if (PROBES_ENABLED)
        reportClient(
          selfTesting ? 'self-test-mounted' : 'panel-mounted',
          `top=${top === null ? 'unknown' : top} clearance=${clearance} pad=${padReported === null ? 'auto' : padReported}`,
        )
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      async function openTarget(slug) {
        setBusy(true)
        setError('')
        try {
          const value = await call('/open', { slug })
          setScreen({ name: 'workbench', chain: value.chain })
        } catch (problem) {
          setError(problem.message)
        } finally {
          setBusy(false)
        }
      }

      async function removeTarget(slug) {
        try {
          await call('/delete', { slug })
          await refresh()
        } catch (problem) {
          setError(problem.message)
        }
      }

      return h(
        'div',
        { className: dark ? 'lc-root lc-dark' : 'lc-root', ref: rootRef, style: padTop === null ? undefined : { paddingTop: padTop } },
        h('style', null, CSS),
        h(DebugDock, { context, containerRef: rootRef }),
        screen.name === 'library'
          ? h(Library, {
              targets,
              busy,
              error,
              reportContext: setContext,
              onOpen: openTarget,
              onDelete: removeTarget,
              onStart: (input) => setScreen({ name: 'intake', input }),
            })
          : null,
        screen.name === 'intake'
          ? h(Intake, {
              input: screen.input,
              reportContext: setContext,
              onCancel: () => {
                setScreen({ name: 'library' })
                refresh()
              },
              onChain: (chain) => {
                setScreen({ name: 'workbench', chain })
                refresh()
              },
              onError: setError,
            })
          : null,
        screen.name === 'workbench'
          ? h(Workbench, {
              chain: screen.chain,
              onBack: () => {
                setScreen({ name: 'library' })
                refresh()
              },
              onChainChange: () => {},
              reportContext: setContext,
            })
          : null,
      )
    }

    /* ------------------------------------------------------------ */
    /* plugin entry                                                  */
    /* ------------------------------------------------------------ */

    const translate = (key) => {
      const dict = {
        'panel.title': '学习',
      }
      return dict[key] ?? key
    }

    let selfTesting = false

    /**
     * Renders the whole panel off-screen once per page load. If it throws or the
     * shell comes up empty, the failure is reported instead of waiting for the
     * user to click the icon and see a blank panel.
     */
    function runSelfRenderProbe() {
      try {
        selfTesting = true
        const host = document.createElement('div')
        host.setAttribute('data-lc-probe', '1')
        host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1240px;height:820px;overflow:hidden;pointer-events:none'
        document.body.appendChild(host)
        const reactDom = require('react-dom/client') || require('react-dom')
        const createRoot = reactDom.createRoot || (reactDom.default && reactDom.default.createRoot)
        if (typeof createRoot !== 'function') {
          selfTesting = false
          reportClient('self-render-failed', 'react-dom createRoot 不可用')
          return
        }
        // Measure whether the transport really streams (frames 120ms apart on
        // the Host) or buffers the whole response.
        ;(async () => {
          try {
            const started = Date.now()
            const response = await fetch(`${API}/stream-probe`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            })
            const type = response.headers.get('content-type') ?? ''
            if (!response.ok) {
              reportClient('stream-probe-failed', `HTTP ${response.status}`)
              return
            }
            if (!type.includes('text/event-stream') || response.body === null) {
              reportClient('stream-probe-buffered', `content-type=${type}`)
              return
            }
            const reader = response.body.getReader()
            const decoder = new TextDecoder()
            const arrivals = []
            let buffer = ''
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let cut = buffer.indexOf('\n\n')
              while (cut >= 0) {
                const frame = buffer.slice(0, cut)
                buffer = buffer.slice(cut + 2)
                if (frame.includes('"tick"')) arrivals.push(Date.now() - started)
                cut = buffer.indexOf('\n\n')
              }
            }
            reportClient('stream-probe', `frames=[${arrivals.join(',')}]ms total=${Date.now() - started}`)
          } catch (error) {
            reportClient('stream-probe-error', String(error && error.message ? error.message : error))
          }
        })()

        ;(async () => {
          try {
            const started = Date.now()
            const value = await call('/diagnose', {})
            const checks = Array.isArray(value?.checks) ? value.checks : []
            const summary = checks.map((check) => `${check.ok ? 'ok' : 'FAIL'}:${check.name}`).join(' ')
            reportClient('diagnose-probe', `${Date.now() - started}ms ${summary}`.slice(0, 400))
          } catch (error) {
            reportClient('diagnose-probe-failed', String(error && error.message ? error.message : error))
          }
        })()

        const probeRoot = createRoot(host)
        probeRoot.render(React.createElement(LearnApp))
        window.setTimeout(() => {
          try {
            const text = host.textContent || ''
            const nodes = host.querySelectorAll('*').length
            const ok = text.includes('想学点什么') || text.includes('开始')
            reportClient(ok ? 'self-render-ok' : 'self-render-empty', `nodes=${nodes} text=${text.slice(0, 120)}`)
          } catch (error) {
            reportClient('self-render-inspect-failed', String(error && error.message ? error.message : error))
          }

          // Second pass: the workbench with a fixture chain. The slug does not
          // exist on disk, so every network call fails fast and no model runs.
          try {
            const probeChain = {
              slug: 'probe-不存在',
              title: '布局探针',
              kind: 'concept',
              settings: { length: 'medium' },
              tokens: { lesson: 1234 },
              cursor: { chainId: 'c1', chapterId: 'ch1', sectionId: 's1' },
              research: { summary: '', pitfalls: [], sources: [] },
              chains: [
                {
                  id: 'c1',
                  title: '探针链',
                  chapters: [
                    { id: 'ch1', title: '第一章标题', why: '为什么', minutes: 10, sections: [], quiz: [], status: 'learning' },
                    { id: 'ch2', title: '第二章标题', why: '', minutes: 12, sections: [], quiz: [], status: 'available' },
                    { id: 'ch3', title: '第三章标题', why: '', minutes: 8, sections: [], quiz: [], status: 'locked' },
                  ],
                },
              ],
              branches: [{ id: 'b1', chapterId: 'ch1', chapterTitle: '第一章标题', question: '这是支线问题？', answer: '支线回答。', status: 'answered' }],
              doubts: [{ id: 'd1', chapterId: 'ch1', chapterTitle: '第一章标题', text: '一个疑问', answer: '一个解答', from: 'branch', resolved: false }],
            }
            probeRoot.render(
              React.createElement(
                "div",
                { className: "lc-root", style: { height: "100%", width: "100%" } },
                React.createElement("style", null, CSS),
                React.createElement(Workbench, {
                  chain: probeChain,
                  onBack: () => {},
                  onChainChange: () => {},
                }),
              ),
            )
            window.setTimeout(() => {
              try {
                const rect = (selector) => {
                  const element = host.querySelector(selector)
                  if (!element) return null
                  const box = element.getBoundingClientRect()
                  return [Math.round(box.width), Math.round(box.height), Math.round(box.x), Math.round(box.y)].join('/')
                }
                const colour = (selector, property) => {
                  const element = host.querySelector(selector)
                  return element === null ? null : getComputedStyle(element)[property]
                }
                const main = host.querySelector('.lc-main')
                const metrics = {
                  probe: [host.clientWidth, host.clientHeight].join('x'),
                  header: rect('.lc-header'),
                  rail: rect('.lc-rail'),
                  main: rect('.lc-main'),
                  aside: rect('.lc-aside'),
                  composer: rect('.lc-composer'),
                  nodes: host.querySelectorAll('.lc-node').length,
                  spurs: host.querySelectorAll('.lc-spur-chip').length,
                  doubts: host.querySelectorAll('.lc-doubt').length,
                  mainScroll: main === null ? null : `${main.clientHeight}/${main.scrollHeight}`,
                  primaryBg: colour('.lc-btn-primary', 'backgroundColor'),
                  primaryFg: colour('.lc-btn-primary', 'color'),
                  rootBg: colour('.lc-root', 'backgroundColor'),
                  rootFg: colour('.lc-root', 'color'),
                  composerTop: (() => {
                    const element = host.querySelector('.lc-composer')
                    if (element === null) return null
                    return Math.round(element.getBoundingClientRect().top)
                  })(),
                }
                reportClient('layout', JSON.stringify(metrics).slice(0, 900))
              } catch (error) {
                reportClient('layout-failed', String(error && error.message ? error.message : error))
              } finally {
                try {
                  probeRoot.unmount()
                  host.remove()
                } catch {
                  /* ignore */
                }
                selfTesting = false
              }
            }, 900)
          } catch (error) {
            selfTesting = false
            reportClient('workbench-probe-failed', String(error && error.message ? error.message : error))
          }
        }, 900)
      } catch (error) {
        selfTesting = false
        reportClient('self-render-failed', `${error && error.message ? error.message : error}\n${(error && error.stack) || ''}`.slice(0, 600))
      }
    }

    /**
     * End-to-end probe. Drives the real flow (research → path → lesson → quiz →
     * grade → branch → unlock → summary) against the real Host and the real
     * model, then reports every step. Runs at most once per version+browser.
     */
    async function runEndToEndProbe() {
      const report = (step, detail) => reportClient(`e2e-${step}`, typeof detail === 'string' ? detail : JSON.stringify(detail))
      const controller = new AbortController()
      const watchdog = window.setTimeout(() => controller.abort(), 240000)
      let slug = null
      try {
        report('begin', `viewport=${window.innerWidth}x${window.innerHeight}`)

        const clarify = await call('/clarify', { input: '期望值' })
        report('clarify', `kind=${clarify.kind} questions=${(clarify.questions ?? []).length} degraded=${clarify.degraded === true}`)

        let chain = null
        let phaseCount = 0
        let startError = null
        const startAt = Date.now()
        await stream(
          '/start',
          { input: '期望值', intake: [], kind: 'concept', length: 'short' },
          (event) => {
            if (event.type === 'phase') phaseCount += 1
            else if (event.type === 'chain') chain = event.chain
            else if (event.type === 'error') startError = event.message
          },
          controller.signal,
        )
        if (startError !== null) {
          report('start-failed', startError)
          return
        }
        if (chain === null) {
          report('start-empty', `phases=${phaseCount} ms=${Date.now() - startAt}`)
          return
        }
        slug = chain.slug
        const chapters = (chain.chains ?? []).flatMap((link) => link.chapters ?? [])
        report('start', {
          ms: Date.now() - startAt,
          phases: phaseCount,
          links: (chain.chains ?? []).length,
          chapters: chapters.map((chapter) => chapter.title),
          tokens: chain.tokens,
          research: (chain.research?.summary ?? '').slice(0, 120),
          pitfalls: (chain.research?.pitfalls ?? []).length,
        })

        const first = chapters[0]
        const second = chapters[1]
        if (!first) {
          report('no-chapter', '')
          return
        }

        let lessonText = ''
        const lessonAt = Date.now()
        await stream(
          '/lesson',
          { slug, chapterId: first.id },
          (event) => {
            if (event.type === 'delta') lessonText += event.text
            else if (event.type === 'error') lessonText = `ERROR:${event.message}`
          },
          controller.signal,
        )
        report('lesson', {
          ms: Date.now() - lessonAt,
          chars: lessonText.length,
          head: lessonText.slice(0, 220),
          hasNextStep: lessonText.includes('下一步'),
        })

        const quiz = await call('/quiz', { slug, chapterId: first.id })
        const questions = quiz.quiz ?? []
        report('quiz', {
          count: questions.length,
          types: questions.map((question) => question.type),
          stem: (questions[0]?.stem ?? '').slice(0, 120),
          options: (questions[0]?.options ?? []).length,
        })

        const single = questions.find((question) => question.type === 'single')
        if (single) {
          const right = await call('/grade', { slug, chapterId: first.id, questionId: single.id, answer: String(single.answer) })
          report('grade-single-right', `pass=${right.pass}`)
          const wrongIndex = (single.answer + 1) % Math.max(2, (single.options ?? []).length)
          const wrong = await call('/grade', { slug, chapterId: first.id, questionId: single.id, answer: String(wrongIndex) })
          report('grade-single-wrong', `pass=${wrong.pass} feedback=${(wrong.feedback ?? '').slice(0, 100)}`)
        }

        const open = questions.find((question) => question.type === 'open')
        if (open) {
          const graded = await call('/grade', {
            slug,
            chapterId: first.id,
            questionId: open.id,
            answer: '条件概率就是在已知某件事发生的前提下，另一件事发生的比例。',
          })
          report('grade-open', `pass=${graded.pass} feedback=${(graded.feedback ?? '').slice(0, 160)}`)
        }

        let branchText = ''
        const branchAt = Date.now()
        await stream(
          '/ask',
          { slug, chapterId: first.id, question: '为什么分母一定要是 P(B)？' },
          (event) => {
            if (event.type === 'delta') branchText += event.text
            else if (event.type === 'error') branchText = `ERROR:${event.message}`
          },
          controller.signal,
        )
        report('branch', { ms: Date.now() - branchAt, chars: branchText.length, text: branchText.slice(0, 200) })

        const mastered = await call('/progress', { slug, chapterId: first.id, action: 'mastered' })
        const unlocked = (mastered.chain?.chains ?? [])
          .flatMap((link) => link.chapters ?? [])
          .find((chapter) => chapter.id === second?.id)
        report('mastered', `unlocked=${unlocked ? unlocked.status : 'none'} allDone=${mastered.masteredAll}`)

        let summaryText = ''
        await stream('/summary', { slug }, (event) => {
          if (event.type === 'delta') summaryText += event.text
        }, controller.signal)
        report('summary', `chars=${summaryText.length} head=${summaryText.slice(0, 160)}`)

        report('done', `slug=${slug} tokens=${JSON.stringify(chain.tokens)}`)
      } catch (error) {
        report('error', `${error && error.message ? error.message : error}`)
      } finally {
        window.clearTimeout(watchdog)
      }
    }

    /** One-off probe: fetch the quiz of an existing target and report why it came back empty. */
    async function runRawProbe() {
      try {
        const list = await call('/list', {})
        const targets = Array.isArray(list.targets) ? list.targets : []
        const target = targets[0]
        if (!target) {
          reportClient('raw-probe', 'no-target')
          return
        }
        const opened = await call('/open', { slug: target.slug })
        const chapters = (opened.chain?.chains ?? []).flatMap((link) => link.chapters ?? [])
        const chapter = chapters.find((item) => (item.quiz ?? []).length === 0) ?? chapters[0]
        if (!chapter) {
          reportClient('raw-probe', 'no-chapter')
          return
        }
        const quiz = await call('/quiz', { slug: target.slug, chapterId: chapter.id })
        reportClient('raw-probe', JSON.stringify({ slug: target.slug, chapter: chapter.title, count: (quiz.quiz ?? []).length, debug: quiz.debug }).slice(0, 900))
      } catch (error) {
        reportClient('raw-probe-failed', String(error && error.message ? error.message : error))
      }
    }

    return {
      inject: ['slots'],
      // Exposed for the offline render harness only; the Host never reads this.
      __screens: { Library, Intake, Workbench, QuizCard },
      __css: CSS,
      apply(ctx) {
        if (PROBES_ENABLED) reportClient('module-loaded')
        try {
          if (!window.__LC_ERROR_HOOKS__) {
            window.__LC_ERROR_HOOKS__ = true
            window.addEventListener('error', (event) => {
              const target = event.target && event.target !== window ? event.target : null
              reportOnce(
                `${event.message}${target ? ':' + (target.tagName || '') : ''}`,
                'window-error',
                `${event.message ?? 'resource error'} @ ${event.filename ?? ''}:${event.lineno ?? ''}`,
              )
            })
            window.addEventListener('unhandledrejection', (event) => {
              const reason = event.reason
              reportOnce(String(reason && reason.message ? reason.message : reason), 'unhandled-rejection', String(reason && reason.stack ? reason.stack : reason))
            })
          }
        } catch {
          /* ignore */
        }
        ctx.effect(() => {
          const disposeMain = ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: PANEL_ID }, LearnApp),
          )
          const disposePanel = ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 30,
                label: () => translate('panel.title'),
              },
              PanelIcon,
            ),
          )
          return () => {
            disposePanel?.()
            disposeMain?.()
          }
        }, 'learnchain: panel')
        if (PROBES_ENABLED) {
          let shouldRunRaw = true
          try {
            const rawKey = 'dsh-learnchain-raw-v1'
            shouldRunRaw = window.localStorage.getItem(rawKey) === null
            if (shouldRunRaw) window.localStorage.setItem(rawKey, String(Date.now()))
          } catch {
            shouldRunRaw = true
          }
          if (shouldRunRaw) window.setTimeout(runRawProbe, 1800)
        }
        if (PROBES_ENABLED) {
          let shouldRunE2E = true
          try {
            const e2eKey = 'dsh-learnchain-e2e-v3'
            shouldRunE2E = window.localStorage.getItem(e2eKey) === null
            if (shouldRunE2E) window.localStorage.setItem(e2eKey, String(Date.now()))
          } catch {
            shouldRunE2E = true
          }
          if (shouldRunE2E) window.setTimeout(runEndToEndProbe, 2500)
        }

        if (PROBES_ENABLED) {
          let shouldRunDaily = true
          try {
            const probeKey = 'dsh-learnchain-probe-v2'
            const today = new Date().toISOString().slice(0, 10)
            shouldRunDaily = window.localStorage.getItem(probeKey) !== today
            if (shouldRunDaily) window.localStorage.setItem(probeKey, today)
          } catch {
            shouldRunDaily = true
          }
          if (shouldRunDaily) window.setTimeout(runSelfRenderProbe, 400)
        }
      },
    }
  },
})

// hmr probe 222435

// stream probe reload 222709

// doc commit 222811

// raw probe trigger 223142

// e2e v2 trigger 223450
