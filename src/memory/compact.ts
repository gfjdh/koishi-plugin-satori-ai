// src/memory/compact.ts
// 画像条目的确定性压缩：类别归一化、重复/编号 key 合并、内容截断、每类条数上限。
// 不调用模型，方便离线测试；写入与注入前都走这里，保证存量画像也会被逐步压下来。
import { ProfileEntry } from './schema'

/** key 前缀就是类别：模型偶尔把 member:/topic: 的条目写成 fact，展示时会丢主语。 */
export const KEY_CATEGORY_PREFIXES = [
  'identity', 'member', 'relationship', 'topic', 'requirement',
] as const

export function categoryFromKey(key: string): string | null {
  const colon = (key || '').indexOf(':')
  if (colon <= 0) return null
  const prefix = key.slice(0, colon).trim()
  return (KEY_CATEGORY_PREFIXES as readonly string[]).includes(prefix) ? prefix : null
}

/** 以 key 前缀为准修正类别；没有前缀时保持原类别。 */
export function normalizeProfileCategory(entry: ProfileEntry): ProfileEntry {
  const category = categoryFromKey(entry.key)
  if (!category || category === entry.category) return entry
  return { ...entry, category }
}

function canonicalName(key: string, stripDigits: boolean): string {
  const colon = (key || '').indexOf(':')
  const prefix = colon > 0 ? key.slice(0, colon).trim() : ''
  let name = colon > 0 ? key.slice(colon + 1) : key
  name = name.trim()
  if (prefix === 'member') {
    name = name.replace(/[（(][^（）()]*[）)]\s*$/, '').trim()
  }
  if (stripDigits) name = name.replace(/^(.*[^0-9])[0-9]+$/, '$1')
  name = name.replace(/[\s\p{P}\p{S}]+/gu, '')
  return prefix ? `${prefix}:${name}` : name
}

/**
 * 判断「同一语义」的 key。只在合并时分组，不直接落库。
 * - member 去掉昵称末尾的括号补充（03（同人合刊…）→ 03）；
 * - 去掉纯数字后缀（旧模型会把同一话题写成 topic:X1..49）；
 * - 空白、标点、符号不参与同一性判断。
 */
export function canonicalProfileKey(key: string): string {
  return canonicalName(key, true)
}

/** 与 canonicalProfileKey 相同，但保留数字后缀；用于区分「标点差异」和「编号差异」。 */
export function canonicalProfileKeyWithoutDigits(key: string): string {
  return canonicalName(key, false)
}

/** 只保留文字和数字，用来判断内容是否重复。 */
export function normalizeProfileText(content: string): string {
  return (content || '').replace(/[\s\p{P}\p{S}]+/gu, '')
}

function bigrams(text: string): Set<string> {
  const result = new Set<string>()
  for (let i = 0; i < text.length - 1; i++) result.add(text.slice(i, i + 2))
  return result
}

/** 两段正文的相似度（0~1）。用于合并编号 key 下的近重复条目。 */
export function profileContentSimilarity(a: string, b: string): number {
  const left = normalizeProfileText(a)
  const right = normalizeProfileText(b)
  if (!left || !right) return 0
  if (left === right) return 1
  if (left.includes(right) || right.includes(left)) return 0.9
  const ga = bigrams(left)
  const gb = bigrams(right)
  if (!ga.size || !gb.size) return 0
  let shared = 0
  for (const gram of ga) if (gb.has(gram)) shared += 1
  return shared / (ga.size + gb.size - shared)
}

/** 在句号/分号处截断，避免把一句话砍成半截。 */
export function truncateProfileContent(content: string, maxChars: number): string {
  const text = (content || '').trim()
  if (!maxChars || maxChars <= 0 || text.length <= maxChars) return text
  const slice = text.slice(0, maxChars)
  const cut = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('；'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('\n'),
  )
  const body = cut >= Math.floor(maxChars * 0.6) ? slice.slice(0, cut + 1) : slice
  return `${body}…`
}

function splitSentences(text: string): string[] {
  return (text.match(/[^。；！？\n]+[。；！？]?/g) || [])
    .map(part => part.trim())
    .filter(Boolean)
}

/** 合并两段正文：保留较完整的一段，再补上另一段里没有的句子。 */
export function mergeProfileContent(a: string, b: string, maxChars: number): string {
  const left = (a || '').trim()
  const right = (b || '').trim()
  if (!left) return truncateProfileContent(right, maxChars)
  if (!right) return truncateProfileContent(left, maxChars)
  const nl = normalizeProfileText(left)
  const nr = normalizeProfileText(right)
  if (nl === nr || nl.includes(nr)) return truncateProfileContent(left, maxChars)
  if (nr.includes(nl)) return truncateProfileContent(right, maxChars)

  const parts = splitSentences(left)
  const seen = new Set(parts.map(normalizeProfileText))
  for (const part of splitSentences(right)) {
    const key = normalizeProfileText(part)
    if (!key || seen.has(key)) continue
    seen.add(key)
    parts.push(part)
  }
  return truncateProfileContent(parts.join(''), maxChars)
}

export function compareProfileEntries(a: ProfileEntry, b: ProfileEntry): number {
  return (b.importance ?? 0) - (a.importance ?? 0)
    || (b.updatedAt || '').localeCompare(a.updatedAt || '')
    || (a.key || '').localeCompare(b.key || '')
}

/** 合并时优先用不带数字后缀的 key 作为代表，避免合并结果继续叫 topic:X49。 */
export function hasProfileNumericSuffix(key: string): boolean {
  const colon = (key || '').indexOf(':')
  const name = colon > 0 ? key.slice(colon + 1) : key
  return /^.*[^0-9][0-9]+$/.test(name || '')
}

function compareForMerge(a: ProfileEntry, b: ProfileEntry): number {
  return Number(hasProfileNumericSuffix(a.key)) - Number(hasProfileNumericSuffix(b.key))
    || compareProfileEntries(a, b)
}

export interface CompactProfileOptions {
  /** 每类条数上限；未列出的类别不限制 */
  categoryCaps?: Record<string, number>
  /** 单条内容上限（字）；默认 500 */
  maxContentChars?: number
  /** 按类别覆盖单条内容上限 */
  contentCharsByCategory?: Record<string, number>
  /** 是否合并编号/规范化后重复的 key；默认 true */
  mergeDuplicates?: boolean
}

function contentLimit(category: string, options: CompactProfileOptions): number {
  return options.contentCharsByCategory?.[category]
    ?? options.maxContentChars
    ?? 500
}

/**
 * 压缩画像条目。顺序：类别归一化 → 完全重复正文去重 → 同 canonical key
 * 且正文相似的条目合并 → 内容截断 → 每类条数上限。
 */
export function compactProfileEntries(
  entries: ProfileEntry[],
  options: CompactProfileOptions = {},
): ProfileEntry[] {
  const mergeDuplicates = options.mergeDuplicates !== false
  const normalized = (entries || [])
    .filter(entry => entry && entry.key)
    .map(entry => normalizeProfileCategory({
      ...entry,
      content: (entry.content || '').trim(),
      importance: Number.isFinite(entry.importance) ? entry.importance : 10,
    }))

  // 1. 完全相同的正文只保留一条
  const exact = new Map<string, ProfileEntry>()
  for (const entry of normalized) {
    const key = `${entry.category}\u0000${normalizeProfileText(entry.content)}`
    const prev = exact.get(key)
    if (!prev || compareProfileEntries(entry, prev) < 0) exact.set(key, entry)
  }
  let current = [...exact.values()]

  // 2. 同 canonical key 且正文相似的条目合并
  if (mergeDuplicates) {
    const groups = new Map<string, ProfileEntry[]>()
    for (const entry of current) {
      const key = canonicalProfileKey(entry.key)
      const list = groups.get(key) || []
      list.push(entry)
      groups.set(key, list)
    }
    const merged: ProfileEntry[] = []
    for (const list of groups.values()) {
      if (list.length === 1) {
        merged.push(list[0])
        continue
      }
      const kept: ProfileEntry[] = []
      for (const entry of [...list].sort(compareForMerge)) {
        const base = kept.find(item => profileContentSimilarity(item.content, entry.content) >= 0.5)
        if (!base) {
          kept.push({ ...entry })
          continue
        }
        base.content = mergeProfileContent(
          base.content, entry.content, contentLimit(base.category, options),
        )
        base.importance = Math.max(base.importance, entry.importance)
        if ((entry.updatedAt || '') > (base.updatedAt || '')) base.updatedAt = entry.updatedAt
        const category = categoryFromKey(base.key)
        if (category) base.category = category
      }
      merged.push(...kept)
    }
    current = merged
  }

  // 3. 内容截断 + 每类条数上限
  const byCategory = new Map<string, ProfileEntry[]>()
  for (const entry of current) {
    const category = entry.category || 'fact'
    const content = truncateProfileContent(entry.content, contentLimit(category, options))
    if (!content) continue
    const list = byCategory.get(category) || []
    list.push({ ...entry, category, content })
    byCategory.set(category, list)
  }

  const result: ProfileEntry[] = []
  for (const [category, list] of byCategory) {
    const cap = options.categoryCaps?.[category]
    const sorted = [...list].sort(compareProfileEntries)
    result.push(...(cap && cap > 0 ? sorted.slice(0, cap) : sorted))
  }
  result.sort(compareProfileEntries)
  return result
}
