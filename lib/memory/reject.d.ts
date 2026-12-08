/** 内容审核拒绝：同一段文本再发一次没有意义，只能跳过或脱敏后重试 */
export declare function isRejectedContent(message?: string): boolean;
/**
 * 模型拒答：HTTP 成功、但返回一句拒绝作答而不是结果。
 * 常见于输入触发模型自身的安全策略；原样重发同样无意义，应走脱敏重试或跳过，
 * 不能当成普通的解析失败反复重试。
 */
export declare function isRefusalContent(message?: string): boolean;
