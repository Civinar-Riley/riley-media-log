// 前后端共享的类型与枚举

export const CATEGORIES = ['movie', 'series', 'anime', 'variety', 'novel', 'manga'] as const
export type Category = (typeof CATEGORIES)[number]

/** 自动补全数据源 / TMDB 检索类型（类别能力与补全接口共用） */
export type AutofillSource = 'tmdb' | 'bangumi'
export type AutofillKind = 'movie' | 'tv'
export type BgmType = 'book' | 'anime' | 'real'

export const CATEGORY_LABELS: Record<Category, string> = {
  movie: '电影',
  series: '剧集',
  anime: '动漫',
  variety: '综艺',
  novel: '小说',
  manga: '漫画',
}

/** 类别定义：存于 settings 表，任何部署者可自定义（默认六类只是初始值） */
export interface CategoryDef {
  /** 稳定标识，items.category 引用它；不含中文 */
  id: string
  /** 显示名，任意语言 */
  label: string
  /** 隐藏后不出现在页签/表单，已有条目与数据保留 */
  hidden?: boolean
  /** 该类别是否显示「完结状态」字段（如小说/漫画的连载状态） */
  finish?: boolean
  /** 该类别是否显示「作者」字段 */
  author?: boolean
  /** 该类别是否显示「导演」字段 */
  director?: boolean
  /** 该类别是否显示「主演」字段 */
  actor?: boolean
  /** 自动补全默认数据源；未配置时按默认类别或回退规则推导 */
  autofillSource?: AutofillSource
  /** TMDB 默认检索类型（source 为 tmdb 时使用） */
  tmdbKind?: AutofillKind
  /** Bangumi 条目类型（source 为 bangumi 时使用；none 表示不限） */
  bgmType?: BgmType | 'none'
  /** 进度单位，如 集 / 期 / 章 / 话 */
  progressUnit?: string
}

export const DEFAULT_CATEGORIES: CategoryDef[] = [
  { id: 'movie', label: '电影', director: true, actor: true, autofillSource: 'tmdb', tmdbKind: 'movie', progressUnit: '集' },
  { id: 'series', label: '剧集', director: true, actor: true, autofillSource: 'tmdb', tmdbKind: 'tv', progressUnit: '集' },
  { id: 'anime', label: '动漫', director: true, actor: true, autofillSource: 'bangumi', bgmType: 'anime', progressUnit: '集' },
  { id: 'variety', label: '综艺', director: true, actor: true, autofillSource: 'tmdb', tmdbKind: 'tv', progressUnit: '期' },
  { id: 'novel', label: '小说', finish: true, author: true, autofillSource: 'bangumi', bgmType: 'book', progressUnit: '章' },
  { id: 'manga', label: '漫画', finish: true, author: true, autofillSource: 'bangumi', bgmType: 'book', progressUnit: '话' },
]

export const STATUSES = ['want', 'watching', 'done', 'dropped'] as const
export type Status = (typeof STATUSES)[number]

export const STATUS_LABELS: Record<Status, string> = {
  want: '想看',
  watching: '在看',
  done: '看过',
  dropped: '弃了',
}

export const FINISH_STATUSES = ['finished', 'ongoing', 'ruined'] as const
export type FinishStatus = (typeof FINISH_STATUSES)[number]

export const FINISH_LABELS: Record<FinishStatus, string> = {
  finished: '完结',
  ongoing: '连载',
  ruined: '烂尾',
}

/** 观看渠道预设建议（输入框提示用，可自由填写） */
export const CHANNEL_SUGGESTIONS = [
  '影院', '腾讯视频', '爱奇艺', '优酷', '哔哩哔哩', '芒果TV', 'Netflix', 'Disney+', '网盘', '电视直播',
]

/** 类型标签预设（可自由扩展，管理页可改名合并） */
export const TAG_PRESETS = [
  '剧情', '喜剧', '爱情', '动作', '科幻', '奇幻', '悬疑', '惊悚', '恐怖', '犯罪',
  '冒险', '动画', '家庭', '战争', '历史', '古装', '武侠', '音乐', '歌舞', '传记',
  '运动', '美食', '纪录片', '真人秀', '脱口秀', '日常', '治愈', '热血', '校园', '职场',
]

/** 地区预设（用户要求中国大陆/中国香港/中国台湾命名） */
export const REGION_PRESETS = [
  '中国大陆', '中国香港', '中国台湾', '日本', '韩国', '美国', '英国', '法国',
  '德国', '意大利', '西班牙', '加拿大', '澳大利亚', '俄罗斯', '印度', '泰国', '其他',
]

export interface Item {
  id: number
  title: string
  category: string
  year: number | null
  season: number | null
  regions: string[]
  tags: string[]
  authors: string[]
  directors: string[]
  actors: string[]
  status: Status
  progress: string
  episode_count: number | null
  rating: number | null
  cover_url: string
  channel: string
  finish_status: FinishStatus | null
  notes: string
  review: string
  /** 作品简介 / 剧情梗概（来自 TMDB / Bangumi 或手动填写） */
  overview: string
  tmdb_id: string | null
  bgm_id: number | null
  /** 外部源评分（TMDB/Bangumi），与个人评分分开 */
  external_rating: number | null
  created_at: string
  updated_at: string
  /** 列表页附带：最近一次观看日期 */
  last_watched?: string | null
  /** 详情页附带 */
  viewings?: Viewing[]
  lists?: { id: number; name: string }[]
  activity?: Activity[]
}

/** 自动补全 */
export interface AutofillCandidate {
  externalId: string
  title: string
  year: number | null
  coverThumb: string | null
  overview: string
  rating: number | null
  /** TMDB 候选所属检索类型（Bangumi 候选不带） */
  kind?: AutofillKind
  /** 分季条目的季号 / 该季集数 / 该季开播年份（仅影视候选预览时附带） */
  seasonNumber?: number | null
  seasonEpisodeCount?: number | null
  seasonYear?: number | null
}

export interface AutofillFieldOption {
  key: string
  label: string
  /** 即将写入的新值摘要 */
  preview: string
  /** 仅覆盖项（filled）附带：条目当前已有值摘要，便于界面展示「旧值 → 新值」 */
  current?: string
}

export interface AutofillFieldOptions {
  available: AutofillFieldOption[]
  filled: AutofillFieldOption[]
  displayTitle: string
  externalRating: number | null
}

export interface AutofillApplyResult {
  applied: Record<string, { before: unknown; after: unknown }>
  skipped: string[]
  logId: number
}

export interface AutofillLog {
  id: number
  source: string
  external_id: string
  fields: Record<string, { before: unknown; after: unknown }>
  applied_at: string
  undone_at: string | null
}

/** 剧集其他季：可添加的季列表与库内收录情况 */
export interface SeriesSeasonOption {
  seasonNumber: number
  name: string
  /** 按当前条目命名风格生成的标题，如「某某 第2季」 */
  suggestedTitle: string
  year: number | null
  airDate: string | null
  episodeCount: number | null
  coverUrl: string | null
  /** 已开播（开播日期不晚于今天） */
  released: boolean
  existingItemId: number | null
  existingTitle: string | null
}

export interface SeriesSeasonsPlan {
  seriesTitle: string
  currentSeason: number | null
  /** 该类别每集的称呼：剧集为「集」，综艺为「期」 */
  progressUnit: string
  seasons: SeriesSeasonOption[]
}

export interface AddSeasonsResult {
  created: Item[]
  skipped: { seasonNumber: number; reason: string }[]
}

export interface Viewing {
  id: number
  item_id: number
  watched_on: string
  comment: string
  created_at: string
}

export interface Activity {
  id: number
  item_id: number | null
  action: string
  detail: string
  created_at: string
}

export interface ItemList {
  id: number
  name: string
  description: string
  created_at: string
  item_count?: number
}

export interface PagedItems {
  total: number
  page: number
  page_size: number
  items: Item[]
}

/** 多值字段的可选值与计数 */
export type FieldName = 'tags' | 'regions' | 'authors' | 'directors' | 'actors' | 'channel'
export type ValueCount = [string, number]

export interface Facets {
  categories: ValueCount[]
  tags: ValueCount[]
  regions: ValueCount[]
  authors: ValueCount[]
  directors: ValueCount[]
  actors: ValueCount[]
  channels: ValueCount[]
  year_min: number | null
  year_max: number | null
  /** 有年份的条目数（年份区间筛选的上限） */
  year_count: number
}

export interface Stats {
  kpi: {
    total: number
    done: number
    want: number
    watching: number
    dropped: number
    done_this_year: number
  }
  by_year: { year: string; viewings: number; items: number }[]
  by_category: { key: string; count: number }[]
  by_region: ValueCount[]
  by_tag: ValueCount[]
  by_author: ValueCount[]
  by_director: ValueCount[]
  by_actor: ValueCount[]
  by_rating: { rating: number; count: number }[]
  unrated: number
  want_by_month: { month: string; count: number; cumulative: number }[]
}

/** 通用筛选参数（前后端共用语义） */
export interface ItemFilters {
  q?: string
  category?: string[]
  status?: string[]
  year_min?: number
  year_max?: number
  regions?: string[]
  tags?: string[]
  authors?: string[]
  directors?: string[]
  actors?: string[]
  tag_mode?: 'any' | 'all'
  region_mode?: 'any' | 'all'
  author_mode?: 'any' | 'all'
  director_mode?: 'any' | 'all'
  actor_mode?: 'any' | 'all'
  rating_min?: number
  rating_max?: number
  has_cover?: boolean
  has_review?: boolean
  channel?: string
  finish_status?: string[]
  list_id?: number
  watched_from?: string
  watched_to?: string
  sort?: 'created_at' | 'updated_at' | 'title' | 'year' | 'rating' | 'watched'
  order?: 'asc' | 'desc'
}
