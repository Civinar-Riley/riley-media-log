// 剧集其他季：根据条目关联的 TMDB 剧集 ID 列出各季（含库内收录情况），并批量创建缺失季
import { logActivity, mapItem, nowISO, parseArr, todayLocal } from '../db'
import { toPinyinText, toPinyinInitial } from '../pinyin'
import { seasonFromTitle, seasonTitleFollowingStyle, stripSeasonMarker } from '../../shared/season'
import { findCategoryCapabilities } from '../../shared/categories'
import { readCategories } from '../routes/settings'
import { tmdbConfigured, tmdbDetails, tmdbSearch, stripTitleQualifiers } from './tmdb'
import type { TmdbDetails } from './tmdb'
import type { AddSeasonsResult, Item, SeriesSeasonOption, SeriesSeasonsPlan } from '../../shared/types'

type ErrorResult = { error: string; status: number }
type ItemRow = Record<string, unknown>

interface SeriesContext {
  item: ItemRow
  tmdbId: string
  details: TmdbDetails
  baseTitle: string
  currentSeason: number | null
  progressUnit: string
  existingRows: ItemRow[]
}

/** 条目的有效季号：标题里的「第 N 季」优先，其次是 season 字段；都没有时按第 1 季兜底 */
function effectiveSeason(row: ItemRow, fallback: number | null = 1): number | null {
  const fromTitle = seasonFromTitle((row.title as string) ?? '')
  if (fromTitle) return fromTitle
  const s = row.season
  if (typeof s === 'number' && s > 0) return s
  return fallback
}

function normalizeTitle(title: string): string {
  return stripSeasonMarker(title).trim().toLowerCase()
}

/** 自动匹配 TMDB 时用于比较标题：忽略季号、括号说明与大小写 */
function matchKey(title: string): string {
  return stripTitleQualifiers(stripSeasonMarker(title)).trim().toLowerCase()
}

/** 未关联 TMDB 时（手工记的条目），按标题在同名 TMDB 剧集中解析 ID */
async function resolveTmdbTvId(
  env: Env,
  item: ItemRow
): Promise<{ tmdbId: string } | ErrorResult> {
  const title = ((item.title as string) ?? '').trim()
  if (!title) return { error: '标题为空，无法匹配 TMDB 剧集', status: 400 }
  const year = typeof item.year === 'number' && item.year > 0 ? item.year : undefined
  let candidates
  try {
    candidates = await tmdbSearch(env, 'tv', stripSeasonMarker(title).trim() || title, year, null)
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'TMDB 搜索失败', status: 502 }
  }
  const wanted = matchKey(title)
  const exact = candidates.filter((c) => matchKey(c.title) === wanted)
  if (!exact.length) {
    return { error: '未在 TMDB 找到同名剧集，请先通过自动补全关联', status: 400 }
  }
  const chosen = exact.find((c) => year !== undefined && c.year === year) ?? exact[0]
  return { tmdbId: chosen.externalId }
}

async function loadContext(env: Env, db: D1Database, itemId: number): Promise<SeriesContext | ErrorResult> {
  const item = await db
    .prepare('SELECT * FROM items WHERE id = ?')
    .bind(itemId)
    .first<ItemRow>()
  if (!item) return { error: '条目不存在', status: 404 }

  const categories = await readCategories(db)
  const caps = findCategoryCapabilities(categories, item.category as string)
  if (caps.tmdbKind !== 'tv') {
    return { error: '只有剧集 / 综艺等影视类条目支持添加其他季', status: 400 }
  }
  if (!tmdbConfigured(env)) return { error: '未配置 TMDB_API_KEY', status: 503 }

  let tmdbId = item.tmdb_id ? String(item.tmdb_id).trim() : ''
  if (!tmdbId) {
    if (caps.source !== 'tmdb') {
      return { error: '该条目尚未关联 TMDB 剧集，请先完成自动补全', status: 400 }
    }
    const resolved = await resolveTmdbTvId(env, item)
    if ('error' in resolved) return resolved
    tmdbId = resolved.tmdbId
  }

  let details: TmdbDetails
  try {
    details = await tmdbDetails(env, 'tv', tmdbId, null)
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'TMDB 请求失败', status: 502 }
  }

  const baseTitle = stripSeasonMarker((item.title as string) ?? '').trim() || details.displayTitle
  const currentSeason = effectiveSeason(item)
  const existingRows = (
    await db
      .prepare('SELECT id, title, category, season, tmdb_id FROM items WHERE tmdb_id = ? OR category = ?')
      .bind(tmdbId, item.category)
      .all<ItemRow>()
  ).results

  return {
    item,
    tmdbId,
    details,
    baseTitle,
    currentSeason,
    progressUnit: caps.progressUnit,
    existingRows,
  }
}

function buildPlan(ctx: SeriesContext): SeriesSeasonsPlan {
  const today = todayLocal()
  const sourceCategory = ctx.item.category
  const sourceTitle = (ctx.item.title as string) ?? ''
  const sourceBase = normalizeTitle(sourceTitle) || normalizeTitle(ctx.details.displayTitle)
  const sourceSeasonField =
    typeof ctx.item.season === 'number' && ctx.item.season > 0 ? ctx.item.season : null

  const seasons: SeriesSeasonOption[] = (ctx.details.seasons ?? []).map((s) => {
    const existing = ctx.existingRows.find((row) => {
      if (row.tmdb_id && String(row.tmdb_id).trim() === ctx.tmdbId) {
        return effectiveSeason(row) === s.seasonNumber
      }
      return (
        row.category === sourceCategory &&
        effectiveSeason(row) === s.seasonNumber &&
        normalizeTitle((row.title as string) ?? '') === sourceBase
      )
    })
    return {
      seasonNumber: s.seasonNumber,
      name: s.name,
      suggestedTitle: seasonTitleFollowingStyle(
        ctx.baseTitle,
        s.seasonNumber,
        sourceTitle,
        sourceSeasonField
      ),
      year: s.year,
      airDate: s.airDate,
      episodeCount: s.episodeCount,
      coverUrl: s.coverUrl,
      released: Boolean(s.airDate && s.airDate <= today),
      existingItemId: existing ? (existing.id as number) : null,
      existingTitle: existing ? ((existing.title as string) ?? '') : null,
    }
  })
  seasons.sort((a, b) => a.seasonNumber - b.seasonNumber)
  return {
    seriesTitle: ctx.details.displayTitle || ctx.baseTitle,
    currentSeason: ctx.currentSeason,
    progressUnit: ctx.progressUnit,
    seasons,
  }
}

export async function planSeriesSeasons(
  env: Env,
  db: D1Database,
  itemId: number
): Promise<SeriesSeasonsPlan | ErrorResult> {
  const ctx = await loadContext(env, db, itemId)
  if ('error' in ctx) return ctx
  return buildPlan(ctx)
}

export async function addSeriesSeasons(
  env: Env,
  db: D1Database,
  itemId: number,
  requested: number[]
): Promise<AddSeasonsResult | ErrorResult> {
  const ctx = await loadContext(env, db, itemId)
  if ('error' in ctx) return ctx

  const plan = buildPlan(ctx)
  const options = new Map(plan.seasons.map((s) => [s.seasonNumber, s]))
  const requestedUnique = [...new Set(requested)].sort((a, b) => a - b)
  const src = ctx.item
  const seriesFields = ctx.details.fields
  const fromSourceOr = (key: string, fallback?: string[]) => {
    const arr = parseArr(src[key] as string)
    return arr.length ? arr : fallback ?? []
  }
  const regions = fromSourceOr('regions', seriesFields.regions)
  const tags = fromSourceOr('tags', seriesFields.tags)
  const authors = fromSourceOr('authors')
  const directors = fromSourceOr('directors', seriesFields.directors)
  const actors = fromSourceOr('actors', seriesFields.actors)

  const created: Item[] = []
  const skipped: { seasonNumber: number; reason: string }[] = []

  for (const seasonNumber of requestedUnique) {
    const opt = options.get(seasonNumber)
    if (!opt) {
      skipped.push({ seasonNumber, reason: 'TMDB 上没有该季' })
      continue
    }
    if (opt.existingItemId) {
      skipped.push({
        seasonNumber,
        reason: opt.existingTitle ? `已存在：${opt.existingTitle}` : '库内已存在该季',
      })
      continue
    }

    const title = opt.suggestedTitle
    const now = nowISO()
    const year = opt.year ?? (seasonNumber === 1 ? seriesFields.year ?? null : null)
    const episodeCount = opt.episodeCount ?? null
    const coverUrl = opt.coverUrl ?? seriesFields.cover_url ?? ((src.cover_url as string) || '')
    const externalRating =
      typeof src.external_rating === 'number' ? src.external_rating : ctx.details.rating
    const finishStatus = (src.finish_status as string | null) ?? null
    const overview = ((src.overview as string) || ctx.details.overview || '').slice(0, 5000)

    const row = await db
      .prepare(
        `INSERT INTO items
           (title, pinyin, pinyin_initial, category, year, season, regions, tags, authors, directors, actors,
            status, progress, episode_count, rating, cover_url, channel, finish_status, notes, review, overview, tmdb_id,
            external_rating, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         RETURNING *`
      )
      .bind(
        title,
        toPinyinText(title),
        toPinyinInitial(title),
        src.category as string,
        year,
        seasonNumber,
        JSON.stringify(regions),
        JSON.stringify(tags),
        JSON.stringify(authors),
        JSON.stringify(directors),
        JSON.stringify(actors),
        'want',
        '',
        episodeCount,
        null,
        coverUrl,
        '',
        finishStatus,
        '',
        '',
        overview,
        ctx.tmdbId,
        externalRating ?? null,
        now,
        now
      )
      .first()

    if (row) {
      await logActivity(db, row.id as number, 'created', `添加《${title}》`)
      created.push(mapItem(row))
    }
  }

  // 之前未关联 TMDB 的手工条目：补上解析到的 TMDB ID，下次不必重新搜索
  if (created.length && !ctx.item.tmdb_id) {
    await db
      .prepare(
        "UPDATE items SET tmdb_id = ?, updated_at = ? WHERE id = ? AND (tmdb_id IS NULL OR tmdb_id = '')"
      )
      .bind(ctx.tmdbId, nowISO(), ctx.item.id as number)
      .run()
  }

  return { created, skipped }
}
