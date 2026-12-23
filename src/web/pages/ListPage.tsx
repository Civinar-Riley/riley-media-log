import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Download, LayoutGrid, List, ListChecks, Plus, Search, Trash2 } from 'lucide-react'
import { api, filtersToQuery } from '../api'
import { parseFilters } from '../../shared/filters'
import { STATUSES, STATUS_LABELS } from '../../shared/types'
import type { Item, ItemFilters } from '../../shared/types'
import { EmptyState, Loading, Modal, PageHeader, Pagination, RatingStars, StatusBadge, CategoryBadge } from '../components/ui'
import { ItemCard } from '../components/ItemCard'
import { useCategories } from '../cat'
import { LibraryFilters } from '../components/LibraryFilters'
import { clearedFilters } from '../components/filterState'
import { invalidateLibrary } from '../cache'

const SORT_OPTIONS = [
  ['created_at', '添加时间'],
  ['updated_at', '最近更新'],
  ['title', '标题'],
  ['year', '年份'],
  ['rating', '评分'],
  ['watched', '观看日期'],
] as const

/* ---------------- 列表视图行 ---------------- */

function ItemRow({
  item,
  selectable = false,
  selected = false,
  onToggleSelect,
}: {
  item: Item
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: () => void
}) {
  const navigate = useNavigate()
  return (
    <tr
      className="cursor-pointer border-t border-line transition hover:bg-muted/60"
      onClick={() => {
        if (selectable) onToggleSelect?.()
        else navigate(`/items/${item.id}`)
      }}
    >
      {selectable && (
        <td className="w-10 px-3 py-2.5">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--brand)]"
            checked={selected}
            aria-label={`选择 ${item.title}`}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleSelect?.()}
          />
        </td>
      )}
      <td className="max-w-56 px-3 py-2.5">
        {selectable ? (
          <span className="serif font-medium text-ink">{item.title}</span>
        ) : (
          <Link to={`/items/${item.id}`} onClick={(e) => e.stopPropagation()} className="serif font-medium text-ink hover:text-brand">
            {item.title}
          </Link>
        )}
        {item.season ? <span className="ml-1 text-xs text-faint">第{item.season}季</span> : null}
      </td>
      <td className="px-3 py-2.5">
        <CategoryBadge category={item.category} />
      </td>
      <td className="px-3 py-2.5 text-soft">{item.year ?? '—'}</td>
      <td className="px-3 py-2.5">
        <StatusBadge status={item.status} />
      </td>
      <td className="px-3 py-2.5">
        <RatingStars value={item.rating} />
      </td>
      <td className="max-w-40 truncate px-3 py-2.5 text-xs text-faint" title={item.tags.join('/')}>
        {item.tags.join('/') || '—'}
      </td>
      <td className="px-3 py-2.5 text-xs text-faint">{item.last_watched ?? '—'}</td>
    </tr>
  )
}

/* ---------------- 主页面 ---------------- */

const MAX_BULK_DELETE = 10_000
const CSV_EXPORT_LIMIT = 20_000

export default function ListPage() {
  const [sp, setSp] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const filters = useMemo(() => parseFilters(sp), [sp])
  const page = Math.max(1, Math.trunc(Number(sp.get('page')) || 1))
  // 每页条数（10 的倍数，默认 60；服务端上限 200）
  const pageSize = Math.max(10, Math.min(200, Math.trunc(Number(sp.get('page_size')) || 60)))
  const [view, setView] = useState<'grid' | 'table'>(() =>
    localStorage.getItem('rml-view') === 'table' ? 'table' : 'grid'
  )
  const [searchDraft, setSearchDraft] = useState({ query: filters.q ?? '', text: filters.q ?? '' })
  const searchText = searchDraft.query === (filters.q ?? '') ? searchDraft.text : filters.q ?? ''
  const restored = useRef(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())
  const [selectingAll, setSelectingAll] = useState(false)
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  const [bulkError, setBulkError] = useState('')
  const filterKey = filtersToQuery(filters) + `|${pageSize}`

  // 筛选条件变化时清空跨页保留的选择，避免误删当前不可见的条目
  useEffect(() => {
    setSelectedIds(new Set())
    setBulkError('')
    setConfirmBulkDelete(false)
  }, [filterKey])

  // 记住上次浏览状态：进入片单且 URL 无任何参数时，恢复完整筛选组合
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    if (![...sp.keys()].length) {
      const saved = localStorage.getItem('rml-last-view')
      if (saved) setSp(new URLSearchParams(saved), { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    localStorage.setItem(
      'rml-last-view',
      filtersToQuery(filters) + (pageSize !== 60 ? `&page_size=${pageSize}` : '')
    )
  }, [filters, pageSize])

  function setCategory(id: string | null) {
    patchFilters({ category: id ? [id] : [] })
  }

  const itemsQ = useQuery({
    queryKey: ['items', sp.toString()],
    queryFn: () => api.listItems(filters, page, pageSize),
    placeholderData: (prev) => prev,
  })
  const outOfRange = Boolean(itemsQ.data && itemsQ.data.total > 0 && itemsQ.data.items.length === 0)

  // 页码超过实际页数（手改 URL、删掉最后一页数据）时收敛到最后一页，避免误显示“空库”
  useEffect(() => {
    if (!itemsQ.data || itemsQ.isPlaceholderData) return
    const maxPage = Math.max(1, Math.ceil(itemsQ.data.total / pageSize))
    if (page <= maxPage) return
    const next = new URLSearchParams(sp)
    if (maxPage <= 1) next.delete('page')
    else next.set('page', String(maxPage))
    setSp(next, { replace: true })
  }, [itemsQ.data, itemsQ.isPlaceholderData, page, pageSize, sp, setSp])
  const facetsQ = useQuery({ queryKey: ['facets'], queryFn: api.facets, staleTime: 5 * 60_000 })
  const bulkDelete = useMutation({
    mutationFn: (ids: number[]) => api.deleteItems(ids),
    onMutate: () => setBulkError(''),
    onSuccess: () => {
      setConfirmBulkDelete(false)
      setSelectedIds(new Set())
      setSelectMode(false)
      invalidateLibrary(qc)
    },
    onError: (e) => setBulkError(e instanceof Error ? e.message : '批量删除失败'),
  })
  const statusCountsQ = useQuery({
    queryKey: ['status-counts', filters.category?.join(',') ?? ''],
    queryFn: () => api.statusCounts(filters.category ?? []),
    placeholderData: (prev) => prev,
  })
  const { visible: visibleCats } = useCategories()
  const catCounts = useMemo(
    () => new Map((facetsQ.data?.categories ?? []).map(([k, n]) => [k, n])),
    [facetsQ.data]
  )

  useEffect(() => {
    setSearchDraft({ query: filters.q ?? '', text: filters.q ?? '' })
  }, [filters.q])
  useEffect(() => {
    const query = searchText.trim()
    if (query === (filters.q ?? '')) return
    const t = setTimeout(() => {
      const next = { ...filters, q: query || undefined }
      const nsp = new URLSearchParams(filtersToQuery(next))
      const ps = sp.get('page_size')
      if (ps) nsp.set('page_size', ps)
      setSp(nsp, { replace: true })
    }, 350)
    return () => clearTimeout(t)
  }, [searchText, filters, sp, setSp])

  function patchFilters(patch: Partial<ItemFilters>) {
    const next = { ...filters, ...patch }
    const nsp = new URLSearchParams(filtersToQuery(next))
    // 改筛选时保留「每页条数」设置（页码照旧回到第 1 页）
    const ps = sp.get('page_size')
    if (ps) nsp.set('page_size', ps)
    setSp(nsp)
  }

  function clearFilters() {
    setSearchDraft({ query: '', text: '' })
    const next = new URLSearchParams(filtersToQuery(clearedFilters(filters)))
    const ps = sp.get('page_size')
    if (ps) next.set('page_size', ps)
    setSp(next)
  }

  function setSort(sort: ItemFilters['sort']) {
    patchFilters({ sort, order: filters.order })
  }

  const total = itemsQ.data?.total ?? 0
  const hasActiveFilters =
    (filters.category?.length ?? 0) > 0 ||
    (filters.status?.length ?? 0) > 0 ||
    (filters.regions?.length ?? 0) > 0 ||
    (filters.tags?.length ?? 0) > 0 ||
    (filters.authors?.length ?? 0) > 0 ||
    (filters.directors?.length ?? 0) > 0 ||
    (filters.actors?.length ?? 0) > 0 ||
    (filters.finish_status?.length ?? 0) > 0 ||
    filters.year_min !== undefined ||
    filters.year_max !== undefined ||
    filters.rating_min !== undefined ||
    filters.rating_max !== undefined ||
    filters.has_cover !== undefined ||
    filters.has_review !== undefined ||
    !!filters.channel ||
    !!filters.watched_from ||
    !!filters.watched_to ||
    filters.list_id !== undefined ||
    !!filters.q

  function setViewMode(v: 'grid' | 'table') {
    setView(v)
    localStorage.setItem('rml-view', v)
  }

  function toggleSelectMode() {
    setBulkError('')
    setConfirmBulkDelete(false)
    if (selectMode) {
      setSelectMode(false)
      setSelectedIds(new Set())
    } else {
      setSelectMode(true)
    }
  }

  function toggleSelected(id: number) {
    if (!selectedIds.has(id) && selectedIds.size >= MAX_BULK_DELETE) {
      setBulkError(`一次最多选择 ${MAX_BULK_DELETE.toLocaleString()} 条`)
      return
    }
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const pageItems = itemsQ.data?.items ?? []
  const pageIds = pageItems.map((item) => item.id)
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id))
  const selectedOutsidePage = [...selectedIds].some((id) => !pageIds.includes(id))

  function togglePageSelected() {
    if (!allPageSelected && selectedIds.size + pageIds.filter((id) => !selectedIds.has(id)).length > MAX_BULK_DELETE) {
      setBulkError(`一次最多选择 ${MAX_BULK_DELETE.toLocaleString()} 条`)
      return
    }
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allPageSelected) pageIds.forEach((id) => next.delete(id))
      else pageIds.forEach((id) => next.add(id))
      return next
    })
  }

  async function selectAllFiltered() {
    if (!total) return
    if (total > MAX_BULK_DELETE) {
      setBulkError(`筛选结果超过 ${MAX_BULK_DELETE.toLocaleString()} 条，请缩小范围后再全选`)
      return
    }
    setSelectingAll(true)
    setBulkError('')
    try {
      const d = await api.listItemIds(filters)
      setSelectedIds(new Set(d.ids))
    } catch (e) {
      setBulkError(e instanceof Error ? e.message : '选择失败')
    } finally {
      setSelectingAll(false)
    }
  }

  function changePage(p: number) {
    const nsp = new URLSearchParams(sp)
    if (p <= 1) nsp.delete('page')
    else nsp.set('page', String(p))
    setSp(nsp)
    window.scrollTo({ top: 0 })
  }

  function changePageSize(n: number) {
    const nsp = new URLSearchParams(sp)
    if (n === 60) nsp.delete('page_size')
    else nsp.set('page_size', String(n))
    nsp.delete('page') // 换每页条数后回到第 1 页
    setSp(nsp)
    window.scrollTo({ top: 0 })
  }

  const topPagination = total > 0 ? (
    <Pagination
      page={page}
      pageSize={pageSize}
      total={total}
      onPage={changePage}
      onPageSize={changePageSize}
      className="justify-end"
    />
  ) : undefined

  return (
    <div>
      <PageHeader
        title="片单"
        sub={itemsQ.isFetching ? '加载中…' : `共 ${total} 条记录`}
        right={
          <>
            {total > 0 && (
              <button
                className={`btn h-9 px-2.5 text-sm ${selectMode ? 'border-brand bg-brand-soft text-brand' : ''}`}
                onClick={toggleSelectMode}
                title={selectMode ? '退出批量选择' : '批量选择条目'}
              >
                <ListChecks className="h-4 w-4" />
                <span className="hidden sm:inline">{selectMode ? '退出选择' : '批量选择'}</span>
              </button>
            )}
            <a
              className="btn h-9 w-9 px-0"
              href={`/api/export.csv?${filtersToQuery(filters)}`}
              title="导出当前筛选为 CSV"
            >
              <Download className="h-4 w-4" />
            </a>
            <div className="flex overflow-hidden rounded-md border border-line">
              <button
                className={`flex h-9 w-9 items-center justify-center transition ${view === 'grid' ? 'bg-brand text-brand-ink' : 'bg-card text-faint hover:text-ink'}`}
                onClick={() => setViewMode('grid')}
                title="网格视图"
              >
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button
                className={`flex h-9 w-9 items-center justify-center transition ${view === 'table' ? 'bg-brand text-brand-ink' : 'bg-card text-faint hover:text-ink'}`}
                onClick={() => setViewMode('table')}
                title="列表视图"
              >
                <List className="h-4 w-4" />
              </button>
            </div>
            <button className="btn btn-primary hidden md:inline-flex" onClick={() => navigate('/new')}>
              <Plus className="h-4 w-4" />
              记一笔
            </button>
          </>
        }
      />
      {total > CSV_EXPORT_LIMIT && (
        <p className="mb-3 text-xs text-danger">
          当前筛选有 {total.toLocaleString()} 条，CSV 导出上限为 {CSV_EXPORT_LIMIT.toLocaleString()} 条；请缩小筛选范围后导出。
        </p>
      )}

      {/* 类别页签 */}
      <div className="mb-2.5 flex items-center gap-1.5 overflow-x-auto pb-1">
        <button
          onClick={() => setCategory(null)}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm transition ${
            !filters.category?.length ? 'bg-brand font-medium text-brand-ink' : 'text-soft hover:bg-muted'
          }`}
        >
          全部
          <span className="text-[11px] opacity-70">
            {Array.from(catCounts.values()).reduce((sum, n) => sum + n, 0)}
          </span>
        </button>
        {visibleCats.map((cd) => (
          <button
            key={cd.id}
            onClick={() => setCategory(cd.id)}
            className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm transition ${
              filters.category?.length === 1 && filters.category[0] === cd.id
                ? 'bg-brand font-medium text-brand-ink'
                : 'text-soft hover:bg-muted'
            }`}
          >
            {cd.label}
            <span className="text-[11px] opacity-70">{catCounts.get(cd.id) ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="观看状态">
        <button type="button" className={`btn h-8 px-2.5 text-xs ${!filters.status?.length ? 'border-brand/40 bg-brand-soft text-brand' : 'btn-ghost'}`} aria-pressed={!filters.status?.length} onClick={() => patchFilters({ status: [] })}>全部状态</button>
        {STATUSES.map((s) => {
          const active = filters.status?.includes(s) ?? false
          return (
            <button
              key={s}
              type="button"
              className={`btn h-8 px-2.5 text-xs ${active ? 'border-brand/40 bg-brand-soft text-brand' : 'btn-ghost'}`}
              aria-pressed={active}
              onClick={() => patchFilters({ status: active ? filters.status!.filter((v) => v !== s) : [...filters.status ?? [], s] })}
            >
              {STATUS_LABELS[s]}
              <span className="text-[11px] tabular-nums opacity-70">{statusCountsQ.data?.[s] ?? 0}</span>
            </button>
          )
        })}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative basis-full md:mr-auto md:max-w-md md:flex-1 md:basis-auto">
          <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-faint" />
          <input
            value={searchText}
            onChange={(e) => setSearchDraft({ query: filters.q ?? '', text: e.target.value })}
            placeholder="搜索标题 / 拼音"
            aria-label="搜索标题或拼音"
            className="input h-10 pl-9 text-base"
          />
        </label>
        <label className="ml-auto flex items-center gap-2 text-xs text-soft">
          排序
          <select aria-label="排序方式" className="input w-28" value={filters.sort} onChange={(e) => setSort(e.target.value as ItemFilters['sort'])}>
            {SORT_OPTIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        <button
          className="btn h-9 w-9 px-0"
          aria-label={filters.order === 'desc' ? '降序，点击改为升序' : '升序，点击改为降序'}
          title={filters.order === 'desc' ? '降序' : '升序'}
          onClick={() => patchFilters({ order: filters.order === 'desc' ? 'asc' : 'desc' })}
        >
          {filters.order === 'desc' ? <ArrowDownWideNarrow className="h-4 w-4" /> : <ArrowUpNarrowWide className="h-4 w-4" />}
        </button>
      </div>

      <LibraryFilters filters={filters} facets={facetsQ.data} loading={facetsQ.isPending} error={facetsQ.isError} onRetry={() => { void facetsQ.refetch() }} onChange={patchFilters} onClear={clearFilters} extra={topPagination} />

      {selectMode && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-brand/30 bg-brand-soft/40 px-3 py-2 text-sm">
          <span className="text-soft">
            已选 <b className="text-ink">{selectedIds.size}</b> 项
          </span>
          {pageIds.length > 0 && (
            <button type="button" className="btn h-8 px-2.5 text-xs" onClick={togglePageSelected}>
              {allPageSelected ? `取消本页（${pageIds.length}）` : `全选本页（${pageIds.length}）`}
            </button>
          )}
          {total > 0 && (
            <button
              type="button"
              className="btn h-8 px-2.5 text-xs"
              disabled={selectingAll || total > MAX_BULK_DELETE}
              title={total > MAX_BULK_DELETE ? `请缩小筛选范围至 ${MAX_BULK_DELETE.toLocaleString()} 条以内` : undefined}
              onClick={() => void selectAllFiltered()}
            >
              {selectingAll ? '选择中…' : total > MAX_BULK_DELETE ? '结果过多，无法全选' : `全选筛选结果（${total}）`}
            </button>
          )}
          {selectedIds.size > 0 && (
            <button
              type="button"
              className="btn btn-ghost h-8 px-2.5 text-xs"
              onClick={() => setSelectedIds(new Set())}
            >
              清空选择
            </button>
          )}
          {bulkError && <span className="text-xs text-danger">{bulkError}</span>}
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="btn h-8 px-2.5 text-xs" onClick={toggleSelectMode}>
              退出
            </button>
            <button
              type="button"
              className="btn btn-danger h-8 px-2.5 text-xs"
              disabled={selectedIds.size === 0 || bulkDelete.isPending}
              onClick={() => setConfirmBulkDelete(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除所选{selectedIds.size ? `（${selectedIds.size}）` : ''}
            </button>
          </div>
        </div>
      )}

      {itemsQ.isLoading ? (
        <Loading />
      ) : itemsQ.isError ? (
        <p className="py-16 text-center text-sm text-faint">条目加载失败，请刷新重试。</p>
      ) : outOfRange ? (
        <Loading />
      ) : itemsQ.data && itemsQ.data.items.length > 0 ? (
        view === 'grid' ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {itemsQ.data.items.map((item, i) => (
              <ItemCard
                key={item.id}
                item={item}
                index={i}
                selectable={selectMode}
                selected={selectedIds.has(item.id)}
                onToggleSelect={() => toggleSelected(item.id)}
              />
            ))}
          </div>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[768px] text-sm">
              <thead>
                <tr className="text-left text-xs text-faint">
                  {selectMode && (
                    <th className="w-10 px-3 py-2.5 font-medium">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--brand)]"
                        checked={allPageSelected}
                        onChange={togglePageSelected}
                        aria-label="全选本页"
                      />
                    </th>
                  )}
                  <th className="px-3 py-2.5 font-medium">标题</th>
                  <th className="px-3 py-2.5 font-medium">类别</th>
                  <th className="px-3 py-2.5 font-medium">年份</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">评分</th>
                  <th className="px-3 py-2.5 font-medium">标签</th>
                  <th className="px-3 py-2.5 font-medium">最近观看</th>
                </tr>
              </thead>
              <tbody>
                {itemsQ.data.items.map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    selectable={selectMode}
                    selected={selectedIds.has(item.id)}
                    onToggleSelect={() => toggleSelected(item.id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <EmptyState
          title={hasActiveFilters ? '没有符合筛选的条目' : '这里还空着'}
          hint={hasActiveFilters ? '换个条件试试，或清空筛选看全部。' : '点右上角「记一笔」开始记录，或者把已有的存量资料导入进来。'}
          action={
            hasActiveFilters ? (
              <button className="btn" onClick={clearFilters}>
                清空筛选
              </button>
            ) : (
              <button className="btn btn-primary" onClick={() => navigate('/new')}>
                <Plus className="h-4 w-4" />
                记一笔
              </button>
            )
          }
        />
      )}

      {itemsQ.data && (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={changePage}
          onPageSize={changePageSize}
        />
      )}

      <Modal
        open={confirmBulkDelete}
        title="批量删除条目"
        onClose={() => {
          if (!bulkDelete.isPending) setConfirmBulkDelete(false)
        }}
      >
        <p className="text-sm text-soft">
          确定删除所选 <span className="font-medium text-ink">{selectedIds.size}</span> 条记录吗？观看流水、动态和清单关联也会一并删除，此操作不可撤销。
        </p>
        {selectedOutsidePage && (
          <p className="mt-2 text-xs text-faint">已选条目包含其他分页中的记录。</p>
        )}
        {bulkError && <p className="mt-2 text-sm text-danger">{bulkError}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" disabled={bulkDelete.isPending} onClick={() => setConfirmBulkDelete(false)}>
            再想想
          </button>
          <button
            className="btn border-danger bg-danger text-white hover:opacity-90"
            disabled={bulkDelete.isPending || selectedIds.size === 0}
            onClick={() => bulkDelete.mutate([...selectedIds])}
          >
            {bulkDelete.isPending ? '删除中…' : `确认删除（${selectedIds.size}）`}
          </button>
        </div>
      </Modal>
    </div>
  )
}
