// Explore the isolated v2 DSH page: what host UI + plugin DOM is present?
import { readFileSync, writeFileSync } from 'node:fs'
import { CDP, listTargets, newPage, sleep } from './cdp.mjs'
const PORT = 9350
const DSH_URL = readFileSync('D:/dsh_reading_v2/bench/out/env/dsh-url.txt', 'utf8').trim()
let targets = (await listTargets(PORT)).filter(t => t.type === 'page')
let target = targets.find(t => t.url.includes('59650'))
if (!target) { target = await newPage(PORT, 'about:blank'); await sleep(500) }
const cdp = await CDP.connect(target.webSocketDebuggerUrl)
const errs = []
cdp.on('Runtime.exceptionThrown', e => errs.push('EXC ' + (e.exceptionDetails?.exception?.description ?? e.exceptionDetails?.text ?? '').slice(0, 400)))
cdp.on('Runtime.consoleAPICalled', e => { if (e.type === 'error' || e.type === 'warning') errs.push(e.type.toUpperCase() + ' ' + (e.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 400)) })
await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable')
if (!target.url.includes('59650')) {
  const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
  await cdp.send('Page.navigate', { url: DSH_URL }); await load
}
await sleep(5000)
try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }) } catch {}
await sleep(800)
const info = await cdp.evaluate(`(() => {
  const txt = e => (e?.innerText || e?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
  return {
    href: location.href, title: document.title, readyState: document.readyState,
    v2: { reader: !!document.querySelector('[data-v2-reader]'), blocks: document.querySelectorAll('.v2-block').length, root: document.querySelector('[data-v2-reader]')?.outerHTML?.slice(0, 300) || null },
    dataAttrs: [...new Set([...document.querySelectorAll('*')].flatMap(e => [...e.attributes].map(a => a.name)).filter(n => n.startsWith('data-')))].slice(0, 60),
    tabs: [...document.querySelectorAll('[role=tab]')].map(e => ({ text: txt(e), aria: e.getAttribute('aria-label'), sel: e.getAttribute('aria-selected') })),
    buttons: [...document.querySelectorAll('button')].slice(0, 60).map(e => ({ text: txt(e), aria: e.getAttribute('aria-label'), title: e.getAttribute('title') })).filter(b => b.text || b.aria || b.title),
    dialogs: [...document.querySelectorAll('[role=dialog]')].map(e => txt(e).slice(0, 160)),
    bodyText: (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 1800),
    scrollers: [...document.querySelectorAll('[data-textpreview-body]')].map(e => ({ top: e.scrollTop, h: e.scrollHeight, client: e.clientHeight, rect: (({x,y,width,height}) => ({x,y,width,height}))(e.getBoundingClientRect()) })),
    inner: [innerWidth, innerHeight],
  }
})()`)
console.log(JSON.stringify(info, null, 1))
console.log('ERRORS', JSON.stringify(errs.slice(0, 20), null, 1))
const shot = await cdp.screenshot()
writeFileSync('D:/dsh_reading_v2/bench/out/explore.png', shot)
cdp.close()
