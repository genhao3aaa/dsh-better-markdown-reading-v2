/**
 * Minimal dependency-free Chrome DevTools Protocol client for Node 24 (global WebSocket).
 * v2 benchmark harness (adapted from the archived team/wheel-out harness).
 */
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function listTargets (port = 9350) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  return res.json()
}

export async function newPage (port, url = 'about:blank') {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  if (!res.ok) throw new Error(`newPage failed: ${res.status} ${await res.text()}`)
  return res.json()
}

export async function closePage (port, id) {
  try { await fetch(`http://127.0.0.1:${port}/json/close/${id}`) } catch {}
}

export class CDP {
  constructor (wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.closed = false
  }

  static async connect (wsUrl) {
    const cdp = new CDP(wsUrl)
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      cdp.ws = ws
      ws.addEventListener('open', () => resolve(cdp), { once: true })
      ws.addEventListener('error', event => reject(new Error(`WebSocket error: ${event?.message ?? 'unknown'}`)), { once: true })
      ws.addEventListener('message', event => {
        let msg
        try { msg = JSON.parse(event.data) } catch { return }
        if (msg.id !== undefined) {
          const pending = cdp.pending.get(msg.id)
          if (!pending) return
          cdp.pending.delete(msg.id)
          if (msg.error) pending.reject(new Error(`${pending.method}: ${msg.error.message}${msg.error.data ? ' — ' + msg.error.data : ''}`))
          else pending.resolve(msg.result)
        } else if (msg.method) {
          const handlers = cdp.listeners.get(msg.method)
          if (handlers) for (const handler of [...handlers]) handler(msg.params)
        }
      })
      ws.addEventListener('close', () => {
        cdp.closed = true
        for (const [, pending] of cdp.pending) pending.reject(new Error('CDP socket closed'))
        cdp.pending.clear()
      })
    })
    return cdp
  }

  send (method, params = {}) {
    if (this.closed) return Promise.reject(new Error('CDP socket closed'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  on (method, handler) {
    let set = this.listeners.get(method)
    if (!set) { set = new Set(); this.listeners.set(method, set) }
    set.add(handler)
    return () => set.delete(handler)
  }

  once (method, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(`timeout waiting for ${method}`)) }, timeoutMs)
      const off = this.on(method, params => { clearTimeout(timer); off(); resolve(params) })
    })
  }

  async evaluate (expression, { awaitPromise = true, returnByValue = true, userGesture = false } = {}) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue, userGesture })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
      throw new Error(`evaluate failed: ${detail}`)
    }
    return result.result?.value
  }

  async screenshot (format = 'png') {
    const { data } = await this.send('Page.captureScreenshot', { format, fromSurface: true })
    return Buffer.from(data, 'base64')
  }

  async navigate (url, { timeout = 30000, waitForLoad = true } = {}) {
    const load = waitForLoad ? this.once('Page.loadEventFired', timeout) : null
    const result = await this.send('Page.navigate', { url })
    if (result.errorText) throw new Error(`navigate failed: ${result.errorText}`)
    if (load) await load
    return result
  }

  close () { try { this.ws.close() } catch {} }
}
