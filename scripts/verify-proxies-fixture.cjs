const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Maintained proxy-page acceptance. Every request is intercepted; no gateway is contacted. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||path.join(root,'frontend/dist'));
const baseline=process.argv.includes('--baseline'),evidence=path.resolve(process.argv.find(arg=>arg.startsWith('--evidence='))?.slice(11)||path.join(root,'dist/proxies-source-20261105'));
const tieredOnly=process.argv.includes('--tiered');
const performanceOnly=process.argv.includes('--performance');
const origin='http://127.0.0.1:18892',main='Fixture Main /?#',alpha='Sub_🇯🇵 Tokyo /?#',beta='Sub_香港 Two',offline='Sub_US Timeout',evil='<img src=x onerror="window.untrustedRan=true">',provider='Fixture Sub /?#';
const fixture={mode:'rule',testUrl:'https://example.test/default',subs:[{name:'Sub',upload:1024,download:4096,total:1024**3,expire:1893456000,at:1793890000}],proxies:{
  GLOBAL:{type:'Selector',all:[main,'Fixture Auto','Fixture Smart','Fixture Balance',alpha,beta,'DIRECT','REJECT'],now:main},
  [main]:{type:'Selector',failover:true,all:[alpha,beta,offline,evil,'DIRECT','REJECT'],now:alpha},
  'Fixture Auto':{type:'URLTest',all:[alpha,beta],now:alpha,testUrl:'https://example.test/automatic'},
  'Fixture Smart':{type:'Selector',smart:true,all:[alpha,beta],now:beta,testUrl:'https://example.test/smart',scores:{[alpha]:{score:180,samples:[95,105,null,98]},[beta]:{score:60,samples:[58,60,61,59]}}},
  'Fixture Balance':{type:'LoadBalance',all:[alpha,beta],now:alpha,testUrl:'https://example.test/balance'},
  Hidden:{type:'Selector',all:[alpha],hidden:true},
  [alpha]:{type:'Trojan',udp:true,alive:true,delay:90,hist:[83,90,92,90]},[beta]:{type:'Shadowsocks',udp:false,alive:true,delay:180,hist:[170,180,185,180]},
  [offline]:{type:'Vless',alive:false,delay:0},[evil]:{type:'Shadowsocks'},DIRECT:{type:'Direct',delay:1},REJECT:{type:'Reject'}},
  providers:{[provider]:{vehicleType:'HTTP',proxies:[alpha,beta,offline],updatedAt:'2026-11-05T14:00:00Z',subscriptionInfo:{upload:1024,download:2048,total:1024**3,expire:1893456000}},default:{vehicleType:'Compatible',proxies:[evil]}}};
(async()=>{
  await fs.mkdir(evidence,{recursive:true});const browser=await launchFixtureBrowser();let releasePending=()=>{};
  try{
    const context=await browser.newContext({viewport:{width:1440,height:1050},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],requests=[],unexpected=[];
    page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token',name:'saved-profile'}],unrelatedPreference:17}));if(!localStorage.getItem('ppgw-proxy-settings'))localStorage.setItem('ppgw-proxy-settings',JSON.stringify({sort:'natural',showUdp:true,optimize:true,curve:50,unrelated:'retained',gcollapse:{'Fixture Auto':true,'Fixture Smart':true,'Fixture Balance':true,GLOBAL:true}}));});
    let data=structuredClone(fixture),expectedSecret='fixture-token',version=1,readStatus=200,notModified=0,holdSelect=false,releaseSelect,failSelect=false,denyMutation=false,holdRead=false,releaseRead,heldReads=[],holdTests=false,heldTests=[],activeTests=0,maxTests=0,testFailures=false,closeFailures=false,failedProvider='',infoMode='suburl';
    if(performanceOnly){const names=Array.from({length:1000},(_,index)=>'Fixture 🇯🇵 Node '+String(index).padStart(4,'0'));data.proxies={...Object.fromEntries(names.map(name=>[name,{type:'Trojan',udp:true,delay:90,hist:[83,90,92,90]}])),GLOBAL:{type:'Selector',all:[main,...names],now:main},[main]:{type:'Selector',all:names,now:names[0]},...Object.fromEntries(Array.from({length:58},(_,index)=>['Scale Group '+index,{type:'URLTest',all:names,now:names[0]}]))};data.providers={};}
    if(tieredOnly){
      const leaves=Array.from({length:187},(_,i)=>'Node '+i),pools=['香港','美国','新加坡','日本','自建','其他','Premium'],policies=['默认代理','AI','Youtube','Google','Telegram','Emby'];
      const nodes=Object.fromEntries(leaves.map(key=>[key,{type:'Trojan',delay:142}]));
      for(const [i,name] of pools.entries()){
        const all=i===0?leaves.slice(0,40):i===1?leaves.slice(39,68):leaves.slice(68+(i-2)*24,92+(i-2)*24);
        nodes[name]={type:'Selector',all,now:all[0]};
      }
      for(const name of policies)nodes[name]={type:'Selector',all:[...pools,'DIRECT'],now:'美国'};
      Object.assign(nodes['Node 39'],{udp:true,history:[{delay:136},{delay:142}]});
      nodes['美国'].udp=false;
      nodes.Youtube.all.unshift('AI');nodes.Youtube.now='AI';
      nodes.GLOBAL={type:'Selector',all:[policies[0],...pools,...policies.slice(1),...leaves],now:policies[0]};
      data={mode:'rule',proxies:nodes,providers:{},subs:[]};
    }
    releasePending=()=>{holdSelect=holdRead=holdTests=false;releaseSelect?.();for(const release of [...heldReads,...heldTests])release();};
    const writes=()=>requests.filter(row=>!['GET','HEAD'].includes(row.method));
    const sessions=sessionFixture({proof:()=>expectedSecret});
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),target=url.pathname,method=request.method(),body=request.postData()?JSON.parse(request.postData()):undefined;
      if(url.origin!==origin){unexpected.push(request.url());return route.abort();}
      requests.push({target,query:url.search,method,body,auth:sessions.authorized(request)});
      const reply=(value,code=200,headers={})=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(value),headers});
      if(!target.startsWith('/ui')){
        if(!sessions.authorized(request))return reply({error:'LOGIN_REQUIRED'},401);
        if(target==='/sniffbox/info'||target==='/sniffbox/info/dynamic')return reply({mode:infoMode,ppsub:tieredOnly,version:'fixture',clash_version:'v1.19.33',clash_meta:true,timestamp:1793890000,traffic:{downloadTotal:1024,uploadTotal:512},connections:{active:0},memory:{total:1024**3,available:512*1024**2}});
        if(target==='/sniffbox/subscription/status')return reply({group_icons:{AI:'Netflix','美国':'flag:jp'}});
        if(target==='/sniffbox/settings/status')return reply({});
        if(target==='/sniffbox/geo')return reply({files:[]});
        if(target==='/sniffbox/proxies'){
          if(holdRead)await new Promise(resolve=>{releaseRead=resolve;heldReads.push(resolve);});
          if(readStatus!==200)return reply({error:'fixture'},readStatus);
          const tag='"fixture-'+version+'"';if(request.headers()['if-none-match']===tag){notModified++;return route.fulfill({status:304,headers:{ETag:tag},body:''});}
          return reply(data,200,{ETag:tag});
        }
        if(target==='/sniffbox/proxy'){
          const name=url.searchParams.get('name');
          return reply(name===main?{name,type:'Selector'}:{name,type:'Trojan',udp:true,server:evil,port:443,password:'DO-NOT-DISPLAY-DETAIL-SECRET',history:[{delay:85},{delay:90}]});
        }
        if(target==='/sniffbox/nodes')return reply({nodes:[{node:alpha,up:1024,down:2048,total:3072}],total:1});
        if(target==='/sniffbox/smart/fixed'){
          assert.equal(method,'POST');assert.deepEqual(Object.keys(body).sort(),['group','node']);data.proxies[body.group].fixed=body.node||'';if(body.node)data.proxies[body.group].now=body.node;version++;return reply({group:body.group,fixed:body.node});
        }
        if(target.startsWith('/proxies/')&&['PUT','DELETE'].includes(method)){
          if(denyMutation)return reply({error:'LOGIN_REQUIRED'},401);
          if(holdSelect)await new Promise(resolve=>releaseSelect=resolve);
          if(failSelect)return reply({error:'fixture'},503);
          const group=decodeURIComponent(target.slice('/proxies/'.length));assert.ok(data.proxies[group]);
          if(method==='DELETE')data.proxies[group].fixed='';else{assert.deepEqual(Object.keys(body),['name']);assert.ok(data.proxies[group].all.includes(body.name));data.proxies[group].now=body.name;if(data.proxies[group].type!=='Selector')data.proxies[group].fixed=body.name;}
          version++;return route.fulfill({status:204,body:''});
        }
        if(target==='/configs'){
          if(method==='PATCH'){assert.deepEqual(Object.keys(body),['mode']);assert.ok(['global','rule'].includes(body.mode));data.mode=body.mode;version++;return route.fulfill({status:204,body:''});}return reply({mode:data.mode});
        }
        if(target==='/connections')return reply({connections:[{id:'old /?#',chains:[main,alpha]},{id:'keep-current',chains:[main,beta]},{id:'unrelated',chains:['Other',alpha]}],downloadTotal:0,uploadTotal:0});
        if(target==='/sniffbox/client-remarks')return reply({},404);
        if(target.startsWith('/connections/')){assert.equal(method,'DELETE');if(closeFailures)return reply({},503);return route.fulfill({status:204,body:''});}
        if(target.startsWith('/providers/proxies/')&&method==='PUT'){if(decodeURIComponent(target.slice('/providers/proxies/'.length))===failedProvider)return reply({},500);version++;return route.fulfill({status:204,body:''});}
        if(target.endsWith('/delay')||target.endsWith('/healthcheck')){
          assert.equal(method,'POST','active browser probes must use a write method');activeTests++;maxTests=Math.max(maxTests,activeTests);if(holdTests)await new Promise(resolve=>heldTests.push(resolve));else await new Promise(resolve=>setTimeout(resolve,60));activeTests--;
          if(testFailures||target.includes(encodeURIComponent(offline)))return reply({message:'timeout'},504);
          return reply({delay:77});
        }
        if(target==='/rules')return reply({rules:[]});if(target==='/providers/rules')return reply({providers:{}});
        if(target==='/sniffbox/rules/matches')return reply({total:0,rules:[]});
        if(target.startsWith('/sniffbox/traffic/'))return reply({downloadTotal:0,uploadTotal:0,domains:[],ips:[],processes:[]});
        unexpected.push(method+' '+target);return reply({},404);
      }
      try{const name=target==='/ui/'?'index.html':path.basename(target);return route.fulfill({body:await fs.readFile(path.join(output,name)),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}catch{return route.fulfill({status:404,body:''});}
    });
    async function capture(name){await page.evaluate(async()=>{scrollTo(0,0);await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path:path.join(evidence,name),fullPage:true,animations:'disabled'});}
    await sessions.install(page);
    await page.goto(origin+'/ui/#/proxies');
    if(!baseline){await page.locator('.proxy-current').first().waitFor();assert.match(await page.locator('.proxy-current').first().evaluate(node=>getComputedStyle(node).fontFamily),/^"Twemoji Country Flags"/);}
    if(baseline){await page.locator('#runtime-panel').getByText(main,{exact:true}).first().waitFor();await capture('proxies-baseline-desktop.png');await page.setViewportSize({width:320,height:900});await capture('proxies-baseline-mobile-320.png');console.log('Saved unchanged compatibility baseline');return;}
    const proxies=page.locator('#proxies-page'),toast=page.locator('.ui-toast'),dock=page.locator('.ui-progress-task'),settingsDialog=proxies.getByRole('dialog',{name:'页面设置',exact:true}),group=name=>proxies.locator('.proxy-group').filter({has:page.locator('summary>strong').filter({hasText:new RegExp('^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$')})});
    const exactCard=(groupName,name)=>group(groupName).locator('.proxy-node').filter({has:page.locator('.proxy-node-name').and(page.locator('[title='+JSON.stringify(name)+']'))});
    const openMore=async()=>proxies.locator('.proxy-more>summary').click();
    const clearToasts=()=>page.evaluate(()=>document.querySelectorAll('.ui-toast-close').forEach(node=>node.click()));
    const waitToast=async pattern=>{await toast.filter({hasText:pattern}).last().waitFor();await page.waitForFunction(()=>!document.querySelector('[data-action=mode]')?.disabled);};
    const setPref=async(key,checked)=>{await proxies.getByRole('button',{name:'页面设置',exact:true}).click();await settingsDialog.waitFor();const box=settingsDialog.locator('[data-preference='+key+']');if(checked)await box.check();else await box.uncheck();await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();};
    await proxies.getByRole('heading',{name:'代理',exact:true}).waitFor();
    if(tieredOnly){
      const tabs=proxies.getByRole('navigation',{name:'节点组视图'}),jumps=proxies.getByRole('navigation',{name:'节点组快速跳转'});
      await tabs.getByRole('button',{name:'策略组 (6)',exact:true}).waitFor();
      await proxies.getByRole('heading',{name:'策略组（6）',exact:true}).waitFor();
      await proxies.getByRole('heading',{name:'节点组（7）',exact:true}).waitFor();
      await group('AI').locator('summary strong[data-icon-id="Netflix"] img').waitFor();
      await exactCard('AI','美国').locator('[data-icon-id="flag:jp"] img').waitFor();
      await jumps.locator('[data-icon-id="flag:jp"]').filter({hasText:'美国'}).locator('img').waitFor();
      await group('香港').locator('summary strong[data-icon-id="flag:hk"] img').waitFor();
      const opened=name=>group(name).evaluate(node=>node.open);
      assert.equal(await opened('美国'),false);assert.equal(await opened('AI'),true);
      assert.equal(await group('AI').getByRole('searchbox').isVisible(),false);
      assert.match(await group('AI').locator('.proxy-group-meta').innerText(),/美国 → Node 39[\s\S]*142 ms/);
      await exactCard('AI','美国').locator('.proxy-udp-badge').waitFor();
      await exactCard('AI','美国').locator('.proxy-sparkline polyline').waitFor();
      const originalPrefs=()=>page.evaluate(()=>JSON.stringify(JSON.parse(localStorage.getItem('ppgw-proxy-settings')).gcollapse));
      const old=await originalPrefs(),search=proxies.getByRole('searchbox',{name:'搜索全部组和节点'});
      await search.fill('Node 186');await exactCard('Premium','Node 186').waitFor();assert.equal(old,await originalPrefs());
      await search.fill('');assert.equal(await opened('Premium'),false);
      const policyTab=tabs.getByRole('button',{name:'策略组 (6)',exact:true});await policyTab.click();
      await group('AI').locator(':scope > summary > strong').click();assert.equal(await opened('AI'),false);
      await group('Youtube').getByRole('button',{name:'AI',exact:true}).click();
      assert.equal(await policyTab.getAttribute('aria-pressed'),'true');assert.equal(await jumps.isVisible(),false);
      assert.equal(await opened('AI'),true);assert.equal(await group('AI').evaluate(node=>node.classList.contains('proxy-group-highlight')),true);
      await group('AI').locator('.proxy-chain-link').click();await exactCard('美国','Node 39').waitFor();
      assert.equal(await tabs.getByRole('button',{name:'分层视图',exact:true}).getAttribute('aria-pressed'),'true');
      await proxies.getByRole('button',{name:'页面设置'}).click();await settingsDialog.getByLabel('单组展开（手风琴）').check();await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
      assert.equal(await proxies.locator('.proxy-group[open]').count(),2);
      await group('AI').getByRole('button',{name:'筛选 AI'}).click();
      assert.equal(await opened('默认代理'),false);
      assert.equal(await opened('美国'),true);
      await group('AI').locator('.proxy-group-options>summary').click();
      await group('AI').getByRole('combobox',{name:'排序',exact:true}).selectOption('nameDesc');
      await jumps.getByRole('button',{name:'香港 (40)',exact:true}).click();
      assert.equal(await opened('美国'),false);assert.equal(await group('香港').locator('.proxy-node').count(),32);
      await group('香港').getByRole('button',{name:/显示更多/}).click();assert.equal(await group('香港').locator('.proxy-node').count(),40);
      await tabs.getByRole('button',{name:'节点组 (7)',exact:true}).click();assert.equal(await proxies.locator('.proxy-group').count(),7);
      await proxies.getByRole('button',{name:'页面设置'}).click();
      await settingsDialog.getByText(/有 1 个组设置了单独排序/).waitFor();
      await settingsDialog.getByRole('button',{name:'恢复跟随'}).click();
      assert.equal(await settingsDialog.locator('.proxy-sort-override').isVisible(),false);
      await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
      await tabs.getByRole('button',{name:'原始顺序',exact:true}).click();assert.equal(await proxies.locator('.proxy-group').count(),14);
      assert.equal(await group('AI').locator('.proxy-group-options select').last().inputValue(),'');
      assert.equal(await proxies.locator('.proxy-group[open]').count(),1);
      await group('Youtube').locator('summary>strong').click();
      await page.waitForFunction(()=>document.querySelector('.proxy-group[data-group="Youtube"][open]')&&document.querySelectorAll('.proxy-group[open]').length===1);
      await openMore();await proxies.getByRole('menuitem',{name:'全部展开'}).click();assert.equal(await proxies.locator('.proxy-group[open]').count(),14);
      await openMore();await proxies.getByRole('menuitem',{name:'全部折叠'}).click();assert.equal(await proxies.locator('.proxy-group[open]').count(),0);
      await tabs.getByRole('button',{name:'分层视图'}).click();
      await group('AI').locator('summary>strong').click();
      for(const width of [1440,375,320]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        if(width<=375)assert.ok(await jumps.getByRole('button').first().evaluate(node=>node.offsetHeight>=44));await capture('tiered-'+width+'.png');}
      assert.equal(writes().length,0);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('Verified tiered view, search restoration, policy and node jumps, accordion and mobile sizes');return;
    }
    if(performanceOnly){
      await group(main).locator('.proxy-node').nth(31).waitFor();const samples=[];
      for(let index=0;index<23;index++){
        version++;
        await group(main).evaluate(node=>{window.refreshMetrics={mutations:0,start:performance.now()};window.refreshObserver=new MutationObserver(records=>{window.refreshMetrics.mutations+=records.filter(row=>row.type==='childList').length;});window.refreshObserver.observe(node,{childList:true,subtree:true});document.querySelector('#proxies-page .proxies-head .layout-actions > .btn:nth-last-child(2)').click();});
        await page.waitForFunction(()=>!document.querySelector('#proxies-page .proxies-head .layout-actions > .btn:nth-last-child(2)').disabled);
        const result=await page.evaluate(()=>{window.refreshObserver.disconnect();return {...window.refreshMetrics,elapsedMs:performance.now()-window.refreshMetrics.start};});if(index>=3)samples.push(result);
      }
      const times=samples.map(row=>row.elapsedMs).sort((a,b)=>a-b),report={syntheticOnly:true,groups:60,candidates:1000,mountedMainCards:await group(main).locator('.proxy-node').count(),rounds:samples.length,p50Ms:times[Math.floor(times.length*.5)],p95Ms:times[Math.ceil(times.length*.95)-1],childListMutations:samples.map(row=>row.mutations),pageErrors:errors};
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.equal(writes().length,0);await fs.writeFile(path.join(evidence,'proxy-refresh-performance.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));return;
    }
    await exactCard(main,alpha).waitFor();await page.evaluate(()=>window.documentIdentity='proxies-source');
    const failoverLabel='手动 · 故障转移',manualHint='支持手动切换；当前节点健康检查失败时会自动故障转移。';
    await group(main).locator('summary').getByText(failoverLabel,{exact:true}).waitFor();
    await group(main).getByText(manualHint,{exact:true}).waitFor();
    assert.equal(await exactCard(main,alpha).getByRole('button',{name:'锁定',exact:true}).isVisible(),false);
    const globalSummary=group('GLOBAL').locator(':scope > summary');
    await globalSummary.click();
    const childGroup=exactCard('GLOBAL',main);
    await childGroup.getByText(failoverLabel,{exact:true}).waitFor();
    delete data.proxies[main].failover;version++;
    await proxies.getByRole('button',{name:'刷新',exact:true}).click();
    await childGroup.getByText('手动选择',{exact:true}).waitFor();
    assert.equal(await group(main).locator('.proxy-group-info').isVisible(),false);
    data.proxies[main].failover=true;version++;
    await proxies.getByRole('button',{name:'刷新',exact:true}).click();
    await childGroup.getByText(failoverLabel,{exact:true}).waitFor();
    await childGroup.getByRole('button',{name:'详情',exact:true}).click();
    const failoverDetails=proxies.getByRole('dialog',{name:'节点详情',exact:true});
    await failoverDetails.getByText(failoverLabel,{exact:true}).waitFor();
    await failoverDetails.getByRole('button',{name:'关闭',exact:true}).click();
    await globalSummary.click();
    await group(main).evaluate(node=>{window.proxyElements={option:node.querySelectorAll('.proxy-group-tools select')[1].firstElementChild,line:node.querySelector('.proxy-sparkline polyline'),usage:document.querySelector('.proxy-usage')};});
    // A new HTTP snapshot with the same visible data must preserve controls and curves.
    version++;await proxies.getByRole('button',{name:'刷新',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#proxies-page .proxies-head .layout-actions > .btn:nth-last-child(2)').disabled);
    assert.equal(await group(main).evaluate(node=>window.proxyElements.line===node.querySelector('.proxy-sparkline polyline')),true,'unchanged refresh reuses the SVG');
    assert.equal(await group(main).evaluate(node=>window.proxyElements.option===node.querySelectorAll('.proxy-group-tools select')[1].firstElementChild),true,'unchanged regions retain their options');
    assert.equal(await page.evaluate(()=>window.proxyElements.usage===document.querySelector('.proxy-usage')),true,'unchanged usage retains its elements');
    const originalPoints=await exactCard(main,alpha).locator('polyline').getAttribute('points');data.proxies[alpha].delay=123;data.proxies[alpha].hist=[80,100,60,123];version++;
    await proxies.getByRole('button',{name:'刷新',exact:true}).click();await exactCard(main,alpha).locator('.proxy-latency').filter({hasText:'123 ms'}).waitFor();
    assert.equal(await group(main).evaluate(node=>window.proxyElements.line===node.querySelector('.proxy-sparkline polyline')),true,'changed samples update the existing SVG');
    assert.notEqual(await exactCard(main,alpha).locator('polyline').getAttribute('points'),originalPoints,'changed samples update the plotted curve');
    assert.equal(requests.filter(row=>row.target.includes('bundle.')).length,0);assert.equal(await page.locator('#runtime-panel').count(),0);assert.equal(writes().length,0);assert.equal(requests.some(row=>row.target.endsWith('/delay')||row.target.endsWith('/healthcheck')),false,'reading must not start tests');
    assert.equal(await proxies.locator('img').count(),0);assert.equal(await page.evaluate(()=>window.untrustedRan),undefined);assert.equal(await group('Hidden').count(),1);
    await capture('proxies-source-desktop.png');
    await proxies.getByRole('button',{name:'页面设置',exact:true}).click();await settingsDialog.getByText('显示 UDP 标记',{exact:true}).waitFor();
    const slider=settingsDialog.getByRole('slider'),alphaCard=exactCard(main,alpha);
    assert.equal(await slider.inputValue(),'50');
    await slider.press('Home');
    assert.equal(await settingsDialog.locator('.proxy-setting-value').textContent(),'0%（已关闭）');
    assert.equal(await alphaCard.locator('.proxy-sparkline').isVisible(),false);
    await slider.press('End');
    assert.equal(await settingsDialog.locator('.proxy-setting-value').textContent(),'100%');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('ppgw-proxy-settings')).curve),0);
    assert.ok(await alphaCard.locator('.proxy-sparkline').isVisible());
    await settingsDialog.locator('[data-preference=showUdp]').uncheck();
    assert.equal(await alphaCard.locator('.proxy-udp-badge').isVisible(),false);
    await settingsDialog.locator('[data-preference=showUdp]').check();
    assert.ok(await alphaCard.locator('.proxy-udp-badge').isVisible());
    assert.equal(await exactCard(main,beta).locator('.proxy-udp-badge').isVisible(),false);
    await settingsDialog.locator('[data-preference=optimize]').uncheck();
    assert.equal(await group(main).locator('.proxy-current').textContent(),'当前：'+alpha);
    await settingsDialog.locator('[data-preference=optimize]').check();
    assert.equal(await group(main).locator('.proxy-current').textContent(),'当前：'+await alphaCard.locator('.proxy-node-name').textContent());
    const pageUrl=settingsDialog.getByLabel('测速 URL',{exact:true});
    await pageUrl.fill('file:///invalid');
    await settingsDialog.getByText(/测速 URL 必须/).waitFor();
    await pageUrl.fill('');
    await settingsDialog.getByText(/3 个自动.*固定使用/).waitFor();
    await settingsDialog.locator('[data-preference=hideUnavail]').check();assert.equal(await exactCard(main,offline).count(),0);await settingsDialog.locator('[data-preference=hideUnavail]').uncheck();
    await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
    const beforeInformation=structuredClone(data),informationAt=writes().length;
    const notices=['Traffic Reset: 18 Days Left','Traffic Reset: 18 Days Left@196','6.53 GB | 200 GB','6.53 GB | 200 GB@196','Expire Date: 2027/05/25','Expire Date: 2027/05/25@196'];
    data.proxies[main].all.push(...notices);for(const name of notices)data.proxies[name]={type:'AnyTLS'};version++;
    await proxies.getByRole('button',{name:'刷新',exact:true}).click();await exactCard(main,notices[0]).waitFor();
    for(const name of notices)assert.equal(await exactCard(main,name).count(),1,name);
    await proxies.getByRole('button',{name:'一键隐藏',exact:true}).click();
    await proxies.getByRole('button',{name:'页面设置',exact:true}).click();
    assert.equal(await settingsDialog.locator('[data-preference=hideInfoNodes]').isChecked(),true);
    await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
    for(const name of notices)assert.equal(await exactCard(main,name).count(),0,name);
    assert.match(await proxies.getByLabel('节点隐藏提示',{exact:true}).textContent(),/已隐藏疑似订阅说明节点 6 个/);
    assert.equal(await exactCard(main,alpha).count(),1);assert.equal(data.proxies[main].now,alpha);
    assert.equal(writes().length,informationAt,'hiding is a local display preference, never a gateway mutation');
    await exactCard(main,alpha).getByRole('button',{name:'详情',exact:true}).click();
    await proxies.getByRole('dialog',{name:'节点详情',exact:true}).getByRole('button',{name:'隐藏此节点',exact:true}).click();await proxies.getByRole('dialog',{name:'节点详情',exact:true}).waitFor({state:'hidden'});
    assert.equal(await exactCard(main,alpha).count(),0);assert.equal(data.proxies[main].now,alpha,'hiding the selected node never changes the selection');
    await proxies.getByRole('button',{name:'页面设置',exact:true}).click();await settingsDialog.waitFor();
    const hiddenForm=settingsDialog.getByRole('form',{name:'添加隐藏规则'});
    await hiddenForm.getByLabel('隐藏内容',{exact:true}).fill('TIMEOUT');await hiddenForm.getByRole('button',{name:'添加',exact:true}).click();
    assert.equal(await exactCard(main,offline).count(),0);
    await hiddenForm.getByLabel('隐藏内容',{exact:true}).fill('timeout');await hiddenForm.getByRole('button',{name:'添加',exact:true}).click();
    assert.equal(await settingsDialog.getByRole('button',{name:'删除关键词 timeout',exact:true}).count(),1,'duplicate keyword rules are merged');
    await hiddenForm.getByLabel('匹配方式',{exact:true}).selectOption('hiddenNames');await hiddenForm.getByLabel('隐藏内容',{exact:true}).fill(evil);await hiddenForm.getByRole('button',{name:'添加',exact:true}).click();
    assert.equal(await exactCard(main,evil).count(),0);assert.equal(await settingsDialog.locator('.proxy-hidden-list img').count(),0);assert.equal(await page.evaluate(()=>window.untrustedRan),undefined);
    assert.deepEqual(data.proxies[main].all,beforeInformation.proxies[main].all.concat(notices));assert.equal(writes().length,informationAt);
    await capture('proxies-information-hidden-desktop.png');await page.setViewportSize({width:320,height:900});
    await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);await capture('proxies-information-hidden-mobile-320.png');
    await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.setViewportSize({width:1440,height:1050});await page.locator('#shell-nav [data-route=observe]').click();await page.locator('#connections-page h1').waitFor();
    await page.locator('#shell-nav [data-route=proxies]').click();await exactCard(main,beta).waitFor();
    await page.reload();await exactCard(main,beta).waitFor();await page.evaluate(()=>window.documentIdentity='proxies-source');
    await proxies.getByRole('button',{name:'页面设置',exact:true}).click();await settingsDialog.waitFor();assert.equal(await settingsDialog.locator('[data-preference=hideInfoNodes]').isChecked(),true);
    for(const name of notices)assert.equal(await exactCard(main,name).count(),0,name);
    for(const name of [alpha,offline,evil])assert.equal(await exactCard(main,name).count(),0,'custom hidden rules persist across remount and full reload');
    await settingsDialog.getByRole('button',{name:'恢复显示 '+alpha,exact:true}).click();await exactCard(main,alpha).waitFor();
    await settingsDialog.getByRole('button',{name:'删除关键词 timeout',exact:true}).click();await exactCard(main,offline).waitFor();
    await settingsDialog.getByRole('button',{name:'清空自定义隐藏',exact:true}).click();await exactCard(main,evil).waitFor();
    await settingsDialog.locator('[data-preference=hideInfoNodes]').uncheck();for(const name of notices)assert.equal(await exactCard(main,name).count(),1,name);
    await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(writes().length,informationAt);data=beforeInformation;version++;
    await proxies.getByRole('button',{name:'刷新',exact:true}).click();await exactCard(main,notices[0]).waitFor({state:'detached'});
    await group(main).getByRole('button',{name:'筛选 '+main,exact:true}).click();
    assert.equal(await group(main).locator('.proxy-group-options').evaluate(node=>node.open),false);await group(main).locator('.proxy-group-options>summary').click();
    await group(main).getByRole('combobox',{name:'区域',exact:true}).selectOption('JP');assert.equal(await group(main).locator('.proxy-node').count(),1);await group(main).getByRole('combobox',{name:'区域',exact:true}).selectOption('');
    await group(main).getByRole('combobox',{name:'状态',exact:true}).selectOption('offline');assert.equal(await group(main).locator('.proxy-node').count(),1);await group(main).getByRole('combobox',{name:'状态',exact:true}).selectOption('');
    await group(main).getByRole('combobox',{name:'排序',exact:true}).selectOption('latDesc');assert.equal(await group(main).locator('.proxy-node-name').first().getAttribute('title'),beta);await group(main).getByRole('combobox',{name:'排序',exact:true}).selectOption('latAsc');assert.equal(await group(main).locator('.proxy-node-name').first().getAttribute('title'),'DIRECT');await group(main).getByRole('combobox',{name:'排序',exact:true}).selectOption('');
    const search=group(main).getByRole('searchbox');await search.fill('Tokyo');await proxies.getByRole('button',{name:'刷新',exact:true}).click();await page.waitForTimeout(150);assert.equal(await search.inputValue(),'Tokyo');assert.equal(await search.evaluate(node=>document.activeElement===node),false);
    await search.focus();version++;await page.waitForTimeout(5300);assert.equal(await search.inputValue(),'Tokyo');assert.equal(await search.evaluate(node=>document.activeElement===node),true,'background updates must retain the search focus');await search.fill('');
    const selectBeta=exactCard(main,beta).getByRole('button',{name:'选择 '+beta,exact:true});holdSelect=true;const before=writes().length;await selectBeta.click();await page.waitForFunction(()=>document.querySelector('[data-action=mode]').disabled);
    await selectBeta.evaluate(node=>node.click());await page.waitForTimeout(60);assert.equal(writes().length,before+1);holdSelect=false;releaseSelect();await toast.filter({hasText:'切换节点完成。'}).last().waitFor();assert.equal(data.proxies[main].now,beta);
    assert.deepEqual([writes()[before].method,writes()[before].target,writes()[before].body],['PUT','/proxies/'+encodeURIComponent(main),{name:beta}]);
    failSelect=true;await exactCard(main,alpha).getByRole('button',{name:'选择 '+alpha,exact:true}).click();await toast.filter({hasText:'HTTP 503'}).last().waitFor();assert.equal(data.proxies[main].now,beta);failSelect=false;
    await setPref('autoClose',true);await clearToasts();await exactCard(main,alpha).getByRole('button',{name:'选择 '+alpha,exact:true}).click();await waitToast('切换节点完成。已关闭');
    await clearToasts();await selectBeta.click();await waitToast('切换节点完成。已关闭');assert.deepEqual(requests.filter(row=>row.target.startsWith('/connections/')&&row.method==='DELETE').map(row=>decodeURIComponent(row.target.slice(13))),['keep-current','old /?#'],'each switch only closes the matching group connections that lack its new node');
    closeFailures=true;await clearToasts();await exactCard(main,alpha).getByRole('button',{name:'选择 '+alpha,exact:true}).click();await waitToast('切换节点完成。已关闭 0 条旧连接，1 条未关闭。');assert.equal(data.proxies[main].now,alpha);closeFailures=false;await setPref('autoClose',false);await clearToasts();await selectBeta.click();await waitToast('切换节点完成。');
    await group('Fixture Auto').locator(':scope > summary').click();const autoChoice=exactCard('Fixture Auto',beta).getByRole('button',{name:'自动节点 '+beta,exact:true});const autoBefore=writes().length;await autoChoice.click();assert.equal(writes().length,autoBefore);
    await clearToasts();await exactCard('Fixture Auto',beta).getByRole('button',{name:'锁定',exact:true}).click();await waitToast('锁定节点完成。');assert.equal(data.proxies['Fixture Auto'].fixed,beta);
    await clearToasts();await exactCard('Fixture Auto',beta).getByRole('button',{name:'解锁',exact:true}).click();await waitToast('解除锁定完成。');assert.equal(data.proxies['Fixture Auto'].fixed,'');
    const lockAt=writes().length;await autoChoice.dispatchEvent('pointerdown',{button:0});await page.waitForTimeout(700);await autoChoice.dispatchEvent('pointerup',{button:0});await autoChoice.dispatchEvent('click');await proxies.getByRole('menu',{name:'节点锁定操作'}).waitFor({state:'visible'});assert.equal(writes().length,lockAt,'long press only opens a confirmation');await page.keyboard.press('Escape');assert.equal(writes().length,lockAt);await clearToasts();await autoChoice.dispatchEvent('contextmenu');await proxies.getByRole('menuitem',{name:'锁定此节点',exact:true}).click();await waitToast('锁定节点完成。');assert.equal(data.proxies['Fixture Auto'].fixed,beta);
    const testStart=requests.length;await group('Fixture Auto').getByRole('button',{name:'组测速',exact:true}).click();await group('Fixture Auto').locator('.proxy-group-result').filter({hasText:/2 可用/}).waitFor();assert.equal(data.proxies['Fixture Auto'].fixed,'');const groupRequests=requests.slice(testStart);assert.equal(groupRequests[0].method,'DELETE');assert.ok(groupRequests.filter(row=>row.target.endsWith('/healthcheck')).every(row=>new URLSearchParams(row.query).get('url')===fixture.proxies['Fixture Auto'].testUrl));
    await group('Fixture Smart').locator(':scope > summary').click();await clearToasts();await exactCard('Fixture Smart',alpha).getByRole('button',{name:'锁定',exact:true}).click();await waitToast('锁定节点完成。');assert.deepEqual(writes().at(-1).body,{group:'Fixture Smart',node:alpha});
    await clearToasts();await group('Fixture Smart').getByRole('button',{name:'解除锁定',exact:true}).click();await waitToast('解除锁定完成。');assert.deepEqual(writes().at(-1).body,{group:'Fixture Smart',node:null});
    await group('Fixture Balance').locator(':scope > summary').click();assert.equal(await exactCard('Fixture Balance',alpha).getByRole('button',{name:'选择 '+alpha,exact:true}).isDisabled(),true);assert.equal(await exactCard('Fixture Balance',alpha).getByRole('button',{name:'锁定',exact:true}).isVisible(),false);
    await exactCard(main,alpha).locator('.proxy-latency').click();await exactCard(main,alpha).locator('.proxy-latency-text').getByText('77 ms',{exact:true}).waitFor();assert.ok(requests.some(row=>row.target==='/providers/proxies/'+encodeURIComponent(provider)+'/'+encodeURIComponent(alpha)+'/healthcheck'));
    await exactCard(main,alpha).getByRole('button',{name:'详情',exact:true}).click();const dialog=proxies.getByRole('dialog',{name:'节点详情',exact:true});await dialog.getByText('节点流量（分布累计）',{exact:true}).waitFor();assert.equal(await dialog.locator('img').count(),0);assert.equal((await dialog.innerText()).includes('DO-NOT-DISPLAY-DETAIL-SECRET'),false);await page.screenshot({path:path.join(evidence,'proxies-source-details.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await exactCard('Fixture Auto',alpha).getByRole('button',{name:'详情',exact:true}).click();await dialog.getByLabel('节点详情测速 URL',{exact:true}).fill('https://example.test/custom?a=1&b=2');await dialog.getByRole('button',{name:'测速',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.proxy-dialog [data-action=detail-test]')?.disabled&&document.querySelector('.proxy-detail-latency')?.textContent==='77 ms');assert.ok(requests.some(row=>new URLSearchParams(row.query).get('url')==='https://example.test/custom?a=1&b=2'));await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await group(main).getByLabel(main+' 测速 URL',{exact:true}).fill('javascript:invalid');const invalidStart=requests.filter(row=>row.target.endsWith('/healthcheck')||row.target.endsWith('/delay')).length;await clearToasts();await exactCard(main,alpha).locator('.proxy-latency').click();await waitToast('测速 URL 必须');assert.equal(requests.filter(row=>row.target.endsWith('/healthcheck')||row.target.endsWith('/delay')).length,invalidStart);await group(main).getByLabel(main+' 测速 URL',{exact:true}).fill('');
    const providerCard=proxies.locator('.proxy-provider');await clearToasts();await providerCard.getByRole('button',{name:'更新订阅',exact:true}).click();await waitToast('更新订阅完成。');assert.equal(writes().at(-1).target,'/providers/proxies/'+encodeURIComponent(provider));
    await providerCard.getByRole('button',{name:'批量测速',exact:true}).click();await dock.filter({hasText:/代理集合测速完成.*部分不可用/}).last().waitFor();
    data.providers.Second={vehicleType:'HTTP',proxies:[alpha]};data.providers.Third={vehicleType:'HTTP',proxies:[beta]};version++;await proxies.getByRole('button',{name:'刷新',exact:true}).click();await proxies.locator('.proxy-provider').filter({hasText:'Third'}).waitFor();failedProvider=provider;const batchStart=writes().length;await clearToasts();await openMore();await proxies.getByRole('menuitem',{name:'更新所有订阅',exact:true}).click();await waitToast('成功 2 个，失败 1 个');assert.equal(writes().slice(batchStart).filter(row=>row.target.startsWith('/providers/proxies/')).length,3);failedProvider='';delete data.providers.Second;delete data.providers.Third;version++;await proxies.getByRole('button',{name:'刷新',exact:true}).click();
    const modeStart=writes().length;await clearToasts();await proxies.getByRole('radio',{name:'全局',exact:true}).click();await waitToast('切换模式完成。');assert.equal(await proxies.locator('.proxy-group').count(),1);assert.equal(await exactCard('GLOBAL',main).count(),0);assert.deepEqual(writes()[modeStart].body,{mode:'global'});
    const modes=proxies.getByRole('radiogroup',{name:'核心运行模式'});
    assert.deepEqual(await modes.getByRole('radio').allTextContents(),['规则','全局']);
    data.mode='direct';version++;
    await proxies.getByRole('button',{name:'刷新',exact:true}).click();
    const directNotice=proxies.getByText('当前为核心直连模式（direct），代理分流未生效；请切换回“规则”或“全局”模式。',{exact:true});
    await directNotice.waitFor();
    assert.equal(await modes.locator('[aria-checked=true]').count(),0);
    const ruleMode=modes.getByRole('radio',{name:'规则',exact:true});
    assert.equal(await ruleMode.getAttribute('tabindex'),'0');
    await ruleMode.click();
    await directNotice.waitFor({state:'hidden'});
    await exactCard(main,alpha).waitFor();
    assert.deepEqual(writes().slice(modeStart).map(row=>row.body),[{mode:'global'},{mode:'rule'}]);
    testFailures=true;await exactCard(main,alpha).locator('.proxy-latency').click();await exactCard(main,alpha).locator('.proxy-latency-text').getByText('超时',{exact:true}).waitFor();testFailures=false;
    await proxies.getByRole('button',{name:'全部测速',exact:true}).click();await dock.filter({hasText:/全部测速完成.*部分不可用/}).last().waitFor();assert.ok(maxTests<=8);assert.ok(maxTests>1);
    holdTests=true;heldTests=[];await proxies.getByRole('button',{name:'全部测速',exact:true}).click();
    for(let i=0;i<100&&heldTests.length<8;i++)await page.waitForTimeout(20);assert.equal(heldTests.length,8);
    const nextDuringTest=data.proxies[main].now===alpha?beta:alpha;
    await clearToasts();await exactCard(main,nextDuringTest).getByRole('button',{name:'选择 '+nextDuringTest,exact:true}).click();
    await waitToast('切换节点完成');assert.equal(data.proxies[main].now,nextDuringTest);
    const stoppedAt=requests.filter(row=>row.target.endsWith('/delay')||row.target.endsWith('/healthcheck')).length;
    await proxies.getByRole('button',{name:'停止测速',exact:true}).click();await dock.filter({hasText:/全部测速已停止/}).last().waitFor();
    holdTests=false;for(const release of heldTests)release();heldTests=[];await page.waitForTimeout(200);
    assert.equal(requests.filter(row=>row.target.endsWith('/delay')||row.target.endsWith('/healthcheck')).length,stoppedAt,'cancelled tests cannot enqueue more work');

    denyMutation=true;const before401=writes().length,authTarget=data.proxies[main].now===alpha?beta:alpha;await exactCard(main,authTarget).getByRole('button',{name:'选择 '+authTarget,exact:true}).click();await page.getByRole('button',{name:'重新登录',exact:true}).waitFor();assert.equal(writes().length,before401+1);
    const password='ProxyFixtureChanged8';expectedSecret=createHash('sha256').update(password).digest('hex');denyMutation=false;await page.getByRole('button',{name:'重新登录',exact:true}).click();await page.locator('#reauth-panel').getByLabel('管理密码',{exact:true}).fill(password);await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();await page.locator('#reauth-panel').waitFor({state:'detached'});await page.waitForTimeout(5400);assert.equal(writes().length,before401+1,'reauthentication must not replay a mutation');assert.equal(await page.evaluate(()=>window.documentIdentity),'proxies-source');
    assert.ok(requests.some(row=>row.target==='/sniffbox/proxies'&&row.auth===true));
    readStatus=503;await proxies.getByRole('button',{name:'刷新',exact:true}).click();await proxies.locator('.proxies-status').filter({hasText:'HTTP 503'}).waitFor();readStatus=200;await proxies.getByRole('button',{name:'刷新',exact:true}).click();await proxies.locator('.proxies-status').waitFor({state:'hidden'});
    await setAppearance(page,'dark');
    assert.notEqual(await proxies.locator('.routing-icon').first().evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(255, 255, 255)');
    await capture('proxies-source-dark.png');assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('ppgw-proxy-settings')).unrelated),'retained');assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('PaoPaoGateWay')).unrelatedPreference),17);
    for(const width of [1440,1120,750,375,320]){await page.setViewportSize({width,height:900});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);if(!await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)){await capture('proxies-overflow-'+width+'.png');console.error(await page.evaluate(()=>[...document.querySelectorAll('#proxies-page *')].map(node=>({tag:node.tagName,class:node.className,text:node.textContent.slice(0,60),right:node.getBoundingClientRect().right,width:node.getBoundingClientRect().width})).filter(row=>row.right>innerWidth+1).slice(0,30)));}assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.ok(await proxies.locator('.proxy-group-tools input[type=search]').first().evaluate(node=>node.getBoundingClientRect().width)>=140);await capture('proxies-source-mobile-'+width+'.png');}
    await page.setViewportSize({width:1440,height:1050});await page.locator('#shell-nav [data-route=observe]').click();await page.locator('#connections-page h1').waitFor();await page.goBack();await page.waitForURL('**/#/proxies');await page.locator('#proxies-page').waitFor();assert.equal(await page.locator('#runtime-panel').count(),0);await page.goForward();await page.waitForURL('**/#/observe');await page.locator('#shell-nav [data-route=proxies]').click();await page.locator('#proxies-page').waitFor();
    await page.waitForFunction(()=>!document.querySelector('#proxies-page .proxies-head .layout-actions > .btn:nth-last-child(2)')?.disabled);holdRead=true;await page.locator('#proxies-page').getByRole('button',{name:'刷新',exact:true}).click();for(let i=0;i<100&&!releaseRead;i++)await page.waitForTimeout(30);assert.equal(typeof releaseRead,'function');await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();holdRead=false;releaseRead();await page.waitForTimeout(300);assert.equal(await page.locator('#proxies-page').count(),0);const stopped=requests.filter(row=>row.target==='/sniffbox/proxies').length;await page.waitForTimeout(5200);assert.equal(requests.filter(row=>row.target==='/sniffbox/proxies').length,stopped);
    // The last node remains reachable without mounting all 1000 cards at once.
    const candidates=Object.fromEntries(Array.from({length:1000},(_,index)=>['Scale Node '+String(index).padStart(4,'0'),{type:'Shadowsocks',delay:index+1}]));
    data={...data,mode:'rule',proxies:{...candidates,GLOBAL:{type:'Selector',all:[main,...Object.keys(candidates)],now:main},[main]:{type:'Selector',all:Object.keys(candidates),now:'Scale Node 0999'},...Object.fromEntries(Array.from({length:58},(_,index)=>['Scale Group '+index,{type:'Selector',all:['Scale Node '+String(index).padStart(4,'0')],now:'Scale Node '+String(index).padStart(4,'0')}]))},providers:{},subs:[]};version++;
    await page.locator('#shell-nav [data-route=proxies]').click();await exactCard(main,'Scale Node 0000').waitFor();assert.equal(await group(main).locator('.proxy-node').count(),32);await group(main).getByRole('button',{name:/显示更多/}).click();assert.equal(await group(main).locator('.proxy-node').count(),64);await group(main).getByRole('searchbox').fill('0999');await exactCard(main,'Scale Node 0999').waitFor();assert.equal(await group(main).locator('.proxy-node').count(),1);await capture('proxies-source-scale-desktop.png');
    await page.setViewportSize({width:320,height:900});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await capture('proxies-source-scale-mobile-320.png');
    await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});const hiddenAt=requests.filter(row=>row.target==='/sniffbox/proxies').length;await page.waitForTimeout(5300);assert.equal(requests.filter(row=>row.target==='/sniffbox/proxies').length,hiddenAt,'hidden pages must stop polling');await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});await page.waitForFunction(()=>!document.querySelector('#proxies-page .proxies-head .layout-actions > .btn:nth-last-child(2)')?.disabled);
    holdTests=true;const batchAt=requests.filter(row=>row.target.endsWith('/delay')||row.target.endsWith('/healthcheck')).length;await page.locator('#proxies-page').getByRole('button',{name:'全部测速',exact:true}).click();for(let i=0;i<100&&heldTests.length<8;i++)await page.waitForTimeout(20);assert.equal(heldTests.length,8);await page.locator('#shell-menu').click();await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();holdTests=false;for(const release of heldTests)release();await page.waitForTimeout(400);assert.equal(requests.filter(row=>row.target.endsWith('/delay')||row.target.endsWith('/healthcheck')).length,batchAt+8,'leaving stops all queued batch tests');
    const policyName='Route Policy',poolNames=['Pool A','Pool B','Pool C','LongNodeGroup'.repeat(10)];
    const smallTiers=(count,mode='rule')=>{
      const names=poolNames.slice(0,count);
      data={mode,proxies:{GLOBAL:{type:'Selector',all:[policyName,...names,alpha],now:policyName},
        [policyName]:{type:'Selector',all:[...names,'DIRECT'],now:names[0]},DIRECT:{type:'Direct'},[alpha]:{type:'Trojan'},
        ...Object.fromEntries(names.map(name=>[name,{type:'Selector',all:[alpha],now:alpha}]))},providers:{},subs:[]};
      version++;
    };
    const jumpWrites=writes().length;
    smallTiers(4);await page.setViewportSize({width:1440,height:950});await page.locator('#shell-nav [data-route=proxies]').click();
    const tierTabs=proxies.getByRole('navigation',{name:'节点组视图'}),jumpBar=proxies.locator('.proxy-jumps');
    const poolOpen=name=>group(name).evaluate(node=>node.open);
    const policyHead=proxies.getByRole('heading',{name:'策略组（1）',exact:true}),nodeHead=count=>proxies.getByRole('heading',{name:`节点组（${count}）`,exact:true});
    await policyHead.waitFor();await nodeHead(4).waitFor();
    assert.equal(await jumpBar.getByRole('button').count(),4);
    assert.ok(await jumpBar.evaluate(node=>node.previousElementSibling?.textContent==='节点组（4）'&&node.previousElementSibling.previousElementSibling.matches('.proxy-policy-grid')&&node.nextElementSibling.matches('.proxy-groups')));
    assert.ok(await policyHead.evaluate(node=>node.nextElementSibling.matches('.proxy-policy-grid')));
    const divider=await nodeHead(4).evaluate(node=>{
      const style=getComputedStyle(node);
      return {borderTopWidth:parseFloat(style.borderTopWidth),borderTopStyle:style.borderTopStyle,paddingTop:parseFloat(style.paddingTop)};
    });
    assert.ok(divider.borderTopWidth===1&&divider.borderTopStyle==='solid'&&divider.paddingTop>0,JSON.stringify(divider));
    assert.equal(await poolOpen(poolNames[0]),false);
    const nodeTab=tierTabs.getByRole('button',{name:'节点组 (4)',exact:true});
    await nodeTab.click();await exactCard(poolNames[0],alpha).waitFor();
    assert.equal(await proxies.locator('.proxy-section-heading:visible').count(),0);
    await group(poolNames[0]).locator(':scope > summary').click();assert.equal(await poolOpen(poolNames[0]),false);
    await jumpBar.getByRole('button',{name:'Pool B (1)',exact:true}).click();await exactCard(poolNames[1],alpha).waitFor();
    assert.equal(await nodeTab.getAttribute('aria-pressed'),'true');assert.equal(await poolOpen(poolNames[0]),false);
    assert.ok(await group(poolNames[1]).evaluate(node=>node.classList.contains('proxy-group-highlight')&&document.activeElement===node.querySelector('summary')));
    await tierTabs.getByRole('button',{name:'策略组 (1)',exact:true}).click();
    assert.equal(await jumpBar.isVisible(),false);assert.equal(await proxies.locator('.proxy-section-heading:visible').count(),0);
    await group(policyName).locator('.proxy-chain-link').click();await nodeHead(4).waitFor();await exactCard(poolNames[0],alpha).waitFor();
    await tierTabs.getByRole('button',{name:'原始顺序',exact:true}).click();assert.equal(await jumpBar.isVisible(),true);
    assert.equal(await proxies.locator('.proxy-section-heading:visible').count(),0);
    await tierTabs.getByRole('button',{name:'分层视图',exact:true}).click();
    for(const width of [1440,375,320]){
      await page.setViewportSize({width,height:900});
      for(const theme of ['light','dark']){
        if(width<761)await page.locator('#shell-menu').click();await setAppearance(page,theme);if(width<761)await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.equal(await jumpBar.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
        if(width<761)assert.ok(await jumpBar.getByRole('button').first().evaluate(node=>node.offsetHeight>=44));
      }
    }
    for(const count of [3,2,1]){
      smallTiers(count);await proxies.getByRole('button',{name:'刷新',exact:true}).click();await nodeHead(count).waitFor();
      assert.equal(await jumpBar.isVisible(),count>=2);
      if(count>=2)assert.equal(await jumpBar.getByRole('button').count(),count);
    }
    smallTiers(2,'global');await proxies.getByRole('button',{name:'刷新',exact:true}).click();await group(policyName).waitFor({state:'detached'});
    assert.equal(await jumpBar.isVisible(),false);assert.equal(await proxies.locator('.proxy-section-heading:visible').count(),0);
    assert.equal(writes().length,jumpWrites,'switching views and jumping do not mutate gateway state');
    assert.ok(notModified>0);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    const report={syntheticOnly:true,sourceWithoutCompatibilityBundle:true,initialReadsOnly:true,selectorSwitchAndDefiniteFailure:true,duplicateSubmitBlocked:true,autoGroupsRequireLock:true,longPressLock:true,smartFixAndRelease:true,groupTestReleasesLock:true,providerEncodedPaths:true,providerUpdateAndHealthcheck:true,scopedOldConnections:true,globalModeOnlyPatch:true,filtersSortingPreferences:true,informationNoticesHiddenAndRestored:true,informationPreferenceSurvivesRemount:true,informationHidingNeverMutates:true,customNameAndKeywordRules:true,customHidingSurvivesReload:true,customRulesRestoredAndCleared:true,customRulesRenderedAsText:true,focusRetainedDuringRefresh:true,detailsAllowlistedTextOnly:true,customUrlAndInvalidProtocol:true,latencyFailureAndBoundedBatch:true,maxConcurrentTests:maxTests,reauthWithoutMutationReplay:true,etagAndReadFailureRecovery:true,notModifiedResponses:notModified,backForwardWithSourceRoutes:true,hiddenPollingPaused:true,disposedPollingAndLateResponse:true,batchQueueStoppedOnDispose:true,tieredHeadingsAndJumps:true,mobileWidths:[375,320],intermediateWidths:[1440,1120,750],scale:{groups:60,candidates:1000,initialMainCards:32,lastCandidateReachable:true},pageErrors:errors};
    await fs.writeFile(path.join(evidence,'proxies-browser-evidence.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
  }finally{releasePending();for(const context of browser.contexts())for(const page of context.pages())await page.unrouteAll({behavior:'ignoreErrors'});await browser.close();console.log('Browser cleanup complete');}
// Held-route cancellation can retain Playwright driver handles after browser cleanup.
// End this standalone fixture only after all assertions and the awaited cleanup finish.
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
