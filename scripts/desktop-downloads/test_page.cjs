// Run with playwright-core and Chrome. All requests are fulfilled locally.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { chromium } = require('playwright-core')

const files = ['Setup-1.2.3.exe', '1.2.3-arm64.dmg', '1.2.3-x64.dmg',
  '1.2.3-linux-x86_64.AppImage', '1.2.3-linux-arm64.AppImage']
const html = execFileSync('python3', ['-Bc', `
from publish import render_page
items = [dict(platform=p, arch=a, file='StarAI-'+f) for p,a,f in zip(
 ['win32','darwin','darwin','linux','linux'], ['x64','arm64','x64','x64','arm64'], ${JSON.stringify(files)})]
print(render_page('1.2.3', items))`], { cwd: __dirname, encoding: 'utf8' })

async function check(browser) {
  const errors = []
  assert.doesNotMatch(html, /团队|Star Team|多智能体协作/)
  for (const [platform, width, os] of [['MacIntel', 1440, 'mac'], ['Win32', 1280, 'win'],
    ['Linux x86_64', 1024, 'linux'], ['iPhone', 390, 'win'], ['iPhone', 320, 'win'], ['none', 375]]) {
    const page = await browser.newPage({ javaScriptEnabled: !!os, viewport: { width, height: 840 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(3500)
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform)
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path.startsWith('/updates/')) return route.fulfill({ headers: { 'Content-Disposition': 'attachment' }, body: 'fixture' })
      return route.fulfill({ status: 204 })
    })
    await page.goto('https://fixture.invalid/')
    const links = page.locator('#packages a')
    assert.deepEqual(await links.evaluateAll(list => list.map(a => a.pathname)), files.map(f => '/updates/StarAI-' + f))
    if (!os) {
      assert.equal(await page.locator('#packages a:visible').count(), 5)
      assert.equal(await page.locator('.guide:visible').count(), 3)
    } else {
      assert.equal(await page.locator('[data-os][aria-pressed=true]').getAttribute('data-os'), os)
      for (const [system, names, help] of [['mac', files.slice(1,3), '仍要打开'], ['win', files.slice(0,1), '仍要运行'], ['linux', files.slice(3), '执行']]) {
        await page.locator(`[data-os=${system}]`).press('Enter')
        assert.equal(await page.locator('.guide:visible').count(), 1)
        assert.ok((await page.locator('.guide:visible').innerText()).includes(help))
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
        for (const name of names) {
          const link = page.locator(`#packages a[href$="${name}"]`)
          const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
          assert.equal(download.suggestedFilename(), 'StarAI-' + name)
          assert.equal(await page.evaluate(() => document.activeElement.id), 'install')
        }
      }
      const topics = ['项目编程', '图像创作', '视频生成', '语音合成']
      assert.deepEqual(await page.locator('.node').allTextContents(), topics)
      for (const topic of topics) {
        assert.equal(await page.locator('.node[aria-pressed=true]').textContent(), topic)
        assert.ok((await page.locator('#capability b').innerText()).startsWith(topic))
        await page.locator('#next').click()
      }
      await page.locator('#prev').click()
      assert.equal(await page.locator('.node[aria-pressed=true]').textContent(), topics[3])
      if (width === 1440 || width === 390) {
        await page.locator('.node').first().click()
        const moving = () => page.locator('canvas').evaluate(async canvas => {
          const before = canvas.toDataURL()
          for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame)
          return before !== canvas.toDataURL()
        })
        assert.equal(await moving(), false, 'respect reduced motion')
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        assert.equal(await moving(), true, 'orbit moves without pointer input')
        await page.getByRole('button', { name: '暂停星环动画' }).click()
        assert.equal(await moving(), false, 'pause freezes the orbit')
        await page.getByRole('button', { name: '播放星环动画' }).click()
        assert.equal(await moving(), true, 'play resumes the orbit')
      }
    }
    console.log('PASS', platform, width)
    await page.close()
  }
  assert.deepEqual(errors, [])
}

chromium.launch({ channel: 'chrome' }).then(async browser => {
  try { await check(browser) } finally { await browser.close() }
}).catch(error => { console.error(error); process.exitCode = 1 })
