import { readFileSync, writeFileSync } from 'node:fs'
import { CDP, listTargets, sleep } from './cdp.mjs'
const target = (await listTargets(9350)).find(t => t.type === 'page' && t.url.includes('59650'))
const cdp = await CDP.connect(target.webSocketDebuggerUrl)
await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable')
const errs = []
cdp.on('Runtime.exceptionThrown', e => errs.push('EXC ' + (e.exceptionDetails?.exception?.description ?? '').slice(0, 300)))
cdp.on('Runtime.consoleAPICalled', e => { if (e.type === 'error') errs.push('ERR ' + (e.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300)) })
const dump = async (label) => {
  const s = await cdp.evaluate(`(() => {
    const txt = e => (e?.innerText || e?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 70)
    return {
      tabs: [...document.querySelectorAll('[role=tab]')].map(e => txt(e)),
      buttons: [...document.querySelectorAll('button')].slice(0, 80).map(e => ({ text: txt(e), aria: e.getAttribute('aria-label') })).filter(b => (b.text || b.aria)),
      v2: { reader: !!document.querySelector('[data-v2-reader]'), blocks: document.querySelectorAll('.v2-block').length, html: document.querySelector('[data-v2-reader]')?.innerHTML?.slice(0, 200) || null },
      preview: [...document.querySelectorAll('[data-textpreview-url],[data-textpreview-body],[data-document-preview]')].map(e => ({ tag: e.tagName, attrs: [...e.attributes].map(a => a.name + '=' + String(a.value).slice(0, 50)).slice(0, 6), cls: String(e.className).slice(0, 80) })),
      scrollers: [...document.querySelectorAll('[data-textpreview-body]')].map(e => ({ top: e.scrollTop, h: e.scrollHeight, client: e.clientHeight })),
    }
  })()`)
  console.log('### ' + label, JSON.stringify(s))
}
console.log('click workspace files:', await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.innerText || '').includes('工作区文件')); if (b) { b.click(); return true } return false })()`))
await sleep(1500)
await dump('after-files-click')
console.log('click long-doc:', await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === 'long-doc.md'); if (b) { b.click(); return true } return false })()`))
await sleep(3000)
await dump('after-long-doc')
const shot = await cdp.screenshot(); writeFileSync('D:/dsh_reading_v2/bench/out/explore3.png', shot)
console.log('ERRORS', JSON.stringify(errs.slice(0, 10), null, 1))
cdp.close()
