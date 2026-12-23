import { Hono } from 'hono'
import {
  addSeasonsSchema,
  batchDeleteSchema,
  itemCreateSchema,
  itemUpdateSchema,
  viewingCreateSchema,
  readBody,
} from '../validate'
import { addSeriesSeasons, planSeriesSeasons } from '../autofill/seasons'
import { parseFilters, buildListQuery, buildWhere } from '../filters'
import { mapItem, nowISO, parseArr } from '../db'
import { toPinyinText, toPinyinInitial } from '../pinyin'
import { normalizeItemPeople, readCategories } from './settings'
import { STATUS_LABELS } from '../../shared/types'
import type { Status } from '../../shared/types'
import { ITEM_FIELD_LABELS, isArrayField } from '../../shared/fields'

function pageNum(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : undefined
}

function numId(v: string): number | null {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

export const itemsRoutes = new Hono<{ Bindings: Env }>()

/** 列表：筛选 + 排序 + 分页 */
itemsRoutes.get('/', async (c) => {
  const sp = new URLSearchParams(c.req.query())
  const q = buildListQuery(parseFilters(sp), pageNum(sp.get('page') ?? undefined), pageNum(sp.get('page_size') ?? undefined))
  const [countRow, rows] = await Promise.all([
    c.env.DB.prepare(q.countSql).bind(...q.whereParams).first<{ n: number }>(),
    c.env.DB.prepare(q.rowsSql).bind(...q.rowsParams).all(),
  ])
  return c.json({
    total: countRow?.n ?? 0,
    page: q.page,
    page_size: q.page_size,
    items: rows.results.map(mapItem),
  })
})

/** 随机抽一个（默认从想看里摇） */
itemsRoutes.get('/random', async (c) => {
  const where = buildWhere(parseFilters(new URLSearchParams(c.req.query())))
  const wherePart = where.sql ? `WHERE ${where.sql}` : ''
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM items i ${wherePart}`)
    .bind(...where.params)
    .first<{ n: number }>()
  const total = count?.n ?? 0
  if (!total) return c.json({ error: '没有符合条件的结果' }, 404)
  const offset = Math.floor(Math.random() * total)
  const row = await c.env.DB.prepare(
    `SELECT i.*, (SELECT MAX(watched_on) FROM viewings v WHERE v.item_id = i.id) AS last_watched
     FROM items i ${wherePart} ORDER BY i.id LIMIT 1 OFFSET ?`
  )
    .bind(...where.params, offset)
    .first()
  if (!row) return c.json({ error: '没有符合条件的结果' }, 404)
  return c.json(mapItem(row))
})

/** 保存前精确查重，不受关键字结果分页影响。 */
itemsRoutes.get('/duplicate', async (c) => {
  const title = c.req.query('title')?.trim()
  const category = c.req.query('category')?.trim()
  const rawSeason = c.req.query('season')
  const season = rawSeason ? Number(rawSeason) : null
  if (!title || !category || (season !== null && (!Number.isInteger(season) || season < 1 || season > 200))) {
    return c.json({ error: '标题、类别或季号不合法' }, 400)
  }
  const row = await c.env.DB.prepare(
    'SELECT * FROM items WHERE title = ? AND category = ? AND season IS ? ORDER BY id LIMIT 1'
  ).bind(title, category, season).first()
  return c.json(row ? mapItem(row) : null)
})

/** 新建条目 */
itemsRoutes.post('/', async (c) => {
  const data = await readBody(c, itemCreateSchema)
  if (data instanceof Response) return data
  if (!(await readCategories(c.env.DB)).some((cat) => cat.id === data.category)) {
    return c.json({ error: '类别不存在，请先在设置中添加类别' }, 400)
  }
  await normalizeItemPeople(c.env.DB, data)
  const now = nowISO()
  const [inserted] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO items
         (title, pinyin, pinyin_initial, category, year, season, regions, tags, authors, directors, actors,
          status, progress, episode_count, rating, cover_url, channel, finish_status, notes, review, overview, tmdb_id,
          created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       RETURNING *`
    ).bind(
      data.title,
      toPinyinText(data.title),
      toPinyinInitial(data.title),
      data.category,
      data.year,
      data.season,
      JSON.stringify(data.regions),
      JSON.stringify(data.tags),
      JSON.stringify(data.authors),
      JSON.stringify(data.directors),
      JSON.stringify(data.actors),
      data.status,
      data.progress,
      data.episode_count,
      data.rating,
      data.cover_url,
      data.channel,
      data.finish_status,
      data.notes,
      data.review,
      data.overview,
      data.tmdb_id,
      now,
      now
    ),
    c.env.DB.prepare(
      `INSERT INTO activity_log (item_id, action, detail, created_at)
       VALUES (last_insert_rowid(), 'created', ?, ?)`
    ).bind(`添加《${data.title}》`, now),
  ])
  return c.json(mapItem(inserted.results[0] as Record<string, unknown>), 201)
})

/** 状态计数：可按类别范围过滤（用于状态快捷条的徽标；注意需在 /:id 之前注册） */
itemsRoutes.get('/status-counts', async (c) => {
  const raw = c.req.query('category') ?? ''
  const cats = raw.split(',').map((s) => s.trim()).filter(Boolean)
  const where = cats.length ? `WHERE category IN (${cats.map(() => '?').join(',')})` : ''
  const rows = await c.env.DB.prepare(`SELECT status, COUNT(*) AS n FROM items ${where} GROUP BY status`)
    .bind(...cats)
    .all<{ status: string; n: number }>()
  const counts: Record<string, number> = { want: 0, watching: 0, done: 0, dropped: 0 }
  for (const r of rows.results) counts[r.status] = r.n
  return c.json(counts)
})

/** 当前筛选的全部条目 ID（列表页批量选择用） */
itemsRoutes.get('/ids', async (c) => {
  const where = buildWhere(parseFilters(new URLSearchParams(c.req.query())))
  const wherePart = where.sql ? `WHERE ${where.sql}` : ''
  const rows = await c.env.DB.prepare(`SELECT i.id FROM items i ${wherePart} ORDER BY i.id LIMIT 10001`)
    .bind(...where.params)
    .all<{ id: number }>()
  if (rows.results.length > 10000) {
    return c.json({ error: '筛选结果超过 10000 条，请缩小筛选范围后再全选' }, 400)
  }
  return c.json({ ids: rows.results.map((r) => r.id) })
})

/** 批量删除条目（观看流水、动态、清单关联与补全快照随外键级联删除） */
itemsRoutes.post('/batch-delete', async (c) => {
  const data = await readBody(c, batchDeleteSchema)
  if (data instanceof Response) return data
  const ids = [...new Set(data.ids)]
  const res = await c.env.DB.prepare(
    'DELETE FROM items WHERE id IN (SELECT value FROM json_each(?))'
  )
    .bind(JSON.stringify(ids))
    .run()
  return c.json({ ok: true, deleted: res.meta.changes ?? 0 })
})

/** 其他季：列出 TMDB 剧集各季与库内收录情况（需已关联 TMDB 剧集 ID） */
itemsRoutes.get('/:id/seasons', async (c) => {
  const id = numId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID 不合法' }, 400)
  const result = await planSeriesSeasons(c.env, c.env.DB, id)
  if ('error' in result) return c.json({ error: result.error }, result.status as 400)
  return c.json(result)
})

/** 其他季：批量创建所选季（已存在的季会被跳过） */
itemsRoutes.post('/:id/seasons', async (c) => {
  const id = numId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID 不合法' }, 400)
  const data = await readBody(c, addSeasonsSchema)
  if (data instanceof Response) return data
  const result = await addSeriesSeasons(c.env, c.env.DB, id, data.seasons)
  if ('error' in result) return c.json({ error: result.error }, result.status as 400)
  return c.json(result)
})

/** 详情：条目 + 观看流水 + 所在清单 + 动态时间线 */
itemsRoutes.get('/:id', async (c) => {
  const id = numId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID 不合法' }, 400)
  const [row, viewings, lists, activity] = await Promise.all([
    c.env.DB.prepare(
      `SELECT i.*, (SELECT MAX(watched_on) FROM viewings v WHERE v.item_id = i.id) AS last_watched
       FROM items i WHERE i.id = ?`
    )
      .bind(id)
      .first(),
    c.env.DB.prepare('SELECT * FROM viewings WHERE item_id = ? ORDER BY watched_on DESC, id DESC').bind(id).all(),
    c.env.DB.prepare(
      'SELECT l.id, l.name FROM lists l JOIN list_items li ON li.list_id = l.id WHERE li.item_id = ? ORDER BY l.id'
    )
      .bind(id)
      .all(),
    c.env.DB.prepare('SELECT * FROM activity_log WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 100')
      .bind(id)
      .all(),
  ])
  if (!row) return c.json({ error: '条目不存在' }, 404)
  return c.json({
    ...mapItem(row),
    viewings: viewings.results,
    lists: lists.results,
    activity: activity.results,
  })
})

/** 更新条目（按提交的字段做局部更新，自动记动态） */
itemsRoutes.put('/:id', async (c) => {
  const id = numId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID 不合法' }, 400)
  const old = await c.env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first()
  if (!old) return c.json({ error: '条目不存在' }, 404)

  const data = await readBody(c, itemUpdateSchema)
  if (data instanceof Response) return data
  if (data.category !== undefined && data.category !== old.category && !(await readCategories(c.env.DB)).some((cat) => cat.id === data.category)) {
    return c.json({ error: '类别不存在，请先在设置中添加类别' }, 400)
  }
  await normalizeItemPeople(c.env.DB, data)
  const keys = Object.keys(data) as (keyof typeof data)[]
  if (!keys.length) return c.json(mapItem(old))

  const sets: string[] = []
  const vals: unknown[] = []
  for (const key of keys) {
    if (key === 'title') {
      sets.push('title = ?', 'pinyin = ?', 'pinyin_initial = ?')
      vals.push(data.title, toPinyinText(data.title!), toPinyinInitial(data.title!))
    } else if (isArrayField(key)) {
      sets.push(`${key} = ?`)
      vals.push(JSON.stringify(data[key]))
    } else {
      sets.push(`${key} = ?`)
      vals.push(data[key])
    }
  }
  const now = nowISO()
  sets.push('updated_at = ?')
  vals.push(now)
  const update = c.env.DB
    .prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ? AND updated_at = ?`)
    .bind(...vals, id, old.updated_at)

  // 动态时间线：状态、评分单独记，其余字段合并成一条
  const activities: { action: string; detail: string }[] = []
  const oldStatus = old.status as Status
  if (data.status !== undefined && data.status !== oldStatus) {
    activities.push({
      action: 'status_changed',
      detail: `状态：${STATUS_LABELS[oldStatus]} → ${STATUS_LABELS[data.status]}`,
    })
  }
  if (data.rating !== undefined && data.rating !== old.rating) {
    activities.push({
      action: 'rating_changed',
      detail: `评分：${old.rating ?? '未评'} → ${data.rating ?? '未评'}`,
    })
  }
  const others = keys.filter((k) => {
    if (k === 'status' || k === 'rating') return false
    const next = data[k]
    const prev = old[k as keyof typeof old]
    // 数组按内容比较（旧值在库里是 JSON 字符串），避免「没改也记一笔动态」的噪音
    if (Array.isArray(next)) return JSON.stringify(next) !== JSON.stringify(parseArr(prev as string))
    return next !== prev
  })
  if (others.length) {
    activities.push({
      action: 'updated',
      detail: `修改了：${others.map((k) => ITEM_FIELD_LABELS[k] ?? k).join('、')}`,
    })
  }

  const results = await c.env.DB.batch([
    update,
    ...activities.map(({ action, detail }) =>
      c.env.DB.prepare(
        `INSERT INTO activity_log (item_id, action, detail, created_at)
         SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND updated_at = ?)`
      ).bind(id, action, detail, now, id, now)
    ),
  ])
  if (!results[0].meta.changes) return c.json({ error: '条目已被修改，请刷新后重试' }, 409)

  const fresh = await c.env.DB.prepare(
    `SELECT i.*, (SELECT MAX(watched_on) FROM viewings v WHERE v.item_id = i.id) AS last_watched
     FROM items i WHERE i.id = ?`
  )
    .bind(id)
    .first()
  return c.json(mapItem(fresh!))
})

itemsRoutes.delete('/:id', async (c) => {
  const id = numId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID 不合法' }, 400)
  const res = await c.env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run()
  if (!res.meta.changes) return c.json({ error: '条目不存在' }, 404)
  return c.json({ ok: true })
})

/** 追加一条观看流水（二刷/补记），同时标为看过 */
itemsRoutes.post('/:id/viewings', async (c) => {
  const id = numId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID 不合法' }, 400)
  const item = await c.env.DB.prepare('SELECT id, title FROM items WHERE id = ?').bind(id).first()
  if (!item) return c.json({ error: '条目不存在' }, 404)

  const data = await readBody(c, viewingCreateSchema)
  if (data instanceof Response) return data
  const now = nowISO()
  const [viewing] = await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO viewings (item_id, watched_on, comment, created_at) VALUES (?,?,?,?) RETURNING *'
    ).bind(id, data.watched_on, data.comment, now),
    c.env.DB.prepare(
      `INSERT INTO activity_log (item_id, action, detail, created_at)
       SELECT id, 'status_changed',
         '状态：' || CASE status WHEN 'want' THEN ? WHEN 'watching' THEN ? WHEN 'dropped' THEN ? END || ' → ' || ?, ?
       FROM items WHERE id = ? AND status <> 'done'`
    ).bind(STATUS_LABELS.want, STATUS_LABELS.watching, STATUS_LABELS.dropped, STATUS_LABELS.done, now, id),
    c.env.DB.prepare("UPDATE items SET status = 'done', updated_at = ? WHERE id = ?").bind(now, id),
    c.env.DB.prepare(
      'INSERT INTO activity_log (item_id, action, detail, created_at) VALUES (?,?,?,?)'
    ).bind(id, 'viewing_added', `观看记录：${data.watched_on}${data.comment ? `（${data.comment.slice(0, 40)}）` : ''}`, now),
  ])
  return c.json(viewing.results[0], 201)
})

itemsRoutes.delete('/:id/viewings/:vid', async (c) => {
  const id = numId(c.req.param('id'))
  const vid = numId(c.req.param('vid'))
  if (id === null || vid === null) return c.json({ error: 'ID 不合法' }, 400)
  const now = nowISO()
  const [, deleteResult] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO activity_log (item_id, action, detail, created_at)
       SELECT ?, 'viewing_removed', '删除了一条观看记录', ?
       WHERE EXISTS (SELECT 1 FROM viewings WHERE id = ? AND item_id = ?)`
    ).bind(id, now, vid, id),
    c.env.DB.prepare('DELETE FROM viewings WHERE id = ? AND item_id = ?').bind(vid, id),
  ])
  if (!deleteResult.meta.changes) return c.json({ error: '观看记录不存在' }, 404)
  return c.json({ ok: true })
})
