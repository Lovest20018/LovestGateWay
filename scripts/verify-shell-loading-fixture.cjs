const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Synthetic route loading and mobile keyboard checks; no live gateway access. */
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const output=path.resolve(process.argv[2]),evidence=path.resolve(process.argv.find(value=>value.startsWith('--evidence='))?.slice(11)||'dist/ui-optimization-20261106/navigation'),origin='http://127.0.0.1:18941';
(async()=>{
  const {assets}=JSON.parse(await fs.readFile(path.join(output,'manifest.json'),'utf8'));
  const management=['gateway.js','gateway-copy.js','gateway-view.js','editor.js','ppsub-panel.js','gateway_view.html','gateway.css','editor.css'];
  const staticRequests=[];
  const requestsFor=label=>staticRequests.filter(name=>name===assets[label]).length;
  const gatewayStyle=Promise.withResolvers(),editorStyle=Promise.withResolvers();
  await fs.mkdir(evidence,{recursive:true});const browser=await launchFixtureBrowser();
  let release;
  try{
    const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],modules=[];
    page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token'}]})));
    let hold=true,failTemplate=true,settingsReads=0,subscriptionReads=0;
    const sessions=sessionFixture({proof:()=> 'fixture-token'});
    await context.route(origin+'/**',async route=>{
      const request=route.request(),target=new URL(request.url()).pathname;
      const reply=data=>route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
      if(target.startsWith('/sniffbox/')||['/configs','/connections'].includes(target)){
        assert.equal(request.method(),'GET');
        if(target.startsWith('/sniffbox/settings/')){
          if(target.endsWith('/config'))settingsReads++;
          return route.fulfill({status:503,contentType:'application/json',body:'{}'});
        }
        if(target.startsWith('/sniffbox/subscription/')){
          if(target.endsWith('/status'))subscriptionReads++;
          return route.fulfill({status:503,contentType:'application/json',body:'{}'});
        }
        if(target.includes('proxies'))return reply({mode:'global',proxies:{GLOBAL:{type:'Selector',all:['DIRECT'],now:'DIRECT'},DIRECT:{type:'Direct'}}});
        if(target==='/connections')return reply({connections:null,downloadTotal:0,uploadTotal:0});
        if(target==='/configs')return reply({mode:'global'});
        return reply({mode:'yaml',timestamp:1793870400,uptime:12,cpu:{model:'Fixture CPU'},memory:{total:1024},interfaces:[]});
      }
      const file=path.basename(target);
      if(target.startsWith('/ui/'))staticRequests.push(file);
      if(target.endsWith('.js'))modules.push(file);
      if(hold&&/\/proxies\.[a-f0-9]+\.js$/.test(target))await new Promise(resolve=>{release=resolve;});
      if(file===assets['gateway_view.html']&&failTemplate){failTemplate=false;return route.fulfill({status:503});}
      if(file===assets['gateway.css'])await gatewayStyle.promise;
      if(file===assets['editor.css'])await editorStyle.promise;
      try{return await route.fulfill({body:await fs.readFile(path.join(output,target==='/ui/'?'index.html':path.basename(target))),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}catch{return route.fulfill({status:404,body:''});}
    });
    await sessions.install(context);
    await page.goto(origin+'/ui/#/overview');await page.locator('#overview-page [data-field=cpu-model]').getByText('Fixture CPU',{exact:true}).waitFor();
    assert.equal(modules.filter(name=>/^(editor|diagnostics|proxies|rules|connections|traffic|distribution|logs|region)\./.test(name)).length,0);
    assert.deepEqual(staticRequests.filter(name=>name.endsWith('.css')).sort(),[assets['core.css'],assets['overview.css']].sort());
    for(const label of [...management,'region-catalog.js'])assert.equal(requestsFor(label),0,label);
    await page.locator('#shell-nav [data-route=proxies]').click();
    for(let i=0;i<100&&!release;i++)await page.waitForTimeout(20);assert.equal(typeof release,'function');
    await page.locator('#shell-nav [data-route=connections]').click();await page.locator('#connections-page').waitFor();
    hold=false;release();await page.waitForTimeout(200);assert.equal(await page.locator('#proxies-page').count(),0,'late imports cannot mount an obsolete route');
    await page.goBack();await page.locator('#proxies-page').waitFor();await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();
    assert.equal(requestsFor('region-catalog.js'),0);
    for(const label of management)assert.equal(requestsFor(label),0,label);

    const managementModules=management.filter(label=>label.endsWith('.js'));
    const modulesLoaded=Promise.all(managementModules.map(label=>
      page.waitForResponse(response=>new URL(response.url()).pathname==='/ui/'+assets[label]&&response.ok())
    ));
    await Promise.all([modulesLoaded,page.locator('#shell-nav [data-route=settings]').click()]);
    const retry=page.locator('#shell-loading').getByRole('button',{name:'重试',exact:true});
    await retry.waitFor();
    for(const label of managementModules)assert.equal(requestsFor(label),1,label);
    await retry.click();
    await page.locator('template#ppgw-gateway-view').waitFor({state:'attached'});
    assert.equal(await page.locator('.ppgw-workspace').count(),0,'management mounts after its stylesheets load');
    assert.equal(settingsReads,0);
    await page.locator('#shell-nav [data-route=subscriptions]').click();
    await page.waitForURL('**/#/subscriptions');
    assert.equal(await page.locator('.ppgw-workspace').count(),0,'concurrent navigation waits for the same stylesheets');
    await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==='/ui/'+assets['gateway.css']&&response.ok()),
      gatewayStyle.resolve(),
    ]);
    assert.equal(await page.locator('.ppgw-workspace').count(),0,'management mounts after its stylesheet loads');
    assert.equal(settingsReads,0);
    assert.equal(subscriptionReads,0);
    editorStyle.resolve();
    const workspace=page.locator('.ppgw-workspace[data-page=subscriptions]');
    await workspace.getByRole('heading',{name:'订阅与策略',exact:true}).waitFor();
    await workspace.locator('.source-editor[data-editor-state=error] [data-ppsub-status]').getByText('读取当前配置失败，请点击“重新读取”后再保存。',{exact:true}).waitFor();
    assert.equal(settingsReads,1);
    assert.equal(subscriptionReads,1);
    await page.locator('#shell-nav [data-route=settings]').click();
    await workspace.getByRole('heading',{name:'订阅与策略',exact:true}).waitFor({state:'hidden'});
    await page.locator('.ppgw-workspace[data-page=settings]').getByRole('heading',{name:'网关设置',exact:true}).waitFor();
    await page.locator('#shell-nav [data-route=subscriptions]').click();
    await page.waitForURL('**/#/subscriptions');
    await page.locator('#shell-loading').waitFor({state:'hidden'});
    assert.equal(await page.locator('template#ppgw-gateway-view').count(),1);
    assert.equal(await workspace.locator('.source-editor').count(),1);
    assert.equal(await page.locator('script[src]').count(),1);
    assert.equal(settingsReads,1);
    assert.equal(subscriptionReads,1);
    for(const label of management)assert.equal(requestsFor(label),label==='gateway_view.html'?2:1,label);
    await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();
    const nav=page.locator('#shell-nav'),collapse=page.locator('#shell-collapse');
    const appearance=page.locator('#shell-theme');
    assert.equal(await nav.locator('#shell-appearance button').count(),1);
    assert.equal(await appearance.getAttribute('data-theme-choice'),'system');
    for(const theme of ['light','dark','system']){
      await appearance.click();assert.equal(await appearance.getAttribute('data-theme-choice'),theme);
      assert.equal(await appearance.evaluate(node=>node===document.activeElement),true,'theme switching retains keyboard focus');
    }
    assert.deepEqual(await nav.locator('[data-route] .shell-nav-label').allTextContents(),['概览','代理','规则','连接','流量','分布','日志','区域','订阅','设置','诊断']);
    assert.deepEqual(await nav.locator('.shell-nav-group-label').allTextContents(),['网络','观测','管理']);
    for(const width of [1440,1024,761]){
      await page.setViewportSize({width,height:743});
      const layout=await nav.evaluate(node=>{
        const rect=node.getBoundingClientRect(),brandNode=node.querySelector('.shell-brand'),brand=brandNode.getBoundingClientRect(),toggle=node.querySelector('#shell-collapse').getBoundingClientRect();
        const group=node.querySelector('.shell-nav-group-label').getBoundingClientRect(),text=node.querySelector('.shell-nav-label').getBoundingClientRect(),footer=node.querySelector('.shell-nav-footer').getBoundingClientRect();
        const words=[...node.querySelector('.shell-wordmark').children].map(word=>word.getBoundingClientRect()),links=node.querySelector('.shell-nav-links').getBoundingClientRect();
        return{width:rect.width,footerBottom:footer.bottom,footerGap:footer.top-links.bottom,stackedBrand:words.length===2&&words[1].top>=words[0].bottom,brandRight:brand.right,brandClipped:brandNode.scrollWidth>brandNode.clientWidth,toggleLeft:toggle.left,toggleWidth:toggle.width,indent:text.left-group.left,footerClipped:[...node.querySelectorAll('.shell-nav-footer button')].some(button=>button.scrollWidth>button.clientWidth),overflow:document.documentElement.scrollWidth>innerWidth};
      });
      assert.equal(layout.width,176);assert.ok(layout.footerBottom<=743);assert.ok(layout.footerGap<=16,'appearance follows the menu without stretching a blank gap');assert.equal(layout.stackedBrand,true);assert.ok(layout.brandRight<=layout.toggleLeft);assert.equal(layout.brandClipped,false);assert.equal(layout.toggleWidth,28);assert.ok(layout.indent>=24);assert.equal(layout.footerClipped,false);assert.equal(layout.overflow,false);
    }
    await page.setViewportSize({width:1440,height:743});
    assert.equal(await page.locator('#shell-logout .shell-nav-label').textContent(),'退出');
    for(const theme of ['light','dark']){
      await setAppearance(page,theme);
      await nav.screenshot({path:path.join(evidence,`sidebar-expanded-${theme}.png`),animations:'disabled'});
    }
    await collapse.click();assert.equal(await collapse.getAttribute('aria-expanded'),'false');
    assert.equal(await collapse.evaluate(node=>node===document.activeElement),true);
    assert.equal(await nav.evaluate(node=>node.getBoundingClientRect().width),76);
    await page.waitForFunction(()=>document.querySelector('.shell-main').getBoundingClientRect().left===76);
    await nav.getByRole('link',{name:'连接',exact:true}).click();await page.locator('#connections-page').waitFor();
    assert.equal(await nav.getByRole('link',{name:'连接',exact:true}).getAttribute('aria-current'),'page');
    await page.reload();await page.locator('#connections-page').waitFor();
    assert.equal(await collapse.getAttribute('aria-label'),'展开侧边栏','desktop collapse survives a page reload');
    assert.equal(await nav.locator('[data-route=connections] .shell-nav-label').isVisible(),false);
    assert.equal(await nav.getByRole('link',{name:'诊断',exact:true}).getAttribute('title'),'诊断');
    for(const theme of ['light','dark']){
      await setAppearance(page,theme);
      await page.screenshot({path:path.join(evidence,`sidebar-collapsed-${theme}.png`),animations:'disabled'});
    }
    await nav.getByRole('link',{name:'概览',exact:true}).click();await page.locator('#overview-page').waitFor();
    for(const width of [375,320]){
      await page.setViewportSize({width,height:900});
      await page.waitForFunction(()=>!document.getElementById('app').classList.contains('shell-sidebar-collapsed'));
      for(const theme of ['light','dark']){
        await page.locator('#shell-menu').click();
        await page.getByRole('button',{name:'关闭导航',exact:true}).waitFor({state:'visible'});
        const mobileLabel=nav.locator('[data-route=overview] .shell-nav-label');
        await mobileLabel.waitFor({state:'visible'});
        assert.equal(await mobileLabel.isVisible(),true,'mobile drawer stays expanded despite desktop preference');
        assert.equal(await collapse.isVisible(),false);
        await setAppearance(page,theme);
        const focusable=nav.locator('a[href],button').filter({visible:true});
        await focusable.last().focus();await page.keyboard.press('Tab');assert.equal(await focusable.first().evaluate(node=>node===document.activeElement),true);
        await page.keyboard.press('Shift+Tab');assert.equal(await focusable.last().evaluate(node=>node===document.activeElement),true);
        await page.screenshot({path:path.join(evidence,`drawer-${width}-${theme}.png`)});
        await page.keyboard.press('Escape');assert.equal(await page.locator('#shell-menu').evaluate(node=>node===document.activeElement),true);
        await page.locator('#shell-menu').click();await page.locator('#shell-backdrop').click({position:{x:width-8,y:500}});
        assert.equal(await page.locator('#shell-backdrop').isVisible(),false);
        await page.locator('#overview-page h1').evaluate(node=>{node.tabIndex=-1;node.focus();});await page.keyboard.press('Escape');
        assert.equal(await page.locator('#overview-page h1').evaluate(node=>node===document.activeElement),true,'closed drawer cannot steal Escape focus');
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      }
    }
    await page.setViewportSize({width:1024,height:540});
    await page.waitForFunction(()=>document.getElementById('app').classList.contains('shell-sidebar-collapsed'));
    assert.equal(await collapse.getAttribute('aria-label'),'展开侧边栏','mobile resizing preserves desktop preference');
    await collapse.click();await nav.getByRole('link',{name:'诊断',exact:true}).scrollIntoViewIfNeeded();
    assert.equal(await nav.getByRole('link',{name:'诊断',exact:true}).isVisible(),true);
    assert.ok(await page.locator('#shell-logout').evaluate(node=>node.getBoundingClientRect().bottom<=innerHeight),'footer stays available in short windows');
    await page.screenshot({path:path.join(evidence,'sidebar-short-window.png')});
    const connectionOnly=await context.newPage(),before=modules.length;await connectionOnly.goto(origin+'/ui/#/connections');await connectionOnly.locator('#connections-page').waitFor();assert.equal(modules.slice(before).some(name=>name.startsWith('overview.')),false,'shared formatting cannot pull in the overview route');await connectionOnly.close();
    assert.equal(requestsFor('region-catalog.js'),0);
    await nav.getByRole('link',{name:'区域',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('#region-page [data-test]').length===59);
    assert.equal(requestsFor('region-catalog.js'),1);
    assert.deepEqual(errors,[]);
    const report={syntheticOnly:true,lazyInitialRoutes:true,managementTemplateRetry:true,managementAssetsShared:true,mountWaitsForCss:true,regionCatalogDeferred:true,obsoleteImportIgnored:true,backNavigation:true,desktopWidths:[1440,1024,761],sidebarWidth:176,twoLineBrand:true,footerFollowsLinks:true,shortLogoutLabel:true,singleAppearanceCycle:true,brandAndFooterUnclipped:true,groupedShortLabels:true,indentedLinks:true,persistentDesktopCollapse:true,collapsedNavigation:true,mobileIgnoresDesktopCollapse:true,shortWindowFooter:true,mobileWidths:[375,320],themes:['light','dark'],backdrop:true,focusTrap:true,escapeRestoresFocus:true,closedEscapePreservesFocus:true,pageErrors:errors};
    await fs.writeFile(path.join(evidence,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));await context.close();
  }finally{release?.();gatewayStyle.resolve();editorStyle.resolve();for(const context of browser.contexts())for(const page of context.pages())await page.unrouteAll({behavior:'ignoreErrors'});await browser.close();}
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
