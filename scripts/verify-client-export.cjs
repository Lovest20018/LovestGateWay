const assert = require('node:assert/strict');
const path = require('node:path');
const {launchFixtureBrowser} = require('./browser-session-fixture.cjs');

async function verify() {
  const browser = await launchFixtureBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    page.on('pageerror', error => console.error(error));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.host !== 'fixture.test') return route.abort();
      if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><body></body>'});
      return route.fulfill({path:path.join(__dirname, '../frontend/src', url.pathname), contentType:'text/javascript'});
    });
    await page.goto('http://fixture.test/');
    await page.evaluate(async () => {
      const {clientExportCard} = await import('/client-export.js');
      const config = {
        enabled:true, rule_provider_proxy:'AI', sources:[{name:'A'}],
        dns:{fake_ip_filter:[]}, proxy_groups:[{name:'AI', type:'select', proxies:['DIRECT']}],
        rule_providers:{}, rules:['MATCH,AI'],
      };
      const card = clientExportCard({request:async (_, body) => {
        if (body) window.saved = body;
        return {config:body || config};
      }});
      document.body.append(card.node);
      card.ensureLoaded();
    });
    const click = name => page.getByRole('button', {name, exact:true}).click();
    await click('编辑');
    await page.getByPlaceholder('策略组名称').fill('AI2');
    await click('应用改名');
    assert.equal(await page.getByPlaceholder(/留空直连下载/).inputValue(), 'AI2');
    await click('批量粘贴域名 / IP');
    await page.locator('dialog textarea').fill('DOMAIN,a.example,AI2\nDOMAIN,b.example,REJECT\nc.example');
    await click('批量添加规则');
    await page.locator('.export-template summary').click();
    const area = page.getByLabel('客户端模板 JSON');
    const good = await area.inputValue();
    await area.fill(good + '{');
    assert.ok(await page.locator('.export-panel').first().evaluate(panel => panel.inert));
    assert.ok(await page.getByRole('button', {name:'保存并重建'}).isDisabled());
    assert.equal(await area.inputValue(), good + '{');
    await area.fill(good);
    await click('保存并重建');
    const saved = await page.evaluate(() => window.saved);
    assert.equal(saved.rule_provider_proxy, 'AI2');
    assert.deepEqual(saved.rules, ['DOMAIN,a.example,AI2','DOMAIN,b.example,REJECT','DOMAIN-SUFFIX,c.example,DIRECT','MATCH,AI2']);
    assert.deepEqual(saved.dns.fake_ip_filter, ['+.c.example']);
    console.log('Client export UI save verified');
  } finally {
    await browser.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
