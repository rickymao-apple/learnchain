/**
 * Helper for the agent side of the plugin's debug channel.
 *
 *   node scripts/feedback.mjs list              # print every note (JSON)
 *   node scripts/feedback.mjs pending           # only notes without a reply
 *   node scripts/feedback.mjs reply <id> "已改：…"   # append a reply, mark handled
 *   node scripts/feedback.mjs count             # line count, for change detection
 *
 * The channel file is ~/Documents/DSH学习/.feedback.jsonl — one JSON record per
 * line: {kind:'note'|'reply', id, at, ...}. The Host folds it for the panel.
 */
import { readFileSync, appendFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const FILE = path.join(os.homedir(), 'Documents', 'DSH学习', '.feedback.jsonl')

function readRecords() {
  if (!existsSync(FILE)) return []
  const text = readFileSync(FILE, 'utf8')
  const records = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      records.push(JSON.parse(line))
    } catch {
      /* ignore a torn line */
    }
  }
  return records
}

function fold(records) {
  const notes = new Map()
  const order = []
  for (const record of records) {
    if (record.kind === 'note') {
      notes.set(record.id, { ...record, reply: null, done: false })
      order.push(record.id)
    } else if (record.kind === 'reply' && notes.has(record.target)) {
      const note = notes.get(record.target)
      note.reply = record.text
      note.done = record.done === true
    }
  }
  return order.map((id) => notes.get(id))
}

const [command, ...rest] = process.argv.slice(2)

if (command === 'list') {
  console.log(JSON.stringify(fold(readRecords()), null, 2))
} else if (command === 'pending') {
  const pending = fold(readRecords()).filter((note) => note.done !== true)
  console.log(JSON.stringify(pending, null, 2))
} else if (command === 'count') {
  console.log(readRecords().length)
} else if (command === 'reply') {
  const [target, ...words] = rest
  const text = words.join(' ')
  if (!target || text === '') {
    console.error('usage: reply <id> "text"')
    process.exit(1)
  }
  appendFileSync(
    FILE,
    `${JSON.stringify({
      kind: 'reply',
      at: new Date().toISOString(),
      id: `r${Date.now().toString(36)}`,
      target,
      text,
      done: true,
    })}\n`,
    'utf8',
  )
  console.log(`replied to ${target}`)
} else {
  console.error('unknown command')
  process.exit(1)
}
