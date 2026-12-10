import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as identity from '../shared/book-identity.ts'
import * as domains from '../shared/source-domain.ts'
import { groupBookSourcesByDomain } from '../src/lib/book-source-groups.ts'
import { formatSourceRuleDateTime } from '../src/lib/time-format.ts'
import type { ApiCandidate } from '../src/lib/api.ts'

const sourceId = 'https://book.example/source'
const candidate: ApiCandidate = { sourceId, sourceFingerprint: 'fingerprint', searchDurationMs: 25, candidate: { sourceId, bookUrl: '/book', name: '目标书', author: '作者' } }
const code = ts.transpileModule(readFileSync(new URL('../src/pages/book-sources.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText

type Node = { type?: unknown; props?: { children?: unknown; className?: string; message?: string; variant?: string; title?: string; actions?: unknown; disabled?: boolean; onClick?: () => void } }
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes)
  if (value === null || typeof value !== 'object') return []
  const node = value as Node
  return [node, ...nodes(node.props?.children), ...nodes(node.props?.actions)]
}
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join('')
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return value !== null && typeof value === 'object' ? text((value as Node).props?.children) : ''
}
function render(candidates: ApiCandidate[], status = 'done', isTargetedSearch = false, expandedGroups: Record<string, boolean> = {}) {
  let stateIndex = 0
  const states = [50, { name: '目标书', author: '作者', activeEditionKey: 'active' }, { activeEditionKey: 'active', sources: [{ sourceId, sourceFingerprint: 'fingerprint', name: '书源', bookUrl: '/book', sourceEnabled: true, status: 'saved', editionKey: 'active', searchDurationMs: 100 }] }, '目标书', true, '', '', null, null, [{ sourceId, name: '书源', group: '测试分组', fingerprint: 'fingerprint', enabled: true, customOrder: 0, sourceRevision: 'revision', origin: 'account' }], null, 0, expandedGroups, '', false, null, {}]
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const module = { exports: {} as { BookSourcesPage: () => unknown } }
  runInNewContext(code, { URL, module, exports: module.exports, require: (name: string) => {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
    if (name === 'react') return { useState: () => [states[stateIndex++], () => {}], useRef: () => ({ current: null }), useMemo: (fn: () => unknown) => fn(), useEffect() {} }
    if (name === 'react-router-dom') return { useParams: () => ({ bookId: 'book' }), useNavigate: () => () => {}, useLocation: () => ({ pathname: '/books/book/sources' }), Link: 'a' }
    if (name.includes('book-identity')) return identity
    if (name.includes('source-domain')) return domains
    if (name.includes('book-source-groups')) return { groupBookSourcesByDomain }
    if (name.includes('time-format')) return { formatSourceRuleDateTime }
    if (name.includes('book-cache-context')) return { useBookCache: () => ({}) }
    if (name.includes('use-page-resource')) return { usePageNavigation: () => null, usePageLoadEffect() {} }
    if (name.includes('use-book-search')) return { useBookSearch: () => ({ failedSources: [], sourceSummaries: [], candidates, searchId: 'search', status, isTargetedSearch, message: '', progress: { completed: 0, total: 1, activeSources: ['实时书源'], currentGroup: 'https://import.example/source-list' } }) }
    if (name.includes('empty-state')) return { EmptyState: 'empty' }
    if (name.includes('loading-state')) return { LoadingState: 'loading' }
    return {}
  } })
  return module.exports.BookSourcesPage()
}

test('matching an existing source suppresses empty search text and duplicate result rows while refreshing timing', () => {
  const tree = render([candidate])
  const content = text(tree)
  assert.ok(!nodes(tree).some((node) => node.type === 'empty' && node.props?.title === '没有匹配的书源'))
  assert.ok(!content.includes('已保存版本'))
  assert.ok(!content.includes('查看原文'))
  assert.ok(content.includes('查看目录'))
  assert.ok(!content.includes('本次搜索结果'))
  assert.ok(content.includes('25ms'))
  assert.ok(content.includes('测试分组'))
  assert.ok(!nodes(tree).some((node) => node.type === 'button' && node.props?.children === '账号默认'))
})

test('empty search text still appears when candidates do not match the book author', () => {
  const tree = render([{ ...candidate, candidate: { ...candidate.candidate, author: '其他作者' } }])
  assert.ok(nodes(tree).some((node) => node.type === 'empty' && node.props?.title === '没有匹配的书源'))
})

test('source search renders progress inline with active source names', () => {
  const loading = nodes(render([], 'loading')).find((node) => node.type === 'loading')
  assert.equal(loading?.props?.variant, 'inline')
  assert.equal(loading?.props?.message, '正在搜索可用书源… 书源 0/1 · 请求中：实时书源')
})


test('定向搜索不显示全局空结果和加载提示，展开状态独立于当前版本', () => {
  const normal = render([], 'done')
  assert.ok(nodes(normal).some((node) => node.type === 'empty' && node.props?.title === '没有匹配的书源'))
  const targeted = render([], 'done', true, { 'host:book.example': true })
  assert.ok(!nodes(targeted).some((node) => node.type === 'empty' && node.props?.title === '没有匹配的书源'))
  const loading = nodes(render([], 'loading', true)).find((node) => node.type === 'loading')
  assert.equal(loading, undefined)
  const details = nodes(render([], 'done', true, { 'host:book.example': false })).find((node) => node.type === 'details')
  assert.equal((details?.props as { open?: boolean })?.open, false)
})

test('重试来源列表后仍可展开已加载的同域版本', async () => {
  let cursor = 0
  const slots: any[] = []
  let load!: (settle: () => void) => unknown
  const requests: string[] = []
  const source = { sourceId, name: '书源', enabled: true, customOrder: 0, sourceRevision: 'r' }
  const alternate = { ...source, sourceId: sourceId + '/v2', name: '备用实现', enabled: false }
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const module = { exports: {} as { BookSourcesPage: () => unknown } }
  runInNewContext(code, { URL, AbortController, module, exports: module.exports, require: (name: string) => {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
    if (name === 'react') return {
      useState: (initial: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }] },
      useRef: (initial: unknown) => { const i = cursor++; return slots[i] ?? (slots[i] = { current: initial }) },
      useMemo: (fn: () => unknown) => fn(), useEffect() {},
    }
    if (name === 'react-router-dom') return { useParams: () => ({ bookId: 'book' }), useNavigate: () => () => {}, useLocation: () => ({ pathname: '/books/book/sources' }), Link: 'a' }
    if (name.includes('book-identity')) return identity
    if (name.includes('source-domain')) return domains
    if (name.includes('book-source-groups')) return { groupBookSourcesByDomain }
    if (name.includes('time-format')) return { formatSourceRuleDateTime }
    if (name.includes('book-cache-context')) return { useBookCache: () => ({}) }
    if (name.includes('use-page-resource')) return { usePageNavigation: () => null, usePageLoadEffect: (effect: typeof load) => { load = effect } }
    if (name.includes('use-book-search')) return { useBookSearch: () => ({ failedSources: [], sourceSummaries: [], candidates: [], status: 'idle', message: '' }) }
    if (name.includes('api.ts')) return { apiFetch: async (path: string) => {
      requests.push(path)
      if (path.includes('source-management')) return { sources: [source, alternate] }
      if (path.endsWith('reading-info')) return { book: { name: '目标书', activeEditionKey: 'active' } }
      return { sources: [{ ...source, sourceFingerprint: 'fp', bookUrl: '/book', status: 'saved', editionKey: 'active' }], sourceSummaries: [source], activeEditionKey: 'active' }
    } }
    return {}
  } })
  const render = () => { cursor = 0; return module.exports.BookSourcesPage() }
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); return render() }
  const toggle = (tree: unknown, open: boolean) => {
    const details = nodes(tree).find((node) => node.type === 'details')!
    ;(details.props as any).onToggle({ currentTarget: { open } })
  }
  render(); load(() => {})
  let tree = await settle()
  toggle(tree, true); tree = await settle()
  assert.ok(text(tree).includes('备用实现'))
  load(() => {}); tree = await settle()
  toggle(tree, false); tree = render(); toggle(tree, true); tree = await settle()
  assert.ok(text(tree).includes('备用实现'), '重试不能丢弃同域版本后仍跳过加载')
  assert.ok(requests.some((path) => path.includes('domain=')))
})

function refreshButton(tree: unknown): Node | undefined {
  return nodes(tree).find((node) => node.props?.title?.startsWith('刷新') && node.props.title.endsWith('最新章节'))
}

function renderRefreshing({ status = 'done', refreshPending, mixed = false }: { status?: string; refreshPending?: Promise<void>; mixed?: boolean } = {}) {
  let cursor = 0
  const slots: unknown[] = []
  let load: ((settle: () => void) => unknown) | undefined
  const requests: string[] = []
  const source = { sourceId, name: '书源', group: '测试分组', enabled: true, customOrder: 0, sourceRevision: 'r', origin: 'account' }
  const saved = { sourceId, sourceFingerprint: 'fp', name: '书源', bookUrl: '/book', sourceEnabled: true, status: 'saved', editionKey: 'active', lastChapter: '旧章节', searchDurationMs: 100 }
  const discovered = { ...saved, sourceId: 'https://cached.example/source', status: 'discovered', candidateId: 'cached' }
  const result = { ...candidate, sourceId: 'https://search.example/source', candidate: { ...candidate.candidate, lastChapter: '搜索章节' } }
  const refreshSignals: AbortSignal[] = []
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const module = { exports: {} as { BookSourcesPage: () => unknown } }
  runInNewContext(code, { URL, AbortController, module, exports: module.exports, require: (name: string) => {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
    if (name === 'react') return {
      useState: (initial: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (value: unknown) => unknown)(slots[i]) : next }] },
      useRef: (initial: unknown) => { const i = cursor++; return slots[i] ?? (slots[i] = { current: initial }) },
      useMemo: (fn: () => unknown) => fn(), useEffect() {},
    }
    if (name === 'react-router-dom') return { useParams: () => ({ bookId: 'book' }), useNavigate: () => () => {}, useLocation: () => ({ pathname: '/books/book/sources' }), Link: 'a' }
    if (name.includes('book-identity')) return identity
    if (name.includes('source-domain')) return domains
    if (name.includes('book-source-groups')) return { groupBookSourcesByDomain }
    if (name.includes('time-format')) return { formatSourceRuleDateTime }
    if (name.includes('book-cache-context')) return { useBookCache: () => ({ invalidate() {} }) }
    if (name.includes('use-page-resource')) return { usePageNavigation: () => null, usePageLoadEffect: (effect: typeof load) => { load = effect } }
    if (name.includes('use-book-search')) return { useBookSearch: () => ({ failedSources: [], sourceSummaries: mixed ? [source, { ...source, sourceId: result.sourceId }] : [source], candidates: mixed ? [result] : [], candidateSearchId: () => 'search', searchId: '', status, message: '', isTargetedSearch: false }) }
    if (name.includes('api.ts')) return { apiFetch: async (path: string, options?: { signal?: AbortSignal }) => {
      requests.push(path)
      if (path.endsWith('reading-info')) return { book: { name: '目标书', activeEditionKey: 'active' } }
      if (path.endsWith('/cached/open')) return { edition: { editionKey: 'cached-edition' } }
      if (path === '/api/books') return { edition: { editionKey: 'search-edition' } }
      if (path.includes('/toc/refresh')) {
        if (options?.signal) refreshSignals.push(options.signal)
        const editionKey = new URL(path, 'https://test.example').searchParams.get('editionKey')
        if (editionKey === (mixed ? 'search-edition' : 'active')) await refreshPending
        return { chapterCount: 10, latestChapterTitle: editionKey === 'active' ? '新章节标题' : `最新章节 ${editionKey}`, unreadChapterCount: 0, position: null, previousChapterCount: 9, hasNewChapters: true }
      }
      return { sources: mixed ? [discovered, saved] : [saved], sourceSummaries: mixed ? [source, { ...source, sourceId: discovered.sourceId }] : [source], activeEditionKey: 'active' }
    } }
    return {}
  } })
  const render = () => { cursor = 0; return module.exports.BookSourcesPage() }
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); return render() }
  return { render, settle, requests, refreshSignals, runLoad: () => load?.(() => {}) }
}

test('按列表顺序刷新已保存、已发现和本次搜索的书源', async () => {
  const page = renderRefreshing({ mixed: true })
  page.render(); page.runLoad()
  refreshButton(await page.settle())?.props?.onClick?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const content = text(page.render())
  assert.ok(content.includes('最新章节 cached-edition'))
  assert.ok(content.includes('最新章节 search-edition'))
  assert.deepEqual(page.requests.filter((path) => path.includes('/toc/refresh')).map((path) => new URL(path, 'https://test.example').searchParams.get('editionKey')), ['active', 'search-edition', 'cached-edition'])
})

test('标题栏右上角显示刷新按钮，搜索中禁用', async () => {
  const idle = renderRefreshing({ status: 'done' })
  idle.render(); idle.runLoad(); const idleTree = await idle.settle()
  const idleButton = refreshButton(idleTree)
  assert.ok(idleButton, '应渲染刷新按钮')
  assert.equal(idleButton?.props?.disabled, false)

  const searching = renderRefreshing({ status: 'loading' })
  searching.render(); searching.runLoad(); const searchingTree = await searching.settle()
  assert.equal(refreshButton(searchingTree)?.props?.disabled, true)
})

test('刷新已保存版本时显示该版本的加载状态，完成后更新最新章节', async () => {
  let finishRefresh!: () => void
  const refreshPending = new Promise<void>((resolve) => { finishRefresh = resolve })
  const page = renderRefreshing({ refreshPending })
  page.render(); page.runLoad(); let tree = await page.settle()
  assert.ok(text(tree).includes('旧章节'))
  refreshButton(tree)?.props?.onClick?.()
  const loadingIndicators = (value: unknown) => nodes(value).filter((node) => typeof node.type === 'function' && node.type.name === 'SourceChapterLoading')
  const pendingTree = page.render()
  assert.equal(loadingIndicators(pendingTree).length, 1, '正在请求的版本应显示加载图标')
  assert.ok(text(pendingTree).includes('旧章节'), '刷新期间应保留最新章节文字')
  finishRefresh()
  tree = await page.settle()
  assert.equal(loadingIndicators(tree).length, 0, '请求完成后应移除加载状态')
  assert.ok(page.requests.some((path) => path.includes('/toc/refresh?editionKey=active')), '应按 editionKey 请求刷新')
  assert.ok(text(tree).includes('新章节标题'), '应显示刷新后的最新章节')
})


test('取消刷新会中止当前请求并跳过后续来源，保留已完成的章节信息', async () => {
  let finishRefresh!: () => void
  const refreshPending = new Promise<void>((resolve) => { finishRefresh = resolve })
  const page = renderRefreshing({ mixed: true, refreshPending })
  page.render(); page.runLoad()
  refreshButton(await page.settle())?.props?.onClick?.()
  const pending = await page.settle()
  assert.ok(text(pending).includes('新章节标题'))
  const cancelButton = nodes(pending).find((node) => node.props?.title === '取消刷新')
  assert.equal(cancelButton?.props?.disabled, false)
  assert.equal(page.refreshSignals.length, 2)
  cancelButton?.props?.onClick?.()
  assert.equal(page.refreshSignals[1]?.aborted, true)

  finishRefresh()
  const cancelled = await page.settle()
  assert.equal(refreshButton(cancelled)?.props?.disabled, false)
  assert.ok(text(cancelled).includes('新章节标题'))
  assert.ok(!text(cancelled).includes('最新章节 search-edition'))
  assert.ok(!page.requests.some((path) => path.endsWith('/cached/open')))
})
