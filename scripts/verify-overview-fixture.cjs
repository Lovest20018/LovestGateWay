const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Maintained overview acceptance. All requests use intercepted synthetic origins. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||path.join(root,'frontend/dist'));
const evidence=path.resolve(process.argv.find(arg=>arg.startsWith('--evidence='))?.slice(11)||path.join(root,'dist/selection-overview-20261105')),origin='http://127.0.0.1:18891';
const fixture={version:'dev-29cbc57'+'0'.repeat(33),clash_version:'v1.19.36',clash_meta:true,mode:'suburl',kernel:'6.1.fixture',
  timestamp:1793880000,uptime:90061,integration:{data:{boot_id:'fixture-boot-1'}},
  memory:{total:8*1024**3,available:5*1024**3,sniffbox_rss:40*1024**2,sniffbox_uptime:600,clash_rss:80*1024**2,clash_uptime:599,cloudflared_rss:20*1024**2,cloudflared_uptime:500},
  cpu:{model:'Fixture CPU 4-core',cores:4,freq_min:800,freq_max:4200,usage:12.5,per_core:[10,15,20,5],freq:2400,freq_per_core:[2200,2400,2600,2400],temp:51.5,temp_sensor:'Fixture sensor',sniffbox:2.5,clash:3.5,cloudflared:1},
  interfaces:[{name:'ens18',ipv4:['192.0.2.10/24'],ipv6:Array.from({length:11},(_,i)=>'2001:db8::'+(10+i)+'/64'),gateway:'192.0.2.1',mac:'00:11:22:33:44:55',model:'Fixture NIC',speed:1000,duplex:'full',link:true},
    {name:'docker0',ipv4:[],ipv6:[],mac:'00:00:00:00:00:00',link:true},{name:'veth-test',gateway:'192.0.2.1',ipv4:[],ipv6:[],link:true},{name:'<img src=x onerror="window.untrustedRan=true">',ipv4:[],ipv6:[],link:false}],
  nft:{scope:'fakeip:7.0.0.0/8+telegram'},dns:{owner:'sniffbox',trusted:{ip:'1.1.1.1',port:53},ex_dns:['9.9.9.9'],system:['192.0.2.1']},acl:{admin_cidr:['192.0.2.0/24'],proxy_cidr:['2001:db8::/32']},
  features:{net_rec:true,dns_burn:false,openport:false,openport_port:1080,udp_enable:true,max_rec:9000,net_cleanday:7},
  route:{block_bittorrent:true,block_quic:false,block_unknown:false},fakeip:{cidr:'7.0.0.0/8',mapped:82,listen:'0.0.0.0:5353'},
  connections:{tcp:12,udp:3,active:15,clients:4,fakeip:10,realip:5},traffic:{downloadTotal:1024**3,uploadTotal:1024**2},
  pool:{idle:8,min:10,max:20,cold_acquires:3,discarded_dead:1,warmed:15,acquires:100}};
(async()=>{
  await fs.mkdir(evidence,{recursive:true});const browser=await launchFixtureBrowser();
  try{
    const context=await browser.newContext({viewport:{width:1440,height:1100},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],requests=[];
    page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token'}]}));localStorage.setItem('debug','1');});
    let access='fakeip',installed=true;
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
    async function shots(name){
      const previous=page.viewportSize();
      await page.locator('.ui-toast').first().waitFor({state:'hidden'});
      for(const theme of ['light','dark']){
        await page.setViewportSize({width:1440,height:1000});
        await setAppearance(page,theme);
        for(const width of [1440,320]){
          await page.setViewportSize({width,height:900});
          await capture(name+'-'+theme+'-'+width+'.png');
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          assert.equal(await page.locator('.overview-setup,.setup-panel').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
        }
      }
      await page.setViewportSize({width:1440,height:1000});await setAppearance(page,'light');
      await page.setViewportSize(previous);
    }
    async function copy(key){
      await page.locator('[data-copy="'+key+'"]').click();
      return page.evaluate(()=>window.copied);
    }
    let expectedSecret='fixture-token',dynamic=0,status=200,boot='fixture-boot-1',reset=false,hold=false,releaseHeld;
    async function capture(name){const viewport=page.viewportSize(),height=await page.evaluate(()=>document.documentElement.scrollHeight);await page.setViewportSize({width:viewport.width,height:Math.max(viewport.height,height)});await page.evaluate(async()=>{scrollTo(0,0);await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path:path.join(evidence,name),fullPage:true,animations:'disabled'});await page.setViewportSize(viewport);}
    const sessions=sessionFixture({proof:()=>expectedSecret});
    await page.route(origin+'/**',async route=>{
      const request=route.request(),target=new URL(request.url()).pathname;requests.push({target,method:request.method()});
      const reply=(data,code=200)=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(data)});
      if(target.startsWith('/sniffbox/')){
        assert.equal(request.method(),'GET','overview cannot mutate the gateway');
        if(!sessions.authorized(request))return reply({error:'LOGIN_REQUIRED'},401);
        if(target==='/sniffbox/info/dynamic'){
          if(hold)await new Promise(resolve=>{releaseHeld=resolve;});
          if(status!==200)return reply({error:'fixture'},status);
          dynamic++;return reply({timestamp:fixture.timestamp+dynamic,uptime:fixture.uptime+dynamic,integration:{data:{boot_id:boot}},
            memory:{available:4*1024**3},cpu:{usage:22.5,per_core:[20,25,30,15]},
            traffic:{downloadTotal:reset?2048:fixture.traffic.downloadTotal+dynamic*1024*80,uploadTotal:reset?1024:fixture.traffic.uploadTotal+dynamic*1024*10},
            connections:fixture.connections,fakeip:{mapped:83},pool:{...fixture.pool,cold_acquires:3+dynamic,acquires:100+dynamic}});
        }
        if(target==='/sniffbox/info')return reply({...fixture,integration:{data:{boot_id:boot}}});
        if(target==='/sniffbox/geo')return reply({version:'2026-11-05.fixture'});
        if(target==='/sniffbox/settings/status')return reply({access_mode:access,mihomo_installed:installed,ipv6_enabled:true,source:{native_ppsub:false}});
        if(target==='/sniffbox/proxies')return reply({proxies:{GLOBAL:{name:'GLOBAL',type:'Selector',now:'Fixture Node',all:['Fixture Node','DIRECT'],history:[]},'Fixture Node':{name:'Fixture Node',type:'Shadowsocks',history:[]},DIRECT:{name:'DIRECT',type:'Direct',history:[]}}});
        return reply({});
      }
      if(target==='/configs')return reply({mode:'global'});
      if(target==='/connections')return reply({connections:[],downloadTotal:0,uploadTotal:0});
      try{return route.fulfill({body:await fs.readFile(path.join(output,target==='/ui/'?'index.html':path.basename(target))),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}catch{return route.fulfill({status:404,body:''});}
    });
    await sessions.install(page);
    await page.goto(origin+'/ui/#/overview');const overview=page.locator('#overview-page');await overview.getByText('Fixture CPU 4-core',{exact:true}).waitFor();
    for(const item of [page.locator('#shell-version-line span').first(),overview.locator('[data-field=version]')]){
      assert.equal(await item.textContent(),'LovestGateWay dev-29cbc57');
      assert.equal(await item.getAttribute('title'),fixture.version);
    }
    assert.equal(await overview.locator('[data-field=access-mode]').innerText(),'LovestDNS 协作');
    assert.match(await overview.locator('[data-field=uptime]').textContent(),/1/);
    const addresses=overview.locator('[data-interfaces] tr').first().locator('td').nth(1);
    assert.equal(await addresses.locator('span').innerText(),'192.0.2.10/24\n2001:db8::10/64\n2001:db8::11/64');
    await addresses.getByRole('button',{name:'+9 个地址'}).click();
    await page.waitForResponse(response=>response.url().includes('/sniffbox/info/dynamic'));
    assert.match(await addresses.innerText(),/2001:db8::20/);
    await addresses.getByRole('button',{name:'收起'}).click();
    assert.equal(await addresses.locator('button').getAttribute('aria-expanded'),'false');
    assert.doesNotMatch(await addresses.innerText(),/2001:db8::20/);
    const heroInsets=await overview.locator('.overview-hero>.glass').evaluateAll(cards=>cards.map(card=>parseFloat(getComputedStyle(card).paddingLeft)));
    assert.ok(heroInsets.length===2&&heroInsets.every(padding=>padding>0),'both overview summary cards have inner spacing');
    assert.equal(requests.filter(row=>/\/(editor|diagnostics|proxies|rules|connections|traffic|distribution|logs|region)\.[a-f0-9]+\.js$/.test(row.target)).length,0,'unvisited routes must not load on the overview');
    assert.equal(await overview.locator('[data-field=mode]').textContent(),'订阅');await page.evaluate(()=>window.documentIdentity='overview-source');
    assert.equal(await overview.locator('.setup-steps').count(),0);
    assert.match(await overview.locator('.overview-setup').innerText(),/已就绪/);
    assert.equal(await overview.locator('[data-field=nft-scope]').innerText(),'7.0.0.0/8 + Telegram');
    assert.equal(await overview.locator('[data-field=dns-owner]').innerText(),'sniffbox');
    assert.equal(requests.some(row=>/\/setup\.[a-f0-9]+\.js$/.test(row.target)),false);
    await shots('ready');
    await overview.locator('.overview-setup').click();
    const guide=page.locator('#setup-page .setup-panel');
    await guide.waitFor();
    assert.equal(await overview.count(),0);
    assert.equal(new URL(page.url()).hash,'#/setup');
    assert.equal(await copy('endpoint'),'192.0.2.10:5353');
    assert.equal(await copy('route'),'目标 7.0.0.0/8 → 下一跳 192.0.2.10');
    assert.equal((await copy('telegram')).split('\n').length,12);
    await guide.locator('[data-resolver]').fill('192.0.2.10:5353');
    assert.equal(await guide.locator('[data-copy-forward]').isDisabled(),true);
    await guide.locator('[data-resolver]').fill('192.0.2.1');
    assert.equal(await copy('command'),'nslookup -type=A www.example.com 192.0.2.1');
    await shots('collab');
    assert.equal(await guide.locator('[data-field=setup-forward]').textContent(),'192.0.2.10:5353');
    assert.equal(await guide.locator('[data-standalone-guide]').isVisible(),false);
    assert.equal(await guide.locator('[data-fakeip-guide]').isVisible(),true);
    assert.equal(await guide.locator('[data-field=setup-route]').textContent(),'目标 7.0.0.0/8 → 下一跳 192.0.2.10');
    await page.getByRole('link',{name:'← 返回概览'}).click();
    await overview.waitFor();
    assert.equal(await guide.count(),0);
    assert.equal(requests.filter(row=>row.target.includes('bundle.')).length,0,'overview must not mount the compatibility runtime');
    assert.equal(await page.locator('#runtime-panel').count(),0);
    await overview.locator('[data-field=memory-total]').getByText('8.0 GB',{exact:true}).waitFor();
    await overview.locator('[data-field=rate-down]').filter({hasText:/KB\/s/}).waitFor();
    assert.equal(await overview.locator('[data-field=memory-total]').innerText(),'8.0 GB','dynamic nested fields must retain static totals');
    assert.equal(await overview.locator('[data-field=cpu-model]').innerText(),'Fixture CPU 4-core');
    assert.equal(await overview.locator('[data-cores]>.overview-core').count(),4);
    assert.equal(await overview.locator('[data-interfaces] tr').count(),3);assert.equal(await overview.locator('.overview-virtual').getAttribute('open'),null);assert.match(await overview.locator('.overview-virtual summary').textContent(),/虚拟接口（1）/);assert.equal(await overview.locator('.overview-virtual tr').count(),1);
    assert.equal(await overview.locator('[data-interfaces] img').count(),0);assert.equal(await page.evaluate(()=>window.untrustedRan),undefined);
    await overview.locator('canvas').first().hover();await overview.locator('.overview-chart-tip').first().waitFor({state:'visible'});
    const liveChart=overview.locator('.overview-chart').first(),canvas=liveChart.locator('canvas'),readout=liveChart.locator('output');
    assert.equal(await overview.locator('canvas').count(),3);
    await canvas.focus();await page.keyboard.press('Home');const first=await readout.textContent();
    await page.keyboard.press('ArrowRight');assert.notEqual(await readout.textContent(),first);
    await page.keyboard.press('ArrowLeft');assert.equal(await readout.textContent(),first);
    await page.setViewportSize({width:375,height:812});
    await canvas.evaluate(node=>{const bounds=node.getBoundingClientRect();node.dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch',clientX:bounds.right-5,clientY:bounds.top+20,bubbles:true}));});
    assert.notEqual(await readout.textContent(),first);await page.setViewportSize({width:1440,height:1100});
    await capture('overview-source-desktop.png');
    status=503;await overview.locator('.overview-status').filter({hasText:'HTTP 503'}).waitFor();
    assert.equal(await overview.locator('[data-field=memory-total]').innerText(),'8.0 GB');status=200;
    await overview.locator('.overview-status').waitFor({state:'hidden'});
    reset=true;boot='fixture-boot-2';await overview.locator('[data-field=traffic-down]').getByText('2.0 KB',{exact:true}).waitFor();
    assert.ok(!/GB\/s/.test(await overview.locator('[data-field=rate-down]').innerText()),'counter reset must not spike rates');
    const password='OverviewFixturePassword8';expectedSecret=require('node:crypto').createHash('sha256').update(password).digest('hex');
    await page.getByRole('button',{name:'重新登录',exact:true}).waitFor();await page.getByRole('button',{name:'重新登录',exact:true}).click();
    await page.locator('#reauth-panel').getByLabel('管理密码',{exact:true}).fill(password);await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();
    await page.locator('#reauth-panel').waitFor({state:'detached'});await overview.locator('.overview-status').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.documentIdentity),'overview-source');
    await setAppearance(page,'dark');
    await capture('overview-source-dark.png');
    await page.locator('#shell-nav [data-route=proxies]').click();
    await page.locator('#proxies-page').getByRole('heading',{name:'代理',exact:true}).waitFor();
    const stoppedAt=dynamic;await page.waitForTimeout(1200);assert.equal(dynamic,stoppedAt,'leaving overview must stop source polling');
    await page.goBack();await page.waitForURL('**/#/overview');await page.locator('#overview-page').waitFor();
    assert.equal(await page.locator('#runtime-panel').isVisible(),false);assert.equal(await page.evaluate(()=>window.documentIdentity),'overview-source');
    await page.waitForFunction(()=>Number(document.querySelector('[data-chart=cpu] .overview-chart')?.dataset.samples)>0);const retainedSamples=Number(await overview.locator('[data-chart=cpu] .overview-chart').getAttribute('data-samples'));
    await page.goForward();await page.waitForURL('**/#/proxies');await page.locator('#proxies-page').getByRole('heading',{name:'代理',exact:true}).waitFor();
    await page.locator('#shell-nav [data-route=overview]').click();await page.locator('#overview-page').waitFor();assert.ok(Number(await overview.locator('[data-chart=cpu] .overview-chart').getAttribute('data-samples'))>=retainedSamples,'returning with the same session retains recent samples');
    for(const width of [390,375,320]){
      await page.setViewportSize({width,height:900});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await capture('overview-source-mobile-'+width+'.png');
      const geometry=await overview.locator('.overview-stat strong[data-field^=rate-]').evaluateAll(nodes=>{
        const labels=['999.9 MB/s','810.0 MB/s','189.9 MB/s'];
        const saved=nodes.map(node=>node.textContent);
        try{
          nodes.forEach((node,i)=>{node.textContent=labels[i];});
          const boxes=nodes.map(node=>{
            const range=document.createRange();
            range.selectNodeContents(node);
            const {left,right,top,bottom}=range.getBoundingClientRect();
            return {left,right,top,bottom};
          });
          return {boxes,overflow:document.documentElement.scrollWidth>innerWidth};
        }finally{nodes.forEach((node,i)=>{node.textContent=saved[i];});}
      });
      assert.equal(geometry.boxes.length,3);
      const nonOverlapping=geometry.boxes.every((a,i)=>a.left>=0&&a.right<=width&&geometry.boxes.slice(i+1).every(b=>{
        const sameRow=Math.abs(a.top-b.top)<Math.min(a.bottom-a.top,b.bottom-b.top);
        return sameRow?a.right<=b.left:a.bottom<=b.top;
      }));
      assert.ok(nonOverlapping,JSON.stringify({width,...geometry}));
      assert.equal(geometry.overflow,false);

    }
    hold=true;for(let i=0;i<100&&!releaseHeld;i++)await page.waitForTimeout(50);assert.equal(typeof releaseHeld,'function');
    await page.locator('#shell-menu').click();await page.locator('#shell-nav [data-route=observe]').click();
    await page.locator('#overview-page').waitFor({state:'detached'});hold=false;releaseHeld();await page.waitForTimeout(100);assert.equal(await page.locator('#overview-page').count(),0);assert.deepEqual(errors,[]);
    delete fixture.cpu.cloudflared;delete fixture.memory.cloudflared_rss;expectedSecret='fixture-token';sessions.reset();await page.goto(origin+'/ui/?without-cloudflared#/overview');await page.locator('#overview-page [data-field=cpu-model]').getByText('Fixture CPU 4-core',{exact:true}).waitFor();assert.equal(await page.locator('#overview-page canvas[aria-label*=Cloudflared]').count(),0);assert.doesNotMatch(await page.locator('[data-cpu-legend]').textContent(),/Cloudflared/);
    for(const scenario of ['standalone','unready','legacy']){
      access=scenario==='legacy'?'legacy':'standalone';
      installed=scenario!=='legacy';
      fixture.mode=scenario==='standalone'?'suburl':'free';
      fixture.ppsub=scenario==='standalone';
      fixture.clash_version=installed?'v1.19.36':'';
      fixture.dns.owner=scenario==='standalone'?'mihomo':'disabled';
      fixture.nft.scope='full';
      sessions.reset();await page.goto(origin+'/ui/?'+scenario+(scenario==='legacy'?'#/setup':'#/overview'));
      if(scenario!=='legacy'){
        const entry=overview.locator('.overview-setup');
        await entry.filter({hasText:'独立网关'}).waitFor();
        if(scenario==='unready'){
          assert.match(await entry.innerText(),/继续初始化/);
          await shots('progress');
        }else assert.equal(await overview.locator('[data-field=dns-owner]').innerText(),'Mihomo');
        await entry.click();
      }
      const summary=guide.locator('.setup-summary');
      await summary.filter({hasText:access==='legacy'?'旧版未初始化':'独立网关'}).waitFor();
      assert.equal(await guide.locator('.setup-steps li').count(),4);
      if(scenario==='standalone'){
        assert.equal(await guide.locator('[data-standalone-guide] article').count(),3);
        assert.match(await guide.locator('[data-standalone-guide]').innerText(),/改回 53/);
        assert.equal(await copy('lan'),'192.0.2.10');
      }else{
        assert.match(await summary.innerText(),scenario==='legacy'?/0 \/ 4/:/2 \/ 4/);
        assert.equal(await guide.locator('[data-state=current] a').getAttribute('href'),scenario==='legacy'?'#/settings?tab=network':'#/subscriptions?tab=source');
      }
      assert.equal(await guide.locator('[data-fakeip-guide]').isVisible(),false);
      assert.equal(await guide.locator('[data-standalone-guide]').isVisible(),access==='standalone');
      await shots(scenario);
    }
    assert.deepEqual(errors,[]);
    const report={separateSetupPage:true,clipboard:true,loopGuard:true,ipv6Routes:true,telegramScope:true,accessModes:true,syntheticOnly:true,sourceOverviewWithoutRuntimeBundle:true,readOnlyRequests:true,nestedStaticFieldsRetained:true,trafficSamples:true,counterAndBootReset:true,apiFailureRecovery:true,reauthWithoutReload:true,untrustedTextOnly:true,chartHover:true,chartKeyboardAndTouch:true,theme:true,mobileWidths:[390,375,320],longRatesWithoutOverlap:true,backForward:true,pollingDisposed:true,lateResponseIgnored:true,pageErrors:errors};
    await fs.writeFile(path.join(evidence,'overview-browser-evidence.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));await context.close();
  }finally{await browser.close();}
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
