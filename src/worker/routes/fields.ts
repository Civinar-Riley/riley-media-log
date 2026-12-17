import { Hono } from 'hono'
import { fieldRenameSchema, readBody } from '../validate'
import { parseArr, nowISO, batchInChunks } from '../db'
import { VALUE_FIELDS } from '../../shared/fields'
import type { ItemFieldDef } from '../../shared/fields'

/** 枚举某字段全部取值与条目计数（数组字段走倒排索引，单值字段直接分组） */
function valueCounts(db: D1Database, field: ItemFieldDef) {
  if (field.array) {
    return db
      .prepare(
        `SELECT v.value AS v, COUNT(DISTINCT v.item_id) AS n
         FROM item_field_values v
         WHERE v.field = ?
         GROUP BY v.value ORDER BY n DESC, v COLLATE NOCASE`
      )
      .bind(field.key)
      .all<{ v: string; n: number }>()
  }
  const key = field.key
  return db
    .prepare(
      `SELECT ${key} AS v, COUNT(*) AS n FROM items i WHERE i.${key} <> ''
       GROUP BY ${key} ORDER BY n DESC, v COLLATE NOCASE`
    )
    .all<{ v: string; n: number }>()
}

export const fieldsRoutes = new Hono<{ Bindings: Env }>()

/** 筛选栏一次拉齐：类别与各字段的全部取值 + 年份范围 */
fieldsRoutes.get('/facets', async (c) => {
  const [cats, years, fieldResults] = await Promise.all([
    c.env.DB.prepare(`SELECT category AS v, COUNT(*) AS n FROM items GROUP BY category`).all<{ v: string; n: number }>(),
    c.env.DB.prepare(
      `SELECT MIN(year) AS y_min, MAX(year) AS y_max, COUNT(year) AS y_count FROM items`
    ).first<{ y_min: number | null; y_max: number | null; y_count: number }>(),
    Promise.all(VALUE_FIELDS.map((f) => valueCounts(c.env.DB, f))),
  ])
  const facets: Record<string, [string, number][]> = {}
  VALUE_FIELDS.forEach((f, i) => {
    if (!f.facetKey) return
    facets[f.facetKey] = fieldResults[i].results.map((r) => [r.v, r.n])
  })
  return c.json({
    categories: cats.results.map((r) => [r.v, r.n] as [string, number]),
    ...facets,
    year_min: years?.y_min ?? null,
    year_max: years?.y_max ?? null,
    year_count: years?.y_count ?? 0,
  })
})

/** 某个多值字段的所有取值与条目计数（筛选下拉、字段管理页共用） */
fieldsRoutes.get('/values', async (c) => {
  const field = c.req.query('field')
  const def = VALUE_FIELDS.find((f) => f.key === field)
  if (!def) return c.json({ error: 'field 不合法' }, 400)
  const rows = await valueCounts(c.env.DB, def)
  return c.json(rows.results.map((r) => [r.v, r.n]))
})

/** 字段值改名/合并（to 为空串表示删除该值）；单值字段（channel）单独处理 */
fieldsRoutes.post('/rename', async (c) => {
  const field = c.req.query('field')
  const def = VALUE_FIELDS.find((f) => f.key === field)
  if (!def) return c.json({ error: 'field 不合法' }, 400)

  const data = await readBody(c, fieldRenameSchema)
  if (data instanceof Response) return data
  const fromList = (Array.isArray(data.from) ? data.from : [data.from]).filter((v) => v !== data.to)
  if (!fromList.length) return c.json({ error: '没有要改名的值' }, 400)

  const key = def.key
  if (!def.array) {
    const res = await c.env.DB.prepare(
      `UPDATE items SET ${key} = ?, updated_at = ? WHERE ${key} IN (SELECT value FROM json_each(?))`
    )
      .bind(data.to, nowISO(), JSON.stringify(fromList))
      .run()
    return c.json({ updated: res.meta.changes ?? 0 })
  }

  const now = nowISO()
  const ph = fromList.map(() => '?').join(',')
  const rows = await c.env.DB.prepare(
    `SELECT i.id, i.${key} AS vals FROM items i
     WHERE EXISTS (
       SELECT 1 FROM item_field_values v
       WHERE v.item_id = i.id AND v.field = ? AND v.value IN (${ph})
     )`
  )
    .bind(key, ...fromList)
    .all()

  const stmts: D1PreparedStatement[] = []
  for (const row of rows.results) {
    const current = parseArr(row.vals as string)
    const seen = new Set<string>()
    const next: string[] = []
    for (const v of current) {
      const mapped = fromList.includes(v) ? data.to : v
      if (mapped !== '' && !seen.has(mapped)) {
        seen.add(mapped)
        next.push(mapped)
      }
    }
    if (next.join('\u0000') !== current.join('\u0000')) {
      stmts.push(
        c.env.DB.prepare(`UPDATE items SET ${key} = ?, updated_at = ? WHERE id = ?`).bind(
          JSON.stringify(next),
          now,
          row.id
        )
      )
    }
  }
  await batchInChunks(c.env.DB, stmts)
  return c.json({ updated: stmts.length })
})
