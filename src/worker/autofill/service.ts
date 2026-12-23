// 自动补全服务：外部源字段映射、只填空位、快照日志与撤回
import { parseArr } from '../db'
import type { AutofillCandidate, AutofillFieldOption, AutofillKind, AutofillSource, CategoryDef } from '../../shared/types'
import { AUTOFILL_FIELD_LABELS, AUTOFILL_FIELDS, isArrayField } from '../../shared/fields'
import { categoryCapabilities, findCategoryCapabilities } from '../../shared/categories'
import { toPinyinText, toPinyinInitial } from '../pinyin'
import { tmdbSearch, tmdbDetails, tmdbConfigured } from './tmdb'
import { bgmSearch, bgmDetails, bgmConfigured, bgmSubjectType } from './bangumi'
import { seasonFromTitle } from '../../shared/season'
import { normalizeItemPeople, readCategories } from '../routes/settings'

/** 条目的有效季号：标题里的「第 N 季」最可信（改标题后 season 字段可能没同步），
 *  其次是 season 字段，最后才是调用方传入的查询词 */
export function itemSeason(item: Record<string, unknown>, titleOverride?: string): number | null {
  const fromTitle = seasonFromTitle((item.title as string) ?? '')
  if (fromTitle) return fromTitle
  const s = item.season
  if (typeof s === 'number' && s > 0) return s
  return titleOverride ? seasonFromTitle(titleOverride) : null
}

export const AUTOFILL_SOURCE_LABEL: Record<AutofillSource, string> = {
  tmdb: 'TMDB',
  bangumi: 'Bangumi',
}

/** 字段为空判断（只填空位的「空」） */
function isEmptyValue(column: string, value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (isArrayField(column)) {
    return parseArr(value as string).length === 0
  }
  if (typeof value === 'string') return value.trim() === ''
  return false
}

/** 撤回时的空值默认（按列语义） */
function emptyDefaultFor(column: string): unknown {
  if (isArrayField(column)) return '[]'
  if (['cover_url', 'channel', 'overview'].includes(column)) return ''
  return null
}

/** 撤回时的「当前值 vs 补全值」比较：数组列解析 JSON，数字列做数值比较 */
function fieldValueMatches(field: string, current: unknown, after: unknown): boolean {
  if (isArrayField(field)) {
    return JSON.stringify(parseArr(current as string)) === JSON.stringify(parseArr(JSON.stringify(after)))
  }
  if (field === 'bgm_id') return Number(current) === Number(after)
  return sameValue(current as string, after)
}

function normalizeValue(column: string, value: unknown): unknown {
  if (value === null || value === undefined) return emptyDefaultFor(column)
  return value
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export interface AppliedResult {
  applied: Record<string, { before: unknown; after: unknown }>
  skipped: string[]
  logId: number
}

export interface AutofillFailure {
  error: string
  status?: number
}

/** 应用自动补全：默认只填空位；overwrite 为 true 时允许覆盖已有值（全部有快照可撤回） */
export async function applyAutofill(
  env: Env,
  db: D1Database,
  itemId: number,
  source: AutofillSource,
  externalId: string,
  requested: string[],
  overwrite = false,
  candidateSeason?: number,
  kindOverride?: AutofillKind,
  requiredFields: string[] = []
): Promise<AppliedResult | AutofillFailure> {
  let item = await db.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first()
  if (!item) return { error: '条目不存在', status: 404 }
  const categories = await readCategories(db)
  const caps = findCategoryCapabilities(categories, item.category as string)
  const kind: AutofillKind = kindOverride ?? caps.tmdbKind
  const season = source === 'tmdb' && kind === 'tv'
    ? itemSeason(item) ?? candidateSeason ?? null
    : null

  let details
  try {
    details =
      source === 'tmdb'
        ? await tmdbDetails(env, kind, externalId, season)
        : await bgmDetails(env, externalId)
  } catch (e) {
    return { error: e instanceof Error ? e.message : '外部数据源请求失败', status: 502 }
  }

  await normalizeItemPeople(db, details.fields)
  // 外部请求期间可能发生手工编辑，重新读取后再按最新值计算 patch。
  const fresh = await db.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first()
  if (!fresh) return { error: '条目已不存在', status: 404 }
  item = fresh

  // 外部评分并入可填充字段，走统一的「只填空」流程
  const provided: Record<string, unknown> = { ...details.fields }
  if (details.rating !== null) provided.external_rating = details.rating

  const missingRequired = requiredFields.filter(
    (field) => !(field in provided) || isEmptyValue(field, provided[field])
  )
  if (missingRequired.length) {
    return {
      error: `外部源缺少必需字段：${missingRequired.join('、')}`,
      status: 422,
    }
  }

  const patch: Record<string, unknown> = {}
  const logFields: Record<string, { before: unknown; after: unknown }> = {}
  const skipped: string[] = []

  for (const field of requested) {
    if (!(field in provided)) {
      skipped.push(field) // 源上没有这项数据
      continue
    }
    const current = item[field as keyof typeof item]
    const hasValue = !isEmptyValue(field, current)
    if (hasValue && !overwrite) {
      skipped.push(field) // 只填空原则：已有值且未开启覆盖
      continue
    }
    const value = normalizeValue(field, provided[field])
    patch[field] = value
    logFields[field] = { before: hasValue ? current : normalizeValue(field, null), after: value }
  }

  // 季信息写入后保留其上下文：覆盖官方标题也不能抹掉只记在原标题里的季号。
  // 仅同步与季有关的实际写入；只补人员/评分等整剧字段时不改季号。
  if (season && item.season !== season && ['title', 'cover_url', 'year', 'episode_count'].some((k) => k in patch)) {
    patch.season = season
    logFields.season = { before: item.season ?? null, after: season }
  }

  // 补了标题就得同步拼音列，否则拼音搜索/排序还指向旧读音（派生值，不进快照）
  if (typeof patch.title === 'string' && patch.title.trim()) {
    patch.pinyin = toPinyinText(patch.title)
    patch.pinyin_initial = toPinyinInitial(patch.title)
  }

  // 外部 ID 留档（tmdb_id / bgm_id）；覆盖模式下也允许换成新候选的 ID
  const idColumn = source === 'tmdb' ? 'tmdb_id' : 'bgm_id'
  const currentId = item[idColumn as keyof typeof item]
  if (isEmptyValue(idColumn, currentId) || (overwrite && String(currentId) !== externalId)) {
    patch[idColumn] = externalId
    logFields[idColumn] = { before: currentId ?? null, after: externalId }
  }

  // 选了与条目类别不一致的检索类型（电影库 ↔ 剧集库）时，同步修正类别；
  // 只修正默认的 movie / series 这一对，写入快照以便随补全一起撤回。
  if (source === 'tmdb' && Object.keys(patch).length) {
    const currentCategory = item.category as string
    const targetCategory = kind === 'tv' ? 'series' : 'movie'
    if (
      (currentCategory === 'movie' || currentCategory === 'series') &&
      currentCategory !== targetCategory
    ) {
      if (categories.some((c) => c.id === targetCategory && !c.hidden)) {
        patch.category = targetCategory
        logFields.category = { before: currentCategory, after: targetCategory }
      }
    }
  }

  if (!Object.keys(patch).length) {
    return {
      error: '没有可填充的字段：所选字段都已有值，或外部源上没有对应数据',
      status: 400,
    }
  }

  const now = new Date().toISOString()
  // 数组列必须序列化成 JSON 字符串再绑定，否则 D1 报 D1_TYPE_ERROR
  const sets = Object.keys(patch).map((k) => `${k} = ?`)
  sets.push('updated_at = ?')
  const vals = Object.entries(patch).map(([k, v]) => (isArrayField(k) ? JSON.stringify(v) : v))
  vals.push(now)

  const appliedNames = Object.keys(patch)
    .filter((k) => !['external_rating', 'tmdb_id', 'bgm_id', 'pinyin', 'pinyin_initial'].includes(k))
    .join('、')

  // 更新、快照、动态一起提交：中途失败不会留下「改了但没法撤回」的状态
  const update = db
    .prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ? AND updated_at = ?`)
    .bind(...vals, itemId, item.updated_at)
  const logFieldsJson = JSON.stringify(logFields)
  const [updateResult, logResult] = await db.batch([
    update,
    db
      .prepare(
        `INSERT INTO autofill_log (item_id, source, external_id, fields, applied_at)
         SELECT ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND updated_at = ?)`
      )
      .bind(itemId, source, externalId, logFieldsJson, now, itemId, now),
    db
      .prepare(
        `INSERT INTO activity_log (item_id, action, detail, created_at)
         SELECT ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND updated_at = ?)`
      )
      .bind(
        itemId,
        'autofill',
        `自动补全（${AUTOFILL_SOURCE_LABEL[source]}）：${appliedNames || '外部评分与外部 ID'}`,
        now,
        itemId,
        now
      ),
  ])
  if (!updateResult.meta.changes || !logResult.meta.last_row_id) {
    return { error: '条目在补全期间已被修改，请刷新后重试', status: 409 }
  }
  const logId = logResult.meta.last_row_id as number

  return { applied: logFields, skipped, logId }
}

/** 撤回一次自动补全：把快照里的旧值写回去（被手动改过的字段自动跳过） */
export async function undoAutofill(
  db: D1Database,
  logId: number
): Promise<{ restored: string[]; skipped: string[] } | { error: string }> {
  const row = await db.prepare('SELECT * FROM autofill_log WHERE id = ?').bind(logId).first()
  if (!row) return { error: '补全记录不存在' }
  if (row.undone_at) return { error: '这条补全已经撤回过了' }

  const itemId = row.item_id as number
  const source = row.source as AutofillSource
  const logFields = JSON.parse(row.fields as string) as Record<string, { before: unknown; after: unknown }>

  const fresh = await db.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first()
  if (!fresh) return { error: '条目已不存在' }

  const restore: Record<string, unknown> = {}
  const skipped: string[] = []
  for (const [field, snap] of Object.entries(logFields)) {
    const current = fresh[field as keyof typeof fresh]
    if (fieldValueMatches(field, current, snap.after)) {
      restore[field] = normalizeValue(field, snap.before)
    } else {
      skipped.push(field) // 撤回前又被手动改过，跳过以免覆盖
    }
  }

  const now = new Date().toISOString()
  // 恢复标题时同步重算拼音列（与 apply 同理；拼音是确定性派生值，不进快照也不算独立字段）
  if (typeof restore.title === 'string' && restore.title.trim()) {
    restore.pinyin = toPinyinText(restore.title)
    restore.pinyin_initial = toPinyinInitial(restore.title)
  }
  const restoredNames = Object.keys(restore).filter(
    (k) => k !== 'pinyin' && k !== 'pinyin_initial'
  )
  if (!restoredNames.length) {
    // 没有字段可恢复：不消耗快照，用户处理完冲突后还能再试
    return { restored: [], skipped }
  }

  const sets = Object.keys(restore).map((k) => `${k} = ?`)
  sets.push('updated_at = ?')
  const vals = [...Object.values(restore), now]
  // 恢复、标记快照与动态一起提交，失败时保留完整的重试机会。
  const [, mark] = await db.batch([
    db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, itemId),
    db.prepare('UPDATE autofill_log SET undone_at = ? WHERE id = ? AND undone_at IS NULL').bind(now, logId),
    db
      .prepare('INSERT INTO activity_log (item_id, action, detail, created_at) VALUES (?,?,?,?)')
      .bind(
        itemId,
        'autofill',
        `撤回自动补全（${AUTOFILL_SOURCE_LABEL[source] ?? source}）：${
          skipped.length ? '部分字段' : restoredNames.join('、')
        }已恢复`,
        now
      ),
  ])
  if (!mark.meta.changes) return { error: '这条补全已经撤回过了' }

  return { restored: restoredNames, skipped }
}

/** 预检某个候选能提供哪些字段（不写库），供补全弹窗做字段勾选 */
export async function autofillFieldOptions(
  env: Env,
  itemId: number,
  source: AutofillSource,
  externalId: string,
  candidateSeason?: number,
  kindOverride?: AutofillKind
): Promise<
  | { error: string; status?: number }
  | {
      available: AutofillFieldOption[]
      filled: AutofillFieldOption[]
      displayTitle: string
      externalRating: number | null
    }> {
  const item = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first()
  if (!item) return { error: '条目不存在' }

  const categories = await readCategories(env.DB)
  const caps = findCategoryCapabilities(categories, item.category as string)
  const kind: AutofillKind = kindOverride ?? caps.tmdbKind
  let details
  try {
    details =
      source === 'tmdb'
        ? await tmdbDetails(
            env,
            kind,
            externalId,
            kind === 'tv' ? itemSeason(item) ?? candidateSeason : null
          )
        : await bgmDetails(env, externalId)
  } catch (e) {
    return { error: e instanceof Error ? e.message : '外部数据源请求失败', status: 502 }
  }

  await normalizeItemPeople(env.DB, details.fields)
  const provided = details.fields as Record<string, unknown>
  if (details.rating !== null) provided.external_rating = details.rating

  const previewValue = (column: string, value: unknown): string => {
    if (column === 'cover_url') return value ? '图片' : '无'
    const text = Array.isArray(value) ? value.join(',') : value == null ? '' : String(value)
    return text.slice(0, 60)
  }
  const available: AutofillFieldOption[] = []
  const filled: AutofillFieldOption[] = []
  for (const key of AUTOFILL_FIELDS) {
    if (!(key in provided)) continue
    const entry: AutofillFieldOption = {
      key,
      label: AUTOFILL_FIELD_LABELS[key] ?? key,
      preview: previewValue(key, provided[key]),
    }
    const current = item[key as keyof typeof item]
    if (isEmptyValue(key, current)) available.push(entry)
    else {
      filled.push({
        ...entry,
        current: previewValue(key, isArrayField(key) ? parseArr(current as string) : current),
      })
    }
  }
  return { available, filled, displayTitle: details.displayTitle, externalRating: details.rating }
}
export async function searchCandidates(
  env: Env,
  category: string,
  source: AutofillSource | undefined,
  query: string,
  year?: number,
  season?: number | null,
  kindOverride?: AutofillKind
): Promise<{ source: AutofillSource; kind?: AutofillKind; candidates: AutofillCandidate[] }> {
  const categories = await readCategories(env.DB)
  const caps = findCategoryCapabilities(categories, category)
  const src: AutofillSource = source ?? caps.source
  if (src === 'tmdb') {
    if (!tmdbConfigured(env)) throw new Error('未配置 TMDB_API_KEY，请在 Cloudflare 后台设置后重试')
    const kind = kindOverride ?? caps.tmdbKind
    const found = await tmdbSearch(env, kind, query, year, season)
    return {
      source: src,
      kind,
      candidates: found.map((c) => ({ ...c, kind })),
    }
  }
  const type = bgmSubjectType(caps.bgmType)
  return { source: src, candidates: await bgmSearch(env, query, type) }
}

export function sourceConfigured(env: Env, source: AutofillSource): boolean {
  return source === 'tmdb' ? tmdbConfigured(env) : bgmConfigured(env)
}

export function categorySourceHint(categories: CategoryDef[]): string {
  const film = categories.filter((c) => categoryCapabilities(c.id, c).source === 'tmdb').map((c) => c.label)
  const book = categories.filter((c) => categoryCapabilities(c.id, c).source === 'bangumi').map((c) => c.label)
  return `已按类别配置默认数据源（${film.join('/')} 走 TMDB；${book.join('/')} 走 Bangumi）。可在补全时手动切换数据源。`
}
