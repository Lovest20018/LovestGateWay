const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Maintained rules acceptance. All network requests use intercepted synthetic fixtures. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||path.join(root,'frontend/dist'));
const baseline=process.argv.includes('--baseline'),evidence=path.resolve(process.argv.find(arg=>arg.startsWith('--evidence='))?.slice(11)||path.join(root,'dist/rules-source-20261106'));
const origin='http://127.0.0.1:18893',main='Fixture Main /?#',alpha='Sub_🇯🇵 Tokyo /?#',beta='Sub_香港 Two',provider='Fixture Rules /?#',evil='<img src=x onerror="window.untrustedRan=true">';
const fixture={rules:Array.from({length:201},(_,index)=>({index:7007+index*7,type:index===1?'DomainSuffix':'Domain',payload:index===0?evil:index===1?'example.com':'fixture-'+index+'.example',proxy:main,size:index===0?9:-1,extra:{disabled:false,hitCount:index,missCount:index+1,hitAt:index===0?'1970-01-01T08:00:00+08:00':1793890000,missAt:1793890100}})),
  providers:{[provider]:{name:provider,vehicleType:'HTTP',behavior:'domain',ruleCount:201,updatedAt:'2026-11-06T00:00:00Z'},[evil]:{name:evil,vehicleType:'File',behavior:'classical',ruleCount:1}},
  proxies:{[main]:{type:'Selector',failover:true,all:[alpha,beta,'Fixture Auto','Fixture Smart',main],now:alpha},'Fixture Auto':{type:'URLTest',all:[alpha,beta],now:alpha},'Fixture Smart':{type:'Selector',smart:true,all:[alpha,beta],now:alpha},[alpha]:{type:'Trojan',delay:45},[beta]:{type:'Shadowsocks',delay:80},DIRECT:{type:'Direct'}},mode:'rule'};
(async()=>{
  await fs.mkdir(evidence,{recursive:true});const browser=await launchFixtureBrowser({args:process.platform==='win32'?['--disable-gpu']:[]});let releasePending=()=>{};
  try{
    const context=await browser.newContext({viewport:{width:1440,height:1050},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],requests=[],unexpected=[];
    page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{if(!localStorage.getItem('PaoPaoGateWay'))localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token',name:'saved-profile'}],unrelatedPreference:17}));if(!localStorage.getItem('ppgw-proxy-settings'))localStorage.setItem('ppgw-proxy-settings',JSON.stringify({optimize:true,unrelated:'retained'}));});
    let data=structuredClone(fixture),expectedSecret='fixture-token',infoMode='suburl',ruleReadStatus=200,malformedRules=false,failToggle=false,denyMutation=false,holdToggle=false,releaseToggle,holdRead=false,heldReads=[],holdProvider=false,heldProviders=[],testStatus=200,testNoMatch=false;
    const writes=()=>requests.filter(row=>!['GET','HEAD'].includes(row.method)),ruleReads=()=>requests.filter(row=>row.target==='/rules'&&row.method==='GET').length;
    releasePending=()=>{holdToggle=holdRead=holdProvider=false;releaseToggle?.();for(const release of [...heldReads,...heldProviders])release();};
    const sessions=sessionFixture({proof:()=>expectedSecret});
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),target=url.pathname,method=request.method(),body=request.postData()?JSON.parse(request.postData()):undefined;
      if(url.origin!==origin){unexpected.push(request.url());return route.abort();}
      requests.push({target,query:url.search,method,body,auth:sessions.authorized(request)});
      const reply=(value,code=200)=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(value)});
      if(!target.startsWith('/ui')){
        if(!sessions.authorized(request))return reply({error:'LOGIN_REQUIRED'},401);
        if(!['GET','HEAD'].includes(method)&&denyMutation)return reply({error:'LOGIN_REQUIRED'},401);
        if(target==='/sniffbox/info'||target==='/sniffbox/info/dynamic')return reply({mode:infoMode,version:'fixture',clash_version:'v1.19.33',clash_meta:true,timestamp:1793890000,memory:{total:1024**3,available:512*1024**2},traffic:{downloadTotal:1024,uploadTotal:512}});
        if(target==='/sniffbox/settings/status')return reply({history:{status:'no_records',collector_state:'disabled',enabled:false,points:[],connection_rows:0,capacity:100000}});
        if(target==='/rules'){
          if(holdRead)await new Promise(resolve=>heldReads.push(resolve));
          return reply(malformedRules?{rules:null}:{rules:data.rules},ruleReadStatus);
        }
        if(target==='/providers/rules')return reply({providers:data.providers});
        if(target.startsWith('/providers/rules/')&&method==='PUT'){
          const name=decodeURIComponent(target.slice('/providers/rules/'.length));assert.ok(Object.hasOwn(data.providers,name));
          if(holdProvider)await new Promise(resolve=>heldProviders.push(resolve));return route.fulfill({status:204,body:''});
        }
        if(target==='/configs'){
          if(method==='PATCH'){assert.deepEqual(Object.keys(body),['mode']);assert.ok(['global','rule'].includes(body.mode));data.mode=body.mode;return route.fulfill({status:204,body:''});}return reply({mode:data.mode});
        }
        if(target==='/sniffbox/proxies')return reply({proxies:data.proxies,mode:data.mode});
        if(target.startsWith('/proxies/')&&method==='PUT'){
          const name=decodeURIComponent(target.slice('/proxies/'.length));assert.deepEqual(Object.keys(body),['name']);assert.equal(data.proxies[name].type,'Selector');assert.notEqual(data.proxies[name].smart,true);assert.ok(data.proxies[name].all.includes(body.name));data.proxies[name].now=body.name;return route.fulfill({status:204,body:''});
        }
        if(target==='/rules/disable'){
          assert.equal(method,'PATCH');const keys=Object.keys(body);assert.equal(keys.length,1);const row=data.rules.find(row=>String(row.index)===keys[0]);assert.ok(row);assert.equal(typeof body[keys[0]],'boolean');
          if(holdToggle)await new Promise(resolve=>releaseToggle=resolve);if(failToggle)return reply({},503);row.extra.disabled=body[keys[0]];return route.fulfill({status:204,body:''});
        }
        if(target==='/sniffbox/geo')return reply({files:[{name:'geoip.dat',version:'2026-11-06T00:00:00Z',status:'uptodate'}]});
        if(target==='/upgrade/geo'){
          assert.equal(method,'POST');return reply({files:[{name:'geoip.dat',status:'downloaded',version:'2026-11-06'},{name:'geosite.dat',status:'fetch_failed'},{name:'ASN.mmdb',status:'download_failed'}]});
        }
        if(target==='/sniffbox/ruletest'){
          assert.equal(method,'POST');assert.deepEqual(Object.keys(body),['url']);if(testStatus!==200)return reply({ok:false},testStatus);
          return reply({ok:true,url:body.url,probe:{ok:true,status:204,ms:14},logs:[{type:'info',payload:testNoMatch?"[TCP] 127.0.0.1:9000 --> example.com:80 doesn't match any rule using DIRECT":'[TCP] 127.0.0.1:9000 --> example.com:80 match DOMAIN-SUFFIX(example.com) using '+main+'['+data.proxies[main].now+']'},{type:'debug',payload:evil}]});
        }
        if(target==='/connections')return reply({connections:[],uploadTotal:0,downloadTotal:0});
        if(target==='/sniffbox/client-remarks'&&method==='GET'&&url.searchParams.get('view')==='devices')return reply({remarks:{},devices:{}});
        if(target==='/sniffbox/rules/matches')return reply({total:0,rules:[]});
        if(target.startsWith('/sniffbox/traffic/'))return reply({downloadTotal:0,uploadTotal:0,domains:[],ips:[],processes:[]});
        unexpected.push(method+' '+target);return reply({},404);
      }
      try{const name=target==='/ui/'?'index.html':path.basename(target);return route.fulfill({body:await fs.readFile(path.join(output,name)),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}catch{return route.fulfill({status:404,body:''});}
    });
    const capture=async name=>{await page.evaluate(async()=>{scrollTo(0,0);await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path:path.join(evidence,name),fullPage:true,animations:'disabled',timeout:45000});};
    await sessions.install(page);
    if(!baseline)ruleReadStatus=503;
    await page.goto(origin+'/ui/#/rules');
    if(baseline){await page.locator('#runtime-panel').getByRole('heading',{name:'规则',exact:true}).waitFor();await page.locator('#runtime-panel tbody tr').first().waitFor();await capture('rules-baseline-desktop.png');await page.setViewportSize({width:320,height:900});await capture('rules-baseline-mobile-320.png');console.log('Saved unchanged compatibility baseline');return;}
    const rules=page.locator('#rules-page'),row=index=>rules.locator('tbody tr[data-index="'+index+'"]'),search=rules.getByRole('searchbox',{name:'搜索规则',exact:true}),status=rules.locator('.rules-status'),drawer=rules.getByRole('dialog',{name:'目标节点组',exact:true});
    const ready=()=>page.waitForFunction(()=>{const page=document.querySelector('#rules-page');return page&&!page.querySelector('[data-action=test]').disabled;});
    await rules.locator('.rules-empty').getByText(/读取规则失败.*HTTP 503/).waitFor();
    assert.equal(await rules.getByText('正在读取规则…',{exact:true}).count(),0);
    ruleReadStatus=200;await rules.locator('.rules-empty').getByRole('button',{name:'重试',exact:true}).click();
    await ready();await page.evaluate(()=>window.documentIdentity='rules-source');
    assert.equal(await rules.locator('tbody tr').count(),100);assert.equal(writes().length,0);assert.equal(requests.some(row=>row.target.includes('bundle.')),false);assert.equal(await page.locator('#runtime-panel').count(),0);
    assert.equal(await rules.locator('img').count(),0);assert.equal(await page.evaluate(()=>window.untrustedRan),undefined);assert.equal(await row(7007).locator('td').nth(5).innerText(),'0');assert.equal(await row(7007).locator('[data-column=hitAt]').innerText(),'—');
    const sizeCell=row(7007).locator('[data-column=size]');assert.equal(await sizeCell.isVisible(),false);
    assert.equal(await rules.locator('thead th:visible').count(),7);
    assert.equal(await rules.locator('.rules-table-wrap').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    assert.equal(await rules.locator('.monitor-metric').count(),4);
    assert.equal(await rules.locator('.monitor-metrics').evaluate(node=>getComputedStyle(node).display),'grid');
    assert.equal(await rules.locator('.monitor-metric').first().evaluate(node=>getComputedStyle(node).flexDirection),'column');
    await rules.getByLabel('规则类型',{exact:true}).selectOption('DomainSuffix');assert.equal(await rules.locator('tbody tr').count(),1);
    await rules.getByLabel('规则类型',{exact:true}).selectOption('');

    await capture('rules-source-desktop.png');
    assert.equal(await rules.locator('.rule-test').isVisible(),false);assert.equal(await rules.locator('.rule-data-tools').isVisible(),false);await rules.locator('.rules-columns>summary').click();await rules.getByLabel('显示规则列 数量',{exact:true}).check();assert.equal(await sizeCell.innerText(),'9');
    await rules.getByLabel('显示规则列 数量',{exact:true}).uncheck();await rules.getByLabel('显示规则列 最近命中',{exact:true}).uncheck();assert.equal(await row(7007).locator('td[data-column=hitAt]').isVisible(),false);assert.equal(await rules.locator('thead th[data-column=hitAt]').isVisible(),false);assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('ppgw-rules-columns')).hitAt),false);await rules.getByLabel('显示规则列 最近命中',{exact:true}).check();await rules.locator('.rules-columns>summary').click();
    await rules.getByRole('button',{name:'下一页',exact:true}).click();assert.equal(await rules.locator('tbody tr').first().getAttribute('data-index'),String(7007+100*7));
    await search.fill('fixture-200');assert.equal(await rules.locator('tbody tr').count(),1);assert.equal(await rules.locator('tbody tr').first().getAttribute('data-index'),String(7007+200*7));
    await search.fill('missing');await rules.getByText('没有匹配的规则。',{exact:true}).waitFor();await search.fill('');await rules.getByLabel('每页规则数',{exact:true}).selectOption('20');assert.equal(await rules.locator('tbody tr').count(),20);await rules.getByLabel('每页规则数',{exact:true}).selectOption('auto');
    const toggle=row(7007).getByRole('checkbox'),beforeToggle=writes().length;holdToggle=true;await toggle.click();await page.waitForFunction(()=>document.querySelector('[data-action=mode]').disabled);await toggle.evaluate(node=>{node.checked=false;node.dispatchEvent(new Event('change'));});await page.waitForTimeout(80);assert.equal(writes().length,beforeToggle+1);assert.deepEqual(writes().at(-1).body,{'7007':true});assert.equal(await toggle.isChecked(),true,'pending changes must not claim success');holdToggle=false;releaseToggle();await status.filter({hasText:'临时停用规则完成'}).waitFor();assert.equal(await toggle.isChecked(),false);
    for(const [theme,accent,onThumb,offThumb] of [
      ['dark','rgb(96, 165, 250)','rgb(9, 13, 22)','rgb(203, 213, 225)'],
      ['light','rgb(29, 78, 216)','rgb(255, 255, 255)','rgb(51, 65, 85)'],
    ]){
      await setAppearance(page,theme);
      const on=rules.locator('tbody input[type=checkbox]:checked').first();
      const thumbColor=input=>getComputedStyle(input,'::before').backgroundColor;
      assert.equal(await toggle.evaluate(thumbColor),offThumb);
      assert.equal(await on.evaluate(thumbColor),onThumb);
      assert.deepEqual(await status.evaluate(node=>{
        const style=getComputedStyle(node);
        return [style.borderInlineStartWidth,style.borderInlineStartColor];
      }),['3px',accent]);
      await page.screenshot({path:path.join(evidence,'rules-switches-'+theme+'.png'),animations:'disabled'});
    }
    failToggle=true;await toggle.click();await status.filter({hasText:'HTTP 503'}).waitFor();assert.equal(await toggle.isChecked(),false);assert.equal(data.rules[0].extra.disabled,true);failToggle=false;await toggle.click();await status.filter({hasText:'临时启用规则完成'}).waitFor();
    const modes=rules.getByRole('radiogroup',{name:'核心运行模式'}),modeStart=writes().length;
    assert.deepEqual(await modes.getByRole('radio').allTextContents(),['规则','全局']);
    await modes.getByRole('radio',{name:'全局',exact:true}).click();
    await rules.locator('.rules-notice').getByText(/GLOBAL/).waitFor();
    assert.equal(await toggle.isDisabled(),true);
    data.mode='direct';
    await rules.getByRole('button',{name:'刷新',exact:true}).click();
    const directNotice=rules.getByText('当前为直连模式，规则未生效。',{exact:true});
    await directNotice.waitFor();
    assert.equal(await modes.locator('[aria-checked=true]').count(),0);
    const ruleMode=modes.getByRole('radio',{name:'规则',exact:true});
    assert.equal(await ruleMode.getAttribute('tabindex'),'0');
    await ruleMode.click();
    await directNotice.waitFor({state:'hidden'});
    assert.equal(data.mode,'rule');
    assert.deepEqual(writes().slice(modeStart).map(row=>row.body),[{mode:'global'},{mode:'rule'}]);
    await row(7007).getByRole('button',{name:main,exact:true}).click();await drawer.waitFor();
    const drawerSearch=drawer.getByRole('searchbox');await drawerSearch.fill(beta);assert.equal(await drawer.locator('.rule-group-row').count(),1);await drawerSearch.fill('');
    const hint=drawer.locator('.rule-group-hint');
    assert.match(await hint.textContent(),/手动 · 故障转移/);
    assert.match(await hint.textContent(),/支持点击手动切换；当前节点健康检查失败时会自动故障转移。/);
    const betaRow=drawer.locator('.rule-group-row').filter({has:page.locator('[title='+JSON.stringify(beta)+']')});
    await betaRow.locator('button').first().click();
    await status.filter({hasText:'切换目标节点完成'}).waitFor();
    assert.equal(data.proxies[main].now,beta);
    assert.deepEqual([writes().at(-1).method,writes().at(-1).target,writes().at(-1).body],['PUT','/proxies/'+encodeURIComponent(main),{name:beta}]);
    await drawer.getByRole('button',{name:'查看子组 Fixture Auto',exact:true}).click();assert.equal(await drawer.locator('[data-action=group-select]:not(:disabled)').count(),0);await drawer.getByRole('button',{name:'返回上层',exact:true}).click();await drawer.getByRole('button',{name:'查看子组 Fixture Smart',exact:true}).click();assert.equal(await drawer.locator('[data-action=group-select]:not(:disabled)').count(),0);await drawer.getByRole('button',{name:'返回上层',exact:true}).click();await drawer.getByRole('button',{name:'查看子组 '+main,exact:true}).click();await status.filter({hasText:'循环引用'}).waitFor();await drawer.getByRole('button',{name:'关闭',exact:true}).click();
    await rules.getByRole('button',{name:'数据与 GEO',exact:true}).click();const providerCard=rules.locator('.rule-provider').filter({has:page.locator('strong').filter({hasText:provider})});await providerCard.getByRole('button',{name:'更新',exact:true}).click();await status.filter({hasText:'规则订阅更新完成'}).waitFor();await ready();assert.equal(writes().at(-1).target,'/providers/rules/'+encodeURIComponent(provider));await rules.getByRole('button',{name:'全部更新',exact:true}).click();await status.filter({hasText:'全部更新完成'}).waitFor();await ready();assert.deepEqual(writes().slice(-2).map(row=>decodeURIComponent(row.target.slice('/providers/rules/'.length))),Object.keys(data.providers));
    const geoBefore=writes().length;await rules.getByRole('button',{name:'手动更新 GEO 数据',exact:true}).click();const confirm=rules.getByRole('dialog',{name:'确认更新 GEO 数据',exact:true});await confirm.waitFor();assert.equal(writes().length,geoBefore);await confirm.getByRole('button',{name:'取消',exact:true}).click();assert.equal(writes().length,geoBefore);await rules.getByRole('button',{name:'手动更新 GEO 数据',exact:true}).click();await confirm.getByRole('button',{name:'确认更新',exact:true}).click();await status.filter({hasText:'geoip.dat：已下载；geosite.dat：获取版本失败；ASN.mmdb：下载失败'}).waitFor();assert.match(await status.innerText(),/未完成/);await ready();assert.equal(writes().length,geoBefore+1);
    await rules.getByRole('button',{name:'规则测试',exact:true}).click();
    const input=rules.getByLabel('规则测试网址',{exact:true}),testButton=rules.getByRole('button',{name:'测试',exact:true});await input.fill('ftp://example.com');const invalidAt=writes().length;await testButton.click();await status.filter({hasText:'HTTP 或 HTTPS'}).waitFor();assert.equal(writes().length,invalidAt);
    await input.fill('example.com/path');await testButton.click();await rules.getByRole('button',{name:'定位规则 #7014',exact:true}).waitFor();assert.deepEqual(writes().at(-1).body,{url:'http://example.com/path'});await search.fill('does-not-match');await rules.getByRole('button',{name:'定位规则 #7014',exact:true}).click();assert.equal(await rules.locator('tbody tr').count(),1);assert.equal(await rules.locator('tbody tr.matched').getAttribute('data-index'),'7014');await rules.getByRole('button',{name:'取消定位',exact:true}).click();await rules.getByText('没有匹配的规则。',{exact:true}).waitFor();await search.fill('');
    const testGroup=rules.locator('.rule-test-match').getByRole('button',{name:main,exact:true});
    assert.equal(await testGroup.isEnabled(),true);
    assert.match(await rules.locator('.rule-test-match').innerText(),new RegExp(beta.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
    await testGroup.click();
    await drawer.waitFor();
    await drawer.getByRole('button',{name:'关闭',exact:true}).click();
    await rules.getByRole('button',{name:'定位规则 #7014',exact:true}).click();
    await rules.getByRole('button',{name:'规则测试',exact:true}).click();
    await rules.getByRole('button',{name:'清除定位',exact:true}).click();
    assert.equal(await rules.locator('tbody tr').count(),100);
    assert.equal(await search.evaluate(node=>node===document.activeElement),true);
    await rules.getByRole('button',{name:'规则测试',exact:true}).click();
    assert.equal(await rules.locator('.rule-test-output img').count(),0);await capture('rules-source-test.png');testNoMatch=true;await testButton.click();await rules.getByText('日志报告未匹配规则 → ',{exact:false}).waitFor();assert.equal(await rules.getByRole('button',{name:/定位规则/}).count(),0);testNoMatch=false;testStatus=429;await testButton.click();await status.filter({hasText:'已有测试正在运行'}).waitFor();testStatus=200;
    ruleReadStatus=503;await rules.getByRole('button',{name:'刷新',exact:true}).click();await status.filter({hasText:'HTTP 503'}).waitFor();assert.equal(await toggle.isDisabled(),true);ruleReadStatus=200;malformedRules=true;await rules.getByRole('button',{name:'刷新',exact:true}).click();await status.filter({hasText:'规则状态暂不可用'}).waitFor();assert.equal(await toggle.isDisabled(),true);malformedRules=false;await rules.getByRole('button',{name:'刷新',exact:true}).click();await status.waitFor({state:'hidden'});await ready();
    holdRead=true;await rules.getByRole('button',{name:'刷新',exact:true}).click();for(let i=0;i<100&&!heldReads.length;i++)await page.waitForTimeout(20);assert.ok(heldReads.length);await search.fill('example.com');await search.focus();holdRead=false;for(const release of heldReads)release();heldReads=[];await ready();assert.equal(await search.inputValue(),'example.com');assert.equal(await search.evaluate(node=>document.activeElement===node),true);await search.fill('');
    denyMutation=true;const before401=writes().length;await toggle.click();await page.getByRole('button',{name:'重新登录',exact:true}).waitFor();assert.equal(writes().length,before401+1);assert.equal(await toggle.isChecked(),true);assert.equal(await toggle.isDisabled(),true);
    const password='RulesFixtureChanged8';expectedSecret=createHash('sha256').update(password).digest('hex');denyMutation=false;await page.getByRole('button',{name:'重新登录',exact:true}).click();await page.locator('#reauth-panel').getByLabel('管理密码',{exact:true}).fill(password);await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();await page.locator('#reauth-panel').waitFor({state:'detached'});await ready();await page.waitForTimeout(250);assert.equal(writes().length,before401+1,'reauth must never replay a write');assert.equal(await page.evaluate(()=>window.documentIdentity),'rules-source');assert.equal(await input.inputValue(),'example.com/path');assert.ok(requests.some(row=>row.target==='/rules'&&row.auth===true));
    await setAppearance(page,'dark');await capture('rules-source-dark.png');
    for(const width of [375,320]){await page.setViewportSize({width,height:900});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.equal(await rules.locator('.rules-table-wrap').evaluate(node=>node.scrollWidth>node.clientWidth),true);await rules.locator('.rules-table-wrap').evaluate(node=>node.scrollLeft=node.scrollWidth);assert.ok(await rules.locator('.rules-table-wrap').evaluate(node=>node.scrollLeft)>0);await rules.locator('.rules-table-wrap').evaluate(node=>node.scrollLeft=0);await capture('rules-source-mobile-'+width+'.png');}
    await page.setViewportSize({width:1440,height:1050});await page.locator('#shell-nav [data-route=connections]').click();await page.locator('#connections-page h1').waitFor();await page.goBack();await page.waitForURL('**/#/rules');await ready();assert.equal(await page.locator('#runtime-panel').count(),0);await page.goForward();await page.waitForURL('**/#/connections');await page.locator('#shell-nav [data-route=rules]').click();await ready();assert.equal(await page.evaluate(()=>window.documentIdentity),'rules-source');
    await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});const hiddenAt=ruleReads();await page.waitForTimeout(15300);assert.equal(ruleReads(),hiddenAt);await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});await ready();assert.ok(ruleReads()>hiddenAt);
    holdRead=true;await rules.getByRole('button',{name:'刷新',exact:true}).click();for(let i=0;i<100&&!heldReads.length;i++)await page.waitForTimeout(20);assert.ok(heldReads.length);await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();holdRead=false;for(const release of heldReads)release();heldReads=[];await page.waitForTimeout(150);assert.equal(await rules.count(),0);
    // 10k rules remain paginated, with the last entry directly searchable.
    await page.locator('#shell-nav [data-route=rules]').click();await ready();const beforeEmpty=data.rules;const savedProviders=data.providers;data.rules=[];data.providers={};await rules.getByRole('button',{name:'刷新',exact:true}).click();await rules.getByText('当前配置没有规则。',{exact:false}).waitFor();assert.equal(await rules.getByRole('link',{name:'前往订阅与策略'}).getAttribute('href'),'#/subscriptions');assert.equal(await rules.locator('.rule-providers').evaluate(node=>node.hidden),true);data.providers=savedProviders;data.rules=beforeEmpty;await rules.getByRole('button',{name:'刷新',exact:true}).click();await row(beforeEmpty[0].index).waitFor();await search.fill('nothing-matches-fixture');await rules.getByText('没有匹配的规则。',{exact:true}).waitFor();await search.fill('');await page.locator('#shell-nav [data-route=overview]').click();
    data.rules=Array.from({length:10000},(_,index)=>({index,type:'Domain',payload:'scale-'+String(index).padStart(5,'0')+'.example',proxy:main,extra:{disabled:false}}));data.proxies[main]={type:'Selector',all:Array.from({length:1000},(_,index)=>'Scale Node '+String(index).padStart(4,'0')),now:'Scale Node 0999'};for(const name of data.proxies[main].all)data.proxies[name]={type:'Shadowsocks',delay:45};
    await page.locator('#shell-nav [data-route=rules]').click();await ready();assert.equal(await rules.locator('tbody tr').count(),100);await search.fill('scale-09999');await row(9999).waitFor();assert.equal(await rules.locator('tbody tr').count(),1);await row(9999).getByRole('button',{name:main,exact:true}).click();await drawer.waitFor();assert.equal(await drawer.locator('.rule-group-row').count(),120);await drawer.getByRole('button',{name:/显示更多/}).click();assert.equal(await drawer.locator('.rule-group-row').count(),240);await drawer.getByRole('button',{name:'关闭',exact:true}).click();await capture('rules-source-scale-desktop.png');
    await page.setViewportSize({width:320,height:900});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);await capture('rules-source-scale-mobile-320.png');await page.setViewportSize({width:1440,height:1050});
    holdProvider=true;const providerAt=writes().length;await rules.getByRole('button',{name:'数据与 GEO',exact:true}).click();await rules.getByRole('button',{name:'全部更新',exact:true}).click();for(let i=0;i<100&&!heldProviders.length;i++)await page.waitForTimeout(20);assert.equal(heldProviders.length,1);await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();holdProvider=false;for(const release of heldProviders)release();heldProviders=[];await page.waitForTimeout(200);assert.equal(writes().length,providerAt+1,'leaving must stop queued provider updates');assert.equal(await rules.count(),0);
    infoMode='free';await page.reload();await page.locator('#overview-page').waitFor();await page.evaluate(()=>location.hash='#/rules');await rules.getByText('当前模式无规则',{exact:true}).waitFor();const freeAt=ruleReads();await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));});await page.waitForTimeout(150);assert.equal(ruleReads(),freeAt);assert.equal(await page.locator('#shell-nav [data-route=rules]').isVisible(),false);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('PaoPaoGateWay')).unrelatedPreference),17);assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('ppgw-proxy-settings')).unrelated),'retained');assert.equal(await page.evaluate(()=>sessionStorage.getItem('rules_pageSize')),'auto');assert.equal(await page.evaluate(()=>window.untrustedRan),undefined);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    const report={syntheticOnly:true,sourceWithoutCompatibilityBundle:true,initialReadsOnly:true,initialFailureAndRetry:true,stableRuleIndexes:true,duplicateSubmitBlocked:true,definiteFailurePreservesState:true,modeOnlyPatch:true,selectorAndNestedGroups:true,autoSmartReadOnly:true,cycleBounded:true,encodedProviderAndGroupNames:true,providerUpdateAndBatch:true,geoExplicitConfirmationAndMixedResult:true,activeTestUrlValidation:true,matchLogAndRuleLocation:true,noMatchAndBusyTest:true,readFailureAndMalformedRecovery:true,focusRetained:true,reauthWithoutMutationReplay:true,textOnlyUntrustedData:true,preferencesRetained:true,optionalRuleColumns:true,collapsedToolsExplicitlyOpened:true,backForwardWithSourceRoutes:true,hiddenPollingPaused:true,disposedLateResponseIgnored:true,providerQueueStoppedOnDispose:true,freeModeNoRuleRequests:true,mobileWidths:[375,320],scale:{rules:10000,initialRows:100,lastRuleSearchable:true,groupCandidates:1000,initialCards:120,expandedCards:240},pageErrors:errors};
    await fs.writeFile(path.join(evidence,'rules-browser-evidence.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
  }finally{releasePending();for(const context of browser.contexts())for(const page of context.pages())await page.unrouteAll({behavior:'ignoreErrors'});await browser.close();console.log('Browser cleanup complete');}
// Held-route cancellation can retain Playwright driver handles after browser cleanup.
// End this standalone fixture only after all assertions and the awaited cleanup finish.
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
