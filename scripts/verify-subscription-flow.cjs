const {setAppearance}=require('./browser-appearance-fixture.cjs');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
/* Subscription operation model: isolated browser fixture, no live gateway writes. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||path.join(root,'dist/subscription-flow-ui'));
const screenshots=path.resolve(process.argv.find(arg=>arg.startsWith('--evidence='))?.slice(11)||path.join(root,'dist/source-form'));
const origin='http://127.0.0.1:18886';
function python(code,value){return JSON.parse(execFileSync(process.env.PPGW_PYTHON||'python',['-c',"import sys,json;sys.path.insert(0,'integration');"+code],{cwd:root,input:JSON.stringify(value),encoding:'utf8'}));}
const defaults=python("from manage_model import SCHEMA,SECRET_KEYS,public_settings;s={ns:{k:v[1] for k,v in f.items()} for ns,f in SCHEMA.items()};s['ini'].update(mode='yaml',yamlfile='custom.yaml',suburl='https://example.com/main-config');print(json.dumps({'settings':public_settings(s),'schema':{ns:{k:{'type':v[0],'secret':k in SECRET_KEYS,'constraints':v[2:]} for k,v in f.items()} for ns,f in SCHEMA.items()}}))",null);
const nativeUrl='ppsub@http://127.0.0.1/ppsub.json';
const legacyNotice='当前使用完整 Clash 配置，本版本不再支持在线编辑完整 Clash YAML；请先在“配置来源”切换到 LovestSub。';
const empty={exported_at:'new-config',subs:[],'node-groups':[],rules:[]};
const native={exported_at:'fixture',subs:[{name:'Native provider',url:'https://example.com/native'},{name:'ProviderB',url:'https://example.com/k'},{name:'ProviderC',url:'https://example.com/d'}],'node-groups':[{name:'Native group',subs:['all']}],rules:[]};
(async()=>{
  const browser=await launchFixtureBrowser();
  try{
    const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],requests=[];
    page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token'}]})));
    const model={...defaults,revision:'a'.repeat(64),assets:['custom.yaml'],source:{native_ppsub:false,local_policy:true},mihomo_installed:true};
    let operation=null,job=null,savedEditor=null,savedPpsub=null,sourceSwitched=0,manualRefreshes=0;
    const nodeCache={subscriptions:[{name:"Native provider",nodes:3,source:"cache",update_failed:true}]};
    const cache=()=>savedPpsub?nodeCache:{subscriptions:[]};
    let creating=false,expirePreview=false;
    const password='DraftFixturePassword8';
    const sessions=sessionFixture({proof:()=>require('node:crypto').createHash('sha256').update(password).digest('hex')});
    await page.route(origin+'/**',async route=>{
      const request=route.request(),target=new URL(request.url()).pathname,body=request.method()==='POST'?request.postDataJSON():null;
      const reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
      if(target.startsWith('/sniffbox/')){
        if(target==='/sniffbox/settings/config')return reply(model);
        if(target==='/sniffbox/subscription/status')return reply({ready:true,ppsub_write_allowed:!!savedPpsub,edit_kind:'ppsub',base_revision:model.revision,operation,node_cache:cache()});
        if(target==='/sniffbox/subscription/providers')return reply(cache());
        if(target==='/sniffbox/subscription/config')return reply({config:savedPpsub||empty,write_allowed:!!savedPpsub,edit_kind:'ppsub',base_revision:model.revision,
          settings_revision:model.revision,notice:savedPpsub?'Fixture native PPsub':legacyNotice,node_cache:cache()});
        if(target==='/sniffbox/settings/preview'){
          if(expirePreview){expirePreview=false;return reply({error:'LOGIN_REQUIRED'},401);}
          requests.push({target,body});
          if(model.source.local_policy&&!body.reset_source)return reply({error:'SOURCE_CONFLICT'},409);
          const action=body.source_ppsub?'restart':'none';
          return reply({action,changes:body.source_ppsub?body.patch:{},effects:{core:action,source_reset:model.source.local_policy,services:[]}});
        }
        if(target==='/sniffbox/settings/apply'){
          requests.push({target,body});job=body;
          assert.equal(body.kind,'config');
          const patch=body.payload.patch.ini;
          assert.deepEqual(patch,{mode:'suburl',suburl:nativeUrl,fast_node:'no'});
          assert.equal(body.payload.reset_source,!creating);
          Object.assign(model.settings.ini,patch);
          savedPpsub=body.payload.source_ppsub;
          if(creating)assert.deepEqual(savedPpsub,requests.at(-2).body.source_ppsub);
          else assert.deepEqual(savedPpsub,native);
          model.source.local_policy=false;model.source.native_ppsub=true;
          model.revision='b'.repeat(64);
          operation=null;sourceSwitched++;
          return reply({id:body.id,status:'queued'},202);
        }
        if(target.startsWith('/sniffbox/settings/jobs/'))return reply({id:job.id,status:'succeeded',result:{runtime:{status:'running'}}});
        if(target==='/sniffbox/subscription/apply'){
          requests.push({target,body});
          if(body.kind==='refresh_nodes'){
            assert.equal(body.settings_revision,model.revision);manualRefreshes++;
            operation={id:body.operation_id,status:'applied',kind:'refresh_nodes',message:'获取失败，已保留原节点'};
            return reply(operation,202);
          }
          assert.equal(body.kind,'editor');
          assert.equal(body.edit_kind,'ppsub');
          assert.equal(body.base_revision,model.revision);
          if(body.dry_run)return reply({action:'restart',changes:body.settings_patch,editor_changed:true,save_target:'ppsub'});
          savedEditor=body;
          savedPpsub=body.value;Object.assign(model.settings.ini,body.settings_patch.ini||{});
          operation={id:body.operation_id,status:'applied',message:'Combined fixture saved'};
          return reply(operation,202);
        }
        return reply({mode:model.settings.ini.mode,clash_version:'fixture',ppsub:model.source.native_ppsub});
      }
      try{return route.fulfill({body:await fs.readFile(path.join(output,target==='/ui/'?'index.html':path.basename(target))),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}catch{return route.fulfill({status:404,body:''});}
    });
    await sessions.install(page);
    await page.goto(origin+'/ui/#/subscriptions');
    const ready=()=>page.waitForFunction(()=>document.querySelector('.source-editor')?.dataset.editorState==='loaded');
    await ready();
    const sourceTab=page.getByRole('tab',{name:'配置来源',exact:true}),editorTab=page.getByRole('tab',{name:'策略编辑',exact:true});
    const openSource=page.getByRole('button',{name:'切换配置来源',exact:true});
    const previewSource=page.getByRole('button',{name:'预览来源切换',exact:true});
    const preview=page.locator('#preview-dialog'),confirm=page.locator('#apply');
    const save=page.getByRole('button',{name:'保存并应用',exact:true});
    await page.getByText(legacyNotice,{exact:true}).waitFor();
    assert.equal(await save.isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'导入 LovestSub',exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'添加订阅提供商',exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'备份运行 YAML',exact:true}).count(),0);
    await sourceTab.click();
    assert.equal(await page.getByRole('heading',{name:'当前配置来源',exact:true}).count(),1);
    assert.equal(await page.locator('.source-kind').textContent(),'本地 YAML');
    assert.equal(await page.locator('.source-location').textContent(),'custom.yaml');
    assert.equal(await page.getByLabel('订阅更新间隔',{exact:true}).count(),0);
    await openSource.click();
    await page.locator('#source-type').waitFor();
    assert.deepEqual(await page.locator('#source-type option').allTextContents(),['LovestSub']);
    assert.equal(await page.locator('#asset-file').count(),0);
    await page.getByRole('radio',{name:'导入 LovestSub JSON 文件'}).check();
    await previewSource.click();
    await page.getByText('请先选择有效的 LovestSub JSON 文件。',{exact:true}).waitFor();
    assert.equal(requests.length,0);
    await page.locator('#source-ppsub').setInputFiles({name:'source.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(native))});
    await page.getByText('LovestSub 文件已选中，预览并确认后才会切换来源。',{exact:true}).waitFor();
    await previewSource.click();
    await page.getByText('更换来源与现有本地策略或 LovestSub 冲突。确认清除选项后重新预览。',{exact:true}).waitFor();
    assert.equal(requests.at(-1).body.reset_source,false);
    await page.locator('#reset-source').check();
    await previewSource.click();
    await preview.waitFor({state:'visible'});
    await page.getByText('旧本地 LovestSub / 策略将清除，并包含在此次备份中。',{exact:true}).waitFor();
    assert.equal(sourceSwitched,0);
    await confirm.click();
    await page.locator('.source-kind').getByText('LovestSub',{exact:true}).waitFor();
    assert.equal(await page.locator('.source-location').textContent(),'本机 LovestSub 配置');
    assert.equal(sourceSwitched,1);

    await openSource.click();
    const invalidPreviewAt=requests.length;
    await page.locator('#source-ppsub').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('{')});
    await page.getByText('LovestSub 文件不是有效的 JSON。',{exact:true}).waitFor();
    await editorTab.click();
    await sourceTab.click();
    await previewSource.click();
    await page.getByText('请先选择有效的 LovestSub JSON 文件。',{exact:true}).waitFor();
    assert.equal(requests.length,invalidPreviewAt);
    await page.getByRole('button',{name:'取消切换',exact:true}).click();
    await openSource.click();
    await previewSource.click();
    await preview.waitFor({state:'visible'});
    const reuse=requests.at(-1).body;
    assert.equal(reuse.patch.ini.suburl,nativeUrl);
    assert.equal(Object.hasOwn(reuse,'source_ppsub'),false);
    await page.locator('#cancel-preview').click();
    await page.getByRole('button',{name:'取消切换',exact:true}).click();
    await editorTab.click();
    await ready();
    const provider=page.locator('.subs .item').first();
    await provider.locator('.row input').first().waitFor();
    assert.equal(await provider.locator('.row input').first().inputValue(),'Native provider');
    assert.equal(await provider.locator('.row input').first().isEditable(),true);
    assert.equal(await page.getByRole('button',{name:'添加订阅提供商',exact:true}).isEnabled(),true);
    assert.equal(await page.getByRole('button',{name:'导入 LovestSub',exact:true}).isEnabled(),true);
    assert.equal(await page.getByRole('button',{name:'导出编辑内容',exact:true}).isEnabled(),true);
    const providerUrl=provider.locator('[data-field=url]');
    assert.equal(await providerUrl.inputValue(),'');
    await provider.getByRole('button',{name:'显示地址',exact:true}).click();
    assert.equal(await providerUrl.inputValue(),native.subs[0].url);
    await provider.getByRole('button',{name:'修改地址',exact:true}).click();
    await providerUrl.fill('https://example.com/updated-native');

    await sourceTab.click();
    await openSource.click();
    const beforeDirtyPreview=requests.length;
    await previewSource.click();
    await page.getByText('请先保存或放弃当前编辑，再切换配置来源。',{exact:true}).waitFor();
    assert.equal(requests.length,beforeDirtyPreview);
    await page.getByRole('button',{name:'取消切换',exact:true}).click();
    await editorTab.click();
    const health=page.locator('.monitor [data-field="enable"]').first();
    await health.check();
    if(!await page.locator('.editor-schedule').evaluate(node=>node.open))await page.locator('.editor-schedule > summary').click();
    const interval=page.getByLabel('订阅更新间隔',{exact:true});
    await interval.fill('7h');await interval.press('Tab');
    await save.click();
    await preview.waitFor({state:'visible'});
    assert.equal(savedEditor,null);
    await confirm.click();
    await page.getByText('Combined fixture saved',{exact:true}).waitFor();
    await ready();
    assert.equal(savedEditor.settings_patch.ini.subtime,'7h');
    assert.equal(savedEditor.value.global_monitor.enable,true);
    assert.equal(savedEditor.value.subs[0].url,'https://example.com/updated-native');
    if(!await page.locator('.editor-schedule').evaluate(node=>node.open))await page.locator('.editor-schedule > summary').click();
    const manual=page.getByLabel('全局默认仅手动更新',{exact:true});
    await manual.check();
    assert.equal(await page.getByLabel('订阅更新间隔',{exact:true}).count(),0);
    await page.getByRole('button',{name:'更新全部订阅',exact:true}).click();
    await page.getByText('请先保存或放弃当前编辑，再更新订阅节点。',{exact:true}).waitFor();
    assert.equal(manualRefreshes,0);
    await page.getByRole('button',{name:'保存并应用',exact:true}).click();
    await page.locator('#preview-dialog').waitFor({state:'visible'});await page.locator('#apply').click();
    await page.getByText('Combined fixture saved',{exact:true}).waitFor();await ready();
    assert.equal(savedEditor.settings_patch.ini.subtime,'manual');
    assert.equal(await manual.isChecked(),true);
    await page.getByRole('button',{name:'更新全部订阅',exact:true}).click();
    await page.getByText('获取失败，已保留原节点',{exact:true}).waitFor();await ready();
    assert.equal(manualRefreshes,1);
    assert.match(await page.locator('[data-node-cache]').textContent(),/已保存 3 个节点.*获取失败/);
    const firstMode=page.getByLabel('Native provider 更新方式',{exact:true});
    await firstMode.selectOption('manual');
    await page.locator('.subs > .item').nth(1).locator(':scope > summary').click();
    await page.getByLabel('ProviderB 更新方式',{exact:true}).selectOption('auto');
    await page.getByLabel('ProviderB 自动更新间隔',{exact:true}).fill('0d');
    await page.getByRole('button',{name:'保存并应用',exact:true}).click();
    await page.getByText('机场自动更新间隔请填写 30m、6h、1d 等有效值。',{exact:true}).waitFor();
    await page.getByLabel('ProviderB 自动更新间隔',{exact:true}).fill('1d');
    await page.locator('.subs > .item').nth(2).locator(':scope > summary').click();
    await page.getByLabel('ProviderC 更新方式',{exact:true}).selectOption('auto');
    await page.getByLabel('ProviderC 自动更新间隔',{exact:true}).fill('1d');
    await page.getByRole('button',{name:'更新此订阅：Native provider',exact:true}).click();
    await page.getByText('请先保存或放弃当前编辑，再更新订阅节点。',{exact:true}).waitFor();
    assert.equal(manualRefreshes,1);
    await page.getByRole('button',{name:'保存并应用',exact:true}).click();
    await page.locator('#preview-dialog').waitFor({state:'visible'});await page.locator('#apply').click();
    await page.getByText('Combined fixture saved',{exact:true}).waitFor();await ready();
    assert.equal(savedEditor.value.subs[0].update_mode,'manual');
    assert.equal(savedEditor.value.subs[1].update_interval,'1d');
    assert.equal(await firstMode.inputValue(),'manual');
    assert.equal(await page.getByLabel('ProviderB 更新方式',{exact:true}).inputValue(),'auto');
    await page.locator('.subs .item').nth(1).getByRole('button',{name:'上移',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.subs .item .row input')?.value==='ProviderB');
    assert.equal(await page.locator('.subs .item [data-provider-mode]').first().inputValue(),'auto');
    assert.equal(await page.locator('.subs .item [data-provider-mode]').nth(1).inputValue(),'manual');
    await page.locator('.subs .item').nth(0).getByRole('button',{name:'下移',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.subs .item .row input')?.value==='Native provider');
    await page.getByRole('button',{name:'更新此订阅：Native provider',exact:true}).click();
    await page.getByText('获取失败，已保留原节点',{exact:true}).waitFor();await ready();
    assert.equal(manualRefreshes,2);
    assert.deepEqual(requests.filter(row=>row.body.kind==='refresh_nodes').at(-1).body.providers,['Native provider']);
    await page.screenshot({path:path.join(root,'dist/manual-subscriptions-desktop.png'),fullPage:true,animations:'disabled'});

    await page.setViewportSize({width:390,height:844});
    await page.addStyleTag({content:'* { content-visibility: visible !important; }'});
    await page.screenshot({path:path.join(root,'dist/manual-subscriptions-mobile.png'),fullPage:true,animations:'disabled'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    // Fresh unit with no local file. Verify both default policies and keep URL drafts in memory only.
    await fs.mkdir(screenshots,{recursive:true});
    creating=true;savedPpsub=null;operation=null;model.source.native_ppsub=false;
    model.settings.ini.mode='free';
    for(const access of ['fakeip','standalone']){
      model.settings.service.PPGW_ACCESS_MODE=access;
      sessions.reset();await page.goto(origin+'/ui/?'+access+'#/subscriptions?tab=source');
      await ready();
      await page.locator('#source-domestic').waitFor();
      assert.equal(await page.locator('#source-domestic').isChecked(),access==='standalone');
      assert.equal(await page.locator('.source-row').count(),1);
      assert.equal(await page.getByRole('radio',{name:'手动添加订阅地址'}).isChecked(),true);
    }
    const firstUrl=page.locator('#source-url-0'),sample='https://example.org/sub?token=private-sample';
    await firstUrl.fill('https://user:private-sample@example.org');
    const before=requests.length;
    await previewSource.click();
    await page.locator('#notice').filter({hasText:'地址无效'}).waitFor();
    assert.equal(requests.length,before);
    await firstUrl.fill(sample);
    assert.equal(await firstUrl.getAttribute('type'),'password');
    const add=page.getByRole('button',{name:'＋ 添加订阅'});
    await add.click();await add.click();
    await page.getByRole('button',{name:'删除第 3 条订阅'}).click();
    await page.locator('#source-name-1').fill('备用订阅');
    await page.locator('#source-url-1').fill('https://example.net/sub');
    await editorTab.click();await sourceTab.click();
    assert.equal(await firstUrl.inputValue(),sample);
    expirePreview=true;
    await previewSource.click();
    await page.getByRole('button',{name:'重新登录并保留编辑'}).click();
    await page.locator('#reauth-panel').getByLabel('管理密码',{exact:true}).fill(password);
    await page.locator('#reauth-panel').getByRole('button',{name:'登录',exact:true}).click();
    await page.locator('#reauth-panel').waitFor({state:'detached'});
    assert.equal(await firstUrl.inputValue(),sample);
    await page.waitForFunction(()=>!document.querySelector('.source-form .btn-brand')?.disabled);
    for(const theme of ['light','dark']){
      await page.setViewportSize({width:1440,height:960});
      await setAppearance(page,theme);
      for(const width of [1440,320]){
        await page.setViewportSize({width,height:960});
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:path.join(screenshots,'manual-'+theme+'-'+width+'.png'),fullPage:true,animations:'disabled'});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.equal(await page.locator('.source-form').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      }
    }
    await previewSource.click();await preview.waitFor();
    const created=requests.at(-1).body.source_ppsub;
    assert.equal(created.subs.length,2);
    assert.equal(created.subs[0].url,sample);
    assert.equal(created.rules.filter(r=>r.format==='mrs').length,2);
    assert.equal(created.rules.at(-1).fixrule.at(-1),'MATCH,默认代理');
    assert.equal(python("from unified_editor import validate_ppsub;print(validate_ppsub(json.load(sys.stdin)).decode())",created).subs.length,2);
    assert.doesNotMatch(await preview.innerText(),/private-sample/);
    await confirm.click();
    await page.waitForURL(url=>url.hash==='#/subscriptions?tab=editor');
    await ready();
    assert.equal(await page.locator('.subs .item .row input').first().inputValue(),'默认订阅');
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/private-sample/);
    assert.equal(sourceSwitched,2);
    assert.deepEqual(errors,[]);
    const evidence={syntheticOnly:true,manualCreation:true,manualReauth:true,automaticEditor:true,legacyYamlEditorLocked:true,dirtySourceSwitchGuard:true,backupResetPreview:true,migratedToNativePpsub:true,reusedSavedPpsub:true,combinedEditorAndSchedule:true,capabilitiesAfterSourceChange:true,manualScheduleSaved:true,perProviderPlansSaved:true,invalidIntervalRejected:true,reorderedPlansBoundToProvider:true,targetedRefresh:true,manualRefreshDraftGuard:true,failedRefreshRetainsNodeStatus:true,sourceSwitches:sourceSwitched,pageErrors:errors};
    await fs.writeFile(path.join(root,'dist/subscription-flow-browser-evidence.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence));
    await context.close();
  }finally{await browser.close();}
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
