import { useEffect, useRef, useState } from 'react'
import { Sparkles, Undo2 } from 'lucide-react'
import { api } from '../api'
import { AUTOFILL_FIELD_LABELS } from '../../shared/fields'
import type {
  AutofillCandidate,
  AutofillFieldOption,
  AutofillKind,
  AutofillSource,
  Item,
} from '../../shared/types'
import { seasonFromTitle } from '../../shared/season'
import { useCategories } from '../cat'
import { CoverImage, Modal } from './ui'
import { SeasonPicker } from './SeasonPicker'

type Step = 'search' | 'fields' | 'done' | 'undone'

const SOURCE_LABEL: Record<AutofillSource, string> = { tmdb: 'TMDB', bangumi: 'Bangumi' }
const KIND_LABEL: Record<AutofillKind, string> = { movie: '电影', tv: '剧集' }

export function AutofillDialog({
  item,
  open,
  onClose,
  onApplied,
}: {
  item: Item
  open: boolean
  onClose: () => void
  onApplied: () => void
}) {
  const cats = useCategories()
  const initialCaps = cats.capsOf(item.category)
  const [step, setStep] = useState<Step>('search')
  const [source, setSource] = useState<AutofillSource>(initialCaps.source)
  const [kind, setKind] = useState<AutofillKind>(initialCaps.tmdbKind)
  /** 本次结果是否来自「另一检索类型无结果后的自动改搜」；值为原检索类型 */
  const [fallbackFrom, setFallbackFrom] = useState<AutofillKind | null>(null)
  const [query, setQuery] = useState(item.title)
  const [candidates, setCandidates] = useState<AutofillCandidate[]>([])
  const [searched, setSearched] = useState(false)
  const [picked, setPicked] = useState<AutofillCandidate | null>(null)
  const [options, setOptions] = useState<{ available: AutofillFieldOption[]; filled: AutofillFieldOption[]; displayTitle: string } | null>(null)
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [applied, setApplied] = useState<string[] | null>(null)
  const [skipped, setSkipped] = useState<string[]>([])
  const [undone, setUndone] = useState<{ restored: string[]; skipped: string[] } | null>(null)
  const [logId, setLogId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 每次搜索/选候选/应用/撤回递增；晚到的旧响应直接丢弃 */
  const requestId = useRef(0)
  const sessionItemId = useRef<number | null>(null)

  // 只在打开新会话或切换条目时重置；补全标题后的详情刷新不能清掉本次撤回入口。
  useEffect(() => {
    if (!open) {
      sessionItemId.current = null
      return
    }
    if (sessionItemId.current === item.id) return
    sessionItemId.current = item.id
    requestId.current++
    const caps = cats.capsOf(item.category)
    setStep('search')
    setSource(caps.source)
    setKind(caps.tmdbKind)
    setFallbackFrom(null)
    setQuery(item.title)
    setCandidates([])
    setSearched(false)
    setPicked(null)
    setOptions(null)
    setChecked({})
    setApplied(null)
    setSkipped([])
    setUndone(null)
    setLogId(null)
    setBusy(false)
    setError('')
  }, [open, item.id, item.title, item.category])

  function handleClose() {
    requestId.current++
    setBusy(false)
    onClose()
  }

  function fail(e: unknown) {
    setError(e instanceof Error ? e.message : '请求失败')
    setBusy(false)
  }

  async function doSearch() {
    const id = ++requestId.current
    const src = source
    const requestedKind = src === 'tmdb' ? kind : undefined
    setBusy(true)
    setError('')
    setFallbackFrom(null)
    try {
      const d = await api.autofillPreview({
        item_id: item.id,
        source: src,
        kind: requestedKind,
        query: query || undefined,
      })
      if (id !== requestId.current) return
      if (d.kind) setKind(d.kind)
      setFallbackFrom(d.fallback && requestedKind ? requestedKind : null)
      setCandidates(d.candidates)
      setSearched(true)
      setBusy(false)
    } catch (e) {
      if (id !== requestId.current) return
      fail(e)
    }
  }

  async function pickCandidate(c: AutofillCandidate) {
    const id = ++requestId.current
    const src = source
    const candidateKind = src === 'tmdb' ? c.kind ?? kind : undefined
    if (candidateKind) setKind(candidateKind)
    setPicked(c)
    setBusy(true)
    setError('')
    try {
      const d = await api.autofillFields({
        item_id: item.id,
        source: src,
        kind: candidateKind,
        external_id: c.externalId,
        season: c.seasonNumber ?? undefined,
      })
      if (id !== requestId.current) return
      setOptions({ available: d.available, filled: d.filled, displayTitle: d.displayTitle })
      const init: Record<string, boolean> = {}
      for (const f of d.available) init[f.key] = true
      for (const f of d.filled) init[f.key] = false
      setChecked(init)
      setStep('fields')
      setBusy(false)
    } catch (e) {
      if (id !== requestId.current) return
      fail(e)
    }
  }

  async function doApply() {
    if (!picked || !options) return
    const id = ++requestId.current
    const src = source
    const candidate = picked
    const filledKeys = new Set(options.filled.map((f) => f.key))
    const fields = Object.keys(checked).filter((k) => checked[k])
    const overwrite = fields.some((k) => filledKeys.has(k))
    setBusy(true)
    setError('')
    try {
      const d = await api.autofillApply({
        item_id: item.id,
        source: src,
        kind: src === 'tmdb' ? candidate.kind ?? kind : undefined,
        external_id: candidate.externalId,
        season: candidate.seasonNumber ?? undefined,
        fields,
        overwrite,
      })
      onApplied()
      if (id !== requestId.current) return
      setApplied(Object.keys(d.applied).map((k) => AUTOFILL_FIELD_LABELS[k] ?? k))
      setSkipped(d.skipped)
      setLogId(d.logId)
      setStep('done')
      setBusy(false)
    } catch (e) {
      if (id !== requestId.current) return
      fail(e)
    }
  }

  async function doUndo() {
    if (logId === null) return
    const id = ++requestId.current
    setBusy(true)
    setError('')
    try {
      const d = await api.autofillUndo(logId)
      onApplied()
      if (id !== requestId.current) return
      setUndone(d)
      setStep('undone')
      setBusy(false)
    } catch (e) {
      if (id !== requestId.current) return
      fail(e)
    }
  }

  const effectiveKind: AutofillKind = picked?.kind ?? kind
  const effectiveSeason = source === 'tmdb' && effectiveKind === 'tv'
    ? seasonFromTitle(item.title) ?? item.season ?? picked?.seasonNumber
    : null

  // 检索类型与条目类别指向不同库时，应用会同步修正类别（与后端保持一致：仅 movie ↔ series）
  const targetCategory = effectiveKind === 'tv' ? 'series' : 'movie'
  const categoryFix =
    source === 'tmdb' &&
    (item.category === 'movie' || item.category === 'series') &&
    item.category !== targetCategory &&
    cats.all.some((c) => c.id === targetCategory && !c.hidden)
      ? targetCategory
      : null

  return (
    <Modal open={open} title="自动补全" onClose={handleClose} wide>
      {/* 数据源切换（切换后回到搜索步） */}
      <div className="mb-3 flex items-center gap-2 text-sm">
        <span className="label">数据源</span>
        {(['tmdb', 'bangumi'] as AutofillSource[]).map((s) => (
          <button
            key={s}
            className={`chip ${source === s ? 'chip-on' : ''}`}
            onClick={() => {
              if (source === s) return
              requestId.current++
              setSource(s)
              setStep('search')
              setCandidates([])
              setSearched(false)
              setFallbackFrom(null)
              setPicked(null)
              setOptions(null)
              setBusy(false)
              setError('')
            }}
          >
            {SOURCE_LABEL[s]}
          </button>
        ))}
        <span className="text-xs text-faint">默认只填空位；勾选「覆盖」可替换已有内容（可撤回）</span>
      </div>

      {source === 'tmdb' && (
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="label">检索类型</span>
          {(['movie', 'tv'] as AutofillKind[]).map((k) => (
            <button
              key={k}
              className={`chip ${kind === k ? 'chip-on' : ''}`}
              onClick={() => {
                if (kind === k) return
                requestId.current++
                setKind(k)
                setStep('search')
                setCandidates([])
                setSearched(false)
                setFallbackFrom(null)
                setPicked(null)
                setOptions(null)
                setBusy(false)
                setError('')
              }}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
          <span className="text-xs text-faint">
            按电影或剧集检索；与条目类别不一致时，应用会同步修正类别（可撤回）
          </span>
        </div>
      )}

      {step === 'search' && (
        <div>
          {effectiveSeason ? (
            <p className="mb-2 text-xs text-faint">
              该条目是第 {effectiveSeason} 季：搜索会自动忽略标题里的季号和（美版）这类说明，集数 / 年份按该季单独获取。
            </p>
          ) : null}
          <div className="mb-3 flex gap-2">
            <input
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !busy && doSearch()}
              placeholder={`在 ${SOURCE_LABEL[source]} 搜索`}
            />
            <button className="btn btn-primary shrink-0" disabled={busy || !query.trim()} onClick={doSearch}>
              <Sparkles className="h-4 w-4" />
              搜索
            </button>
          </div>
          {fallbackFrom && (
            <p className="mb-2 text-xs text-soft">
              在「{KIND_LABEL[fallbackFrom]}」中没有找到结果，以下是从「{KIND_LABEL[kind]}」中搜到的候选。
            </p>
          )}
          {candidates.length > 0 ? (
            <ul className="max-h-96 space-y-1.5 overflow-y-auto">
              {candidates.map((c) => (
                <li key={c.externalId}>
                  <button
                    className="flex w-full items-center gap-3 rounded-md border border-line px-2.5 py-2 text-left transition hover:border-brand/60"
                    onClick={() => pickCandidate(c)}
                  >
                    <CoverImage
                      title={c.title}
                      coverUrl={c.coverThumb ?? undefined}
                      className="h-16 w-11 shrink-0 rounded object-cover"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink">
                        {c.title || '(无中文标题)'}
                        {c.year ? <span className="ml-1 text-xs text-faint">{c.year}</span> : null}
                        {c.rating ? <span className="ml-1.5 text-xs text-brand">★ {c.rating.toFixed(1)}</span> : null}
                      </span>
                      {c.seasonEpisodeCount != null && (
                        <span className="mt-0.5 inline-flex items-center rounded border border-line px-1.5 py-0.5 text-[11px] text-soft">
                          第 {c.seasonNumber ?? item.season} 季 · {c.seasonEpisodeCount} {cats.capsOf(item.category).progressUnit}
                          {c.seasonYear ? ` · ${c.seasonYear} 年` : ''}
                        </span>
                      )}
                      {c.overview && <span className="block truncate text-xs text-faint">{c.overview}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : searched ? (
            <p className="py-4 text-center text-sm text-faint">没有找到候选，换个标题或数据源试试。</p>
          ) : (
            <p className="py-4 text-center text-sm text-faint">输入标题后搜索，候选来自 {SOURCE_LABEL[source]}</p>
          )}
        </div>
      )}

      {step === 'fields' && picked && options && (
        <div>
          <p className="mb-3 text-sm text-soft">
            匹配到：<span className="font-medium text-ink">{options.displayTitle || picked.title}</span>
            {picked.year ? <span className="text-faint">（{picked.year}）</span> : null}
          </p>
          {categoryFix && (
            <p className="mb-3 text-xs text-faint">
              检索类型为「{KIND_LABEL[effectiveKind]}」，应用时会把类别从
              「{cats.labelOf(item.category)}」同步为「{cats.labelOf(categoryFix)}」（可撤回）。
            </p>
          )}
          {effectiveSeason && item.season !== effectiveSeason && (
            <p className="mb-3 text-xs text-faint">
              应用该季信息时会同步记录季号 {effectiveSeason}，撤回时一并恢复。
            </p>
          )}
          <div className="mb-3 space-y-1.5">
            {options.available.map((f) => (
              <label
                key={f.key}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-2 text-sm hover:border-brand/50"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--brand)]"
                  checked={Boolean(checked[f.key])}
                  onChange={(e) => setChecked((prev) => ({ ...prev, [f.key]: e.target.checked }))}
                />
                <span className="text-ink">{f.label}</span>
                <span className="ml-auto max-w-56 truncate text-xs text-faint" title={f.preview}>
                  {f.preview}
                </span>
              </label>
            ))}
            {options.filled.map((f) => (
              <label
                key={f.key}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-2 text-sm transition hover:border-seal/60"
                title="勾选将覆盖你已填的内容（可撤回）"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--seal)]"
                  checked={Boolean(checked[f.key])}
                  onChange={(e) => setChecked((prev) => ({ ...prev, [f.key]: e.target.checked }))}
                />
                <span className="text-soft">{f.label}</span>
                <span className="ml-auto flex min-w-0 items-center justify-end gap-1.5 text-xs">
                  {f.current && f.current !== f.preview ? (
                    <>
                      <span
                        className="min-w-0 max-w-24 truncate text-faint line-through"
                        title={`当前：${f.current}`}
                      >
                        {f.current}
                      </span>
                      <span className="shrink-0 text-faint">→</span>
                      <span
                        className="min-w-0 max-w-36 truncate text-soft"
                        title={`将覆盖为：${f.preview}`}
                      >
                        {f.preview}
                      </span>
                    </>
                  ) : (
                    <span className="max-w-56 truncate text-faint" title={f.preview}>
                      {f.preview}
                    </span>
                  )}
                </span>
                <span className="shrink-0 rounded bg-seal/15 px-1.5 py-0.5 text-[11px] text-seal">覆盖</span>
              </label>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
            <button className="btn" onClick={() => setStep('search')}>
              返回重选
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !Object.values(checked).some(Boolean)}
              onClick={doApply}
            >
              <Sparkles className="h-4 w-4" />
              应用所选
            </button>
          </div>
        </div>
      )}

      {step === 'done' && (
        <div className="text-center">
          <Sparkles className="mx-auto mb-3 h-8 w-8 text-brand" />
          <p className="text-sm text-ink">
            {applied && applied.length > 0 ? (
              <>
                已填入：<span className="font-medium">{applied.join('、')}</span>
              </>
            ) : (
              '没有需要填入的字段。'
            )}
          </p>
          {skipped.length > 0 && (
            <p className="mt-1 text-xs text-faint">
              跳过：{skipped.map((k) => AUTOFILL_FIELD_LABELS[k] ?? k).join('、')}
            </p>
          )}
          {source === 'tmdb' && picked?.kind === 'tv' && (
            <SeasonPicker
              itemId={item.id}
              hideIfNoMissing
              onAdded={onApplied}
              className="mt-4 rounded-md border border-line p-3"
            />
          )}
          <div className="mt-5 flex justify-center gap-2">
            {logId !== null && (
              <button className="btn" disabled={busy} onClick={doUndo}>
                <Undo2 className="h-4 w-4" />
                撤回这次补全
              </button>
            )}
            <button className="btn btn-primary" onClick={handleClose}>
              完成
            </button>
          </div>
        </div>
      )}

      {step === 'undone' && undone && (
        <div className="text-center">
          <Undo2 className="mx-auto mb-3 h-8 w-8 text-brand" />
          <p className="text-sm text-ink">
            {undone.restored.length > 0 ? (
              <>
                已恢复：
                <span className="font-medium">
                  {undone.restored.map((k) => AUTOFILL_FIELD_LABELS[k] ?? k).join('、')}
                </span>
              </>
            ) : (
              '没有字段需要恢复（可能已被手动修改）。'
            )}
          </p>
          {undone.skipped.length > 0 && (
            <p className="mt-1 text-xs text-faint">
              跳过（撤回前已被手动修改）：
              {undone.skipped.map((k) => AUTOFILL_FIELD_LABELS[k] ?? k).join('、')}
            </p>
          )}
          <div className="mt-5 flex justify-center">
            <button className="btn btn-primary" onClick={handleClose}>
              完成
            </button>
          </div>
        </div>
      )}

      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
    </Modal>
  )
}
