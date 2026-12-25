const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture}=require('./browser-session-fixture.cjs');
/* Isolated diagnostics/recovery UI acceptance. Every request uses synthetic data. */
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
const {chromium}=require(process.env.PPGW_PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||path.join(root,'frontend/dist'));
const origin='http://diagnostics-fixture.invalid',password='Current fixture password',historical='Historical fixture password';
const hash=value=>createHash('sha256').update(value).digest('hex');
async function assertPoll(predicate,message){const until=Date.now()+12000;while(!predicate()&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,20));assert.ok(predicate(),message);}
const defaults=JSON.parse(execFileSync(process.env.PPGW_PYTHON||'python',['-c',"import sys,json;sys.path.insert(0,'integration');from manage_model import SCHEMA,SECRET_KEYS,public_settings;s={ns:{k:v[1] for k,v in f.items()} for ns,f in SCHEMA.items()};print(json.dumps({'settings':public_settings(s),'schema':{ns:{k:{'type':v[0],'secret':k in SECRET_KEYS,'constraints':v[2:]} for k,v in f.items()} for ns,f in SCHEMA.items()}}))"],{cwd:root,encoding:'utf8'}));
const backupId='20261105120000-0123456789ab',badId='20261104120000-0123456789ab';
const report={schema:1,generated_at:1793870400,services:{lovestgw:{active:false,enabled:false},'lovestgw-settings':{active:true,enabled:true},'private-service-name':{active:true,enabled:true}},
  runtime:{state:'unknown',secret:'do-not-export-runtime'},recovery:{required:true,phase:'interrupted',raw:'do-not-export-journal'},source:{kind:'remote_yaml',policy_state:'active',overridden_sections:2,url:'https://private.invalid/token=do-not-export'},
  recent:[{source:'settings',kind:'restore',status:'failed',phase:'rolled_back',updated_at:1793870400,recovery_required:false,error:'APPLY_FAILED_ROLLED_BACK',message:'do-not-export-raw-error'},{source:'subscription',kind:'policy',status:'applied',phase:'complete',updated_at:1793870400},{source:'subscription',kind:'config',status:'unchanged',phase:'complete',updated_at:1793870400},{source:'<img src=x onerror=alert(1)>',kind:'<img src=x onerror=alert(1)>',status:'failed',phase:'unknown',updated_at:1793870400,error:'do-not-export-private-error'}],causes:['RECOVERY_REQUIRED','https://private.invalid/error'],password:'do-not-export-password',configuration:{secret:'do-not-export-config'}};
(async()=>{
  Object.assign(report.services,Object.fromEntries(['lovestgw','lovestgw-subscription','lovestgw-maintenance.timer'].map(name=>[name,{active:true,enabled:true}])));
  report.services['lovestgw-maintenance']={active:false,enabled:false};
  report.recent.push({source:'subscription',status:'applied'},{source:'mihomo',status:'failed',kind:'check',error:'RELEASE_RATE_LIMITED'});
  const browser=await chromium.launch({channel:process.env.PPGW_BROWSER_CHANNEL||'chrome',headless:true,...(process.platform==='win32'?{args:['--disable-gpu']}:{})}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
  page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(token=>{if(!localStorage.getItem('PaoPaoGateWay'))localStorage.setItem('PaoPaoGateWay',JSON.stringify({favorite:'preserved',clashAPIConfigs:[{secret:token}]}));},hash(password));
  let expectedSecret=hash(password),behavior='normal',job=null,previewCount=0,failJobReads=0,restorePreviews=0,recoverAvailable=false,diagnosticReads=0;
  const posts=[],jobReads=[],pageOffsets=[];
  let holdInfo=false,heldInfoReads=0;const heldInfo=[];
  const states={lovestgw:{active:true,enabled:true},'lovestgw-settings':{active:true,enabled:true}};
  const sessions=sessionFixture({proof:()=>expectedSecret});
  await page.route(origin+'/**',async route=>{
    const request=route.request(),target=new URL(request.url()).pathname,reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
    if(target.startsWith('/sniffbox/')){
      if(!sessions.authorized(request))return reply({error:'LOGIN_REQUIRED'},401);
      if(target==='/sniffbox/info'){if(holdInfo){heldInfoReads++;await new Promise(resolve=>heldInfo.push(resolve));}return reply({mode:'free',clash_version:'fixture'});}
      if(target==='/sniffbox/settings/config')return reply({...defaults,revision:'a'.repeat(64),assets:[],source:{native_ppsub:false,local_policy:false},mihomo_installed:true});
      if(target==='/sniffbox/settings/status')return reply({management:{state:'loaded',recent:[]},running_mode:'free',source:{local_policy:false}});
      if(target==='/sniffbox/settings/diagnostics'){diagnosticReads++;return reply(report);}
      if(target==='/sniffbox/settings/backups/list'){
        const {offset,limit}=request.postDataJSON();assert.equal(limit,10);pageOffsets.push(offset);
        return reply({schema:1,offset,total:21,next_offset:offset===0?10:null,backups:offset===0?[{id:backupId,created_at:1793870400,kind:'manual',file_count:15,full:true,integrity:'verified'},{id:badId,created_at:1793784000,kind:'config',file_count:null,full:null,integrity:'invalid'},{id:'<img src=x onerror=alert(1)>',kind:'<img src=x onerror=alert(1)>',integrity:'invalid'}]:[{id:'20261103120000-0123456789ab',created_at:1793697600,kind:'config',file_count:3,full:false,integrity:'verified'}]});
      }
      if(target==='/sniffbox/settings/restore/preview'||target==='/sniffbox/settings/recover/preview'){
        const action=target.includes('/restore/')?'restore':'recover';if(action==='recover'&&!recoverAvailable)return reply({error:'NOTHING_TO_RECOVER'},409);
        if(action==='restore'){assert.deepEqual(request.postDataJSON(),{backup:backupId});restorePreviews++;}else assert.deepEqual(request.postDataJSON(),{});
        previewCount++;return reply({schema:1,action,backup:backupId,preview_token:'signed-fixture-token-'+previewCount,expires_at:Date.now()/1000+300,scope:Object.fromEntries(['configuration','assets','program','services','runtime_data'].map(key=>[key,{added:1,modified:2,removed:3,unchanged:4}])),full:true,target_services:{...states,'lovestgw-settings':{active:false,enabled:false}},effective_services:states,impact:{connections_may_drop:true,historical_credentials_may_return:true,version_may_change:true,settings_worker_restart_required:true,settings_worker_state_preserved:true,preserved_services:['lovestgw-settings'],service_restart:['lovestgw']}});
      }
      if(target==='/sniffbox/settings/apply'){
        const body=request.postDataJSON();posts.push(body);assert.match(body.id,/^[a-f0-9]{32}$/);assert.ok(['backup','restore','recover'].includes(body.kind));assert.deepEqual(Object.keys(body).sort(),['id','kind','payload']);
        if(body.kind==='backup')assert.deepEqual(body.payload,{});else{assert.deepEqual(Object.keys(body.payload),['preview_token']);assert.equal(body.payload.preview_token,'signed-fixture-token-'+previewCount);}
        if(behavior==='stale')return reply({error:'STALE_RECOVERY_PREVIEW'},409);
        if(behavior==='submit401')return reply({error:'LOGIN_REQUIRED'},401);
        job={id:body.id,kind:body.kind,status:'running',phase:'verifying',result:{acceptance:{services:'verified',core:'inactive'}}};
        if(behavior==='uncertain'){failJobReads=1;return route.abort('failed');}
        return reply({id:body.id,status:'queued'},202);
      }
      if(target.startsWith('/sniffbox/settings/jobs/')){
        const id=target.split('/').at(-1);jobReads.push(id);assert.equal(id,job.id,'all retries query the accepted job ID');
        if(behavior==='notfound')return reply({error:'JOB_NOT_FOUND'},404);
        if(failJobReads-->0)return route.abort('failed');
        if(behavior==='poll401'){behavior='normal';expectedSecret=hash(historical);job.status='succeeded';job.result={acceptance:{services:'verified',core:'verified'},settings_worker_restart_required:true,settings_worker_state_preserved:true};return reply({error:'LOGIN_REQUIRED'},401);}
        return reply(job);
      }
      return reply({});
    }
    try{return route.fulfill({body:await fs.readFile(path.join(output,target==='/ui/'?'index.html':path.basename(target))),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}catch{return route.fulfill({status:404,body:''});}
  });
  try{
    await sessions.install(page);
    await page.goto(origin+'/ui/#/settings');await page.getByLabel('流量记录上限',{exact:true}).waitFor();await page.locator('#shell-nav [data-route="diagnostics"]').click();
    const rootView=page.locator('.diagnostic-page'),status=rootView.locator('.layout-feedback > [role="status"]'),preview=page.locator('.diagnostic-preview');
    const diagnosticTabs=page.locator('#shell-section-tabs');
    await diagnosticTabs.waitFor({state:'visible'});
    assert.deepEqual(await diagnosticTabs.locator('a').allTextContents(),['运行诊断','实时日志','备份与恢复','操作记录']);
    await rootView.getByRole('heading',{name:'当前状态',exact:true}).waitFor();
    const services=rootView.locator('.diagnostic-service-details');
    assert.equal(await services.locator('summary').innerText(),'服务状态 · 4/4 运行');
    assert.equal(await services.getAttribute('open'),null);
    assert.match(await services.textContent(),/按需\/定时触发 · 空闲/);
    await page.screenshot({path:path.join(root,'dist/diagnostics-unified-overview.png')});
    await diagnosticTabs.getByRole('link',{name:'操作记录',exact:true}).click();
    for(const [title,status] of [['策略变更','已应用'],['配置变更','未变化']]){
      const heading=rootView.locator('.operation-heading').filter({hasText:title});
      await heading.getByText(status,{exact:true}).waitFor();
    }
    assert.equal(await rootView.locator('#diagnostic-recent details').count(),0);
    report.recent.push({source:'settings',kind:'config',status:'failed',phase:'complete',updated_at:1,recovery_required:false,error:'MANAGEMENT_BUSY'});
    await rootView.getByText('订阅与策略保存',{exact:true}).waitFor();
    await rootView.getByText(/GitHub 请求次数已达上限/).waitFor();
    report.services.lovestgw={active:false,enabled:false};
    report.runtime.state='running';
    await rootView.getByRole('button',{name:'刷新诊断',exact:true}).click();await rootView.getByText(/该次操作因其他管理任务占用未执行/).waitFor();
    assert.equal(await services.evaluate(node=>node.open),true);
    assert.equal(await rootView.locator('.diagnostic-runtime.ok').count(),1);assert.equal(await rootView.locator('.diagnostic-service.unknown').count(),1);
    await page.screenshot({path:path.join(root,'dist/diagnostics-unified-recent.png')});
    await diagnosticTabs.getByRole('link',{name:'备份与恢复',exact:true}).click();
    await rootView.getByText('全部备份文件校验通过',{exact:true}).first().waitFor();
    assert.equal(await rootView.locator('.diagnostic-backup').nth(1).getByRole('button',{name:'预览恢复',exact:true}).isDisabled(),true);
    assert.equal(await rootView.locator('img').count(),0,'untrusted report/backup fields are text');assert.equal(await page.evaluate(()=>window.xss),undefined);
    const counts=pageOffsets.length;await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/sniffbox/info'),page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))]);assert.equal(pageOffsets.length,counts,'idle runtime polling must not revalidate backup contents');
    await rootView.getByRole('button',{name:'下一页',exact:true}).click();await rootView.getByText('20261103120000-0123456789ab',{exact:true}).waitFor();await rootView.getByRole('button',{name:'上一页',exact:true}).click();await rootView.getByText(backupId,{exact:true}).waitFor();assert.deepEqual(pageOffsets.slice(-2),[10,0]);
    const downloading=page.waitForEvent('download');await rootView.getByRole('button',{name:'导出脱敏报告',exact:true}).click();const file=await downloading;assert.equal(file.suggestedFilename(),'lovestgateway-diagnostics.json');const exported=JSON.parse(await fs.readFile(await file.path(),'utf8'));assert.deepEqual(Object.keys(exported).sort(),['schema','generated_at','services','runtime','recovery','source','recent','causes'].sort());assert.doesNotMatch(JSON.stringify(exported),/do-not-export|private\.invalid|<img|private-service/);assert.equal(exported.causes.includes('OPERATION_FAILED'),true);
    await rootView.getByRole('button',{name:'预览中断事务恢复',exact:true}).click();await status.filter({hasText:'没有待恢复的中断事务'}).waitFor();assert.equal(await preview.isVisible(),false);
    await rootView.getByRole('button',{name:'创建完整备份',exact:true}).click();assert.match(await preview.textContent(),/短暂停止/);assert.equal(posts.length,0);await preview.getByRole('button',{name:'返回',exact:true}).click();assert.equal(posts.length,0);
    await page.locator('#shell-nav [data-route="settings"]').click();await page.getByLabel('流量记录上限',{exact:true}).waitFor();
    await page.evaluate(()=>{location.hash='#/diagnostics?tab=backups';});
    await rootView.getByRole('button',{name:'创建完整备份',exact:true}).waitFor();
    behavior='uncertain';await rootView.getByRole('button',{name:'创建完整备份',exact:true}).click();await preview.getByRole('button',{name:'确认创建完整备份',exact:true}).click();await status.filter({hasText:'提交结果尚未确认'}).waitFor();const firstId=job.id;
    assert.deepEqual(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('lovestgateway-recovery-job'))),{id:firstId,kind:'backup'});
    await page.locator('#shell-nav [data-route="settings"]').click();assert.equal(new URL(page.url()).hash,'#/diagnostics?tab=backups');await page.locator('#shell-account > summary').click();await page.locator('#shell-logout').click();assert.equal(new URL(page.url()).hash,'#/diagnostics?tab=backups');assert.equal(await page.getByLabel('管理密码',{exact:true}).count(),0);
    assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});dispatchEvent(e);return e.defaultPrevented;}),true);
    await page.goBack();await page.waitForTimeout(150);assert.equal(new URL(page.url()).hash,'#/diagnostics?tab=backups');assert.equal(await page.locator('.diagnostic-task').isVisible(),true);
    page.once('dialog',dialog=>dialog.accept());await page.reload();await page.locator('.diagnostic-task').waitFor({state:'visible'});assert.equal(posts.length,1);assert.ok(jobReads.every(id=>id===firstId));
    await page.getByRole('button',{name:'重新查询此任务',exact:true}).click();job.status='succeeded';await status.filter({hasText:'目标未启用'}).waitFor();assert.equal(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job')),null);
    const restore=async()=>{await diagnosticTabs.getByRole('link',{name:'备份与恢复',exact:true}).click();await rootView.locator('.diagnostic-backup').first().getByRole('button',{name:'预览恢复',exact:true}).click();await preview.getByRole('button',{name:'确认恢复此备份',exact:true}).waitFor();};await restore();assert.match(await preview.textContent(),/历史密码和令牌可能恢复/);assert.match(await preview.textContent(),/备份记录：停止.*保留当前执行服务/s);assert.equal(await preview.locator('img').count(),0);
    for(const width of [320,375]){
      await page.setViewportSize({width,height:667});
      await page.waitForFunction(()=>document.querySelector('#shell-nav').getBoundingClientRect().right<=0);
      assert.equal(await page.locator('#shell-page-title').textContent(),'备份与恢复');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const modalState=await preview.evaluate(node=>{
        const title=node.querySelector('h2'),r=title.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return {modal:node.matches(':modal'),scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,titleVisible:title.contains(hit),headingTop:r.top,scrollTop:node.scrollTop,hit:hit?.tagName};
      });
      assert.ok(modalState.modal&&modalState.scrollWidth<=modalState.clientWidth&&modalState.titleVisible,JSON.stringify(modalState));
      await page.screenshot({path:path.join(root,'dist/diagnostics-preview-'+width+'.png'),timeout:45000});
      await page.keyboard.press('Tab');assert.equal(await page.locator('.diagnostic-preview :focus').textContent(),'返回');
      await page.keyboard.press('Tab');assert.equal(await page.locator('.diagnostic-preview :focus').textContent(),'确认恢复此备份');
      const beforeEscape=posts.length;await page.keyboard.press('Escape');await preview.waitFor({state:'hidden'});
      await rootView.locator('.diagnostic-backup').first().locator('button:focus').waitFor();assert.equal(posts.length,beforeEscape);
      if(width===320)await restore();
    }
    await page.setViewportSize({width:1440,height:1000});await restore();
    behavior='stale';await preview.getByRole('button',{name:'确认恢复此备份',exact:true}).click();await status.filter({hasText:'配置、服务或备份已变化'}).waitFor();assert.equal(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job')),null);assert.equal(await rootView.getByRole('button',{name:'创建完整备份',exact:true}).isEnabled(),true);
    await restore();behavior='submit401';await preview.getByRole('button',{name:'确认恢复此备份',exact:true}).click();await page.locator('#shell-status').getByRole('button',{name:'重新登录',exact:true}).waitFor();assert.equal(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job')),null,'an explicit submit rejection must not lock the page around a nonexistent job');
    behavior='normal';await page.getByRole('button',{name:'重新登录',exact:true}).click();await page.getByLabel('管理密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.locator('#reauth-panel').waitFor({state:'detached'});
    await restore();behavior='poll401';await preview.getByRole('button',{name:'确认恢复此备份',exact:true}).click();await page.locator('#shell-status').getByRole('button',{name:'重新登录',exact:true}).waitFor();const historicalId=job.id,postCount=posts.length;assert.equal(JSON.parse(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job'))).id,historicalId);
    await page.getByRole('button',{name:'重新登录',exact:true}).click();await page.getByLabel('管理密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByText('管理密码不正确。',{exact:true}).waitFor();await page.getByLabel('管理密码',{exact:true}).fill(historical);await page.getByRole('button',{name:'登录',exact:true}).click();await page.locator('#reauth-panel').waitFor({state:'detached'});await status.filter({hasText:'转发核心：验收通过'}).waitFor();assert.match(await status.textContent(),/sudo systemctl restart lovestgw-settings/);assert.match(await status.textContent(),/不改变开机启用状态/);assert.equal(posts.length,postCount);assert.equal(jobReads.at(-1),historicalId);assert.equal(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job')),null);
    recoverAvailable=true;await rootView.getByRole('button',{name:'预览中断事务恢复',exact:true}).click();const recoveryAccepted=page.waitForResponse(response=>new URL(response.url()).pathname==='/sniffbox/settings/apply');await preview.getByRole('button',{name:'确认恢复中断事务',exact:true}).click();await recoveryAccepted;job.status='succeeded';job.result={acceptance:{services:'staged',core:'staged'}};await status.filter({hasText:'暂存，未执行真实验收'}).waitFor();assert.doesNotMatch(await status.textContent(),/验收通过/);
    behavior='notfound';await rootView.getByRole('button',{name:'创建完整备份',exact:true}).click();await preview.getByRole('button',{name:'确认创建完整备份',exact:true}).click();const unknown=rootView.locator('[data-unknown-task]');await unknown.getByText('仍存在待恢复事务，暂不解除追踪。请先通过管理脚本核对并恢复，再重新核对诊断。',{exact:true}).waitFor();const unknownId=job.id,unknownPosts=posts.length;
    assert.equal(await unknown.getByRole('button',{name:'仅本浏览器停止追踪',exact:true}).count(),0);assert.equal(JSON.parse(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job'))).id,unknownId);assert.match(await page.locator('.diagnostic-task').textContent(),new RegExp(unknownId));
    report.recovery.required=false;report.recovery.phase='complete';await unknown.getByRole('button',{name:'重新核对诊断',exact:true}).click();const acknowledgement=unknown.getByLabel('已通过管理脚本或状态核对该任务没有执行或已结束',{exact:true}),releaseTracking=unknown.getByRole('button',{name:'仅本浏览器停止追踪',exact:true});await acknowledgement.waitFor();assert.equal(await releaseTracking.isDisabled(),true);await acknowledgement.check();
    report.recovery.required=true;await releaseTracking.click();await unknown.getByText('仍有待恢复事务或状态无法确认，追踪记录已保留。请先通过管理脚本核对并恢复。',{exact:true}).waitFor();assert.equal(JSON.parse(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job'))).id,unknownId);
    report.recovery.required=false;await unknown.getByRole('button',{name:'重新核对诊断',exact:true}).click();await acknowledgement.check();await releaseTracking.click();await status.filter({hasText:'本浏览器已停止追踪该任务'}).waitFor();assert.equal(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job')),null);assert.equal(posts.length,unknownPosts,'releasing local tracking must not POST, cancel, or replay a job');behavior='uncertain';await rootView.getByRole('button',{name:'创建完整备份',exact:true}).click();await preview.getByRole('button',{name:'确认创建完整备份',exact:true}).click();await status.filter({hasText:'提交结果尚未确认'}).waitFor();assert.equal(await unknown.isVisible(),false,'a new uncertain job must not inherit the previous missing-job acknowledgement');job.status='succeeded';await status.filter({hasText:'目标未启用'}).waitFor();behavior='normal';
    // Complete one job while its onComplete runtime request is held. The UI can
    // accept a new job during that request; its polling must resume automatically.
    await rootView.getByRole('button',{name:'创建完整备份',exact:true}).click();await preview.getByRole('button',{name:'确认创建完整备份',exact:true}).click();const priorId=job.id;
    holdInfo=true;job.status='succeeded';await status.filter({hasText:'目标未启用'}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('.diagnostic-page .diagnostic-backups button')?.disabled);
    await assertPoll(()=>heldInfoReads>0,'old terminal callback must enter the held runtime request');
    await rootView.getByRole('button',{name:'创建完整备份',exact:true}).click();const nextAccepted=page.waitForResponse(response=>new URL(response.url()).pathname==='/sniffbox/settings/apply');await preview.getByRole('button',{name:'确认创建完整备份',exact:true}).click();await nextAccepted;const nextId=job.id;
    assert.notEqual(nextId,priorId);assert.equal(JSON.parse(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-recovery-job'))).id,nextId);const countBeforeContinuation=posts.length;
    job.status='succeeded';holdInfo=false;for(const release of heldInfo.splice(0))release();
    await status.filter({hasText:'目标未启用'}).waitFor();await page.waitForFunction(()=>sessionStorage.getItem('lovestgateway-recovery-job')===null);
    assert.equal(jobReads.at(-1),nextId,'new job automatically queries after old runtime callback finishes');assert.equal(posts.length,countBeforeContinuation,'poll continuation must not replay a mutation');
    await setAppearance(page,'dark');assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark');await page.evaluate(()=>scrollTo(0,0));const desktopNav=await page.locator('#shell-nav').evaluate(nav=>{nav.scrollTop=0;return{scrollY,scrollTop:nav.scrollTop,anchors:[...nav.querySelectorAll('a[data-route]:not([hidden])')].map(a=>({route:a.dataset.route,text:a.innerText,visibility:getComputedStyle(a).visibility,opacity:getComputedStyle(a).opacity,color:getComputedStyle(a).color,fontSize:getComputedStyle(a).fontSize,top:a.getBoundingClientRect().top,height:a.getBoundingClientRect().height,left:a.getBoundingClientRect().left,right:a.getBoundingClientRect().right,width:a.getBoundingClientRect().width}))};});assert.equal(desktopNav.scrollY,0);assert.equal(desktopNav.scrollTop,0);assert.deepEqual(desktopNav.anchors.map(a=>a.route),['overview','observe','subscriptions','diagnostics','settings']);assert.ok(desktopNav.anchors.every(a=>a.text.trim().length>0&&a.visibility==='visible'&&a.opacity==='1'&&parseFloat(a.fontSize)>0&&a.color!=='transparent'&&a.color!=='rgba(0, 0, 0, 0)'&&a.height>0&&a.left>=0&&a.right<=240&&a.width>0));await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});await page.screenshot({path:path.join(root,'dist/diagnostics-dark-desktop.png')});await page.screenshot({path:path.join(root,'dist/diagnostics-dark-desktop-full.png'),fullPage:true});
    await page.setViewportSize({width:320,height:740});await page.waitForFunction(()=>document.querySelector('#shell-nav').getBoundingClientRect().right<=0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.locator('#shell-menu').click();await setAppearance(page,'light');await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('#shell-nav').getBoundingClientRect().right<=0);await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(root,'dist/diagnostics-light-mobile.png'),fullPage:true});
    for(const [name,key]of [['运行诊断','overview'],['操作记录','recent'],['备份与恢复','backups']]){await diagnosticTabs.getByRole('link',{name,exact:true}).click();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(root,'dist/diagnostics-'+key+'-mobile.png'),fullPage:true});}
    await diagnosticTabs.getByRole('link',{name:'运行诊断',exact:true}).click();assert.equal(await diagnosticTabs.getByRole('link',{name:'运行诊断',exact:true}).getAttribute('aria-current'),'page');assert.deepEqual(errors,[]);
    const evidence={syntheticOnly:true,paginatedIntegrityChecks:true,invalidBackupDisabled:true,reportAllowlisted:true,explicitConfirmation:true,mobileModalEscapeAndFocus:true,uncertainPostQueriesSameId:true,disconnectAndReloadResume:true,pendingNavigationLogoutBackUnloadGuard:true,stalePreviewRejected:true,submit401Unlocks:true,historicalCredentialReauthResumesSameId:true,acceptanceVerifiedInactiveStaged:true,workerRestartCommand:true,unknownTaskDoesNotAutoUnlock:true,unknownTaskRecoveryBlocksRelease:true,unknownTaskRechecksBeforeExplicitLocalRelease:true,unknownReviewResetForNewJob:true,newJobPollingSurvivesDelayedPriorCompletion:true,subscriptionSuccessStatusesAccurate:true,mobile320Themes:true,noXss:true,desktopNav,posts:posts.length,restorePreviews,diagnosticReads,pageErrors:errors};await fs.writeFile(path.join(root,'dist/diagnostics-browser-evidence.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence));
  }finally{await context.close();await browser.close();}
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
