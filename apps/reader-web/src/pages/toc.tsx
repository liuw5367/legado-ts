import type { BookReadingInfo } from '../../shared/book-details.ts'
import { EmptyState } from '../components/empty-state.tsx'
import { List } from 'lucide-react'
import { DismissibleMessage } from '../components/dismissible-message.tsx'
import { PageHeader } from '../components/page-header.tsx'
import { ArrowDownToLine, ArrowUpToLine, ArrowDownWideNarrow, ArrowUpWideNarrow, RefreshCw } from 'lucide-react'
import { usePageActivity, usePageLoadEffect } from '../lib/use-page-resource.ts'
import { PageBackButton } from '../components/page-back-button.tsx'
import { LoadingState } from '../components/loading-state.tsx'
import { readingEntryState } from '../lib/page-navigation.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Select } from '../components/ui/select.tsx'
import { apiFetch, type ApiTocChapter, type ApiPosition, type ApiToc } from '../lib/api.ts'
import { useBookCache } from '../lib/book-cache-context.tsx'
import { isCurrentToc } from '../lib/reader-interactions.ts'

export function TocPage() {
  const page = usePageActivity()
  const filterId = `${page?.id ?? 'toc'}-chapter-filter`
  const { bookId = '' } = useParams()
  const cache = useBookCache()
  const navigate = useNavigate()
  const location = useLocation()
  const controlsRef = useRef<HTMLDivElement>(null)
  const [searchParams] = useSearchParams()
  const editionKey = searchParams.get('editionKey') ?? ''
  const [toc, setToc] = useState<ApiToc | null>(null)
  const [book, setBook] = useState<BookReadingInfo['book'] | null>(null)
  const [editions, setEditions] = useState<Array<{ editionKey: string; sourceId: string; sourceName: string }>>([])
  const [position, setPosition] = useState<ApiPosition | null>(null)
  const [filter, setFilter] = useState('')
  const [reversed, setReversed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [detailsError, setDetailsError] = useState('')
  const [warning, setWarning] = useState('')
  const requestIdRef = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)

  usePageLoadEffect((settle) => {
    const requestId = ++requestIdRef.current
    void load(false, requestId).then(settle)
    return () => { requestIdRef.current += 1 }
  }, [bookId, editionKey], ['books', 'sources', `book:${bookId}`])

  async function load(refresh: boolean, requestId = ++requestIdRef.current) {
    if (refresh) setRefreshing(true); else setLoading(true)
    setError('')
    setDetailsError('')
    const path = '/api/books/' + encodeURIComponent(bookId)
    const query = '?editionKey=' + encodeURIComponent(editionKey)
    const snapshot = refresh ? undefined : cache.get(bookId, editionKey)
    const directory = snapshot === undefined
      ? apiFetch<{ toc: ApiToc }>(path + '/toc' + query + (refresh ? '&refresh=true' : '')).then((result) => result.toc)
      : Promise.resolve(snapshot.toc)
    const info = snapshot === undefined ? apiFetch<BookReadingInfo>(path + '/reading-info' + query) : Promise.resolve(snapshot.info)
    const cachedPosition = cache.getPosition(bookId, editionKey)
    const reading = cachedPosition === undefined
      ? apiFetch<{ position: ApiPosition | null }>(path + '/position' + query)
      : Promise.resolve({ position: cachedPosition })
    const details = <T,>(label: string, request: Promise<T>, apply: (value: T) => void) =>
      request.then((value) => {
        if (requestId === requestIdRef.current) apply(value)
      }, (reason: unknown) => {
        if (requestId === requestIdRef.current) {
          setDetailsError((current) => [current, `${label}：${reason instanceof Error ? reason.message : '请重试'}`].filter(Boolean).join('；'))
        }
      })

    await Promise.all([
      directory.then((value) => {
        if (requestId !== requestIdRef.current) return
        setToc(value)
        setWarning(value.runtimeWarning ?? '')
      }, (reason: unknown) => {
        if (requestId !== requestIdRef.current) return
        const label = refresh ? '刷新目录失败' : '目录加载失败'
        setError(reason instanceof Error ? `${label}：${reason.message}` : label)
      }).finally(() => {
        if (requestId === requestIdRef.current) { setLoading(false); setRefreshing(false) }
      }),
      details('书籍信息加载失败', info, (value) => setBook(value.book)),
      details('阅读进度加载失败', reading, (result) => {
        cache.setPosition(bookId, editionKey, result.position)
        setPosition(result.position)
      }),
      details('来源列表加载失败', cache.loadEditionOptions(bookId, refresh), setEditions),
      Promise.all([directory, info]).then(([nextToc, nextInfo]) => {
        if (requestId !== requestIdRef.current || snapshot !== undefined) return
        return cache.load(bookId, editionKey, async () => ({ toc: nextToc, info: nextInfo }), true)
      }).catch(() => undefined),
    ])
  }

  async function switchEdition(nextEditionKey: string) {
    if (nextEditionKey.length === 0 || nextEditionKey === editionKey) return
    navigate(`/books/${encodeURIComponent(bookId)}/toc?editionKey=${encodeURIComponent(nextEditionKey)}`, { replace: true, state: location.state })
  }

  const snapshot = cache.get(bookId, editionKey)
  const displayedToc = isCurrentToc(toc, bookId, editionKey) ? toc : snapshot?.toc ?? null
  const currentToc = isCurrentToc(displayedToc, bookId, editionKey) ? displayedToc : null
  const chapters = currentToc?.chapters.filter((chapter) => chapter.isVolume !== true) ?? []
  const currentPosition = cache.getPosition(bookId, editionKey) ?? position
  const currentChapter = currentPosition === null ? undefined : chapters.find((chapter) => chapter.chapterId === currentPosition.chapterId)
  const displaySource = editions.find((edition) => edition.editionKey === (editionKey || snapshot?.info.edition.editionKey))?.sourceName ?? '当前来源'
  const filteredEntries = useMemo(() => filterEntries(currentToc?.chapters ?? [], filter), [filter, currentToc])
  const orderedEntries = useMemo(() => reversed ? reverseEntries(filteredEntries) : filteredEntries, [filteredEntries, reversed])
  useEffect(() => {
    if (page?.active === false || loading || currentPosition?.chapterId === undefined) return
    const frame = window.requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('.toc-row.current')?.scrollIntoView({ block: 'center' }))
    return () => window.cancelAnimationFrame(frame)
  }, [bookId, editionKey, currentPosition?.chapterId, loading, page?.active])
  useEffect(() => {
    const controls = controlsRef.current
    if (controls === null) return
    const header = document.querySelector<HTMLElement>('.app-header')
    const measure = () => {
      const headerHeight = header?.getBoundingClientRect().height ?? 0
      controls.style.setProperty('--toc-header-offset', `${headerHeight}px`)
      controls.parentElement?.style.setProperty('--toc-scroll-offset', `${controls.getBoundingClientRect().height + parseFloat(getComputedStyle(controls).top) + 8}px`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(controls); if (header !== null) observer.observe(header)
    measure()
    return () => observer.disconnect()
  }, [currentToc !== null])
  const continueTarget = currentChapter === undefined ? chapters[0] : currentChapter

  if (loading && currentToc === null) return <section className="page-stack page-narrow"><LoadingState message="正在读取目录…" variant="viewport" action={<PageBackButton appearance="button" />} /></section>
  if (currentToc === null) return <section className="reader-error loading-state loading-state-viewport"><p className="error" role="alert">{error || '目录加载失败'}</p><div className="loading-state-action"><PageBackButton appearance="button" /><Button variant="secondary" size="sm" type="button" onClick={() => void load(false)}>重试</Button></div></section>
  return <section className="page-stack page-narrow toc-page">
    <div className="toc-controls" ref={controlsRef}><PageHeader backTo="/" title={book?.name ?? '书籍目录'} description={`${chapters.length} 章 · ${displaySource}`} actions={continueTarget === undefined ? null : <Link className="button small page-action" to={chapterLink(bookId, continueTarget, editionKey)} state={readingEntryState(location)}>{currentChapter === undefined ? '开始阅读' : '继续阅读'}</Link>} />
    <div className="toc-toolbar">{editions.length > 1 ? <label className="toc-source"><span className="sr-only">阅读来源</span><Select value={editionKey} onChange={(event) => void switchEdition(event.target.value)}>{editions.map((edition) => <option key={edition.editionKey} value={edition.editionKey}>{edition.sourceName}</option>)}</Select></label> : <span className="muted small toc-source toc-source-name">{displaySource}</span>}<div className="toc-actions"><Button className="page-action" size="sm" type="button" onClick={() => setReversed((value) => !value)}>{reversed ? <ArrowUpWideNarrow aria-hidden="true" /> : <ArrowDownWideNarrow aria-hidden="true" />}<span>{reversed ? '正序' : '倒序'}</span></Button><Button className="page-action" size="sm" type="button" aria-label="到顶部" title="到顶部" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}><ArrowUpToLine aria-hidden="true" /></Button><Button className="page-action" size="sm" type="button" aria-label="到底部" title="到底部" onClick={() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })}><ArrowDownToLine aria-hidden="true" /></Button><Button className="refresh-button page-action" size="sm" type="button" disabled={refreshing} onClick={() => void load(true)}><RefreshCw aria-hidden="true" /><span>{refreshing ? '刷新中' : '刷新'}</span></Button></div></div>
    {error.length > 0 ? <DismissibleMessage onDismiss={() => setError('')} className="error compact-message" role="alert">{error}</DismissibleMessage> : null}
    {detailsError.length > 0 ? <DismissibleMessage onDismiss={() => setDetailsError('')} className="error compact-message" role="alert">{detailsError}<Button variant="secondary" size="sm" onClick={() => void load(false)}>重试</Button></DismissibleMessage> : null}
    {warning.length > 0 ? <DismissibleMessage onDismiss={() => setWarning('')} className="compact-message" role="status">{warning}</DismissibleMessage> : null}
    <div className="toc-filter-row"><label className="sr-only" htmlFor={filterId}>筛选章节</label><Input id={filterId} value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选章节" /><span className="muted small">{filter.length > 0 ? `${chapters.filter((chapter) => normalizeChapterText(chapter.title).includes(normalizeChapterText(filter))).length} 个匹配` : `共 ${chapters.length} 章`}</span></div>
    </div>
    {refreshing ? <LoadingState message="正在更新目录…" variant="inline" /> : null}
    <div className="toc-list" ref={listRef}>{orderedEntries.length === 0 ? <EmptyState icon={List} title="没有匹配的章节" description="调整章节搜索条件" /> : orderedEntries.map((chapter) => chapter.isVolume === true ? <div className="toc-volume" key={`volume:${chapter.index}:${chapter.title}`}>{chapter.title}</div> : <Link className={`toc-row ${chapter.chapterId === currentPosition?.chapterId ? 'current' : ''}`} data-chapter-id={chapter.chapterId} aria-current={chapter.chapterId === currentPosition?.chapterId ? 'location' : undefined} key={chapter.chapterId} to={chapterLink(bookId, chapter, editionKey)} state={readingEntryState(location)}><span className="toc-index">{chapter.index + 1}</span><span className="toc-title">{chapter.title}</span>{chapter.chapterId === currentPosition?.chapterId ? <span className="toc-check" aria-label="当前阅读章节">✓</span> : chapter.isVip === true ? <Badge>VIP</Badge> : null}</Link>)}</div>
  </section>
}

function filterEntries(entries: ApiTocChapter[], filter: string): ApiTocChapter[] {
  const normalized = normalizeChapterText(filter)
  if (normalized.length === 0) return entries
  const filtered: ApiTocChapter[] = []
  let volume: ApiTocChapter | undefined
  let volumeHasMatch = false
  for (const entry of entries) {
    if (entry.isVolume === true) { volume = entry; volumeHasMatch = false; continue }
    if (!normalizeChapterText(entry.title).includes(normalized)) continue
    if (volume !== undefined && !volumeHasMatch) { filtered.push(volume); volumeHasMatch = true }
    filtered.push(entry)
  }
  return filtered
}

function normalizeChapterText(value: string): string { return value.normalize('NFKC').toLocaleLowerCase().trim() }

function reverseEntries(entries: ApiTocChapter[]): ApiTocChapter[] {
  const groups: ApiTocChapter[][] = []
  let current: ApiTocChapter[] = []
  for (const entry of entries) {
    if (entry.isVolume === true && current.length > 0) { groups.push(current); current = [] }
    current.push(entry)
  }
  if (current.length > 0) groups.push(current)
  return groups.reverse().flatMap((group) => {
    const volume = group.find((entry) => entry.isVolume === true)
    const chapters = group.filter((entry) => entry.isVolume !== true).reverse()
    return volume === undefined ? chapters : [volume, ...chapters]
  })
}

function chapterLink(bookId: string, chapter: ApiTocChapter, editionKey: string): string { return `/books/${encodeURIComponent(bookId)}/read/${encodeURIComponent(chapter.chapterId)}?editionKey=${encodeURIComponent(editionKey)}` }
