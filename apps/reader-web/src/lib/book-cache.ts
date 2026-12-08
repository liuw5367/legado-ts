import { apiFetch, type ApiContent, type ApiPosition, type ApiToc } from './api.ts'
import type { BookReadingInfo } from '../../shared/book-details.ts'

export interface BookSnapshot { toc: ApiToc; info: BookReadingInfo }
export type EditionOption = { editionKey: string; sourceId: string; sourceName: string }
type Loader = (signal: AbortSignal) => Promise<BookSnapshot>
type DirectoryRequest = { controller: AbortController; promise: Promise<ApiToc>; replacement?: Promise<ApiToc> }

/** 仅持有当前书籍；刷新代次和失效控制阻止旧响应回写新快照。 */
export class BookCache {
  private editionOptions: EditionOption[] | undefined
  private optionsRequest: { controller: AbortController; promise: Promise<EditionOption[]> } | undefined
  async loadEditionOptions(bookId: string, refresh = false): Promise<EditionOption[]> {
    this.select(bookId)
    if (!refresh && this.editionOptions) return this.editionOptions
    if (!refresh && this.optionsRequest) return this.optionsRequest.promise
    this.optionsRequest?.controller.abort()
    const controller = new AbortController()
    const promise = apiFetch<{ editions: EditionOption[] }>(`/api/books/${encodeURIComponent(bookId)}/edition-options`, { signal: controller.signal }).then(({ editions }) => {
      if (controller.signal.aborted || this.bookId !== bookId) throw new DOMException('版本请求已失效', 'AbortError')
      this.editionOptions = editions; return editions
    }).finally(() => { if (this.optionsRequest?.controller === controller) this.optionsRequest = undefined })
    this.optionsRequest = { controller, promise }
    return promise
  }
  private bookId = ''
  private snapshots = new Map<string, BookSnapshot>()
  private directories = new Map<string, ApiToc>()
  private directoryRequests = new Map<string, DirectoryRequest>()
  private positions = new Map<string, ApiPosition | null>()
  private currentContent: { editionKey: string; chapterId: string; content: ApiContent } | undefined
  private requests = new Map<string, { controller: AbortController; promise: Promise<BookSnapshot> }>()
  private listeners = new Set<() => void>()
  private version = 0
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getVersion = () => this.version
  private notify() { this.version++; for (const listener of this.listeners) listener() }
  private select(bookId: string) { if (this.bookId !== bookId) { this.clear(); this.bookId = bookId } }
  get(bookId: string, editionKey: string) { return bookId === this.bookId ? this.snapshots.get(editionKey) : undefined }
  invalidate(bookId: string, editionKey: string) {
    if (bookId !== this.bookId) return
    this.requests.get(editionKey)?.controller.abort()
    this.directoryRequests.get(editionKey)?.controller.abort()
    this.directoryRequests.delete(editionKey)
    this.directories.delete(editionKey)
    this.requests.delete(editionKey); this.snapshots.delete(editionKey); this.notify()
  }
  getDirectory(bookId: string, editionKey: string) { return bookId === this.bookId ? this.directories.get(editionKey) ?? this.snapshots.get(editionKey)?.toc : undefined }
  loadReadingDirectory(bookId: string, editionKey: string, isCurrent: () => boolean): Promise<ApiToc> {
    const promise = this.loadDirectory(bookId, editionKey)
    const request = this.directoryRequests.get(editionKey)
    if (request?.promise !== promise) return promise
    return promise.catch(async (reason: unknown) => {
      // 只接续同一个缓存键明确发起的替换请求，避免把失效或真实失败当作重试条件。
      if (!request.replacement || !isCurrent() || this.bookId !== bookId || !(reason instanceof Error) || reason.name !== 'AbortError') throw reason
      const toc = await request.replacement
      if (!isCurrent() || this.bookId !== bookId) throw reason
      return toc
    })
  }
  loadDirectory(bookId: string, editionKey: string, refresh = false): Promise<ApiToc> {
    this.select(bookId)
    const pending = this.directoryRequests.get(editionKey)
    if (!refresh && pending) return pending.promise
    const cached = this.directories.get(editionKey) ?? this.snapshots.get(editionKey)?.toc
    if (!refresh && cached) return Promise.resolve(cached)
    const controller = new AbortController()
    const query = '?editionKey=' + encodeURIComponent(editionKey) + (refresh ? '&refresh=true' : '')
    const promise = apiFetch<{ toc: ApiToc }>(`/api/books/${encodeURIComponent(bookId)}/toc${query}`, { signal: controller.signal }).then(({ toc }) => {
      if (controller.signal.aborted || this.bookId !== bookId) throw new DOMException('目录请求已失效', 'AbortError')
      this.directories.set(editionKey, toc)
      const snapshot = this.snapshots.get(editionKey)
      if (snapshot) this.snapshots.set(editionKey, { ...snapshot, toc })
      this.notify()
      return toc
    }).finally(() => {
      if (this.directoryRequests.get(editionKey)?.controller === controller) this.directoryRequests.delete(editionKey)
    })
    this.directoryRequests.set(editionKey, { controller, promise })
    if (pending) {
      pending.replacement = promise
      pending.controller.abort()
    }
    return promise
  }
  invalidateContent() {
    this.currentContent = undefined
    this.notify()
  }
  getContent(bookId: string, editionKey: string, chapterId: string) {
    const cached = this.currentContent
    return bookId === this.bookId && cached?.editionKey === editionKey && cached.chapterId === chapterId ? cached.content : undefined
  }
  setContent(bookId: string, editionKey: string, chapterId: string, content: ApiContent) {
    if (bookId !== this.bookId) return
    this.currentContent = { editionKey, chapterId, content }
    this.notify()
  }
  getPosition(bookId: string, editionKey: string) { return bookId === this.bookId ? this.positions.get(editionKey) : undefined }
  invalidateEditionOptions() {
    this.optionsRequest?.controller.abort(); this.optionsRequest = undefined; this.editionOptions = undefined
  }
  setPosition(bookId: string, editionKey: string, position: ApiPosition | null) {
    if (bookId !== this.bookId) return
    const current = [...this.positions.values()].find((value) => value !== null)
    if (current !== undefined && current !== null && (position === null || position.version < current.version)) return
    if (position !== null) this.positions.clear()
    this.positions.set(editionKey, position); this.notify()
  }
  clear() {
    this.optionsRequest?.controller.abort(); this.optionsRequest = undefined; this.editionOptions = undefined
    for (const request of this.requests.values()) request.controller.abort()
    for (const request of this.directoryRequests.values()) request.controller.abort()
    this.directoryRequests.clear(); this.directories.clear()
    this.requests.clear(); this.snapshots.clear(); this.positions.clear(); this.currentContent = undefined; this.bookId = ''; this.notify()
  }
  async load(bookId: string, editionKey: string, loader: Loader, refresh = false): Promise<BookSnapshot> {
    this.select(bookId)
    const snapshot = this.snapshots.get(editionKey)
    if (!refresh && snapshot !== undefined) return snapshot
    const pending = this.requests.get(editionKey)
    if (!refresh && pending !== undefined) return pending.promise
    pending?.controller.abort()
    const controller = new AbortController()
    const promise = loader(controller.signal).then((value) => {
      if (controller.signal.aborted || bookId !== this.bookId) throw new DOMException('目录请求已失效', 'AbortError')
      const current = { ...value, toc: this.directories.get(editionKey) ?? value.toc }
      this.snapshots.set(editionKey, current); this.notify()
      return current
    }).finally(() => { if (this.requests.get(editionKey)?.controller === controller) this.requests.delete(editionKey) })
    this.requests.set(editionKey, { controller, promise })
    return promise
  }
}

export function loadBookSnapshot(cache: BookCache, bookId: string, editionKey: string, refresh = false) {
  const path = '/api/books/' + encodeURIComponent(bookId)
  const query = '?editionKey=' + encodeURIComponent(editionKey)
  return cache.load(bookId, editionKey, async (signal) => {
    const [toc, info] = await Promise.all([
      cache.loadDirectory(bookId, editionKey, refresh),
      apiFetch<BookReadingInfo>(path + '/reading-info' + query, { signal }),
    ])
    return { toc, info }
  }, refresh)
}
