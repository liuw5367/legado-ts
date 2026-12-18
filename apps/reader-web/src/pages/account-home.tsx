import { Sheet } from '../components/ui/sheet.tsx'
import { usePageActivity, usePageNavigation } from '../lib/use-page-resource.ts'
import { DialogPresence } from '../components/ui/animated-dialog.tsx'
import { hasBookUpdate, setBookUpdate, subscribeBookUpdates } from '../lib/book-updates.ts'
import { useBookCache } from '../lib/book-cache-context.tsx'
import type { RefreshShelfChaptersResponse } from '../../shared/shelf-chapters.ts'
import { useReaderSettings } from '../lib/settings-context.tsx'
import { DismissibleMessage } from '../components/dismissible-message.tsx'
import { FloatingMessage } from '../components/floating-message.tsx'
import { BookListPicker } from '../components/book-list-picker.tsx'
import { ShelfGroupPicker } from '../components/shelf-group-picker.tsx'
import { PageHeader } from '../components/page-header.tsx'
import { BookOpen, Bookmark, History, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import { EmptyState } from '../components/empty-state.tsx'
import { useHomeResource } from '../lib/use-home-resource.ts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type TouchEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { BookCover } from '../components/book-cover.tsx'
import { LoadingState } from '../components/loading-state.tsx'
import { MoreMenu } from '../components/more-menu.tsx'
import { Button } from '../components/ui/button.tsx'
import { streamShelfRefresh, apiFetch, type ApiHome, type ApiShelfGroups, type ApiBookshelf, type ApiReadingHistory, type ApiSearchHistory } from '../lib/api.ts'
import { formatShanghaiDateTime } from '../lib/time-format.ts'
import { useAuth } from '../lib/auth-context.tsx'
import { hasSeenOnboarding } from '../lib/onboarding.ts'
import type { ApiPosition, ApiToc } from '../lib/api.ts'

type BookItem = ApiHome['bookshelf'][number] & { onBookshelf?: boolean }
type View = 'bookshelf' | 'reading' | 'history'

export function AccountHomePage() {
  const cache = useBookCache()
  const batchController = useRef<AbortController | null>(null)
  const [pendingBooks, setPendingBooks] = useState<Set<string>>(new Set())
  const [singleBusy, setSingleBusy] = useState(0)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchErrors, setBatchErrors] = useState<Record<string, string>>({})
  const [retryBooks, setRetryBooks] = useState<Array<{ bookId: string; editionKey: string }>>([])
  const [selectedGroup, setSelectedGroup] = useState('all')
  const [groupInitialized, setGroupInitialized] = useState<string>()
  const { settings, settingsLoadStatus, retrySettingsLoad, error: settingsError } = useReaderSettings()
  const location = useLocation()
  const navigate = useNavigate()
  const { user } = useAuth()
  useEffect(() => { setPendingBooks(new Set()); setBatchBusy(false); setBatchErrors({}); setRetryBooks([]); return () => { batchController.current?.abort(); batchController.current = null } }, [user?.id])

  const onboardingRedirected = useRef(false)
  const initialView = (location.state as { homeView?: View } | null)?.homeView
  const [view, setView] = useState<View>(initialView === 'reading' || initialView === 'history' ? initialView : 'bookshelf')
  const tabScroll = useRef<Partial<Record<View, number>>>({})
  const previousView = useRef(view)
  function selectView(next: View) {
    if (next === view) return
    tabScroll.current[view] = window.scrollY
    setView(next)
  }
  useLayoutEffect(() => {
    if (previousView.current !== view) window.scrollTo({ top: tabScroll.current[view] ?? 0, behavior: 'auto' })
    previousView.current = view
  }, [view])
  const groups = useHomeResource<ApiShelfGroups>('/api/bookshelf-groups', 'groups')
  const groupData = groups.data
  const groupOptions = [{ id: 'all', name: '全部' }, ...(groupData?.groups.length ? [{ id: 'ungrouped', name: '默认' }, ...groupData.groups] : [])]
  const groupTouch = useRef<{ id: number; x: number; y: number } | null>(null)
  const canSwipeGroups = view === 'bookshelf' && groupInitialized === user?.id && groupOptions.length > 1

  function startGroupSwipe(event: TouchEvent<HTMLDivElement>) {
    const touch = event.touches[0]
    groupTouch.current = canSwipeGroups && event.touches.length === 1 && touch &&
      !(event.target instanceof Element && event.target.closest('.more-menu, dialog'))
      ? { id: touch.identifier, x: touch.clientX, y: touch.clientY }
      : null
  }

  function endGroupSwipe(event: TouchEvent<HTMLDivElement>) {
    const start = groupTouch.current
    groupTouch.current = null
    if (!start || !canSwipeGroups) return
    const touch = Array.from(event.changedTouches).find((point) => point.identifier === start.id)
    if (!touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return
    const index = groupOptions.findIndex((group) => group.id === selectedGroup)
    const next = groupOptions[index + (dx < 0 ? 1 : -1)]
    if (index >= 0 && next) setSelectedGroup(next.id)
  }
  // 先完成分组和设置加载并提交启动分组，避免先显示全部书籍再切到目标分组。
  const shelfReady = settingsLoadStatus === 'ready' && !groups.loading && groupData !== null && groupInitialized === user?.id
  const shelf = useHomeResource<ApiBookshelf>('/api/bookshelf', 'bookshelf', view === 'bookshelf' && shelfReady, settings.general.bookshelfSort)
  const reading = useHomeResource<ApiReadingHistory>('/api/reading-history', 'reading-history', view === 'reading')
  const history = useHomeResource<ApiSearchHistory>('/api/search-history', 'search-history', view === 'history')
  const current = view === 'bookshelf' ? shelf : view === 'reading' ? reading : history
  const [feedback, setFeedback] = useState('')
  const [refreshNotice, setRefreshNotice] = useState('')
  const [message, setMessage] = useState('')
  const [removing, setRemoving] = useState<string>()
  const [deletingHistory, setDeletingHistory] = useState<string>()

  useEffect(() => {
    if (!user?.id || onboardingRedirected.current || hasSeenOnboarding(user.id)) return
    onboardingRedirected.current = true
    navigate('/onboarding', { replace: true, state: { returnTo: '/' } })
  }, [navigate, user?.id])

  useEffect(() => {
    if (!user?.id || settingsLoadStatus !== 'ready' || !groupData || groupInitialized === user.id) return
    const initial = settings.general.bookshelfInitialGroup ?? 'all'
    setSelectedGroup(initial === 'all' || initial === 'ungrouped' || groupData.groups.some((group) => group.id === initial) ? initial : 'all')
    setGroupInitialized(user.id)
  }, [user?.id, settingsLoadStatus, settings.general.bookshelfInitialGroup, groupData, groupInitialized])

  useEffect(() => {
    if (groupData && selectedGroup !== 'all' && selectedGroup !== 'ungrouped' && !groupData.groups.some((group) => group.id === selectedGroup)) setSelectedGroup('all')
  }, [groupData, selectedGroup])

  const updateBookChapters = useCallback((bookId: string, editionKey: string, chapters: RefreshShelfChaptersResponse) => {
    shelf.setData((current) => current === null ? null : { ...current, bookshelf: current.bookshelf.map((row) => {
      if (row.book.id !== bookId || row.edition.editionKey !== editionKey) return row
      const { position: _position, ...book } = row
      return { ...book, chapters, ...(chapters.position ? { position: chapters.position } : {}) }
    }) })
  }, [shelf.setData])

  async function removeBook(bookId: string) {
    setRemoving(bookId); setMessage('')
    try { await apiFetch(`/api/books/${encodeURIComponent(bookId)}/bookshelf`, { method: 'DELETE' }) }
    catch (error) { setMessage(error instanceof Error ? error.message : '移出书架失败') }
    finally { setRemoving(undefined) }
  }
  async function removeHistory(id: string) {
    setDeletingHistory(id); setMessage('')
    try { await apiFetch(`/api/search-history/${encodeURIComponent(id)}`, { method: 'DELETE' }) }
    catch (error) { setMessage(error instanceof Error ? error.message : '删除搜索记录失败') }
    finally { setDeletingHistory(undefined) }
  }

  const allShelf = shelf.data?.bookshelf
  const bookItems: BookItem[] = view === 'bookshelf' ? (allShelf ?? []).filter((row) => selectedGroup === 'all' || (selectedGroup === 'ungrouped' ? !row.groupId : row.groupId === selectedGroup)) : reading.data?.reading ?? []
  async function refreshGroup(targets = bookItems.map((row) => ({ bookId: row.book.id, editionKey: row.edition.editionKey }))) {
    if (batchController.current || singleBusy > 0 || !user || targets.length === 0) return
    const controller = new AbortController()
    batchController.current = controller
    const remaining = new Map(targets.map((target) => [JSON.stringify([target.bookId, target.editionKey]), target]))
    const failed: typeof targets = []
    setPendingBooks(new Set(remaining.keys())); setBatchBusy(true); setBatchErrors({}); setRetryBooks([]); setFeedback(''); setRefreshNotice(''); setMessage('')
    try {
      await streamShelfRefresh(targets, (event) => {
        if (controller.signal.aborted) return
        if (event.type === 'book-result' || event.type === 'book-error') {
          const key = JSON.stringify([event.bookId, event.editionKey])
          remaining.delete(key)
          setPendingBooks(new Set(remaining.keys()))
          if (event.type === 'book-result') {
            cache.invalidate(event.bookId, event.editionKey)
            updateBookChapters(event.bookId, event.editionKey, event.result)
            if (event.result.hasNewChapters) setBookUpdate(user.id, event.bookId, event.editionKey, true)
            if (event.result.runtimeWarning) setBatchErrors((old) => ({ ...old, [key]: event.result.runtimeWarning! }))
          } else {
            failed.push({ bookId: event.bookId, editionKey: event.editionKey })
            setBatchErrors((old) => ({ ...old, [key]: event.error }))
          }
        }
        if (event.type === 'batch-end') {
          const summary = `检查 ${event.total} 本，${event.updated} 本有更新，${event.failed} 本失败`
          if (event.updated === 0 && event.failed === 0) setRefreshNotice(summary)
          else setFeedback(summary)
        }
      }, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : '检查更新中断')
    } finally {
      if (!controller.signal.aborted) {
        setRetryBooks([...failed, ...remaining.values()]); setPendingBooks(new Set()); setBatchBusy(false)
      }
      if (batchController.current === controller) batchController.current = null
    }
  }
  const count = view === 'bookshelf' ? allShelf?.length : view === 'reading' ? reading.data?.reading.length : history.data?.searchHistory.length
  const countLabel = count === undefined ? current.loading ? '读取中…' : '暂时无法读取' : view === 'bookshelf' ? `${count} 本书` : view === 'reading' ? `${count} 条记录` : `${count} 条搜索`
  return <section className="page-stack page-narrow">
    {view === 'bookshelf' && refreshNotice ? <FloatingMessage tone="success" message={refreshNotice} onDismiss={() => setRefreshNotice('')} /> : null}
    <PageHeader title="我的阅读" description={countLabel} actions={<Link className="button small page-action" to="/search"><Search aria-hidden="true" /><span>搜索</span></Link>} />
    {settingsLoadStatus === 'error' ? <DismissibleMessage className="error" role="alert">{settingsError ?? '设置加载失败'}<button type="button" onClick={() => void retrySettingsLoad()}>重试</button></DismissibleMessage> : null}
    <div className="segmented" role="tablist" aria-label="阅读数据视图">
      <button className={view === 'bookshelf' ? 'selected' : ''} type="button" role="tab" aria-selected={view === 'bookshelf'} onClick={() => selectView('bookshelf')}>书架 {allShelf ? <span>{allShelf.length}</span> : null}</button>
      <button className={view === 'reading' ? 'selected' : ''} type="button" role="tab" aria-selected={view === 'reading'} onClick={() => selectView('reading')}>阅读 {reading.data ? <span>{reading.data.reading.length}</span> : null}</button>
      <button className={view === 'history' ? 'selected' : ''} type="button" role="tab" aria-selected={view === 'history'} onClick={() => selectView('history')}>搜索 {history.data ? <span>{history.data.searchHistory.length}</span> : null}</button>
    </div>
    {view === 'bookshelf' && groups.error ? <DismissibleMessage className="error compact-message" role="alert">分组加载失败：{groups.error}<Button variant="secondary" size="sm" onClick={groups.retry}>重试分组</Button></DismissibleMessage> : null}
    {view === 'bookshelf' && groupData && groupInitialized === user?.id ? <div className="shelf-toolbar"><div className="shelf-group-bar" aria-label="书架分组">{groupOptions.map((group) => <Button size="sm" variant={selectedGroup === group.id ? 'default' : 'secondary'} key={group.id} aria-pressed={selectedGroup === group.id} onClick={() => setSelectedGroup(group.id)}>{group.name}</Button>)}</div><Button className="shelf-refresh-button" variant="secondary" size="sm" aria-label={batchBusy ? '正在刷新书架' : '刷新当前分组'} title={batchBusy ? undefined : '刷新当前分组'} disabled={batchBusy || singleBusy > 0 || bookItems.length === 0} onClick={() => void refreshGroup()}><RefreshCw className={batchBusy ? 'book-refresh-spinner' : undefined} aria-hidden="true" /></Button></div> : null}
    <div className={view === 'bookshelf' ? 'page-stack shelf-swipe-area' : 'page-stack'} onTouchStart={startGroupSwipe} onTouchEnd={endGroupSwipe} onTouchCancel={() => { groupTouch.current = null }}>
      {view === 'bookshelf' && shelf.data && bookItems.length === 0 && selectedGroup !== 'all' ? <EmptyState icon={BookOpen} title="这个分组还没有书" description="搜索书籍后加入分组" /> : null}
      {current.data === null ? current.error ? <div className="error-state"><DismissibleMessage className="error" role="alert">{current.error}</DismissibleMessage><div className="actions"><Button variant="secondary" size="sm" type="button" onClick={current.retry}>重试</Button></div></div> : view === 'bookshelf' && (settingsLoadStatus === 'error' || groups.error) ? null : <LoadingState message="正在读取你的阅读数据…" variant="viewport" /> : <>
        {current.loading ? <LoadingState message="正在更新你的阅读数据…" variant="inline" /> : null}
        {current.error ? <DismissibleMessage className="error compact-message" role="alert">{current.error}<Button variant="secondary" size="sm" onClick={current.retry}>重试</Button></DismissibleMessage> : null}
        {feedback ? <DismissibleMessage onDismiss={() => setFeedback('')} className="success compact-message" role="status">{feedback}</DismissibleMessage> : null}
        {retryBooks.length > 0 ? <Button variant="secondary" size="sm" disabled={batchBusy} onClick={() => void refreshGroup(retryBooks)}>重试未完成书籍（{retryBooks.length}）</Button> : null}
        {message.length > 0 ? <DismissibleMessage onDismiss={() => setMessage('')} className="error compact-message" role="alert">{message}</DismissibleMessage> : null}
        {view === 'history' ? <SearchHistory items={history.data?.searchHistory ?? []} deletingId={deletingHistory} onRemove={(id) => void removeHistory(id)} /> : <BookList batchBusy={batchBusy} onSingleBusy={setSingleBusy} pendingBooks={pendingBooks} batchErrors={batchErrors} onRefreshed={updateBookChapters} onOrganized={setFeedback} onReadingRemoved={(bookId) => reading.setData((data) => data && { reading: data.reading.filter((row) => row.book.id !== bookId) })} view={view} items={bookItems} showRemove={view === 'bookshelf'} hideEmpty={view === 'bookshelf' && selectedGroup !== 'all'} removingId={removing} onRemove={(bookId) => void removeBook(bookId)} />}
      </>}
    </div>
  </section>
}

function BookList({ batchBusy, onSingleBusy, pendingBooks, batchErrors, onRefreshed, view, items, showRemove, hideEmpty = false, removingId, onRemove, onOrganized, onReadingRemoved }: { batchBusy: boolean; onSingleBusy: (update: (count: number) => number) => void; pendingBooks: Set<string>; batchErrors: Record<string, string>; onRefreshed: (bookId: string, editionKey: string, chapters: RefreshShelfChaptersResponse) => void; view: View; items: BookItem[]; showRemove: boolean; hideEmpty?: boolean; onOrganized: (message: string) => void; onReadingRemoved: (bookId: string) => void; removingId: string | undefined; onRemove: (bookId: string) => void }) {
  if (items.length === 0 && hideEmpty) return null
  if (items.length === 0) return <EmptyState icon={showRemove ? BookOpen : Bookmark} title={showRemove ? '书架还是空的' : '还没有阅读记录'} description={showRemove ? '搜索书籍并加入书架' : '开始阅读后会显示在这里'} />
  return <div className="book-list">{items.map((item) => <BookRow batchBusy={batchBusy} onSingleBusy={onSingleBusy} batchLoading={pendingBooks.has(JSON.stringify([item.book.id, item.edition.editionKey]))} batchError={batchErrors[JSON.stringify([item.book.id, item.edition.editionKey])]} onRefreshed={onRefreshed} key={`${item.book.id}:${item.edition.editionKey}`} item={item} onOrganized={onOrganized} onReadingRemoved={onReadingRemoved} view={view} showRemove={showRemove} removing={removingId === item.book.id} onRemove={onRemove} />)}</div>
}

function BookRow({ batchBusy, onSingleBusy, batchLoading, batchError, onRefreshed, view, item, showRemove, removing, onRemove, onOrganized, onReadingRemoved }: { batchBusy: boolean; onSingleBusy: (update: (count: number) => number) => void; batchLoading: boolean; batchError: string | undefined; onRefreshed: (bookId: string, editionKey: string, chapters: RefreshShelfChaptersResponse) => void; view: View; item: BookItem; showRemove: boolean; onOrganized: (message: string) => void; onReadingRemoved: (bookId: string) => void; removing: boolean; onRemove: (bookId: string) => void }) {
  const navigate = useNavigate()
  const page = usePageActivity()
  const nextChapterRequest = useRef<AbortController | null>(null)
  const [openingNextChapter, setOpeningNextChapter] = useState(false)
  const [nextChapterMessage, setNextChapterMessage] = useState<{ message: string; tone: 'info' | 'error' } | null>(null)
  useEffect(() => () => nextChapterRequest.current?.abort(), [page?.active])
  const [picker, setPicker] = useState<'join' | 'move' | 'group' | null>(null)
  const [confirmReadingRemoval, setConfirmReadingRemoval] = useState(false)
  const [removingReading, setRemovingReading] = useState(false)
  const [readingRemovalError, setReadingRemovalError] = useState('')
  const navigation = usePageNavigation()
  const readingAction = item.onBookshelf ? '清除进度' : '删除记录'
  const { book, edition, position } = item
  const { user } = useAuth()
  const cache = useBookCache()
  const [singleRefreshing, setRefreshing] = useState(false)
  const refreshing = singleRefreshing || batchLoading
  const [refreshError, setRefreshError] = useState('')
  useEffect(() => { if (batchLoading) setRefreshError('') }, [batchLoading])
  const chapters = item.chapters
  const updated = useSyncExternalStore(subscribeBookUpdates, () => user ? hasBookUpdate(user.id, book.id, edition.editionKey) : false)

  async function removeReadingPosition() {
    if (removingReading || !user) return
    setRemovingReading(true)
    setReadingRemovalError('')
    try {
      await navigation?.positions.flush(book.id)
      await apiFetch(`/api/books/${encodeURIComponent(book.id)}/position`, { method: 'DELETE' }, user.id, () => {
        cache.clear()
        onReadingRemoved(book.id)
      })
      setConfirmReadingRemoval(false)
    } catch (error) {
      setReadingRemovalError(error instanceof Error ? error.message : `${readingAction}失败`)
    } finally {
      setRemovingReading(false)
    }
  }

  async function refreshChapters() {
    if (refreshing || batchBusy || !user) return
    setRefreshing(true); onSingleBusy((count) => count + 1); setRefreshError('')
    try {
      const result = await apiFetch<RefreshShelfChaptersResponse>(`/api/books/${encodeURIComponent(book.id)}/toc/refresh?editionKey=${encodeURIComponent(edition.editionKey)}`, { method: 'POST' }, user.id)
      cache.invalidate(book.id, edition.editionKey)
      onRefreshed(book.id, edition.editionKey, result)
      if (result.hasNewChapters) setBookUpdate(user.id, book.id, edition.editionKey, true)
      if (result.runtimeWarning) setRefreshError(result.runtimeWarning)
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : '刷新章节失败')
    } finally { setRefreshing(false); onSingleBusy((count) => count - 1) }
  }
  const bookPath = `/books/${encodeURIComponent(book.id)}`
  const editionQuery = `?editionKey=${encodeURIComponent(edition.editionKey)}`
  const target = bookPath + '/read' + (position === undefined ? '' : '/' + encodeURIComponent(position.chapterId)) + editionQuery

  async function openNextChapter() {
    if (nextChapterRequest.current || !user) return
    const controller = new AbortController()
    nextChapterRequest.current = controller
    setOpeningNextChapter(true)
    setNextChapterMessage(null)
    try {
      await navigation?.positions.flush(book.id, edition.editionKey)
      const options = { signal: controller.signal }
      const { toc } = await apiFetch<{ toc: ApiToc }>('/api' + bookPath + '/toc' + editionQuery, options, user.id)
      const { position: current } = await apiFetch<{ position: ApiPosition | null }>('/api' + bookPath + '/position' + editionQuery, options, user.id)
      if (controller.signal.aborted) return
      const readable = toc.chapters.filter((chapter) => chapter.isVolume !== true)
      if (readable.length === 0) throw new Error('目录中没有可阅读的章节')
      const index = current ? readable.findIndex((chapter) => chapter.chapterId === current.chapterId) : -1
      if (current && index < 0) throw new Error('当前阅读章节不在目录中')
      const next = readable[index + 1]
      if (!next) {
        setNextChapterMessage({ message: '已阅读完', tone: 'info' })
        return
      }
      navigate(bookPath + '/read/' + encodeURIComponent(next.chapterId) + editionQuery, { state: { backTo: '/', backState: { homeView: view } } })
    } catch (error) {
      if (!controller.signal.aborted) setNextChapterMessage({ message: error instanceof Error ? error.message : '打开下一章失败', tone: 'error' })
    } finally {
      nextChapterRequest.current = null
      setOpeningNextChapter(false)
    }
  }
  return <article className="book-row">
    <Link className="book-row-main" to={view === 'reading' ? '/books/' + encodeURIComponent(book.id) + '/details?editionKey=' + encodeURIComponent(edition.editionKey) : target} state={{ backTo: '/', backState: { homeView: view } }} aria-label={`${view === 'reading' ? '查看详情' : '阅读'}：${book.name}`}>
      <BookCover name={book.name} coverUrl={book.customCoverUrl || book.coverUrl} />
      <span className={'book-row-info' + (showRemove ? ' shelf-row-info' : '')}>
        <strong className={showRemove ? 'book-row-title' : undefined}>{showRemove ? <><span title={book.name}>{book.name}</span>{openingNextChapter || refreshing ? <LoaderCircle className="book-refresh-spinner" role="status" aria-label={openingNextChapter ? '正在打开下一章' : '正在刷新章节'} /> : updated ? <span className="book-update-tag">更新</span> : null}</> : book.name}</strong>
        {showRemove ? <span className="shelf-row-author muted"><span title={book.author ?? '作者未知'}>{book.author ?? '作者未知'}</span>{chapters?.latestChapterTitle ? <span className="shelf-row-latest" title={chapters.latestChapterTitle}> · {chapters.latestChapterTitle}</span> : null}</span> : <span className="muted">{book.author ?? '作者未知'}</span>}
        <span className={position === undefined ? 'muted small' : 'small'}>{position === undefined ? '尚未阅读' : showRemove ? chapters?.unreadChapterCount === 0 ? '已读至最新章节' : `${chapters?.unreadChapterCount == null ? '未读数未知' : `${chapters.unreadChapterCount} 章未读`} · ${position.title}` : `读到：${position.title}`}</span>
      </span>
    </Link>
    <MoreMenu label={`更多操作：${book.name}`}>
      {showRemove ? <button className="more-menu-item" type="button" disabled={openingNextChapter} onClick={() => void openNextChapter()}>{openingNextChapter ? '正在打开…' : '阅读下章'}</button> : null}
      {showRemove ? <button className="more-menu-item" type="button" disabled={refreshing || batchBusy} onClick={() => void refreshChapters()}>{refreshing ? '刷新中…' : '刷新章节'}</button> : null}
      {view === 'reading' ? <Link className="more-menu-item" to={target} state={{ backTo: '/', backState: { homeView: view } }}>继续阅读</Link> : null}
      <Link className="more-menu-item" to={'/books/' + encodeURIComponent(book.id) + '/details?editionKey=' + encodeURIComponent(edition.editionKey)} state={{ backTo: '/', backState: { homeView: view } }}>查看详情</Link>
      <Link className="more-menu-item" to={`/books/${encodeURIComponent(book.id)}/toc?editionKey=${encodeURIComponent(edition.editionKey)}`} state={{ backTo: '/', backState: { homeView: view } }}>查看目录</Link>
      {showRemove ? <Link className="more-menu-item" to={`/books/${encodeURIComponent(book.id)}/sources`} state={{ backTo: '/', backState: { homeView: view } }}>切换书源</Link> : null}
      {showRemove ? <><button className="more-menu-item" onClick={() => setPicker('group')}>修改分组</button><button className="more-menu-item" onClick={() => setPicker('join')}>加入书单</button><button className="more-menu-item" onClick={() => setPicker('move')}>移入书单</button></> : null}
      {showRemove ? <button className="more-menu-item danger-action" type="button" disabled={removing} onClick={() => onRemove(book.id)}>{removing ? '移除中…' : '移出书架'}</button> : null}
      {view === 'reading' ? <button className="more-menu-item danger-action" type="button" onClick={() => {
        setReadingRemovalError('')
        setConfirmReadingRemoval(true)
      }}>{readingAction}</button> : null}
    </MoreMenu>
    {nextChapterMessage ? <FloatingMessage {...nextChapterMessage} onDismiss={() => setNextChapterMessage(null)} /> : null}
    <DialogPresence>{confirmReadingRemoval ? <Sheet open title={item.onBookshelf ? `清除《${book.name}》的阅读进度？` : `删除《${book.name}》的阅读记录？`} onOpenChange={(open) => {
      if (!open && !removingReading) setConfirmReadingRemoval(false)
    }}>
      <p>{item.onBookshelf ? '这本书会保留在书架中，阅读状态将恢复为未读。' : '这本书将从阅读列表移除，上次读到的位置也会清除。'}</p>
      {readingRemovalError ? <DismissibleMessage className="error" role="alert">{readingRemovalError}</DismissibleMessage> : null}
      <div className="actions">
        <Button variant="secondary" disabled={removingReading} onClick={() => setConfirmReadingRemoval(false)}>取消</Button>
        <Button variant="secondary" className="danger-action" disabled={removingReading} onClick={() => void removeReadingPosition()}>{removingReading ? '处理中…' : readingAction}</Button>
      </div>
    </Sheet> : null}</DialogPresence>
    {batchError ? <DismissibleMessage className="error book-row-feedback" role="alert">{batchError}</DismissibleMessage> : null}
    {!batchLoading && refreshError ? <DismissibleMessage className="error book-row-feedback" role="alert" onDismiss={() => setRefreshError('')}>{refreshError}</DismissibleMessage> : null}
    <DialogPresence>{picker === 'group' ? <ShelfGroupPicker book={book} onSaved={() => onOrganized('已修改分组')} onClose={() => setPicker(null)} /> : picker ? <BookListPicker book={book} move={picker === 'move'} onSaved={() => onOrganized(picker === 'move' ? '已移入书单并移出书架' : '已加入书单')} onClose={() => setPicker(null)} /> : null}</DialogPresence>
  </article>
}

function SearchHistory({ items, deletingId, onRemove }: { items: ApiHome['searchHistory']; deletingId: string | undefined; onRemove: (id: string) => void }) {
  if (items.length === 0) return <EmptyState icon={History} title="还没有搜索记录" description="搜索书籍后会显示在这里" />
  return <div className="history-list">{items.map((item) => <article className="history-row" key={item.id}><div className="history-content"><Link className="link history-keyword" to={`/search?q=${encodeURIComponent(item.keyword)}`}>{item.keyword}</Link><span className="muted small">{item.resultCount} 条结果 · {formatShanghaiDateTime(item.updatedAt)}</span><span className="muted small">{item.summary ?? item.status}</span></div><Button size="sm" variant="secondary" type="button" disabled={deletingId === item.id} onClick={() => onRemove(item.id)}>{deletingId === item.id ? '删除中…' : '删除'}</Button></article>)}</div>
}
