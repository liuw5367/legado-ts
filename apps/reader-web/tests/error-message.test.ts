import assert from 'node:assert/strict'
import test from 'node:test'
import { errorMessage } from '../src/lib/error-message.ts'

test('浏览器连接失败提示中文原因，保留书源返回的具体错误', () => {
  for (const message of ['Load failed', 'loadfailed', 'Failed to fetch', 'NetworkError when attempting to fetch resource.']) {
    assert.ok(errorMessage(message).includes('网络') || errorMessage(message).includes('离线'))
  }
  assert.equal(errorMessage('书源登录已过期'), '书源登录已过期')
})
