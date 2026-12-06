import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { importSources } from '@legado/source-core'
import { MemoryReaderRepository } from '../server/db/repository.ts'
import { createReaderRuntime } from '../server/runtime/reader-runtime.ts'
import { compareImportCandidates } from '../server/runtime/source-comparison.ts'
import { bookIdentityKey, sameBookIdentity } from '../shared/book-identity.ts'
import { fallbackChapterForPosition } from '../src/lib/source-position.ts'

process.env.SOURCE_RUNTIME_STATE_KEY = 'book-sources-tests-runtime-state-key-32-bytes'

async function setup(ruleContent?: Record<string, string>) {
  const repository = new MemoryReaderRepository()
  const definitions = ['a', 'b'].map((id) => ({ bookSourceUrl: `https://${id === 'a' ? '8.8.8.8' : '8.8.4.4'}/source`, bookSourceName: `来源${id}`, ...(ruleContent === undefined ? {} : { ruleContent }), bookSourceType: 0, lastUpdateTime: 10, searchUrl: `/search-${id}`, ruleSearch: { bookList: 'article', name: 'h2@text', author: '.author@text', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1@text', author: '.author@text', tocUrl: 'a@href' } }))
  const imported = await importSources({ kind: 'text', text: JSON.stringify(definitions) })
  const candidates = compareImportCandidates(imported, new Map())
  const previewId = randomUUID()
  await repository.saveImportPreview('user-a', { previewId, expiresAt: new Date(Date.now() + 60_000).toISOString(), candidates, writableCount: candidates.length }, 'https://8.8.8.8/sources')
  await repository.commitImportPreview('user-a', previewId, candidates.map((item) => item.id))
  const sources = await repository.listSourcesForUser('user-a')
  const run = await repository.createSearch('user-a', { keyword: '目标书', sourceId: sources[0]!.sourceId, sourceIds: sources.map((item) => item.sourceId) })
  return { repository, runtime: createReaderRuntime(repository), run }
}
function fixtureResponse(url: URL | string): Response {
  const path = new URL(String(url)).pathname
  return path.startsWith('/search-')
    ? new Response(`<article><h2>目标书</h2><span class="author">作者</span><a href="/book-${path.at(-1)}">详情</a></article>`)
    : new Response('<h1>目标书</h1><span class="author">作者</span><a href="/toc">目录</a>')
}

test('book identity never automatically merges missing or different authors', () => {
  assert.equal(sameBookIdentity(' 目标书 ', '作者', '目标书', ' 作者 '), true)
  assert.equal(sameBookIdentity('目标书', undefined, '目标书', undefined), false)
  assert.equal(sameBookIdentity('目标书', '作者', '目标书', '另一位作者'), false)
  assert.equal(bookIdentityKey('目标书', '作者未知'), undefined)
})

test('source switching keeps the raw chapter index when titles cannot be matched', () => {
  const chapters = [
    { chapterId: 'chapter-1', sourceId: 'source', bookUrl: 'book', chapterUrl: 'chapter-1', index: 1, title: '第一章' },
    { chapterId: 'chapter-2', sourceId: 'source', bookUrl: 'book', chapterUrl: 'chapter-2', index: 2, title: '第二章' },
    { chapterId: 'chapter-3', sourceId: 'source', bookUrl: 'book', chapterUrl: 'chapter-3', index: 3, title: '第三章' },
  ]
  assert.equal(fallbackChapterForPosition(chapters, 2)?.chapterId, 'chapter-2')
})

test('web pagination clears the source cursor after the final page', async (t) => {
  const imported = await importSources({ kind: 'text', text: JSON.stringify({
    bookSourceUrl: 'https://8.8.8.8/pagination-source',
    bookSourceName: '分页源',
    bookSourceType: 0,
    searchUrl: '/search',
    ruleSearch: { bookList: 'article', name: 'h2@text', author: '.author@text', bookUrl: 'a@href', nextPage: '.next@href' },
    ruleBookInfo: { name: 'h1@text', author: '.author@text', tocUrl: 'a@href' },
  }) })
  const candidates = compareImportCandidates(imported, new Map())
  const repository = new MemoryReaderRepository()
  const previewId = randomUUID()
  await repository.saveImportPreview('user-a', { previewId, expiresAt: new Date(Date.now() + 60_000).toISOString(), candidates, writableCount: candidates.length }, 'https://8.8.8.8/pagination-source')
  await repository.commitImportPreview('user-a', previewId, candidates.map((item) => item.id))
  const source = (await repository.listSourcesForUser('user-a'))[0]!
  const run = await repository.createSearch('user-a', { keyword: '目标书', sourceId: source.sourceId, sourceIds: [source.sourceId] })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => {
    calls.push(String(url))
    return calls.length === 1
      ? new Response('<article><h2>目标书</h2><span class="author">作者</span><a href="/book-1">详情</a></article><a class="next" href="/search?page=2">下一页</a>')
      : new Response('<main></main>')
  })
  const runtime = createReaderRuntime(repository)
  const first = await runtime.runSearchBatch('user-a', run.id)
  assert.ok(first.sourceResults[0]?.nextCursor !== undefined)
  const final = await runtime.runSearchBatch('user-a', run.id, { nextPage: true })
  assert.equal(final.sourceResults[0]?.nextCursor, undefined)
  assert.equal(calls.length, 2)
})
test('opening a selected source survives candidate snapshot reordering', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  const batch = await runtime.runSearchBatch('user-a', run.id)
  const selected = batch.candidates[0]!
  await repository.updateSearch('user-a', run.id, { candidates: [...batch.candidates].reverse() })
  const identity = { sourceId: selected.sourceId, sourceFingerprint: selected.sourceFingerprint, bookUrl: selected.candidate.bookUrl }
  const created = await runtime.createBookFromSearch('user-a', run.id, 0, undefined, false, false, identity)
  assert.equal(created.edition.sourceId, selected.sourceId)
  await assert.rejects(runtime.createBookFromSearch('user-a', run.id, 0, undefined, false, false, { ...identity, bookUrl: 'https://8.8.8.8/missing' }), /无效/u)
})
test('sources persist, deduplicate, open lazily and preserve book and active edition', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  assert.equal((await runtime.runSearchBatch('user-a', run.id)).candidates.length, 2)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  assert.equal((await repository.listEditions('user-a', created.book.id)).length, 1)
  assert.equal((await repository.listBookSourceCandidates('user-a', created.book.id)).length, 2)
  await runtime.createBookFromSearch('user-a', run.id, 0)
  assert.equal((await repository.listBookSourceCandidates('user-a', created.book.id)).length, 2)
  const before = await repository.getBook('user-a', created.book.id)
  const list = await runtime.listBookSources('user-a', created.book.id)
  assert.equal(list.sources.length, 2)
  assert.equal(list.sources[0]?.status, 'saved')
  const candidate = list.sources.find((item) => item.status === 'discovered')
  assert.ok(candidate?.status === 'discovered')
  t.mock.method(repository, 'listBookSourceCandidates', async () => { throw new Error('打开候选来源不应读取候选全集') })
  t.mock.method(repository, 'listEditions', async () => { throw new Error('打开候选来源不应读取版本全集') })
  await assert.rejects(runtime.openBookSource('user-a', created.book.id, 'invalid-candidate-id'), /书籍来源不存在/u)
  const edition = await runtime.openBookSource('user-a', created.book.id, candidate.candidateId)
  assert.notEqual(edition.editionKey, created.edition.editionKey)
  assert.deepEqual(await repository.getBook('user-a', created.book.id), before)
  assert.equal(await repository.getPosition('user-a', created.book.id, edition.editionKey), null)
  assert.equal((await runtime.listBookSources('user-a', created.book.id)).sources.every((item) => item.status === 'saved'), true)
  const calls = fetch.mock.callCount()
  await runtime.openBookSource('user-a', created.book.id, candidate.candidateId)
  assert.equal(fetch.mock.callCount(), calls)
  await assert.rejects(runtime.openBookSource('user-b', created.book.id, candidate.candidateId), /不存在/u)
  await assert.rejects(runtime.listBookSources('user-b', created.book.id), /不存在/u)
})

test('cached JavaScript candidates keep detail rehydration state', async () => {
  const repository = new MemoryReaderRepository()
  const imported = await importSources({ kind: 'text', text: JSON.stringify({
    bookSourceUrl: 'https://js-cache.test/source',
    bookSourceName: 'JavaScript 缓存源',
    bookSourceType: 0,
    mainJs: [
      'function search(key) { return [{ name: key, author: "作者", bookUrl: "/book-a", variable: "{\\"token\\":\\"a\\"}", cacheToken: "a" }, { name: key, author: "作者", bookUrl: "/book-b", variable: "{\\"token\\":\\"b\\"}", cacheToken: "b" }]; }',
      'function getBookInfo(book) { if (book.bookUrl.endsWith("/book-b") && (book.variable !== "{\\"token\\":\\"b\\"}" || book.rawFields.cacheToken !== "b")) throw new Error("cached detail state missing"); return { tocUrl: book.bookUrl + "/toc" }; }',
    ].join('\n'),
  }) })
  const candidates = compareImportCandidates(imported, new Map())
  const previewId = randomUUID()
  await repository.saveImportPreview('user-a', { previewId, expiresAt: new Date(Date.now() + 60_000).toISOString(), candidates, writableCount: candidates.length }, 'https://js-cache.test/source')
  await repository.commitImportPreview('user-a', previewId, candidates.map((item) => item.id))
  const source = (await repository.listSourcesForUser('user-a'))[0]!
  const run = await repository.createSearch('user-a', { keyword: '目标书', sourceId: source.sourceId, sourceIds: [source.sourceId] })
  const runtime = createReaderRuntime(repository)
  const batch = await runtime.runSearchBatch('user-a', run.id)
  assert.equal(batch.candidates.length, 2)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const discovered = (await runtime.listBookSources('user-a', created.book.id)).sources.find((item) => item.status === 'discovered')
  assert.ok(discovered?.status === 'discovered')
  const edition = await runtime.openBookSource('user-a', created.book.id, discovered.candidateId)
  assert.equal(edition.bookUrl, 'https://js-cache.test/book-b')
})

test('sources arriving after shelving are cached at batch settlement', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  let bookId = ''
  await runtime.runSearchBatchStream('user-a', run.id, async (_source, snapshot) => {
    if (bookId.length === 0) bookId = (await runtime.createBookFromSearch('user-a', snapshot.id, 0)).book.id
  })
  assert.equal((await repository.listBookSourceCandidates('user-a', bookId)).length, 2)
})
test('different authors cannot attach to a known book and unknown authors are not cached automatically', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => {
    const text = await fixtureResponse(url).text()
    return new Response(new URL(String(url)).pathname === '/search-b' ? text.replace('>作者<', '>其他作者<') : text)
  })
  const known = await setup()
  const batch = await known.runtime.runSearchBatch('user-a', known.run.id)
  const first = batch.candidates.findIndex((item) => item.candidate.author === '作者')
  const other = batch.candidates.findIndex((item) => item.candidate.author === '其他作者')
  const created = await known.runtime.createBookFromSearch('user-a', known.run.id, first)
  assert.equal((await known.runtime.listBookSources('user-a', created.book.id)).sources.length, 1)
  await assert.rejects(known.runtime.createBookFromSearch('user-a', known.run.id, other, created.book.id), /不匹配/u)
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => new Response((await fixtureResponse(url).text()).replace('<span class="author">作者</span>', '')))
  const unknown = await setup()
  await unknown.runtime.runSearchBatch('user-a', unknown.run.id)
  const selected = await unknown.runtime.createBookFromSearch('user-a', unknown.run.id, 0)
  assert.equal((await unknown.repository.listBookSourceCandidates('user-a', selected.book.id)).length, 0)
  assert.equal((await unknown.runtime.listBookSources('user-a', selected.book.id)).sources.length, 1)
})
test('detail mismatch and unavailable sources preserve the active edition', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const item = (await runtime.listBookSources('user-a', created.book.id)).sources.find((source) => source.status === 'discovered')
  assert.ok(item?.status === 'discovered')
  const before = await repository.getBook('user-a', created.book.id)
  t.mock.method(globalThis, 'fetch', async () => new Response('<h1>另一本书</h1><span class="author">其他作者</span>'))
  await assert.rejects(runtime.openBookSource('user-a', created.book.id, item.candidateId), /不匹配/u)
  assert.deepEqual(await repository.getBook('user-a', created.book.id), before)
  assert.equal((await repository.listEditions('user-a', created.book.id)).length, 1)
  for (const action of ['disable', 'enable', 'delete'] as const) {
    const state = (await repository.listSourceStatesForUser('user-a')).find((entry) => entry.source.sourceId === item.sourceId)!
    await repository.applySourceActions('user-a', action, [{ sourceId: item.sourceId, expectedSourceRevision: state.sourceRevision }])
    const sources = (await runtime.listBookSources('user-a', created.book.id)).sources
    assert.equal(sources.length, action === 'delete' ? 1 : 2)
    if (action === 'disable') {
      assert.equal(sources.find((source) => source.sourceId === item.sourceId)?.sourceEnabled, false)
      await assert.rejects(runtime.openBookSource('user-a', created.book.id, item.candidateId), /不可用/u)
    }
    if (action === 'enable') assert.equal(sources.find((source) => source.sourceId === item.sourceId)?.sourceEnabled, true)
  }
})
test('cache failure is separate from successful shelving', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  t.mock.method(repository, 'saveBookSourceCandidates', async () => { throw new Error('fixture cache failure') })
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  assert.equal(created.cacheWarning?.code, 'source-cache-failed')
  assert.equal((await repository.getHome('user-a')).bookshelf[0]?.book.id, created.book.id)
})

test('partial and cancelled batches cache only committed successful candidates', async (t) => {
  for (const cancel of [false, true]) {
    t.mock.method(globalThis, 'fetch', async (url: URL | string, init?: RequestInit) => {
      if (new URL(String(url)).pathname === '/search-b') {
        if (!cancel) throw new Error('fixture source unavailable')
        return new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }) })
      }
      return fixtureResponse(url)
    })
    const { repository, runtime, run } = await setup()
    let bookId = ''
    const batch = await runtime.runSearchBatchStream('user-a', run.id, async (_source, snapshot) => {
      if (bookId.length === 0 && snapshot.candidates.length > 0) {
        bookId = (await runtime.createBookFromSearch('user-a', run.id, 0)).book.id
        if (cancel) await runtime.cancelSearch('user-a', run.id)
      }
    })
    assert.equal(batch.sourceStatus, cancel ? 'cancelled' : 'partial')
    assert.equal((await repository.listBookSourceCandidates('user-a', bookId)).length, 1)
    t.mock.restoreAll()
  }
})

test('updated source fingerprints invalidate discovered and saved entries', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const state = (await repository.listSourceStatesForUser('user-a'))[0]!
  const imported = await importSources({ kind: 'text', text: JSON.stringify({ ...state.source.normalizedSource, searchUrl: '/updated', lastUpdateTime: 100 }) })
  const candidates = compareImportCandidates(imported, new Map([[state.source.sourceId, state]]))
  const previewId = randomUUID()
  await repository.saveImportPreview('user-a', { previewId, expiresAt: new Date(Date.now() + 60_000).toISOString(), candidates, writableCount: candidates.length }, 'https://8.8.8.8/update')
  await repository.commitImportPreview('user-a', previewId, candidates.map((item) => item.id))
  assert.equal((await runtime.listBookSources('user-a', created.book.id)).sources.length, 1)
})

test('正文已保存时，书源状态结算失败不阻断首次阅读且释放租约', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => new URL(String(url)).pathname === '/chapter-1' ? new Response('<main>第一章正文</main>') : fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', created.edition.sourceId)
  assert.ok(source)
  t.mock.method(repository, 'getSourceForUser', async () => ({ ...source, normalizedSource: { ...source.normalizedSource, ruleContent: { content: 'main@text' } } }))
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter-1', index: 0, title: '第一章', rawFields: {}, traceRef: '' }
  const { chapterIdFor } = await import('../server/runtime/reader-runtime.ts')
  const chapterId = chapterIdFor(chapter)
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'r1', chapters: [chapter], bookPatch: { lastCheckTime: Date.now(), totalChapterNum: 1 } })
  t.mock.method(repository, 'saveSourceRuntimeState', async () => { throw new Error('fixture state persistence failure') })
  const first = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId)
  assert.equal(first.content.cleaned, '第一章正文')
  assert.match(first.runtimeWarning ?? '', /fixture state persistence failure/u)
  for (const [error, expected] of [
    [new Error('书源运行状态超过大小限制'), '书源运行状态超过大小限制'],
    [new Error('request failed Authorization: Bearer private-token'), 'request failed Authorization=[redacted]'],
    [new Error('Failed query: update source_runtime_state\nparams: private-sql-parameter', { cause: Object.assign(new Error('connection timeout postgres://user:private-password@localhost/db password=private-password'), { code: 'ETIMEDOUT' }) }), 'ETIMEDOUT: connection timeout [redacted] password=[redacted]'],
    [new Error('Failed query: update source_runtime_state\nparams: private-sql-parameter'), '数据库执行失败'],
    ['unexpected failure', 'unexpected failure'],
  ] as const) {
    t.mock.method(repository, 'saveSourceRuntimeState', async () => { throw error })
    const warnings: unknown[][] = []
    t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args) })
    const refreshed = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId, true)
    assert.equal(refreshed.content.cleaned, '第一章正文')
    assert.ok(refreshed.runtimeWarning?.includes(expected), refreshed.runtimeWarning)
    assert.ok(JSON.stringify(warnings).includes(expected))
    assert.equal(JSON.stringify([refreshed.runtimeWarning, warnings]).includes('private-'), false)
  }
  t.mock.method(repository, 'saveSourceRuntimeState', async () => null)
  const conflict = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId, true)
  assert.match(conflict.runtimeWarning ?? '', /书源运行状态已被其他请求更新/u)
  const cached = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId)
  assert.equal(cached.content.cleaned, first.content.cleaned)
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('fixture network failure at https://example.test/?token=private-token') })
  await assert.rejects(runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId, true), { message: '正文读取失败：书源请求失败' })
  t.mock.method(globalThis, 'fetch', async () => new Response('<main>刷新正文</main>'))
  t.mock.method(repository, 'saveContent', async () => { throw new Error('fixture content write failure') })
  await assert.rejects(runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId, true), /fixture content write failure/u)
  const lease = await repository.acquireSourceRuntimeLease('user-a', source.sourceId, source.fingerprint, 'after-failure', 1000)
  assert.ok(lease)
})

test('缓存中的截断正文再次读取时仍返回截断提示', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', created.edition.sourceId)
  assert.ok(source)
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter-truncated', index: 0, title: '第一章', rawFields: {}, traceRef: '' }
  const { chapterIdFor } = await import('../server/runtime/reader-runtime.ts')
  const chapterId = chapterIdFor(chapter)
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'r-truncated', chapters: [chapter], bookPatch: { lastCheckTime: Date.now(), totalChapterNum: 1 } })
  await repository.saveContent('user-a', {
    userId: 'user-a',
    bookId: created.book.id,
    editionKey: created.edition.editionKey,
    chapterId,
    tocRevision: 'r-truncated',
    sourceFingerprint: source.fingerprint,
    content: { chapter: { sourceId: chapter.sourceId, bookUrl: chapter.bookUrl, chapterUrl: chapter.chapterUrl, index: chapter.index }, contentType: 'text', raw: '截断正文', cleaned: '截断正文', pages: ['截断正文'], resources: [], truncated: true },
  })
  const cached = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId)
  assert.equal(cached.content.cleaned, '截断正文')
  assert.match(cached.runtimeWarning ?? '', /截断/u)
})

test('重复的正文下一页地址正常结束分页且不产生截断告警', async (t) => {
  let chapterRequests = 0
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => {
    if (new URL(String(url)).pathname !== '/chapter-loop') return fixtureResponse(url)
    chapterRequests++
    return new Response('<main>本章正文</main><a class="next" href="/chapter-loop">下一页</a>')
  })
  const { repository, runtime, run } = await setup({ content: 'main@text', nextContentUrl: '.next@href' })
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', created.edition.sourceId)
  assert.ok(source)
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter-loop', index: 0, title: '第一章', rawFields: {}, traceRef: '' }
  const { chapterIdFor } = await import('../server/runtime/reader-runtime.ts')
  const chapterId = chapterIdFor(chapter)
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'loop', chapters: [chapter], bookPatch: { lastCheckTime: 1, totalChapterNum: 1 } })
  const first = await runtime.getOrLoadContentDisplay('user-a', created.book.id, created.edition.editionKey, chapterId, true)
  const cached = await runtime.getOrLoadContentDisplay('user-a', created.book.id, created.edition.editionKey, chapterId)
  const full = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId)
  for (const result of [first, cached, full]) assert.equal(result.runtimeWarning, undefined)
  assert.equal(first.content.cleaned, '本章正文')
  assert.equal(chapterRequests, 1)
})

test('reader-web 正文规则的非法替换组按 Android 字面回退语义处理', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => {
    if (new URL(String(url)).pathname === '/chapter-regex-replacement') {
      return new Response('<main>前缀 (a) 后缀 a</main>')
    }
    return fixtureResponse(url)
  })
  const { repository, runtime, run } = await setup({ content: 'main@text', replaceRegex: '##(a)##$2' })
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', created.edition.sourceId)
  assert.ok(source)
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter-regex-replacement', index: 0, title: '第一章', rawFields: {}, traceRef: '' }
  const { chapterIdFor } = await import('../server/runtime/reader-runtime.ts')
  const chapterId = chapterIdFor(chapter)
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'regex-replacement', chapters: [chapter], bookPatch: { lastCheckTime: 1, totalChapterNum: 1 } })

  const result = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId, true)

  assert.equal(result.content.cleaned, '　　前缀 $2 后缀 a')
})

test('正文清理失败提示规则错误，旧缓存选择器错误不再断言截断', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => {
    if (new URL(String(url)).pathname !== '/chapter-cleanup') return fixtureResponse(url)
    return new Response('<main>第一章 测试<br>本章正文</main>')
  })
  const { repository, runtime, run } = await setup({ content: 'main@text', replaceRegex: '^\\s*正文卷\\s*\\n?@@^\\s*标题\\n?' })
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', created.edition.sourceId)
  assert.ok(source)
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter-cleanup', index: 0, title: '第一章', rawFields: {}, traceRef: '' }
  const { chapterIdFor } = await import('../server/runtime/reader-runtime.ts')
  const chapterId = chapterIdFor(chapter)
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'cleanup', chapters: [chapter], bookPatch: { lastCheckTime: 1, totalChapterNum: 1 } })
  const first = await runtime.getOrLoadContentDisplay('user-a', created.book.id, created.edition.editionKey, chapterId, true)
  const cached = await runtime.getOrLoadContentDisplay('user-a', created.book.id, created.edition.editionKey, chapterId)
  for (const result of [first, cached]) {
    assert.match(result.runtimeWarning ?? '', /正文已提取，但正文清理规则执行失败：CSS 选择器不受支持/u)
    assert.match(result.content.cleaned, /本章正文/u)
    assert.equal(result.runtimeWarning?.includes('已截断'), false)
  }
  const stored = await runtime.getOrLoadContent('user-a', created.book.id, created.edition.editionKey, chapterId)
  await repository.saveContent('user-a', { ...stored, content: { ...stored.content, truncationReasons: ['CSS 选择器不受支持：Unmatched selector: ?'] } })
  const legacy = await runtime.getOrLoadContentDisplay('user-a', created.book.id, created.edition.editionKey, chapterId)
  assert.match(legacy.runtimeWarning ?? '', /正文处理出现异常：CSS 选择器不受支持/u)
  assert.equal(legacy.runtimeWarning?.includes('已截断'), false)
})

test('目录读取失败包含脱敏后的具体原因', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const { book, edition } = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', edition.sourceId)
  assert.ok(source)
  t.mock.method(repository, 'getSourceForUser', async () => ({
    ...source, normalizedSource: { ...source.normalizedSource, ruleToc: { chapterList: 'article', chapterName: 'h2@text', chapterUrl: 'a@href' } },
  }))
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('fixture network failure https://example.test/?token=private-token') })
  await assert.rejects(runtime.getOrLoadToc('user-a', book.id, edition.editionKey, true), { message: '目录读取失败：书源请求失败' })
})

test('缓存中的截断目录再次读取时仍返回截断提示', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = await repository.getSourceForUser('user-a', created.edition.sourceId)
  assert.ok(source)
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter-truncated-toc', index: 0, title: '第一章', rawFields: {}, traceRef: '' }
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'r-truncated-toc', chapters: [chapter], bookPatch: { lastCheckTime: Date.now(), totalChapterNum: 1 }, truncated: true })
  const cached = await runtime.getOrLoadToc('user-a', created.book.id, created.edition.editionKey)
  assert.equal(cached.truncated, true)
  assert.match(cached.runtimeWarning ?? '', /截断/u)
})

test('封面选择只使用有效同书来源，保留阅读版本并支持恢复默认', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const cached = await repository.listBookSourceCandidates('user-a', created.book.id)
  const candidate = cached.find((item) => item.sourceId !== created.edition.sourceId)!
  await repository.saveBookSourceCandidates('user-a', created.book.id, [{ ...candidate.candidate, candidate: { ...candidate.candidate.candidate, coverUrl: 'https://covers.test/other.jpg' } }])
  const selection = { sourceId: candidate.sourceId, sourceFingerprint: candidate.sourceFingerprint, bookUrl: candidate.bookUrl }
  const before = await repository.getBook('user-a', created.book.id)
  const selected = await runtime.setBookCover('user-a', created.book.id, selection)
  assert.equal(selected.customCoverUrl, 'https://covers.test/other.jpg')
  assert.deepEqual({ ...selected, customCoverUrl: undefined }, { ...before, customCoverUrl: undefined })
  assert.equal((await repository.getHome('user-a')).bookshelf[0]?.book.customCoverUrl, selected.customCoverUrl)
  await runtime.createBookFromSearch('user-a', run.id, 0)
  assert.equal((await repository.getBook('user-a', created.book.id))?.customCoverUrl, selected.customCoverUrl)
  await assert.rejects(runtime.setBookCover('user-b', created.book.id, selection), /不存在/u)
  await assert.rejects(runtime.setBookCover('user-a', created.book.id, { ...selection, sourceFingerprint: 'stale' }), /失效/u)
  await assert.rejects(runtime.setBookCover('user-a', created.book.id, { ...selection, bookUrl: 'https://covers.test/not-this-book' }), /失效/u)
  await assert.rejects(runtime.setBookCover('user-a', created.book.id, { sourceId: created.edition.sourceId, sourceFingerprint: created.edition.sourceFingerprint, bookUrl: created.edition.bookUrl }), /没有可用封面/u)
  assert.equal((await runtime.setBookCover('user-a', created.book.id, null)).customCoverUrl, undefined)
  assert.equal(await repository.setCustomCover('user-b', created.book.id, 'https://covers.test/wrong.jpg'), null)
  const state = await repository.getSourceForUser('user-a', selection.sourceId)
  assert.ok(state?.sourceRevision)
  await repository.applySourceActions('user-a', 'delete', [{ sourceId: state.sourceId, expectedSourceRevision: state.sourceRevision }])
  await assert.rejects(runtime.setBookCover('user-a', created.book.id, selection), /失效/u)
})

test('取消来源封面详情请求后不保存新版本并释放执行槽位', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const candidate = (await runtime.listBookSources('user-a', created.book.id)).sources.find((item) => item.status === 'discovered')!
  assert.ok(candidate.status === 'discovered')
  const controller = new AbortController()
  t.mock.method(globalThis, 'fetch', async () => { controller.abort(); return new Response('<h1>目标书</h1><span class="author">作者</span>') })
  const save = t.mock.method(repository, 'saveEdition')
  const release = t.mock.method(repository, 'releaseExecutionSlot')
  await assert.rejects(runtime.openBookSource('user-a', created.book.id, candidate.candidateId, controller.signal), { name: 'AbortError' })
  assert.equal(save.mock.callCount(), 0); assert.equal(release.mock.callCount(), 1)
  assert.equal((await repository.listEditions('user-a', created.book.id)).length, 1)
})

test('saved and discovered book sources expose cached search duration for sorting after reload', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  const batch = await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const sources = await runtime.listBookSources('user-a', created.book.id)
  assert.equal(sources.sources.length, 2)
  for (const source of sources.sources) {
    const candidate = batch.candidates.find((candidate) => candidate.sourceId === source.sourceId)
    assert.equal(typeof source.searchDurationMs, 'number')
    assert.equal(source.searchDurationMs, candidate?.searchDurationMs)
  }
  assert.equal((await repository.listBookSourceCandidates('user-a', created.book.id)).length, 2)
})

test('本书摘要只传关联来源，域名版本查询保留停用来源且隔离账号', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = (await repository.listSourcesForUser('user-a'))[0]!
  const managed = await repository.listManagedSources('user-a', { all: true, page: 1, pageSize: 50, query: '', status: 'all', sourceIds: [source.sourceId] })
  assert.equal(managed.sources.length, 1)
  await repository.applySourceActions('user-a', 'disable', [{ sourceId: source.sourceId, expectedSourceRevision: managed.sources[0]!.sourceRevision }])
  const page = await repository.listManagedSources('user-a', { all: true, page: 1, pageSize: 50, query: '', status: 'all', domain: source.sourceId })
  assert.equal(page.sources.length, 1)
  assert.equal(page.sources[0]!.enabled, false)
  const other = await repository.listManagedSources('other-user', { all: true, page: 1, pageSize: 50, query: '', status: 'all', domain: source.sourceId })
  assert.equal(other.sources.length, 0)
  const list = await runtime.listBookSources('user-a', created.book.id)
  assert.deepEqual(list.sourceSummaries!.map((item) => item.sourceId).sort(), [...new Set(list.sources.map((item) => item.sourceId))].sort())
  assert.ok(list.sourceSummaries!.some((item) => item.sourceId === source.sourceId && !item.enabled))
  assert.ok(list.sourceSummaries!.every((item) => !('importDisplayUrl' in item) && !('fingerprint' in item) && !('importedAt' in item)))
})

test('执行搜索复用已加载书源生成摘要，本书来源只查询一次摘要', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  const getSource = t.mock.method(repository, 'getSourceForUser')
  const managed = t.mock.method(repository, 'listManagedSources')
  const summaries = t.mock.method(repository, 'listSourceSummaries')
  const received: Array<{ sourceId: string; name: string; sourceRevision: string }> = []
  await runtime.runSearchBatchStream('user-a', run.id, (state, _search, summary) => {
    assert.ok(summary)
    assert.equal(summary.sourceId, state.sourceId)
    assert.ok(summary.sourceRevision.length > 0)
    received.push(summary)
  })
  assert.equal(received.length, 2)
  assert.equal(getSource.mock.callCount(), 2)
  assert.equal(managed.mock.callCount(), 0)
  assert.equal(summaries.mock.callCount(), 0)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  managed.mock.resetCalls(); summaries.mock.resetCalls()
  t.mock.method(repository, 'listEditions', async () => { throw new Error('展示列表不得读取完整版本') })
  t.mock.method(repository, 'listBookSourceCandidates', async () => { throw new Error('展示列表不得读取完整候选') })
  const list = await runtime.listBookSources('user-a', created.book.id)
  assert.equal(managed.mock.callCount(), 1)
  assert.equal(summaries.mock.callCount(), 0)
  assert.equal(list.sourceSummaries!.length, 2)
  assert.deepEqual(new Set(managed.mock.calls[0]!.arguments[1].sourceIds), new Set(list.sources.map((source) => source.sourceId)))
})

test('目录展示缓存只读取精简摘要，保留章节身份与截断提示', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const source = (await repository.listSourcesForUser('user-a')).find((item) => item.sourceId === created.edition.sourceId)!
  const chapter = { sourceId: source.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: 'https://8.8.8.8/chapter', index: 0, title: '第一章', isVip: true, rawFields: { body: '不传输的解析数据'.repeat(1000) }, traceRef: 'internal' }
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: source.fingerprint, revision: 'display-rev', chapters: [chapter], bookPatch: { lastCheckTime: 1, totalChapterNum: 1 }, bookAfter: created.edition.metadata, truncated: true })
  t.mock.method(repository, 'getToc', async () => { throw new Error('不得读取完整目录') })
  t.mock.method(repository, 'getSourceForUser', async () => { throw new Error('不得读取完整书源') })
  const read = t.mock.method(repository, 'getTocSummary')
  const toc = await runtime.getOrLoadTocSummary('user-a', created.book.id, created.edition.editionKey)
  assert.equal(read.mock.callCount(), 1)
  assert.match(toc.runtimeWarning ?? '', /截断/u)
  assert.equal(toc.chapters[0]!.chapterUrl, chapter.chapterUrl)
  assert.equal(toc.chapters[0]!.isVip, true)
  assert.deepEqual(Object.keys(toc.chapters[0]!).sort(), ['chapterId', 'chapterUrl', 'index', 'isVip', 'title'])
  assert.ok(JSON.stringify(toc).length < JSON.stringify(chapter).length / 5)
  const originalGetEdition = repository.getEdition.bind(repository)
  t.mock.method(repository, 'getEdition', async (userId: string, bookId: string, editionKey?: string) => {
    if (userId === 'user-a' && bookId === created.book.id && editionKey === created.edition.editionKey) throw new Error('不得读取完整版本')
    return originalGetEdition(userId, bookId, editionKey)
  })
  await assert.doesNotReject(runtime.getOrLoadTocSummary('user-a', created.book.id, created.edition.editionKey))
  await assert.rejects(runtime.getOrLoadTocSummary('other-user', created.book.id, created.edition.editionKey), /不存在/u)
  const management = await repository.listManagedSources('user-a', { all: true, page: 1, pageSize: 50, query: '', status: 'all', sourceIds: [source.sourceId] })
  await repository.applySourceActions('user-a', 'disable', [{ sourceId: source.sourceId, expectedSourceRevision: management.sources[0]!.sourceRevision }])
  await assert.rejects(runtime.getOrLoadTocSummary('user-a', created.book.id, created.edition.editionKey), /书源不可用/u)
})

test('正文展示命中缓存不读取完整版本书源或重复正文，保留图片与警告', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => fixtureResponse(url))
  const { repository, runtime, run } = await setup()
  await runtime.runSearchBatch('user-a', run.id)
  const created = await runtime.createBookFromSearch('user-a', run.id, 0)
  const chapter = { sourceId: created.edition.sourceId, bookUrl: created.edition.bookUrl, chapterUrl: created.edition.bookUrl + '/1', index: 0, title: '当前标题', rawFields: {}, traceRef: '' }
  const { chapterIdFor } = await import('../server/runtime/reader-runtime.ts')
  const chapterId = chapterIdFor(chapter)
  await repository.saveToc('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: created.edition.sourceFingerprint, revision: 'display', chapters: [chapter], bookPatch: { lastCheckTime: 1, totalChapterNum: 1 } })
  await repository.saveContent('user-a', { userId: 'user-a', bookId: created.book.id, editionKey: created.edition.editionKey, sourceFingerprint: created.edition.sourceFingerprint, tocRevision: 'display', chapterId, content: { chapter, contentType: 'text', cleaned: '正文', raw: '重复原文'.repeat(1000), pages: ['正文'], resources: [{ kind: 'image', url: '/image.jpg' }], finalUrl: 'https://8.8.8.8/final', truncated: true } })
  const getEditionSource = repository.getEditionSource.bind(repository)
  const editionSource = await getEditionSource('user-a', created.book.id, created.edition.editionKey)
  t.mock.method(repository, 'getEditionSource', async (user: string, book: string, edition: string) => user === 'user-a' && book === created.book.id && edition === created.edition.editionKey ? editionSource : null)
  for (const method of ['getEdition', 'getSourceForUser', 'getContent'] as const) t.mock.method(repository, method, async () => { throw new Error('不能查询完整对象') })
  const result = await runtime.getOrLoadContentDisplay('user-a', created.book.id, created.edition.editionKey, chapterId)
  assert.deepEqual(Object.keys(result).sort(), ['content', 'runtimeWarning', 'tocRevision'])
  assert.equal(result.content.cleaned, '正文')
  assert.deepEqual(result.content.resources, [{ kind: 'image', url: '/image.jpg' }])
  assert.equal(result.content.finalUrl, 'https://8.8.8.8/final')
  assert.equal(result.content.chapter.title, '当前标题')
  assert.match(result.runtimeWarning ?? '', /截断/u)
  assert.equal('raw' in result.content, false)
  assert.equal('pages' in result.content, false)
  await assert.rejects(runtime.getOrLoadContentDisplay('other-user', created.book.id, created.edition.editionKey, chapterId), /不存在/u)
})
