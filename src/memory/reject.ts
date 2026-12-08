// src/memory/reject.ts
// 模型侧内容审核拒绝的识别。归档链路（summarizer）和画像链路（profile）
// 都要用，单独放一个模块，避免 profile 反向引用 summarizer 造成循环依赖。

/** 内容审核拒绝：同一段文本再发一次没有意义，只能跳过或脱敏后重试 */
export function isRejectedContent(message?: string): boolean {
  if (!message) return false
  return /data_inspection_failed|inappropriate content|内容审核|违规/i.test(message)
}

/**
 * 模型拒答：HTTP 成功、但返回一句拒绝作答而不是结果。
 * 常见于输入触发模型自身的安全策略；原样重发同样无意义，应走脱敏重试或跳过，
 * 不能当成普通的解析失败反复重试。
 */
export function isRefusalContent(message?: string): boolean {
  if (!message) return false
  // 只匹配短句式的拒答，避免把正常总结里提到的“无法回答”误判
  const text = message.trim()
  if (text.length > 200) return false
  return /(无法|不能|不便)(回答|协助|提供)|抱歉.{0,12}(无法|不能)|sorry.{0,20}(can't|cannot|can’t)|i (can't|cannot|won't)/i.test(text)
}