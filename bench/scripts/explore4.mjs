import { readFileSync, writeFileSync } from 'node:fs'
import { CDP, listTargets, sleep } from './cdp.mjs'
const target = (await listTargets(9350)).find(t => t.type === 'page' && t.url.includes('59650'))
const cdp = await CDP.connect(target.webSocketDebuggerUrl)
await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable')
const dump = async (label) => {
  const s = await cdp.evaluate(`(() => {
    const txt = e => (e?.innerText || e?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
    const dlg = document.querySelector('[role=dialog]')
    return {
      tabs: [...document.querySelectorAll('[role=tab]')].map(e => txt(e)),
      dialog: dlg ? { text: txt(dlg).slice(0, 100), buttons: [...dlg.querySelectorAll('button')].map(b => ({ t: txt(b), aria: b.getAttribute('aria-label') })) } : null,
      dialogStyle: dlg ? { parentCls: dlg.parentElement?.className, bg: getComputedStyle(dlg.parentElement).backgroundColor, pos: getComputedStyle(dlg.parentElement).position, z: getComputedStyle(dlg.parentElement).zIndex, tier: dlg.closest('[data-slot]')?.getAttribute('data-slot') } : null,
      v2: { reader: !!document.querySelector('[data-v2-reader]'), blocks: document.querySelectorAll('.v2-block').length },
      ve: document.elementFromPoint(500, 450)?.tagName + '.' + String(document.elementFromPoint(500, 450)?.className || '').slice(0, 50),
      preview: !!document.querySelector('[data-document-preview]'),
    }
  })()`)
  console.log('### ' + label, JSON.stringify(s))
}
await dump('before-reload')
// try closing the welcome dialog via its dialog close button
console.log('dismiss click:', await cdp.evaluate(`(() => { const dlg = document.querySelector('[role=dialog]'); if (!dlg) return 'no-dialog'; const b = [...dlg.querySelectorAll('button')].find(e => (e.getAttribute('aria-label') || '') === '关闭' || (e.innerText || '').trim() === '关闭'); if (b) { b.click(); return 'clicked' } return 'no-close' })()`))
await sleep(700)
await dump('after-dismiss-click')
const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
await cdp.send('Page.reload', { ignoreCache: false }); await load
await sleep(5000)
await dump('after-reload')
const shot = await cdp.screenshot(); writeFileSync('D:/dsh_reading_v2/bench/out/explore4.png', shot)
cdp.close()
