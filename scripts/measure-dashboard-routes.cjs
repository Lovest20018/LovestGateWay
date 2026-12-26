// Cold, isolated browser contexts. Count actual /ui/ files, using shipped gzip
// sizes when available and the original bytes for already compressed fonts.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {sessionFixture,launchFixtureBrowser}=require('./browser-session-fixture.cjs');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.argv[2]||path.join(root,'frontend/dist'));
const {assets,precompressed}=JSON.parse(fs.readFileSync(path.join(output,'manifest.json')));
const labels=new Map(Object.entries(assets).map(([label,name])=>[name,label]));
const defaults=JSON.parse(execFileSync(process.env.PPGW_PYTHON||'python',['-c',"import sys,json;sys.path.insert(0,'integration');from manage_model import SCHEMA,SECRET_KEYS,public_settings;s={ns:{k:v[1] for k,v in f.items()} for ns,f in SCHEMA.items()};print(json.dumps({'settings':public_settings(s),'schema':{ns:{k:{'type':v[0],'secret':k in SECRET_KEYS,'constraints':v[2:]} for k,v in f.items()} for ns,f in SCHEMA.items()}}))"],{cwd:root,encoding:'utf8'}));
const config={subs:[],rules:[{fixrule:['MATCH,Netflix']}],'node-groups':[{name:'Netflix',subs:[],include:['DIRECT']}]};
const revision='fixture-revision',source={native_ppsub:true,local_policy:false};
const responses={
  '/sniffbox/settings/config':{...defaults,revision,source,assets:[],mihomo_installed:true,running_mode:'suburl'},
  '/sniffbox/settings/status':{access_mode:'fakeip',management:{state:'loaded',recent:[]},source},
  '/sniffbox/subscription/config':{config,base_revision:revision,settings_revision:revision,edit_kind:'ppsub',write_allowed:true},
  '/sniffbox/subscription/status':{ready:true,edit_kind:'ppsub',ppsub_write_allowed:true,base_revision:revision},
  '/sniffbox/proxies':{mode:'rule',proxies:{GLOBAL:{type:'Selector',all:['Netflix'],now:'Netflix'},Netflix:{type:'Selector',all:['DIRECT'],now:'DIRECT'},DIRECT:{type:'Direct'}}},
};
const ready={setup:'#setup-page .setup-panel',overview:'#overview-page [data-field=cpu-model]',proxies:'#proxies-page .routing-icon',
  settings:'#content input',subscriptions:'.source-editor .routing-icon-button'};
function totals(files){
  const size=file=>fs.statSync(path.join(output,file)).size;
  return {count:files.length,raw:files.reduce((sum,file)=>sum+size(file),0),
    gzip:files.reduce((sum,file)=>sum+size(precompressed[file]||file),0)};
}

async function measure(browser,route){
  const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
  page.setDefaultTimeout(10000);
  const errors=[],files=new Set(),icons=Promise.withResolvers();
  page.on('pageerror',error=>errors.push(error.message));
  // Hold only dynamic icon requests. On the baseline the static import blocks first render.
  const deferred=fs.readFileSync(path.join(output,assets['routing-icons.js']),'utf8').includes('import(');
  await page.route('**/*',async request=>{
    const url=new URL(request.request().url()),target=url.pathname;
    if(target.startsWith('/ui/')){
      const file=target==='/ui/'?'index.html':path.basename(target);
      if(deferred&&file===assets['routing-icons-data.js'])await icons.promise;
      files.add(file);
      return request.fulfill({path:path.join(output,file)});
    }
    return request.fulfill({json:responses[target]||{mode:'suburl',ppsub:true,version:'fixture',
      clash_version:'fixture',uptime:123,cpu:{model:'Fixture'},interfaces:[]}});
  });
  await sessionFixture().install(page);
  try{
    await page.goto('http://fixture.invalid/ui/#/'+route);
    await page.locator(ready[route]).first().waitFor();
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    const initial=[...files];
    if (['settings','proxies','overview'].includes(route)) {
      for (const asset of ['setup.js','source-form.js','editor.js','routing-data.js']) {
        assert.ok(!initial.includes(assets[asset]),route+' loads '+asset+' prematurely');
      }
    }
    if(deferred&&['proxies','subscriptions'].includes(route)){
      const badge=page.locator('.routing-icon').first();
      assert.ok(await badge.evaluate(node=>node.dataset.glyph||node.textContent));
      assert.ok(!initial.includes(assets['routing-icons-data.js']));
    }
    icons.resolve();
    if(['proxies','subscriptions'].includes(route))await page.locator('.routing-icon img').first().waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({route,initial:totals(initial),settled:totals([...files]),
      files:initial.map(file=>labels.get(file)||file).sort()}));
  }finally{icons.resolve();await page.close();}
}
(async()=>{
  const browser=await launchFixtureBrowser();
  try{for(const route of Object.keys(ready))await measure(browser,route);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
