// Bangumi (bgm.tv) 客户端：动漫 / 漫画 / 小说（含轻小说网文）的元数据与封面
// 公开条目接口可匿名访问；配置了 BANGUMI_TOKEN 时带上以获得更高配额

import type { BgmType } from '../../shared/types'

const BGM_BASE = 'https://api.bgm.tv'
const UA = 'riley-media-log/0.1 (https://github.com/Civinar-Riley/riley-media-log)'
const BGM_CACHE_TTL = 300

async function readCachedJson<T>(url: string): Promise<T | null> {
  if (typeof caches === 'undefined') return null
  try {
    const hit = await caches.default.match(new Request(url))
    return hit ? ((await hit.json()) as T) : null
  } catch {
    return null
  }
}

function cacheJson(url: string, value: unknown): void {
  if (typeof caches === 'undefined') return
    void caches.default.put(
      new Request(url),
      new Response(JSON.stringify(value), {
        headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${BGM_CACHE_TTL}` },
      })
    ).catch(() => undefined)
}

export interface BgmCandidate {
  externalId: string
  title: string
  year: number | null
  coverThumb: string | null
  overview: string
  rating: number | null
}

export interface BgmDetails {
  displayTitle: string
  overview: string
  rating: number | null
  fields: {
    title?: string
    cover_url?: string
    year?: number
    regions?: string[]
    tags?: string[]
    authors?: string[]
    directors?: string[]
    actors?: string[]
    episode_count?: number
    overview?: string
  }
}

/** Bangumi 条目类型：1 书籍（含漫画/小说）2 动画 3 音乐 4 游戏 6 三次元 */
const BGM_SUBJECT_TYPES: Record<BgmType, number> = { book: 1, anime: 2, real: 6 }

export function bgmSubjectType(type?: BgmType): number | undefined {
  return type ? BGM_SUBJECT_TYPES[type] : undefined
}

interface BgmRaw {
  id: number
  name: string
  name_cn?: string
  date?: string | null
  summary?: string
  images?: { large?: string; common?: string; medium?: string }
  rating?: { score?: number }
  tags?: { name: string; count: number }[]
  eps?: number
  infobox?: { key: string; value: unknown }[]
}

function bgmHeaders(env: Env): Record<string, string> {
  const h: Record<string, string> = { 'User-Agent': UA, accept: 'application/json' }
  if (env.BANGUMI_TOKEN) h.Authorization = `Bearer ${env.BANGUMI_TOKEN}`
  return h
}

async function bgmFetch(url: string, init: RequestInit, operation: string): Promise<Response> {
  let lastError = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 400 * attempt))
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
      if (res.ok) return res
      lastError = `${res.status}: ${(await res.text()).slice(0, 150)}`
      if (res.status !== 429 && res.status < 500) break
      if (attempt < 2) {
        const retryAfter = Number(res.headers.get('Retry-After'))
        if (res.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter * 1000, 8_000)))
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : '网络错误'
    }
  }
  throw new Error(`Bangumi ${operation}失败（${lastError}）`)
}

async function bgmGet(env: Env, path: string): Promise<BgmRaw> {
  const url = BGM_BASE + path
  const cached = await readCachedJson<BgmRaw>(url)
  if (cached) return cached
  const res = await bgmFetch(url, { headers: bgmHeaders(env) }, '请求')
  const data = (await res.json()) as BgmRaw
  cacheJson(url, data)
  return data
}

async function bgmSearchRaw(env: Env, keyword: string, type?: number): Promise<BgmRaw[]> {
  const body: Record<string, unknown> = { keyword, limit: 8 }
  // 注意：filter.type 必须是数字数组（[2]）；裸数字或字符串都会 400，
  // 且 Bangumi 的报错信息（illegal base64）有误导性
  if (type) body.filter = { type: [type] }
  const cacheUrl = `${BGM_BASE}/v0/search/subjects?keyword=${encodeURIComponent(keyword)}&type=${type ?? ''}`
  const cached = await readCachedJson<BgmRaw[]>(cacheUrl)
  if (cached) return cached
  const res = await bgmFetch(
    `${BGM_BASE}/v0/search/subjects?limit=8`,
    {
      method: 'POST',
      headers: { ...bgmHeaders(env), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    '搜索'
  )
  const data = ((await res.json()) as { data?: BgmRaw[] }).data ?? []
  cacheJson(cacheUrl, data)
  return data
}

export function bgmConfigured(_env: Env): boolean {
  // 公开接口可匿名访问；配置 token 与否都算「可用」
  return true
}

export async function bgmSearch(
  env: Env,
  query: string,
  type?: number
): Promise<BgmCandidate[]> {
  const results = await bgmSearchRaw(env, query, type)
  return results.slice(0, 8).map((r) => ({
    externalId: String(r.id),
    title: (r.name_cn || r.name || '').trim(),
    year: parseInt(((r.date ?? '') + '0000').slice(0, 4), 10) || null,
    coverThumb: r.images?.common ?? r.images?.medium ?? null,
    overview: (r.summary ?? '').slice(0, 120),
    rating: typeof r.rating?.score === 'number' && r.rating.score > 0 ? r.rating.score : null,
  }))
}

/** infobox 取值：值可能是字符串或 {v: string} 数组；
 *  去掉「（掲載…／KADOKAWA刊）」这类括号补充说明——只保留主名称 */
function infoboxValue(raw: BgmRaw, keys: string[]): string[] {
  const strip = (v: string) => v.replace(/[（(].*$/, '').trim()
  for (const item of raw.infobox ?? []) {
    if (!keys.includes(item.key)) continue
    const v = item.value
    if (typeof v === 'string') return [strip(v)].filter(Boolean)
    if (Array.isArray(v)) {
      return v
        .map((x) => (typeof x === 'string' ? x : String((x as { v?: string })?.v ?? '')))
        .map(strip)
        .filter(Boolean)
    }
    if (v) return [strip(String(v))].filter(Boolean)
  }
  return []
}

export async function bgmDetails(env: Env, externalId: string): Promise<BgmDetails> {
  const raw = await bgmGet(env, `/v0/subjects/${externalId}`)
  const fields: BgmDetails['fields'] = {}

  const cover = raw.images?.large ?? raw.images?.common
  if (cover) fields.cover_url = cover
  const year = parseInt(((raw.date ?? '') + '0000').slice(0, 4), 10)
  if (year) fields.year = year
  if (raw.tags?.length) {
    // 过滤「2023年10月」这类播出季日期标签（社区标签里很常见，但不是有效内容标签）
    const clean = raw.tags.filter((t) => !/^\d{4}年(\d{1,2}月)?$/.test(t.name.trim()))
    if (clean.length) {
      fields.tags = clean
        .sort((a, b) => b.count - a.count)
        .slice(0, 4)
        .map((t) => t.name)
    }
  }
  const regions = infoboxValue(raw, ['地区', '产地'])
  if (regions.length) fields.regions = regions
  const authors = infoboxValue(raw, ['作者', '原作', '漫画原作'])
  if (authors.length) fields.authors = authors.slice(0, 3)
  const directors = infoboxValue(raw, ['导演'])
  if (directors.length) fields.directors = directors.slice(0, 3)
  const cv = infoboxValue(raw, ['声优', '主演'])
  if (cv.length) fields.actors = cv.slice(0, 3)
  if (raw.eps) fields.episode_count = raw.eps
  // 官方标题也作为可补全字段（覆盖组）：记的时候只记得简称/关键字，补全时换回全名
  const rawTitle = (raw.name_cn || raw.name || '').trim()
  if (rawTitle) fields.title = rawTitle

  const overview = (raw.summary ?? '').trim().slice(0, 5000)
  if (overview) fields.overview = overview

  return {
    displayTitle: rawTitle,
    overview,
    rating: typeof raw.rating?.score === 'number' && raw.rating.score > 0 ? raw.rating.score : null,
    fields,
  }
}
