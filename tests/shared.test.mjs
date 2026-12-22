import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFilters } from '../src/shared/filters.ts'
import { seasonFromTitle, seasonTitleFollowingStyle, stripSeasonMarker } from '../src/shared/season.ts'
import { categoryCapabilities, findCategoryCapabilities } from '../src/shared/categories.ts'
import {
  AUTOFILL_FIELDS,
  FILTER_ARRAY_FIELDS,
  ITEM_FIELDS,
  ITEM_FIELD_LABELS,
  STATS_FIELDS,
  VALUE_FIELDS,
  isArrayField,
} from '../src/shared/fields.ts'
import { bgmSubjectType } from '../src/worker/autofill/bangumi.ts'

test('季号解析：中文数字 / 阿拉伯数字 / Season / 不误伤型号', () => {
  assert.equal(seasonFromTitle('某剧 第2季'), 2)
  assert.equal(seasonFromTitle('某剧 第（01）季'), 1)
  assert.equal(seasonFromTitle('某剧 第十二季'), 12)
  assert.equal(seasonFromTitle('某剧 第二十三季'), 23)
  assert.equal(seasonFromTitle('Show Season 3'), 3)
  assert.equal(seasonFromTitle('Galaxy S23'), null)
  assert.equal(seasonFromTitle('某剧 第0季'), null)
  assert.equal(stripSeasonMarker('某剧 第2季'), '某剧')
  assert.equal(stripSeasonMarker('某剧（第2季）'), '某剧')
  assert.equal(stripSeasonMarker('某剧'), '某剧')
})

test('季标题沿用原标题写法：补零 / 括号 / 空格 / Season', () => {
  assert.equal(seasonTitleFollowingStyle('某剧', 3, '某剧 第2季'), '某剧 第3季')
  assert.equal(seasonTitleFollowingStyle('某剧', 2, '某剧 第（01）季'), '某剧 第（02）季')
  assert.equal(seasonTitleFollowingStyle('某剧', 11, '某剧 第（01）季'), '某剧 第（11）季')
  assert.equal(seasonTitleFollowingStyle('某剧', 4, '某剧 第 3 季'), '某剧 第 4 季')
  assert.equal(seasonTitleFollowingStyle('Show', 3, 'Show Season 2'), 'Show Season 3')
  assert.equal(seasonTitleFollowingStyle('某剧', 3, '某剧 第二季'), '某剧 第3季')
  assert.equal(seasonTitleFollowingStyle('某剧', 2, '某剧'), '某剧 第2季')
  assert.equal(seasonTitleFollowingStyle('一年一度喜剧大赛', 3, '一年一度喜剧大赛', 2), '一年一度喜剧大赛')
  assert.equal(seasonTitleFollowingStyle('整剧条目', 2, '整剧条目', null), '整剧条目 第2季')
})

test('筛选参数解析：CSV、含逗号 JSON、白名单、默认排序与日期校验', () => {
  const filters = parseFilters(
    new URLSearchParams(
      'q= 三体 &category=drama,scifi&status=done,bad&tags=["科幻,硬核","小说"]&tag_mode=all&sort=year&order=asc&watched_from=2024-01-02&watched_to=2024/01/03&rating_min=3.8'
    )
  )
  assert.equal(filters.q, '三体')
  assert.deepEqual(filters.category, ['drama', 'scifi'])
  assert.deepEqual(filters.status, ['done'])
  assert.deepEqual(filters.tags, ['科幻,硬核', '小说'])
  assert.equal(filters.tag_mode, 'all')
  assert.equal(filters.sort, 'year')
  assert.equal(filters.order, 'asc')
  assert.equal(filters.watched_from, '2024-01-02')
  assert.equal(filters.watched_to, undefined)
  assert.equal(filters.rating_min, 3)

  const fallback = parseFilters(new URLSearchParams('sort=nope&order=sideways'))
  assert.equal(fallback.sort, 'created_at')
  assert.equal(fallback.order, 'desc')
})

test('类别能力：默认六类兜底、自定义覆盖、未知类别回退', () => {
  const movie = categoryCapabilities('movie')
  assert.equal(movie.source, 'tmdb')
  assert.equal(movie.tmdbKind, 'movie')
  assert.equal(movie.progressUnit, '集')

  const novel = categoryCapabilities('novel')
  assert.equal(novel.source, 'bangumi')
  assert.equal(novel.bgmType, 'book')
  assert.equal(novel.progressUnit, '章')

  const custom = categoryCapabilities('theatre', {
    id: 'theatre',
    label: '话剧',
    autofillSource: 'bangumi',
    bgmType: 'real',
    progressUnit: '幕',
  })
  assert.equal(custom.source, 'bangumi')
  assert.equal(custom.bgmType, 'real')
  assert.equal(custom.progressUnit, '幕')

  const unknown = categoryCapabilities('podcast')
  assert.equal(unknown.source, 'tmdb')
  assert.equal(unknown.tmdbKind, 'tv')
  assert.equal(unknown.progressUnit, '集')

  const list = findCategoryCapabilities(
    [{ id: 'series', label: '剧集', autofillSource: 'bangumi', bgmType: 'anime' }],
    'series'
  )
  assert.equal(list.source, 'bangumi')
  assert.equal(list.tmdbKind, 'tv')

  const unrestricted = categoryCapabilities('anime', { id: 'anime', label: '动漫', bgmType: 'none' })
  assert.equal(unrestricted.bgmType, undefined)
})

test('字段注册表自洽：键唯一、标签齐全、派生清单与功能开关一致', () => {
  const keys = ITEM_FIELDS.map((f) => f.key)
  assert.equal(new Set(keys).size, keys.length)
  for (const f of ITEM_FIELDS) assert.ok(f.label.trim(), `${f.key} 缺少标签`)

  assert.ok(ITEM_FIELD_LABELS.regions === '地区')
  assert.equal(isArrayField('tags'), true)
  assert.equal(isArrayField('title'), false)
  assert.deepEqual(
    [...FILTER_ARRAY_FIELDS.map((f) => f.key)].sort(),
    ['actors', 'authors', 'directors', 'regions', 'tags']
  )
  for (const f of FILTER_ARRAY_FIELDS) {
    assert.ok(f.array && f.facetKey && f.statsKey, `${f.key} 缺少筛选派生所需的元数据`)
  }
  assert.ok(VALUE_FIELDS.some((f) => f.key === 'channel' && f.facetKey === 'channels'))
  assert.ok(VALUE_FIELDS.every((f) => f.facetKey))
  assert.ok(STATS_FIELDS.every((f) => f.statsKey))
  assert.deepEqual(
    [...AUTOFILL_FIELDS].sort(),
    [
      'actors',
      'authors',
      'cover_url',
      'directors',
      'episode_count',
      'external_rating',
      'overview',
      'regions',
      'tags',
      'title',
      'year',
    ]
  )
})

test('Bangumi 类型映射：书籍 / 动画 / 三次元 / 不限', () => {
  assert.equal(bgmSubjectType('book'), 1)
  assert.equal(bgmSubjectType('anime'), 2)
  assert.equal(bgmSubjectType('real'), 6)
  assert.equal(bgmSubjectType(undefined), undefined)
})
