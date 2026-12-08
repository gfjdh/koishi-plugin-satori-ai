// 屏蔽词检查前的文本规范化测试。在工作区根目录运行：
//   node -r esbuild-register external/satori-ai/scripts/test-censor-normalize.ts
import { stripPunctuationAndSpaces } from '../src/utils'

const assert = (cond: any, message: string) => {
  if (!cond) {
    console.error(`FAIL: ${message}`)
    process.exit(1)
  }
  console.log(`ok: ${message}`)
}

const same = (input: string, expected: string, label: string) => {
  const actual = stripPunctuationAndSpaces(input)
  assert(actual === expected, `${label}：${JSON.stringify(input)} -> ${JSON.stringify(actual)}`)
}

// 各种间隔写法都要还原成相邻的屏蔽词
same('敏 感', '敏感', '空格间隔')
same('敏-感', '敏感', '连字符间隔')
same('敏·感', '敏感', '间隔号间隔')
same('敏，感。', '敏感', '中文标点间隔')
same(`敏${String.fromCharCode(0x200b)}感`, '敏感', '零宽空格间隔')
same('敏\t感\n', '敏感', '制表符和换行')

// 正常内容：标点、符号、空白去掉，文字和数字保留
same('你好，世界！', '你好世界', '中文标点')
same('hello, world!', 'helloworld', '英文标点')
same('敏感词123', '敏感词123', '字母数字保留')
same('😀敏感😀', '敏感', 'emoji 作为间隔符去掉')

// 空值安全
same('', '', '空字符串')

console.log('\n全部通过')
process.exit(0)
