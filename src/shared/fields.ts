// 条目固定字段注册表：集中描述字段标签、存储形态与各功能开关。
// 新增固定字段时先在这里补一条，再让路由/筛选/统计等派生，减少多处漏改；
// 真正新增字段仍需要数据库迁移、校验 schema、前端表单/详情和导入导出同步更新。

export interface ItemFieldDef {
  key: string
  label: string
  /** 数组字段：库里存 JSON 文本，读写时需 JSON.parse/stringify */
  array?: boolean
  /** 可作为自动补全候选字段 */
  autofill?: boolean
  /** 支持字段取值统计与改名合并（/api/fields/values 与 /rename） */
  values?: boolean
  /** 作为多选筛选维度，值为 ItemFilters 里的 any/all 模式参数名 */
  filterMode?: string
  /** facets 接口返回对象里的键名（如 channel → channels） */
  facetKey?: string
  /** /api/stats 里对应的 TOP 榜字段名 */
  statsKey?: string
}

export const ITEM_FIELDS: readonly ItemFieldDef[] = [
  { key: 'title', label: '标题', autofill: true },
  { key: 'category', label: '类别' },
  { key: 'year', label: '年份', autofill: true },
  { key: 'season', label: '季号' },
  {
    key: 'regions',
    label: '地区',
    array: true,
    autofill: true,
    values: true,
    filterMode: 'region_mode',
    facetKey: 'regions',
    statsKey: 'by_region',
  },
  {
    key: 'tags',
    label: '类型标签',
    array: true,
    autofill: true,
    values: true,
    filterMode: 'tag_mode',
    facetKey: 'tags',
    statsKey: 'by_tag',
  },
  {
    key: 'authors',
    label: '作者',
    array: true,
    autofill: true,
    values: true,
    filterMode: 'author_mode',
    facetKey: 'authors',
    statsKey: 'by_author',
  },
  {
    key: 'directors',
    label: '导演',
    array: true,
    autofill: true,
    values: true,
    filterMode: 'director_mode',
    facetKey: 'directors',
    statsKey: 'by_director',
  },
  {
    key: 'actors',
    label: '主演',
    array: true,
    autofill: true,
    values: true,
    filterMode: 'actor_mode',
    facetKey: 'actors',
    statsKey: 'by_actor',
  },
  { key: 'status', label: '状态' },
  { key: 'progress', label: '进度' },
  { key: 'episode_count', label: '总集数', autofill: true },
  { key: 'rating', label: '评分' },
  { key: 'cover_url', label: '封面', autofill: true },
  { key: 'channel', label: '观看渠道', values: true, facetKey: 'channels' },
  { key: 'finish_status', label: '完结状态' },
  { key: 'notes', label: '备注' },
  { key: 'review', label: '观后感' },
  { key: 'overview', label: '简介', autofill: true },
  { key: 'tmdb_id', label: 'TMDB ID' },
  { key: 'external_rating', label: '外部评分', autofill: true },
  { key: 'bgm_id', label: 'Bangumi ID' },
]

export const ITEM_FIELD_LABELS: Record<string, string> = Object.fromEntries(
  ITEM_FIELDS.map((f) => [f.key, f.label])
)

export const ARRAY_FIELDS: ReadonlySet<string> = new Set(
  ITEM_FIELDS.filter((f) => f.array).map((f) => f.key)
)

export function isArrayField(field: string): boolean {
  return ARRAY_FIELDS.has(field)
}

export const AUTOFILL_FIELDS: readonly string[] = ITEM_FIELDS.filter((f) => f.autofill).map(
  (f) => f.key
)

export const AUTOFILL_FIELD_LABELS = ITEM_FIELD_LABELS

export const VALUE_FIELDS: readonly ItemFieldDef[] = ITEM_FIELDS.filter((f) => f.values)

export const FILTER_ARRAY_FIELDS: readonly ItemFieldDef[] = ITEM_FIELDS.filter((f) => f.filterMode)

export const STATS_FIELDS: readonly ItemFieldDef[] = ITEM_FIELDS.filter((f) => f.statsKey)
