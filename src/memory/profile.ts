// src/memory/profile.ts
// 增量式用户画像：LLM 返回 {added, modified, deleted}，本地合并、去重、按重要度淘汰。
import { Context, Logger } from 'koishi'
import { APIClient } from '../api'
import { User } from '../types'
import { MemoryRepository } from './repository'
import { Granularity, ProfileData, ProfileEntry, SatMemory } from './schema'
import { parseLlmJson } from './json'
import { buildProfilePrompt } from './prompts'
import { applyProfileDelta, sanitizeProfileDelta, ProfileDelta } from './delta'
import { isRefusalContent, isRejectedContent } from './reject'
import { redactSensitiveText } from './redact'
import {
  compactProfileEntries, CompactProfileOptions, compareProfileEntries,
  mergeProfileContent, truncateProfileContent,
} from './compact'

const logger = new Logger('satori-profile')

/** 画像输入被内容审核拒绝后该 scope 的冷却：重试同一段文本不会有不同结果。
 *  不永久放弃，是因为地灵殿通行证一旦充值恢复，辅助线路换了 provider，
 *  审核策略可能完全不同，那时应该重新尝试。 */
export const PROFILE_REJECT_COOLDOWN_MS = 6 * 3_600_000
/** 历史回填被拒后的冷却更长：它只在积压追平后触发，本身不是高频路径 */
export const BACKFILL_REJECT_COOLDOWN_MS = 12 * 3_600_000

export type ProfileOutcome = 'ok' | 'failed' | 'rejected' | 'skipped'

const CATEGORY_LABELS: Record<string, string> = {
  identity: '身份信息',
  preference: '喜好',
  aversion: '厌恶',
  requirement: '长期要求',
  habit: '习惯',
  fact: '其他',
}

const CATEGORY_ORDER = ['identity', 'preference', 'aversion', 'requirement', 'habit', 'fact']

/**
 * 某些类别的 key 把主语编码在后缀里（群画像的 "member:昵称"）。
 * 展示和注入系统提示时只取 content，会把这些条目的主语整个丢掉，
 * 所以这里把 key 的后缀补回 content 前面。
 */
export function displayProfileContent(
  entry: Pick<ProfileEntry, 'key' | 'category' | 'content'>,
  nameKeyCategories: string[] = [],
): string {
  const content = entry.content || ''
  if (!nameKeyCategories.includes(entry.category)) return content
  const colon = (entry.key || '').indexOf(':')
  if (colon < 0) return content
  const name = entry.key.slice(colon + 1).trim()
  const compactName = name.replace(/\s+/g, '')
  if (!name || content.startsWith(name) || (compactName && content.startsWith(compactName))) return content
  return `${name}：${content}`
}

/** 昵称只保留文字和数字：群名片常带空格、标点、emoji、括号备注或状态后缀。 */
function normalizeProfileName(name: string): string {
  return (name || '')
    .replace(/[（(][^（）()]*[）)]\s*$/, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** 去掉群名片里的状态后缀：括号备注、“回应了…”、“说:…”、冒号后的内容。 */
function stripMemberDecoration(name: string): string {
  return (name || '')
    .replace(/[（(][^（）()]*[）)]\s*$/, '')
    .replace(/[（(][^（）()]*$/, '')
    .replace(/(?:回应了|回复了|return了).*$/, '')
    .replace(/(?:说|表示|称)[:：].*$/, '')
    .replace(/[：:].*$/, '')
    .trim()
}

function displayMemberName(name: string): string {
  return stripMemberDecoration(name)
}

/** 群名片的稳定身份：去掉状态后缀后再去掉空白/标点/符号。 */
function memberBaseName(name: string): string {
  return normalizeProfileName(stripMemberDecoration(name))
}

/** 去掉 member 正文开头重复的昵称，只留下特征本身。 */
function stripMemberContentPrefix(entry: ProfileEntry): string {
  const text = (entry.content || '').trim()
  const colon = (entry.key || '').indexOf(':')
  const keyName = colon >= 0 ? entry.key.slice(colon + 1).trim() : ''
  const names = [keyName, displayMemberName(keyName)].filter(Boolean)
  for (const name of names) {
    if (text.startsWith(`${name}：`) || text.startsWith(`${name}:`)) {
      return text.slice(name.length + 1).trim()
    }
  }
  return text
}

/**
 * 把 member 条目归到某个群友名下。优先完全匹配；否则取最短的前缀匹配
 * （「古明地恋蔷薇计数12月8日」归到「古明地恋」，而不是「古明地恋之影」）。
 */
function matchMemberName(entry: ProfileEntry, counts: Map<string, number>): string {
  const colon = (entry.key || '').indexOf(':')
  const rawName = colon >= 0 ? entry.key.slice(colon + 1).trim() : (entry.key || '').trim()
  const name = normalizeProfileName(rawName)
  if (!name) return rawName
  let best: string | null = null
  let bestLength = Infinity
  for (const username of counts.keys()) {
    const other = normalizeProfileName(username)
    if (!other) continue
    if (other === name) return username
    if (Math.min(name.length, other.length) >= 2
      && (other.startsWith(name) || name.startsWith(other))) {
      // 取「去掉状态后缀后最短」的候选：薯饼 → 薯饼说:…（base 薯饼），
      // 而不是 薯饼喜欢你（base 薯饼喜欢你）。
      const length = memberBaseName(username).length
      if (length < bestLength) {
        best = username
        bestLength = length
      }
    }
  }
  return best || rawName
}

/** member 条目的近期活跃度：昵称与发言记录里的用户名做前缀匹配，取最大计数。 */
function memberActivity(entry: ProfileEntry, counts: Map<string, number>): number {
  const colon = (entry.key || '').indexOf(':')
  if (colon < 0) return 0
  const name = normalizeProfileName(entry.key.slice(colon + 1))
  if (!name) return 0
  let best = 0
  for (const [username, count] of counts) {
    const other = normalizeProfileName(username)
    if (!other) continue
    if (other === name) {
      best = Math.max(best, count)
      continue
    }
    // 单字昵称只认完全匹配，避免「甲」匹配到所有以甲开头的名字
    if (Math.min(name.length, other.length) >= 2
      && (other.startsWith(name) || name.startsWith(other))) {
      best = Math.max(best, count)
    }
  }
  return best
}

export interface ProfileConfig {
  enabled: boolean
  dryRun: boolean
  maxEntries: number
  contextEntries: number
  /** 只对最近 N 天内结束的日节点更新画像；<=0 表示不限制 */
  updateWindowDays?: number
  /** 提示词构造器；默认个人画像，群画像传入自己的版本 */
  buildPrompt?: (existing: ProfileEntry[], input: string, botName?: string) => { role: string, content: string }[]
  /** 机器人名字（昵称列表第一个）：提示词里指代角色时使用 */
  botName?: string
  /** 类别展示顺序与名称；默认个人画像的六类 */
  categoryLabels?: Record<string, string>
  categoryOrder?: string[]
  /** 这些类别的 key 是 "前缀:主语"，展示时要带上主语（群画像的 member:昵称） */
  nameKeyCategories?: string[]
  /** 只有在该粒度上「上次画像更新之后」新增过记忆才更新（群画像用 topic 粘住新归档块） */
  requireNewMemoryOf?: Granularity
  /** 注入系统提示时的标题 */
  contextTitle?: string
  /** 命令输出里的主体名（“用户”/“群”） */
  subjectLabel?: string
  /** 记忆里状态字段的名称（“用户状态”/“群状态”） */
  stateLabel?: string

  /** 注入系统提示的总字数预算；设置后按 categoryShares 分配，未设置时沿用 contextEntries 条数 */
  contextChars?: number
  /** 各类别占 contextChars 的百分比；未列出的类别不分配预算 */
  categoryShares?: Record<string, number>
  /** 写入侧每类条数上限；超出按 importance/updatedAt 淘汰 */
  categoryCaps?: Record<string, number>
  /** 写入侧单条内容上限（字），默认 500 */
  entryMaxChars?: number
  /** 展示侧单条内容上限（字），默认不限制 */
  displayMaxChars?: number
  /** 是否按近 N 天发言数给 member 条目排序（群画像用） */
  activityRanking?: boolean
  activityWindowDays?: number
  activityCacheMs?: number
}

export class ProfileManager {
  /** 曾经被内容审核拒绝的 scope：之后直接用脱敏副本，不再白花一次调用 */
  private redactScopes = new Set<string>()
  /** 审核拒绝后的冷却截止时刻（内存态，重启后重新探测一次） */
  private cooldownUntil = new Map<string, number>()
  /** 群友活跃度缓存：每次注入都查一遍 30 天发言数太重，按群缓存十分钟 */
  private activityCache = new Map<string, { at: number, counts: Map<string, number> }>()

  constructor(
    private ctx: Context,
    private repo: MemoryRepository,
    private api: APIClient,
    private config: ProfileConfig,
    /** 可注入的时钟，便于测试冷却窗口 */
    private now: () => number = () => Date.now(),
  ) {}

  isEnabled(): boolean {
    return this.config.enabled
  }

  /** 该 scope 是否处于审核拒绝的冷却期；过期即清除 */
  isCoolingDown(scopeId: string): boolean {
    const until = this.cooldownUntil.get(scopeId)
    if (!until) return false
    if (until <= this.now()) {
      this.cooldownUntil.delete(scopeId)
      return false
    }
    return true
  }

  private cooldown(scopeId: string, ms: number, reason: string): void {
    this.cooldownUntil.set(scopeId, this.now() + ms)
    logger.warn(`画像更新冷却 scope=${scopeId} ${Math.round(ms / 3_600_000)} 小时：${reason}`)
  }

  /**
   * 该日节点是否还在画像更新窗口内。历史回填的日节点动辄是几个月前的，
   * 从中反复抽画像既浪费调用，也会让画像停留在过去；默认只认最近 7 天。
   */
  shouldUpdate(periodEnd: Date | null): boolean {
    if (!this.config.enabled) return false
    const windowDays = this.config.updateWindowDays ?? 7
    if (!periodEnd || windowDays <= 0) return true
    return Date.now() - periodEnd.getTime() <= windowDays * 86_400_000
  }

  /** 画像更新窗口的起点；null 表示不限制（窗口 <= 0） */
  windowStart(now = Date.now()): Date | null {
    const windowDays = this.config.updateWindowDays ?? 7
    return windowDays > 0 ? new Date(now - windowDays * 86_400_000) : null
  }

  /** 日总结完成后调用；持票用户走自己的 key（与 chat 一致）。 */
  async summarize(
    scopeId: string,
    summary: string,
    memories: SatMemory[],
    user: User | null = null,
    periodEnd: Date | null = null,
  ): Promise<ProfileOutcome> {
    if (!this.config.enabled) return 'skipped'
    if (!summary && !memories.length) return 'skipped'
    if (!this.shouldUpdate(periodEnd)) return 'skipped'
    if (this.isCoolingDown(scopeId)) return 'skipped'

    if (this.config.dryRun) {
      logger.info(`[dry-run] 画像更新跳过 scope=${scopeId} 输入长度=${summary.length + memories.length}`)
      return 'skipped'
    }

    const stateLabel = this.config.stateLabel || '用户状态'
    const input = [
      summary ? `【总结】\n${summary}` : '',
      ...memories.map(memory => `【记忆】${memory.content}${memory.userState ? `（${stateLabel}：${memory.userState}）` : ''}`),
    ].filter(Boolean).join('\n\n')

    if (!input) return 'skipped'

    const profile = await this.repo.getProfile(scopeId)
    return this.applyUpdate(scopeId, profile?.data, input, user, PROFILE_REJECT_COOLDOWN_MS)
  }

  async isBackfilled(scopeId: string): Promise<boolean> {
    const profile = await this.repo.getProfile(scopeId)
    return !!profile?.data?.backfilledAt
  }

  /**
   * 历史回填：积压追平后，用金字塔里的高层汇总补一次画像，每个 scope 只做一次。
   * 这样既不必为每个旧日子调用模型，也不会把旧历史里的长期信息整个丢掉。
   */
  async backfill(
    scopeId: string,
    sections: { label: string, content: string }[],
    user: User | null = null,
  ): Promise<ProfileOutcome> {
    if (!this.config.enabled) return 'skipped'
    if (this.isCoolingDown(scopeId)) return 'skipped'

    const input = sections
      .filter(section => section.content)
      .map(section => `【${section.label}】\n${section.content}`)
      .join('\n\n')
    if (!input) return 'skipped'

    const profile = await this.repo.getProfile(scopeId)
    if (profile?.data?.backfilledAt) return 'skipped'

    if (this.config.dryRun) {
      logger.info(`[dry-run] 画像历史回填跳过 scope=${scopeId} 输入长度=${input.length}`)
      return 'skipped'
    }

    return this.applyUpdate(scopeId, profile?.data, input, user, BACKFILL_REJECT_COOLDOWN_MS, {
      backfilledAt: new Date().toISOString(),
    }, { skipNewMemoryGate: true })
  }

  /** 调模型、清洗 delta、合并落库。 */
  private async applyUpdate(
    scopeId: string,
    existing: ProfileData | undefined,
    input: string,
    user: User | null,
    cooldownMs: number,
    extra: Partial<ProfileData> = {},
    /** 历史回填不受「上次更新之后必须有新归档块」门禁约束：它的材料是窗口外
     *  的高层汇总，与最近有没有新 topic 无关。跳过门禁不会造成反复调用——
     *  回填每个 scope 只走一次，成功即写 backfilledAt。 */
    options: { skipNewMemoryGate?: boolean } = {},
  ): Promise<ProfileOutcome> {
    // 先压缩存量：旧画像可能已经有几百条重复/编号条目，直接塞进提示词
    // 既贵又会让模型继续照着旧结构写。压缩不落库，成功更新时随结果一起写回。
    const entries = this.compactEntries(existing?.entries || [])
    if (!options.skipNewMemoryGate && !(await this.hasNewMemorySinceLastUpdate(scopeId, existing))) {
      logger.debug(`画像没有新归档可吃，跳过 scope=${scopeId}`)
      return 'skipped'
    }
    const redact = this.redactScopes.has(scopeId)
    const buildPrompt = this.config.buildPrompt || buildProfilePrompt

    const [promptEntries, promptInput] = this.promptInput(entries, input, redact)
    let result = await this.api.auxiliaryChat(
      buildPrompt(promptEntries, promptInput, this.config.botName), user,
    )

    let delta = result.error ? null : parseLlmJson<ProfileDelta>(result.content)
    // 内容审核拒绝，或 HTTP 成功但模型拒答：同一段文本原样重发没有意义。
    // 先用脱敏副本试一次，仍被拒就进入冷却，避免每分钟重试一次把调用额度和日志全烧光。
    const needsRedactRetry = result.error
      ? isRejectedContent(result.content)
      : (!delta && isRefusalContent(result.content))
    if (needsRedactRetry) {
      if (redact) {
        this.cooldown(scopeId, cooldownMs, result.error ? '脱敏后仍被内容审核拒绝' : '脱敏后仍被模型拒答')
        return 'rejected'
      }
      this.redactScopes.add(scopeId)
      logger.warn(`画像更新被拒绝，改用脱敏输入重试 scope=${scopeId}`)
      const [redactedEntries, redactedInput] = this.promptInput(entries, input, true)
      result = await this.api.auxiliaryChat(
        buildPrompt(redactedEntries, redactedInput, this.config.botName), user,
      )
      if (result.error) {
        if (isRejectedContent(result.content)) {
          this.cooldown(scopeId, cooldownMs, '脱敏后仍被内容审核拒绝')
          return 'rejected'
        }
        logger.warn(`画像更新失败 scope=${scopeId}: ${result.content}`)
        return 'failed'
      }
      delta = parseLlmJson<ProfileDelta>(result.content)
    } else if (result.error) {
      logger.warn(`画像更新失败 scope=${scopeId}: ${result.content}`)
      return 'failed'
    }

    if (!delta) {
      logger.warn(`画像 delta 解析失败 scope=${scopeId}: ${result.content?.slice(0, 200)}`)
      return isRefusalContent(result.content) ? 'rejected' : 'failed'
    }

    // 模型偶尔会把“删除/修改说明”写进 content，或对 legacy_portrait 直接改写。
    // 在合并前清洗，避免把编辑意图存成画像。
    const { delta: cleanDelta, rejected } = sanitizeProfileDelta(delta)
    if (rejected.length) {
      logger.warn(`画像 delta 丢弃无效条目 scope=${scopeId}: ${rejected.join(', ')}`)
    }

    const stamp = new Date().toISOString()
    const applied = this.compactEntries(
      applyProfileDelta(entries, cleanDelta, stamp, this.config.maxEntries),
    )
    // 写入侧也按群名片归并 member 条目：否则同一人的
    // member:甲、member:甲课堂整活、member:甲考试… 会一直留在库里，
    // 每次更新都作为输入，模型也会继续照着旧结构写。
    const grouped = this.config.activityRanking
      ? this.groupMemberEntries(
        applied,
        await this.getMemberActivity(scopeId),
        this.config.entryMaxChars ?? 500,
      )
      : applied
    const next = this.compactEntries(grouped)
    // 保留 backfilledAt 等既有字段，避免普通日更新把它冲掉
    const data: ProfileData = { ...(existing || {}), entries: next, lastSummarizedAt: stamp, ...extra }
    await this.repo.saveProfile(scopeId, data)

    const added = (cleanDelta.added || []).length
    const modified = (cleanDelta.modified || []).length
    const deleted = (cleanDelta.deleted || []).length
    logger.info(`画像已更新 scope=${scopeId} (+${added} ~${modified} -${deleted}, 共 ${next.length} 条)`)
    return 'ok'
  }

  /** 需要脱敏时给出替换后的条目与输入；否则原样返回，避免无谓改动模型看到的文本 */
  private promptInput(
    entries: ProfileEntry[],
    input: string,
    redact: boolean,
  ): [ProfileEntry[], string] {
    if (!redact) return [entries, input]
    return [
      entries.map(entry => ({ ...entry, content: redactSensitiveText(entry.content) })),
      redactSensitiveText(input),
    ]
  }

  /** 未配置 requireNewMemoryOf 时恒为真；群画像要求上次更新之后确实有新归档块 */
  private async hasNewMemorySinceLastUpdate(
    scopeId: string,
    existing?: ProfileData,
  ): Promise<boolean> {
    const granularity = this.config.requireNewMemoryOf
    if (!granularity) return true
    const stamp = existing?.lastSummarizedAt
    const since = stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp) : new Date(0)
    return this.repo.hasMemoriesCreatedSince(scopeId, granularity, since)
  }

  async getContext(scopeId: string): Promise<string> {
    if (!this.config.enabled) return ''
    const profile = await this.repo.getProfile(scopeId)
    const entries = this.compactEntries(profile?.data?.entries || [])
    if (!entries.length) return ''

    const selected = await this.selectContextEntries(scopeId, entries)
    if (!selected.length) return ''

    const grouped = new Map<string, string[]>()
    const labels = this.config.categoryLabels || CATEGORY_LABELS
    const order = this.config.categoryOrder || CATEGORY_ORDER
    for (const entry of selected) {
      const category = labels[entry.category] ? entry.category : 'fact'
      const list = grouped.get(category) || []
      list.push(this.displayContent(entry))
      grouped.set(category, list)
    }

    const lines: string[] = []
    for (const category of order) {
      const list = grouped.get(category)
      if (!list?.length) continue
      lines.push(`${labels[category]}：`)
      for (const content of list) lines.push(`· ${content}`)
    }

    const title = this.config.contextTitle || '以下是当前用户的补充信息：'
    return `${title}{\n${lines.join('\n')}\n}\n`
  }

  private compactOptions(): CompactProfileOptions {
    return {
      categoryCaps: this.config.categoryCaps,
      maxContentChars: this.config.entryMaxChars ?? 500,
    }
  }

  private compactEntries(entries: ProfileEntry[]): ProfileEntry[] {
    return this.filterBotMembers(compactProfileEntries(entries, this.compactOptions()))
  }

  /** 群画像里不该出现机器人自己：人设提示词已经描述了她，把她列成
   *  「活跃群友」既占预算又会让模型把自己的发言当成群友信息。 */
  private filterBotMembers(entries: ProfileEntry[]): ProfileEntry[] {
    const bot = normalizeProfileName(this.config.botName || '')
    if (!bot) return entries
    return entries.filter((entry) => {
      if (entry.category !== 'member') return true
      const colon = entry.key.indexOf(':')
      const name = colon >= 0 ? entry.key.slice(colon + 1) : entry.key
      return memberBaseName(name) !== bot
    })
  }

  private displayContent(entry: ProfileEntry): string {
    const content = displayProfileContent(entry, this.config.nameKeyCategories)
    const max = this.config.displayMaxChars
    return max && max > 0 ? truncateProfileContent(content, max) : content
  }

  /**
   * 选注入条目。配置了 contextChars + categoryShares 时按类别占比分配字数；
   * 否则沿用旧的「按 importance/updatedAt 取前 N 条」。
   */
  private async selectContextEntries(
    scopeId: string,
    entries: ProfileEntry[],
  ): Promise<ProfileEntry[]> {
    const shares = this.config.categoryShares
    const totalChars = this.config.contextChars
    if (!shares || !totalChars) {
      return [...entries]
        .sort(compareProfileEntries)
        .slice(0, this.config.contextEntries)
    }

    const labels = this.config.categoryLabels || CATEGORY_LABELS
    const order = this.config.categoryOrder || CATEGORY_ORDER
    const activity = await this.getMemberActivity(scopeId)
    // 同一个人可能有 member:甲、member:甲课堂整活、member:甲考试… 多条；
    // 注入前按群名片归并，避免一个人的流水账占掉整段活跃群友。
    const byCategory = new Map<string, ProfileEntry[]>()
    for (const entry of this.filterBotMembers(this.groupMemberEntries(entries, activity))) {
      const category = labels[entry.category] ? entry.category : 'fact'
      const list = byCategory.get(category) || []
      list.push(entry)
      byCategory.set(category, list)
    }

    for (const [category, list] of byCategory) {
      list.sort((a, b) => {
        if (category === 'member') {
          const diff = memberActivity(b, activity) - memberActivity(a, activity)
          if (diff) return diff
        }
        return compareProfileEntries(a, b)
      })
    }

    const selected: ProfileEntry[] = []
    const used = new Set<ProfileEntry>()
    const cost = (entry: ProfileEntry) => this.displayContent(entry).length + 2
    const fill = (list: ProfileEntry[] | undefined, budget: number) => {
      let spent = 0
      for (const entry of list || []) {
        if (used.has(entry)) continue
        const value = cost(entry)
        if (value > budget - spent) continue
        selected.push(entry)
        used.add(entry)
        spent += value
      }
      return spent
    }

    // 配置里的占比之和超过 100 时按比例缩小，避免注入字数超过总预算
    const shareTotal = order.reduce((sum, category) => sum + (shares[category] ?? 0), 0)
    const scale = shareTotal > 100 ? 100 / shareTotal : 1

    // 第一轮：按类别占比分配
    let remaining = totalChars
    for (const category of order) {
      const share = shares[category] ?? 0
      if (share <= 0) continue
      remaining -= fill(byCategory.get(category), Math.floor(totalChars * share * scale / 100))
    }

    // 第二轮：没用完的预算按 order 回补，活跃群友优先
    for (const category of order) {
      if (remaining <= 0) break
      if (!(shares[category] > 0)) continue
      remaining -= fill(byCategory.get(category), remaining)
    }

    // 某个类别只有超长条目时，至少保留第一条，避免整类消失
    for (const category of order) {
      if (!(shares[category] > 0)) continue
      if (selected.some(entry => entry.category === category)) continue
      const first = (byCategory.get(category) || []).find(entry => !used.has(entry))
      if (!first) continue
      selected.push(first)
      used.add(first)
    }

    return selected
  }

  /**
   * 把同一群友的多条 member 条目合并成一条。只在有活跃度数据时做：
   * 没有群名片就无法判断「古明地恋」和「古明地恋之影」是不是同一人。
   */
  private groupMemberEntries(
    entries: ProfileEntry[],
    counts: Map<string, number>,
    maxChars = this.config.displayMaxChars ?? 300,
  ): ProfileEntry[] {
    if (!counts.size) return entries
    const members = entries.filter(entry => entry.category === 'member')
    if (!members.length) return entries
    const groups = new Map<string, { name: string, list: ProfileEntry[] }>()
    for (const entry of members) {
      const matched = matchMemberName(entry, counts)
      const key = memberBaseName(matched) || normalizeProfileName(matched)
      const group = groups.get(key) || { name: matched, list: [] }
      // 同一个人的多个群名片变体里，展示名取最短的那个
      if (displayMemberName(matched).length < displayMemberName(group.name).length) {
        group.name = matched
      }
      group.list.push(entry)
      groups.set(key, group)
    }

    const result = entries.filter(entry => entry.category !== 'member')
    for (const { name, list } of groups.values()) {
      const sorted = [...list].sort(compareProfileEntries)
      const display = displayMemberName(name) || name
      let content = ''
      for (const entry of sorted) {
        const body = stripMemberContentPrefix(entry)
        content = mergeProfileContent(content, body, maxChars)
      }
      result.push({
        ...sorted[0],
        key: `member:${display}`,
        category: 'member',
        content: content.startsWith(display) ? content : `${display}：${content}`,
        importance: Math.max(...list.map(entry => entry.importance)),
        updatedAt: list.map(entry => entry.updatedAt).sort().pop() || sorted[0].updatedAt,
      })
    }
    return result
  }

  /** 群友近 N 天发言数；没有 repo 方法（测试替身）或查询失败时返回空表。 */
  private async getMemberActivity(scopeId: string): Promise<Map<string, number>> {
    if (!this.config.activityRanking) return new Map()
    const ttl = this.config.activityCacheMs ?? 10 * 60_000
    const cached = this.activityCache.get(scopeId)
    if (cached && this.now() - cached.at < ttl) return cached.counts
    const query = (this.repo as any).getDialogueUsernameCounts
    if (typeof query !== 'function') return new Map()
    const days = this.config.activityWindowDays ?? 30
    const since = new Date(this.now() - days * 86_400_000)
    let counts = new Map<string, number>()
    try {
      const rows: { username: string, count: number }[] = await query.call(this.repo, scopeId, since)
      counts = new Map(rows.filter(row => row.username).map(row => [row.username, row.count]))
      this.activityCache.set(scopeId, { at: this.now(), counts })
    } catch (error) {
      // 查询失败不缓存，下一次注入时重试；排序退回 importance。
      logger.warn(`群画像活跃度查询失败 scope=${scopeId}: ${error}`)
    }
    return counts
  }

  async has(scopeId: string): Promise<boolean> {
    const profile = await this.repo.getProfile(scopeId)
    return !!profile?.data?.entries?.length
  }

  async formatById(scopeId: string): Promise<string> {
    if (!this.config.enabled) return '当前未启用用户画像功能'
    const profile = await this.repo.getProfile(scopeId)
    const entries = this.compactEntries(profile?.data?.entries || [])
    const labels = this.config.categoryLabels || CATEGORY_LABELS
    const order = this.config.categoryOrder || CATEGORY_ORDER
    const subject = this.config.subjectLabel || '用户'
    if (!entries.length) return `${subject}${scopeId}没有画像`
    const rank = (category: string) => {
      const index = order.indexOf(category)
      return index < 0 ? order.length : index
    }
    const lines = [...entries]
      .sort((a, b) => rank(a.category) - rank(b.category) || compareProfileEntries(a, b))
      .map(entry =>
        `- [${labels[entry.category] || entry.category}] ${this.displayContent(entry)}`)
    return `以下是${subject}${scopeId}的画像：{\n${lines.join('\n')}\n}`
  }
}
