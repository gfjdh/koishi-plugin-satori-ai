// 热路径 topic 归档失败后的跳过测试（假仓库，不连数据库）。在工作区根目录运行：
//   node -r esbuild-register external/satori-ai/scripts/test-topic-skip.ts
//
// 要保证的事：
// 1. 模型拒答（HTTP 成功 + 拒绝作答）先脱敏重试一次，仍拒答就立即跳过这条 topic；
// 2. 普通失败连续三次后跳过；
// 3. 只跳过这次尝试覆盖的未归档对话，新对话照常归档，不按天跳过。
import { Summarizer } from '../src/memory/summarizer'
import { SatDialogue, SatMemory } from '../src/memory/schema'

const assert = (cond: any, message: string) => {
  if (!cond) {
    console.error(`FAIL: ${message}`)
    process.exit(1)
  }
  console.log(`ok: ${message}`)
}

/** +08 时区的本地时间 -> UTC Date */
const local = (month: number, day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, month - 1, day, hour - 8, minute))

const SCOPE = 'u:2561484601'
let nextId = 0
const msg = (at: Date, text: string): SatDialogue => ({
  id: ++nextId,
  scopeId: SCOPE,
  userId: 'u:灵梦',
  username: '灵梦',
  kind: 'turn',
  userContent: text,
  aiContent: '',
  createdAt: at,
})

function createRepo(rows: SatDialogue[], start: Date) {
  const state = {
    rows,
    memories: [] as Omit<SatMemory, 'id'>[],
    meta: { scopeId: SCOPE, topicStart: start, lastActiveAt: start, migratedAt: new Date(0) },
  }
  const inRange = (row: SatDialogue, after: Date, before?: Date) =>
    +row.createdAt > +after && (!before || +row.createdAt < +before)

  return Object.assign(state, {
    ensureMeta: async () => state.meta,
    touchMeta: async () => {},
    setTopicStart: async (_scopeId: string, at: Date) => { state.meta.topicStart = at },
    getDialoguesAfter: async (_scopeId: string, after: Date, options: any = {}) =>
      state.rows
        .filter(row => inRange(row, after, options.before))
        .sort((a, b) => +a.createdAt - +b.createdAt)
        .slice(0, options.limit ?? undefined),
    countDialoguesInRange: async (_scopeId: string, after: Date, before: Date) =>
      state.rows.filter(row => inRange(row, after, before)).length,
    countDialoguesAfter: async (_scopeId: string, after: Date) =>
      state.rows.filter(row => +row.createdAt > +after).length,
    commitTopicArchive: async (memory: Omit<SatMemory, 'id'>, _scopeId: string, cursor: Date) => {
      state.memories.push(memory)
      state.meta.topicStart = cursor
    },
  })
}

type ApiMode = 'refusal' | 'transient' | 'flaky3' | 'ok'

function createApi() {
  const state = { mode: 'refusal' as ApiMode, calls: 0 }
  return Object.assign(state, {
    auxiliaryChat: async () => {
      state.calls++
      if (state.mode === 'refusal') return { content: '抱歉，我无法回答这个问题。', error: false }
      if (state.mode === 'transient') return { content: '不是 JSON', error: false }
      if (state.mode === 'flaky3' && state.calls <= 3) return { content: '不是 JSON', error: false }
      return { content: JSON.stringify({ topic: '新话题', summary: '新话题的总结', user_state: '' }), error: false }
    },
  })
}

const profile = {
  isEnabled: () => false,
  shouldUpdate: () => false,
  summarize: async () => 'skipped',
  isBackfilled: async () => true,
  isCoolingDown: () => false,
  windowStart: () => null,
}

function createSummarizer(repo: any, api: any) {
  return new Summarizer({} as any, repo, api as any, profile as any, {
    dryRun: false,
    topicSwitchCheck: true,
    timezoneOffset: 8,
    dayBoundaryHour: 4,
    maxCallsPerTick: 20,
  } as any)
}

async function main() {
  const dayStart = local(11, 10, 4)
  const refused = Array.from({ length: 20 }, (_, i) =>
    msg(local(11, 10, 10, i), `被拒话题第${i + 1}句`))
  const repo = createRepo(refused, dayStart)
  const api = createApi()
  const summarizer = createSummarizer(repo, api)

  // ---------- 场景 1：模型拒答 -> 脱敏重试一次 -> 仍拒答就立即跳过 ----------
  await summarizer.maybeSwitchTopic(SCOPE)
  assert(api.calls === 2, `拒答后脱敏重试一次，共两次调用（实际 ${api.calls}）`)
  assert(
    +repo.meta.topicStart === +refused[refused.length - 1].createdAt + 1,
    '游标只推到最后一条被跳过的对话之后',
  )
  assert(repo.memories.length === 0, '被拒话题不写记忆')

  // ---------- 场景 2：普通失败三次后跳过 ----------
  api.mode = 'transient'
  api.calls = 0
  const transient = Array.from({ length: 20 }, (_, i) =>
    msg(local(11, 10, 12, i), `普通失败第${i + 1}句`))
  repo.rows.push(...transient)
  const cursorBefore = repo.meta.topicStart

  await summarizer.maybeSwitchTopic(SCOPE)
  await summarizer.maybeSwitchTopic(SCOPE)
  assert(+repo.meta.topicStart === +cursorBefore, '前两次普通失败游标不动')
  await summarizer.maybeSwitchTopic(SCOPE)
  assert(api.calls === 3, `普通失败第三次触发跳过（实际 ${api.calls} 次调用）`)
  assert(
    +repo.meta.topicStart === +transient[transient.length - 1].createdAt + 1,
    '普通失败也只跳过这批对话',
  )

  // ---------- 场景 3：新对话照常归档 ----------
  api.mode = 'ok'
  const fresh = Array.from({ length: 20 }, (_, i) =>
    msg(local(11, 10, 14, i), `新话题第${i + 1}句`))
  repo.rows.push(...fresh)

  await summarizer.maybeSwitchTopic(SCOPE)
  assert(repo.memories.length === 1, `新对话正常归档一条记忆（实际 ${repo.memories.length}）`)
  assert(
    +repo.memories[0].periodStart === +fresh[0].createdAt,
    '新记忆只覆盖跳过点之后的对话',
  )

  // ---------- 场景 4：心跳路径也只跳当前块，不按天跳过 ----------
  {
    const dayStart = local(11, 9, 4)
    const base = local(11, 9, 10, 0)
    // 一天 250 条：单次归档最多 200 条，第一块失败后应只跳这 200 条，
    // 后 50 条继续归档；如果按天跳过，后 50 条会一起丢掉。
    const rows = Array.from({ length: 250 }, (_, i) =>
      msg(new Date(base.getTime() + i * 1000), `心跳积压第${i + 1}句`))
    const heartbeatRepo = createRepo(rows, dayStart)
    const heartbeatApi = createApi()
    heartbeatApi.mode = 'flaky3'
    const heartbeat = createSummarizer(heartbeatRepo, heartbeatApi)

    // 每次心跳只记一次失败；前两次游标不动，第三次达到阈值后跳过当前块，
    // 并在同一轮里继续归档剩下的 50 条。
    await (heartbeat as any).drainTopics(SCOPE, null, { calls: 10 })
    await (heartbeat as any).drainTopics(SCOPE, null, { calls: 10 })
    await (heartbeat as any).drainTopics(SCOPE, null, { calls: 10 })

    assert(heartbeatRepo.memories.length === 1, `后 50 条仍然归档（实际 ${heartbeatRepo.memories.length} 条）`)
    assert(
      +heartbeatRepo.memories[0].periodStart === +rows[200].createdAt,
      '归档从被跳过的 200 条之后开始，没有按天丢掉后半天',
    )
  }

  console.log('\n全部通过')
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
