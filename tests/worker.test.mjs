import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMigration, createDb, insertItem, saveCategories } from './helpers.mjs'
import { applyAutofill, autofillFieldOptions, undoAutofill, searchCandidates } from '../src/worker/autofill/service.ts'
import { fieldsRoutes } from '../src/worker/routes/fields.ts'
import { itemsRoutes } from '../src/worker/routes/items.ts'
import { listsRoutes } from '../src/worker/routes/lists.ts'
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

test('自动补全：预检字段选项同时返回覆盖项的旧值摘要与新值摘要', async () => {
  const db = createDb()
  const itemId = insertItem(db, {
    title: '来活了兄弟',
    category: 'series',
    year: 2022,
    regions: JSON.stringify(['日本']),
  })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/tv/123') return jsonResponse(TV_DETAILS)
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const opts = await autofillFieldOptions(env, itemId, 'tmdb', '123', undefined, 'tv')
    assert.ok(!('error' in opts))
    const year = opts.filled.find((f) => f.key === 'year')
    assert.equal(year.preview, '2024')
    assert.equal(year.current, '2022')
    const regions = opts.filled.find((f) => f.key === 'regions')
    assert.equal(regions.preview, '中国大陆')
    assert.equal(regions.current, '日本')
  } finally {
    restore()
  }
})

test('简介字段：新建与更新可写入，自动补全可填简介并撤回到空串', async () => {
  const db = createDb()
  const createRes = await itemsRoutes.request(
    'http://localhost/',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '简介测试', category: 'series', overview: '手动梗概' }),
    },
    { DB: db }
  )
  assert.equal(createRes.status, 201)
  const created = await createRes.json()
  assert.equal(created.overview, '手动梗概')
  const itemId = created.id

  const updateRes = await itemsRoutes.request(
    `http://localhost/${itemId}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ overview: '' }),
    },
    { DB: db }
  )
  assert.equal((await updateRes.json()).overview, '')

  const env = { DB: db, TMDB_API_KEY: 'test' }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/tv/123') return jsonResponse(TV_DETAILS)
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const result = await applyAutofill(env, db, itemId, 'tmdb', '123', ['overview'])
    assert.equal(result.applied.overview.after, '剧集简介')
    const filled = await db.prepare('SELECT overview FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(filled.overview, '剧集简介')

    const undone = await undoAutofill(db, result.logId)
    assert.ok(undone.restored.includes('overview'))
    const restored = await db.prepare('SELECT overview FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(restored.overview, '')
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

test('剧集其他季：列出 TMDB 各季、按 TMDB/标题判重并批量创建缺失季', async () => {
  const db = createDb()
  const sourceId = insertItem(db, {
    title: '某剧 第2季',
    category: 'series',
    season: 2,
    year: 2023,
    tags: JSON.stringify(['剧情']),
    regions: JSON.stringify(['中国大陆']),
    directors: JSON.stringify(['导演甲']),
    actors: JSON.stringify(['演员甲']),
    tmdb_id: '123',
    external_rating: 8.2,
  })
  const existingSeason1 = insertItem(db, {
    title: '某剧 第1季',
    category: 'series',
    season: 1,
  })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const TV_SERIES = {
    id: 123,
    name: '某剧',
    first_air_date: '2022-01-01',
    overview: '简介',
    vote_average: 8.2,
    poster_path: '/series.jpg',
    origin_country: ['CN'],
    genres: [{ id: 18, name: '剧情' }],
    created_by: [{ name: '导演甲' }],
    aggregate_credits: { cast: [{ name: '演员甲' }] },
    number_of_episodes: 30,
    number_of_seasons: 4,
    seasons: [
      { season_number: 0, name: '特别篇', episode_count: 2, air_date: '2022-06-01', poster_path: '/s0.jpg' },
      { season_number: 1, name: '第 1 季', episode_count: 10, air_date: '2022-01-01', poster_path: '/s1.jpg' },
      { season_number: 2, name: '第 2 季', episode_count: 10, air_date: '2023-01-01', poster_path: '/s2.jpg' },
      { season_number: 3, name: '第 3 季', episode_count: 10, air_date: '2099-01-01', poster_path: null },
      { season_number: 4, name: '第 4 季', episode_count: 0, air_date: '2024-05-01', poster_path: null },
    ],
  }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/tv/123') return jsonResponse(TV_SERIES)
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const planRes = await itemsRoutes.request(`http://localhost/${sourceId}/seasons`, undefined, env)
    assert.equal(planRes.status, 200)
    const plan = await planRes.json()
    assert.equal(plan.seriesTitle, '某剧')
    assert.equal(plan.currentSeason, 2)
    assert.deepEqual(
      plan.seasons.map((s) => s.seasonNumber),
      [1, 2, 3, 4]
    )
    const [s1, s2, s3, s4] = plan.seasons
    assert.equal(s1.existingItemId, existingSeason1)
    assert.equal(s1.existingTitle, '某剧 第1季')
    assert.equal(s1.suggestedTitle, '某剧 第1季')
    assert.match(s1.coverUrl, /\/s1\.jpg$/)
    assert.equal(s2.existingItemId, sourceId)
    assert.equal(s3.existingItemId, null)
    assert.equal(s3.released, false)
    assert.equal(s3.suggestedTitle, '某剧 第3季')
    assert.equal(s4.released, true)
    assert.equal(s4.episodeCount, null)

    const addRes = await itemsRoutes.request(
      `http://localhost/${sourceId}/seasons`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seasons: [1, 3, 4, 4, 9] }),
      },
      env
    )
    assert.equal(addRes.status, 200)
    const added = await addRes.json()
    assert.deepEqual(
      added.created.map((i) => i.title).sort(),
      ['某剧 第3季', '某剧 第4季'].sort()
    )
    assert.ok(added.skipped.some((x) => x.seasonNumber === 1 && x.reason.includes('已存在')))
    assert.ok(added.skipped.some((x) => x.seasonNumber === 9 && x.reason.includes('没有该季')))

    const season3 = added.created.find((i) => i.season === 3)
    assert.equal(season3.category, 'series')
    assert.equal(season3.status, 'want')
    assert.equal(season3.tmdb_id, '123')
    assert.equal(season3.year, 2099)
    assert.equal(season3.episode_count, 10)
    assert.equal(season3.external_rating, 8.2)
    assert.deepEqual(season3.tags, ['剧情'])
    assert.deepEqual(season3.regions, ['中国大陆'])
    assert.deepEqual(season3.directors, ['导演甲'])
    assert.match(season3.cover_url, /\/series\.jpg$/)

    const rows = await db.prepare('SELECT action, detail FROM activity_log WHERE item_id = ?').bind(season3.id).all()
    assert.deepEqual(
      rows.results.map((r) => ({ action: r.action, detail: r.detail })),
      [{ action: 'created', detail: '添加《某剧 第3季》' }]
    )
  } finally {
    restore()
  }
})

test('剧集其他季：未标季号的整剧条目按第 1 季计，不提示重复收录', async () => {
  const db = createDb()
  const sourceId = insertItem(db, {
    title: '整剧条目',
    category: 'series',
    tmdb_id: '321',
  })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/tv/321') {
      return jsonResponse({
        id: 321,
        name: '整剧条目',
        first_air_date: '2022-01-01',
        vote_average: 7.5,
        number_of_seasons: 2,
        seasons: [
          { season_number: 1, name: '第 1 季', episode_count: 8, air_date: '2022-01-01' },
          { season_number: 2, name: '第 2 季', episode_count: 10, air_date: '2024-01-01' },
        ],
      })
    }
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const planRes = await itemsRoutes.request(`http://localhost/${sourceId}/seasons`, undefined, env)
    assert.equal(planRes.status, 200)
    const plan = await planRes.json()
    assert.equal(plan.currentSeason, 1)
    assert.equal(plan.seasons[0].existingItemId, sourceId)
    assert.equal(plan.seasons[1].existingItemId, null)

    const addRes = await itemsRoutes.request(
      `http://localhost/${sourceId}/seasons`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seasons: [1, 2] }),
      },
      env
    )
    const added = await addRes.json()
    assert.deepEqual(
      added.created.map((i) => `${i.title}/${i.season}`),
      ['整剧条目 第2季/2']
    )
    assert.equal(added.skipped[0].seasonNumber, 1)
    assert.match(added.skipped[0].reason, /已存在/)
  } finally {
    restore()
  }
})

test('剧集其他季：未关联 TMDB 且搜不到同名剧集时给出明确提示', async () => {
  const db = createDb()
  const id = insertItem(db, { title: '某剧 第1季', category: 'series', season: 1 })
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/search/tv') return jsonResponse({ results: [] })
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const res = await itemsRoutes.request(`http://localhost/${id}/seasons`, undefined, {
      DB: db,
      TMDB_API_KEY: 'test',
    })
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.match(body.error, /未在 TMDB 找到同名剧集/)
  } finally {
    restore()
  }
})

test('综艺其他季：未关联 TMDB 时按同名自动匹配并补齐其他季', async () => {
  const db = createDb()
  const sourceId = insertItem(db, {
    title: '火星情报局 第（1）季',
    category: 'variety',
    season: 1,
    tmdb_id: null,
  })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/search/tv') {
      assert.equal(url.searchParams.get('query'), '火星情报局')
      return jsonResponse({
        results: [
          { id: 66502, name: '火星情报局', first_air_date: '2016-04-01', vote_average: 8.1, poster_path: '/s.jpg' },
        ],
      })
    }
    if (url.pathname === '/3/tv/66502') {
      return jsonResponse({
        id: 66502,
        name: '火星情报局',
        first_air_date: '2016-04-01',
        overview: '综艺简介',
        vote_average: 8.1,
        poster_path: '/series.jpg',
        origin_country: ['CN'],
        genres: [{ id: 10764, name: '真人秀' }],
        number_of_episodes: 26,
        number_of_seasons: 2,
        seasons: [
          { season_number: 1, name: '第一季', episode_count: 13, air_date: '2016-04-01' },
          { season_number: 2, name: '第二季', episode_count: 13, air_date: '2016-11-04' },
        ],
      })
    }
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const planRes = await itemsRoutes.request(`http://localhost/${sourceId}/seasons`, undefined, env)
    assert.equal(planRes.status, 200)
    const plan = await planRes.json()
    assert.equal(plan.seriesTitle, '火星情报局')
    assert.equal(plan.currentSeason, 1)
    assert.equal(plan.progressUnit, '期')
    assert.equal(plan.seasons.length, 2)
    assert.equal(plan.seasons[0].existingItemId, sourceId)
    assert.equal(plan.seasons[1].existingItemId, null)

    const addRes = await itemsRoutes.request(
      `http://localhost/${sourceId}/seasons`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seasons: [1, 2] }),
      },
      env
    )
    assert.equal(addRes.status, 200)
    const added = await addRes.json()
    assert.equal(added.created.length, 1)
    assert.equal(added.created[0].title, '火星情报局 第（2）季')
    assert.equal(added.created[0].category, 'variety')
    assert.equal(added.created[0].season, 2)
    assert.equal(added.created[0].tmdb_id, '66502')
    assert.equal(added.skipped[0].seasonNumber, 1)

    const src = await db.prepare('SELECT tmdb_id FROM items WHERE id = ?').bind(sourceId).first()
    assert.equal(src.tmdb_id, '66502')
  } finally {
    restore()
  }
})

test('其他季：原标题不带季号、季号记在字段里的条目，新增季保持纯标题', async () => {
  const db = createDb()
  const sourceId = insertItem(db, {
    title: '一年一度喜剧大赛',
    category: 'variety',
    season: 2,
    year: 2022,
    tmdb_id: '136503',
  })
  const env = { DB: db, TMDB_API_KEY: 'test' }
  const restore = stubFetch(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/3/tv/136503') {
      return jsonResponse({
        id: 136503,
        name: '一年一度喜剧大赛',
        first_air_date: '2021-10-15',
        vote_average: 8.4,
        number_of_seasons: 3,
        seasons: [
          { season_number: 1, episode_count: 10, air_date: '2021-10-15' },
          { season_number: 2, episode_count: 10, air_date: '2022-09-23' },
          { season_number: 3, episode_count: 10, air_date: '2024-10-18' },
        ],
      })
    }
    throw new Error(`意外的请求：${url}`)
  })
  try {
    const planRes = await itemsRoutes.request(`http://localhost/${sourceId}/seasons`, undefined, env)
    assert.equal(planRes.status, 200)
    const plan = await planRes.json()
    assert.equal(plan.currentSeason, 2)
    assert.equal(plan.seasons[2].suggestedTitle, '一年一度喜剧大赛')

    const addRes = await itemsRoutes.request(
      `http://localhost/${sourceId}/seasons`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seasons: [3] }),
      },
      env
    )
    assert.equal(addRes.status, 200)
    const added = await addRes.json()
    assert.equal(added.created[0].title, '一年一度喜剧大赛')
    assert.equal(added.created[0].season, 3)
  } finally {
    restore()
  }
})

test('批量删除与筛选 ID：按当前筛选取 ID，批量删除所选并忽略不存在的 ID', async () => {
  const db = createDb()
  const a = insertItem(db, { title: '电影 A', category: 'movie' })
  const b = insertItem(db, { title: '电影 B', category: 'movie' })
  const c = insertItem(db, { title: '剧集 C', category: 'series' })
  const env = { DB: db }

  const idsRes = await itemsRoutes.request('http://localhost/ids?category=movie', undefined, env)
  assert.equal(idsRes.status, 200)
  const { ids } = await idsRes.json()
  assert.deepEqual([...ids].sort((x, y) => x - y), [a, b].sort((x, y) => x - y))

  const delRes = await itemsRoutes.request(
    'http://localhost/batch-delete',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [a, b, 999999] }),
    },
    env
  )
  assert.equal(delRes.status, 200)
  assert.deepEqual(await delRes.json(), { ok: true, deleted: 2 })
  const remaining = await db.prepare('SELECT id FROM items ORDER BY id').all()
  assert.deepEqual(remaining.results.map((r) => r.id), [c])

  const emptyRes = await itemsRoutes.request(
    'http://localhost/batch-delete',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [] }),
    },
    env
  )
  assert.equal(emptyRes.status, 400)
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

test('自动补全 required_fields 缺失时拒绝写入任何字段', async () => {
  const db = createDb()
  const itemId = insertItem(db, { title: '无简介电影', category: 'movie' })
  const restore = stubFetch(async () => jsonResponse({ ...MOVIE_DETAILS, overview: '' }))
  try {
    const result = await applyAutofill(
      { DB: db, TMDB_API_KEY: 'test' }, db, itemId, 'tmdb', '456', ['overview'], false, undefined, 'movie', ['overview']
    )
    assert.equal(result.status, 422)
    const item = await db.prepare('SELECT overview, tmdb_id FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(item.overview, '')
    assert.equal(item.tmdb_id, null)
    const log = await db.prepare('SELECT count(*) AS n FROM autofill_log').first()
    assert.equal(log.n, 0)
  } finally {
    restore()
  }
})

test('自动补全外部请求期间重新读取条目，保留并发手工简介', async () => {
  const db = createDb()
  const itemId = insertItem(db, { title: '并发编辑', category: 'movie' })
  const restore = stubFetch(async () => {
    db.sqlite.prepare('UPDATE items SET overview = ?, updated_at = ? WHERE id = ?')
      .run('手工写的简介', '2026-12-23T01:00:00.000Z', itemId)
    return jsonResponse(MOVIE_DETAILS)
  })
  try {
    const result = await applyAutofill(
      { DB: db, TMDB_API_KEY: 'test' }, db, itemId, 'tmdb', '456', ['overview'], false, undefined, 'movie'
    )
    assert.ok(result.skipped.includes('overview'))
    const item = await db.prepare('SELECT overview FROM items WHERE id = ?').bind(itemId).first()
    assert.equal(item.overview, '手工写的简介')
  } finally {
    restore()
  }
})

test('D1 mock batch 遇到后续语句失败时回滚前序写入', async () => {
  const db = createDb()
  const itemId = insertItem(db, { title: '事务回滚' })
  await assert.rejects(db.batch([
    db.prepare('UPDATE items SET title = ? WHERE id = ?').bind('不应提交', itemId),
    db.prepare('INSERT INTO table_that_does_not_exist (value) VALUES (?)').bind('failure'),
  ]))
  const item = await db.prepare('SELECT title FROM items WHERE id = ?').bind(itemId).first()
  assert.equal(item.title, '事务回滚')
})

test('随机条目保留筛选语义并在空结果时返回 404', async () => {
  const db = createDb()
  insertItem(db, { title: '电影', category: 'movie' })
  const seriesId = insertItem(db, { title: '剧集', category: 'series' })
  const env = { DB: db }
  const selected = await itemsRoutes.request('http://localhost/random?category=series', undefined, env)
  assert.equal(selected.status, 200)
  assert.equal((await selected.json()).id, seriesId)
  const empty = await itemsRoutes.request('http://localhost/random?category=unknown', undefined, env)
  assert.equal(empty.status, 404)
})

test('筛选 ID 超过 10000 条时返回明确上限错误', async () => {
  const db = createDb()
  const now = new Date().toISOString()
  const insert = db.sqlite.prepare(
    `INSERT INTO items (title, category, status, regions, tags, authors, directors, actors, created_at, updated_at)
     VALUES (?, 'movie', 'want', '[]', '[]', '[]', '[]', '[]', ?, ?)`
  )
  for (let i = 0; i < 10001; i++) insert.run(`项目 ${i}`, now, now)
  const response = await itemsRoutes.request('http://localhost/ids', undefined, { DB: db })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /10000/)
})

test('批量加入清单只记录实际新增数量', async () => {
  const db = createDb()
  const first = insertItem(db, { title: '清单条目一' })
  const second = insertItem(db, { title: '清单条目二' })
  const now = new Date().toISOString()
  db.sqlite.prepare('INSERT INTO lists (name, description, created_at) VALUES (?, ?, ?)').run('测试清单', '', now)
  const env = { DB: db }

  const add = (itemIds) => listsRoutes.request(
    'http://localhost/1/items',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ item_ids: itemIds }),
    },
    env
  )

  const firstResponse = await add([first, second])
  assert.equal(firstResponse.status, 200)
  assert.deepEqual(await firstResponse.json(), { ok: true, added: 2 })

  const duplicateResponse = await add([first])
  assert.equal(duplicateResponse.status, 200)
  assert.deepEqual(await duplicateResponse.json(), { ok: true, added: 0 })

  const logs = await db.prepare(
    "SELECT detail FROM activity_log WHERE action = 'list_changed' ORDER BY id"
  ).all()
  assert.deepEqual(logs.results.map((row) => row.detail), ['向清单「测试清单」添加了 2 个条目'])
})

test('批量加入清单的关联与动态日志在同一事务中回滚', async () => {
  const db = createDb()
  const itemId = insertItem(db, { title: '事务清单条目' })
  const now = new Date().toISOString()
  db.sqlite.prepare('INSERT INTO lists (name, description, created_at) VALUES (?, ?, ?)').run('事务清单', '', now)
  db.sqlite.exec('DROP TABLE activity_log')

  const response = await listsRoutes.request(
    'http://localhost/1/items',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ item_ids: [itemId] }),
    },
    { DB: db }
  )
  assert.equal(response.status, 500)

  const links = await db.prepare('SELECT item_id FROM list_items WHERE list_id = 1').all()
  assert.deepEqual(links.results, [])
})
