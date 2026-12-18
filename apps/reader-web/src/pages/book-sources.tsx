import { FailedSearchSources } from '../components/failed-search-sources.tsx'
import { usePageNavigation } from '../lib/use-page-resource.ts'
import { EmptyState } from '../components/empty-state.tsx'
import { SearchX } from 'lucide-react'
import { DismissibleMessage } from '../components/dismissible-message.tsx'
import { PageHeader } from '../components/page-header.tsx'
import { usePageLoadEffect } from '../lib/use-page-resource.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { normalizeIdentity, sameBookIdentity } from '../../shared/book-identity.ts'
import type { BookReadingInfo } from '../../shared/book-details.ts'
import type { BookSourceItem, BookSourcesResponse } from '../../shared/book-sources.ts'
import { PageBackButton } from '../components/page-back-button.tsx'
import { LoadingState } from '../components/loading-state.tsx'
import { FloatingMessage } from '../components/floating-message.tsx'
import { PrecisionToggle } from '../components/precision-toggle.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Sheet } from '../components/ui/sheet.tsx'
import { apiFetch, type ApiToc, type ApiTocChapter, type ApiEdition, type ApiPosition } from '../lib/api.ts'
import { useBookCache } from '../lib/book-cache-context.tsx'
import { loadBookSnapshot } from '../lib/book-cache.ts'
import { pageReturnState, readingEntryState } from '../lib/page-navigation.ts'
import { useBookSearch } from '../lib/use-book-search.ts'
import { normalizeChapterText } from '../lib/reader-interactions.ts'
import { fallbackChapterForPosition } from '../lib/source-position.ts'
import { groupBookSourcesByDomain } from '../lib/book-source-groups.ts'
import { formatSourceRuleDateTime } from '../lib/time-format.ts'
import { compareSourceManagementOrder, selectOneSourcePerDomain, sourceDomainInfo } from '../../shared/source-domain.ts'
import type { ReadingSourceSummary } from '../../shared/source-management.ts'
import type { RefreshShelfChaptersResponse } from '../../shared/shelf-chapters.ts'

function sourceEntryKey(sourceId: string, sourceFingerprint: string, bookUrl: string) {
  return JSON.stringify([sourceId, sourceFingerprint, bookUrl])
}

export function BookSourcesPage() {
  const navigation = usePageNavigation()
  const { bookId = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const cache = useBookCache()
  const [visibleCount, setVisibleCount] = useState(50)
  const [book, setBook] = useState<BookReadingInfo['book'] | null>(null)
  const [data, setData] = useState<BookSourcesResponse | null>(null)
  const [keyword, setKeyword] = useState('')
  const [precision, setPrecision] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const [switchingSourceId, setSwitchingSourceId] = useState<string | null>(null)
  const [managedSources, setManagedSources] = useState<ReadingSourceSummary[]>([])
  const [pendingSwitch, setPendingSwitch] = useState<PendingSourceSwitch | null>(null)
  const [retry, setRetry] = useState(0)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [itemSearchError, setItemSearchError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshingSourceId, setRefreshingSourceId] = useState<string | null>(null)
  const [refreshedTitles, setRefreshedTitles] = useState<Record<string, string>>({})
  const [choosingChapter, setChoosingChapter] = useState(false)
  const [chapterFilter, setChapterFilter] = useState('')
  const [switchError, setSwitchError] = useState('')
  const listOrderRef = useRef<{ domains: string[]; versions: Map<string, string[]> } | null>(null)
  const loadedDomains = useRef(new Set<string>())
  const targetedSourceRef = useRef<string | null>(null)
  const refreshControllerRef = useRef<AbortController | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const { failedSources, sourceSummaries, candidates, candidateSearchId, searchId, status, message, progress, cancellationPending, isTargetedSearch, search, replaceSearch, cancelAndWait, cancel, resume } = useBookSearch()
  const prefix = '/books/' + encodeURIComponent(bookId)
  const displayedSources = useMemo(() => [...new Map([...sourceSummaries, ...managedSources].map((source) => [source.sourceId, source])).values()], [sourceSummaries, managedSources])
  const managedSourceById = useMemo(() => new Map(displayedSources.map((source) => [source.sourceId, source])), [displayedSources])
  const accountDefaults = useMemo(() => new Map(selectOneSourcePerDomain(displayedSources.filter((source) => source.enabled), compareSourceManagementOrder).map((source) => [sourceDomainInfo(source.sourceId).key, source])), [displayedSources])
  const matchingResults = useMemo(() => {
    return candidates.flatMap((item, index) => {
      if (book === null) return []
      const matches = book.author?.trim().length && book.author !== '作者未知'
        ? sameBookIdentity(book.name, book.author, item.candidate.name, item.candidate.author)
        : normalizeIdentity(book.name) === normalizeIdentity(item.candidate.name ?? '')
      if (!matches) return []
      return [{ item, index }]
    })
  }, [book, candidates])
  const sortedSourceGroups = useMemo(() => groupBookSourcesByDomain(displayedSources, data?.sources ?? [], matchingResults.map(({ item, index }) => ({ sourceId: item.sourceId, lastChapter: item.candidate.lastChapter, searchDurationMs: item.searchDurationMs, index, item })), data?.activeEditionKey), [data, displayedSources, matchingResults])

  // 定向搜索只更新内容，沿用点击前的分组与实现顺序，避免耗时和默认版本变化移动列表。
  const order = listOrderRef.current
  const bookSourceGroups = order === null ? sortedSourceGroups : [...sortedSourceGroups]
    .sort((left, right) => order.domains.indexOf(left.domainKey) - order.domains.indexOf(right.domainKey))
    .map((group) => ({ ...group, versions: [...group.versions].sort((left, right) => (order.versions.get(group.domainKey)?.indexOf(left.source.sourceId) ?? -1) - (order.versions.get(group.domainKey)?.indexOf(right.source.sourceId) ?? -1)) }))

  const groupedSourceIds = new Set(bookSourceGroups.flatMap((group) => group.versions.map(({ source }) => source.sourceId)))
  const ungroupedResults = matchingResults.filter(({ item }) => !groupedSourceIds.has(item.sourceId)).sort((left, right) => Number(Boolean(right.item.candidate.lastChapter?.trim())) - Number(Boolean(left.item.candidate.lastChapter?.trim())) || (left.item.searchDurationMs ?? Infinity) - (right.item.searchDurationMs ?? Infinity))
  const visibleSourceGroups = bookSourceGroups.slice(0, visibleCount)
  const refreshTargets = new Map<string, { sourceId: string; resolve: (signal: AbortSignal) => Promise<string> }>()
  function addSearchRefreshTargets(results: typeof matchingResults) {
    for (const { item, index } of results) {
      const key = sourceEntryKey(item.sourceId, item.sourceFingerprint, item.candidate.bookUrl)
      if (!refreshTargets.has(key)) refreshTargets.set(key, { sourceId: item.sourceId, resolve: (signal) => resolveSearchEdition(item, index, signal) })
    }
  }
  function addGroupRefreshTargets(groups: typeof bookSourceGroups) {
    for (const group of groups) {
      for (const version of group.versions) {
        for (const item of version.items) {
          const key = sourceEntryKey(item.sourceId, item.sourceFingerprint, item.bookUrl)
          if (!refreshTargets.has(key)) refreshTargets.set(key, { sourceId: item.sourceId, resolve: (signal) => resolveSourceEdition(item, signal) })
        }
        addSearchRefreshTargets(version.searchResults)
      }
    }
  }
  // 先按当前列表的顺序刷新，再处理尚未展开分页的分组。
  addGroupRefreshTargets(visibleSourceGroups)
  addSearchRefreshTargets(ungroupedResults)
  addGroupRefreshTargets(bookSourceGroups.slice(visibleCount))

  useEffect(() => {
    const controller = new AbortController(); controllerRef.current = controller
    setOpening(null); setSwitchingSourceId(null); setPendingSwitch(null); setRefreshing(false); setRefreshingSourceId(null)
    return () => {
      controller.abort()
      refreshControllerRef.current?.abort()
      refreshControllerRef.current = null
    }
  }, [prefix])
  usePageLoadEffect((settle) => {
    const controller = new AbortController()
    setError(''); setNotice('')
    loadedDomains.current.clear()
    setExpandedGroups((current) => Object.fromEntries(Object.keys(current).map((domain) => [domain, false])))
    // 页面内写入由操作处理器更新，避免搜索启用书源触发整页重载。
    void Promise.all([
      apiFetch<BookReadingInfo>('/api' + prefix + '/reading-info', { signal: controller.signal }),
      apiFetch<BookSourcesResponse>('/api' + prefix + '/sources', { signal: controller.signal }),
    ]).then(([details, sources]) => {
      if (controller.signal.aborted) return
      setBook(details.book); setData(sources); setManagedSources(sources.sourceSummaries ?? []); setKeyword((previous) => previous || details.book.name)
    }).catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '书源加载失败') })
      .finally(() => { if (!controller.signal.aborted) settle() })
    return () => controller.abort()
  }, [prefix, retry])

  async function refreshSourceLists(signal?: AbortSignal) {
    const sources = await apiFetch<BookSourcesResponse>('/api' + prefix + '/sources', { signal: signal ?? null })
    if (signal?.aborted) return
    setManagedSources((current) => [...new Map([...current, ...(sources.sourceSummaries ?? [])].map((source) => [source.sourceId, source])).values()])
    setData(sources)
  }

  async function loadDomainVersions(sourceId: string) {
    const signal = controllerRef.current?.signal
    const domain = sourceDomainInfo(sourceId).key
    if (loadedDomains.current.has(domain)) return
    try {
      const result = await apiFetch<{ sources: ReadingSourceSummary[] }>('/api/source-management?all=true&domain=' + encodeURIComponent(sourceId), { signal: signal ?? null })
      if (!signal?.aborted) { loadedDomains.current.add(domain); setManagedSources((current) => [...current.filter((source) => sourceDomainInfo(source.sourceId).key !== domain), ...result.sources]) }
    } catch (reason) { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : '版本列表加载失败') }
  }

  async function ensureSourceActive(sourceId: string, signal?: AbortSignal, refreshBookSources = true) {
    const source = managedSourceById.get(sourceId)
    if (source === undefined) throw new Error('书源已删除或需要重新导入')
    if (accountDefaults.get(sourceDomainInfo(sourceId).key)?.sourceId === sourceId) return
    await cancelAndWait()
    if (signal?.aborted) return
    await apiFetch('/api/source-management/actions', { method: 'POST', signal: signal ?? null, body: JSON.stringify({ action: 'enable', items: [{ sourceId, expectedSourceRevision: source.sourceRevision }] }) })
    if (refreshBookSources) await refreshSourceLists(signal)
    const sourceManagement = await apiFetch<{ sources: ReadingSourceSummary[] }>('/api/source-management?all=true&domain=' + encodeURIComponent(sourceId), { signal: signal ?? null })
    if (!signal?.aborted) {
      loadedDomains.current.add(sourceDomainInfo(sourceId).key)
      setManagedSources((current) => [...current.filter((item) => sourceDomainInfo(item.sourceId).key !== sourceDomainInfo(sourceId).key), ...sourceManagement.sources])
    }
  }

  async function setAccountDefault(sourceId: string) {
    if (refreshing || switchingSourceId !== null || opening !== null) return
    const controller = controllerRef.current
    const signal = controller?.signal
    setSwitchingSourceId(sourceId); setError(''); setNotice('正在切换账号默认书源…')
    try {
      await ensureSourceActive(sourceId, signal)
      if (!signal?.aborted) setNotice(`${managedSourceById.get(sourceId)?.name ?? sourceId} 已设为账号默认版本。`)
    } catch (reason) { if (!signal?.aborted) { setError(reason instanceof Error ? reason.message : '切换默认书源失败'); setNotice('') } }
    finally { if (!signal?.aborted) setSwitchingSourceId(null) }
  }

  async function searchThisBookWithSource(sourceId: string) {
    if (refreshing || opening !== null || switchingSourceId !== null || book === null) return
    const signal = controllerRef.current?.signal
    listOrderRef.current = { domains: bookSourceGroups.map((group) => group.domainKey), versions: new Map(bookSourceGroups.map((group) => [group.domainKey, group.versions.map((version) => version.source.sourceId)])) }
    targetedSourceRef.current = sourceId
    setOpening('search-source:' + sourceId); setItemSearchError('')
    try {
      await ensureSourceActive(sourceId, signal, false)
      if (signal?.aborted) return
      const searched = await replaceSearch(book.name, precision, [sourceId], true)
      if (!signal?.aborted && !searched) setItemSearchError('这次搜索未完成，请重试。')
    } catch (reason) { if (!signal?.aborted) setItemSearchError(reason instanceof Error ? reason.message : '书源搜索失败') }
    finally { if (!signal?.aborted) setOpening(null) }
  }

  async function open(key: string, sourceId: string, action: 'directory' | 'switch', resolveEdition: () => Promise<string>) {
    if (refreshing || opening !== null) return
    const signal = controllerRef.current?.signal
    setOpening(key); setError('')
    try {
      await ensureSourceActive(sourceId, signal)
      if (signal?.aborted) return
      const editionKey = await resolveEdition()
      if (signal?.aborted) return
      const query = '?editionKey=' + encodeURIComponent(editionKey)
      if (action === 'directory') {
        navigate(prefix + '/toc' + query, { state: pageReturnState(location) })
        return
      }
      await navigation?.positions.flush(bookId)
      const targetSnapshot = await loadBookSnapshot(cache, bookId, editionKey)
      if (signal?.aborted) return
      const targetChapters = targetSnapshot.toc.chapters.filter((chapter) => chapter.isVolume !== true)
      const currentEditionKey = book?.activeEditionKey ?? data?.activeEditionKey
      if (currentEditionKey === undefined || currentEditionKey === editionKey) {
        const position = await apiFetch<{ position: ApiPosition | null }>('/api' + prefix + '/position' + query, signal === undefined ? {} : { signal })
        const target = targetChapters.find((chapter) => chapter.chapterId === position.position?.chapterId) ?? targetChapters[0]
        if (target === undefined) throw new Error('目录中没有可阅读的章节')
        cache.setPosition(bookId, editionKey, position.position)
        navigate(prefix + '/read/' + encodeURIComponent(target.chapterId) + query, { state: readingEntryState(location) })
      } else {
        const mapped = await mapSourcePosition(bookId, currentEditionKey, cache, targetChapters, signal)
        if (mapped.target === undefined) throw new Error('目标来源目录中没有可阅读的章节')
        setChoosingChapter(false); setChapterFilter(''); setSwitchError('')
        setPendingSwitch({ key, editionKey, target: mapped.target, chapters: targetChapters, currentTitle: mapped.currentTitle, match: mapped.match })
      }
    } catch (reason) { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : '来源加载失败') }
    finally { if (!signal?.aborted) setOpening(null) }
  }

  async function resolveSourceEdition(source: BookSourceItem, signal = controllerRef.current?.signal) {
    return source.status === 'saved' ? source.editionKey : (await apiFetch<{ edition: ApiEdition }>('/api' + prefix + '/sources/' + encodeURIComponent(source.candidateId) + '/open', { method: 'POST', signal: signal ?? null })).edition.editionKey
  }
  async function resolveSearchEdition(candidate: typeof candidates[number], index: number, signal = controllerRef.current?.signal) {
    return (await apiFetch<{ edition: ApiEdition }>('/api/books', { method: 'POST', signal: signal ?? null, body: JSON.stringify({ searchId: candidateSearchId(candidate), candidateIndex: index, candidateIdentity: { sourceId: candidate.sourceId, sourceFingerprint: candidate.sourceFingerprint, bookUrl: candidate.candidate.bookUrl }, bookId, addToBookshelf: false, activateEdition: false }) })).edition.editionKey
  }
  function openSource(source: BookSourceItem, action: 'directory' | 'switch') {
    const key = source.status === 'saved' ? source.editionKey : source.candidateId
    void open(key, source.sourceId, action, () => resolveSourceEdition(source))
  }
  function openSearchCandidate(index: number, action: 'directory' | 'switch') {
    const candidate = candidates[index]
    if (candidate === undefined) return
    void open('search:' + index, candidate.sourceId, action, () => resolveSearchEdition(candidate, index))
  }

  async function confirmSwitch() {
    const pending = pendingSwitch
    if (pending === null || opening !== null) return
    const signal = controllerRef.current?.signal
    setOpening(pending.key); setSwitchError('')
    try {
      await navigation?.positions.flush(bookId)
      const query = '?editionKey=' + encodeURIComponent(pending.editionKey)
      const options = { signal: signal ?? null }
      const [{ toc }, { position: current }] = await Promise.all([
        apiFetch<{ toc: ApiToc }>('/api' + prefix + '/toc' + query, options),
        apiFetch<{ position: ApiPosition | null }>('/api' + prefix + '/position', options),
      ])
      if (signal?.aborted) return
      const chapters = toc.chapters.filter((chapter) => chapter.isVolume !== true)
      const target = chapters.find((chapter) => chapter.chapterId === pending.target?.chapterId && chapter.chapterUrl === pending.target.chapterUrl)
      if (!target) {
        setPendingSwitch({ ...pending, chapters, target: undefined, match: 'manual' })
        setChoosingChapter(true)
        setChapterFilter('')
        setSwitchError(chapters.length ? '目标章节已变化，请重新选择。' : '目标来源目录中没有可阅读的章节。')
        return
      }
      const version = (current?.version ?? -1) + 1
      const saved = await apiFetch<{ position: ApiPosition | null }>('/api' + prefix + '/position', { ...options, method: 'POST', body: JSON.stringify({ editionKey: pending.editionKey, chapterId: target.chapterId, chapterUrl: target.chapterUrl, chapterIndex: target.index, title: target.title, tocRevision: toc.revision, paragraphIndex: 0, offset: 0, version }) })
      if (signal?.aborted) return
      const position = saved.position
      if (!position || position.editionKey !== pending.editionKey || position.chapterId !== target.chapterId || position.version < version) throw new Error('阅读进度已变化，请重试切换。')
      cache.setPosition(bookId, pending.editionKey, position)
      setPendingSwitch(null)
      navigate(prefix + '/read/' + encodeURIComponent(target.chapterId) + query, { state: readingEntryState(location) })
    } catch (reason) { if (!signal?.aborted) setSwitchError(reason instanceof Error ? reason.message : '切换书源失败') }
    finally { if (!signal?.aborted) setOpening(null) }
  }

  function refreshedTitle(version: typeof bookSourceGroups[number]['versions'][number] | undefined) {
    return version?.items.map((item) => refreshedTitles[sourceEntryKey(item.sourceId, item.sourceFingerprint, item.bookUrl)]).find(Boolean)
      ?? version?.searchResults.map(({ item }) => refreshedTitles[sourceEntryKey(item.sourceId, item.sourceFingerprint, item.candidate.bookUrl)]).find(Boolean)
  }

  async function refreshSourceChapters() {
    if (refreshControllerRef.current !== null || status === 'loading' || opening !== null || switchingSourceId !== null || pendingSwitch !== null || refreshTargets.size === 0) return
    const controller = new AbortController()
    refreshControllerRef.current = controller
    const { signal } = controller
    setRefreshing(true); setError(''); setNotice('')
    // 串行刷新，避免同一书源的 Cookie 和变量租约争用。解析候选时不切换活动版本。
    let failed = 0
    const refreshed = new Map<string, RefreshShelfChaptersResponse>()
    try {
      for (const [key, target] of refreshTargets) {
        if (signal.aborted) return
        setRefreshingSourceId(target.sourceId)
        try {
          const editionKey = await target.resolve(signal)
          if (signal.aborted) return
          const result = refreshed.get(editionKey) ?? await apiFetch<RefreshShelfChaptersResponse>('/api' + prefix + '/toc/refresh?editionKey=' + encodeURIComponent(editionKey), { method: 'POST', signal })
          if (signal.aborted) return
          refreshed.set(editionKey, result)
          cache.invalidate(bookId, editionKey)
          const latestChapter = result.latestChapterTitle?.trim()
          if (latestChapter) setRefreshedTitles((current) => ({ ...current, [key]: latestChapter }))
        } catch {
          if (signal.aborted) return
          failed++
        }
      }
      if (signal.aborted) return
      if (failed === 0) setNotice(`已刷新 ${refreshTargets.size} 个书源的章节信息。`)
      else setError(`刷新完成：${refreshTargets.size - failed} 个书源成功，${failed} 个失败。`)
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null
        setRefreshingSourceId(null)
        setRefreshing(false)
      }
    }
  }

  const fullSearchLoading = status === 'loading' && !isTargetedSearch
  const fallback = prefix + '/toc' + (book?.activeEditionKey ? '?editionKey=' + encodeURIComponent(book.activeEditionKey) : '')
  return <section className="page-stack page-narrow book-sources-page">
    {cancellationPending ? <div className="notice-with-recovery"><DismissibleMessage className="error" role="alert">搜索取消尚未完成。</DismissibleMessage><Button variant="secondary" size="sm" onClick={() => void cancel()}>重试取消</Button></div> : null}
    <PageHeader backTo={fallback} title="切换书源" description={book?.name ?? '书籍来源'} actions={<Button className={refreshing ? 'page-action refresh-button cancel-button-active' : 'page-action refresh-button'} size="sm" type="button" title={refreshing ? '取消刷新' : '刷新已找到书源的最新章节'} disabled={!refreshing && (refreshTargets.size === 0 || status === 'loading' || opening !== null || switchingSourceId !== null || pendingSwitch !== null)} onClick={refreshing ? () => refreshControllerRef.current?.abort() : () => void refreshSourceChapters()}>{refreshing ? <X aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}<span>{refreshing ? '取消刷新' : '刷新'}</span></Button>} />
    {error.length > 0 ? <DismissibleMessage onDismiss={() => setError('')} className="error" role="alert">{error}<Button variant="secondary" size="sm" onClick={() => setRetry((value) => value + 1)}>重试列表</Button></DismissibleMessage> : null}
    {data === null ? error.length === 0 ? <LoadingState message="正在读取可用书源…" variant="viewport" action={<PageBackButton appearance="button" fallback={fallback} />} /> : null : <>
      <form className="book-source-search" onSubmit={(event) => { event.preventDefault(); if (refreshing) return; listOrderRef.current = null; targetedSourceRef.current = null; setNotice(''); void search(keyword, precision) }}>
        <div className="search-row">
          <div className="search-input-shell">
            <Search className="search-input-icon" aria-hidden="true" />
            <Input aria-label="搜索可用书源" className="search-input" value={keyword} readOnly placeholder="书名" autoComplete="off" />
          </div>
          <Button className={fullSearchLoading ? 'cancel-button-active' : 'cancel-button'} variant={fullSearchLoading ? 'secondary' : 'default'} type={fullSearchLoading ? 'button' : 'submit'} disabled={refreshing || (!fullSearchLoading && keyword.trim().length === 0)} onClick={fullSearchLoading ? () => void cancel() : undefined}>
            {fullSearchLoading ? '取消' : <><Search aria-hidden="true" />搜索</>}
          </Button>
        </div>
        <PrecisionToggle checked={precision} disabled={fullSearchLoading} onChange={setPrecision} />
        <p className="muted small">切换会更新账号默认书源；目录预览不会改本书当前版本。</p>
      </form>
      {notice.length > 0 ? switchingSourceId !== null ? <DismissibleMessage className="muted compact-message" role="status">{notice}</DismissibleMessage> : <FloatingMessage tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}
      {!isTargetedSearch && message.length > 0 ? <DismissibleMessage className="muted small" role="status">{message}</DismissibleMessage> : null}
      {!isTargetedSearch && status === 'paused' ? <div className="actions"><Button onClick={() => void resume()}>继续搜索</Button><Button variant="secondary" onClick={() => void cancel()}>停止搜索</Button></div> : null}
      {!isTargetedSearch && status === 'loading' ? <LoadingState message={'正在搜索可用书源…' + (progress === undefined ? '' : ` 书源 ${progress.completed}/${progress.total}${progress.activeSources?.length ? " · 请求中：" + progress.activeSources.join("、") : ""}`)} variant="inline" /> : null}
      {!isTargetedSearch && status === 'done' && searchId.length > 0 && matchingResults.length === 0 ? <EmptyState icon={SearchX} title="没有匹配的书源" description="尝试其他搜索条件" /> : null}
      <div className="book-source-list">
        {bookSourceGroups.length === 0 && matchingResults.length === 0 && status !== 'loading' ? <EmptyState icon={SearchX} title="还没有关联书源" description="搜索书名或域名版本" /> : null}
        {visibleSourceGroups.map((group) => {
          const currentVersion = group.versions.find((version) => version.isCurrentBookEdition || version.isAccountDefault) ?? group.versions[0]
          const defaultVersion = group.versions.find((version) => version.isAccountDefault)?.source
          const enabledCount = group.versions.filter((version) => version.source.enabled).length
          const currentVersionLastChapter = refreshedTitle(currentVersion) ?? currentVersion?.items.find((item) => item.status === 'saved' && item.lastChapter?.trim())?.lastChapter
            ?? currentVersion?.searchResults.find(({ item }) => item.candidate.lastChapter?.trim())?.item.candidate.lastChapter
            ?? currentVersion?.items.find((item) => item.lastChapter?.trim())?.lastChapter
          const groupRefreshing = group.versions.some((version) => version.source.sourceId === refreshingSourceId)
          const activeBookEditionInGroup = group.versions.some((version) => version.items.some((source) => source.status === 'saved' && source.editionKey === data.activeEditionKey))
          const groupOpen = expandedGroups[group.domainKey] ?? activeBookEditionInGroup
          return <article className="book-source-domain" key={group.domainKey}>
            <details className="book-source-domain-details" open={groupOpen} onToggle={(event) => { const open = event.currentTarget.open; if (open && expandedGroups[group.domainKey] !== true && group.versions[0] !== undefined) void loadDomainVersions(group.versions[0].source.sourceId); setExpandedGroups((current) => current[group.domainKey] === open ? current : { ...current, [group.domainKey]: open }) }}>
              <summary className="book-source-domain-summary">
                <span className="book-source-domain-heading">
                  <span className="book-source-domain-title">
                    {enabledCount > 1 ? <span className="badge source-domain-warning">存在多个旧启用项</span> : defaultVersion === undefined ? <span className="badge source-disabled">暂无账号默认版本</span> : <span className="badge source-enabled">{group.versions.find((version) => version.source.sourceId === defaultVersion.sourceId)?.displayName}</span>}
                    <strong>{group.domain}{groupRefreshing && !groupOpen ? <SourceChapterLoading /> : null}</strong>
                    <span className="book-source-domain-count muted small">{group.versions.length} 个实现</span>
                  </span>
                  <span className="book-source-domain-meta muted small">
                    <span className="book-source-domain-chapter" title={currentVersionLastChapter ?? undefined}>{currentVersionLastChapter || '暂无章节信息'}</span>
                    <span className="book-source-domain-duration">{currentVersion?.searchDurationMs === undefined ? '耗时未知' : `耗时 ${currentVersion.searchDurationMs}ms`}</span>
                  </span>
                </span>
                <ChevronDown className="book-source-domain-chevron" aria-hidden="true" />
              </summary>
              <div className="book-source-domain-versions">{group.versions.map((version) => {
                const { source, displayName, items, isAccountDefault, searchDurationMs } = version
                const versionResults = version.searchResults.filter(({ item }) => !items.some((saved) => saved.sourceFingerprint === item.sourceFingerprint && saved.bookUrl === item.candidate.bookUrl))
                const latestChapter = refreshedTitle(version) ?? items.find((item) => item.status === 'saved' && item.lastChapter?.trim())?.lastChapter
                  ?? version.searchResults.find(({ item }) => item.candidate.lastChapter?.trim())?.item.candidate.lastChapter
                  ?? items.find((item) => item.lastChapter?.trim())?.lastChapter
                const versionRefreshing = source.sourceId === refreshingSourceId
                const searching = opening === 'search-source:' + source.sourceId
                return <section className="book-source-version" key={source.sourceId}>
                  <div className="book-source-version-header"><div className="book-source-info"><div className="book-source-version-title"><strong>{displayName}{versionRefreshing ? <SourceChapterLoading /> : null}{source.group ? <span className="book-source-group muted small">{source.group}</span> : null}</strong><span className="book-source-domain-duration muted small">{searchDurationMs === undefined ? '耗时未知' : `耗时 ${searchDurationMs}ms`}</span></div><p className="book-source-version-chapter muted small" title={latestChapter ?? undefined}>最新章节：{latestChapter || '暂无章节信息'}</p><span className="muted small">规则更新时间 {formatSourceRuleDateTime(source.lastUpdateTime)} · {source.enabled ? isAccountDefault ? '账号默认' : '旧启用项' : '已停用'}</span></div></div>
                  {items.length === 0 && versionResults.length === 0 ? <div className="book-source-actions book-source-version-actions">{!isAccountDefault ? <Button variant="secondary" size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => void setAccountDefault(source.sourceId)}>设为账号默认</Button> : null}<Button size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null || status === 'loading'} onClick={() => void searchThisBookWithSource(source.sourceId)}>{searching ? '搜索中…' : '用此版本搜索本书'}</Button></div> : null}
                  {items.map((item) => {
                    const current = item.status === 'saved' && item.editionKey === data.activeEditionKey
                    const key = item.status === 'saved' ? item.editionKey : item.candidateId
                    const canSwitch = !current || !isAccountDefault
                    return <article className={'book-source-row book-source-entry' + (current ? ' current' : '')} key={key}><div className="book-source-actions">{!isAccountDefault ? <Button variant="secondary" size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => void setAccountDefault(source.sourceId)}>{switchingSourceId === source.sourceId ? '切换中…' : '设为账号默认'}</Button> : null}<Button variant="secondary" size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => openSource(item, 'directory')}>查看目录</Button><Button size="sm" disabled={refreshing || !canSwitch || opening !== null || switchingSourceId !== null} onClick={() => openSource(item, 'switch')}>{opening === key ? '加载中…' : current && !isAccountDefault ? '切换书源' : current ? '当前使用' : '切换书源'}</Button></div></article>
                  })}
                  {versionResults.map(({ index }) => <article className="book-source-row book-source-entry" key={'search:' + index}><div className="book-source-actions">{!isAccountDefault ? <Button variant="secondary" size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => void setAccountDefault(source.sourceId)}>{switchingSourceId === source.sourceId ? '切换中…' : '设为账号默认'}</Button> : null}<Button variant="secondary" size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => openSearchCandidate(index, 'directory')}>查看目录</Button><Button size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => openSearchCandidate(index, 'switch')}>{opening === 'search:' + index ? '加载中…' : '切换书源'}</Button></div></article>)}
                </section>
              })}</div>
            </details>
          </article>
        })}
        {ungroupedResults.map(({ item, index }) => <article className="book-source-row" key={'search:' + index}><div className="book-source-info"><strong>{managedSourceById.get(item.sourceId)?.name ?? item.sourceId}{item.sourceId === refreshingSourceId ? <SourceChapterLoading /> : null}{managedSourceById.get(item.sourceId)?.group ? <span className="book-source-group muted small">{managedSourceById.get(item.sourceId)?.group}</span> : null}</strong><p className="muted small" title={item.candidate.bookUrl}>{item.candidate.bookUrl}</p>{refreshedTitles[sourceEntryKey(item.sourceId, item.sourceFingerprint, item.candidate.bookUrl)] ? <p className="muted small">{refreshedTitles[sourceEntryKey(item.sourceId, item.sourceFingerprint, item.candidate.bookUrl)]}</p> : null}<span className="muted small">本次搜索 · {item.searchDurationMs === undefined ? '耗时未知' : `${item.searchDurationMs}ms`} · {sourceDomainInfo(item.sourceId).domain}</span></div><div className="book-source-actions"><Button variant="secondary" size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => openSearchCandidate(index, 'directory')}>查看目录</Button><Button size="sm" disabled={refreshing || opening !== null || switchingSourceId !== null} onClick={() => openSearchCandidate(index, 'switch')}>{opening === 'search:' + index ? '加载中…' : '切换书源'}</Button></div></article>)}
      </div>
      {bookSourceGroups.length > visibleCount ? <Button variant="secondary" onClick={() => setVisibleCount((count) => count + 50)}>继续显示书源</Button> : null}
    </>}
    {failedSources.length > 0 ? <FailedSearchSources key={searchId} sources={failedSources} onDisabled={() => refreshSourceLists(controllerRef.current?.signal)} /> : null}
    {itemSearchError.length > 0 ? <FloatingMessage message={itemSearchError} actionLabel="重试" onAction={() => { const sourceId = targetedSourceRef.current; if (sourceId !== null) void searchThisBookWithSource(sourceId) }} onDismiss={() => setItemSearchError('')} /> : null}
    <Sheet open={pendingSwitch !== null} onOpenChange={(open) => { if (!open && opening === null) setPendingSwitch(null) }} title="确认切换书源">
      {pendingSwitch && <div className="source-switch-confirm">
        {pendingSwitch.target && <p>将切换到“{pendingSwitch.target.title}”。{pendingSwitch.match === 'title' ? `已按“${pendingSwitch.currentTitle}”匹配。` : pendingSwitch.match === 'ambiguous' ? '找到多个同名章节，建议按章节序号核对。' : pendingSwitch.match === 'index' ? '没有找到同名章节，建议按章节序号定位。' : '已手动选择章节。'}</p>}
        {switchError && <DismissibleMessage className="error" role="alert" dismissible={false}>{switchError}</DismissibleMessage>}
        {choosingChapter ? <>
          <Input aria-label="筛选目标章节" placeholder="筛选目标章节" value={chapterFilter} disabled={opening !== null} onChange={(event) => setChapterFilter(event.target.value)} />
          <div className="reader-toc-list">
            {pendingSwitch.chapters.filter((chapter) => normalizeChapterText(chapter.title).includes(normalizeChapterText(chapterFilter))).map((chapter) =>
              <button key={chapter.chapterId} className="reader-toc-row" type="button" disabled={opening !== null} onClick={() => {
                setPendingSwitch({ ...pendingSwitch, target: chapter, match: 'manual' })
                setChoosingChapter(false)
                setSwitchError('')
              }}><span className="toc-index">{chapter.index + 1}</span><span>{chapter.title}</span></button>)}
          </div>
          {!pendingSwitch.chapters.some((chapter) => normalizeChapterText(chapter.title).includes(normalizeChapterText(chapterFilter))) && <p role="status">没有匹配的章节</p>}
        </> : <Button type="button" variant="secondary" disabled={opening !== null} onClick={() => { setChapterFilter(''); setChoosingChapter(true) }}>选择其他章节</Button>}
        <div className="actions">
          <Button type="button" onClick={() => void confirmSwitch()} disabled={opening !== null || pendingSwitch.target === undefined || choosingChapter}>确认切换</Button>
          <Button type="button" variant="secondary" disabled={opening !== null} onClick={() => setPendingSwitch(null)}>取消</Button>
        </div>
      </div>}
    </Sheet>
    <Link className="sr-only" to={fallback}>本书目录</Link>
  </section>
}

function SourceChapterLoading() {
  return <LoaderCircle className="book-refresh-spinner" role="status" aria-label="正在刷新章节" />
}

type ChapterMatch = 'title' | 'ambiguous' | 'index' | 'manual'
interface PendingSourceSwitch { key: string; editionKey: string; target: ApiTocChapter | undefined; chapters: ApiTocChapter[]; currentTitle: string | undefined; match: ChapterMatch }

async function mapSourcePosition(bookId: string, currentEditionKey: string, cache: ReturnType<typeof useBookCache>, targetChapters: ApiTocChapter[], signal?: AbortSignal): Promise<{ target: ApiTocChapter | undefined; currentTitle: string | undefined; match: ChapterMatch }> {
  const [currentSnapshot, currentPosition] = await Promise.all([
    loadBookSnapshot(cache, bookId, currentEditionKey),
    apiFetch<{ position: ApiPosition | null }>('/api/books/' + encodeURIComponent(bookId) + '/position', signal === undefined ? {} : { signal }),
  ])
  const currentChapter = currentSnapshot.toc.chapters.find((chapter) => chapter.isVolume !== true && chapter.chapterId === currentPosition.position?.chapterId)
  const currentTitle = currentChapter?.title ?? currentPosition.position?.title
  const normalizedTitle = currentTitle === undefined ? '' : normalizeChapterTitle(currentTitle)
  const matches = normalizedTitle.length === 0 ? [] : targetChapters.filter((chapter) => normalizeChapterTitle(chapter.title) === normalizedTitle)
  const fallbackIndex = currentChapter?.index ?? currentPosition.position?.chapterIndex ?? 0
  const target = matches.length === 1 ? matches[0] : fallbackChapterForPosition(matches.length ? matches : targetChapters, fallbackIndex)
  return { target, currentTitle, match: matches.length === 1 ? 'title' : matches.length > 1 ? 'ambiguous' : 'index' }
}

function normalizeChapterTitle(value: string): string { return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '') }
