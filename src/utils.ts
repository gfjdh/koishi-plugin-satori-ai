// src/utils.ts
import { Context, Logger, Session, h } from 'koishi'
import { updateUserP } from './database'
import { User } from './types'
import * as fs from 'fs'
import * as path from 'path'

const logger = new Logger('satori-utils')

/**
 * 去掉 QQ 在回复消息里附带的「回复：」文本。
 * 引用内容由 buildQuoteNote 重新说明，避免提示词里出现没有主语的「回复：」。
 */
export function stripReplyMarker(text: string): string {
  return (text || '').replace(/[。.]?\s*回复[：:]\s*$/u, '').trim()
}

/**
 * 引用消息的说明文本：「（引用消息：发送者：内容）」。
 * Satori 的 quote 只有 content 字符串，发送者在 <author name="..."> 里。
 */
export function buildQuoteNote(session: Session): string {
  const quote = session.quote as any
  if (!quote) return ''
  const content = typeof quote.content === 'string' ? quote.content : ''
  if (!content) return ''
  let elements: any[] = []
  try {
    elements = h.parse(content) as any[]
  } catch {
    return ''
  }
  const author = elements.find(element => element?.type === 'author')
  const name = String(author?.attrs?.name || author?.attrs?.id || '').trim()
  const text = elements
    .filter(element => element?.type === 'text')
    .map(element => String(element.attrs?.content || ''))
    .join('')
    .trim()
  const hasImage = elements.some(element => element?.type === 'img')
  const body = [text, hasImage ? '[图片]' : ''].filter(Boolean).join(' ')
  if (!name && !body) return ''
  return `（引用消息：${name ? `${name}：` : ''}${body || '（无内容）'}）`
}

// 取消息里第一个非 bot 的 @ 目标，用于发起对战
export function getMentionedUser(session: Session): { id: string; name?: string } | null {  for (const element of session.elements || []) {
    if (element.type !== 'at') continue
    const id = String(element.attrs?.id ?? '')
    if (!id || id === session.selfId) continue
    return { id, name: element.attrs?.name ? String(element.attrs.name) : undefined }
  }
  return null
}

// 正则表达式特殊字符转义
export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 时间处理工具
export function parseTimeToMinutes(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number)
  return hours * 60 + (minutes || 0)
}

// 时间戳转分钟数
export function parseTime(timestamp: number): number {
  const date = new Date(timestamp)
  return date.getHours() * 60 + date.getMinutes()
}

// 获取时间段描述
export function getTimeOfDay(hours: number): string {
  if (hours >= 5 && hours < 9) return '清晨'
  if (hours < 12) return '上午'
  if (hours < 14) return '中午'
  if (hours < 17) return '下午'
  if (hours < 19) return '傍晚'
  if (hours < 22) return '晚上'
  return '深夜'
}

// 内容处理工具
export function detectEnglishLetters(text: string): number {
  return (text.match(/[a-zA-Z]/g) || []).length
}

// URL格式化
export function trimSlash(url: string): string {
  return url.replace(/\/$/, '')
}

export function splitSentences(text: string, MIN_LENGTH: number, MAX_LENGTH:number): string[] {
  // 标点符号正则表达式（包括全角和半角句号、感叹号、问号，以及省略号）
  const PUNCTUATION_REGEX = /([。！？!?…]+)/g;

  // 第一步：按标点符号初步分割
  const rawSegments = text.split(PUNCTUATION_REGEX);
  const initialSentences: string[] = [];

  // 合并标点符号到前一个句子
  for (let i = 0; i < rawSegments.length; i += 2) {
    const sentence = rawSegments[i]?.trim() || '';
    const punctuation = rawSegments[i + 1]?.trim() || '';
    if (sentence) initialSentences.push(sentence + punctuation);
  }

  // 第二步：智能合并短句
  const finalSentences: string[] = [];
  let currentSentence = '';

  for (const sentence of initialSentences) {
    const potentialLength = currentSentence.length + sentence.length;

    // 如果当前句子过长，直接提交（保留超长原句）
    if (sentence.length > MAX_LENGTH) {
      if (currentSentence) finalSentences.push(currentSentence);
      finalSentences.push(sentence);
      currentSentence = '';
      continue;
    }

    // 合并策略
    if (potentialLength <= MAX_LENGTH) {
      currentSentence += sentence;
      // 达到最小长度时，如果接近上限则提前提交
      if (currentSentence.length >= MIN_LENGTH &&
          potentialLength >= MAX_LENGTH * 0.8) {
        finalSentences.push(currentSentence);
        currentSentence = '';
      }
    } else {
      finalSentences.push(currentSentence);
      currentSentence = sentence;
    }
  }

  // 处理剩余内容
  if (currentSentence) finalSentences.push(currentSentence);

  // 第三步：后处理短句合并
  return finalSentences.reduce((result, sentence) => {
    if (sentence.length < MIN_LENGTH && result.length > 0) {
      result[result.length - 1] += sentence;
    } else {
      result.push(sentence);
    }
    return result;
  }, [] as string[]);
}

// 敏感词过滤
export function shouldFilterContent(
  content: string,
  blockWords: string[]
): boolean {
  return blockWords.some(word => content.includes(word))
}

/**
 * 输入是否被 censor 命中。
 * mint-filter 会把屏蔽词的每个字符替换成 '*'，所以连续的 '**' 就是命中标记。
 * 注意不要把「只剩称呼」的空消息占位符（见 EMPTY_PROMPT）算进来。
 */
export function hasCensorMark(content: string): boolean {
  return /\*\*/.test(content || '')
}

/**
 * 去掉标点、符号和空白，用于屏蔽词检查。
 * “敏 感”“敏-感”“敏·感”这类用间隔符拆开的写法会在原文里躲过 censor，
 * 去掉这些字符后屏蔽词重新相邻，就能被识别出来。
 */
export function stripPunctuationAndSpaces(text: string): string {
  return (text || '').replace(/[\p{P}\p{S}\p{Cf}\s]/gu, '')
}

// 随机数生成
export function probabilisticCheck(probability: number): boolean {
  return Math.random() < probability
}

// 类型守卫
export function isErrorWithMessage(
  error: unknown
): error is {
  response: any
  message: string
} {
  return typeof error === 'object' && error !== null && 'message' in error
}

/**
 * 消息去掉称呼后什么也不剩（且连 @ 的名字都拿不到）时的兜底占位符。
 *
 * 这里不能用 '**'：审查命中（censor 把屏蔽词替换成等长星号）也是 '**'，
 * 两者混用会让空消息被 inputContentCheck 当成触发屏蔽词，白白扣掉一整档好感度，
 * 回复后面还会挂上「(好感↓↓)」。
 */
export const EMPTY_PROMPT = '（空）'

/**
 * @param prompt 包含待处理标签的原始字符串
 * @param botNames bot 的称呼列表；用于去掉 @bot / 以昵称开场这类「称呼」，
 *   它们只是唤起方式，不应该进入对话记录与总结
 * @param botIds bot 的账号 id；群名片可能改得和正文很像，优先用 id 判断 @ 的是不是 bot
 * @returns 处理后的字符串，所有匹配标签被替换为对应名称
 */
export function processPrompt(prompt: string, botNames: string[] = [], botIds: string[] = []): string {
  if (!prompt) return '';
  if (prompt.includes(':poke')) return '戳戳';
  // 图片由识图模型或多模态输入单独处理，正文里不保留 <img> 标签
  prompt = prompt.replace(/<img\b[^>]*\/?>/gi, '');
  const names = botNames.filter(Boolean);
  const ids = botIds.filter(Boolean);
  // 只 @ 了 bot、没有正文时保留这条 @ 的名字：一律删掉会让消息变成空串，
  // 模型只能看到占位符，记忆里也会留下一条没有内容的「（空）」。
  let mentionName = '';
  // @ 提及：<at id="..." name="昵称"/>。有正文时 bot 自己的提及直接删除；
  // 其他用户的 @ 仍还原成名字，因为正文里有指代意义。
  prompt = prompt.replace(/<at\b[^>]*?name="([^\"]*)"[^>]*>/gi, (tag, name) => {
    const id = /\bid="([^"]*)"/i.exec(tag)?.[1];
    if (ids.includes(id) || names.includes(name)) {
      mentionName = mentionName || name.trim() || (names[0] || '');
      return '';
    }
    return name;
  });
  // 少数适配器的 at 元素不带 name，同样不该出现在正文里；是 bot 的 @ 时退回配置里的称呼
  prompt = prompt.replace(/<at\b[^>]*\/?>/gi, (tag) => {
    const id = /\bid="([^"]*)"/i.exec(tag)?.[1];
    if (ids.includes(id)) mentionName = mentionName || (names[0] || '');
    return '';
  });
  prompt = prompt.replace(/<[^>]*?avatar[^>]*>/g, '。回复：');
  prompt = prompt.replace(/<[^>]*?img[^>]*>/g, '[图片]');
  prompt = prompt.replace(/<[^>]*?name="([^\"]*)"[^>]*>/g, (_, name) => `${name}`);
  // 不用 @、直接以昵称开场（如「昵称 你好」）时，开头的昵称同样是称呼。
  // 昵称后面必须紧跟空白/标点或到句尾，避免把「昵称真可爱」误伤成「真可爱」。
  if (names.length) {
    const pattern = [...new Set(names.map(name => name.replace(/[\s,，.。!！?？~～:：;；、]+$/, '')))]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|');
    if (pattern) {
      const stripped = prompt.replace(
        new RegExp(`^\\s*(?:${pattern})(?:\\s+|[，,。.!！?？~～:：;；、]+|$)`),
        '',
      );
      // 只喊了名字、没有正文时保留原样，避免把消息变成空串
      if (stripped.trim()) prompt = stripped;
    }
  }
  // 处理输入的字符串，删除其中的‘**’
  prompt = prompt.replace(/\*\*/g, '');
  if (!prompt.trim()) {
    // @ 的昵称同样要剥掉 '**'，否则群名片里带星号时又会被当成审查命中
    return mentionName.replace(/\*\*/g, '').trim() || EMPTY_PROMPT;
  }
  return prompt.trim();
}

/**
 * @param prompt 包含待处理标签的原始字符串
 * @param words 需要过滤的关键词
 * @returns 处理后的字符串，删除含有关键词的部分
 */
export function filterResponse(
  prompt: string,
  words: string[],
  options?: { applyBracketFilter?: boolean; applyTagFilter?: boolean }
): { content: string; error: boolean } {
  const applyBracketFilter = options?.applyBracketFilter ?? true;
  const applyTagFilter = options?.applyTagFilter ?? true;

  let working = prompt;
  // 只有在显式要求时才进行括号/方括号段落的过滤
  if (applyBracketFilter) {
    // 修复灾难性回溯：限制括号内容最大长度，避免正则引擎陷入指数级回溯
    // 原正则 [^）)]* 在遇到大量不匹配括号时会导致灾难性回溯
    const parts = working.split(/([（\[【《(][^）)]{0,500}[）\]】》)])/g);
    const filtered = parts
      .map(part => {
        if (
          (part.startsWith('（') && part.endsWith('）')) ||
          (part.startsWith('(') && part.endsWith(')')) ||
          (part.startsWith('[') && part.endsWith(']')) ||
          (part.startsWith('【') && part.endsWith('】')) ||
          (part.startsWith('《') && part.endsWith('》'))
        ) {
          return words.some(word => part.includes(word)) ? '' : part;
        }
        return part;
      })
      .join('…');
    working = filtered.replace(/\s+/g, '…');
    if (!working) {
      working = prompt;
    }
  }

  // 如果不需要标签过滤，直接返回原始文本（或经过括号过滤后的文本）作为成功内容
  if (!applyTagFilter) {
    return working ? { content: working, error: false } : { content: '返回内容为空，请重置对话', error: true };
  }

  // 标签过滤/抽取逻辑：优先收集所有 <p>...</p> 的内容并拼接；若没有则尝试其它标签（doubaothinking/answer）
  const pTagRegex = /<p>[\s\S]*?<\/p>/g;
  const doubaoRegex = /<doubaothinking>[\s\S]*?<\/doubaothinking>/g;
  const answerTagRegex = /<answer>[\s\S]*?<\/answer>/g;

  const pMatches = working.match(pTagRegex) || [];
  const doubaoMatches = working.match(doubaoRegex) || [];
  const answerTagMatches = working.match(answerTagRegex) || [];

  let combined: string | null = null;

  if (pMatches.length > 0) {
    // 去掉每一项的 <p> 标签并拼接
    combined = pMatches.map(s => s.replace(/^<p>/i, '').replace(/<\/p>$/i, '')).join('，');
  } else if (doubaoMatches.length > 0) {
    combined = doubaoMatches.map(s => s.replace(/<doubaothinking>/i, '').replace(/<\/doubaothinking>/i, '')).join('，');
  } else if (answerTagMatches.length > 0) {
    combined = answerTagMatches.map(s => s.replace(/<answer>/i, '').replace(/<\/answer>/i, '')).join('，');
  }

  if (!combined) {
    return { content: '内容抽取失败，请重置对话', error: true };
  }

  // 清理残留的常见标签和换行标记
  const cleanupRegex = /<p>|<\/p>|<doubaothinking>|<\/doubaothinking>|<answer>|<\/answer>|<br>|<\/br>|<br\/>/gi;
  const cleanedContent = combined.replace(cleanupRegex, '').trim();
  return cleanedContent ? { content: cleanedContent, error: false } : { content: '标签过滤失败，请重置对话', error: true };
}

// 添加输出屏蔽词
export function addOutputCensor(session: Session, word: string, baseURL: string): void {
  const trimmed = word?.trim()
  if (!trimmed) {
    session.send('屏蔽词不能为空')
    return
  }
  const blockWordsPath = path.resolve(baseURL, 'output_censor.txt')
  // 旧版本 bug 会在文件路径上建目录，遇到时不要当文件读写
  if (fs.existsSync(blockWordsPath) && fs.statSync(blockWordsPath).isDirectory()) {
    session.send('添加失败：output_censor.txt 位置被同名目录占用，请先删除该目录')
    return
  }
  fs.mkdirSync(path.dirname(blockWordsPath), { recursive: true })
  const existing = fs.existsSync(blockWordsPath)
    ? fs.readFileSync(blockWordsPath, 'utf-8').split(',').map(item => item.trim()).filter(Boolean)
    : []
  if (!existing.includes(trimmed)) {
    existing.push(trimmed)
    fs.writeFileSync(blockWordsPath, existing.join(','), 'utf-8')
  }
  session.send(`添加"${trimmed}"成功`)
}

// 如果用户有通行证，更新用户p点数
export async function updateUserPWithTicket(ctx: Context, user: User, adjustment: number): Promise<void> {
  if (!user) return
  if (user?.items?.['地灵殿通行证']?.description && user.items['地灵殿通行证'].description === 'on') {
    await updateUserP(ctx, user, adjustment)
  }
}

// 寻找最长公共子串
export function findLongestCommonSubstring(str1: string, str2: string): number {
  if (!str1 || !str2) return 0;

  const m = str1.length;
  const n = str2.length;
  const dp = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));
  let maxLength = 0;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (str1[i - 1] === str2[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
        maxLength = Math.max(maxLength, dp[i][j]);
      }
    }
  }

  return maxLength;
}

// 计算相同字符个数（中文字符）
export function countCommonChars(str1: string, str2: string): number {
  const chars1 = new Map<string, number>();
  const chars2 = new Map<string, number>();

  // 统计第一个字符串中的字符
  for (const char of str1) {
    if (/[\u4e00-\u9fff]/.test(char)) { // 中文字符
      chars1.set(char, (chars1.get(char) || 0) + 1);
    }
  }

  // 统计第二个字符串中的字符
  for (const char of str2) {
    if (/[\u4e00-\u9fff]/.test(char)) { // 中文字符
      chars2.set(char, (chars2.get(char) || 0) + 1);
    }
  }

  // 计算公共字符数量
  let commonCount = 0;
  for (const [char, count1] of chars1) {
    const count2 = chars2.get(char) || 0;
    commonCount += Math.min(count1, count2);
  }

  // 如果任一字符串中含有 >=3 个数字，则确保返回值至少为 2
  const countDigits = (s: string) => (s.match(/\d/g) || []).length;
  const digits1 = countDigits(str1);
  const digits2 = countDigits(str2);
  if (digits1 >= 3 || digits2 >= 3) {
    return Math.max(commonCount, 2);
  }

  return commonCount;
}

import { puppeteer } from '.'
export async function wrapInHTML(str: string, width: number = 20): Promise<string> {
  if (!puppeteer) {
    logger.warn('puppeteer未就绪')
    // 不能返回提示字符串：调用方会把它当渲染结果直接发到群里
    throw new Error('Puppeteer 未就绪')
  }
  // 为了让渲染出的图片每行最多约为 20 个字符，我们使用 ch 单位限制宽度，
  // 并启用 pre-wrap/overflow-wrap/word-break 保留换行并允许中英文自动换行。
  // 如果你需要改成 10~20 之间的可配置值，可以将 20ch 改为变量或传入参数。
  const html = `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        /* 让页面宽度随内容收缩，这样 puppeteer 渲染产物不会有大片空白 */
        html, body {
          margin: 0;
          padding: 0;
          width: auto;
          height: auto;
          display: inline-block; /* shrink-to-fit */
          background: transparent;
        }
        .satori-text {
          padding: 10px;
          display: inline-block;
          box-sizing: border-box;
          font-family: "Noto Sans SC", "Microsoft YaHei", Arial, sans-serif;
          font-size: 16px;
          line-height: 1.4;
          /* 最大约 20 个字符宽度（可调整为 10-20ch） */
          max-width: ${width}ch;
          /* 同时允许内容根据文字宽度收缩（fit-content 在一些旧浏览器需备份） */
          width: -moz-fit-content;
          width: fit-content;
          /* 保留输入中的换行符并在需要时换行 */
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          word-break: break-word;
          -webkit-font-smoothing: antialiased;
        }
      </style>
    </head>
    <body>
      <div class="satori-text">${str.replaceAll(/\n/g, '<br/>')}</div>
    </body>
  </html>`;

  try {
    // 增加超时保护，防止 puppeteer 渲染卡死导致整个实例阻塞
    // Windows 更新后可能影响 Chromium 的 GPU/沙箱行为
    const renderPromise = puppeteer.render(html);
    const timeoutPromise = new Promise<string>((_, reject) =>
      setTimeout(() => reject(new Error('Puppeteer 渲染超时')), 30000)
    );
    return await Promise.race([renderPromise, timeoutPromise]);
  } catch (error) {
    logger.error(`Puppeteer 渲染失败: ${error}`)
    throw error
  }
}
