import { useEffect, useState } from 'react'

export const signInRequired = '登录状态已失效，请重新登录 ChatGPT 后继续查看。'
const signInAttempt = 'workbench.sites.signInAttempt'
const temporaryStatuses = [408, 429, 502, 503, 504]
const signInReturn = 'workbench.sites.signInReturn'
let openingSignIn = false

export const isHostedSite = () => window.location.protocol === 'https:' && window.location.hostname.endsWith('.chatgpt.site')
export const closedGamesPath = '/workbench/closed-games'

export function siteSignInPath() {
  const { pathname, search, hash } = window.location
  return '/signin-with-chatgpt?return_to=' + encodeURIComponent(pathname + search + hash)
}

export function rememberSiteRoute() {
  try {
    window.sessionStorage.setItem(signInReturn, JSON.stringify({ hash: window.location.hash, time: Date.now() }))
  } catch { /* The sign-in URL also includes the return path. */ }
}

export function restoreSiteRoute() {
  try {
    const stored = window.sessionStorage.getItem(signInReturn)
    if (!stored) return
    window.sessionStorage.removeItem(signInReturn)
    const { hash, time } = JSON.parse(stored)
    if (window.location.pathname === '/' && !window.location.hash && typeof hash === 'string' &&
      hash.startsWith('#/') && typeof time === 'number' && Date.now() - time < 900_000 && time <= Date.now()) {
      window.history.replaceState(window.history.state, '', hash)
    }
  } catch { /* Ignore unavailable storage and expired or malformed return paths. */ }
}

function recoverSiteSession() {
  if (openingSignIn || window.top !== window) return
  try {
    const last = Number(window.sessionStorage.getItem(signInAttempt))
    if (Date.now() - last < 60_000) return
    window.sessionStorage.setItem(signInAttempt, String(Date.now()))
    rememberSiteRoute()
    openingSignIn = true
    window.location.replace(siteSignInPath())
  } catch {
    // The sign-in link also works when browser storage or automatic navigation is unavailable.
  }
}

function retryDelay(response: Response) {
  const after = response.headers.get('Retry-After')
  if (!after) return 500
  const milliseconds = /^\d+$/.test(after) ? Number(after) * 1_000 : Date.parse(after) - Date.now()
  return Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 500
}

export async function api<T = void>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const url = '/api' + path
  const options = {
    method, signal,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }
  let response: Response
  for (let attempt = 0; ; attempt++) {
    let delay = 500
    try {
      response = await fetch(url, options)
      if (method !== 'GET' || attempt || !temporaryStatuses.includes(response.status)) break
      delay = retryDelay(response)
      if (delay > 2_000) break
      await response.body?.cancel()
    } catch (failure) {
      if (signal?.aborted) throw failure
      if (method !== 'GET' || attempt) throw new Error('无法连接工作台，请检查网络后重试。')
    }
    await new Promise(resolve => setTimeout(resolve, delay))
    signal?.throwIfAborted()
  }

  const site = isHostedSite()
  const html = response.headers.get('content-type')?.includes('text/html')
  if (site && html && (response.status === 401 ||
    (response.ok && /<title>Sign in required<\/title>/i.test(await response.clone().text())))) {
    recoverSiteSession()
    throw new Error(signInRequired)
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    const message = response.status === 403 ? '当前账号无权访问此工作台。'
      : response.status === 429 ? '请求过于频繁，请稍后重试。'
      : `工作台请求失败（HTTP ${response.status}），请稍后重试。`
    throw new Error(typeof data?.error === 'string' ? data.error : message)
  }
  if (html) throw new Error('工作台返回了网页，请刷新后重新读取数据。')
  return response.status === 204 ? undefined as T : response.json()
}

export function query(filters: Record<string, string>) {
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value.trim()))
  const value = params.toString()
  return value ? '?' + value : ''
}

export function useData<T>(path: string, revision: number): { data?: T; error?: string } {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api<T>(path, 'GET', undefined, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ path, data }) },
      error => { if (!controller.signal.aborted) setResult({ path, error: String(error.message) }) },
    )
    return () => controller.abort()
  }, [path, revision])
  return result?.path === path ? result : {}
}
