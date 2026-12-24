import { readFileSync, writeFileSync } from 'node:fs'
import { CDP, listTargets, newPage, sleep } from './cdp.mjs'
const PORT = 9350
const DSH_URL = readFileSync('D:/dsh_reading_v2/bench/out/env/dsh-url.txt', 'utf8').trim()
const targets = (await listTargets(PORT)).filter(t => t.type === 'page')
const target = targets.find(t => t.url.includes('59650'))
const cdp = await CDP.connect(target.webSocketDebuggerUrl)
await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable')
const dump = async (label) => {
  const s = await cdp.evaluate(`(() => {
    const txt = e => (e?.innerText || e?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 70)
    return {
      tabs: [...document.querySelectorAll('[role=tab]')].map(e => txt(e)),
      buttons: [...document.querySelectorAll('button')].map(e => ({ text: txt(e), aria: e.getAttribute('aria-label'), title: e.getAttribute('title') })).filter(b => /文件|侧边栏|新会话|新标签|关闭|继续|跳过|不再|知道了|完成|工作区|root/.test((b.text||'')+(b.aria||'')+(b.title||''))).slice(0, 30),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map(e => txt(e).slice(0, 120)),
      v2: { reader: !!document.querySelector('[data-v2-reader]'), blocks: document.querySelectorAll('.v2-block').length },
      scrollers: [...document.querySelectorAll('[data-textpreview-body]')].map(e => ({ top: e.scrollTop, h: e.scrollHeight, client: e.clientHeight })),
      rightbar: !!document.querySelector('[data-sidebar-right]'),
      bodyH: document.body.innerText.length,
    }
  })()`)
  console.log('### ' + label, JSON.stringify(s))
}
await dump('initial')
// click open right sidebar
console.log('click sidebar:', await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.getAttribute('aria-label') || '').includes('打开右侧边栏')); if (b) { b.click(); return true } return false })()`))
await sleep(1200)
await dump('after-sidebar')
// click new session in workspace
console.log('click new-session:', await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.getAttribute('aria-label') || '').includes('中新建会话')); if (b) { b.click(); return b.getAttribute('aria-label') } return null })()`))
await sleep(2500)
await dump('after-new-session')
const shot = await cdp.screenshot(); writeFileSync('D:/dsh_reading_v2/bench/out/explore2.png', shot)
cdp.close()
