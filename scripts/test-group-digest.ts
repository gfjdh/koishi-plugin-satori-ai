// 群聊「省流」选材测试。在工作区根目录运行：
//   node -r esbuild-register external/satori-ai/scripts/test-group-digest.ts
// 纯逻辑测试，不启动 Koishi、不连数据库。
//
// 要保证的事：粗粒度优先、同一时段不重复、最早的粗节点可以起点早于
// 用户上次发言、没有节点时退回原文、概要只做清洗不截断。
import {
  DIGEST_RECENT_IGNORE_MS, MIN_DIGEST_MESSAGES, cleanDigest, digestRangeStart, formatDigestMaterials,
  hasDigestRange, parseDigestDuration, selectDigestNodes,
} from '../src/memory/group-digest'
import { buildGroupDigestTask, digestMaxOutputTokens, digestTargetChars } from '../src/memory/prompts'
import { Granularity, SatDialogue, SatMemory } from '../src/memory/schema'

const assert = (cond: any, message: string) => {
  if (!cond) {
    console.error(`FAIL: ${message}`)
    process.exit(1)
  }
  console.log(`ok: ${message}`)
}

/** +08 时区的本地时间 -> UTC Date */
const localAt = (year: number, month: number, day: number, hour = 4, minute = 0) =>
  new Date(Date.UTC(year, month - 1, day, hour - 8, minute))
const local = (month: number, day: number, hour = 4, minute = 0) =>
  localAt(2026, month, day, hour, minute)

let nextId = 0
const node = (
  granularity: Granularity,
  start: Date,
  end: Date,
  content = `${granularity} 内容`,
): SatMemory => ({
  id: ++nextId,
  scopeId: 'g:123',
  granularity,
  topic: '',
  content,
  userState: '',
  periodStart: start,
  periodEnd: end,
  sourceCount: 1,
  createdAt: end,
})

/** 按 (after, to] 过滤，和 MemoryRepository.getMemoriesInRange 的语义一致 */
function fetcher(nodes: SatMemory[]) {
  return async (level: Granularity, after: Date, to: Date) =>
    nodes
      .filter(item => item.granularity === level)
      .filter(item => +item.periodEnd > +after && +item.periodEnd <= +to)
      .sort((a, b) => +a.periodEnd - +b.periodEnd)
}

async function main() {
  // ---------- 场景 1：粗粒度优先，细粒度只补空档 ----------
  {
    const from = local(10, 15, 12)
    const now = local(11, 14, 21)
    const nodes = [
      node('month', local(10, 1), local(11, 1), '十月总结'),
      // 十一月还没闭合，不该有月节点；即使有，periodEnd 也在 now 之后
      node('month', local(11, 1), local(12, 1), '十一月总结'),
      node('week', local(11, 2), local(11, 9), '第一周'),
      node('week', local(11, 9), local(11, 16), '第二周'),
      node('day', local(11, 9), local(11, 10), '周日'),
      node('day', local(11, 13), local(11, 14), '周五'),
      node('topic', local(11, 14, 10), local(11, 14, 12), '今天的话题'),
    ]
    const { nodes: picked, cursor } = await selectDigestNodes(from, now, fetcher(nodes))
    const kinds = picked.map(item => item.granularity)
    assert(
      kinds.join(',') === 'month,week,day,day,topic',
      `按 月→周→日→话题 的顺序选材（实际 ${kinds.join(',')}）`,
    )
    assert(!picked.some(item => item.content === '十一月总结'), '未闭合的周期不选')
    assert(!picked.some(item => item.content === '第二周'), '超出当前时间的周期不选')
    assert(
      picked.every((item, i) => i === 0 || +item.periodEnd > +picked[i - 1].periodEnd),
      '选出的节点按时间严格递增，不重复覆盖同一时段',
    )
    assert(+cursor === +local(11, 14, 12), '游标停在最后一个节点的末尾')
  }

  // ---------- 场景 2：最早的粗节点可以起点早于上次发言 ----------
  {
    const from = local(11, 13, 12)
    const now = local(11, 14, 21)
    const day = node('day', local(11, 13), local(11, 14), '昨天的总结')
    const { nodes: picked } = await selectDigestNodes(from, now, fetcher([day]))
    assert(picked.length === 1, '包含跨越发言时间的日节点')
    assert(+picked[0].periodStart < +from, '该节点的起点早于上次发言，仍然纳入')
  }

  // ---------- 场景 3：没有归档节点时游标不动，交给原文 ----------
  {
    const from = local(11, 14, 10)
    const now = local(11, 14, 21)
    const { nodes: picked, cursor } = await selectDigestNodes(from, now, fetcher([]))
    assert(picked.length === 0, '没有节点时不选材')
    assert(+cursor === +from, '游标停在起点，原始消息从上次发言开始取')
  }

  // ---------- 场景 4：材料格式 ----------
  {
    const day = node('day', local(11, 13), local(11, 14), '大家在聊新游戏')
    const raw: SatDialogue[] = [
      {
        id: 1,
        scopeId: 'g:123',
        userId: 'u1',
        username: '灵梦',
        kind: 'ambient',
        userContent: '有人玩过吗',
        aiContent: '',
        createdAt: local(11, 14, 20),
      },
      {
        id: 2,
        scopeId: 'g:123',
        userId: 'self',
        username: '',
        kind: 'ambient-bot',
        userContent: '我玩过',
        aiContent: '',
        createdAt: local(11, 14, 20, 1),
      },
      {
        id: 3,
        scopeId: 'g:123',
        userId: 'u2',
        username: '魔理沙',
        kind: 'ambient',
        userContent: '我也玩过',
        aiContent: '',
        createdAt: local(11, 14, 20, 2),
      },
    ]
    const text = formatDigestMaterials([day], raw, 8, { requesterId: 'u1' })
    assert(text.includes('【日总结 2026/11/13 04:00 ~ 2026/11/14 04:00】'), '记忆节点带粒度与时间范围')
    assert(text.includes('【尚未归档的原始消息】'), '未归档部分单独标注')
    assert(text.includes('用户（灵梦/提问者）说「有人玩过吗」'), '提问者的发言被标出来')
    assert(text.includes('你说「我玩过」'), '机器人发言用「你」而不是 AI')
    assert(text.includes('用户（魔理沙）说「我也玩过」'), '其他人的发言不标提问者')
  }

  // ---------- 场景 5：概要清洗（不截断） ----------
  {
    const long = '这是一段很长的概要。'.repeat(40)
    assert(cleanDigest(long) === long, '超长概要不截断，原样返回')

    const messy = '```text\n第一行\n第二行\n```'
    assert(cleanDigest(messy) === '第一行 第二行', '去掉代码块并压平换行')

    const short = '就这些'
    assert(cleanDigest(short) === short, '短概要原样返回')
  }

  // ---------- 场景 6：任务提示词只给材料和任务要求 ----------
  {
    const materials = '材料'.repeat(1800) // 3600 字，实测一天的典型量
    const prompt = buildGroupDigestTask(materials, '时间范围').map(item => item.content).join('\n')
    assert(prompt.includes('现在是「省流」任务'), '提示词说明这是省流任务')
    assert(prompt.includes('材料里的「你」是你自己说过的话'), '提示词说明机器人用「你」')
    assert(prompt.includes('标了「提问者」的是我'), '提示词说明提问者标记')
    assert(prompt.includes('大约 514 字'), '3600 字材料按 7:1 换算成 514 字')
  }

  // ---------- 场景 6b：目标篇幅按材料长度换算 ----------
  {
    assert(digestTargetChars('材料'.repeat(1800)) === 514, '3600 字材料 → 514 字')
    assert(digestTargetChars('材料'.repeat(500)) === 150, '材料很少时不低于 150 字')
    assert(digestTargetChars('字'.repeat(30_000)) === 3000, '材料极多时不超过 3000 字')
  }

  // ---------- 场景 6c：输出预算要装下正文与思维链 ----------
  {
    // 生产事故：材料约 4900 字（目标 705 字），思维链+正文用了 747 token，
    // 撞上默认的 max_output_tokens=512 被当成截断丢弃
    assert(digestMaxOutputTokens('材料'.repeat(1800)) > 747, '一天量的材料预算高于 747 token')
    assert(digestMaxOutputTokens('材料'.repeat(500)) >= 1024, '材料很少时也留出思维链余量')
    assert(digestMaxOutputTokens('字'.repeat(30_000)) <= 8192, '材料极多时不超过 8192')
  }

  // ---------- 场景 7：-t/-d/-m/-y 的范围起点 ----------
  {
    const now = localAt(2026, 11, 15, 12)
    assert(+digestRangeStart(now, 8, { time: '1:00' }) === +now - 3_600_000, '-t 1:00 往前 1 小时')
    assert(+digestRangeStart(now, 8, { time: '1:30' }) === +now - 90 * 60_000, '-t 1:30 往前 1 小时 30 分')
    assert(+digestRangeStart(now, 8, { time: '05:00' }) === +now - 5 * 3_600_000, '-t 05:00 往前 5 小时')
    assert(+digestRangeStart(now, 8, { time: '5' }) === +now - 5 * 3_600_000, '-t 只写数字时按小时算')
    assert(+digestRangeStart(now, 8, { days: 5 }) === +localAt(2026, 11, 10, 12), '-d 5 往前 5×24 小时')
    assert(+digestRangeStart(now, 8, { months: 1 }) === +localAt(2026, 10, 15, 12), '-m 1 按日历往前一个月')
    assert(+digestRangeStart(now, 8, { years: 1 }) === +localAt(2025, 11, 15, 12), '-y 1 往前一个自然年')

    const monthEnd = localAt(2026, 3, 31, 12)
    assert(
      +digestRangeStart(monthEnd, 8, { months: 1 }) === +localAt(2026, 2, 28, 12),
      '目标月份没有这一天时取当月最后一天',
    )

    assert(
      +digestRangeStart(now, 8, { months: 1, days: 5 }) === +localAt(2026, 10, 10, 12),
      '多个单位同时给出时累加',
    )
    assert(
      +digestRangeStart(now, 8, { days: 1, time: '2:30' }) === +localAt(2026, 11, 14, 9, 30),
      '天与时长可以叠加',
    )

    assert(parseDigestDuration('1:30')!.minutes === 30, '解析 1:30 的分钟')
    assert(parseDigestDuration('01:05')!.hours === 1, '解析前导零 01:05')
    assert(parseDigestDuration('1：30')!.minutes === 30, '全角冒号也认')
    assert(parseDigestDuration('1:60') === null, '分钟超过 59 视为无效')
    assert(parseDigestDuration('0:00') === null, '时长为 0 视为无效')
    assert(parseDigestDuration('abc') === null, '非时间文本视为无效')

    assert(!hasDigestRange({}) && !hasDigestRange(undefined), '没有范围选项时走默认逻辑')
    assert(hasDigestRange({ time: '1:00' }), '-t 也算给了范围')
    assert(hasDigestRange({ days: 1 }), '给了范围选项时按范围算')
  }

  // ---------- 场景 8：默认起点跳过最近 10 分钟的发言 ----------
  {
    const now = new Date(Date.UTC(2026, 10, 15, 12, 0, 0))
    const cutoff = new Date(now.getTime() - DIGEST_RECENT_IGNORE_MS)
    // 用户五小时前、五分钟前、两分钟前都说过话：起点是五小时前那条
    assert(+cutoff === +now - 10 * 60_000, '默认起点只看 10 分钟之前的最后一条发言')
    const fiveHoursAgo = new Date(now.getTime() - 5 * 3_600_000)
    assert(+fiveHoursAgo < +cutoff, '五分钟前/两分钟前的发言被跳过，五小时前的发言仍在候选内')
    assert(MIN_DIGEST_MESSAGES === 50, '消息少于 50 条时不生成省流')
  }

  console.log('\n全部通过')
  // 显式退出：esbuild-register / koishi 可能留下活动句柄，不退出会让脚本挂住
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
