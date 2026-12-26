const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Five maintained pages against a loopback fixture; no external API is contacted. */
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||'dist/runtime-five-source-20261106/source-ui'),evidence=path.resolve(process.argv[3]||'dist/runtime-five-source-20261106'),baseline=process.argv.includes('--baseline');
const routes=['connections','traffic','distribution','logs','region'];
const remarksPath='/sniffbox/client-remarks',clientIp='192.0.2.10',duplicateIp='192.0.2.11',v6='2001:db8::2',offlineIp='2001:db8::feed';
const tv='客厅电视',updatedTv='客厅影音',v6Remark='IPv6 设备';
const macIp='192.0.2.14',newV6='2001:db8::314',binding={interface:'lan0',mac:'02:00:00:ff:03:14'};
(async()=>{
 await fs.mkdir(evidence,{recursive:true});const requests=[],streams=new Map(),sockets=new Set(),errors=[],checks=[];let expected='fixture-token',deny=false,probeDelay=5,probeActive=0,probeMax=0,screenAvailable=true,probe429=0;
 const sessions=sessionFixture({proof:()=>expected,expired:()=>deny});
 const devices={1:{ips:[clientIp],remark:tv},2:{ips:[duplicateIp],remark:tv},3:{ips:[v6],remark:v6Remark}},remarkWrites=[];
 const remarks=()=>Object.fromEntries(Object.values(devices).flatMap(device=>device.ips.map(ip=>[ip,device.remark])));
 let lastDeviceId=3,neighborFresh=false;
 let connections=Array.from({length:250},(_,i)=>({id:'connection-'+i,metadata:{host:'host-'+i+'.example.com',sourceIP:'192.0.2.'+(i%20+1),destinationPort:443,sourcePort:1200+i,network:'tcp',type:'TUN'},download:1024+i,upload:100,start:new Date(Date.now()-60000).toISOString(),chains:['Fixture Main','Fixture Node'],rule:'DomainSuffix',rulePayload:'example.com'}));
 let traffic=Array.from({length:250},(_,i)=>({client:'192.0.2.'+(i%20+1),domain:'host-'+i+'.example.com',down:1024+i,up:100,conns:2,ts:Date.now()-60000,last_seen:Date.now(),dport:[443],head:'Fixture Head',sniff:i%2?['tls']:['Video'],transport:'tcp',inbound:['TUN']}));
 for(const row of traffic)if(row.client===clientIp){row.ts-=60000;row.conns+=1;}
 connections[29].metadata.sourceIP=v6;
 Object.assign(traffic[29],{client:v6,domain:traffic[9].domain});
 let nodes=[{node:'Fixture Node',up:1024,down:2048,total:3072},{node:'DIRECT',up:512,down:100,total:612}];
 const trafficView=(range,rows)=>{
   const now=Date.now(),limited=range==='5m';
   const selected=limited?[{...rows[0],domain:'delta.example.org',up:0,down:1024,conns:0,ts:now-2000,last_seen:now}]:rows;
   const other={up:0,down:limited?512:0,conns:0};
   const totals=selected.reduce((acc,row)=>({up:acc.up+row.up,down:acc.down+row.down,conns:acc.conns+row.conns}),other);
   return {range,from:now-300000,to:now,rows:selected,limited,totals,other};
 };
 const send=(response,data,status=200,headers={})=>{response.writeHead(status,{'Content-Type':'application/json',...headers});response.end(JSON.stringify(data));};
 const event=(response,value)=>response.write((value?.seq?'id: '+value.seq+'\n':'')+String(typeof value==='string'?value:JSON.stringify(value)).split('\n').map(line=>'data: '+line).join('\n')+'\n\n');
 const broadcast=(name,value)=>{for(const response of streams.get(name)||[])if(!response.writableEnded)event(response,value);};
 const logPath='/sniffbox/logs/sse',logEpoch=1793890000000,logHistory=[],logCursors=[];
 let logSequence=0;
 const publishLog=value=>{
  const row={ts:Date.now(),source:'clash',level:'info',...value,seq:++logSequence};
  logHistory.push(row);
  broadcast(logPath,row);
  return row;
 };
 publishLog({msg:'\x1b[31mFixture core <img src=x onerror=alert(1)>\x1b[0m'});
 const server=http.createServer(async(request,response)=>{try{
  const url=new URL(request.url,'http://localhost'),target=url.pathname,method=request.method;
  if(target.startsWith('/ui/')){try{const filename=path.join(output,target==='/ui/'?'index.html':path.basename(target)),body=await fs.readFile(filename);response.writeHead(200,{'Content-Type':target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':target.endsWith('.woff2')?'font/woff2':'text/html'});response.end(body);}catch{response.writeHead(404);response.end();}return;}
  if(target.startsWith('/sniffbox/auth/')){let raw='';for await(const chunk of request)raw+=chunk;const reply=sessions.handle(request,raw?JSON.parse(raw):undefined);return send(response,reply.data,reply.status,reply.headers);}
  requests.push({target,method,authorized:sessions.authorized(request),at:Date.now()});
  if(!sessions.authorized(request))return send(response,{error:'LOGIN_REQUIRED'},401);
  if(target===remarksPath){
   const headers={'Cache-Control':'no-store'};
   if(method==='GET'){
    if(url.searchParams.get('view')==='neighbor'){
     const ip=url.searchParams.get('ip'),device_id=Object.keys(devices).find(id=>devices[id].macs?.length);
     const suggestion=[macIp,newV6].includes(ip)?{binding,confirmable:neighborFresh,locally_administered:true,device_id:device_id?Number(device_id):null,conflict:false}:null;
     return send(response,{available:true,suggestion},200,headers);
    }
    if(url.searchParams.get('view')==='activity')return send(response,{activity:{1:{bytes:65536,last_seen:Date.now()}}},200,headers);
    const owner=Object.keys(devices).find(id=>devices[id].macs?.length);
    const live=owner&&neighborFresh?{[newV6]:Number(owner),[macIp]:Number(owner)}:{};
    return send(response,{remarks:remarks(),...(url.searchParams.get('view')==='devices'?{devices,live}:{})},200,headers);
   }
   if(method!=='POST')return send(response,{},405,{Allow:'GET, POST'});
   if(request.headers.origin!=='http://'+request.headers.host)return send(response,{error:'ORIGIN_REJECTED'},403,headers);
   let raw='';for await(const chunk of request)raw+=chunk;
   const body=JSON.parse(raw),{device_id,ips,remark,transfer_from,mac}=body;
   assert.deepEqual(Object.keys(body).sort(),['device_id','ips',...(mac?['mac']:[]),'remark',...(transfer_from?['transfer_from']:[])]);
   assert.ok(ips.every(ip=>[clientIp,duplicateIp,v6,offlineIp,macIp,newV6].includes(ip)),'the frontend submits canonical IPs');
   if(device_id!==null&&!devices[device_id])return send(response,{error:'DEVICE_NOT_FOUND'},400,headers);
   const id=device_id??++lastDeviceId;
   for(const address of ips){
    const owner=Object.keys(devices).find(other=>Number(other)!==id&&devices[other].ips.includes(address));
    if(owner&&transfer_from?.[address]!==Number(owner))return send(response,{error:'IP_ALREADY_ASSIGNED'},409,headers);
   }
   for(const other of Object.keys(devices).filter(other=>Number(other)!==id)){
    devices[other].ips=devices[other].ips.filter(ip=>!ips.includes(ip));
    if(!devices[other].ips.length&&!devices[other].macs?.length)delete devices[other];
   }
   remarkWrites.push(body);
   if(remark){
    let macs=devices[id]?.macs??[];
    if(mac?.action==='confirm'){
     assert.deepEqual(mac.binding,binding);
     assert.ok([macIp,newV6].includes(mac.ip)&&neighborFresh);
     macs=[binding];
    }
    if(mac?.action==='remove')macs=[];
    devices[id]={ips,remark,...(macs.length?{macs}:{})};
   }else delete devices[id];
   return send(response,{device_id:id,devices,remarks:remarks()},200,headers);
  }
  if(target==='/sniffbox/info'||target==='/sniffbox/info/dynamic')return send(response,{mode:server.fixtureMode||'yaml',version:'fixture',clash_version:'fixture',features:{net_rec:server.recording!==false},traffic:{downloadTotal:4096,uploadTotal:2048}});
  if(target==='/connections'){if(method==='DELETE')connections=[];return send(response,{connections,downloadTotal:4096,uploadTotal:2048});}
  if(target.startsWith('/connections/')){connections=connections.filter(row=>row.id!==decodeURIComponent(target.slice(13)));response.writeHead(204);return response.end();}
  if(target==='/sniffbox/traffic/total')return send(response,{downloadTotal:traffic.reduce((sum,row)=>sum+row.down,0),uploadTotal:traffic.reduce((sum,row)=>sum+row.up,0)});
  if(target==='/sniffbox/traffic/clear'){traffic=[];return send(response,{cleared:true});}
  if(target==='/sniffbox/nodes')return send(response,{since:1793890000000,nodes});
  if(target==='/sniffbox/nodes/clear'){nodes=[];return send(response,{cleared:true});}
  if(target==='/sniffbox/screen'){response.writeHead(200,{'Content-Type':'text/plain',...(!screenAvailable?{'X-Screen-Status':'unavailable'}:{})});return response.end('Fixture terminal\n\x1b[32mGreen terminal\x1b[0m');}
  if(target.endsWith('/sse')){
   response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
   response.write(': fixture\n\n');
   if(!streams.has(target))streams.set(target,new Set());
   streams.get(target).add(response);response.on('close',()=>streams.get(target).delete(response));
   if(target==='/sniffbox/traffic/view/sse')event(response,trafficView(url.searchParams.get('range'),traffic));
   if(target===logPath){
    const epoch=url.searchParams.get('epoch'),after=Number(url.searchParams.get('since')||0);
    logCursors.push({epoch,after});
    event(response,{hello:true,epoch:logEpoch,after,gap:epoch===String(logEpoch)&&after<(logHistory[0]?.seq||1)-1});
    for(const row of logHistory)if(row.seq>after)event(response,row);
   }
   if(target==='/sniffbox/screen/sse')event(response,'Fixture live terminal');
   return;
  }
  if(target==='/sniffbox/probe'){
   let raw='';for await(const chunk of request)raw+=chunk;const body=JSON.parse(raw);if(probe429>0){probe429--;return send(response,{},429);}probeActive++;probeMax=Math.max(probeMax,probeActive);let released=false;const release=()=>{if(!released){released=true;probeActive--;}};response.on('close',release);
   setTimeout(()=>{
    release();if(response.destroyed)return;
    const enriched=/ipinfo\.io\/widget\/demo|api\.ipapi\.is/.test(body.url||'');
    const sample=body.udp?'ip=2001:db8::53\nloc=US\nudp=1':body.url.includes('cdn-cgi/trace')?'ip=192.0.2.3\nloc=US':enriched?' {"ip":"2001:db8::53","peer":"192.0.2.3"}':'{}';
    send(response,{ok:true,status:200,body:sample,ms:5,setCookie:[]});
   },probeDelay);return;
  }
  if(target==='/configs')return send(response,{mode:'rule'});if(target==='/rules')return send(response,{rules:[]});if(target==='/providers/rules')return send(response,{providers:{}});return send(response,{});
 }catch(error){if(!response.destroyed)send(response,{error:error.message},500);}});
 server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const heartbeat=setInterval(()=>{for(const set of streams.values())for(const response of set)response.write(': heartbeat\n\n');},5000);
 let browser;try{
  browser=await launchFixtureBrowser({...(process.platform==='win32'?{args:['--disable-gpu']}:{})});const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce',acceptDownloads:true}),page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  await page.addInitScript(()=>{if(!localStorage.getItem('PaoPaoGateWay'))localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token'}]}));localStorage.setItem('conns_cols',JSON.stringify({future:true}));localStorage.setItem('traffic_cols',JSON.stringify({future:true}));});
  const writes=()=>requests.filter(row=>row.method!=='GET'),probes=()=>requests.filter(row=>row.target==='/sniffbox/probe');
  async function go(key){
    if(baseline||!page.url().startsWith(origin))await page.goto(origin+'/ui/#/'+key);
    else if(['connections','traffic','distribution','region'].includes(key)){
      if(!await page.locator('#shell-section-tabs a[href="#/observe?tab='+key+'"]').isVisible()){
        if(await page.locator('#shell-menu').isVisible())await page.locator('#shell-menu').click();
        await page.locator('#shell-nav [data-route=observe]').click();
      }
      await page.locator('#shell-section-tabs a[href="#/observe?tab='+key+'"]').click();
    }else if(key==='logs'){
      if(!await page.locator('#shell-section-tabs a[href="#/diagnostics?tab=logs"]').isVisible()){
        if(await page.locator('#shell-menu').isVisible())await page.locator('#shell-menu').click();
        await page.locator('#shell-nav [data-route=diagnostics]').click();
      }
      await page.locator('#shell-section-tabs a[href="#/diagnostics?tab=logs"]').click();
    }else{
      if(await page.locator('#shell-menu').isVisible())await page.locator('#shell-menu').click();
      await page.locator('#shell-nav [data-route='+key+']').click();
    }
    await page.locator(baseline?'#runtime-panel h1':'#'+key+'-page h1').first().waitFor();
  }
  async function hidden(value){await page.evaluate(value=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>value});document.dispatchEvent(new Event('visibilitychange'));},value);await page.waitForTimeout(150);}
  async function capture(key,suffix){await page.screenshot({path:path.join(evidence,key+'-'+suffix+'.png'),timeout:45000});}
  const manager=page.locator('dialog.client-remarks-dialog').filter({has:page.locator('.client-remarks-list')}),editor=page.getByRole('dialog',{name:'编辑设备备注',exact:true});
  const manage=scope=>scope.getByRole('button',{name:'设备管理',exact:true}).click();
  const closeManager=()=>manager.getByRole('button',{name:'关闭',exact:true}).click();
  const createRemark=()=>manager.getByRole('button',{name:'新增备注',exact:true}).click();
  const cancelRemark=()=>manager.getByRole('button',{name:'取消',exact:true}).click();
  const expandOptions=dialog=>dialog.locator('details>summary').click();
  const filterChoices=control=>control.evaluate(input=>Object.fromEntries([...input.list.options].map(option=>[option.value,option.label])));
  if(baseline){for(const key of routes){await go(key);await page.waitForTimeout(300);await capture(key,'baseline-desktop');await page.setViewportSize({width:320,height:900});await capture(key,'baseline-mobile-320');await page.setViewportSize({width:1440,height:1000});}console.log('Saved five-page unchanged baseline');return;}
  await go('connections');const conn=page.locator('#connections-page');await page.waitForFunction(()=>document.querySelector('#connections-page tbody tr')?.textContent.includes('host-'));assert.equal(await conn.locator('tbody tr').count(),100);assert.equal(writes().length,0);
  async function checkSticky(scope,column){
    const wrap=scope.locator('.monitor-table-wrap');
    await page.setViewportSize({width:320,height:800});
    await wrap.evaluate(node=>{node.scrollLeft=0;node.scrollTop=0;});
    const verify=()=>wrap.evaluate((node,column)=>{
      const rect=node.getBoundingClientRect(),right=rect.left+node.clientLeft+node.clientWidth;
      const visible=selector=>{
        const cell=node.querySelector(selector+'[data-column='+column+']'),box=cell.getBoundingClientRect();
        return getComputedStyle(cell).position==='sticky'&&box.width>0&&Math.abs(box.right-right)<2;
      };
      return node.scrollWidth>node.clientWidth&&visible('thead th')&&visible('tbody td')&&document.documentElement.scrollWidth<=innerWidth;
    },column);
    assert.ok(await verify(),column+' visible before horizontal scroll');
    await wrap.evaluate(node=>{node.scrollLeft=(node.scrollWidth-node.clientWidth)/2;});
    assert.ok(await verify(),column+' visible during horizontal scroll');
    await wrap.evaluate(node=>{node.scrollLeft=0;});
    await page.setViewportSize({width:1440,height:1000});
  }
  await checkSticky(conn,'actions');
  await conn.getByLabel('搜索连接',{exact:true}).fill('host-249.');assert.equal(await conn.locator('tbody tr').count(),1);await page.waitForTimeout(1200);assert.equal(await conn.getByLabel('搜索连接',{exact:true}).inputValue(),'host-249.');await conn.getByLabel('搜索连接',{exact:true}).fill('');
  connections=connections.slice(1);await page.waitForTimeout(1100);
  const activeTab=conn.getByRole('tab',{name:/活动（/}),closedTab=conn.getByRole('tab',{name:/已关闭（/});
  await activeTab.press('ArrowRight');await conn.getByText('host-0.example.com:443',{exact:true}).first().waitFor();
  assert.equal(await closedTab.getAttribute('aria-selected'),'true');assert.equal(await conn.getByRole('tabpanel',{name:/已关闭（/}).locator('tbody [aria-label^="关闭连接 "]').count(),0);
  assert.equal(await conn.locator('tbody td[data-column=actions]').first().textContent(),'已关闭');
  await closedTab.press('ArrowLeft');assert.equal(await activeTab.getAttribute('aria-selected'),'true');
  await conn.getByText('列设置',{exact:true}).click();await conn.getByLabel('入站',{exact:true}).check();assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('conns_cols')).future),true);
  for(const [theme,background,tick] of [
    ['dark','rgb(96, 165, 250)','rgb(9, 13, 22)'],
    ['light','rgb(29, 78, 216)','rgb(255, 255, 255)'],
  ]){
    await setAppearance(page,theme);
    const checked=conn.locator('.monitor-columns input[type=checkbox]:checked').first();
    assert.ok(await checked.isVisible());
    const appearance=await checked.evaluate(input=>{
      const style=getComputedStyle(input),mark=getComputedStyle(input,'::after');
      return [style.backgroundColor,style.width,style.height,style.padding,mark.borderRightColor,mark.borderRightWidth,mark.content];
    });
    assert.deepEqual(appearance,[background,'17px','17px','0px',tick,'2px','""'],theme+' checked column control');
  }
  checks.push('column checkboxes: square checked control and contrasting checkmark in both themes');
  await conn.getByRole('button',{name:'关闭全部',exact:true}).click();await conn.getByRole('button',{name:'取消',exact:true}).click();assert.equal(writes().length,0);await conn.getByRole('button',{name:'关闭连接 connection-1',exact:true}).click();await page.waitForTimeout(250);assert.equal(writes().at(-1).target,'/connections/connection-1');checks.push('connections: bounded rows, filters, history, preferences, explicit close, cancelled close-all');
  const beforeIdle=connections;connections=null;await conn.getByRole('tab',{name:'活动（0）',exact:true}).waitFor();assert.equal(await conn.getByText('连接状态响应无效，请稍后重试。',{exact:true}).count(),0);connections=beforeIdle;checks.push('connections: native null idle list, keyboard tabs and closed rows with plain status');
  await hidden(true);const reads=requests.filter(row=>row.target==='/connections').length;await page.waitForTimeout(1200);assert.equal(requests.filter(row=>row.target==='/connections').length,reads);await hidden(false);
  const connSearch=conn.getByLabel('搜索连接',{exact:true}),sourceFilter=conn.getByLabel('筛选 来源',{exact:true});
  const tvCell=conn.locator('tbody tr').filter({hasText:'host-249.example.com'}).locator('[data-column=source]');
  await connSearch.fill('host-249.');await tvCell.getByRole('button',{name:tv,exact:true}).waitFor();
  assert.equal(await tvCell.getAttribute('title'),`${tv} · ${clientIp}:1449`);
  assert.ok(requests.some(row=>row.target===remarksPath&&row.method==='GET'&&row.authorized));
  assert.equal((await filterChoices(sourceFilter))[clientIp],`${tv} (${clientIp})`);
  assert.equal((await filterChoices(sourceFilter))[duplicateIp],`${tv} (${duplicateIp})`);
  for(const query of [tv,clientIp]){await connSearch.fill(query);await tvCell.waitFor();}
  await conn.getByRole('button',{name:'列筛选',exact:true}).click();
  await connSearch.fill(tv);await sourceFilter.fill(clientIp);
  assert.ok((await conn.locator('tbody td[data-column=source]').evaluateAll(cells=>cells.map(cell=>cell.title))).every(title=>title.startsWith(`${tv} · ${clientIp}:`)));
  await sourceFilter.fill('');await connSearch.fill('host-249.');
  await tvCell.getByRole('button',{name:`编辑设备备注 ${clientIp}`,exact:true}).click();
  assert.ok(await editor.getByLabel('备注',{exact:true}).evaluate(node=>node===document.activeElement));
  assert.equal(await editor.getByLabel('来源 IP',{exact:true}).isVisible(),false);
  await editor.getByText('当前来源 · '+clientIp,{exact:true}).waitFor();
  await capture('connections','remark-editor-desktop');
  assert.equal(await editor.getByLabel('备注',{exact:true}).inputValue(),tv);assert.equal(await editor.getByLabel('备注',{exact:true}).getAttribute('maxlength'),'64');
  await editor.getByLabel('备注',{exact:true}).fill(updatedTv);
  await expandOptions(editor);
  await editor.getByLabel('来源 IP',{exact:true}).fill('[2001:DB8::2]');await editor.getByRole('button',{name:'添加地址',exact:true}).click();
  await editor.getByRole('button',{name:`移除 ${v6}`,exact:true}).waitFor();
  await editor.getByRole('button',{name:'保存',exact:true}).click();assert.equal(remarkWrites.length,0);
  assert.match(await editor.getByRole('status').textContent(),new RegExp(v6Remark));
  await editor.getByRole('button',{name:'确认转移并保存',exact:true}).click();
  await tvCell.getByRole('button',{name:updatedTv,exact:true}).waitFor();
  assert.deepEqual(remarkWrites.at(-1),{device_id:1,ips:[clientIp,v6],remark:updatedTv,transfer_from:{[v6]:3}});
  await connSearch.fill(v6);
  const v6Cell=conn.locator('tbody td[data-column=source]');
  assert.equal(await v6Cell.locator('.monitor-cell-button').textContent(),updatedTv);assert.equal(await v6Cell.locator('.monitor-source-endpoint').textContent(),`[${v6}]:1229`);assert.equal(await v6Cell.getAttribute('title'),`${updatedTv} · [${v6}]:1229`);
  const editV6=v6Cell.getByRole('button',{name:`编辑设备备注 ${v6}`,exact:true});
  await editV6.click();await expandOptions(editor);await editor.getByRole('button',{name:'移除当前地址（'+v6+'）',exact:true}).click();
  const beforeRemoval=remarkWrites.length;
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(remarkWrites.length,beforeRemoval);
  await editV6.click();await expandOptions(editor);await editor.getByRole('button',{name:'移除当前地址（'+v6+'）',exact:true}).click();
  await editor.getByRole('button',{name:'确认移除地址',exact:true}).click();
  await v6Cell.getByRole('button',{name:`[${v6}]:1229`,exact:true}).waitFor();
  assert.deepEqual(remarkWrites.at(-1),{device_id:1,ips:[clientIp],remark:updatedTv});
  await editV6.click();await expandOptions(editor);const inlineDevice=editor.getByLabel('关联已有设备',{exact:true});await inlineDevice.selectOption('1');
  assert.equal(await editor.getByLabel('备注',{exact:true}).inputValue(),updatedTv);
  assert.deepEqual(await editor.locator('.client-remark-addresses code').allTextContents(),[clientIp,v6]);
  await inlineDevice.selectOption('');
  assert.deepEqual(await editor.locator('.client-remark-addresses code').allTextContents(),[v6]);
  const beforeMerge=remarkWrites.length;
  await editor.getByLabel('备注',{exact:true}).fill(` ${updatedTv} `);
  await editor.getByRole('button',{name:'保存',exact:true}).click();
  await editor.getByText('已有同名设备，请选择如何保存。',{exact:true}).waitFor();
  assert.equal(remarkWrites.length,beforeMerge);
  assert.equal(await editor.locator('.client-remark-match-ips').textContent(),`${updatedTv} · ${clientIp}`);
  await editor.getByRole('button',{name:'合并到已有设备',exact:true}).click();
  await v6Cell.getByRole('button',{name:updatedTv,exact:true}).waitFor();
  assert.equal(remarkWrites.at(-1).device_id,1);assert.deepEqual([...remarkWrites.at(-1).ips].sort(),[clientIp,v6]);
  await manage(conn);const managerIp=manager.getByLabel('来源 IP',{exact:true}),managerRemark=manager.getByLabel('备注',{exact:true}),managerSave=manager.getByRole('button',{name:'保存',exact:true});
  const managerDevice=manager.getByLabel('关联已有设备',{exact:true}),managerAddresses=manager.locator('.client-remark-addresses code');
  assert.equal(await managerRemark.isVisible(),false);
  await capture('connections','remarks-list-desktop');
  const savedCount=remarkWrites.length;
  await manager.locator('.client-remarks-list li').filter({hasText:clientIp}).getByRole('button',{name:/^编辑 /}).click();
  assert.deepEqual(await managerAddresses.allTextContents(),[clientIp,v6]);
  assert.ok(await managerIp.evaluate(input=>[...input.list.options].some(option=>option.value==='192.0.2.10')));
  await cancelRemark();await createRemark();await expandOptions(manager);
  await managerDevice.selectOption('2');assert.deepEqual(await managerAddresses.allTextContents(),[duplicateIp]);
  assert.equal(await managerRemark.inputValue(),tv);
  await managerDevice.selectOption('');assert.deepEqual(await managerAddresses.allTextContents(),[]);
  assert.equal(await managerIp.inputValue(),'');assert.equal(await managerRemark.inputValue(),'');
  await managerIp.fill('example.test');await managerRemark.fill('无效');await managerSave.click();
  await manager.getByText('请输入有效的 IPv4 或 IPv6 地址。',{exact:true}).waitFor();assert.equal(remarkWrites.length,savedCount);
  await managerIp.fill('[2001:DB8::FEED]');await managerRemark.fill(updatedTv);await managerSave.click();
  await manager.getByText('已有同名设备，请选择如何保存。',{exact:true}).waitFor();assert.equal(remarkWrites.length,savedCount);
  await manager.getByRole('button',{name:'仍新建独立设备',exact:true}).click();
  const offlineEntry=manager.locator('.client-remarks-list li').filter({hasText:offlineIp});
  await offlineEntry.getByText(updatedTv,{exact:true}).waitFor();
  assert.deepEqual(remarkWrites.at(-1),{device_id:null,ips:[offlineIp],remark:updatedTv});
  const beforeConflict=remarkWrites.length;
  await createRemark();
  await managerIp.fill(duplicateIp);await managerRemark.fill(updatedTv);await managerSave.click();
  const matchChoice=manager.getByLabel('同名设备',{exact:true});
  await matchChoice.waitFor();assert.deepEqual(await matchChoice.locator('option').allTextContents(),[`${updatedTv}（${clientIp}、${v6}）`,`${updatedTv}（${offlineIp}）`]);
  await matchChoice.selectOption('4');assert.equal(await manager.locator('.client-remark-match-ips').textContent(),`${updatedTv} · ${offlineIp}`);
  await manager.getByRole('button',{name:'合并到已有设备',exact:true}).click();
  await manager.getByRole('button',{name:'确认转移并保存',exact:true}).waitFor();
  assert.ok((await manager.getByRole('status').textContent()).includes(`${duplicateIp} · ${tv}`));assert.equal(remarkWrites.length,beforeConflict);
  await cancelRemark();await closeManager();await manage(conn);
  await offlineEntry.getByRole('button',{name:/^编辑 /}).click();await managerRemark.fill('离线 <img src=x onerror=alert(1)>');await managerSave.click();
  await offlineEntry.getByText('离线 <img src=x onerror=alert(1)>',{exact:true}).waitFor();assert.equal(await manager.locator('img').count(),0);
  await offlineEntry.getByRole('button',{name:/^编辑 /}).click();await managerRemark.fill('离线设备');await managerSave.click();
  await offlineEntry.getByText('离线设备',{exact:true}).waitFor();
  await offlineEntry.getByRole('button',{name:/^编辑 /}).click();await expandOptions(manager);
  await manager.getByRole('button',{name:'删除设备备注',exact:true}).click();
  await manager.getByRole('button',{name:'确认删除备注',exact:true}).click();await offlineEntry.waitFor({state:'detached'});
  assert.deepEqual(remarkWrites.at(-1),{device_id:4,ips:[],remark:null});await closeManager();
  await connSearch.fill('host-10.');
  const duplicateCell=conn.locator('tbody td[data-column=source]').first();
  await duplicateCell.getByRole('button',{name:`编辑设备备注 ${duplicateIp}`,exact:true}).click();
  await expandOptions(editor);
  await editor.getByRole('button',{name:'清除备注',exact:true}).click();await editor.getByRole('button',{name:'确认删除备注',exact:true}).click();
  await duplicateCell.getByRole('button',{name:`${duplicateIp}:1210`,exact:true}).waitFor();
  assert.deepEqual(remarkWrites.at(-1),{device_id:2,ips:[],remark:null});await connSearch.fill('');
  checks.push('device remarks: authenticated GET and POST, canonical IPv4/IPv6 linkage, explicit duplicate-name decisions and transfer, clean device selection, live labels, search, offline manager CRUD');

  await connSearch.fill('host-13.');
  const observedCell=conn.locator('tbody td[data-column=source]');
  await observedCell.getByRole('button',{name:'编辑设备备注 '+macIp,exact:true}).click();
  await expandOptions(editor);
  const macConfirm=editor.getByRole('checkbox',{name:'确认此 MAC，自动识别新地址',exact:true});
  await editor.getByText(/邻居缓存未近期确认/).waitFor();
  assert.equal(await macConfirm.isVisible(),false);
  neighborFresh=true;
  await editor.getByRole('button',{name:'查找来源 MAC',exact:true}).click();
  await macConfirm.waitFor();
  await page.setViewportSize({width:375,height:900});
  assert.ok(await editor.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  const beforeMac=remarkWrites.length;
  await editor.getByLabel('备注',{exact:true}).fill('测试手机');await macConfirm.check();
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(remarkWrites.length,beforeMac);
  await observedCell.getByRole('button',{name:'编辑设备备注 '+macIp,exact:true}).click();
  await editor.getByLabel('备注',{exact:true}).fill('测试手机');await macConfirm.check();
  await capture('connections','phone-editor-mobile');
  await editor.getByRole('button',{name:'保存',exact:true}).click();
  await observedCell.getByRole('button',{name:'测试手机',exact:true}).waitFor();
  assert.equal(remarkWrites.length,beforeMac+1);
  assert.deepEqual(remarkWrites.at(-1),{device_id:null,ips:[macIp],remark:'测试手机',mac:{action:'confirm',ip:macIp,binding}});
  const macDevice=lastDeviceId;
  const originalConnections=connections;
  connections=[...connections,{...connections[0],id:'connection-rotated-ip',metadata:{...connections[0].metadata,host:'rotated.example.com',sourceIP:newV6}}];
  await connSearch.fill('rotated.example.com');
  await manage(conn);
  const phone=manager.locator('.client-remarks-list li').filter({hasText:'测试手机'});
  await phone.getByText(newV6,{exact:true}).waitFor();
  await manager.getByLabel('搜索设备').fill(binding.mac);
  assert.equal(await manager.locator('li').count(),1);
  await manager.getByLabel('搜索设备').fill('');
  await capture('connections','device-manager-mobile');
  await page.setViewportSize({width:1440,height:900});
  await capture('connections','device-manager-desktop');
  await page.setViewportSize({width:375,height:900});
  await closeManager();
  await conn.locator('tbody td[data-column=source]').getByRole('button',{name:'测试手机',exact:true}).waitFor();
  assert.deepEqual(devices[macDevice].ips,[macIp]);
  await conn.getByRole('button',{name:'编辑设备备注 '+newV6,exact:true}).click();
  await editor.getByText(/已按 MAC 识别/).waitFor();
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  await manage(conn);
  await phone.getByRole('button',{name:/^编辑 /}).click();await expandOptions(manager);
  await manager.getByRole('button',{name:'解绑 MAC '+binding.mac,exact:true}).click();
  await cancelRemark();
  assert.equal(remarkWrites.length,beforeMac+1);
  await phone.getByRole('button',{name:/^编辑 /}).click();await expandOptions(manager);
  await manager.getByRole('button',{name:'解绑 MAC '+binding.mac,exact:true}).click();
  await manager.getByRole('button',{name:'保存',exact:true}).click();
  await phone.getByText(binding.interface+' · '+binding.mac,{exact:true}).waitFor({state:'detached'});
  assert.equal(remarkWrites.length,beforeMac+2);
  await phone.getByRole('button',{name:/^编辑 /}).click();await expandOptions(manager);
  await manager.getByRole('button',{name:'删除设备备注',exact:true}).click();
  await manager.getByRole('button',{name:'确认删除备注',exact:true}).click();await phone.waitFor({state:'detached'});
  await closeManager();connections=originalConnections;await connSearch.fill('');
  await page.setViewportSize({width:1440,height:1000});
  checks.push('device management: one save, cancel, automatic IPv6, search, staged detach, narrow layout');

  await go('traffic');const flow=page.locator('#traffic-page');await flow.locator('tbody tr').filter({hasText:'.example.com'}).first().waitFor();await flow.getByLabel('流量视图',{exact:true}).getByRole('tab',{name:'按设备'}).click();assert.equal(await flow.locator('tbody tr').count(),20);
  const flowSearch=flow.getByLabel('搜索流量记录',{exact:true}),flowView=flow.getByLabel('流量视图',{exact:true});
  const bothIps=`${clientIp} · ${v6}`;
  for(const [query,title] of [[updatedTv,bothIps],[clientIp,clientIp],[v6,v6]]){
    await flowSearch.fill(query);assert.equal(await flow.locator('tbody tr').count(),1);
    const label=flow.locator('tbody td[data-column=client]');assert.equal(await label.textContent(),updatedTv);assert.equal(await label.getAttribute('title'),title);
    assert.equal(await flow.getByRole('button',{name:`展开 ${updatedTv}`,exact:true}).count(),1);
  }
  await flowSearch.fill(updatedTv);
  const count=traffic.filter(row=>[clientIp,v6].includes(row.client)).reduce((sum,row)=>sum+row.conns,0);
  assert.equal(await flow.locator('tbody td[data-column=conns]').textContent(),String(count));
  const aggregateDownload=page.waitForEvent('download');await flow.getByRole('button',{name:'导出流量记录',exact:true}).click();await flow.getByRole('menuitem',{name:'JSON · 当前筛选',exact:true}).click();
  const perIp=JSON.parse(await fs.readFile(await (await aggregateDownload).path(),'utf8'));
  assert.equal(perIp.length,1);assert.deepEqual(perIp[0].clients.sort(),[clientIp,v6]);assert.equal(perIp[0].client_remark,updatedTv);assert.equal(perIp[0].conns,count);
  await flow.locator('th[data-column=client] button').click();assert.equal(await flow.locator('th[data-column=client]').getAttribute('aria-sort'),'descending');
  await flowView.getByRole('tab',{name:'按域名'}).click();await flowSearch.fill('host-9.');
  await checkSticky(flow,'details');
  await flow.getByRole('button',{name:'展开 host-9.example.com',exact:true}).click();
  const badge=flow.locator('.monitor-client-badge');assert.equal(await badge.count(),1);
  assert.equal(await badge.getByText(updatedTv,{exact:true}).getAttribute('title'),bothIps);
  assert.equal(await flow.locator('tbody td[data-column=clients]').textContent(),'1');
  await badge.getByRole('button',{name:`编辑设备备注 ${clientIp}`,exact:true}).click();await editor.getByRole('button',{name:'取消',exact:true}).click();
  await flowView.getByRole('tab',{name:'完整记录'}).click();assert.equal(await flow.locator('tbody tr').count(),2);
  const clientFilter=flow.getByLabel('筛选 客户端',{exact:true});assert.equal((await filterChoices(clientFilter))[clientIp],`${updatedTv} (${clientIp})`);
  await flow.getByRole('button',{name:'列筛选',exact:true}).click();
  await clientFilter.fill(v6);assert.equal(await flow.locator('tbody td[data-column=client]').getAttribute('title'),v6);await clientFilter.fill('');
  await flowSearch.fill('host-249.');assert.equal(await flow.locator('tbody tr').count(),1);
  for(const filter of [updatedTv,clientIp,'']){await clientFilter.fill(filter);assert.equal(await flow.locator('tbody td[data-column=client]').textContent(),updatedTv);}
  const dl=page.waitForEvent('download');await flow.getByRole('button',{name:'导出流量记录',exact:true}).click();await flow.getByRole('menuitem',{name:'JSON · 当前筛选',exact:true}).click();const download=await dl,exported=JSON.parse(await fs.readFile(await download.path(),'utf8'));assert.equal(exported.length,1);assert.equal(exported[0].domain,'host-249.example.com');assert.equal('key'in exported[0],false);
  assert.equal(exported[0].client,clientIp);assert.equal(exported[0].client_remark,updatedTv);
  for(const [label,format,all]of [['CSV · 当前筛选','csv',false],['CSV · 区间全部','csv',true],['JSON · 区间全部','json',true]]){
    const pending=page.waitForEvent('download');await flow.getByRole('button',{name:'导出流量记录',exact:true}).click();
    await flow.getByRole('menuitem',{name:label,exact:true}).click();const file=await pending,content=await fs.readFile(await file.path(),'utf8');
    assert.equal(file.suggestedFilename().endsWith('.'+format),true);
    if(format==='json')assert.equal(JSON.parse(content).length,250);else{assert.match(content,/host-249.example.com/);assert.equal(content.includes('host-000.example.com'),false);assert.ok(content.includes('client,client_remark'));assert.ok(content.includes(`${clientIp},${updatedTv},`));if(all)assert.match(content,/host-0.example.com/);}
  }
  await flow.getByLabel('搜索流量记录',{exact:true}).fill('');await flow.getByRole('button',{name:'暂停刷新',exact:true}).click();await page.waitForTimeout(150);assert.equal(streams.get('/sniffbox/traffic/view/sse').size,0);await flow.getByRole('button',{name:'恢复刷新',exact:true}).click();await page.waitForTimeout(150);assert.equal(streams.get('/sniffbox/traffic/view/sse').size,1);checks.push('traffic: aggregation, filters, JSON export, stream pause/resume');
  await flow.getByLabel('流量时间范围').selectOption('5m');
  await flow.getByText('delta.example.org',{exact:true}).first().waitFor();
  await flow.getByText(/其他流量 512 B/).waitFor();
  const rangeDownload=page.waitForEvent('download');
  await flow.getByRole('button',{name:'导出流量记录',exact:true}).click();
  await flow.getByRole('menuitem',{name:'JSON · 区间全部',exact:true}).click();
  const rangeRows=JSON.parse(await fs.readFile(await (await rangeDownload).path(),'utf8'));
  assert.equal(rangeRows.length,1);assert.equal(rangeRows[0].down,1024);assert.equal(rangeRows[0].conns,0);
  await go('distribution');const distribution=page.locator('#distribution-page');
  await distribution.getByText(/其他流量 512 B/).waitFor();
  assert.equal(await distribution.getByLabel('流量时间范围').inputValue(),'5m');
  await distribution.getByLabel('流量时间范围').selectOption('all');
  await distribution.locator('.monitor-range-summary').filter({hasText:'区间流量'}).waitFor();
  assert.doesNotMatch(await distribution.locator('.monitor-range-summary').textContent(),/其他流量/);
  checks.push('traffic: range-aware export, limited detail, shared range and switching');
  await distribution.getByText('Fixture Node',{exact:true}).waitFor();assert.equal(streams.get('/sniffbox/traffic/view/sse').size,1);assert.equal(await distribution.locator('.monitor-ranking-grid').count(),2);assert.equal(await distribution.locator('.monitor-ranking').count(),6);assert.equal(await distribution.locator('.monitor-ranking-grid>.monitor-card:visible').count(),2);for(const metric of ['duration','conns','total']){await distribution.getByLabel('排行视图',{exact:true}).selectOption(metric);assert.equal(await distribution.locator('.monitor-ranking-grid>.monitor-card:visible').count(),2);assert.equal(await distribution.locator('.monitor-ranking-grid>.monitor-card:visible h3').count(),2);}await distribution.getByRole('button',{name:'清空节点统计',exact:true}).click();await distribution.getByRole('button',{name:'取消',exact:true}).click();assert.equal(requests.filter(row=>row.target==='/sniffbox/nodes/clear').length,0);await distribution.getByRole('button',{name:'清空节点统计',exact:true}).click();await distribution.getByRole('button',{name:'确认',exact:true}).click();await page.waitForTimeout(200);assert.equal(requests.filter(row=>row.target==='/sniffbox/nodes/clear').length,1);checks.push('distribution: six rankings, node snapshot, explicit confirmed reset, one stream');
  const clientRank=distribution.locator('.monitor-ranking-section').first().locator('.monitor-card:visible');
  for(const metric of ['duration','conns','total']){
    await distribution.getByLabel('排行视图',{exact:true}).selectOption(metric);
    assert.equal(await clientRank.getByText(updatedTv,{exact:true}).getAttribute('title'),bothIps);
    assert.equal(await clientRank.getByRole('button',{name:`编辑设备备注 ${clientIp}`,exact:true}).count(),1);
  }
  await clientRank.getByRole('button',{name:`编辑设备备注 ${clientIp}`,exact:true}).click();await editor.getByRole('button',{name:'取消',exact:true}).click();
  checks.push('device remarks: dual-stack aggregation in traffic and all client rankings, one badge per device, exact IP filters, view-aligned JSON and CSV exports');
  await go('logs');const logs=page.locator('#logs-page');await logs.getByText(/Fixture core <img/).waitFor();assert.equal(await logs.locator('img').count(),0);await page.setViewportSize({width:1120,height:1000});const toolbarBounds=await logs.getByLabel('搜索核心日志',{exact:true}).evaluate(input=>[input,input.parentElement.querySelector('.monitor-log-actions')].map(child=>child.getBoundingClientRect().top));assert.ok(Math.abs(toolbarBounds[0]-toolbarBounds[1])<6,'log search and controls share one desktop row');await page.setViewportSize({width:1440,height:1000});await logs.getByLabel('日志视图',{exact:true}).selectOption('both');await logs.getByText('Green terminal',{exact:true}).waitFor();await logs.getByText('Fixture live terminal',{exact:true}).waitFor();await logs.getByRole('button',{name:'纵向分屏',exact:true}).click();
  const core=logs.locator('.monitor-log-pane').first();await core.getByRole('button',{name:'暂停',exact:true}).click();publishLog({source:'sniffbox',level:'warn',msg:'Paused fixture line'});await page.waitForTimeout(300);assert.equal(await core.getByText('Paused fixture line',{exact:true}).count(),0);await core.getByRole('button',{name:'恢复',exact:true}).click();await core.getByText('Paused fixture line',{exact:true}).waitFor();await logs.getByLabel('搜索核心日志',{exact:true}).fill('Paused fixture');assert.equal(await core.locator('.monitor-log-line').count(),1);await logs.getByLabel('搜索核心日志',{exact:true}).fill('');
  const rawFlow=`${clientIp} UDP -> [${v6}]:443`,clashSource='[2001:DB8::2]:51432';
  publishLog({source:'sniffbox',msg:`\x1b[33m${clientIp}\x1b[0m \x1b[90mUDP ->\x1b[0m [${v6}]:443`});
  publishLog({msg:`[TCP] ${clashSource} --> ${clientIp}:443`});
  const namedFlow=core.locator(`span[title="${clientIp}"]`),clashFlow=core.locator(`span[title="${clashSource}"]`);
  assert.equal(await namedFlow.textContent(),updatedTv);assert.equal(await namedFlow.evaluate(node=>node.style.color),'rgb(245, 201, 76)');
  assert.ok((await namedFlow.locator('..').textContent()).endsWith(` UDP -> [${v6}]:443`));
  assert.equal(await clashFlow.textContent(),updatedTv);
  assert.ok((await clashFlow.locator('..').textContent()).endsWith(` --> ${clientIp}:443`));
  const logSearch=logs.getByLabel('搜索核心日志',{exact:true});
  for(const [query,count] of [[updatedTv,2],[`${clientIp} UDP`,1],[clashSource,1]]){await logSearch.fill(query);assert.equal(await core.locator('.monitor-log-line').count(),count);}
  await logSearch.fill(updatedTv);
  const rawDownload=page.waitForEvent('download');await core.getByRole('button',{name:'核心日志操作',exact:true}).click();await core.getByRole('menuitem',{name:'导出核心日志',exact:true}).click();
  const rawText=await fs.readFile(await (await rawDownload).path(),'utf8');assert.ok(rawText.includes(rawFlow));assert.equal(rawText.includes(updatedTv),false);
  await logSearch.fill('');
  await logs.getByLabel('日志视图',{exact:true}).selectOption('screen');await manage(logs);
  await manager.locator('.client-remarks-list li').filter({hasText:clientIp}).getByRole('button',{name:/^编辑 /}).click();
  assert.ok(await managerIp.evaluate(input=>[...input.list.options].some(option=>option.value==='2001:db8::2')));
  await managerRemark.fill('客厅屏幕');await managerSave.click();await manager.getByText('客厅屏幕',{exact:true}).waitFor();await closeManager();
  await logs.getByLabel('日志视图',{exact:true}).selectOption('both');await core.getByText('客厅屏幕',{exact:true}).first().waitFor();assert.equal(await core.getByText('客厅屏幕',{exact:true}).count(),2);
  checks.push('device remarks: dual-stack ANSI source substitution, original endpoints in tooltips and raw export, raw and name search and immediate rename across both aliases');

  const logBody=core.getByLabel('核心日志内容',{exact:true});
  await logBody.evaluate(body=>{window.fixtureLogLine=body.querySelector('.monitor-log-line');});
  for(let i=0;i<60;i++)publishLog({msg:'History '+i});
  await core.getByText('History 59',{exact:true}).waitFor();
  assert.ok(await logBody.evaluate(body=>window.fixtureLogLine===body.querySelector('.monitor-log-line')),'live append retains existing DOM');
  const selected=await logBody.evaluate(body=>{
   body.scrollTop=0;
   const text=body.querySelector('.monitor-log-line span:last-child'),range=new Range();
   range.selectNodeContents(text);
   const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
   return selection.toString();
  });
  const previous=logSequence;
  for(const response of streams.get(logPath))response.end();
  const offline=publishLog({msg:'During reconnect'});
  await core.getByRole('button',{name:'1 条新日志，回到底部'}).waitFor();
  assert.deepEqual(logCursors.at(-1),{epoch:String(logEpoch),after:previous});
  assert.equal(await core.getByText('During reconnect',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),selected);
  broadcast(logPath,offline);
  await core.getByRole('button',{name:/回到底部/}).click();
  await core.getByText('During reconnect',{exact:true}).waitFor();
  assert.equal(await core.getByText('During reconnect',{exact:true}).count(),1);
  assert.ok(await logBody.evaluate(body=>window.fixtureLogLine===body.querySelector('.monitor-log-line')),'resume appends to the same DOM');

  for(const response of streams.get(logPath))response.end();
  publishLog({msg:'Lost before reconnect'});
  logHistory.length=0;
  publishLog({msg:'Resumed after overflow'});
  await logs.getByText('部分日志已超出缓存范围。已补读仍保留的记录。',{exact:true}).waitFor();
  await core.getByText('Resumed after overflow',{exact:true}).waitFor();
  assert.equal(await core.getByText('Lost before reconnect',{exact:true}).count(),0);
  for(let i=0;i<2100;i++)publishLog({msg:'Bulk '+i});await core.getByText('Bulk 2099',{exact:true}).waitFor();assert.equal(await core.locator('.monitor-log-line').count(),400);await core.getByLabel('核心日志显示条数',{exact:true}).selectOption('2000');assert.equal(await core.locator('.monitor-log-line').count(),2000);const logDownload=page.waitForEvent('download');await core.getByRole('button',{name:'核心日志操作',exact:true}).click();await core.getByRole('menuitem',{name:'导出核心日志',exact:true}).click();assert.match(await fs.readFile(await (await logDownload).path(),'utf8'),/Bulk 2099/);checks.push('logs: safe ANSI, two streams, pause and filters, reconnect and overflow, preserved selection and DOM, 2000-line bound');
  await hidden(true);assert.equal(streams.get('/sniffbox/logs/sse').size,0);assert.equal(streams.get('/sniffbox/screen/sse').size,0);await hidden(false);await page.waitForTimeout(150);
  await go('region');const region=page.locator('#region-page');assert.equal(await region.locator('[data-test]').count(),59);assert.equal(await region.locator('[data-test][data-state=waiting]').count(),59);assert.equal(await region.locator('[data-state=waiting] .monitor-region-label').first().textContent(),'');assert.equal(await region.locator('.monitor-region-section[open]').count(),3);const foldedCategory=region.locator('.monitor-region-section').nth(3),foldedName=await foldedCategory.locator('h3').first().textContent();await region.getByLabel('搜索检测项目',{exact:true}).fill(foldedName);assert.equal(await foldedCategory.evaluate(node=>node.open),true);await region.getByLabel('搜索检测项目',{exact:true}).fill('');assert.equal(await foldedCategory.evaluate(node=>node.open),false);assert.equal(probes().length,0);probe429=1;await region.getByRole('button',{name:'检测 出口 IP',exact:true}).click();await region.locator('[data-test=ip] .monitor-region-label').getByText('192.0.•••.•••',{exact:true}).waitFor();assert.equal(probes().length,2);assert.equal(await region.locator('[data-test=ip] .monitor-region-label').innerText(),'192.0.•••.•••');await region.getByRole('button',{name:'显示 IP',exact:true}).click();assert.equal(await region.locator('[data-test=ip] .monitor-region-label').innerText(),'192.0.2.3');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.fixtureClipboard=text;}}}));
  const udp=region.locator('[data-test=udp-ip]');
  await udp.getByRole('button',{name:'检测 UDP出口IP',exact:true}).click();await udp.locator('.monitor-region-label').getByText('2001:db8::53',{exact:true}).waitFor();
  assert.equal(await udp.locator('.monitor-region-label').textContent(),'2001:db8::53');
  await region.getByRole('button',{name:'隐藏 IP',exact:true}).click();
  assert.ok(await udp.getByRole('button',{name:'复制 IP',exact:true}).isDisabled());
  await udp.getByRole('button',{name:'UDP出口IP详情',exact:true}).click();
  const ipDetail=region.getByRole('dialog',{name:'UDP出口IP详情',exact:true});
  assert.deepEqual(await ipDetail.locator('dl dt').allTextContents(),['检测项','状态','耗时','地区','结果说明']);
  await ipDetail.locator('summary').click();assert.doesNotMatch(await ipDetail.innerText(),/192\.0\.2\.3|2001:db8::53/i);
  assert.match(await ipDetail.locator('pre').innerText(),/2001:db8:••••/);
  await page.keyboard.press('Escape');
  const reportMenu=region.getByRole('button',{name:'报告',exact:true});
  await reportMenu.click();await region.getByRole('menuitem',{name:'复制报告',exact:true}).click();
  await page.getByText('报告已复制。',{exact:true}).waitFor();
  const clipboard=await page.evaluate(()=>window.fixtureClipboard);
  const regionDownload=page.waitForEvent('download');await reportMenu.click();await region.getByRole('menuitem',{name:'导出报告',exact:true}).click();
  const report=await fs.readFile(await (await regionDownload).path(),'utf8');
  for(const output of [clipboard,report]){assert.doesNotMatch(output,/192\.0\.2\.3|2001:db8::53/i);assert.match(output,/192\.0\.•••\.•••/);assert.match(output,/2001:db8:••••/);}
  await region.getByRole('button',{name:'显示 IP',exact:true}).click();await udp.getByRole('button',{name:'复制 IP',exact:true}).click();
  await page.getByText('IP 已复制。',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.fixtureClipboard),'2001:db8::53');
  checks.push('region: hidden IPv4 and IPv6 in tiles, structured details, raw result, clipboard and export');
  probeDelay=40;await region.getByRole('button',{name:'检测全部',exact:true}).click();await page.locator('.ui-progress-summary').filter({hasText:'检测已完成：59 / 59'}).waitFor();assert.ok(probeMax<=5);assert.equal(await region.locator('[data-state=running]').count(),0);assert.equal(await region.locator('[data-state=waiting]').count(),0);
  probeDelay=500;await region.getByRole('button',{name:'检测全部',exact:true}).click();await page.waitForTimeout(600);await page.getByRole('button',{name:'停止区域检测',exact:true}).click();const cancelled=probes().length;await page.waitForTimeout(600);assert.equal(probes().length,cancelled);checks.push('region: 59 definitions, no automatic probes, 429 retry, IP masking, five-request cap, queued cancellation');
  deny=true;await region.getByRole('button',{name:'检测全部',exact:true}).click();await page.locator('#shell-status').getByRole('button',{name:'重新登录',exact:true}).waitFor();const denied=probes().length;await page.waitForTimeout(250);assert.equal(probes().length,denied);deny=false;expected=require('node:crypto').createHash('sha256').update('RegionFixturePassword8').digest('hex');await page.locator('#shell-status').getByRole('button',{name:'重新登录',exact:true}).click();await page.getByLabel('管理密码',{exact:true}).fill('RegionFixturePassword8');await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();await page.locator('#reauth-panel').waitFor({state:'detached'});await page.waitForTimeout(250);assert.equal(probes().length,denied);checks.push('region: 401 stops queued probes and reauthentication never reruns a detection');

  for(const key of routes){
    await go(key);await page.waitForTimeout(150);
    for(const width of [1440,375,320]){
      await page.setViewportSize({width,height:width===1440?1000:900});
      for(const [theme,label]of [['light','亮色'],['dark','暗色']]){
        if(width<761)await page.locator('#shell-menu').click();await setAppearance(page,theme);if(width<761)await page.keyboard.press('Escape');
        if(width<761&&key==='connections'){
          for(const tab of [activeTab,closedTab])assert.ok(await tab.evaluate(node=>node.getBoundingClientRect().height>=44));
        }
        if(width<761&&key==='region')assert.ok(await udp.getByRole('button',{name:'检测 UDP出口IP',exact:true}).evaluate(node=>node.getBoundingClientRect().height>=40));
        if(key==='logs'&&width<761){const menu=logs.getByRole('button',{name:'核心日志操作',exact:true});await menu.click();const bounds=await logs.locator('.monitor-action-popup:not([hidden])').evaluate(node=>({left:node.getBoundingClientRect().left,right:node.getBoundingClientRect().right,width:innerWidth}));assert.ok(bounds.left>=0&&bounds.right<=bounds.width,JSON.stringify(bounds));await capture(key,'menu-'+width+'-'+theme);await menu.click();}
        await capture(key,'source-'+width+'-'+theme);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,key+' must fit '+width+'px');
        if(key!=='region'&&width<761){
          await manage(page.locator(`#${key}-page`));
          if(key==='connections'){
            await capture(key,'remarks-list-'+width+'-'+theme);await createRemark();
            await managerIp.fill(offlineIp);await managerRemark.fill('客厅屏幕');await managerSave.click();
            await manager.getByRole('button',{name:'合并到已有设备',exact:true}).waitFor();
          }
          const bounds=await manager.evaluate(node=>({left:node.getBoundingClientRect().left,right:node.getBoundingClientRect().right,width:innerWidth,scroll:node.scrollWidth,client:node.clientWidth}));
          assert.ok(bounds.left>=0&&bounds.right<=bounds.width&&bounds.scroll<=bounds.client,JSON.stringify(bounds));
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if(key==='connections')await capture(key,'remarks-'+width+'-'+theme);
          if(key==='connections')await cancelRemark();
          await closeManager();
        }
      }
    }
    await page.setViewportSize({width:1440,height:1000});await setAppearance(page,'light');
  }
  await go('traffic');traffic=Array.from({length:10000},(_,i)=>({...traffic[0],client:'192.0.2.1',domain:'scale-'+i+'.example.com',down:i,up:1,conns:1,ts:Date.now()-60000,last_seen:Date.now()}));broadcast('/sniffbox/traffic/view/sse',trafficView('all',traffic));await page.waitForTimeout(250);await flow.getByLabel('搜索流量记录',{exact:true}).fill('scale-9999.');await flow.getByText('scale-9999.example.com',{exact:true}).first().waitFor();assert.equal(await flow.locator('tbody tr').count(),1);await flow.getByLabel('搜索流量记录',{exact:true}).fill('');assert.ok(await flow.locator('tbody tr').count()<=100);checks.push('traffic: 10000-record snapshot remains paginated and final record is searchable');await flow.getByRole('button',{name:'清空记录',exact:true}).click();await flow.getByRole('button',{name:'确认',exact:true}).click();await page.waitForTimeout(200);assert.equal(requests.filter(row=>row.target==='/sniffbox/traffic/clear').length,1);checks.push('traffic: confirmed clear');
  await go('connections');expected=require('node:crypto').createHash('sha256').update('ChangedFixturePassword8').digest('hex');await conn.getByRole('button',{name:'刷新',exact:true}).click();await page.locator('#shell-status').getByRole('button',{name:'重新登录',exact:true}).click();await page.getByLabel('管理密码',{exact:true}).fill('ChangedFixturePassword8');await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();await page.locator('#reauth-panel').waitFor({state:'detached'});await page.waitForTimeout(200);assert.equal(writes().filter(row=>row.target.startsWith('/connections')).length,1);assert.equal(requests.filter(row=>row.target==='/connections').at(-1).authorized,true);checks.push('auth: native page stops on 401, shared reauth restores reads, no write replay');
  screenAvailable=false;await go('logs');await logs.getByLabel('日志视图',{exact:true}).selectOption('screen');await logs.getByText(/终端输出暂不可用/).waitFor();assert.equal(streams.get('/sniffbox/screen/sse').size,0);
  server.recording=false;await page.reload();await go('traffic');await flow.getByText('流量记录未启用，请在网关设置中开启流量采集。',{exact:true}).waitFor();assert.equal(streams.get('/sniffbox/traffic/view/sse').size,0);assert.equal(await flow.getByRole('button',{name:'清空记录',exact:true,includeHidden:true}).isEnabled(),false);await go('distribution');assert.equal(streams.get('/sniffbox/traffic/view/sse').size,0);checks.push('disabled collection and unavailable screen do not open streams');
  assert.deepEqual(errors,[]);assert.equal(await page.locator('#runtime-panel').count(),0);assert.equal(await page.locator('iframe').count(),0);const result={ok:true,checks,probeMax,consoleErrors:errors,requests:requests.map(({at,...row})=>row),writes:writes().map(({at,...row})=>row)};await fs.writeFile(path.join(evidence,'monitors-browser.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({ok:true,checks,probeMax,consoleErrors:errors}));await context.close();
 }finally{clearInterval(heartbeat);if(browser)await browser.close();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
