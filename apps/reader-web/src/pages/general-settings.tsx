import { DismissibleMessage } from '../components/dismissible-message.tsx'
import { PageHeader } from '../components/page-header.tsx'
import { useId, useState } from 'react'
import { DialogPresence } from '../components/ui/animated-dialog.tsx'
import { Sheet } from '../components/ui/sheet.tsx'
import { Button } from '../components/ui/button.tsx'
import { Select } from '../components/ui/select.tsx'
import { useAuth } from '../lib/auth-context.tsx'
import { useReaderSettings } from '../lib/settings-context.tsx'
import { apiFetch, type ApiBookshelfSortMode } from '../lib/api.ts'
import { DEFAULT_SEARCH_CONCURRENCY, MAX_SEARCH_CONCURRENCY, MIN_SEARCH_CONCURRENCY } from '../../shared/search-settings.ts'

export function GeneralSettingsPage() {
  const { user } = useAuth()
  const titleId = useId()
  const searchTitleId = useId()
  const { settings, saving, error, updateSettings } = useReaderSettings()

  const cacheTitleId = useId()
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [cacheError, setCacheError] = useState('')
  const [cacheCleared, setCacheCleared] = useState(false)

  async function clearChapterCache() {
    setClearing(true)
    setCacheError('')
    try {
      await apiFetch<{ ok: true }>('/api/settings/chapter-cache', { method: 'DELETE' }, user?.id)
      setConfirmClear(false)
      setCacheCleared(true)
    } catch (reason) {
      setCacheError(reason instanceof Error ? reason.message : '清除正文缓存失败')
    } finally {
      setClearing(false)
    }
  }

  return <section className="page-stack page-narrow general-settings-page">
    <PageHeader backTo="/account/settings" title="通用设置" description="调整书架和应用的通用偏好。" />
    <section className="settings-detail-section" aria-labelledby={titleId}>
      <h2 id={titleId}>书架</h2>
      <div className="reader-setting-row general-setting-row">
        <div><strong>书架排序</strong><p className="muted small">按右侧选择方式排列，未读书籍排在末尾</p></div>
        <label className="general-setting-select"><span className="sr-only">书架排序</span><Select value={settings.general.bookshelfSort} onChange={(event) => void updateSettings({ general: { bookshelfSort: event.target.value as ApiBookshelfSortMode } }).catch(() => undefined)}><option value="addedAt">加入时间</option><option value="lastReadAt">阅读时间</option></Select></label>
      </div>
      <div className="reader-setting-row general-setting-row">
        <div><strong>书架刷新并发数</strong><p className="muted small">同时检查更新的书籍数量</p></div>
        <label className="general-setting-select"><span className="sr-only">书架刷新并发数</span><Select value={settings.general.bookshelfRefreshConcurrency ?? 5} onChange={(event) => void updateSettings({ general: { bookshelfRefreshConcurrency: Number(event.target.value) } }).catch(() => undefined)}>{[5, 6, 7, 8, 9, 10].map((value) => <option key={value} value={value}>{value}个{value === 5 ? '（默认）' : ''}</option>)}</Select></label>
      </div>
    </section>
    <section className="settings-detail-section" aria-labelledby={searchTitleId}>
      <h2 id={searchTitleId}>书源搜索</h2>
      <div className="reader-setting-row general-setting-row">
        <div><strong>搜索并发数</strong><p className="muted small">搜索和切换书源页面并发次数</p></div>
        <label className="general-setting-select"><span className="sr-only">搜索并发数</span><Select value={settings.general.searchConcurrency ?? DEFAULT_SEARCH_CONCURRENCY} onChange={(event) => void updateSettings({ general: { searchConcurrency: Number(event.target.value) } }).catch(() => undefined)}>{Array.from({ length: MAX_SEARCH_CONCURRENCY - MIN_SEARCH_CONCURRENCY + 1 }, (_, index) => MIN_SEARCH_CONCURRENCY + index).map((value) => <option key={value} value={value}>{value}个{value === DEFAULT_SEARCH_CONCURRENCY ? '（默认）' : ''}</option>)}</Select></label>
      </div>
    </section>
    <section className="settings-detail-section" aria-labelledby={cacheTitleId}>
      <h2 id={cacheTitleId}>缓存</h2>
      <div className="reader-setting-row general-setting-row">
        <div><strong>正文缓存</strong><p className="muted small">清除后，重新打开章节时会从书源获取正文</p></div>
        <Button variant="secondary" size="sm" onClick={() => { setCacheError(''); setCacheCleared(false); setConfirmClear(true) }}>清除正文缓存</Button>
      </div>
      {cacheCleared ? <DismissibleMessage className="success compact-message" role="status" onDismiss={() => setCacheCleared(false)}>正文缓存已清除</DismissibleMessage> : null}
    </section>
    <DialogPresence>{confirmClear ? <Sheet open title="清除正文缓存？" onOpenChange={(open) => { if (!open && !clearing) setConfirmClear(false) }}>
      <p>将清除当前账号的章节正文缓存。目录、书架、阅读进度、书签和笔记会保留。</p>
      {cacheError ? <DismissibleMessage className="error compact-message" role="alert" onDismiss={() => setCacheError('')}>{cacheError}</DismissibleMessage> : null}
      <div className="actions">
        <Button variant="secondary" disabled={clearing} onClick={() => setConfirmClear(false)}>取消</Button>
        <Button disabled={clearing} onClick={() => void clearChapterCache()}>{clearing ? '正在清除…' : '确认清除'}</Button>
      </div>
    </Sheet> : null}</DialogPresence>
    {saving ? <p className="muted small" role="status">正在保存…</p> : null}
    {error === undefined ? null : <DismissibleMessage className="error compact-message" role="alert">{error}</DismissibleMessage>}
  </section>
}
