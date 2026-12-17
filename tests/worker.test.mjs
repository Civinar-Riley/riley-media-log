import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMigration, createDb, insertItem, saveCategories } from './helpers.mjs'
import { applyAutofill, undoAutofill, searchCandidates } from '../src/worker/autofill/service.ts'
import { fieldsRoutes } from '../src/worker/routes/fields.ts'
import { statsRoutes } from '../src/worker/routes/stats.ts'
import { buildWhere } from '../src/worker/filters.ts'

const TV_DETAILS = {
  id: 123,
  name: '误建剧',
  first_air_date: '2024-03-01',
  overview: '剧集简介',
  vote_average: 8.2,
  poster_path: '/tv.jpg',
  origin_country: ['CN'],
  genres: [{ id: 18, name: '剧情' }],
  created_by: [{ name: '导演甲' }],
  aggregate_credits: { cast: [{ name: '演员甲' }] },
  number_of_episodes: 12,
  number_of_seasons: 1,
}

const MOVIE_DETAILS = {
  id: 456,
  title: '电影条目',
  release_date: '2020-05-01',
  overview: '电影简介',
  vote_average: 7.1,
  poster_path: '/m.jpg',
  production_countries: [{ iso_3166_1: 'US' }],
  genres: [{ id: 28, name: '动作' }],
  credits: { crew: [{ job: 'Director', name: '导演乙' }], cast: [{ name: '演员乙' }] },
}

function stubFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

test('自动补全应用后同步修正类别，撤回恢复字段与类别', async () => {
  const db = createDb()
  const itemId = insertItem(db, { title: '误建剧', category: 'movie' })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const urls = []
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    urls.push(url)
    if (url.pathname === '/3/tv/123') return jsonResponse(TV_DETAILS)
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const result = await applyAutofill(
      env,
      db,
      itemId,
      'tmdb',
      '123',
      ['year', 'episode_count', 'regions', 'cover_url'],
      false,
      undefined,
      'tv'
    )
    assert.equal(urls[0].pathname, '/3/tv/123')
    assert.deepEqual(result.applied.category, { before: 'movie', after: 'series' })
    assert.equal(result.applied.year.after, 2024)
    assert.equal(result.applied.episode_count.after, 12)
    assert.deepEqual(result.applied.regions.after, ['中国大陆'])

    const row = await db.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(row.category, 'series')
    assert.equal(row.title, '误建剧')
    assert.equal(row.year, 2024)
    assert.equal(row.episode_count, 12)
    assert.equal(row.tmdb_id, '123')
    assert.match(row.cover_url, /^https:\/\/image\.tmdb\.org\//)

    const undone = await undoAutofill(db, result.logId)
    assert.ok(undone.restored.includes('category'))
    const after = await db.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(after.category, 'movie')
    assert.equal(after.year, null)
    assert.equal(after.episode_count, null)
    assert.equal(after.cover_url, '')
    assert.equal(after.tmdb_id, null)
  } finally {
    restore()
  }
})

test('默认检索类型按类别能力：电影条目查电影详情且不改类别', async () => {
  const db = createDb()
  const itemId = insertItem(db, { title: '电影条目', category: 'movie' })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const urls = []
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    urls.push(url)
    if (url.pathname === '/3/movie/456') return jsonResponse(MOVIE_DETAILS)
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const result = await applyAutofill(env, db, itemId, 'tmdb', '456', ['year'])
    assert.equal(urls[0].pathname, '/3/movie/456')
    assert.equal(result.applied.category, undefined)
    assert.equal(result.applied.year.after, 2020)
    const row = await db.prepare('SELECT category FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(row.category, 'movie')
  } finally {
    restore()
  }
})

test('目标类别被隐藏时不自动修正类别', async () => {
  const db = createDb()
  await saveCategories(db, [
    { id: 'movie', label: '电影', autofillSource: 'tmdb', tmdbKind: 'movie' },
    { id: 'series', label: '剧集', hidden: true, autofillSource: 'tmdb', tmdbKind: 'tv' },
  ])
  const itemId = insertItem(db, { title: '误建剧', category: 'movie' })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/tv/123') return jsonResponse(TV_DETAILS)
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const result = await applyAutofill(env, db, itemId, 'tmdb', '123', ['year'], false, undefined, 'tv')
    assert.equal(result.applied.category, undefined)
    const row = await db.prepare('SELECT category, year FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(row.category, 'movie')
    assert.equal(row.year, 2024)
  } finally {
    restore()
  }
})

test('搜索候选按类别能力选择数据源与类型', async () => {
  const db = createDb()
  await saveCategories(db, [
    { id: 'short', label: '短剧', autofillSource: 'tmdb', tmdbKind: 'movie', progressUnit: '集' },
    { id: 'bookish', label: '读本', autofillSource: 'bangumi', bgmType: 'book', progressUnit: '篇' },
  ])
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const urls = []
  const restore = stubFetch(async (input, init) => {
    const url = new URL(String(input))
    urls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.pathname === '/3/search/movie') {
      return jsonResponse({
        results: [
          { id: 77, title: '短片', release_date: '2020-01-01', overview: '', vote_average: 7, poster_path: null },
        ],
      })
    }
    if (url.pathname === '/v0/search/subjects') {
      return jsonResponse({
        data: [
          {
            id: 9,
            name: '某书',
            date: '2019-01-01',
            images: { common: 'https://lain.bgm.tv/pic/cover/l/x.jpg' },
            rating: { score: 8 },
          },
        ],
      })
    }
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const tmdbRes = await searchCandidates(env, 'short', undefined, '短片', 2020)
    assert.equal(urls[0].url.pathname, '/3/search/movie')
    assert.equal(tmdbRes.kind, 'movie')
    assert.equal(tmdbRes.candidates[0].kind, 'movie')
    assert.equal(tmdbRes.candidates[0].year, 2020)

    const bgmRes = await searchCandidates(env, 'bookish', undefined, '某书')
    assert.equal(urls[1].url.pathname, '/v0/search/subjects')
    assert.deepEqual(urls[1].body.filter, { type: [1] })
    assert.equal(bgmRes.source, 'bangumi')
    assert.equal(bgmRes.candidates[0].title, '某书')
  } finally {
    restore()
  }
})

test('字段注册表派生的 facets / stats 输出结构与筛选条件', async () => {
  const db = createDb()
  insertItem(db, {
    title: 'A',
    category: 'movie',
    tags: JSON.stringify(['科幻', '经典']),
    regions: JSON.stringify(['日本']),
    actors: JSON.stringify(['演员甲']),
    channel: '影院',
  })
  const env = { DB: db }

  const facetsRes = await fieldsRoutes.request('http://localhost/facets', undefined, env)
  assert.equal(facetsRes.status, 200)
  const facets = await facetsRes.json()
  assert.deepEqual([...facets.tags].sort(), [['科幻', 1], ['经典', 1]].sort())
  assert.deepEqual(facets.regions, [['日本', 1]])
  assert.deepEqual(facets.channels, [['影院', 1]])
  assert.ok('authors' in facets && 'directors' in facets && 'actors' in facets)

  const statsRes = await statsRoutes.request('http://localhost/stats', undefined, env)
  assert.equal(statsRes.status, 200)
  const stats = await statsRes.json()
  assert.deepEqual([...stats.by_tag].sort(), [['科幻', 1], ['经典', 1]].sort())
  assert.deepEqual(stats.by_region, [['日本', 1]])
  assert.deepEqual(stats.by_actor, [['演员甲', 1]])
  assert.ok('by_author' in stats && 'by_director' in stats)

  const where = buildWhere({
    tags: ['科幻'],
    tag_mode: 'all',
    regions: ['日本'],
    region_mode: 'any',
  })
  assert.match(where.sql, /item_field_values/)
  assert.ok(where.params.includes('tags') && where.params.includes('regions'))
  assert.equal(where.params.filter((p) => p === '["科幻"]').length, 1)
})

test('多值字段倒排索引：旧数据回填、更新同步与删除清理', async () => {
  const db = createDb({ until: '0007_search_norm.sql' })
  const itemId = insertItem(db, {
    title: '旧条目',
    category: 'movie',
    tags: JSON.stringify(['科幻', '经典']),
    actors: JSON.stringify(['演员甲']),
  })
  applyMigration(db, '0008_field_value_index.sql')
  const select = () =>
    db
      .prepare('SELECT field, value FROM item_field_values WHERE item_id = ? ORDER BY field, value')
      .bind(itemId)
      .all()
  let rows = await select()
  assert.deepEqual(
    rows.results.map((r) => `${r.field}:${r.value}`).sort(),
    ['actors:演员甲', 'tags:经典', 'tags:科幻'].sort()
  )

  await db.prepare('UPDATE items SET tags = ? WHERE id = ?').bind(JSON.stringify(['悬疑']), itemId).run()
  rows = await select()
  assert.deepEqual(rows.results.map((r) => `${r.field}:${r.value}`), ['actors:演员甲', 'tags:悬疑'])

  await db.prepare('DELETE FROM items WHERE id = ?').bind(itemId).run()
  rows = await select()
  assert.equal(rows.results.length, 0)
})

test('字段改名接口：多值字段合并去重、单值字段改名', async () => {
  const db = createDb()
  const a = insertItem(db, {
    title: 'A',
    category: 'movie',
    tags: JSON.stringify(['科幻', '科幻片', '经典']),
    channel: 'B站',
  })
  const b = insertItem(db, {
    title: 'B',
    category: 'movie',
    tags: JSON.stringify(['科幻片']),
    channel: '',
  })
  const env = { DB: db }

  const res = await fieldsRoutes.request(
    'http://localhost/rename?field=tags',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: ['科幻片'], to: '科幻' }),
    },
    env
  )
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { updated: 2 })
  const rowA = await db.prepare('SELECT tags FROM items WHERE id = ?').bind(a).first()
  const rowB = await db.prepare('SELECT tags FROM items WHERE id = ?').bind(b).first()
  assert.deepEqual(JSON.parse(rowA.tags), ['科幻', '经典'])
  assert.deepEqual(JSON.parse(rowB.tags), ['科幻'])

  const res2 = await fieldsRoutes.request(
    'http://localhost/rename?field=channel',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'B站', to: '哔哩哔哩' }),
    },
    env
  )
  assert.deepEqual(await res2.json(), { updated: 1 })
  const rowA2 = await db.prepare('SELECT channel FROM items WHERE id = ?').bind(a).first()
  assert.equal(rowA2.channel, '哔哩哔哩')
})
