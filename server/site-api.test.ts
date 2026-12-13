import assert from 'node:assert/strict'
import test from 'node:test'
import { api, restoreSiteRoute, signInRequired } from '../client/src/api'

test('Sites 过期会话进入顶层登录一次，并恢复原 Toy 看板和日期', async t => {
  const origin = 'https://test.chatgpt.site'
  const hash = '#/analytics?platform=bilibili-toy&range=today'
  const location = new URL('/' + hash, origin)
  const visited: string[] = []
  const storage = new Map<string, string>()
  const browser = {
    location: Object.assign(location, { replace: (url: string) => visited.push(url) }),
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    history: { replaceState: (_state: unknown, _title: string, path: string) => { location.hash = path } },
  }
  Object.assign(browser, { top: browser })
  Object.defineProperty(globalThis, 'window', { value: browser, configurable: true })
  t.after(() => Reflect.deleteProperty(globalThis, 'window'))
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('<title>Sign in required</title>',
    { status: 401, headers: { 'Content-Type': 'text/html' } }))
  for (const result of await Promise.allSettled([api('/analytics/by-platform'), api('/sync/logs?limit=20')])) {
    assert.equal(result.status, 'rejected')
    assert.equal(result.reason.message, signInRequired)
  }
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(visited.length, 1)
  const login = new URL(visited[0], origin)
  assert.equal(login.pathname, '/signin-with-chatgpt')
  assert.equal(login.searchParams.get('return_to'), '/' + hash)
  location.hash = ''
  restoreSiteRoute()
  assert.equal(location.hash, hash)
  location.hash = ''
  restoreSiteRoute()
  assert.equal(location.hash, '')
})

test('短暂网关错误只重试读取，有明确权限错误或写入请求时保留失败', async t => {
  Object.defineProperty(globalThis, 'window', { value: { location: new URL('https://test.chatgpt.site/') }, configurable: true })
  t.after(() => Reflect.deleteProperty(globalThis, 'window'))
  let calls = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () => ++calls === 1
    ? new Response('', { status: 429, headers: { 'Retry-After': '0' } })
    : Response.json({ ok: true }))
  assert.deepEqual(await api('/platforms'), { ok: true })
  assert.equal(calls, 2)
  fetch.mock.mockImplementation(async () => new Response('Forbidden', { status: 403 }))
  await assert.rejects(api('/sync/logs?limit=20'), /无权访问/)
  fetch.mock.mockImplementation(async () => new Response('Unavailable', { status: 503 }))
  await assert.rejects(api('/sync/trigger', 'POST'), /HTTP 503/)
  assert.equal(fetch.mock.callCount(), 4)
})
