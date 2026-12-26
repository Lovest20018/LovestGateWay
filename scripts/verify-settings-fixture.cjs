const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Browser acceptance against synthetic APIs; never connects to a live gateway. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'dist/settings-ui'));
const origin = 'http://127.0.0.1:18885';
function python(code, value) {
  return JSON.parse(execFileSync(process.env.PPGW_PYTHON || 'python', ['-c',
    "import sys,json;sys.path.insert(0,'integration');" + code], {cwd: root, input: JSON.stringify(value), encoding: 'utf8'}));
}
const defaults = python("from manage_model import SCHEMA,SECRET_KEYS,public_settings;s={ns:{k:v[1] for k,v in f.items()} for ns,f in SCHEMA.items()};s['ini'].update(mode='suburl',suburl='fixture-private-source',net_rec=True);s['service']['PPGW_INTERFACE']='ens33';print(json.dumps({'settings':public_settings(s),'schema':{ns:{k:{'type':v[0],'secret':k in SECRET_KEYS,'constraints':v[2:]} for k,v in f.items()} for ns,f in SCHEMA.items()}}))", null);
const nativeUrl = 'ppsub@http://127.0.0.1/ppsub.json';
const legacyUrl = 'https://example.com/full-config?token=fixture';
const emptyConfig = {exported_at:'new-config', subs:[], 'node-groups':[], rules:[]};
const editorConfig = {exported_at:'fixture', subs:[{name:'Airport',url:'https://example.com/sub'}],
  'node-groups':[{name:'Main',subs:['all']}], rules:[{fixrule:['DOMAIN-KEYWORD,foo#bar,DIRECT','MATCH,Main']}]};

async function main() {
  const browser = await launchFixtureBrowser({...(process.platform==='win32'?{args:['--disable-gpu']}:{})});
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
    const page = await context.newPage(), errors = [], submitted = [], previews = [];
    page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('PaoPaoGateWay', JSON.stringify({clashAPIConfigs: [{secret: 'fixture-token'}]}));
      if (!localStorage.getItem('ppgw-theme')) localStorage.setItem('ppgw-theme', 'light');
    });
    const model = {...defaults, revision: 'a'.repeat(64), proxy_username: '', assets: [], source: {native_ppsub: false, local_policy: true}, mihomo_installed: true};
    const native = () => model.settings.ini.mode === 'suburl' && model.source.native_ppsub;
    let stale = false, fail = false, expireLogin = false, runningJob, polls = 0, configDelay = 0, coreFailed = true, coreLimited = false, localUpload = null, localInstalled = false, localOperations = [];
    let managementOffline=false, managementPolls=0, configReads=0, rechecks=0;
    let coreSerial=1, coreId='mihomo_1', coreRestart=false, coreReads=0, coreMutations=0, coreGate=false, coreExpired=false, coreExpireOnSubmit=false, coreSuperseded=false;
    const management={state:'unknown',policy_state:'saved_unconfirmed',recent:[],latest:null};
    model.management=management;
    model.latest_job={id:'f'.repeat(32),kind:'config',status:'failed',error:'MANAGEMENT_BUSY',created_at:1700000000,finished_at:1700000001};
    const sessions=sessionFixture({proof:()=> crypto.createHash('sha256').update('SettingsFixturePassword8').digest('hex')});
    await page.route(origin + '/**', async route => {
      const req = route.request(), target = new URL(req.url()).pathname;
      if (target === '/sniffbox/subscription/core/update') {
        assert.equal(sessions.authorized(req),true);
        const body = req.postDataJSON(); localOperations.push(body.operation);
        if (body.operation === 'begin') { localUpload = {...body, bytes: Buffer.alloc(0)}; return route.fulfill({contentType:'application/json',body:JSON.stringify({received:0,chunk_bytes:16384})}); }
        assert.equal(body.id, localUpload.id);
        if (body.operation === 'chunk') { assert.equal(body.offset, localUpload.bytes.length);localUpload.bytes=Buffer.concat([localUpload.bytes,Buffer.from(body.data,'base64')]); return route.fulfill({contentType:'application/json',body:JSON.stringify({received:localUpload.bytes.length})}); }
        assert.equal(body.operation,'commit');assert.equal(localUpload.bytes.length,localUpload.size);
        assert.equal(crypto.createHash('sha256').update(localUpload.bytes).digest('hex'),localUpload.sha256);
        localInstalled=true;coreId='mihomo_'+(++coreSerial);return route.fulfill({contentType:'application/json',body:JSON.stringify({id:coreId,status:'running',action:'install-local'})});
      }
      if (target === '/sniffbox/subscription/core/check' || target === '/sniffbox/subscription/core/rollback' || target === '/sniffbox/subscription/maintenance') {
        assert.equal(sessions.authorized(req),true);
        if (!target.endsWith('/maintenance')) { coreId='mihomo_'+(++coreSerial);coreMutations++;coreReads=0;if(coreExpireOnSubmit){coreExpired=true;coreExpireOnSubmit=false;} }
        if (target.endsWith('/maintenance') && coreRestart) {
          coreReads++;
          if (coreExpired) return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:'LOGIN_REQUIRED'})});
          if (coreReads<=2) return route.abort('failed');
          if (coreReads===3) return route.fulfill({status:503,contentType:'application/json',body:'{}'});
        }
        const data = !target.endsWith('/maintenance') ? {id:coreId,status: 'running', action: target.endsWith('/rollback')?'rollback':'check'} : {
          core: {installed_version: localInstalled ? localUpload.version : null, latest_version: coreFailed ? null : 'v1.2.3',
            selection:model.settings.maintenance.core_variant, architecture:'amd64-'+(model.settings.maintenance.core_variant==='auto'?'v3':model.settings.maintenance.core_variant), installed_architecture:localInstalled?'amd64-v1':null,
            cpu_detection:'glibc-hwcaps', selection_supported:true, variant_change_available:!coreFailed},
          operation: coreRestart ? {id:coreSuperseded?'mihomo_99999':coreId,status:coreGate?'running':'complete',action:'rollback'} : localInstalled ? {id:coreId,status:'complete',action:'install-local'} : coreLimited ? {id:coreId,status: 'failed', error: 'RELEASE_RATE_LIMITED', retry_at: 2000000000, message: '限流'} : coreFailed ? {id:coreId,status: 'failed', error: 'RELEASE_NETWORK_TIMEOUT',
            message: '连接 GitHub 超时，请检查这台 Debian 的外网连接后重试。'} : {id:coreId,status: 'complete', action: 'check'},
        };
        return route.fulfill({contentType: 'application/json', body: JSON.stringify(data)});
      }
      if (target === '/sniffbox/subscription/status') return route.fulfill({contentType: 'application/json', body: JSON.stringify({ready:true, edit_kind:'ppsub', ppsub_write_allowed:native(), base_revision:model.revision})});
      if (target === '/sniffbox/subscription/config') return route.fulfill({contentType:'application/json', body:JSON.stringify({
        config:native()?editorConfig:emptyConfig, edit_kind:'ppsub', base_revision:model.revision, settings_revision:model.revision, write_allowed:native(),
        source_details:{kind:native()?'native_ppsub':model.settings.ini.mode==='suburl'?'remote_yaml':'none',
          url:native()?nativeUrl:model.settings.ini.mode==='suburl'?legacyUrl:''},
        notice:native()?'Synthetic editor':model.settings.ini.mode==='suburl'?
          '当前使用完整 Clash 配置，本版本不再支持在线编辑完整 Clash YAML；请先在“配置来源”切换到 LovestSub。':
          '当前不是 LovestSub 模式，请先在“配置来源”切换到 LovestSub。',
      })});
      if (target.startsWith('/sniffbox/settings/')) {
        assert.equal(sessions.authorized(req),true);
        if (target === '/sniffbox/settings/gateway-update') return route.fulfill({contentType:'application/json',body:JSON.stringify({installed:{version:'0.2.1'},candidate:null,available:false,operation:null})});
        const body = req.method() === 'POST' ? req.postDataJSON() : undefined;
        let data, status = 200;
        if (target.endsWith('/recheck')) {
          assert.deepEqual(JSON.parse(route.request().postData()),{});rechecks++;
          management.state='loaded';management.verification={current:true,result:'verified',checked_at:1793863200,checks:['core_ini','service_environment','management_services']};
          data=management.verification;
        } else if (target.endsWith('/status')) {
          managementPolls++;
          if(managementOffline)return route.abort('failed');
          data={management:coreSuperseded?{...management,recent:[{id:coreId,source:'mihomo',status:coreGate?'running':'complete',action:'rollback'}]}:management,runtime:model.runtime||{status:'staged'},running_mode:model.running_mode||null,source:{local_policy:true}};
        }
        else if (target.endsWith('/config')) { configReads++; if (configDelay) await new Promise(resolve => setTimeout(resolve, configDelay)); data = model; }
        else if (target.endsWith('/preview')) {
          previews.push(body);
          if (stale) { status = 409; data = {error: 'CONFIG_REVISION_CONFLICT'}; }
          else {
            const action = body.restart || body.patch.service || body.patch.ini?.mode ? 'restart' : body.patch.ini ? 'reload' : 'none';
            data = {action, changes: structuredClone(body.patch), effects: {core: action, services: [],
              web_listen: body.patch.service?.PPGW_WEB_LISTEN, access_changed: !!body.patch.ini?.clash_web_password}};
          }
        } else if (target.endsWith('/apply')) {
          submitted.push(body); runningJob = body; polls = 0; status = 202; data = {id: body.id, status: 'queued'};
        } else if (target.includes('/jobs/')) {
          if (expireLogin) { status = 401; data = {error: 'LOGIN_REQUIRED'}; }
          else if (++polls === 1) { status = 503; data = {error: 'OPERATION_FAILED'}; }
          else if (fail) data = {id: runningJob.id, status: 'failed', error: 'APPLY_FAILED_ROLLED_BACK'};
          else {
            data = {id: runningJob.id, status: 'succeeded', result: {runtime: {status: 'running'}}};
            if (runningJob.kind === 'config') for (const [ns, fields] of Object.entries(runningJob.payload.patch)) {
              for (const [key, value] of Object.entries(fields)) {
                model.settings[ns][key] = model.schema[ns][key].secret && value ? '********' : value;
                if (ns === 'ini' && key === 'openport_auth') model.proxy_username = value.split(':', 1)[0];
              }
            }
            if (runningJob.kind === 'policy_reset') model.source.local_policy = false;
            if (runningJob.payload.source_ppsub) {
              assert.deepEqual(runningJob.payload.source_ppsub,editorConfig);
              model.source.native_ppsub = true;
            }
            if (runningJob.kind === 'asset') model.assets.push(runningJob.payload.name);
          }
        } else throw Error('Unexpected API ' + target);
        return route.fulfill({status, contentType: 'application/json', body: JSON.stringify(data)});
      }
      // The shared authenticated shell also reads its runtime capability state.
      if (target.startsWith('/sniffbox/')) return route.fulfill({contentType: 'application/json',
        body: JSON.stringify({mode:model.settings.ini.mode, clash_version:'fixture', ppsub:native()})});
      const filename = path.join(output, target === '/ui/' || target === '/ui' ? 'index.html' : path.basename(target));
      try {
        const body = await fs.readFile(filename);
        return route.fulfill({contentType: target.endsWith('.js') ? 'application/javascript' : target.endsWith('.css') ? 'text/css' : target.endsWith('.svg') ? 'image/svg+xml' : 'text/html', body});
      } catch { return route.fulfill({status: 404, body: ''}); }
    });
    const blur = async (locator, value) => { await locator.fill(value); await locator.press('Tab'); };
    const apply = async () => { await page.locator('#preview').click(); await page.locator('#preview-dialog').waitFor({state: 'visible'}); await page.locator('#apply').click(); };
    const saved = async () => {
      await page.waitForFunction(() => !sessionStorage.getItem('lovestgateway-job'));
      await page.getByText('配置已应用，运行状态验收通过。', {exact: true}).waitFor();
    };
    await sessions.install(page);
    await page.goto(origin + '/ui/gateway.html#/settings');
    await page.locator('.ppgw-management [role=status]').waitFor();
    assert.equal(await page.locator('#notice').isVisible(),false,'a historical failure must not become a current busy alert');
    const initialTab=page.getByRole('tab',{selected:true});
    const initialTabName=await initialTab.innerText();
    if(process.argv.includes('--access-mode')){
      await page.getByRole('tab',{name:'网络与出站',exact:true}).click();
      const options=page.getByRole('radiogroup',{name:'网关接入方式'});
      await page.getByText('当前沿用旧版行为（未初始化）。',{exact:false}).first().waitFor();
      const pool=page.locator('#setting-ini-fake_cidr');
      await pool.fill('198.18.0.0/15');
      await page.getByText(/该网段可保存/).waitFor();
      await pool.fill('7.0.0.0/8');
      for(const mode of ['standalone','fakeip','standalone']){
        await options.locator('input[value="'+mode+'"]').check();
        await page.locator('#preview').click();
        await page.locator('#preview-dialog').waitFor({state:'visible'});
        assert.deepEqual(previews.at(-1).patch,{service:{PPGW_ACCESS_MODE:mode}});
        assert.match(await page.locator('#preview-dialog').innerText(),mode==='fakeip'?/LovestDNS 协作/:/独立网关/);
        assert.match(await page.locator('#preview-dialog').innerText(),mode==='fakeip'?/sniffbox 接管 FakeIP DNS/:/Mihomo 接管 DNS/);
        await page.locator('#cancel-preview').click();
      }
      assert.equal(submitted.length,0);
      assert.deepEqual(errors,[]);
      console.log('Access mode selection and preview passed');
      await context.close();
      return;
    }
    await page.getByRole('tab',{name:'高级选项',exact:true}).click();
    const blockUnknown=page.getByLabel('阻断未知流量',{exact:true});
    const initialBlock=await blockUnknown.isChecked();
    await blockUnknown.setChecked(!initialBlock);
    assert.match(await page.locator('#dirty-count').textContent(),/1 项设置待应用/);
    await page.evaluate(async()=>{
      const url=performance.getEntriesByType('resource').find(entry=>entry.name.includes('/feedback.')).name;
      const {showToast}=await import(url);
      showToast('保存栏避让检查',{duration:4000});
    });
    for(const width of [390,1440]){
      await page.setViewportSize({width,height:900});
      await page.waitForFunction(()=>document.querySelector('.ui-feedback-layer')?.getBoundingClientRect().bottom<
        document.querySelector('#savebar').getBoundingClientRect().top,null,{timeout:2500});
    }
    await blockUnknown.setChecked(initialBlock);
    assert.match(await page.locator('#dirty-count').textContent(),/0 项设置待应用/);
    assert.equal(await page.locator('#savebar').isVisible(),false);
    await page.getByRole('tab',{name:initialTabName.trim(),exact:true}).click();
    const originalHeading=await page.locator('.ppgw-management [role=status]').textContent();
    const initialReads=configReads;
    const visibility=hidden=>page.evaluate(value=>{
      Object.defineProperty(document,'hidden',{configurable:true,value});
      document.dispatchEvent(new Event('visibilitychange'));
    },hidden);
    await visibility(true);
    const pausedPolls=managementPolls;
    await page.waitForTimeout(5200);
    assert.equal(managementPolls,pausedPolls);
    managementOffline=true;
    await Promise.all([page.waitForRequest('**/sniffbox/settings/status',{timeout:2000}),visibility(false)]);
    await page.getByText('运行状态暂时无法读取，正在重新连接…',{exact:true}).waitFor({timeout:15000});
    managementOffline=false;
    await page.waitForFunction(text=>document.querySelector('.ppgw-management [role=status]')?.textContent===text,originalHeading,{timeout:15000});
    assert.equal(configReads,initialReads,'status polls must not read full config');
    assert.ok(managementPolls>=2);
    const pastFailure={...model.latest_job,source:'settings',phase:'complete',updated_at:1700000001};
    management.state='saved_pending';management.recent=[pastFailure];
    model.runtime={configuration_state:'loaded',last_load_result:'success'};
    await page.locator('#reload').click();
    await page.waitForFunction(()=>document.querySelector('.ppgw-management [role=status]')?.textContent.includes('核心配置已加载'));
    assert.equal(await page.locator('#notice').isVisible(),false);
    assert.match(await page.locator('.ppgw-management [role=status]').textContent(),/核心配置已加载.*保存版本与运行状态待核对/);
    assert.doesNotMatch(await page.locator('.ppgw-management [role=status]').textContent(),/尚未确认加载|已核对当前运行配置/);
    const readsBeforeCheck=configReads;
    const aclInput=page.getByLabel('管理访问范围',{exact:true}),aclWarning=page.locator('[data-admin-acl-warning]'),savedAcl=await aclInput.inputValue();
    await aclInput.fill('');assert.equal(await aclWarning.isVisible(),true);
    await aclInput.fill('192.0.2.0/24');assert.equal(await aclWarning.isVisible(),false);
    await aclInput.fill(savedAcl);
    const draftInput=page.getByLabel('流量记录上限',{exact:true}),savedInput=await draftInput.inputValue();
    await draftInput.fill('12345');
    await page.getByRole('button',{name:'重新核对',exact:true}).click();
    assert.equal(await page.locator('.management-check-details').evaluate(node=>node.open),false);await page.locator('.management-check-details>summary').click();
    await page.getByText(/最近核对：.*通过.*网关配置、启动环境、管理服务/).waitFor();
    assert.equal(rechecks,1);assert.equal(configReads,readsBeforeCheck,'recheck must preserve the current form and drafts');
    assert.equal(await draftInput.inputValue(),'12345');await draftInput.fill(savedInput);
    assert.match(await page.locator('.ppgw-management [role=status]').textContent(),/已核对当前运行配置与管理服务/);
    await page.locator('.management-check-details>summary').click();
    management.verification={...management.verification,current:false};
    await page.waitForFunction(()=>document.querySelector('.ppgw-management')?.textContent.includes('运行状态已变化，等待重新核对'),null,{timeout:15000});
    assert.equal(await page.locator('.management-check-details').evaluate(node=>node.open),true,'stale verification details stay visible');
    await page.screenshot({path:path.join(root,'dist/historical-alert-20261105/current-state.png')});
    model.recovery_required=true;await page.locator('#reload').click();
    await page.getByText('上一次事务需要恢复。请在宿主运行 sudo lovestgw-admin recover --yes，再刷新页面。',{exact:true}).waitFor();
    model.recovery_required=false;const rechecked=page.waitForResponse(response=>new URL(response.url()).pathname==='/sniffbox/settings/config');await page.locator('#reload').click();await rechecked;
    assert.equal(await page.locator('#notice').isVisible(),false,'an actual recovery warning clears only after a new read confirms no recovery is required');
    assert.equal(await page.locator('.management-history-link').getAttribute('href'), '#/diagnostics?tab=recent');
    await page.getByRole('tab',{name:'访问与统计',exact:true}).click();
    await page.getByLabel('流量记录上限', {exact: true}).waitFor();
    assert.equal(new URL(page.url()).pathname, '/ui/');
    await page.getByRole('heading', {name:'修改管理密码',exact:true}).waitFor();
    const proxyUser=page.getByLabel('代理用户名',{exact:true}),proxyPassword=page.getByLabel('代理密码',{exact:true});
    const proxyToggle=page.getByLabel('允许局域网显式代理',{exact:true}),proxyStatus=page.locator('#proxy-auth-status');
    const proxyScope=page.getByLabel('代理访问范围',{exact:true}),originalProxyScope=await proxyScope.inputValue();
    const proxySection=page.getByRole('heading',{name:'局域网代理',exact:true}).locator('../..');
    assert.equal(await page.locator('#setting-ini-openport_auth').count(),0,'credentials use two independent inputs');
    assert.equal(await proxyPassword.getAttribute('type'),'password');
    assert.match(await page.locator('.proxy-connection').innerText(),/代理端口\s+1080/);
    assert.match(await page.locator('.proxy-connection').innerText(),/HTTP \/ SOCKS5/);
    assert.doesNotMatch(await page.locator('.proxy-connection').innerText(),/127\.0\.0\.1/,'other devices must use the gateway LAN IP');
    await proxyToggle.check();
    const previewsBeforeProxy=previews.length;
    await page.locator('#preview').click();
    assert.match(await page.locator('#notice').innerText(),/填写代理用户名和密码/);
    await proxyUser.fill('fixture-user');
    await page.getByRole('tab',{name:'维护与更新',exact:true}).click();
    await page.locator('#preview').click();
    assert.equal(await page.getByRole('tab',{name:'访问与统计',exact:true}).getAttribute('aria-selected'),'true');
    assert.equal(await proxyUser.inputValue(),'fixture-user','partial credentials survive tab changes');
    assert.match(await page.locator('#notice').innerText(),/同时填写代理用户名和密码/);
    await proxyPassword.fill('fixture:password!');
    await proxyUser.fill('invalid:name');
    await page.locator('#preview').click();
    assert.match(await page.locator('#notice').innerText(),/用户名不能包含英文冒号/);
    await page.getByRole('tab',{name:'高级选项',exact:true}).click();
    await page.locator('#preview').click();
    assert.equal(await proxyUser.inputValue(),'invalid:name','rerendering must not reinterpret a colon in the username');
    await proxyUser.fill('用'.repeat(86));
    await page.locator('#preview').click();
    assert.match(await page.locator('#notice').innerText(),/255 字节/);
    assert.equal(previews.length,previewsBeforeProxy,'invalid credentials never reach the preview API');
    await proxyUser.fill('fixture-user');
    await page.getByRole('button',{name:'显示密码',exact:true}).click();
    assert.equal(await proxyPassword.getAttribute('type'),'text');
    await page.getByRole('tab',{name:'高级选项',exact:true}).click();
    await page.getByRole('tab',{name:'访问与统计',exact:true}).click();
    assert.equal(await proxyPassword.inputValue(),'fixture:password!');
    assert.equal(await proxyPassword.getAttribute('type'),'password','draft passwords are hidden again after rerendering');
    for(const width of [320,375]){
      await page.setViewportSize({width,height:667});
      const trigger=page.locator('#preview'),modal=page.getByRole('dialog',{name:'预览应用结果'});
      await trigger.click();await modal.waitFor();
      assert.equal(await modal.evaluate(node=>{const title=node.querySelector('h2'),r=title.getBoundingClientRect();return node.matches(':modal')&&title.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true);
      await page.keyboard.press('Tab');await page.locator('#cancel-preview:focus').waitFor();
      await page.keyboard.press('Tab');await page.locator('#apply:focus').waitFor();
      await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});await page.locator('#preview:focus').waitFor();
      assert.equal(await page.locator('#shell-page-title').textContent(),'访问与统计');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#shell-menu').getBoundingClientRect().height>=40),true);
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('#preview').click();
    await page.locator('#preview-dialog').waitFor({state:'visible'});
    assert.equal(previews.at(-1).patch.ini.openport_auth,'fixture-user:fixture:password!','password colons remain intact');
    assert.doesNotMatch(await page.locator('#preview-content').innerText(),/fixture-user|fixture:password!/);
    const submittedBeforeProxy=submitted.length;
    await proxyPassword.evaluate(node=>{node.value='changed-password';node.dispatchEvent(new Event('input',{bubbles:true}));});
    await page.locator('#apply').click();
    assert.match(await page.locator('#notice').innerText(),/编辑内容已变化/);
    assert.equal(submitted.length,submittedBeforeProxy,'a stale credential preview cannot be applied');
    await proxyPassword.fill('fixture:password!');
    await apply();await saved();
    assert.deepEqual(submitted.at(-1).payload.patch.ini,{openport:true,openport_auth:'fixture-user:fixture:password!'});
    assert.equal(await proxyUser.inputValue(),'fixture-user','the saved username remains visible');assert.equal(await proxyPassword.inputValue(),'');
    assert.match(await proxyStatus.innerText(),/已保存代理账号.*留空/);
    const clearSaved=page.getByRole('button',{name:'清除已保存的代理账号',exact:true});
    assert.equal(await clearSaved.isDisabled(),true);
    assert.deepEqual(await clearSaved.evaluate(node=>{
      const style=getComputedStyle(node);
      return [style.borderTopStyle,style.backgroundColor,style.color];
    }),['dashed','rgb(241, 245, 249)','rgb(82, 96, 117)']);
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify({localStorage,sessionStorage})),/fixture-user|fixture:password!|changed-password/);
    await proxySection.screenshot({path:path.join(root,'dist/proxy-settings-desktop.png')});
    await page.setViewportSize({width:320,height:740});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.evaluate(()=>scrollTo(0,0));
    await page.screenshot({path:path.join(root,'dist/proxy-settings-mobile.png'),fullPage:true});
    await page.setViewportSize({width:1440,height:1000});
    await blur(proxyScope,'192.0.2.0/24');await apply();await saved();
    assert.equal(Object.hasOwn(submitted.at(-1).payload.patch.ini,'openport_auth'),false,'blank credentials preserve the saved account');
    await proxyPassword.fill('replacement-password');await apply();await saved();
    assert.equal(submitted.at(-1).payload.patch.ini.openport_auth,'fixture-user:replacement-password','a password-only edit retains the visible username');
    assert.equal(await proxyUser.inputValue(),'fixture-user');assert.equal(await proxyPassword.inputValue(),'');
    await proxyUser.fill('');
    await proxyPassword.fill('password-without-user');await page.locator('#preview').click();
    assert.match(await page.locator('#notice').innerText(),/同时填写代理用户名和密码/);
    await page.locator('#discard').click();
    assert.equal(await proxyUser.inputValue(),'fixture-user');assert.equal(await proxyPassword.inputValue(),'');
    await proxyUser.fill('reload-draft');
    const proxyReload=page.waitForResponse(response=>new URL(response.url()).pathname==='/sniffbox/settings/config');
    await page.locator('#reload').click();await page.getByRole('dialog',{name:'刷新配置'}).getByRole('button',{name:'放弃并刷新'}).click();await proxyReload;
    await page.waitForFunction(()=>!document.querySelector('#reload')?.disabled&&document.querySelector('#setting-proxy-username')?.value==='fixture-user');
    assert.equal(await proxyUser.inputValue(),'fixture-user');assert.equal(await proxyPassword.inputValue(),'');
    await proxyToggle.uncheck();
    await page.getByRole('button',{name:'清除已保存的代理账号',exact:true}).click();
    assert.match(await proxyStatus.innerText(),/将清除已保存的代理账号/);
    await proxyToggle.check();await page.locator('#preview').click();
    assert.match(await page.locator('#notice').innerText(),/填写代理用户名和密码/);
    await proxyToggle.uncheck();await blur(proxyScope,originalProxyScope);await apply();await saved();
    assert.equal(submitted.at(-1).payload.patch.ini.openport_auth,'');
    assert.equal(submitted.at(-1).payload.patch.ini.openport,false);
    assert.equal(await page.getByRole('button',{name:'清除已保存的代理账号',exact:true}).count(),0);
    submitted.length=0;
    await page.screenshot({path:path.join(root,'dist/password-settings-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844}); await page.waitForTimeout(400);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:path.join(root,'dist/password-settings-mobile.png'),fullPage:true});
    await page.setViewportSize({width:1440,height:1000}); await page.waitForTimeout(400);
    let shell = await page.locator('#shell-nav').elementHandle();
    const navigation = page.locator('#shell-nav');
    assert.equal(await navigation.count(), 1);
    assert.equal(await navigation.locator('a[href="#/settings"].active').count(), 1);
    await page.getByRole('tab', {name: '维护与更新', exact: true}).click();
    const variant = page.getByLabel('Mihomo CPU 型号',{exact:true});
    assert.equal(await variant.inputValue(),'auto');
    await variant.selectOption('v1');
    await page.getByRole('button', {name: '检查稳定版', exact: true}).click();
    assert.equal(await page.locator('#notice').innerText(),'请先完成当前配置操作。');
    await page.locator('#preview').click();
    await page.locator('#preview-dialog').waitFor({state:'visible'});
    assert.match(await page.locator('#preview-content').innerText(),/无需重启/);
    await page.locator('#apply').click();await saved();
    assert.equal(submitted.at(-1).payload.patch.maintenance.core_variant,'v1');
    submitted.length=0;
    await page.getByRole('tab', {name: '维护与更新', exact: true}).click();
    assert.equal(await page.getByLabel('Mihomo CPU 型号',{exact:true}).inputValue(),'v1');
    await page.getByRole('button', {name: '检查稳定版', exact: true}).click();
    await page.waitForFunction(() => document.querySelector('#notice')?.textContent.includes('RELEASE_NETWORK_TIMEOUT'));
    assert.match(await page.locator('#maintenance-state').innerText(), /未取得版本信息.*连接 GitHub 超时/);
    assert.doesNotMatch(await page.locator('#maintenance-state').innerText(), /待检查/);
    await page.waitForFunction(() => document.querySelector('#notice')?.textContent.includes('连接 GitHub 超时'));
    assert.match(await page.locator('#notice').innerText(), /连接 GitHub 超时/);
    coreLimited = true;
    await page.getByRole('button', {name: '检查稳定版', exact: true}).click();
    await page.waitForFunction(() => document.querySelector('#maintenance-state')?.textContent.includes('查询受限'));
    assert.match(await page.locator('#notice').innerText(), /已安装的 Mihomo 可继续使用/);
    assert.match(await page.locator('#notice').innerText(), /后重试/);
    coreLimited = false;
    coreFailed = false;
    await page.getByRole('button', {name: '检查稳定版', exact: true}).click();
    await page.waitForFunction(() => document.querySelector('#maintenance-state')?.textContent.includes('v1.2.3'));
    assert.equal(await page.locator('#notice').innerText(), '核心维护已完成。');
    assert.match(await page.locator('#maintenance-state').innerText(),/指定目标 amd64-v1.*可手动切换同版本 CPU 型号/);
    const localCore = page.locator('details.core-local').filter({has:page.getByLabel('Mihomo 官方 .gz 文件',{exact:true})});
    await localCore.locator('summary').click();
    const localArchive=Buffer.alloc(1024*1024+17,123), localSha=crypto.createHash('sha256').update(localArchive).digest('hex');
    await page.getByLabel('Mihomo 官方 .gz 文件',{exact:true}).setInputFiles({name:'mihomo-linux-amd64-compatible-v1.2.4.gz',mimeType:'application/gzip',buffer:localArchive});
    assert.equal(await page.getByLabel('核心版本',{exact:true}).inputValue(),'v1.2.4');
    await localCore.getByLabel('官方 SHA256',{exact:true}).fill(localSha);
    await page.getByRole('button',{name:'上传并安装 Mihomo',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#maintenance-state')?.textContent.includes('当前 Mihomo v1.2.4'));
    assert.deepEqual(localOperations,['begin',...Array(Math.ceil(localArchive.length/16384)).fill('chunk'),'commit']);
    assert.equal(await page.locator('#notice').innerText(),'核心维护已完成。');
    assert.equal(await page.getByRole('button',{name:'上传并安装 Mihomo',exact:true}).isEnabled(),true);
    // Core restarts close the same HTTP listener used by maintenance polling.
    // Recover GET failures without repeating the mutation or losing its identity.
    coreRestart=true;coreGate=true;
    const mutationsBefore=coreMutations;
    await page.getByRole('button',{name:'回退上一版本',exact:true}).click();
    await page.getByText('网关正在重启或暂时断连，正在重新连接并查询维护结果；请勿重复安装。',{exact:true}).waitFor();
    const coreRecord=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('lovestgateway-core-job')));
    assert.deepEqual(coreRecord,{id:coreId,action:'rollback'});
    assert.equal(await page.getByRole('button',{name:'回退上一版本',exact:true}).isDisabled(),true);
    assert.doesNotMatch(await page.locator('#notice').innerText(),/Failed to fetch/);
    await page.waitForFunction(()=>document.querySelector('#notice')?.textContent.includes('维护任务正在后台执行'),{},{timeout:20000});
    assert.ok(coreReads>=4);
    // Reload after the worker finished must still query the saved task.
    coreGate=false;coreSuperseded=true;
    page.once('dialog',dialog=>dialog.accept());await page.reload();
    await page.getByText('核心维护已完成。',{exact:true}).waitFor();
    shell=await page.locator('#shell-nav').elementHandle();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-core-job')),null);
    assert.equal(coreMutations,mutationsBefore+1);
    await page.getByRole('tab',{name:'维护与更新',exact:true}).click();
    // Authentication can expire during reconnect. Relogin/read recovery never resubmits.
    coreReads=0;coreGate=true;coreSuperseded=false;coreExpireOnSubmit=true;
    await page.getByRole('button',{name:'回退上一版本',exact:true}).click();
    await page.getByText('登录已失效，请重新登录；任务与未保存的修改仍保留。',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>sessionStorage.getItem('lovestgateway-core-job')));
    coreExpired=false;coreGate=false;
    await page.getByRole('button',{name:'重新登录',exact:true}).click();
    await page.locator('#reauth-panel input[type=password]').fill('SettingsFixturePassword8');
    await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();
    await page.locator('#reauth-panel').waitFor({state:'detached'});
    await page.getByText('核心维护已完成。',{exact:true}).waitFor({timeout:20000});
    assert.equal(coreMutations,mutationsBefore+2);
    coreRestart=false;coreSuperseded=false;
    await page.screenshot({path:path.join(root,'dist/mihomo-manual-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:path.join(root,'dist/mihomo-manual-mobile.png'),fullPage:true});
    await page.setViewportSize({width:1440,height:1000});
    await page.waitForTimeout(400);
    await page.getByRole('tab', {name: '访问与统计', exact: true}).click();
    await blur(page.getByLabel('流量记录上限', {exact: true}), '8999');
    await navigation.getByRole('link', {name: '订阅与策略', exact: true}).click();
    await page.getByRole('button', {name: '保存并应用', exact: true}).waitFor();
    assert.equal(await page.locator('#setting-ini-suburl').count(), 0);
    assert.equal(await shell.evaluate(node => node === document.querySelector('#shell-nav')), true);
    assert.equal(await navigation.locator('a[href="#/subscriptions"].active').count(), 1);
    await navigation.getByRole('link', {name: '系统设置', exact: true}).click();
    assert.equal(await page.getByLabel('流量记录上限', {exact: true}).inputValue(), '8999');
    await navigation.getByRole('link', {name: '概览', exact: true}).click();
    await page.getByRole('dialog',{name:'离开当前页面'}).getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(new URL(page.url()).hash, '#/settings');
    assert.equal(await page.getByLabel('流量记录上限', {exact: true}).inputValue(), '8999');
    await page.locator('#discard').click();
    await blur(page.getByLabel('流量记录上限', {exact: true}), '9000');
    await page.setViewportSize({width:1120,height:1000});
    const passwordBox=await page.getByLabel('管理密码',{exact:true}).boundingBox(),confirmationBox=await page.getByLabel('确认新管理密码',{exact:true}).boundingBox();
    assert.ok(Math.abs(passwordBox.y-confirmationBox.y)<1,'password fields align at intermediate desktop width');
    await page.screenshot({path:path.join(root,'dist/settings-password-1120.png')});await page.setViewportSize({width:1440,height:1000});
    await blur(page.getByLabel('管理密码', {exact: true}), 'seven77');
    await page.locator('#preview').click();
    await page.getByText('管理密码至少需要 8 个字符。', {exact: true}).waitFor();
    assert.equal(await page.locator('#preview-dialog').isVisible(), false);
    await blur(page.getByLabel('管理密码', {exact: true}), 'Fx8_pass');
    await page.getByRole('heading', {name: '修改管理密码', exact: true}).waitFor();
    await blur(page.getByLabel('确认新管理密码', {exact: true}), 'fixture-mismatching-password');
    await page.locator('#preview').click();
    await page.getByText('两次输入的管理密码不一致，请重新确认。', {exact: true}).waitFor();
    assert.equal(await page.locator('#preview-dialog').isVisible(), false);
    await blur(page.getByLabel('确认新管理密码', {exact: true}), 'Fx8_pass');
    await page.locator('#preview').click();
    await page.locator('#preview-dialog').waitFor({state: 'visible'});
    assert.match(await page.locator('#preview-content').textContent(), /热更新/);
    assert.doesNotMatch(await page.locator('#preview-content').textContent(), /Fx8_pass/);
    await page.locator('#apply').click(); await saved();
    assert.equal(submitted[0].payload.patch.ini.max_rec, 9000);
    assert.equal(await page.getByLabel('管理密码', {exact: true}).inputValue(), '');
    assert.equal(await page.getByLabel('确认新管理密码', {exact: true}).inputValue(), '');
    assert.equal(await page.getByLabel('流量记录上限', {exact: true}).isEnabled(), true);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /Fx8_pass/);
    stale = true;
    await blur(page.getByLabel('流量记录上限', {exact: true}), '9001');
    await page.locator('#preview').click(); await page.getByText('配置已被其他操作修改。请刷新配置后重新编辑。', {exact: true}).waitFor();
    assert.equal(await page.locator('#preview-dialog').isVisible(), false);
    stale = false; await page.locator('#discard').click();
    await page.getByRole('tab', {name: '维护与更新', exact: true}).click();
    assert.equal(await page.locator('[id^=setting-api-]').count(), 0);
    for (const label of ['检查稳定版', '安装 / 更新 Mihomo', '回退上一版本']) {
      assert.equal(await page.getByRole('button', {name: label, exact: true}).isVisible(), true);
    }
    assert.doesNotMatch(await page.locator('.ppgw-gateway').innerText(), /HomeNet|HNM/i);
    for (const title of ['网络与出站', '高级选项', '访问与统计']) await page.getByRole('tab', {name: title, exact: true}).click();
    await page.evaluate(() => scrollTo(0, 0));
    const appearance = navigation.getByRole('group', {name:'外观模式',exact:true});
    const themeSettled = color => page.waitForFunction(expected =>
      getComputedStyle(document.querySelector('.toggle-field input:checked')).backgroundColor === expected, color);
    await setAppearance(page,'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await page.locator('.ppgw-gateway').evaluate(node => getComputedStyle(node).color === getComputedStyle(document.body).color), true);
    await themeSettled('rgb(96, 165, 250)');
    await page.screenshot({path: path.join(root, 'dist/settings-unified-dark.png'), fullPage: true});
    await setAppearance(page,'light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await themeSettled('rgb(37, 99, 235)');
    await page.screenshot({path: path.join(root, 'dist/settings-unified-light.png'), fullPage: true});
    await page.setViewportSize({width: 390, height: 844});
    await page.waitForFunction(() => document.querySelector('#shell-nav').getBoundingClientRect().right <= 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({path: path.join(root, 'dist/settings-unified-mobile.png'), fullPage: true});
    await page.locator('#shell-menu').click();
    await navigation.getByRole('link', {name: '订阅与策略', exact: true}).click();
    await page.getByRole('button', {name: '保存并应用', exact: true}).waitFor();
    assert.equal(await page.locator('#setting-ini-suburl').count(), 0);
    await page.waitForFunction(() => document.querySelector('#shell-nav').getBoundingClientRect().right <= 0);
    await page.locator('#shell-menu').click();
    await navigation.getByRole('link', {name: '系统设置', exact: true}).click();
    await page.getByLabel('流量记录上限', {exact: true}).waitFor();
    await page.setViewportSize({width: 320, height: 740});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await blur(page.getByLabel('流量记录上限', {exact: true}), '8998');
    await page.locator('#savebar').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#savebar').evaluate(node => {const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight;}), true);
    await page.locator('#discard').click();
    await page.setViewportSize({width: 1440, height: 1000});
    await page.getByRole('link', {name: '订阅与策略', exact: true}).click();
    await page.getByRole('button', {name: '保存并应用', exact: true}).waitFor();
    await page.getByRole('button', {name: '恢复订阅原策略', exact: true}).click();
    await page.locator('#preview-dialog').waitFor({state: 'visible'});
    await page.locator('#apply').click(); await saved();
    assert.equal(submitted[1].kind, 'policy_reset');
    await page.getByRole('tab',{name:'配置来源',exact:true}).click();
    assert.equal(await page.locator('.source-kind').textContent(),'远程完整配置');
    assert.equal(await page.locator('.source-location').textContent(),'https://example.com/•••?•••=•••');
    await page.getByRole('link', {name: '系统设置', exact: true}).click();
    await page.getByRole('tab',{name:'网络与出站',exact:true}).click();
    await page.getByRole('heading',{name:'导入 OpenVPN 配置',exact:true}).waitFor();
    assert.equal(await page.locator('#asset-name').inputValue(),'custom.ovpn');
    assert.equal(await page.locator('#asset-file').getAttribute('accept'),'.ovpn');
    const openVpn='client\ndev tun\nremote vpn.example.invalid 1194\n';
    await page.locator('#asset-name').fill('fixture.ovpn');
    await page.locator('#asset-file').setInputFiles({name:'fixture.ovpn',mimeType:'text/plain',buffer:Buffer.from(openVpn)});
    await page.getByRole('button',{name:'导入文件',exact:true}).click();
    await page.locator('#notice').getByText(/OpenVPN 文件已保存/).waitFor();
    assert.equal(submitted[2].kind,'asset');
    assert.deepEqual(submitted[2].payload,{type:'ovpn',name:'fixture.ovpn',content:openVpn,overwrite:false});
    assert.equal(await page.getByLabel('网关出站模式',{exact:true}).inputValue(),'ovpn');
    assert.equal(await page.getByLabel('OpenVPN 文件',{exact:true}).inputValue(),'fixture.ovpn');
    await apply();await saved();
    assert.deepEqual(submitted[3].payload.patch.ini,{mode:'ovpn',ovpnfile:'fixture.ovpn'});
    await page.getByRole('link',{name:'订阅与策略',exact:true}).click();
    await page.getByRole('tab',{name:'配置来源',exact:true}).click();
    assert.equal(await page.locator('.source-kind').textContent(),'OpenVPN');
    await page.getByRole('button',{name:'切换配置来源',exact:true}).click();
    await page.locator('#source-type').waitFor();
    assert.deepEqual(await page.locator('#source-type option').allTextContents(),['LovestSub']);
    assert.equal(await page.locator('#asset-file').count(),0);
    await page.getByRole('radio',{name:'导入 LovestSub JSON 文件'}).check();
    await page.locator('#source-ppsub').setInputFiles({name:'lovestsub.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(editorConfig))});
    await page.getByText('LovestSub 文件已选中，预览并确认后才会切换来源。',{exact:true}).waitFor();
    await page.getByRole('button',{name:'预览来源切换',exact:true}).click();
    await page.locator('#preview-dialog').waitFor({state:'visible'});
    await page.locator('#apply').click();
    assert.equal(await page.locator('[data-ppsub-apply]').isDisabled(),true);
    await saved();
    assert.deepEqual(submitted[4].payload.patch.ini,{mode:'suburl',suburl:nativeUrl,fast_node:'no'});
    assert.equal(await page.locator('.source-kind').textContent(),'LovestSub');
    await page.getByRole('link',{name:'系统设置',exact:true}).click();
    await page.getByRole('tab',{name:'访问与统计',exact:true}).click();
    fail = true;
    await blur(page.getByLabel('流量记录上限', {exact: true}), '9002');
    await apply(); await page.getByText('应用验收失败，已恢复原配置。请检查网卡、监听端口和资源。', {exact: true}).waitFor();
    assert.equal(await page.getByLabel('流量记录上限', {exact: true}).isEnabled(), true);
    fail = false; expireLogin = true;
    await blur(page.getByLabel('流量记录上限', {exact: true}), '9003');
    await apply(); await page.getByText('登录已失效，请重新登录；任务与未保存的修改仍保留。', {exact: true}).waitFor();
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('lovestgateway-job')));
    assert.match(pending.id, /^[0-9a-f]{32}$/); assert.equal(Object.keys(pending).length, 3);
    expireLogin = false; await page.reload(); await saved();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('lovestgateway-job')), null);
    await page.getByRole('tab', {name: '网络与出站', exact: true}).click();
    await blur(page.getByLabel('管理页面监听', {exact: true}), '0.0.0.0:19080');
    await apply(); await page.locator('#reconnect a').waitFor();
    const reconnect = new URL(await page.locator('#reconnect a').getAttribute('href'));
    assert.equal(reconnect.origin, 'http://127.0.0.1:19080');
    assert.equal(reconnect.pathname, '/ui/');
    assert.match(reconnect.searchParams.get('job'), /^[0-9a-f]{32}$/);
    assert.equal(reconnect.hash, '#/settings?tab=network');
    // A new listener has separate origin storage. Carry only the public job ID.
    const transferred = reconnect.searchParams.get('job');
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(origin + '/ui/gateway.html?job=' + transferred + '#/settings');
    await saved();
    assert.equal(new URL(page.url()).searchParams.has('job'), false);
    await navigation.getByRole('link', {name: '概览', exact: true}).click();
    await page.locator('.ppgw-gateway').waitFor({state: 'detached'});
    await navigation.getByRole('link', {name: '系统设置', exact: true}).click();
    await page.getByLabel('流量记录上限', {exact: true}).waitFor();
    await blur(page.getByLabel('流量记录上限', {exact: true}), '9010');
    await page.goBack();
    await page.getByRole('dialog',{name:'离开当前页面'}).waitFor();
    await page.waitForURL('**/#/settings');
    await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'离开当前页面'}).waitFor({state:'hidden'});
    assert.equal(new URL(page.url()).hash, '#/settings');
    assert.equal(await page.getByLabel('流量记录上限', {exact: true}).inputValue(), '9010');
    await page.goBack();
    await page.getByRole('dialog',{name:'离开当前页面'}).getByRole('button',{name:'确认离开',exact:true}).click();
    await page.locator('.ppgw-gateway').waitFor({state: 'detached'});
    await page.goForward();await page.getByLabel('流量记录上限',{exact:true}).waitFor();
    await navigation.getByRole('link',{name:'概览',exact:true}).click();await page.locator('#overview-page').waitFor();
    await page.goBack();await page.getByLabel('流量记录上限',{exact:true}).waitFor();
    await blur(page.getByLabel('流量记录上限',{exact:true}),'9020');
    await page.goForward();await page.getByRole('dialog',{name:'离开当前页面'}).waitFor();
    await page.waitForURL('**/#/settings');await page.getByRole('dialog',{name:'离开当前页面'}).getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.getByLabel('流量记录上限',{exact:true}).inputValue(),'9020');
    await page.goForward();await page.getByRole('dialog',{name:'离开当前页面'}).getByRole('button',{name:'确认离开',exact:true}).click();
    await page.locator('.ppgw-gateway').waitFor({state:'detached'});
    // Aborting an in-flight config read must not write into the next route.
    configDelay = 500;
    await navigation.getByRole('link', {name: '系统设置', exact: true}).click();
    await page.locator('.ppgw-gateway').waitFor();
    await navigation.getByRole('link', {name: '概览', exact: true}).click();
    await page.locator('.ppgw-gateway').waitFor({state: 'detached'});
    await page.waitForTimeout(600);
    assert.deepEqual(errors, []);
    for(const tab of context.pages())await tab.unrouteAll({behavior:'ignoreErrors'});await context.close();
    console.log(JSON.stringify({syntheticOnly: true, nativeSettings: true, policyReset: true,
      nativePpsubSourceSwitch:true, openVpnUploadThenPreview:true, retryAndRelogin: true, desktopMobile: true, staleAndRollback: true, listenerReconnect: true,
      sharedShell: true, draftAcrossRoutes: true, backNavigationGuard: true, nativeModalFocusAndEscape: true, appearanceSelection: true, mobileMenu: true,
      unmountDuringFetch: true, recheckPreservesDraft:true, staleCheckDistinguished:true, coreNetworkFailureAndRetry: true, coreRestartReconnect:true, coreTaskSurvivesReload:true, coreSupersededTaskIsolation:true, coreAuthenticationReconnect:true, coreMutationNeverReplayed:true, rateLimitRetryTime: true, manualCoreChunkUpload: true, passwordConfirmation: true, eightCharacterPassword: true, sevenCharacterPasswordRejected: true, proxySeparateCredentials:true, proxyFixedPortInfo:true, proxyCredentialValidation:true, proxySavedCredentialRetention:true, proxyExplicitCredentialClear:true, proxyDraftProtection:true, proxyUsernameVisibleAfterSave:true, proxyPasswordOnlyChange:true, pageErrors: errors}));
  } finally { for(const context of browser.contexts())for(const tab of context.pages())await tab.unrouteAll({behavior:'ignoreErrors'});await browser.close(); }
}
main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
