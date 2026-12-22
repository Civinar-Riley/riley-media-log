import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { api } from '../api'
import { invalidateLibrary } from '../cache'
import type { AddSeasonsResult, SeriesSeasonOption } from '../../shared/types'
import { CoverImage } from './ui'

function defaultChecked(
  seasons: SeriesSeasonOption[],
  currentSeason: number | null
): Record<number, boolean> {
  const init: Record<number, boolean> = {}
  for (const s of seasons) {
    if (s.existingItemId || s.seasonNumber === currentSeason) continue
    // 已开播且有集数的季默认勾选；未开播 / 暂无集数的季显示但不默认勾
    init[s.seasonNumber] = s.released && (s.episodeCount ?? 0) > 0
  }
  return init
}

/** 剧集其他季选择器：列表来自 TMDB，可勾选缺失季批量添加 */
export function SeasonPicker({
  itemId,
  hideIfNoMissing = false,
  className = '',
  onAdded,
}: {
  itemId: number
  hideIfNoMissing?: boolean
  className?: string
  onAdded?: () => void
}) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['item-seasons', itemId], queryFn: () => api.itemSeasons(itemId) })
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [result, setResult] = useState<AddSeasonsResult | null>(null)
  const [error, setError] = useState('')

  const plan = q.data
  const currentSeason = plan?.currentSeason ?? null
  const missing = useMemo(
    () =>
      (plan?.seasons ?? []).filter(
        (s) => s.seasonNumber !== currentSeason && s.existingItemId === null
      ),
    [plan, currentSeason]
  )

  useEffect(() => {
    if (!plan) return
    setChecked(defaultChecked(plan.seasons, plan.currentSeason))
  }, [plan])

  useEffect(() => {
    setResult(null)
    setError('')
  }, [itemId])

  const add = useMutation({
    mutationFn: (seasons: number[]) => api.addItemSeasons(itemId, seasons),
    onMutate: () => setError(''),
    onSuccess: (d) => {
      setResult(d)
      qc.invalidateQueries({ queryKey: ['item-seasons', itemId] })
      invalidateLibrary(qc)
      onAdded?.()
    },
    onError: (e) => setError(e instanceof Error ? e.message : '添加失败'),
  })

  const selected = Object.keys(checked)
    .filter((k) => checked[Number(k)])
    .map(Number)
    .sort((a, b) => a - b)

  if (hideIfNoMissing && (q.isLoading || q.isError)) return null
  if (hideIfNoMissing && plan && missing.length === 0 && !result) return null

  if (q.isLoading) {
    return (
      <div className={`text-sm text-faint ${className}`}>
        <p>正在读取其他季信息…</p>
      </div>
    )
  }
  if (q.isError || !plan) {
    return (
      <div className={`space-y-2 text-sm ${className}`}>
        <p className="text-danger">
          {q.error instanceof Error ? q.error.message : '其他季信息加载失败'}
        </p>
        <button className="btn h-8" onClick={() => void q.refetch()}>
          重试
        </button>
      </div>
    )
  }

  const resetDefault = () => setChecked(defaultChecked(plan.seasons, plan.currentSeason))
  const selectAllMissing = () => {
    const next: Record<number, boolean> = {}
    for (const s of plan.seasons) {
      if (s.existingItemId || s.seasonNumber === plan.currentSeason) continue
      next[s.seasonNumber] = true
    }
    setChecked(next)
  }

  return (
    <div className={`space-y-3 text-left ${className}`}>
      <p className="text-sm text-soft">
        《{plan.seriesTitle}》
        {plan.currentSeason ? `当前记录第 ${plan.currentSeason} 季` : ''}
        {missing.length > 0 ? `，还有 ${missing.length} 季未收录` : '，各季都已收录'}
      </p>

      {plan.seasons.length === 0 ? (
        <p className="text-sm text-faint">TMDB 未提供该剧的分季信息。</p>
      ) : (
        <ul className="max-h-80 space-y-1.5 overflow-y-auto">
          {plan.seasons.map((s) => {
            const isCurrent = s.seasonNumber === plan.currentSeason
            const isExisting = s.existingItemId !== null
            const disabled = isCurrent || isExisting
            const meta = [
              s.year ? `${s.year}` : '',
              s.episodeCount ? `${s.episodeCount} ${plan.progressUnit || '集'}` : '',
              !s.released ? '未开播' : '',
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <li
                key={s.seasonNumber}
                className={`flex items-center gap-2.5 rounded-md border border-line px-2.5 py-2 ${
                  disabled ? 'opacity-75' : ''
                }`}
              >
                <CoverImage
                  title={s.suggestedTitle}
                  coverUrl={s.coverUrl ?? undefined}
                  className="h-12 w-8 shrink-0 rounded object-cover"
                />
                <label className={`flex min-w-0 flex-1 items-start gap-2 ${disabled ? '' : 'cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--brand)]"
                    disabled={disabled}
                    checked={!disabled && Boolean(checked[s.seasonNumber])}
                    onChange={(e) =>
                      setChecked((prev) => ({ ...prev, [s.seasonNumber]: e.target.checked }))
                    }
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">第 {s.seasonNumber} 季</span>
                    {meta && <span className="block text-xs text-faint">{meta}</span>}
                    <span className="block truncate text-xs text-faint">
                      {isCurrent
                        ? '当前条目'
                        : isExisting
                          ? `已收录${s.existingTitle && s.existingTitle !== s.suggestedTitle ? `：${s.existingTitle}` : ''}`
                          : s.suggestedTitle}
                    </span>
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}

      {missing.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="btn btn-primary"
            disabled={add.isPending || selected.length === 0}
            onClick={() => add.mutate(selected)}
          >
            <Plus className="h-4 w-4" />
            {add.isPending ? '添加中…' : `添加所选${selected.length ? `（${selected.length}）` : ''}`}
          </button>
          <button className="btn h-8" disabled={add.isPending} onClick={resetDefault}>
            恢复默认
          </button>
          <button className="btn h-8" disabled={add.isPending} onClick={selectAllMissing}>
            全选未收录
          </button>
        </div>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}
      {result && (
        <p className="text-sm text-soft">
          {result.created.length > 0
            ? `已添加 ${result.created.length} 季：${result.created.map((i) => i.title).join('、')}`
            : '没有新增条目'}
          {result.skipped.length > 0 &&
            `；跳过 ${result.skipped.map((x) => `第${x.seasonNumber}季（${x.reason}）`).join('、')}`}
        </p>
      )}
    </div>
  )
}
