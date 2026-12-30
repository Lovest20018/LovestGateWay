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
        dns:{fake_ip_filter:[],listen:'127.0.0.1:1053',fake_ip_range:'198.18.0.1/16',
          default_nameserver:['223.5.5.5'],direct_nameserver:['223.5.5.5'],proxy_server_nameserver:['223.5.5.5'],nameserver:['https://dns.example/dns-query']}, proxy_groups:[{name:'AI', type:'select', proxies:['DIRECT']}],
        rule_providers:{}, rules:['MATCH,AI'],
      };
      const card = clientExportCard({request:async (_, body) => {
        if (body) window.saved = body;
        return {config:body || config, status:{enabled:true}, token:'fixture'};
      }});
      window.card = card;
      document.body.append(card.node);
      card.ensureLoaded();
    });
    const click = name => page.getByRole('button', {name, exact:true}).click();
    await page.evaluate(() => {
      document.execCommand = command => {
        window.copied = document.activeElement.value;
        return command === 'copy' && document.activeElement.tagName === 'TEXTAREA';
      };
    });
    await click('复制链接');
    assert.match(await page.evaluate(() => window.copied), /token=fixture/);
    assert.equal(await page.getByLabel('只读订阅链接').getAttribute('type'), 'password');
    await page.getByLabel('匹配内容').fill('draft.example');
    await click('编辑');
    assert.equal(await page.getByLabel('匹配内容').inputValue(), 'draft.example');
    assert.ok(await page.evaluate(() => window.card.hasChanges()));
    assert.ok(await page.getByRole('button',{name:'重建已保存版本'}).isDisabled());
    await page.getByLabel('匹配内容').clear();
    await page.getByText('DNS 与 Fake-IP 跳过名单',{exact:true}).click();
    const dns = page.getByLabel(/Bootstrap IPv4/);
    await dns.clear();
    assert.ok(await page.getByRole('button',{name:'保存并重建'}).isDisabled());
    await dns.fill('223.5.5.5');
    await page.getByPlaceholder('策略组名称').fill('AI2');
    await click('应用改名');
    assert.equal(await page.getByPlaceholder(/留空直连下载/).inputValue(), 'AI2');
    await click('批量粘贴域名 / IP');
    assert.ok(await page.getByRole('button',{name:'批量添加规则'}).isDisabled());
    await page.locator('dialog textarea').fill('DOMAIN,a.example,AI2\nDOMAIN,b.example,REJECT\nc.example');
    await click('批量添加规则');
    await page.locator('.export-template summary').click();
    const area = page.getByLabel('客户端模板 JSON');
    await page.evaluate(() => window.card.ensureLoaded());
    const good = await area.inputValue();
    await area.fill(good + '{');
    assert.ok(await page.locator('.export-panel').first().evaluate(panel => panel.inert));
    assert.ok(await page.getByRole('button', {name:'保存并重建'}).isDisabled());
    assert.equal(await area.inputValue(), good + '{');
    await area.fill(good);
    await click('保存并重建');
    const saved = await page.evaluate(() => window.saved);
    assert.equal(await page.evaluate(() => window.card.hasChanges()), false);
    assert.equal(saved.rule_provider_proxy, 'AI2');
    assert.deepEqual(saved.rules, ['DOMAIN,a.example,AI2','DOMAIN,b.example,REJECT','DOMAIN-SUFFIX,c.example,DIRECT','MATCH,AI2']);
    assert.deepEqual(saved.dns.fake_ip_filter, ['+.c.example']);
    console.log('Client export UI save verified');
  } finally {
    await browser.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
