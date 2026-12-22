import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, X } from 'lucide-react'
import { api } from '../../api'
import { useCategories } from '../../cat'
import type { AutofillKind, AutofillSource, BgmType, CategoryDef } from '../../../shared/types'
import { categoryCapabilities } from '../../../shared/categories'

/** 类别管理：改名 / 排序 / 隐藏 / 新增 / 删除（有条目的类别不可删） */
export function CategoryManager() {
  const { all, ready, error: loadError, reload } = useCategories()
  const qc = useQueryClient()
  const facetsQ = useQuery({ queryKey: ['facets'], queryFn: api.facets, staleTime: 5 * 60_000 })
  const counts = useMemo(
    () => new Map((facetsQ.data?.categories ?? []).map(([k, n]) => [k, n])),
    [facetsQ.data]
  )
  const [draft, setDraft] = useState<CategoryDef[] | null>(null)
  const [newLabel, setNewLabel] = useState('')
  const [error, setError] = useState('')
  const cats = draft ?? all

  const save = useMutation({
    mutationFn: () => api.saveCategories(cats),
    onSuccess: () => {
      setDraft(null)
      setError('')
      qc.invalidateQueries({ queryKey: ['settings'] })
      qc.invalidateQueries({ queryKey: ['facets'] })
      qc.invalidateQueries({ queryKey: ['stats'] })
    },
    onError: (e) => setError(e instanceof Error ? e.message : '保存失败'),
  })

  function move(i: number, dir: -1 | 1) {
    const list = [...cats]
    const j = i + dir
    if (j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j], list[i]]
    setDraft(list)
  }

  function patchAt(i: number, patch: Partial<CategoryDef>) {
    setDraft(cats.map((c, idx) => (idx === i ? { ...c, ...patch } : c)))
  }

  function removeAt(i: number) {
    const target = cats[i]
    if ((counts.get(target.id) ?? 0) > 0) {
      setError(`「${target.label}」下还有条目，只能隐藏不能删除`)
      return
    }
    setDraft(cats.filter((_, idx) => idx !== i))
  }

  function add() {
    const label = newLabel.trim()
    if (!label) return
    setDraft([...cats, { id: 'cat_' + Math.random().toString(36).slice(2, 8), label }])
    setNewLabel('')
  }

  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(all)
  const invalid = cats.some(
    (c) =>
      !c.label.trim() ||
      (c.progressUnit !== undefined && (!c.progressUnit.trim() || c.progressUnit.trim().length > 4))
  )

  if (loadError) {
    return (
      <section className="card p-5">
        <h2 className="serif mb-1 font-medium text-ink">类别管理</h2>
        <p className="text-sm text-danger">类别加载失败，暂时不能编辑。</p>
        <button className="btn mt-3" onClick={reload}>
          重试
        </button>
      </section>
    )
  }
  if (!ready) {
    return (
      <section className="card p-5">
        <h2 className="serif mb-1 font-medium text-ink">类别管理</h2>
        <p className="text-sm text-faint">类别加载中…</p>
      </section>
    )
  }

  return (
    <section className="card p-5">
      <h2 className="serif mb-1 font-medium text-ink">类别管理</h2>
      <p className="mb-4 text-xs text-faint">
        页签、记录表单、统计都跟着这份定义走。改名不影响已有条目；有条目的类别只能隐藏、不能删除。
        自动补全的数据源、检索类型和进度单位也按类别配置。
      </p>

      <ul className="mb-3 space-y-1.5">
        {cats.map((c, i) => {
          const caps = categoryCapabilities(c.id, c)
          return (
          <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-2.5 py-1.5">
            <div className="flex flex-col">
              <button className="cursor-pointer text-faint hover:text-brand disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="上移">
                <ArrowUp className="h-3 w-3" />
              </button>
              <button className="cursor-pointer text-faint hover:text-brand disabled:opacity-30" disabled={i === cats.length - 1} onClick={() => move(i, 1)} aria-label="下移">
                <ArrowDown className="h-3 w-3" />
              </button>
            </div>
            <input
              className="input h-8 w-28"
              value={c.label}
              maxLength={20}
              onChange={(e) => patchAt(i, { label: e.target.value })}
            />
            <span className="text-xs text-faint">{counts.get(c.id) ?? 0} 条</span>
            <button
              className={`chip ${c.finish ? 'chip-on' : ''}`}
              title="该类别是否使用「完结状态」字段（连载/完结/烂尾）"
              onClick={() => {
                setDraft(cats)
                patchAt(i, { finish: !c.finish })
              }}
            >
              完结
            </button>
            <button
              className={`chip ${c.author ? 'chip-on' : ''}`}
              title="该类别是否使用「作者」字段"
              onClick={() => {
                setDraft(cats)
                patchAt(i, { author: !c.author })
              }}
            >
              作者
            </button>
            <button
              className={`chip ${c.director ? 'chip-on' : ''}`}
              title="该类别是否使用「导演」字段"
              onClick={() => {
                setDraft(cats)
                patchAt(i, { director: !c.director })
              }}
            >
              导演
            </button>
            <button
              className={`chip ${c.actor ? 'chip-on' : ''}`}
              title="该类别是否使用「主演」字段"
              onClick={() => {
                setDraft(cats)
                patchAt(i, { actor: !c.actor })
              }}
            >
              主演
            </button>
            <button
              className={`chip ${c.hidden ? 'chip-on' : ''}`}
              title={c.hidden ? '已隐藏，点击恢复显示' : '点击隐藏（数据保留）'}
              onClick={() => {
                setDraft(cats)
                patchAt(i, { hidden: !c.hidden })
              }}
            >
              {c.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              {c.hidden ? '已隐藏' : '显示中'}
            </button>
            <button
              className="btn btn-danger ml-auto h-7 px-2"
              title={(counts.get(c.id) ?? 0) > 0 ? '还有条目，不能删除' : '删除该类别'}
              onClick={() => {
                setDraft(cats)
                removeAt(i)
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
            <div className="flex w-full flex-wrap items-center gap-2 border-t border-line/60 pt-1.5 text-xs">
              <label className="flex items-center gap-1">
                <span className="text-faint">补全源</span>
                <select
                  className="input h-7 w-24 text-xs"
                  value={caps.source}
                  onChange={(e) => patchAt(i, { autofillSource: e.target.value as AutofillSource })}
                >
                  <option value="tmdb">TMDB</option>
                  <option value="bangumi">Bangumi</option>
                </select>
              </label>
              {caps.source === 'tmdb' ? (
                <label className="flex items-center gap-1">
                  <span className="text-faint">检索类型</span>
                  <select
                    className="input h-7 w-24 text-xs"
                    value={caps.tmdbKind}
                    onChange={(e) => patchAt(i, { tmdbKind: e.target.value as AutofillKind })}
                  >
                    <option value="movie">电影</option>
                    <option value="tv">剧集</option>
                  </select>
                </label>
              ) : (
                <label className="flex items-center gap-1">
                  <span className="text-faint">Bangumi 类型</span>
                  <select
                    className="input h-7 w-24 text-xs"
                    value={c.bgmType ?? caps.bgmType ?? 'none'}
                    onChange={(e) =>
                      patchAt(i, { bgmType: e.target.value as BgmType | 'none' })
                    }
                  >
                    <option value="none">不限</option>
                    <option value="book">书籍</option>
                    <option value="anime">动画</option>
                    <option value="real">三次元</option>
                  </select>
                </label>
              )}
              <label className="flex items-center gap-1">
                <span className="text-faint">进度单位</span>
                <input
                  className="input h-7 w-14 text-xs"
                  value={c.progressUnit ?? caps.progressUnit}
                  maxLength={4}
                  onChange={(e) => patchAt(i, { progressUnit: e.target.value })}
                />
              </label>
            </div>
          </li>
          )
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input h-8 w-40"
          placeholder="新类别名，如 话剧"
          value={newLabel}
          maxLength={20}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button className="btn h-8" onClick={add} disabled={!newLabel.trim()}>
          <Plus className="h-3.5 w-3.5" />
          添加
        </button>
        {dirty && (
          <>
            <span className="ml-auto text-xs text-faint">有未保存的修改</span>
            {invalid && <span className="text-xs text-danger">类别名或进度单位不合法</span>}
            <button className="btn h-8" onClick={() => { setDraft(null); setError('') }}>
              放弃
            </button>
            <button className="btn btn-primary h-8" disabled={save.isPending || invalid} onClick={() => save.mutate()}>
              {save.isPending ? '保存中…' : '保存类别'}
            </button>
          </>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </section>
  )
}
