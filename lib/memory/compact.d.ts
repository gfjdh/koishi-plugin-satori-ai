import { ProfileEntry } from './schema';
/** key 前缀就是类别：模型偶尔把 member:/topic: 的条目写成 fact，展示时会丢主语。 */
export declare const KEY_CATEGORY_PREFIXES: readonly ["identity", "member", "relationship", "topic", "requirement"];
export declare function categoryFromKey(key: string): string | null;
/** 以 key 前缀为准修正类别；没有前缀时保持原类别。 */
export declare function normalizeProfileCategory(entry: ProfileEntry): ProfileEntry;
/**
 * 判断「同一语义」的 key。只在合并时分组，不直接落库。
 * - member 去掉昵称末尾的括号补充（03（同人合刊…）→ 03）；
 * - 去掉纯数字后缀（旧模型会把同一话题写成 topic:X1..49）；
 * - 空白、标点、符号不参与同一性判断。
 */
export declare function canonicalProfileKey(key: string): string;
/** 与 canonicalProfileKey 相同，但保留数字后缀；用于区分「标点差异」和「编号差异」。 */
export declare function canonicalProfileKeyWithoutDigits(key: string): string;
/** 只保留文字和数字，用来判断内容是否重复。 */
export declare function normalizeProfileText(content: string): string;
/** 两段正文的相似度（0~1）。用于合并编号 key 下的近重复条目。 */
export declare function profileContentSimilarity(a: string, b: string): number;
/** 在句号/分号处截断，避免把一句话砍成半截。 */
export declare function truncateProfileContent(content: string, maxChars: number): string;
/** 合并两段正文：保留较完整的一段，再补上另一段里没有的句子。 */
export declare function mergeProfileContent(a: string, b: string, maxChars: number): string;
export declare function compareProfileEntries(a: ProfileEntry, b: ProfileEntry): number;
/** 合并时优先用不带数字后缀的 key 作为代表，避免合并结果继续叫 topic:X49。 */
export declare function hasProfileNumericSuffix(key: string): boolean;
export interface CompactProfileOptions {
    /** 每类条数上限；未列出的类别不限制 */
    categoryCaps?: Record<string, number>;
    /** 单条内容上限（字）；默认 500 */
    maxContentChars?: number;
    /** 按类别覆盖单条内容上限 */
    contentCharsByCategory?: Record<string, number>;
    /** 是否合并编号/规范化后重复的 key；默认 true */
    mergeDuplicates?: boolean;
}
/**
 * 压缩画像条目。顺序：类别归一化 → 完全重复正文去重 → 同 canonical key
 * 且正文相似的条目合并 → 内容截断 → 每类条数上限。
 */
export declare function compactProfileEntries(entries: ProfileEntry[], options?: CompactProfileOptions): ProfileEntry[];
