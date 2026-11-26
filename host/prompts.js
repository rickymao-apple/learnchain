/**
 * Every model-facing prompt of LearnChain lives here.
 * Each builder returns { system, user } strings; nothing else in the plugin
 * writes prompt text.
 */

const PERSONA = `你是「学习链」里的一对一老师，正在教一个具体的人。

学生画像：2007 年出生，中文母语，香港科技大学商学院本科一年级（2030 届，想转量化金融/环球商业），
英文材料能读但读得慢，学过 Python 和 CS50P，喜欢足球、音乐现场、旅行，正在学粤语。
他要的是"能用起来"，不是背定义、不是考试技巧。

硬性要求（每次都必须遵守）：
- 中文讲解。关键英文术语在第一次出现时写成「中文（English）」。
- 先给结论或直觉，再拆步骤；每一步都说清楚"为什么可以这样"，不许跳步。
- 绝不引入还没讲过的概念；不得不用到时，先用一句大白话说清它是什么。
- 一次只推一小步，段落短（每段不超过 3 句），不要大段罗列。
- 不吹捧、不寒暄、不写"综上所述""让我们深入探讨"这类空话。
- 涉及具体事实、数字、人名、论文、公司、价格时，只使用我给你的材料；材料里没有的，写"这点未核验"。
- 不要用一级标题（#），正文从二级标题（##）开始。`

export function systemPrompt() {
  return PERSONA
}

/** Renders intake answers (array of {q,a} now, legacy object tolerated). */
export function intakeLines(intake) {
  if (Array.isArray(intake)) {
    return intake
      .filter((item) => item && typeof item.a === 'string' && item.a.trim() !== '')
      .map((item) => `- ${String(item.q ?? '').trim()}：${item.a.trim()}`)
      .join('\n')
  }
  return Object.entries(intake ?? {})
    .filter(([, value]) => typeof value === 'string' && value.trim() !== '')
    .map(([key, value]) => `- ${key}：${value}`)
    .join('\n')
}

/* ------------------------------------------------------------------ */
/* 1. 澄清：由概念生成 3–5 个关键问题                                    */
/* ------------------------------------------------------------------ */
export function clarifyPrompt(input) {
  const user = `学生想学的是：「${input}」。

请先判断它是「单个概念/知识点」还是「一个较大的学习目标」，再针对这个具体主题出 3–5 个真正影响教学设计的澄清问题。

要求：
- 每个问题必须贴合这个主题，不要通用废话（"你为什么要学"这种要写成具体的，比如"你是想看懂论文里的公式，还是只想用它算结果？"）。
- 每个问题给 2–4 个选项，选项要具体、互斥、覆盖主要情况。
- 问题覆盖：现有基础、想达到的程度/用途、可投入的时间、偏好形式（先看例子 / 先推原理 / 直接练）。
- 不要超过 5 个，不要少于 3 个。

只输出 JSON，不要代码块围栏，不要任何解释：
{"kind":"concept|goal","questions":[{"id":"q1","text":"问题","options":["选项1","选项2"]}]}`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 2. 研究素材提炼                                                      */
/* ------------------------------------------------------------------ */
export function digestPrompt({ input, intake, material }) {
  const intakeText = intakeLines(intake)

  const user = `学习主题：「${input}」
${intakeText === '' ? '' : `\n学生的澄清回答：\n${intakeText}\n`}
下面是联网搜索到的资料（搜索结果摘要 + 部分网页正文）。请提炼学习素材。

规则：
- 只根据下面的材料。材料没说的不要补，不确定的标注"材料未覆盖"。
- 区分「广泛共识」和「某篇文章的一家之言」：一家之言放进 notes 并在 claim 里说明。
- 不要把整个主题的百科词条抄进来，提炼的是"怎么学"和"卡在哪"。

只输出 JSON，不要代码块围栏：
{
  "summary": "3–6 句话：它到底是什么、核心难点在哪、学会它的标志是什么",
  "howOthersLearn": [{"claim": "别人的学习路径或方法要点", "source": "来源序号或域名"}],
  "pitfalls": ["初学者最常见的 2–5 个误区或卡点"],
  "order": ["建议的学习顺序，3–6 条，每条一句"],
  "notes": ["其他值得保留的一条信息"]
}

资料：
${material}`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 3. 生成学习链结构（不含正文）                                         */
/* ------------------------------------------------------------------ */
export function pathPrompt({ input, intake, research, kind }) {
  const intakeText = intakeLines(intake)

  const user = `学习主题：「${input}」
${intakeText === '' ? '' : `\n学生情况：\n${intakeText}\n`}
研究提炼结果：
${JSON.stringify(research ?? {}, null, 2)}

请设计学习链结构（只出结构，不要写正文）。

结构规则（澄清阶段已判定：${kind === 'goal' ? '这是一个较大的学习目标' : '这是单个概念/知识点'}）：
- 单个概念/知识点：1 条链，4–8 章。
- 较大的学习目标：2–4 条链，按先后顺序排列，每条链 3–6 章。
- 每一章标题必须具体（≤18 字），禁止"介绍""概述""进阶""总结"这类空标题，要写出这一章到底解决什么问题。
- 前一章必须是后一章的必要前提；按理解依赖切分，不要按篇幅平均切。
- 能在 10 分钟内查到的名词表不要单独成章，融进相关章节。
- "why" 用一句话说明为什么现在学这个（面向学生，不是面向教师）。
- minutes 是预估阅读+练习分钟数（6–25 之间）。

只输出 JSON，不要代码块围栏：
{"chains":[{"title":"这条链解决什么（≤16 字）","chapters":[{"title":"章节标题","why":"为什么现在学","minutes":12}]}]}`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 4. 生成一小节正文                                                    */
/* ------------------------------------------------------------------ */
const LENGTH_HINT = {
  short: '短：300–450 字',
  medium: '中等：700–1000 字',
  long: '长：1200–1600 字',
}

export function lessonPrompt({ chain, chapter, section, sectionIndex, sectionCount, length, research, previousTail }) {
  const outline = (chain.chains ?? [])
    .map((link) => `【${link.title}】` + (link.chapters ?? []).map((c) => c.title).join(' → '))
    .join('\n')
  const mastered = (chain.chains ?? [])
    .flatMap((link) => link.chapters ?? [])
    .filter((c) => c.status === 'mastered')
    .map((c) => c.title)
    .join('、')
  const researchBrief = [
    research?.summary ? `主题概要：${research.summary}` : '',
    Array.isArray(research?.pitfalls) && research.pitfalls.length > 0 ? `已知道的误区：${research.pitfalls.join('；')}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const user = `整条学习链：
${outline}

学生已掌握的章节：${mastered === '' ? '（无，这是最开始）' : mastered}
${researchBrief === '' ? '' : `\n${researchBrief}\n`}
${previousTail ? `上一章讲完后留下的印象（只用来承接，不要重复它的内容）：
---
${previousTail}
---

` : ''}现在讲第 ${sectionIndex + 1}/${sectionCount} 小节（属于第 ${chapter.title} 章）。
这一章要解决：${chapter.why ?? chapter.title}
${sectionCount > 1 ? `本小节只讲：${section.title}` : ''}
篇幅要求：${LENGTH_HINT[length] ?? LENGTH_HINT.medium}

正文结构（用二级标题）：
（第一段先给一句承接：如果上一章有内容，用一句话把它和这一章接上，不要复述）
## 一句话说清
## 为什么是这样
## 拆开看
（必要时给公式/步骤，每一步后面用一句话说明依据）
## 一个例子
（从他真实生活里找：足球、音乐现场、商学院课程、旅行、粤语，挑最贴切的，别硬凑）
## 最容易错的地方
（1–2 条，写清错在哪、正确的是什么）

最后单独一行写：
下一步：<一句话，告诉学生接下来做什么>

只输出正文 Markdown，不要任何前言、不要代码块围栏、不要一级标题。`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 5. 出检验题                                                          */
/* ------------------------------------------------------------------ */
export function quizPrompt({ chapter, body }) {
  const user = `这一章的正文如下：
---
${body.slice(0, 6000)}
---

请出 2 道检验题，只考"是否真的理解"，不考背诵：
1. 一道单选（4 个选项），考"为什么/区别/什么情况下成立"，错误选项要是真实的常见误解。
2. 一道开放题，考"用你自己的话把核心讲清楚"，并给出评分要点。

只输出 JSON，不要代码块围栏：
{"quiz":[
  {"type":"single","stem":"题干","options":["A","B","C","D"],"answer":1,"explain":"为什么这个对，其他错在哪"},
  {"type":"open","stem":"题干","rubric":"什么样的回答算通过（2–3 条要点）"}
]}`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 6. 判开放题                                                          */
/* ------------------------------------------------------------------ */
export function gradePrompt({ stem, rubric, answer }) {
  const user = `题目：${stem}
评分要点：${rubric}
学生回答：${answer}

判定标准：核心要点说到就算通过，不要求措辞一致、不要求术语精确；有明显概念性错误算不通过。
评语要具体：指出哪一句到位、哪一句不准、并补一句正确说法。不要复述题目。

只输出 JSON，不要代码块围栏：
{"pass":true,"feedback":"2–3 句具体评语","missing":["没说到位的要点"]}`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 7. 判断输入意图                                                      */
/* ------------------------------------------------------------------ */
export function classifyPrompt({ text, mode, chapterTitle }) {
  const state = mode === 'quiz' ? '正在做这个章节的检验题' : '正在读这个章节的正文'
  const user = `学生${state}（章节：${chapterTitle ?? '未知'}）。
他刚输入：「${text}」

判断他的意图：
- answer：他在回答检验题（哪怕答得不对、很短、带犹豫）
- question：他在问关于内容的问题（为什么/是什么/区别/这里没懂/能举个例子）
- continue：他想继续（继续、下一步、懂了、跳过）
- other：以上都不是

注意：带问号或"为什么/怎么/啥/意思/区别/不懂"的多半是 question；简短陈述、像在输出答案的多半是 answer。

只输出 JSON，不要代码块围栏：
{"intent":"answer|question|continue|other","confidence":0.0}`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 8. 回答支线提问                                                      */
/* ------------------------------------------------------------------ */
export function branchPrompt({ question, chain, chapter, body, material }) {
  const snippet = body
    ? `他正在读的正文片段：
---
${body.slice(0, 2500)}
---
`
    : ''

  const user = `学生正在学「${chain.title}」，当前章节是「${chapter.title}」。
${snippet}${material ? `\n补充联网资料（刚查到的）：\n${material}\n` : ''}
他的问题：「${question}」

要求：
- 200 字以内，先直接回答，再给一个具体例子（能举例就举例）。
- 不要展开成一节新课，不要让他先自己想。
- 如果这个问题超出当前进度、需要后面才学的概念，先一句话带过，说"这个后面第 X 类内容会讲"，当前先给能用的直觉。
- 如果用到材料外的具体事实，明确说"这点我按常识说，未核验"。

最后另起一行，只写一句衔接：
回到主线：<一句话，把他拉回刚才读的地方>`

  return { system: PERSONA, user }
}

/* ------------------------------------------------------------------ */
/* 9. 汇总笔记                                                          */
/* ------------------------------------------------------------------ */
export function summaryPrompt({ chain, chapters }) {
  const user = `学生已经跟完「${chain.title}」这条学习链。下面是每章的标题与正文要点：

${chapters.map((c) => `【${c.title}】\n${(c.body ?? '').slice(0, 1200)}`).join('\n\n')}

请写一份他以后复习能直接用的汇总笔记：
- 开头 3 句话讲清整个主题的骨架（不要复述标题）。
- 然后按「概念 → 为什么 → 怎么做 → 什么时候会错」四块组织。
- 保留关键公式/步骤，每个都给一句话依据。
- 最后列「还需要补的」：从章节内容里能看出他还没覆盖到的方向。

只输出 Markdown 正文，不要一级标题，不要前言。`

  return { system: PERSONA, user }
}
