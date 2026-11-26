/**
 * Client smoke test: loads client.js with a fake module loader, fake React and
 * a fake Cordis context, then renders the real screens and clicks through the
 * chain editor. Asserts on rendered content, not just "did not throw".
 *
 *   node test/client-smoke.mjs
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

let cursor = 0
let slots = []

const React = {
  createElement(type, props, ...children) {
    // Render function components eagerly so the test walks real output.
    const resolved = { ...(props ?? {}) }
    if (children.length === 1) resolved.children = children[0]
    else if (children.length > 1) resolved.children = children.flat(2)
    if (typeof type === 'function') return type(resolved)
    return { type, props: resolved, children: children.flat(2) }
  },
  useState(initial) {
    const index = cursor++
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
    return [
      slots[index],
      (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next
      },
    ]
  },
  useEffect() {
    cursor += 1
  },
  useRef() {
    cursor += 1
    if (!(cursor - 1 in slots)) slots[cursor - 1] = { current: null }
    return slots[cursor - 1]
  },
  useMemo(fn) {
    cursor += 1
    return fn()
  },
  useCallback(fn) {
    cursor += 1
    return fn
  },
}

const registrations = []
const ctx = {
  effect(fn, label) {
    const disposer = fn()
    if (typeof disposer !== 'function') throw new Error(`effect ${label} 没有返回 disposer`)
    return disposer
  },
  slots: {
    inject(name, callback) {
      const disposer = callback()
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}

let exportsValue = null
const window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      exportsValue = { id, ...factory(() => React) }
    },
  },
  requestAnimationFrame(callback) {
    callback()
  },
  setTimeout() {
    return 0
  },
  confirm() {
    return true
  },
}

const DIAGNOSE = {
  checks: [
    { name: '模型', ok: true, detail: 'deepseek-account / deepseek-flash' },
    { name: '联网搜索', ok: false, detail: '搜索失败：timeout' },
    { name: '写入学习目录', ok: true, detail: '/tmp/learnchain-test-library' },
  ],
  root: '/tmp/learnchain-test-library',
  version: '0.1.0',
}

const fetchCalls = []
const fakeFetch = async (url) => {
  fetchCalls.push(String(url))
  const value = String(url).includes('/diagnose') ? DIAGNOSE : {}
  return new Response(JSON.stringify({ ok: true, value }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const run = new Function('window', 'fetch', 'AbortController', 'TextDecoder', 'TextEncoder', 'Response', 'ReadableStream', source)
run(window, fakeFetch, AbortController, TextDecoder, TextEncoder, Response, ReadableStream)

/* ---------------- tree helpers ---------------- */

function walk(node, visit) {
  if (!node) return
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'function') return
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function byClass(tree, className) {
  const found = []
  walk(tree, (node) => {
    const value = node.props?.className
    if (typeof value === 'string' && value.split(/\s+/).includes(className)) found.push(node)
  })
  return found
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.children ?? [])
}

function assert(condition, message) {
  if (!condition) {
    console.error(`✗ ${message}`)
    process.exit(1)
  }
  console.log(`✓ ${message}`)
}

/* ---------------- module + registration ---------------- */

assert(exportsValue !== null, 'client.js 调用了 __ModuleLoader__.load')
assert(exportsValue.id === '@local/learnchain', `模块 id：${exportsValue.id}`)
assert(Array.isArray(exportsValue.inject) && exportsValue.inject.includes('slots'), 'inject 声明包含 slots')

exportsValue.apply(ctx)
assert(fetchCalls.every((url) => !url.includes('/hello')), '交付版本关闭探针后不发送遥测')
const panel = registrations.find((item) => item.options?.name === 'sidebar.panellist')
const main = registrations.find((item) => item.options?.name === 'main')
assert(panel !== undefined, '注册了 sidebar.panellist')
assert(main !== undefined, '注册了 main')
assert(panel.options.id === main.options.key, `sidebar.panellist.id === main.key（${main.options.key}）`)
assert(panel.options.label() === '学习', `面板标签：${panel.options.label()}`)

cursor = 0
const icon = panel.component({ size: 20, active: true })
assert(icon && icon.type === 'svg', '图标组件返回 svg')

const App = main.component

/* ---------------- library ---------------- */

slots = []
cursor = 0
const libraryTree = App()
assert(textOf(libraryTree).includes('想学点什么'), '学习库渲染出标题与输入框')
assert(byClass(libraryTree, 'lc-hero-input').length === 1, '学习库有概念输入框')
const heroInputs = byClass(libraryTree, 'lc-hero-input')
const placeholder = String(heroInputs[0].props.placeholder ?? '')
assert(!placeholder.includes('比如'), '搜索框占位符不再带「比如」')
assert(placeholder.startsWith('试试：'), `占位符一次只显示一个概念：${placeholder}`)
assert(!textOf(libraryTree).includes('学习过程中你随时可以提问'), '首页那句提示已删除')
assert(byClass(libraryTree, 'lc-lib-hint').length === 0, '首页提示行节点已移除')

/* ---------------- library: 环境自检 ---------------- */

slots = []
cursor = 0
let diagTree = App()
const diagButtons = []
walk(diagTree, (node) => {
  if (node.type === 'button' && textOf(node).includes('环境自检')) diagButtons.push(node)
})
assert(diagButtons.length === 1, '学习库有「环境自检」按钮')
await diagButtons[0].props.onClick()
cursor = 0
diagTree = App()
const diagRows = byClass(diagTree, 'lc-diag-row')
assert(diagRows.length === 3, `自检结果渲染 ${diagRows.length} 行`)
assert(textOf(diagRows[0]).includes('模型'), '第一行是模型检查')
assert(byClass(diagTree, 'lc-diag-bad').length === 1, '失败项用红色 ✗ 标记')
assert(byClass(diagTree, 'lc-diag-ok').length === 2, '通过项用绿色 ✓ 标记')
assert(textOf(diagTree).includes('DSH学习'), '自检显示学习目录路径')

/* ---------------- intake ---------------- */

slots = [{ name: 'intake', input: '贝叶斯定理' }]
cursor = 0
const intakeTree = App()
assert(textOf(intakeTree).includes('贝叶斯定理'), '澄清页显示输入的概念')

/* ---------------- debug dock ---------------- */

slots = []
cursor = 0
const dockTree = App()
const dockButtons = []
walk(dockTree, (node) => {
  if (node.type === 'button' && textOf(node).includes('说怎么改')) dockButtons.push(node)
})
assert(dockButtons.length === 1, '有「说怎么改」入口按钮')
dockButtons[0].props.onClick()
cursor = 0
const dockOpen = App()
const dockText = textOf(dockOpen)
assert(dockText.includes('调试 · 直接说这里要怎么改'), '调试面板能打开')
assert(dockText.includes('当前：'), '调试面板显示当前所在步骤')
for (const tag of ['太长', '太短', '例子不对', '这里不懂']) {
  assert(dockText.includes(tag), `快捷标签：${tag}`)
}
assert(byClass(dockOpen, 'lc-debug-input').length === 1, '有反馈输入框')

/* ---------------- intake: 生成中只显示阶段，不显示过程 ---------------- */

slots = [{ name: 'intake', input: '期望值' }]
cursor = 0
App()
const phaseIndex = slots.findIndex((value) => value === 'clarify')
assert(phaseIndex > 0, `定位到澄清阶段状态槽 index=${phaseIndex}`)
slots[phaseIndex] = 'build'
const stageIndex = slots.findIndex((value, index) => index !== phaseIndex && value === 'research')
if (stageIndex > 0) slots[stageIndex] = 'digest'
cursor = 0
const buildTree = App()
const buildText = textOf(buildTree)
for (const label of ['搜集资料', '整理资料', '排学习链']) {
  assert(buildText.includes(label), `生成中有阶段提示：${label}`)
}
assert(buildText.includes('正在准备你的学习链'), '有总标题')
assert(!/"chains"|"summary"|"quiz"|attempts=|raw=|http/.test(buildText), '生成中不泄露模型输出与检索细节')
assert(byClass(buildTree, 'lc-delta').length === 0, '没有原始输出框')

/* ---------------- workbench: rail from the real chain ---------------- */

const chain = {
  slug: '测试概念',
  title: '测试概念',
  kind: 'concept',
  settings: { length: 'medium' },
  tokens: { research: 800, lesson: 1200, branch: 300 },
  cursor: { chainId: 'c1', chapterId: 'ch1', sectionId: 's1' },
  research: { summary: '测试摘要', pitfalls: ['误区一'], sources: [] },
  chains: [
    {
      id: 'c1',
      title: '第一条链',
      chapters: [
        {
          id: 'ch1',
          title: '第一章',
          why: '为什么先学这个',
          minutes: 10,
          sections: [{ id: 's1', title: '第一章', file: '01-第一章.md' }],
          status: 'learning',
          quiz: [],
        },
        { id: 'ch2', title: '第二章', why: '', minutes: 12, sections: [], status: 'locked', quiz: [] },
        { id: 'ch3', title: '第三章', why: '', minutes: 8, sections: [], status: 'mastered', quiz: [] },
      ],
    },
  ],
  branches: [
    { id: 'b1', chapterId: 'ch1', chapterTitle: '第一章', question: '这是啥？', answer: '就是那个。', status: 'answered' },
  ],
  doubts: [
    { id: 'd1', chapterId: 'ch1', chapterTitle: '第一章', text: '这是啥？', answer: '就是那个。', from: 'branch', resolved: false },
    { id: 'd2', chapterId: 'ch1', chapterTitle: '第一章', text: '已经懂了', answer: '', from: 'manual', resolved: true },
  ],
}

// Only seed the App-level state; every child component then initialises itself,
// so this test does not depend on hook ordinal arithmetic.
slots = [{ name: 'workbench', chain }]
cursor = 0
let tree = App()

// Reading-first: the chain and the doubts live in drawers, closed by default.
assert(byClass(tree, 'lc-node').length === 0, '默认不显示链条（专注阅读）')
assert(byClass(tree, 'lc-prose').length === 0, '正文未加载时不渲染 prose')
assert(textOf(tree).includes('token 2300'), '头部显示累计 token 2300')

const railButton = []
walk(tree, (node) => {
  if (node.type === 'button' && textOf(node).startsWith('路径')) railButton.push(node)
})
assert(railButton.length === 1, '头部有「路径」开关')
railButton[0].props.onClick({ stopPropagation() {} })
cursor = 0
tree = App()
const nodeTitles = byClass(tree, 'lc-node-title').map(textOf)
assert(nodeTitles.length === 3, `打开抽屉后链条渲染出 ${nodeTitles.length} 个章节节点`)
assert(nodeTitles.some((title) => title.includes('第一章')), '节点显示真实章节标题')
assert(byClass(tree, 'lc-drawer-left').length === 1, '链条在左侧抽屉里')
assert(byClass(tree, 'lc-spur-chip').length === 1, '支线侧枝渲染在链条上')
assert(byClass(tree, 'lc-node-more').length === 3, '每个章节节点都有编辑入口')
assert(byClass(tree, 'lc-rail-add').length === 1, '链条末尾有「加一节」入口')

const doubtButton = []
walk(tree, (node) => {
  if (node.type === 'button' && textOf(node).startsWith('不懂本')) doubtButton.push(node)
})
assert(doubtButton.length === 1, '头部有「不懂本」开关')
doubtButton[0].props.onClick({ stopPropagation() {} })
cursor = 0
tree = App()
assert(byClass(tree, 'lc-drawer-right').length === 1, '不懂本在右侧抽屉里')
assert(byClass(tree, 'lc-doubt').length === 2, '不懂本列出 2 条（未解决 + 已懂）')

/* ---------------- workbench: lesson + quiz ---------------- */

const quiz = [
  { id: 'q1', type: 'single', stem: '先验指的是什么？', options: ['证据后', '证据前', '无关'], answer: 1, explain: '证据前。' },
  { id: 'q2', type: 'open', stem: '用你自己的话说清似然。', rubric: '说清前提' },
]

// Find the workbench state slots by shape instead of by index, so adding a
// hook inside the component cannot silently make this test vacuous.
const lessonIndex = slots.findIndex(
  (value) => value && typeof value === 'object' && value.status === 'idle' && typeof value.text === 'string',
)
assert(lessonIndex > 0, `定位到正文状态槽 index=${lessonIndex}`)
slots[lessonIndex] = {
  status: 'ready',
  text: '## 一句话说清\n先验 + 证据 → 后验。\n\n## 拆开看\n1. 第一步\n2. 第二步\n\n$$P(A\\mid B)=\\frac{P(A\\cap B)}{P(B)}$$\n\n- 要点一\n- 要点二\n\n```js\nconst a = 1\n```\n\n> 引用一句\n\n**重点**和*斜体*还有`代码`，以及 [链接](https://example.com)\n\n下一步：做一道题。',
}
slots[lessonIndex + 1] = quiz
slots[lessonIndex + 2] = { q1: { chosen: 0, pass: false, feedback: '不对，正确是 B。' } }
cursor = 0
tree = App()

assert(byClass(tree, 'lc-prose')[0] !== undefined, 'Markdown 正文渲染成 prose 容器')
const prose = byClass(tree, 'lc-prose')[0]
let headings = 0
walk(prose, (node) => {
  if (node.type === 'h2') headings += 1
})
assert(headings >= 2, `正文渲染出 ${headings} 个二级标题`)
let codeBlocks = 0
walk(prose, (node) => {
  if (node.type === 'pre') codeBlocks += 1
})
assert(codeBlocks === 1, '代码块渲染成 pre')
assert(textOf(prose).includes('下一步：做一道题。'), '正文保留「下一步」')
const formulas = byClass(tree, 'lc-formula')
assert(formulas.length === 1, '公式块渲染成 lc-formula')
assert(textOf(formulas[0]) === 'P(A ∣ B) = P(A ∩ B)/P(B)', `LaTeX 转成可读文本：${textOf(formulas[0])}`)
assert(byClass(tree, 'lc-quiz').length === 1, '检验题区块渲染')
assert(byClass(tree, 'lc-option').length === 3, '单选题 3 个选项')
assert(textOf(tree).includes('先验指的是什么？'), '题干渲染')
assert(textOf(tree).includes('不对，正确是 B。'), '已作答反馈渲染')
assert(byClass(tree, 'lc-option-right').length === 1, '正确选项高亮')
assert(byClass(tree, 'lc-option-wrong').length === 1, '误选项高亮')

/* ---------------- chain editor: 菜单 / 重命名 / 加一节 ---------------- */

slots = [{ name: 'workbench', chain }]
cursor = 0
tree = App()
// the chain lives in a closed drawer now: open it first
walk(tree, (node) => {
  if (node.type === 'button' && textOf(node).startsWith('路径')) node.props.onClick({ stopPropagation() {} })
})
cursor = 0
tree = App()
byClass(tree, 'lc-node-more')[0].props.onClick({ stopPropagation() {} })
cursor = 0
tree = App()

const menus = byClass(tree, 'lc-menu')
assert(menus.length === 1, '点 ⋯ 后打开章节编辑菜单')
const labels = byClass(tree, 'lc-menu-item').map(textOf)
for (const label of ['上移', '下移', '重命名', '重讲这一章', '标记这章已掌握', '删除这一章']) {
  assert(labels.includes(label), `菜单项：${label}`)
}

byClass(tree, 'lc-menu-item')
  .find((item) => textOf(item) === '重命名')
  .props.onClick({ stopPropagation() {} })
cursor = 0
tree = App()
const renameInput = byClass(tree, 'lc-rail-input')[0]
assert(renameInput !== undefined, '点「重命名」出现内联输入框')
assert(renameInput.props.value === '第一章', '输入框预填当前标题')

let renameCommitted = null
renameInput.props.onChange({ target: { value: '改过的标题' } })
cursor = 0
tree = App()
const renameInput2 = byClass(tree, 'lc-rail-input')[0]
renameInput2.props.onKeyDown({ key: 'Enter' })
assert(true, '重命名回车提交不抛错')

byClass(tree, 'lc-rail-add')[0].props.onClick({ stopPropagation() {} })
cursor = 0
tree = App()
const addInput = byClass(tree, 'lc-rail-add-input')[0]
assert(addInput !== undefined, '点「加一节」出现内联输入框')
assert(addInput.props.placeholder.includes('章节标题'), '加一节输入框有提示文案')

console.log('\n全部客户端冒烟检查通过')
