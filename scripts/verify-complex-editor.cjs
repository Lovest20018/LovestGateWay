const {sessionFixture}=require('./browser-session-fixture.cjs');
/* Large synthetic subscription documents; no deployed gateway or real providers. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.PPGW_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'dist/complex-editor-ui'));
const evidenceDir = path.resolve(process.argv[3] || path.join(root, 'dist/complex-editor-evidence'));
const origin = 'http://complex-fixture.invalid';
function python(code, value) {
  return JSON.parse(execFileSync(process.env.PPGW_PYTHON || 'python', ['-X','utf8','-c',
    "import sys,json;sys.path.insert(0,'integration');" + code],
  {cwd:root, input:JSON.stringify(value), encoding:'utf8', maxBuffer:16*1024*1024}));
}
const defaults = python("from manage_model import SCHEMA,SECRET_KEYS,public_settings;s={ns:{k:v[1] for k,v in f.items()} for ns,f in SCHEMA.items()};s['ini'].update(mode='suburl',suburl='ppsub@http://127.0.0.1/ppsub.json');print(json.dumps({'settings':public_settings(s),'schema':{ns:{k:{'type':v[0],'secret':k in SECRET_KEYS,'constraints':v[2:]} for k,v in f.items()} for ns,f in SCHEMA.items()}}))", null);
const counts = {providers:12, groups:60, rules:200, nodes:1000};
const suffix = '跨区域多机场长名称'.repeat(9) + '<img src=x onerror=alert(1)>';
const providerNames = Array.from({length:counts.providers}, (_,i)=>`机场 ${i+1} ${suffix}`);
const groupNames = Array.from({length:counts.groups}, (_,i)=>`策略组 ${i+1} ${suffix}`);
const nodeNames = Array.from({length:counts.nodes}, (_,i)=>`节点 ${i+1} ${suffix}`);
const policyAt = index=>index%4===1;
const policyCount = groupNames.filter((_,index)=>policyAt(index)).length, nodeCount = counts.groups-policyCount;
const native = {version:'PaoPaoGateWay 3.1', custom:{untouched:{credential:'hidden-extension'}},
  subs:providerNames.map((name,i)=>({name,url:`https://example.com/provider-${i}`,update_mode:i%2?'auto':'manual',update_interval:'6h',extension:{credential:`hidden-${i}`}})),
  'node-groups':groupNames.map((name,i)=>({_clash_id:`g:${i}`,name,extension:{keep:i},...(policyAt(i)?
    {subs:[],include:[groupNames[0],'DIRECT'],hidden_feature:{nested:[i]},monitor_url:'https://example.com/hidden'}:
    {subs:[providerNames[i%counts.providers]],include:['DIRECT',nodeNames[i]],keywords:[`关键词-${i}-${suffix}`],exclude_keywords:['expired']})})),
  // Native PPsub keeps manual rule text. The last group is edited without references in this fixture.
  rules:Array.from({length:counts.rules}, (_,i)=>({priority:(i+1)*10,remark:`规则 ${i+1} ${suffix}`,fixrule:[`DOMAIN,fixture-${i}.example.com,${groupNames[i%(counts.groups-1)]}`],extension:{keep:i}}))};

async function exercise(browser, width) {
  const kind = 'ppsub';
  const context = await browser.newContext({viewport:{width,height:900}, reducedMotion:'reduce'});
  const page = await context.newPage(), errors = [], unexpected = [];
  page.setDefaultTimeout(30000);
  page.on('pageerror', error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('PaoPaoGateWay',JSON.stringify({clashAPIConfigs:[{secret:'fixture-token'}]})));
  let config = structuredClone(native), posted, operation, providerPolls=0;
  const initial = structuredClone(config);
  const model = {...structuredClone(defaults),revision:'a'.repeat(64),assets:[],source:{native_ppsub:true,local_policy:false},mihomo_installed:true};
  const sessions=sessionFixture({proof:()=> 'fixture-token'});
  await page.route('**/*', async route=>{
    const request = route.request(), url = new URL(request.url()), target=url.pathname;
    const reply = (value,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
    if(url.origin!==origin){unexpected.push(request.url());return route.abort();}
    if(target.startsWith('/sniffbox/')) {
      if(target==='/sniffbox/info')return reply({mode:'suburl',ppsub:true,clash_version:'fixture'});
      if(target==='/sniffbox/settings/config')return reply(model);
      if(target==='/sniffbox/settings/status')return reply({management:{state:'loaded',recent:[]},running_mode:'suburl',source:model.source});
      if(target==='/sniffbox/subscription/status')return reply({edit_kind:kind,base_revision:model.revision,ppsub_write_allowed:true,operation});
      if(target==='/sniffbox/subscription/providers') {
        providerPolls++;
        return reply({subscriptions:providerNames.map((name,i)=>({name,nodes:80+i,result:'saved',attempted_at:1700000000,succeeded_at:1700000000,update_mode:'manual'}))});
      }
      if(target==='/sniffbox/subscription/config')return reply({edit_kind:kind,config,base_revision:model.revision,settings_revision:model.revision,write_allowed:true,node_choices:nodeNames});
      if(target==='/sniffbox/subscription/apply') {
        const body=request.postDataJSON(), submitted=body.value;
        assert.equal(body.edit_kind,kind);
        const validation=python(`
from unified_editor import validate_ppsub, editor_error_details
try:
    validate_ppsub(json.load(sys.stdin))
except ValueError as error:
    details=editor_error_details(error)
    if details is None:
        raise
    print(json.dumps({'failure':details}))
else:
    print('{}')
`,submitted);
        if(validation.failure)return reply(validation.failure,400);
        if(body.dry_run)return reply({action:'restart',editor_changed:true,changes:{},application:{action:'restart',core_active:true,services:[]}});
        posted=submitted;config=submitted;operation={status:'applied',message:'Complex fixture saved'};return reply(operation,202);
      }
      return reply({});
    }
    try {return route.fulfill({body:await fs.readFile(path.join(output,target==='/ui/'?'index.html':path.basename(target))),contentType:target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.svg')?'image/svg+xml':'text/html'});}
    catch {return route.fulfill({status:404,body:''});}
  });
  const timings = {};
  const measure = async (name, action)=>{const begin=performance.now();await action();timings[name]=Math.round(performance.now()-begin);};
  const ready=()=>page.waitForFunction(()=>document.querySelector('.source-editor')?.dataset.editorState==='loaded');
  const groups=page.locator('.groups > .item'),policies=page.locator('.policy-groups > .item');
  const noOverflow=async()=>{
    const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
    assert.ok(size.scroll<=size.width,JSON.stringify(size));
    return size;
  };
  try {
    await sessions.install(page);
    await measure('load',async()=>{await page.goto(origin+'/ui/#/subscriptions');await ready();assert.equal(await groups.count(),nodeCount);assert.equal(await policies.count(),policyCount);});
    assert.equal(await page.locator('.subs > .item').count(),counts.providers);
    await page.getByRole('button',{name:'原始文本',exact:true}).click();
    assert.equal(await page.locator('.rules > .item').count(),counts.rules);
    assert.equal(await page.locator('.source-editor img').count(),0,'long names must remain text');
    assert.equal(await page.locator('.editor-section > .item[open]').count(),4,'only the first row of each section starts expanded');
    assert.deepEqual(await page.locator('[data-group-index][open]').evaluateAll(cards=>cards.map(card=>card.dataset.groupIndex)),['1','0']);
    const save=page.locator('[data-ppsub-apply]');assert.equal(await save.isDisabled(),true);
    const jumps=page.getByRole('navigation',{name:'编辑器分区'});
    for(const [label,id] of [['订阅源','subs'],['策略组','policy-groups'],['节点组','node-groups'],['全局规则','rules']]){
      await jumps.getByRole('button',{name:label,exact:true}).click();
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.editorSection),id);
      assert.equal(new URL(page.url()).hash,'#/subscriptions');
    }
    await jumps.getByText('全部展开').click();
    assert.equal(await page.locator('details[data-group-index][open]').count(),counts.groups);
    assert.ok(await groups.last().locator('[data-field=name]').isVisible());
    await jumps.getByText('全部折叠').click();
    assert.equal(await page.locator('details[data-group-index][open]').count(),0);
    assert.equal(await page.locator('.subs > .item[open]').count(),1);
    assert.equal(await save.isDisabled(),true);
    for(const section of [groups,policies])await section.first().locator('summary').first().click();
    for(const index of [1,2]){
      const card=page.locator(`[data-group-index="${index}"]`),name=card.locator('[data-field=name]');
      // Inline renames reject empty names. Import a malformed document to exercise server-side error mapping.
      const invalid=structuredClone(initial);
      invalid['node-groups'][index].name='';
      await page.locator('.source-editor input[type=file]').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
      await page.waitForFunction(()=>!document.querySelector('[data-ppsub-apply]').disabled);
      if(await card.evaluate(node=>node.open))await card.locator(':scope > summary strong').first().click();
      await save.click();
      await card.locator('[data-field=name][aria-invalid=true]').waitFor();
      assert.equal(await name.evaluate(node=>document.activeElement===node),true);
      assert.equal(await card.locator('[data-editor-issue]').count(),1);
      await name.fill(groupNames[index]);await name.blur();assert.equal(await save.isDisabled(),true);
    }
    await policies.nth(1).getByRole('button',{name:'上移',exact:true}).click();
    assert.equal(await policies.first().locator('[data-field=name]').inputValue(),groupNames[5]);
    assert.equal(await page.locator('[data-group-index="2"] [data-field=name]').inputValue(),groupNames[2]);
    await policies.first().getByRole('button',{name:'下移',exact:true}).click();assert.equal(await save.isDisabled(),true);
    await policies.first().getByRole('button',{name:'复制',exact:true}).click();
    const policyCopy=policies.last(),copyJson=policyCopy.locator(':scope > .editor-item-content > .editor-advanced');
    assert.equal(await policyCopy.getAttribute('data-group-index'),String(counts.groups));assert.equal(await policyCopy.evaluate(node=>node.open),true);
    await copyJson.locator('summary').click();await page.waitForFunction(()=>document.querySelector('.policy-groups .item:last-of-type .editor-advanced textarea')?.value);
    const expectedCopy={...initial['node-groups'][1],name:groupNames[1]+' 副本'};
    delete expectedCopy._clash_id; // A copy must not reuse the original group's identity.
    assert.deepEqual(JSON.parse(await copyJson.locator('textarea').inputValue()),expectedCopy);
    const copyIncludes=policyCopy.getByRole('group',{name:'包含的组 / 策略',exact:true});
    await copyIncludes.locator(':scope > .btn').click();
    const choices=await copyIncludes.locator('datalist option').evaluateAll(options=>options.map(option=>option.value));
    assert.equal(choices[0],groupNames[0]);assert.equal(choices[nodeCount],groupNames[1]);assert.deepEqual(choices.slice(nodeCount+policyCount,nodeCount+policyCount+3),['DIRECT','REJECT',nodeNames[0]]);
    await policyCopy.getByRole('button',{name:'删除',exact:true}).click();await page.getByRole('dialog',{name:'删除策略组',exact:true}).getByRole('button',{name:'确认删除',exact:true}).click();assert.equal(await save.isDisabled(),true);
    await page.getByRole('button',{name:'添加策略组',exact:true}).click();
    const added=page.locator(`[data-group-index="${counts.groups}"]`);
    assert.equal(await added.getAttribute('data-group-role'),'policy');
    await added.getByRole('button',{name:'转为节点组',exact:true}).click();assert.equal(await added.getAttribute('data-group-role'),'node');
    await added.getByRole('button',{name:'转为策略组',exact:true}).click();assert.equal(await added.getAttribute('data-group-role'),'policy');
    await added.getByRole('button',{name:'删除',exact:true}).click();await page.getByRole('dialog',{name:'删除策略组',exact:true}).getByRole('button',{name:'确认删除',exact:true}).click();assert.equal(await save.isDisabled(),true);
    await groups.last().getByRole('button',{name:'复制',exact:true}).click();assert.equal(await groups.count(),nodeCount+1);assert.equal(await save.isEnabled(),true,'copying a clean row enables saving');
    const confirmDelete=page.getByRole('dialog',{name:'删除节点组',exact:true}).getByRole('button',{name:'确认删除',exact:true});
    await groups.last().getByRole('button',{name:'删除',exact:true}).click();await confirmDelete.click();assert.equal(await groups.count(),nodeCount);assert.equal(await save.isDisabled(),true,'deleting the unchanged copy restores the clean document');
    await groups.last().getByRole('button',{name:'上移',exact:true}).click();assert.equal(await save.isEnabled(),true,'moving a clean row enables saving');await groups.nth(nodeCount-2).getByRole('button',{name:'下移',exact:true}).click();assert.equal(await save.isDisabled(),true,'moving the row back restores the clean document');
    await noOverflow();
    const target=groups.last(), editedName=`Edited ${kind} ${width} ${suffix}`;
    await target.locator(':scope > summary > strong').click();
    await measure('editLastGroup',()=>target.locator('[data-field=name]').fill(editedName));
    await target.locator('[data-field=name]').blur();
    const pollBefore=providerPolls;
    await page.waitForFunction(()=>document.querySelectorAll('[data-provider-status]').length===12);
    // Observe a real timer refresh with the draft still present.
    const deadline=Date.now()+12000;
    while(providerPolls<=pollBefore&&Date.now()<deadline)await page.waitForTimeout(200);
    assert.ok(providerPolls>pollBefore,'provider polling must continue during a large edit');
    assert.equal(await target.locator('[data-field=name]').inputValue(),editedName);
    await target.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidenceDir,`${kind}-${width}-groups.png`),animations:'disabled'});
    await measure('copyLastGroup',async()=>{await target.getByRole('button',{name:'复制',exact:true}).click();assert.equal(await groups.count(),nodeCount+1);});
    const editedCard=groups.nth(nodeCount-1);
    assert.equal(await editedCard.evaluate(node=>node.open),true,'summary row actions must not collapse the edited row');assert.equal(await groups.last().evaluate(node=>node.open),true,'copied rows open for editing');
    assert.equal(await groups.last().locator('[data-field=name]').inputValue(),editedName+' 副本');
    await measure('moveCopiedGroup',async()=>{await groups.last().getByRole('button',{name:'上移',exact:true}).click();assert.equal(await groups.nth(nodeCount-1).locator('[data-field=name]').inputValue(),editedName+' 副本');});
    await measure('deleteCopiedGroup',async()=>{await groups.nth(nodeCount-1).getByRole('button',{name:'删除',exact:true}).click();await confirmDelete.click();assert.equal(await groups.count(),nodeCount);});
    const fixed=groups.last().getByRole('group',{name:'固定节点 / 组',exact:true});
    await fixed.locator(':scope > .btn').click();
    await fixed.locator('[data-field=include]').fill(nodeNames.at(-1));
    await fixed.locator('[data-field=include]').press('Tab');
    await noOverflow();
    await groups.last().getByRole('radio',{name:'自动测速',exact:true}).check();
    await groups.last().locator('[data-field=speedtest_url]').fill('https://example.com/speed');
    await groups.last().locator('[data-field=interval]').fill('900');
    await page.getByRole('tab',{name:'配置来源',exact:true}).click();
    await page.getByRole('tab',{name:'策略编辑',exact:true}).click();
    assert.equal(await groups.last().locator('[data-field=name]').inputValue(),editedName);
    const provider=page.locator('.subs > .item').nth(7);
    await provider.locator(':scope > summary > strong').click();
    await provider.getByRole('button',{name:'修改地址',exact:true}).click();await provider.locator('[data-field=url]').fill('https://example.com/edited-provider');
    await provider.locator('[data-provider-mode]').selectOption('auto');
    await provider.locator('[data-provider-interval]').fill('7h');
    await provider.scrollIntoViewIfNeeded();await noOverflow();
    await page.screenshot({path:path.join(evidenceDir,`${kind}-${width}-providers.png`),animations:'disabled'});
    await page.getByRole('button',{name:'保存并应用',exact:true}).click();
    await page.locator('#preview-dialog').waitFor({state:'visible'});await noOverflow();
    await page.locator('#apply').click();await page.getByText('Complex fixture saved',{exact:true}).waitFor();await ready();
    assert.equal(posted.subs.length,counts.providers);assert.equal(posted['node-groups'].length,counts.groups);
    assert.equal(posted['node-groups'].at(-1).name,editedName);
    assert.ok(posted['node-groups'].at(-1).include.includes(nodeNames.at(-1)));
    assert.equal(posted['node-groups'].at(-1).interval,900);
    assert.equal(posted.subs[7].url,'https://example.com/edited-provider');
    for(let i=0;i<counts.groups-1;i++)assert.deepEqual(posted['node-groups'][i],initial['node-groups'][i],'untouched group '+i);
    assert.deepEqual(posted.rules,initial.rules,'all untouched rules and priorities retained');
    assert.equal(posted.subs[7].update_interval,'7h');assert.deepEqual(posted.custom,native.custom);
    for(let i=0;i<counts.providers;i++)assert.deepEqual(posted.subs[i].extension,native.subs[i].extension);
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    return {kind,width,counts,timings,providerPolls,backendValidated:true,untouchedDataPreserved:true,copyMoveDelete:true,groupErrorsByDocumentIndex:true,tabsRetainDraft:true,longNamesAsText:true,noHorizontalOverflow:true,pageErrors:errors,unexpectedNetwork:unexpected};
  } catch(error) {
    await page.screenshot({path:path.join(evidenceDir,`failure-${kind}-${width}.png`)}).catch(()=>{});
    await fs.writeFile(path.join(evidenceDir,`failure-${kind}-${width}.json`),JSON.stringify({timings,providerPolls,errors,unexpected,error:String(error)},null,2)+'\n');
    throw error;
  } finally {for(const tab of context.pages())await tab.unrouteAll({behavior:'ignoreErrors'});await context.close();}
}
(async()=>{
  await fs.mkdir(evidenceDir,{recursive:true});
  const browser=await chromium.launch({channel:process.env.PPGW_BROWSER_CHANNEL||'chrome',headless:true});
  try {
    const results=[];
    for(const width of [1440,375,320]) {
      const result=await exercise(browser,width);results.push(result);console.log(JSON.stringify(result));
      await fs.writeFile(path.join(evidenceDir,'browser-evidence.json'),JSON.stringify({syntheticOnly:true,results},null,2)+'\n');
    }
  } finally {await browser.close();}
})().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
