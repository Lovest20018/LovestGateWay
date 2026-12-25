const {launchFixtureBrowser}=require('./browser-session-fixture.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const dist=path.resolve(__dirname,'../frontend/dist');
const {assets}=JSON.parse(fs.readFileSync(path.join(dist,'manifest.json')));
(async()=>{
  const browser=await launchFixtureBrowser();
  try{
    for(const width of [1440,960,390,320]){
      const page=await browser.newPage({viewport:{width,height:850}});
      page.setDefaultTimeout(5000);
      const errors=[],loaded=new Set();
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>{
        const file=path.basename(new URL(route.request().url()).pathname);
        if(file==='test')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width"><link rel=stylesheet href="/'+assets['core.css']+'"><link rel=stylesheet href="/'+assets['editor.css']+'"><main></main>'});
        if(Object.values(assets).includes(file)){loaded.add(file);return route.fulfill({path:path.join(dist,file)});}
        if(file==='config')return route.fulfill({json:{base_revision:'test',settings_revision:'test',config:{subs:[],rules:[{priority:10,fixrule:['MATCH,DIRECT']}],'node-groups':[{name:'A',subs:[],include:['DIRECT']}]},geo_catalog:{GEOSITE:['disney','openai'],GEOIP:['CN']}}});
        return route.fulfill({json:{base_revision:'test',ppsub_write_allowed:true}});
      });
      await page.goto('http://fixture.invalid/test');
      await page.evaluate(async a=>{
        (await import('/'+a['auth.js'])).setSessionContext('fixture');
        const {mountEditor}=await import('/'+a['editor.js']);
        mountEditor(document.querySelector('main'),{settings:{attachOptions(){return ()=>{};},syncEditor(){},editorOptionsChanged(){return false;},setEditorBusy(){},notifyDraftChange(){}}});
      },assets);
      const click=text=>page.getByRole('button',{name:text,exact:true}).click();
      const iconPicker=page.locator('dialog.routing-icon-dialog');
      await page.getByRole('button',{name:'更换图标 · A'}).waitFor();
      for(const label of ['routing-dialog.js','routing-picker.js','routing-icons-data.js'])assert.ok(!loaded.has(assets[label]),label);
      await click('更换图标 · A');
      await iconPicker.locator('img').first().waitFor();
      assert.ok(loaded.has(assets['routing-picker.js']));
      assert.ok(!loaded.has(assets['routing-dialog.js']));
      const icons=await iconPicker.locator('img').evaluateAll(async nodes=>{
        await Promise.all(nodes.map(img=>img.decode()));
        return nodes.filter(img=>img.naturalWidth&&img.src.startsWith('data:image/svg+xml')).length;
      });
      assert.ok(icons>=150);
      await page.evaluate(()=>document.documentElement.dataset.theme='dark');
      assert.notEqual(await iconPicker.locator('.routing-icon img').first().evaluate(img=>getComputedStyle(img.parentElement).backgroundColor),'rgb(255, 255, 255)');
      assert.ok(await iconPicker.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
      await iconPicker.getByRole('searchbox').fill('奈飞');
      await click('Netflix');
      assert.ok(await page.locator('.routing-icon-button img').count());
      await click('更换图标 · A');
      await click('恢复自动匹配');
      assert.equal(await page.locator('.routing-icon-button img').count(),0);
      await click('从服务库创建');
      const dialog=page.locator('dialog.routing-dialog');
      const search=dialog.getByRole('searchbox');
      await search.waitFor();
      assert.ok(loaded.has(assets['routing-dialog.js']));
      assert.ok(await search.evaluate(node=>node===document.activeElement));
      const catalog=await dialog.locator('.routing-catalog').boundingBox();
      const plan=await dialog.locator('.routing-plan').boundingBox();
      if(width>=960)assert.ok(catalog.x+catalog.width<=plan.x);
      else assert.ok(catalog.y+catalog.height<=plan.y+1);
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'detached'});
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),'从服务库创建');
      await click('从服务库创建');
      await search.fill('迪士尼');
      assert.equal(await dialog.locator('.routing-disney').innerText(),'D+');
      const disney=dialog.locator('[data-routing-name="Disney+"]');
      await disney.press('Space');
      assert.equal(await disney.getAttribute('aria-pressed'),'true');
      assert.ok(await disney.evaluate(node=>node===document.activeElement));
      assert.match(await dialog.getByLabel('策略组名称').inputValue(),/Disney/);
      await search.fill('gpt');
      await dialog.locator('[data-routing-name="ChatGPT"]').click();
      assert.ok(await dialog.getByText('创建策略组',{exact:true}).isDisabled());
      await dialog.getByLabel('规则来源').selectOption('bett');
      assert.match(await dialog.locator('pre').innerText(),/geoip-openai/);
      await dialog.getByLabel('规则来源').selectOption('local');
      await click('移除 geoip:openai');
      assert.match(await dialog.locator('pre').innerText(),/GEOSITE,disney/);
      await dialog.getByLabel('规则来源').selectOption('custom');
      await click('移除 geosite:openai');
      await dialog.getByLabel('自定义 MRS 文件地址').fill('https://example.org/disney.mrs');
      assert.match(await dialog.locator('pre').innerText(),/RULE-SET,geosite-disney/);
      await dialog.getByLabel('规则来源').selectOption('local');
      assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().bottom<=innerHeight));
      await click('创建策略组');
      await page.locator('.routing-linked').filter({hasText:'Disney+'}).waitFor({state:'attached'});
      await page.locator('[data-group-rules="A"]').evaluate(e=>e.closest('details').open=true);
      await page.locator('[data-group-rules="A"]').getByText('规则集查询',{exact:true}).click();
      await search.fill('disney');
      await dialog.locator('[data-routing-name="geosite:disney"]').click();
      assert.match(await dialog.locator('.routing-preview').innerText(),/优先级/);
      await click('取消');
      assert.deepEqual(errors,[]);
      console.log(width,'passed');
      await page.close();
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
