// 群画像压缩/排序测试。在工作区根目录运行：
//   node -r esbuild-register external/satori-ai/scripts/test-profile-compact.ts
// 纯逻辑测试，不启动 Koishi、不连数据库。
import {
  canonicalProfileKey, categoryFromKey, compactProfileEntries, truncateProfileContent,
} from '../src/memory/compact'
import { applyProfileDelta } from '../src/memory/delta'
import { ProfileManager } from '../src/memory/profile'
import { GROUP_CATEGORY_LABELS, GROUP_CATEGORY_ORDER } from '../src/memory/prompts'

const assert = (cond: any, message: string) => {
  if (!cond) {
    console.error(`FAIL: ${message}`)
    process.exit(1)
  }
  console.log(`ok: ${message}`)
}

const entry = (
  key: string,
  category: string,
  content: string,
  importance = 20,
  updatedAt = '2026-12-01T00:00:00.000Z',
) => ({ key, category, content, importance, updatedAt })

// ---------- 场景 1：类别以 key 前缀为准 ----------
{
  assert(categoryFromKey('member:清水尚辉') === 'member', 'member: 前缀识别为 member')
  assert(categoryFromKey('topic:东方Project') === 'topic', 'topic: 前缀识别为 topic')
  assert(categoryFromKey('fact:某条') === null, '未知前缀不强行归类')
  assert(canonicalProfileKey('topic:旧书话题12') === 'topic:旧书话题', '编号后缀不参与同一性判断')
  assert(canonicalProfileKey('member:03（同人合刊）') === 'member:03', 'member 的括号补充不参与同一性判断')

  const compacted = compactProfileEntries([
    entry('member:甲', 'fact', '甲：喜欢在群里发图。'),
  ])
  assert(compacted[0].category === 'member', 'key 是 member: 但 category 写成 fact 时会被修正')
}

// ---------- 场景 2：编号 key 的重复条目会合并 ----------
{
  const content = '群内长期话题：古明地觉与群友讨论《地狱变》《万叶集》《喜剧机械》等书。'
  const compacted = compactProfileEntries([
    entry('topic:旧书话题', 'topic', content, 15),
    entry('topic:旧书话题1', 'topic', content, 15),
    entry('topic:旧书话题2', 'topic', content, 15),
  ])
  assert(compacted.length === 1, '正文完全相同的编号条目合并为一条')
  assert(compacted[0].key === 'topic:旧书话题', '合并后保留不带数字后缀的 key')

  // 同一 base 但正文完全不同的条目不能误合并
  const distinct = compactProfileEntries([
    entry('topic:TH2', 'topic', '讨论东方 TH2 的旧作角色爱丽丝。', 20),
    entry('topic:TH21', 'topic', '讨论东方 TH21 的新作体验版。', 20),
  ])
  assert(distinct.length === 2, '编号相近但正文不同的条目不会被误合并')
}

// ---------- 场景 3：单条内容截断与每类条数上限 ----------
{
  const long = '这是一段很长的画像内容。'.repeat(60)
  const cut = truncateProfileContent(long, 100)
  assert(cut.length <= 101 && cut.endsWith('…'), '超长内容按上限截断并加省略号')

  const capped = compactProfileEntries([
    entry('topic:高', 'topic', '高重要度。', 30),
    entry('topic:中', 'topic', '中重要度。', 20),
    entry('topic:低', 'topic', '低重要度。', 10),
  ], { categoryCaps: { topic: 2 } })
  assert(capped.length === 2, '每类条数上限生效')
  assert(capped[0].key === 'topic:高' && capped[1].key === 'topic:中', '超出上限时先淘汰低重要度条目')
}

// ---------- 场景 4：增量里的编号 key 合并到已有条目 ----------
{
  const next = applyProfileDelta([
    entry('topic:旧书话题', 'topic', '群内长期讨论旧书。', 15),
  ], {
    added: [{ key: 'topic:旧书话题2', category: 'fact', content: '最近又聊到《细雪》。', importance: 20 }],
  }, '2026-12-13T00:00:00.000Z', 100)
  assert(next.length === 1, 'added 的编号 key 合并到已有 base key')
  assert(next[0].key === 'topic:旧书话题', '合并后沿用已有 key')
  assert(next[0].category === 'topic', '合并后类别以 key 前缀为准')
  assert(next[0].content.includes('旧书') && next[0].content.includes('细雪'), '新旧正文都保留')

  // 编号相近但主题不同的条目不能被误合并
  const distinct = applyProfileDelta([
    entry('topic:TH2', 'topic', '讨论东方 TH2 的旧作角色爱丽丝。', 20),
  ], {
    added: [{ key: 'topic:TH21', category: 'topic', content: '讨论东方 TH21 的新作体验版。', importance: 20 }],
  }, '2026-12-13T00:00:00.000Z', 100)
  assert(distinct.length === 2, '编号相近但正文不同的 added 不会被合并')
}

// ---------- 场景 5：群画像按类别占比注入，活跃群友排第一 ----------
async function testContextSelection() {
  const entries = [
    // 故意把 member 标成 fact，验证读取时也会修正类别
    entry('member:阿甲', 'fact', `阿甲：${'甲'.repeat(40)}`, 10),
    entry('member:阿甲课堂整活', 'member', '阿甲课堂整活：上课时把手机投到屏幕上。', 10),
    entry('member:阿乙', 'member', `阿乙：${'乙'.repeat(40)}`, 40),
    ...Array.from({ length: 20 }, (_, index) => entry(
      `topic:话题${index}`, 'topic', `话题内容${index}。${'内容'.repeat(80)}`, 20,
    )),
  ]
  const repo = {
    getProfile: async (scopeId: string) => ({
      scopeId,
      data: { entries, lastSummarizedAt: '2026-12-12T00:00:00.000Z' },
      updatedAt: new Date('2026-12-12T00:00:00.000Z'),
    }),
    getDialogueUsernameCounts: async () => [
      { username: '阿甲（群名片）', count: 100 },
      { username: '阿乙', count: 1 },
    ],
  }
  const manager = new ProfileManager({} as any, repo as any, {} as any, {
    enabled: true,
    dryRun: false,
    maxEntries: 100,
    contextEntries: 50,
    categoryLabels: GROUP_CATEGORY_LABELS,
    categoryOrder: GROUP_CATEGORY_ORDER,
    nameKeyCategories: ['member'],
    contextTitle: '以下是这个群的补充信息：',
    contextChars: 600,
    categoryShares: { member: 40, topic: 60 },
    displayMaxChars: 300,
    activityRanking: true,
    activityWindowDays: 30,
    activityCacheMs: 10 * 60_000,
  })

  const context = await manager.getContext('g:123')
  assert(context.indexOf('活跃群友') >= 0, '群画像包含活跃群友')
  assert(context.indexOf('活跃群友') < context.indexOf('长期话题与梗'), '活跃群友排在长期话题之前')
  assert(context.indexOf('阿甲：') < context.indexOf('阿乙：'), 'member 内部按近 30 天发言数排序')
  assert(context.length <= 700, `注入字数受预算约束（实际 ${context.length}）`)
  assert(context.includes('阿甲：甲甲甲'), 'category 被写成 fact 的 member 条目仍带昵称显示')
  const mergedMemberLines = context.match(/· 阿甲[：:]/g) || []
  assert(mergedMemberLines.length === 1, '同一群友的多条 member 条目合并为一条展示')
  assert(context.includes('上课时把手机投到屏幕上'), '合并后的 member 条目保留各条正文')

  // repo 没有活跃度方法时退回 importance 排序，不能抛错
  const fallback = new ProfileManager({} as any, {
    getProfile: repo.getProfile,
  } as any, {} as any, {
    enabled: true,
    dryRun: false,
    maxEntries: 100,
    contextEntries: 50,
    categoryLabels: GROUP_CATEGORY_LABELS,
    categoryOrder: GROUP_CATEGORY_ORDER,
    nameKeyCategories: ['member'],
    contextChars: 600,
    categoryShares: { member: 40, topic: 60 },
    activityRanking: true,
  })
  const fallbackContext = await fallback.getContext('g:123')
  assert(fallbackContext.indexOf('阿乙：') < fallbackContext.indexOf('阿甲：'), '没有活跃度数据时按重要度排序')
}

testContextSelection().catch((err) => {
  console.error(err)
  process.exit(1)
})
