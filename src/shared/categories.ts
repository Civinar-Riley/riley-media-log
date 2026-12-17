// 类别能力：自动补全数据源、TMDB 检索类型、Bangumi 条目类型与进度单位
// 类别定义里显式配置优先；旧数据或未配置字段时按默认类别兜底。
import type { AutofillKind, AutofillSource, BgmType, CategoryDef } from './types'

export interface CategoryCapabilities {
  source: AutofillSource
  tmdbKind: AutofillKind
  bgmType?: BgmType
  progressUnit: string
}

const DEFAULT_BY_ID: Record<string, Partial<CategoryCapabilities>> = {
  movie: { source: 'tmdb', tmdbKind: 'movie', progressUnit: '集' },
  series: { source: 'tmdb', tmdbKind: 'tv', progressUnit: '集' },
  anime: { source: 'bangumi', bgmType: 'anime', progressUnit: '集' },
  variety: { source: 'tmdb', tmdbKind: 'tv', progressUnit: '期' },
  novel: { source: 'bangumi', bgmType: 'book', progressUnit: '章' },
  manga: { source: 'bangumi', bgmType: 'book', progressUnit: '话' },
}

const FALLBACK: CategoryCapabilities = {
  source: 'tmdb',
  tmdbKind: 'tv',
  progressUnit: '集',
}

export function categoryCapabilities(categoryId: string, def?: CategoryDef | null): CategoryCapabilities {
  const base = DEFAULT_BY_ID[categoryId] ?? {}
  const bgmType = def?.bgmType === 'none' ? undefined : def?.bgmType ?? base.bgmType
  return {
    source: def?.autofillSource ?? base.source ?? FALLBACK.source,
    tmdbKind: def?.tmdbKind ?? base.tmdbKind ?? FALLBACK.tmdbKind,
    bgmType,
    progressUnit: def?.progressUnit?.trim() || base.progressUnit || FALLBACK.progressUnit,
  }
}

export function findCategoryCapabilities(
  categories: CategoryDef[],
  categoryId: string
): CategoryCapabilities {
  return categoryCapabilities(categoryId, categories.find((c) => c.id === categoryId))
}
