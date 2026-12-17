// 剧集其他季：根据条目关联的 TMDB 剧集 ID 列出各季（含库内收录情况），并批量创建缺失季
import { logActivity, mapItem, nowISO, parseArr, todayLocal } from '../db'
import { toPinyinText, toPinyinInitial } from '../pinyin'
import { seasonFromTitle, stripSeasonMarker } from '../../shared/season'
import { findCategoryCapabilities } from '../../shared/categories'
import { readCategories } from '../routes/settings'
import { tmdbConfigured, tmdbDetails } from './tmdb'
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
  existingRows: ItemRow[]
}

function effectiveSeason(row: ItemRow): number | null {
  const s = row.season
  if (typeof s === 'number' && s > 0) return s
  return seasonFromTitle((row.title as string) ?? '')
}

function normalizeTitle(title: string): string {
  return stripSeasonMarker(title).trim().toLowerCase()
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
    return { error: '只有剧集类条目支持添加其他季', status: 400 }
  }
  const tmdbId = item.tmdb_id ? String(item.tmdb_id).trim() : ''
  if (!tmdbId) {
    return { error: '该条目尚未关联 TMDB 剧集，请先完成自动补全', status: 400 }
  }
  if (!tmdbConfigured(env)) return { error: '未配置 TMDB_API_KEY', status: 503 }

  let details: TmdbDetails
  try {
    details = await tmdbDetails(env, 'tv', tmdbId, null)
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'TMDB 请求失败', status: 502 }
  }

  const baseTitle = stripSeasonMarker((item.title as string) ?? '').trim() || details.displayTitle
  const currentSeason =
    seasonFromTitle((item.title as string) ?? '') ??
    (typeof item.season === 'number' && item.season > 0 ? item.season : null)
  const existingRows = (
    await db
      .prepare('SELECT id, title, category, season, tmdb_id FROM items WHERE tmdb_id = ? OR category = ?')
      .bind(tmdbId, item.category)
      .all<ItemRow>()
  ).results

  return { item, tmdbId, details, baseTitle, currentSeason, existingRows }
}

function buildPlan(ctx: SeriesContext): SeriesSeasonsPlan {
  const today = todayLocal()
  const sourceCategory = ctx.item.category
  const sourceBase = normalizeTitle((ctx.item.title as string) ?? '') || normalizeTitle(ctx.details.displayTitle)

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
      suggestedTitle: `${ctx.baseTitle} 第${s.seasonNumber}季`,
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

    const row = await db
      .prepare(
        `INSERT INTO items
           (title, pinyin, pinyin_initial, category, year, season, regions, tags, authors, directors, actors,
            status, progress, episode_count, rating, cover_url, channel, finish_status, notes, review, tmdb_id,
            external_rating, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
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

  return { created, skipped }
}
