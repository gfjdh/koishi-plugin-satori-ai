import { Context, Schema, Service } from 'koishi'
export const usage = `使用说明见插件主页`;

//用户数据模型
export interface User {
  id?: number
  userid: string
  usersname: string
  p: number
  favorability: number
  userlevel: number
  usage: number
  location: string
  lastChatTime?: number
  /** 当日识图次数，用于识图模型的每日限额 */
  visionUsage?: number
  /** 识图次数对应的本地日期键（YYYYMMDD），跨天时重置 */
  visionLastTime?: number
  items?: Record<string, ItemInfo>;
}

// 道具数据模型
export interface ItemInfo {
  id: string;
  count: number;
  price?: number;
  description?: string;
  favorability?: number;
  metadata?: Record<string, any>
}

// 请求体
export interface Payload {
  model: string
  messages: Sat.Msg[]
  max_tokens?: number
  temperature: number
  top_p?: number
  frequency_penalty?: number
  presence_penalty?: number
  reasoning_effort?: "low" | "medium" | "high" | "max"
  thinking?: {
    type: string
  }
}

//好感度调整
export type FavorabilityAdjustment =
  | number
  | { absolute: number }

//好感度配置
export interface FavorabilityConfig {
  enable_favorability: boolean
  max_favorability_perday: number
  dataDir: string
  input_censor_favorability: boolean
  value_of_input_favorability: number
  output_censor_favorability: boolean
  value_of_output_favorability: number
  enable_auxiliary_LLM: boolean
  offset_of_fafavorability: number
  prompt_0: string
  favorability_div_1: number
  prompt_1: string
  favorability_div_2: number
  prompt_2: string
  favorability_div_3: number
  prompt_3: string
  favorability_div_4: number
  prompt_4: string
  prompt_5: string
}
//好感度等级
export type FavorabilityLevel = '厌恶' | '陌生' | '朋友' | '暧昧' | '恋人' | '夫妻' | '母子'

//记忆配置
export interface MemoryEntry {
  role: string
  content: string
}
export interface ChannelMemory {
  dialogues: MemoryEntry[]
  /** 最后一次真实用户对话的时间戳。主动消息不刷新它，TTL 以它为准 */
  lastActivityAt: number
}
export interface MemoryConfig {
  dataDir: string
  bracket_filter: boolean
  memory_filter: string
  message_max_length: number
  /** 短期记忆空闲多久后清空（分钟），0 表示关闭 */
  short_term_ttl_minutes: number
  memory_block_words: string[]
  enable_self_memory: boolean
  personal_memory: boolean
  channel_dialogues: boolean
  channel_dialogues_max_length: number
  common_topN: number
  dailogues_topN: number
  enhanceReasoningProtection: boolean
}

// 中间件配置
export interface MiddlewareConfig {
  private: boolean
  nick_name: boolean
  nick_name_list: string[]
  nick_name_block_words: string[]
  random_min_tokens: number
  randnum: number
  max_tokens: number
  enable_warning: boolean
  warning_group: string
}

// API配置
export interface APIConfig {
  baseURL: string
  keys: string[]
  appointModel: string
  not_reasoner_LLM_URL: string
  not_reasoner_LLM: string
  not_reasoner_LLM_key: string[]
  use_not_reasoner_LLM_length: number
  auxiliary_LLM_URL: string
  auxiliary_LLM: string
  auxiliary_LLM_key: string[]
  vision_LLM_URL: string
  vision_LLM: string
  vision_LLM_key: string[]
  temperature: number
  frequency_penalty: number
  presence_penalty: number
  maxRetryTimes?: number
  retry_delay_time?: number
  reasoning_effort?: "low" | "medium" | "high" | "max"
  reasoning_content?: boolean
  max_output_tokens: number
}
// API响应
export interface APIError extends Error {
  response?: {
    status: number
    data: {
      error?: {
        code: string
        message: string
      }
    }
  }
}

//固定对话结构
export interface FixedDialogue {
  triggers: string[]
  favorabilityRange?: [number, number]
  probability: number
  timeRange?: [string, string]
  response: string
  favorability?: number
}


export class Sat extends Service {
  static inject = {
    required: ['console', 'database'],
    optional: ['censor','puppeteer']
  }
  constructor(ctx: Context, config: Sat.Config) {
    super(ctx, 'sat', true)
  }
}


export namespace Sat {
  /** 多模态消息内容：纯文本，或 OpenAI 兼容的文本 + 图片块数组 */
  export type MsgContentPart =
    | { type: 'text', text: string }
    | { type: 'image_url', image_url: { url: string } }

  export interface Msg {
    role: string
    content: string | MsgContentPart[]
  }

  export interface Config {
    baseURL: string
    key: string[]
    appointModel: string
    enhanceReasoningProtection: boolean
    not_reasoner_LLM_URL: string
    not_reasoner_LLM: string
    not_reasoner_LLM_key: string[]
    use_not_reasoner_LLM_length: number
    auxiliary_LLM_URL: string
    auxiliary_LLM: string
    auxiliary_LLM_key: string[]
    vision_LLM_URL: string
    vision_LLM: string
    vision_LLM_key: string[]
    vision_focus_characters: string
    prompt: string
    reasoner_prompt: string

    no_system_prompt: boolean
    max_tokens: number
    max_output_tokens: number
    message_max_length: number
    short_term_ttl_minutes: number
    short_term_sweep_minutes: number
    temperature: number
    frequency_penalty: number
    presence_penalty: number
    log_system_prompt: boolean
    log_reasoning_content: boolean
    log_ask_response: boolean
    authority: number

    alias: string[]
    dataDir: string
    enable_self_memory: boolean
    bracket_filter: boolean
    memory_filter: string
    memory_block_words: string[]
    personal_memory: boolean
    channel_dialogues: boolean
    channel_dialogues_max_length: number
    common_topN: number
    dailogues_topN: number
    enable_fixed_dialogues: boolean
    enable_schedule: boolean
    schedule_inject_below_entries: number

    // 分层记忆
    enable_layered_memory: boolean
    enable_group_memory: boolean
    /** 群日报的报纸刊名 */
    report_masthead: string
    memory_timezone_offset: number
    memory_day_boundary_hour: number
    topic_switch_check: boolean
    summary_heartbeat_minutes: number
    summary_dry_run: boolean
    summary_max_scopes_per_tick: number
    summary_max_calls_per_tick: number
    summary_concurrency: number
    memory_active_window_days: number
    memory_retention_days: number
    memory_recall_topN: number
    dialogue_stats_enabled: boolean
    profile_enabled: boolean
    profile_max_entries: number
    profile_context_entries: number
    profile_update_window_days: number
    group_profile_context_chars: number
    group_profile_category_shares: Record<string, number>

    enable_reasoner_like: boolean
    max_usage: number[]
    max_vision_usage: number[]
    private: boolean
    nick_name: boolean
    nick_name_list: string[]
    nick_name_block_words: string[]
    reasoner_filter: boolean
    reasoner_filter_word: string
    remove_words: string
    duplicateDialogueCheck: boolean
    enable_online_user_check: boolean
    random_min_tokens: number
    enable_random_without_favorability: boolean
    randnum: number
    enable_cold_rescue: boolean
    sentences_divide: boolean
    min_sentences_length: number
    max_sentences_length: number
    time_interval: number
    max_parallel_count: number
    reply_pointing: boolean

    // 主动消息（仅私聊）
    enable_proactive: boolean
    proactive_min_idle_minutes: number
    proactive_max_idle_minutes: number
    proactive_quiet_start_hour: number
    proactive_quiet_end_hour: number
    proactive_max_idle_hours: number
    proactive_min_favorability: number

    enable_mood: boolean
    max_mood: number
    value_of_input_mood: number
    value_of_output_mood: number
    visible_mood: boolean
    mood_div_1: number
    mood_prompt_0: string
    mood_div_2: number
    mood_prompt_1: string
    mood_prompt_2: string
    enable_pocket_money: boolean
    min_pocket_money: number
    max_pocket_money: number
    pocket_money_cost: number

    enable_silence: boolean

    enable_weather_perception: boolean
    Location_search_API_URL: string
    location_param_name: string
    weather_api_key: string
    weather_param_name: string
    weather_api_URL: string
    weather_cd_time: number
    weather_jwt_private_key_pem?: string
    weather_jwt_kid?: string
    weather_jwt_sub?: string
    weather_jwt_exp_seconds?: number

    enable_favorability: boolean
    max_favorability_perday: number
    input_censor_favorability: boolean
    value_of_input_favorability: number
    output_censor_favorability: boolean
    value_of_output_favorability: number
    enable_auxiliary_LLM: boolean
    offset_of_fafavorability: number
    visible_favorability: boolean
    enable_user_portrait: boolean
    prompt_0: string
    favorability_div_1: number
    prompt_1: string
    favorability_div_2: number
    prompt_2: string
    favorability_div_3: number
    prompt_3: string
    favorability_div_4: number
    prompt_4: string
    prompt_5: string
    enable_warning: boolean
    warning_group: string
    warning_admin_id: string

    maxRetryTimes: number
    retry_delay_time: number
    reasoning_effort: "low" | "medium" | "high" | "max"

    Broadcast_block_channel: string[]
    waiting_time: number

    enable_game: boolean
    enable_galgame: boolean; // 是否启用 galgame 模块

    game_block_channel: string[]
    enable_fencing: boolean
    enable_OneTouch: boolean
    cd_for_OneTouch: number
    enable_emoji: boolean
    emoji_probability: number
  }

  export const Config: Schema<Config> = Schema.intersect([
    Schema.object({
      baseURL: Schema.string().default('https://api.deepseek.com').description('深度思考模型请求地址'),
      key: Schema.union([
        Schema.array(String).role('secret'),
        Schema.transform(String, value => [value]),
      ]).default([]).role('secret').description('深度思考模型api_key'),
      appointModel: Schema.string().default('deepseek-reasoner').description('深度思考模型'),
      enhanceReasoningProtection: Schema.boolean().default(true).description('是否增强思维链保护（开启后会强制输出内容带有限制标签，极大防止思维链溢出问题）'),
      not_reasoner_LLM_URL: Schema.string().default('https://api.deepseek.com').description('非深度思考模型请求地址'),
      not_reasoner_LLM: Schema.string().default('deepseek-chat').description('非深度思考模型(用于节省成本'),
      not_reasoner_LLM_key: Schema.union([
        Schema.array(String).role('secret'),
        Schema.transform(String, value => [value]),
      ]).default([]).role('secret').description('非深度思考模型api_key'),
      use_not_reasoner_LLM_length: Schema.number().default(8).description('触发使用非深度思考模型的字数（输入少于此字数时）,如果你希望始终使用非深度思考模型进行对话，请将此值设置成一个较大的值,反之亦然'),
      enable_reasoner_like: Schema.boolean().default(true).description('是否启用非深度思考模型模仿思维链（可以在节省成本的同时提高效果，但是模型经常不按规定格式输出，所以不推荐开启）'),
      auxiliary_LLM_URL: Schema.string().default('https://api.deepseek.com').description('辅助模型请求地址'),
      auxiliary_LLM: Schema.string().default('deepseek-chat').description('辅助模型(用于好感度调整等功能，如不需要可不填，建议使用低成本模型'),
      auxiliary_LLM_key: Schema.union([
        Schema.array(String).role('secret'),
        Schema.transform(String, value => [value]),
      ]).default([]).role('secret').description('辅助模型api_key'),
      vision_LLM_URL: Schema.string().default('').description('识图模型请求地址（三项都填写才启用；留空则图片直接交给主模型）'),
      vision_LLM: Schema.string().default('').description('识图模型名称（留空则不启用识图）'),
      vision_LLM_key: Schema.union([
        Schema.array(String).role('secret'),
        Schema.transform(String, value => [value]),
      ]).default([]).role('secret').description('识图模型api_key（留空则不启用识图）'),
      vision_focus_characters: Schema.string().role('textarea').default('').description('识图重点角色特征：填写希望识图模型重点辨认的角色及其外观特征（如「博丽灵梦：红白巫女服、红色蝴蝶结」），每行一个；内容会注入识图提示词作为判断参考，留空则不注入'),
      prompt: Schema.string().role('textarea').description('人格设定'),
      reasoner_prompt: Schema.string().role('textarea').description('思考提示词（对于非深度思考模型模仿思维链时生效）')
      .default('你在思考时应当逐步分析以下内容：1.当前对话的禁止事项；2.是否与群聊中其他人的发言有关联；3.是否与当前用户之前说的话有关联；4.对话的具体要求；5.用户的意图如何；6.最终的发言的主要内容。'),
    }).description('基础设置'),

    Schema.object({
      alias: Schema.array(String).default(['ai']).description('触发命令;别名'),
      authority: Schema.number().role('slider').min(0).max(5).step(1).description('允许使用的最低权限').default(1),
      no_system_prompt: Schema.boolean().default(false).description('是否将系统提示的system替换为user（用于具有思维链的模型）'),
      max_tokens: Schema.number().description('最大请求长度（字符数）').default(100),
      max_output_tokens: Schema.number().description('最大返回长度(不含思维链)（token数）').default(4096),
      message_max_length: Schema.number().description('最大频道上下文长度（条数）').default(10),
      temperature: Schema.number().role('slider').min(0).max(2).step(0.01).default(0.5).description('温度'),
      frequency_penalty: Schema.number().default(0.0).description('频率惩罚'),
      presence_penalty: Schema.number().default(0.0).description('存在惩罚'),
      reasoning_effort: Schema.union([
        Schema.const('low').description('低'),
        Schema.const('medium').description('中'),
        Schema.const('high').description('高'),
        Schema.const('max').description('最高'),
      ]).default('low').description('思考强度（reasoning_effort），仅在启用思考模式时生效，越高思考越充分但越慢'),
      maxRetryTimes: Schema.number().default(10).description('报错后最大重试次数'),
      retry_delay_time: Schema.number().default(5000).description('每次重试延迟时间'),
      max_parallel_count: Schema.number().default(2).description('频道最大并行请求数'),
      log_system_prompt: Schema.boolean().default(false).description('是否在日志中输出系统提示'),
      log_reasoning_content: Schema.boolean().default(true).description('是否在日志中输出思维链'),
      log_ask_response: Schema.boolean().default(true).description('是否在日志中输出问答')
    }).description('请求设置'),

    Schema.object({
      enable_self_memory: Schema.boolean().default(true).description('是否启用模型自发言记忆（仅短期）'),
      personal_memory: Schema.boolean().default(true).description('是否启用按人记忆（否则将群内所有人视为同一个用户）'),
      channel_dialogues: Schema.boolean().default(true).description('是否获取群聊内最近对话（包括不对bot说的）'),
      channel_dialogues_max_length: Schema.number().default(20).description('群聊内最近对话最大长度(条数)'),
      short_term_ttl_minutes: Schema.number().min(0).default(60).description('短期记忆空闲多少分钟后自动清空（0 = 关闭）。只清用户与 bot 的对话记忆，群聊环境不受影响'),
      short_term_sweep_minutes: Schema.number().min(1).default(5).description('短期记忆清理的扫描间隔（分钟）'),
      bracket_filter: Schema.boolean().default(false).description('是否启用括号过滤，开启后在写入短期记忆时会过滤掉括号内的内容，用于缓解复读问题'),
      memory_filter: Schema.string().role('textarea').default('示例1-示例2').description('短期记忆过滤词，使用“-”分隔，含有过滤词的那一句不会被记忆，用于缓解复读问题'),
      dataDir: Schema.string().default("./data/satori_ai").description('聊天记录保存位置（长期记忆）'),
      memory_block_words: Schema.array(String).default(['好感']).description('记忆屏蔽词'),
      common_topN: Schema.number().default(5).description('群常识、常识记忆检索最大匹配数'),
      dailogues_topN: Schema.number().default(5).description('对话记忆检索最大匹配数'),
      enable_fixed_dialogues: Schema.boolean().default(false).description('是否启用固定对话（在dataDir中的fixed_dialogues.json修改）'),
      enable_schedule: Schema.boolean().default(false).description('是否启用预设日程：按时间段注入「她现在正在做什么」的锚点（内容在 dataDir 的 schedule.json 修改）'),
      schedule_inject_below_entries: Schema.number().min(0).default(10).description('短期记忆中少于多少条时注入日程（10 条约等于 5 轮对话）；心情差时不注入'),
    }).description('记忆设置'),

    Schema.object({
      enable_layered_memory: Schema.boolean().default(true).description('是否启用分层长期记忆（话题→日→周→月→季→年的自动归档）。关闭后仅保留短期记忆与常识库'),
      enable_group_memory: Schema.boolean().default(false).description('是否启用群聊记忆：按群建立独立的时间块金字塔与群画像，与按人记忆并存。只记录机器人回过话的群'),
      report_masthead: Schema.string().default('心眼报').description('群日报的报纸刊名，印在报头'),
      memory_timezone_offset: Schema.number().default(8).description('分层记忆使用的时区偏移（小时），用于计算日界线'),
      memory_day_boundary_hour: Schema.number().min(0).max(23).step(1).default(4).description('日界线小时，默认凌晨 4 点'),
      topic_switch_check: Schema.boolean().default(true).description('是否用辅助模型判断话题切换'),
      summary_heartbeat_minutes: Schema.number().default(10).description('后台汇总心跳间隔（分钟）'),
      summary_max_scopes_per_tick: Schema.number().default(30).description('每次心跳最多处理的用户/群数量'),
      summary_max_calls_per_tick: Schema.number().default(8).description('每个用户/群每次心跳最多发起的辅助模型调用数（归档与分层汇总各占一半预算；历史积压时调大可加快补齐）'),
      summary_concurrency: Schema.number().default(10).description('同时处理的用户/群数量。单个用户/群内部仍串行以保证归档顺序；不同用户/群之间可并发，调大能明显加快历史积压补齐'),
      memory_active_window_days: Schema.number().default(7).description('只对最近多少天内活跃过的用户/群做汇总'),
      memory_retention_days: Schema.number().min(0).default(0).description('原始对话保留天数；0 = 永久保留（默认），正数则按天数清理'),
      memory_recall_topN: Schema.number().default(5).description('关键词召回的历史记忆条数'),
      dialogue_stats_enabled: Schema.boolean().default(true).description('是否注入近期对话时间与频率统计（最近一天/一周/一月及距上次对话的时间）'),
      summary_dry_run: Schema.boolean().default(false).description('调试用：只记录将要执行的汇总，不调用模型、不写库'),
      profile_enabled: Schema.boolean().default(true).description('是否启用增量用户画像（由日总结驱动更新）'),
      profile_max_entries: Schema.number().default(100).description('用户画像最多保留的条目数'),
      profile_context_entries: Schema.number().default(100).description('每次注入系统提示的画像条目数上限（按重要度/更新时间取前 N 条）'),
      profile_update_window_days: Schema.number().default(7).description('画像只由最近 N 天内结束的日总结更新，避免历史回填阶段反复调用模型（0 为不限制）'),
      group_profile_context_chars: Schema.number().min(0).default(6000).description('群画像注入系统提示的字数预算；0 表示沿用画像条目数上限'),
      group_profile_category_shares: Schema.object({
        member: Schema.number().min(0).default(40),
        topic: Schema.number().min(0).default(30),
        relationship: Schema.number().min(0).default(10),
        identity: Schema.number().min(0).default(5),
        requirement: Schema.number().min(0).default(5),
        fact: Schema.number().min(0).default(10),
      }).description('群画像各类别占注入预算的百分比；某类没用完的预算按 member→topic→其他 的顺序回补'),
    }).description('分层记忆设置'),

    Schema.object({
      max_usage: Schema.tuple([Number, Number, Number, Number, Number]).default([40, 240, 3000, 9999, 0]).description('每日最大使用次数(对应用户level0~level4)(0为不限制)'),
      max_vision_usage: Schema.tuple([Number, Number, Number, Number, Number]).default([30, 30, 30, 30, 30]).description('每日最大识图次数(对应用户level0~level4)(0为不限制)；超过后不再识图，但文字消息照常回复。通行证用户同样受限'),
      private: Schema.boolean().default(false).description('开启后私聊AI可触发对话, 不需要使用指令'),
      nick_name: Schema.boolean().default(true).description('是否使用昵称触发对话（发言中含有昵称时）（把qq号加入昵称可以被at和戳一戳触发）'),
      nick_name_list: Schema.array(String).default(['昵称1']).description('昵称列表'),
      nick_name_block_words: Schema.array(String).default(['屏蔽词1']).description('昵称屏蔽词(含有屏蔽词的消息不会触发昵称对话)'),
      reasoner_filter: Schema.boolean().default(true).description('是否启用返回内容过滤,开启后在对话时会过滤掉在括号内且含有过滤词的那一句,用于缓解思维链溢出问题'),
      reasoner_filter_word: Schema.string().role('textarea').default('系统-提示-用户-设定-回复')
      .description('返回内容过滤词，使用“-”分隔，在括号内且含有过滤词的那一句会被过滤，用于缓解思维链溢出问题'),
      remove_words: Schema.string().role('textarea').default('')
      .description('八股词汇滚呐：AI 返回内容中会被直接删除的词汇，使用“-”分隔。与“返回内容过滤词”不同，这里只删除词本身，不会删除整句，且在回复处理时最先执行'),
      duplicateDialogueCheck: Schema.boolean().default(true).description('是否检查重复对话'),
      enable_online_user_check: Schema.boolean().default(true).description('在未回答而再次提问时是否提示用户有未完成的对话'),
      random_min_tokens: Schema.number().default(20).description('随机触发对话的最小长度'),
      enable_random_without_favorability: Schema.boolean().default(true).description('是否启用随机触发对话无视高好感度（即使用户好感度很高也会最多视为朋友）'),
      randnum: Schema.number().role('slider').min(0).max(1).step(0.01).default(0).description('在群聊中随机触发对话的概率，如需关闭可设置为 0'),
      enable_cold_rescue: Schema.boolean().default(false).description('冷场救场：群内十分钟没人说话后有人开口、且一分钟内无人回复时，由 bot 接一句（这条消息已触发随机回复时不救场）'),
      sentences_divide: Schema.boolean().default(true).description('是否分句发送'),
      min_sentences_length: Schema.number().default(10).description('每个分句的最小长度'),
      max_sentences_length: Schema.number().default(20).description('每个分句的最大长度'),
      time_interval: Schema.number().default(1000).description('每句话的时间间隔'),
      reply_pointing: Schema.boolean().default(true).description('是否在与多人同时对话时显示回复指向'),
      enable_emoji: Schema.boolean().default(false).description('是否启用表情包功能（表情包文件按类命名分成文件夹放在数据路径下的emojis文件夹，最好是gif）'),
      emoji_probability: Schema.number().role('slider').min(0).max(1).step(0.01).default(0.1).description('在对话中发送表情包的概率'),
    }).description('对话设置'),

    Schema.object({
      enable_proactive: Schema.boolean().default(false).description('是否启用主动消息（仅在私聊中生效：用户沉默一段时间后由机器人主动开口）'),
      proactive_min_idle_minutes: Schema.number().default(60).description('主动消息的最小沉默时长（分钟）'),
      proactive_max_idle_minutes: Schema.number().default(120).description('主动消息的最大沉默时长（分钟），实际等待时间在此区间内随机'),
      proactive_quiet_start_hour: Schema.number().min(0).max(23).step(1).default(23).description('安静时段开始小时（该时段内不发送主动消息）'),
      proactive_quiet_end_hour: Schema.number().min(0).max(23).step(1).default(8).description('安静时段结束小时（跨零点时按夜间处理）'),
      proactive_max_idle_hours: Schema.number().default(24).description('沉默超过多少小时后不再主动（用户再次发言会重新计时）'),
      proactive_min_favorability: Schema.number().default(1000).description('主动消息所需的最低好感度（低于该值的用户不会收到私信主动消息，默认 0 表示不设门槛）'),
    }).description('主动消息设置（仅私聊）'),

    Schema.object({
      enable_weather_perception: Schema.boolean().default(false).description('是否开启天气感知（JWT 配置可选，若同时配置私钥/kid/sub 则优先使用 JWT）'),
      Location_search_API_URL: Schema.string().default('https://api.example.com/location/search.json?').description('位置搜索API地址（请至少填写到“?”）'),
      location_param_name: Schema.string().default('location').description('位置参数名称'),
      weather_api_URL: Schema.string().default('https://api.example.com/weather/now.json?').description('天气API地址（请至少填写到“?”）'),
      weather_param_name: Schema.string().default('location').description('天气位置参数名称'),
      weather_api_key: Schema.string().role('secret').default('').description('天气API Key'),
      weather_cd_time: Schema.number().default(60).description('天气更新请求的最小间隔（分钟）（在对话时检查更新）'),
      // JWT 配置（可选，若同时配置私钥/kid/sub 则优先使用 JWT）
      weather_jwt_private_key_pem: Schema.string().role('secret').default('').description('Ed25519 私钥 PEM（包含 -----BEGIN PRIVATE KEY----- 和 -----END PRIVATE KEY-----）'),
      weather_jwt_kid: Schema.string().default('').description('JWT 凭据 ID (kid)，来自控制台凭据页面'),
      weather_jwt_sub: Schema.string().default('').description('JWT 的 sub（项目 ID）'),
      weather_jwt_exp_seconds: Schema.number().default(300).description('JWT 有效期（秒），最大 86400（24 小时）'),
  }).description('天气感知设置'),

    Schema.object({
      enable_favorability: Schema.boolean().default(false).description('是否开启好感度系统(每次对话默认+1好感度)'),
      max_favorability_perday: Schema.number().default(100).description('每日有效(引发好感度增长)对话次数上限'),
      input_censor_favorability: Schema.boolean().default(false).description('是否开启好感度审查(通过输入屏蔽词扣除好感)'),
      value_of_input_favorability: Schema.number().default(15).description('输入触发输入屏蔽词每次扣除的好感度'),
      output_censor_favorability: Schema.boolean().default(false).description('通过输出屏蔽词扣除好感,在dataDir中的output_censor.txt修改)'),
      value_of_output_favorability: Schema.number().default(15).description('输出触发输出屏蔽词每次扣除的好感度'),
      enable_auxiliary_LLM: Schema.boolean().default(false).description('是否使用辅助大模型判断好感度增减(量与输入屏蔽词每次扣除的好感度相关,不稳定，慎用)'),
      offset_of_fafavorability: Schema.number().default(3.5).description('辅助大模型好感度偏移量(越大越容易扣好感度)'),
      visible_favorability: Schema.boolean().default(true).description('是否开启好感度升降显示'),
      enable_user_portrait: Schema.boolean().default(true).description('旧画像开关：与“分层记忆设置”的 profile_enabled 同时开启才生效'),
      prompt_0: Schema.string().role('textarea').description('厌恶好感补充设定'),
      favorability_div_1: Schema.number().default(15).description('厌恶-陌生分界线'),
      prompt_1: Schema.string().role('textarea').description('陌生好感补充设定'),
      favorability_div_2: Schema.number().default(150).description('陌生-朋友分界线'),
      prompt_2: Schema.string().role('textarea').description('朋友好感补充设定'),
      favorability_div_3: Schema.number().default(500).description('朋友-思慕分界线'),
      prompt_3: Schema.string().role('textarea').description('思慕好感补充设定'),
      favorability_div_4: Schema.number().default(1000).description('思慕-恋慕分界线'),
      prompt_4: Schema.string().role('textarea').description('恋慕好感补充设定'),
      prompt_5: Schema.string().role('textarea').default('一般此配置项无效').description('夫妻好感补充设定'),
      enable_warning: Schema.boolean().default(false).description('是否开启打小报告（当有人好感度下降时会在主群里打小报告）'),
      warning_group: Schema.string().default('').description('打小报告的群号'),
      warning_admin_id: Schema.string().default('').description('打小报告艾特的管理员id'),
    }).description('好感度设置'),

    Schema.object({
      enable_mood: Schema.boolean().default(false).description('是否开启心情系统（通过屏蔽词降低心情，正常聊天心情+1，每天重置为mood_div_1 + value_of_output_mood）'),
      max_mood: Schema.number().default(10).description('心情上限'),
      value_of_input_mood: Schema.number().default(10).description('输入触发屏蔽词每次扣除的心情'),
      value_of_output_mood: Schema.number().default(5).description('输出触发屏蔽词每次扣除的心情,若当时心情大于0,此次不扣好感度,会根据好感度等级调整数值'),
      visible_mood: Schema.boolean().default(false).description('是否开启心情状态显示'),
      mood_prompt_2: Schema.string().role('textarea').default('你现在的心情十分愉悦').description('心情达到最高补充设定'),
      mood_div_1: Schema.number().default(-1).description('心情正常-烦躁分界线'),
      mood_prompt_0: Schema.string().role('textarea').default('你现在的心情是：有点烦躁').description('烦躁心情补充设定'),
      mood_div_2: Schema.number().default(-15).description('烦躁-生气分界线'),
      mood_prompt_1: Schema.string().role('textarea').default('你现在的心情是：非常生气').description('生气心情补充设定'),
      enable_pocket_money: Schema.boolean().default(false).description('开启要零花钱指令（通过消耗心情换随机数量p点）'),
      min_pocket_money: Schema.number().default(100).description('随机p点最小值'),
      max_pocket_money: Schema.number().default(400).description('随机p点最大值'),
      pocket_money_cost: Schema.number().default(2).description('消耗心情换p点的心情值'),
    }).description('好感度拓展：心情设置（需要开启好感度模块才能生效）'),

    Schema.object({
      enable_silence: Schema.boolean().default(false).description('主动静默：允许模型在被冒犯/生气时用 [沉默N] 触发词宣告暂时不再回复该用户，触发时机与时长都由模型自己判断'),
    }).description('主动静默 / 冷却宣告'),

    Schema.object({
      enable_galgame: Schema.boolean().default(true).description('是否启用 galgame 模块'),
    }).description('galgame 设置，详细功能请开启后进行默认事件体验'),

    Schema.object({
      Broadcast_block_channel: Schema.array(String).description('不提供广播的频道id'),
      waiting_time: Schema.number().default(1440).description('广播在缓存中等待的最大时间（分钟）（超过时间后没有触发会不再推送）'),
    }).description('广播设置（发出后在每个生效群收到首条消息时会推送）'),

    Schema.object({
      enable_game: Schema.boolean().default(false).description('是否开启游戏模块'),
      game_block_channel: Schema.array(String).description('不提供游戏的频道id'),
      enable_OneTouch: Schema.boolean().default(false).description('是否开启一碰一游戏（需要puppeteer支持）'),
      cd_for_OneTouch: Schema.number().default(600).description('每人一碰一游戏cd时间（秒）'),
      enable_fencing: Schema.boolean().default(false).description('是否开启击剑游戏(无效，开发中)'),
    }).description('拓展模块-游戏设置'),
  ])
}
