// src/memory/repository.ts
// 数据访问层：所有对 sat_* 表的读写都集中在这里。
import { Context, $ } from 'koishi'
import {
  GLOBAL_SCOPE, Granularity, ProfileData, SatDialogue, SatKnowledge, SatMemory, SatMeta, SatProfile, SatReport,
} from './schema'
import { GROUP_BOT_KIND, GROUP_KINDS, GROUP_MEMBER_KIND } from './group'

export class MemoryRepository {
  /**
   * SQLite 的同一个连接不支持并发或嵌套事务（会报
   * "cannot start a transaction within a transaction"）。群消息批量写入
   * 和归档提交都可能同时发生，所以所有 transact 统一走这条串行链。
   */
  private txChain: Promise<unknown> = Promise.resolve()

  constructor(private ctx: Context) {}

  private transact<T>(callback: (db: any) => Promise<T>): Promise<T> {
    const run = this.txChain.then(() => this.ctx.database.transact(callback))
    // 失败也要让后面的排队任务继续，不能把链条挂死
    this.txChain = run.then(() => undefined, () => undefined)
    return run
  }

  // ---------- 原始对话 ----------

  async createDialogue(row: Omit<SatDialogue, 'id'>): Promise<void> {
    await this.ctx.database.create('sat_dialogue', row)
  }

  /**
   * 批量写入对话。minato 的 create 只接受单行，这里包在一个事务里，
   * 避免 10 万级迁移数据每行一个隐式事务。
   */
  async createDialogueBatch(rows: Omit<SatDialogue, 'id'>[]): Promise<void> {
    if (!rows.length) return
    await this.transact(async (db) => {
      for (const row of rows) await db.create('sat_dialogue', row)
    })
  }

  async getDialoguesAfter(
    scopeId: string,
    after: Date,
    options?: { kinds?: string[]; limit?: number; before?: Date },
  ): Promise<SatDialogue[]> {
    const createdAt: any = { $gt: after }
    // 归档时用 before 把结果限制在一个自然日内，topic 记忆不得跨日
    if (options?.before) createdAt.$lt = options.before
    const query: any = { scopeId, createdAt }
    if (options?.kinds?.length) query.kind = { $in: options.kinds }
    return this.ctx.database.get('sat_dialogue', query, {
      sort: { createdAt: 'asc' },
      limit: options?.limit,
    })
  }

  /**
   * 与 getDialoguesAfter 相同，但从新到旧取。
   * 群日报在积压超过上限时要保留最近的发言，而不是最早的一段。
   */
  async getRecentDialoguesAfter(
    scopeId: string,
    after: Date,
    options?: { kinds?: string[]; limit?: number; before?: Date },
  ): Promise<SatDialogue[]> {
    const createdAt: any = { $gt: after }
    if (options?.before) createdAt.$lt = options.before
    const query: any = { scopeId, createdAt }
    if (options?.kinds?.length) query.kind = { $in: options.kinds }
    return this.ctx.database.get('sat_dialogue', query, {
      sort: { createdAt: 'desc' },
      limit: options?.limit,
    })
  }

  /** after < createdAt < before 的最后一条对话时间，用于跳过当天剩余部分 */
  async getLastDialogueInRange(
    scopeId: string,
    after: Date,
    before: Date,
    kinds?: string[],
  ): Promise<Date | null> {
    const query: any = { scopeId, createdAt: { $gt: after, $lt: before } }
    if (kinds?.length) query.kind = { $in: kinds }
    const [row] = await this.ctx.database.get('sat_dialogue', query, {
      sort: { createdAt: 'desc' },
      limit: 1,
      fields: ['createdAt'],
    })
    return row ? new Date(row.createdAt) : null
  }

  /**
   * 某个用户在某个 scope 里的最后一条发言时间（群聊「省流」的起点）。
   * 传 before 时只看该时刻之前的发言，用来跳过最近一小段时间。
   */
  async getLastDialogueByUser(
    scopeId: string,
    userId: string,
    kinds?: string[],
    before?: Date,
  ): Promise<Date | null> {
    const query: any = { scopeId, userId }
    if (kinds?.length) query.kind = { $in: kinds }
    if (before) query.createdAt = { $lt: before }
    const [row] = await this.ctx.database.get('sat_dialogue', query, {
      sort: { createdAt: 'desc' },
      limit: 1,
      fields: ['createdAt'],
    })
    return row ? new Date(row.createdAt) : null
  }

  /**
   * 区间内发过言的群友，按发言条数降序。
   * 群日报用它把模型选出的「今日最喜欢」昵称映射回 userId——昵称只在
   * 原始消息里有，已归档的话题记忆只保留文本。
   */
  async getDialogueParticipants(
    scopeId: string,
    after: Date,
    before: Date,
    kinds?: string[],
  ): Promise<{ userId: string, username: string, count: number }[]> {
    const query: any = { scopeId, createdAt: { $gt: after, $lte: before } }
    if (kinds?.length) query.kind = { $in: kinds }
    const rows = await this.ctx.database.get('sat_dialogue', query, {
      fields: ['userId', 'username', 'kind'],
    })
    const participants = new Map<string, { userId: string, username: string, count: number }>()
    for (const row of rows) {
      if (!row.userId || row.kind === GROUP_BOT_KIND) continue
      const existing = participants.get(row.userId)
      if (existing) {
        existing.count++
        if (row.username) existing.username = row.username
      } else {
        participants.set(row.userId, {
          userId: row.userId,
          username: row.username || '',
          count: 1,
        })
      }
    }
    return [...participants.values()].sort((a, b) => b.count - a.count)
  }

  /**
   * 区间内每个昵称的发言条数，按条数降序。
   * 群画像用它给「活跃群友」排序；只统计群友发言，不统计机器人。
   * 用 SQL GROUP BY 聚合，避免把几万条原始消息读进内存。
   */
  async getDialogueUsernameCounts(
    scopeId: string,
    after: Date,
    before: Date = new Date(),
  ): Promise<{ username: string, count: number }[]> {
    const rows = await this.ctx.database
      .select('sat_dialogue', {
        scopeId,
        createdAt: { $gt: after, $lte: before },
        kind: GROUP_MEMBER_KIND,
      })
      .groupBy(['username'], { count: row => $.sum(1) })
      .execute()
    return rows
      .filter(row => !!row.username)
      .map(row => ({ username: row.username, count: row.count }))
      .sort((a, b) => b.count - a.count)
  }

  /**
   * 最近 24 小时每小时的群消息条数（按本地小时分桶，索引 0-23）。
   * 报告头部的「24h 活跃轨迹」用它画柱状图。
   */
  async getHourlyMessageCounts(
    scopeId: string,
    from: Date,
    to: Date,
    timezoneOffset: number,
    kinds?: string[],
  ): Promise<number[]> {
    const query: any = { scopeId, createdAt: { $gt: from, $lte: to } }
    if (kinds?.length) query.kind = { $in: kinds }
    const rows = await this.ctx.database.get('sat_dialogue', query, { fields: ['createdAt'] })
    const buckets = new Array(24).fill(0) as number[]
    for (const row of rows) {
      const local = new Date(new Date(row.createdAt).getTime() + timezoneOffset * 3_600_000)
      buckets[local.getUTCHours()]++
    }
    return buckets
  }

  async countDialoguesAfter(scopeId: string, after: Date, kinds?: string[]): Promise<number> {    const query: any = { scopeId, createdAt: { $gt: after } }
    if (kinds?.length) query.kind = { $in: kinds }
    const rows = await this.ctx.database.get('sat_dialogue', query, { fields: ['id'] })
    return rows.length
  }

  /** after < createdAt < before 的对话数，用于判断一个已关闭的日块是否归档干净 */
  async countDialoguesInRange(
    scopeId: string,
    after: Date,
    before: Date,
    kinds?: string[],
  ): Promise<number> {
    const query: any = { scopeId, createdAt: { $gt: after, $lt: before } }
    if (kinds?.length) query.kind = { $in: kinds }
    const rows = await this.ctx.database.get('sat_dialogue', query, { fields: ['id'] })
    return rows.length
  }

  /** since 之后的对话数。用数据库 COUNT，避免把整段历史拉进内存。 */
  async countDialoguesSince(scopeId: string, since: Date, kinds?: string[]): Promise<number> {
    const query: any = { scopeId, createdAt: { $gte: since } }
    if (kinds?.length) query.kind = { $in: kinds }
    return this.ctx.database.eval('sat_dialogue', row => $.count(row.id), query)
  }

  /** [from, to) 之间的对话数。同样用数据库 COUNT。 */
  async countDialoguesBetween(scopeId: string, from: Date, to: Date, kinds?: string[]): Promise<number> {
    const query: any = { scopeId, createdAt: { $gte: from, $lt: to } }
    if (kinds?.length) query.kind = { $in: kinds }
    return this.ctx.database.eval('sat_dialogue', row => $.count(row.id), query)
  }

  /** 该 scope 最早/最晚一条对话的时间（走 scopeId+createdAt 索引） */
  async getDialogueTimeRange(scopeId: string, kinds?: string[]): Promise<{ first: Date | null, last: Date | null }> {
    const query: any = { scopeId }
    if (kinds?.length) query.kind = { $in: kinds }
    const [firstRow] = await this.ctx.database.get('sat_dialogue', query, {
      sort: { createdAt: 'asc' },
      limit: 1,
      fields: ['createdAt'],
    })
    if (!firstRow) return { first: null, last: null }
    const [lastRow] = await this.ctx.database.get('sat_dialogue', query, {
      sort: { createdAt: 'desc' },
      limit: 1,
      fields: ['createdAt'],
    })
    return {
      first: new Date(firstRow.createdAt),
      last: lastRow ? new Date(lastRow.createdAt) : null,
    }
  }

  /** 只清理普通对话，legacy 迁移数据保留（一次性数据，量有界） */
  async pruneDialogues(before: Date): Promise<number> {
    const rows = await this.ctx.database.get('sat_dialogue', {
      kind: { $in: ['turn', GROUP_MEMBER_KIND, GROUP_BOT_KIND] },
      createdAt: { $lt: before },
    })
    if (!rows.length) return 0
    await this.ctx.database.remove('sat_dialogue', { id: { $in: rows.map(row => row.id) } })
    return rows.length
  }

  /**
   * 清理过期的群聊原始消息。群消息只是归档素材，归档后就失去价值，
   * 保留期比按人对话短得多（默认 30 天），否则每年会多出几百万行。
   */
  async pruneGroupDialogues(before: Date): Promise<number> {
    const rows = await this.ctx.database.get('sat_dialogue', {
      kind: { $in: GROUP_KINDS },
      createdAt: { $lt: before },
    }, { fields: ['id'], limit: 5000 })
    if (!rows.length) return 0
    await this.ctx.database.remove('sat_dialogue', { id: { $in: rows.map(row => row.id) } })
    return rows.length
  }

  // ---------- meta ----------

  async getMeta(scopeId: string): Promise<SatMeta | null> {
    const rows = await this.ctx.database.get('sat_meta', { scopeId }, { limit: 1 })
    return rows[0] || null
  }

  async ensureMeta(scopeId: string, at: Date = new Date()): Promise<SatMeta> {
    const existing = await this.getMeta(scopeId)
    if (existing) return existing
    try {
      await this.ctx.database.create('sat_meta', {
        scopeId,
        topicStart: at,
        lastActiveAt: at,
        migratedAt: new Date(0),
      })
    } catch {
      // 并发创建时可能触发唯一约束，忽略后重新读取
    }
    return (await this.getMeta(scopeId)) || {
      id: 0,
      scopeId,
      topicStart: at,
      lastActiveAt: at,
      migratedAt: new Date(0),
    }
  }

  async touchMeta(scopeId: string, at: Date = new Date()): Promise<void> {
    await this.ensureMeta(scopeId, at)
    await this.ctx.database.set('sat_meta', { scopeId }, { lastActiveAt: at })
  }

  /**
   * 只在更晚时才更新 lastActiveAt。迁移会拿旧对话的时间回填这个字段，
   * 不能让历史时间把「最近活跃」往回拨、把 scope 挤出活跃窗口。
   */
  async touchMetaIfNewer(scopeId: string, at: Date): Promise<void> {
    const meta = await this.ensureMeta(scopeId, at)
    if (new Date(meta.lastActiveAt).getTime() >= at.getTime()) return
    await this.ctx.database.set('sat_meta', { scopeId }, { lastActiveAt: at })
  }

  /**
   * 只推进归档游标，不动 lastActiveAt。
   * 游标是历史时间（本批对话的末尾），写进 lastActiveAt 会让 scope 归档完
   * 立刻掉出活跃窗口，只能等用户再开口才会被心跳重新选中——历史积压就永远
   * 只能一条消息推一批。
   */
  async setTopicStart(scopeId: string, at: Date): Promise<void> {
    await this.ensureMeta(scopeId, at)
    await this.ctx.database.set('sat_meta', { scopeId }, { topicStart: at })
  }

  async setMigratedAt(scopeId: string, at: Date): Promise<void> {
    await this.ensureMeta(scopeId, at)
    await this.ctx.database.set('sat_meta', { scopeId }, { migratedAt: at })
  }

  /** 上一次报告的时间；只用于同一天不重复奖励，不参与选材 */
  async getDailyDigestAt(scopeId: string): Promise<Date | null> {
    const meta = await this.getMeta(scopeId)
    return meta?.dailyDigestAt ? new Date(meta.dailyDigestAt) : null
  }

  async setDailyDigestAt(scopeId: string, at: Date): Promise<void> {
    await this.ensureMeta(scopeId, at)
    await this.ctx.database.set('sat_meta', { scopeId }, { dailyDigestAt: at })
  }

  /** 上一份报告选中的「最喜欢」；没有时返回 null */
  async getLastFavorite(scopeId: string): Promise<{ userId: string, username: string } | null> {
    const meta = await this.getMeta(scopeId)
    if (!meta?.lastFavoriteId) return null
    return {
      userId: meta.lastFavoriteId,
      username: meta.lastFavoriteName || '',
    }
  }

  async setLastFavorite(scopeId: string, userId: string, username: string): Promise<void> {
    await this.ensureMeta(scopeId, new Date())
    await this.ctx.database.set('sat_meta', { scopeId }, {
      lastFavoriteId: userId,
      lastFavoriteName: username,
    })
  }

  /** 已经发出的报告期数；报头显示「第 N 期」 */
  async getReportCount(scopeId: string): Promise<number> {
    const meta = await this.getMeta(scopeId)
    return meta?.reportCount || 0
  }

  async setReportCount(scopeId: string, count: number): Promise<void> {
    await this.ensureMeta(scopeId, new Date())
    await this.ctx.database.set('sat_meta', { scopeId }, { reportCount: count })
  }

  // ---------- 往期报刊 ----------

  async getReport(scopeId: string, issueDate: string): Promise<SatReport | null> {
    const rows = await this.ctx.database.get('sat_report', { scopeId, issueDate }, { limit: 1 })
    return rows[0] || null
  }

  /** 同一群同一天重复生成时覆盖旧的一期 */
  async saveReport(row: Omit<SatReport, 'id'>): Promise<void> {
    const existing = await this.getReport(row.scopeId, row.issueDate)
    if (existing) {
      await this.ctx.database.set('sat_report', { id: existing.id }, row)
    } else {
      await this.ctx.database.create('sat_report', row)
    }
  }

  /**
   * 活跃 scope：最近活跃时间不早于 since。不传 limit 时返回全部。
   * `__global__` 只用来记迁移时间，不是对话作用域——它有 meta 但没有对话，
   * 会被心跳当成候选白占一个处理名额（它的 lastActiveAt 每次都被刷新，永远排在前面）。
   */
  async getActiveMetas(since: Date, limit?: number): Promise<SatMeta[]> {
    return this.ctx.database.get('sat_meta', {
      lastActiveAt: { $gte: since },
      scopeId: { $ne: GLOBAL_SCOPE },
    }, {
      sort: { lastActiveAt: 'desc' },
      ...(limit ? { limit } : {}),
    })
  }

  // ---------- 分层记忆 ----------

  /** 某粒度的最新一条（按 periodEnd 排序，服务端 LIMIT 1，等价于 MAX(periodEnd)） */
  async getLatestMemory(scopeId: string, granularity: Granularity): Promise<SatMemory | null> {
    const rows = await this.ctx.database.get('sat_memory', { scopeId, granularity }, {
      sort: { periodEnd: 'desc' },
      limit: 1,
    })
    return rows[0] || null
  }

  /** 区间查询：from < periodEnd <= to，走真正的 SQL 条件而不是 JS 侧过滤 */
  async getMemoriesInRange(
    scopeId: string,
    granularity: Granularity,
    from: Date | null,
    to: Date,
    limit?: number,
  ): Promise<SatMemory[]> {
    const periodEnd: any = { $lte: to }
    if (from) periodEnd.$gt = from
    return this.ctx.database.get('sat_memory', { scopeId, granularity, periodEnd }, {
      sort: { periodEnd: 'asc' },
      limit,
    })
  }

  /** 某个时间点之前结束的最新节点（用于历史回填选材） */
  async getLatestMemoryBefore(
    scopeId: string,
    granularity: Granularity,
    before: Date,
  ): Promise<SatMemory | null> {
    const rows = await this.ctx.database.get('sat_memory', {
      scopeId, granularity, periodEnd: { $lte: before },
    }, {
      sort: { periodEnd: 'desc' },
      limit: 1,
    })
    return rows[0] || null
  }

  /** 自 since 之后是否新增过某粒度的记忆（群画像据此判断有没有新归档块） */
  async hasMemoriesCreatedSince(
    scopeId: string,
    granularity: Granularity,
    since: Date,
  ): Promise<boolean> {
    const rows = await this.ctx.database.get('sat_memory', {
      scopeId, granularity, createdAt: { $gt: since },
    }, { limit: 1 })
    return !!rows.length
  }

  async createMemory(row: Omit<SatMemory, 'id'>): Promise<void> {
    await this.ctx.database.create('sat_memory', row)
  }

  /** 该 scope 是否已经产过分层记忆（用于判断迁移是否第一次跑） */
  async hasAnyMemory(scopeId: string): Promise<boolean> {
    const rows = await this.ctx.database.get('sat_memory', { scopeId }, { fields: ['id'], limit: 1 })
    return !!rows.length
  }

  /**
   * 归档结果与游标推进必须一起生效。分成两次写的话，进程在中间被中断
   * （重启 / 崩溃）会留下没推进的游标，下一轮把同一批对话再归档一次。
   */
  async commitTopicArchive(
    memory: Omit<SatMemory, 'id'>,
    scopeId: string,
    topicStart: Date,
  ): Promise<void> {
    await this.transact(async (db) => {
      await db.create('sat_memory', memory)
      await db.set('sat_meta', { scopeId }, { topicStart })
    })
  }

  /**
   * 合并归档：多条 topic 记忆与游标推进一起提交。
   * 中间失败不会留下「写了一半天节点、游标却没动」的半截状态。
   */
  async commitTopicArchives(
    memories: Omit<SatMemory, 'id'>[],
    scopeId: string,
    topicStart: Date,
  ): Promise<void> {
    await this.transact(async (db) => {
      for (const memory of memories) await db.create('sat_memory', memory)
      await db.set('sat_meta', { scopeId }, { topicStart })
    })
  }

  async getRecallCandidates(
    scopeId: string,
    granularities: Granularity[],
    since: Date,
  ): Promise<SatMemory[]> {
    return this.ctx.database.get('sat_memory', {
      scopeId,
      granularity: { $in: granularities },
      periodEnd: { $gte: since },
    }, {
      sort: { periodEnd: 'desc' },
    })
  }

  // ---------- 主动回忆提示记录 ----------

  /** 最近 N 天内已经提示过的记忆 id（同一 scope） */
  async getRecentRecallIds(scopeId: string, since: Date): Promise<Set<number>> {
    const rows = await this.ctx.database.get('sat_recall_hint', {
      scopeId,
      suggestedAt: { $gte: since },
    }, { fields: ['memoryId'] })
    return new Set(rows.map(row => row.memoryId))
  }

  /** 记录本轮的主动回忆提示，并清掉过期记录 */
  async recordRecallHints(scopeId: string, memoryIds: number[], now: Date, cutoff: Date): Promise<void> {
    if (!memoryIds.length) return
    await this.transact(async (db) => {
      await db.remove('sat_recall_hint', { scopeId, memoryId: { $in: memoryIds } })
      for (const memoryId of memoryIds) {
        await db.create('sat_recall_hint', { scopeId, memoryId, suggestedAt: now })
      }
      await db.remove('sat_recall_hint', { scopeId, suggestedAt: { $lt: cutoff } })
    })
  }

  /** 随机取一条 day 记忆（主动对话用），排除最近提示过的 */
  async getRandomDayMemory(scopeId: string, since: Date, excludeIds: Set<number>): Promise<SatMemory | null> {
    const rows = await this.ctx.database.get('sat_memory', {
      scopeId,
      granularity: 'day',
      periodEnd: { $gte: since },
    }, { fields: ['id'] })
    const ids = rows.map(row => row.id).filter(id => !excludeIds.has(id))
    if (!ids.length) return null
    const id = ids[Math.floor(Math.random() * ids.length)]
    const [memory] = await this.ctx.database.get('sat_memory', { id })
    return memory || null
  }

  async clearScope(scopeId: string): Promise<void> {
    await this.ctx.database.remove('sat_dialogue', { scopeId })
    await this.ctx.database.remove('sat_memory', { scopeId })
    await this.ctx.database.remove('sat_profile', { scopeId })
    await this.ctx.database.remove('sat_meta', { scopeId })
    // sat_recall_hint 有意不清：提示记录独立于记忆内容，清记忆不应重置去重窗口
  }

  async clearAll(): Promise<void> {
    await this.ctx.database.remove('sat_dialogue', {})
    await this.ctx.database.remove('sat_memory', {})
    await this.ctx.database.remove('sat_profile', {})
    await this.ctx.database.remove('sat_meta', {})
    // sat_recall_hint 有意不清：同上
  }

  // ---------- 知识 ----------

  async getKnowledge(kind: string, targetId: string): Promise<SatKnowledge[]> {
    return this.ctx.database.get('sat_knowledge', { kind, targetId }, {
      sort: { createdAt: 'asc' },
    })
  }

  async addKnowledge(kind: string, targetId: string, content: string): Promise<void> {
    await this.ctx.database.create('sat_knowledge', {
      kind,
      targetId,
      content,
      createdAt: new Date(),
    })
  }

  /** 幂等添加：内容完全相同则跳过 */
  async addKnowledgeIfAbsent(kind: string, targetId: string, content: string): Promise<boolean> {
    const existing = await this.getKnowledge(kind, targetId)
    if (existing.some(row => row.content === content)) return false
    await this.addKnowledge(kind, targetId, content)
    return true
  }

  // ---------- 画像 ----------

  async getProfile(scopeId: string): Promise<SatProfile | null> {
    const rows = await this.ctx.database.get('sat_profile', { scopeId }, { limit: 1 })
    return rows[0] || null
  }

  async saveProfile(scopeId: string, data: ProfileData): Promise<void> {
    const now = new Date()
    const existing = await this.getProfile(scopeId)
    if (existing) {
      await this.ctx.database.set('sat_profile', { scopeId }, { data, updatedAt: now })
    } else {
      await this.ctx.database.create('sat_profile', { scopeId, data, updatedAt: now })
    }
  }
}
