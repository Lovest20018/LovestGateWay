import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryRows,inspectRouting,addCatalogRules,availability} from '../src/routing-library.js';
import {manualRuleEntries} from '../src/editor-rules.js';
import {groupIcon,iconView} from '../src/routing-icons.js';

test('automatic, manual and restored group icons use local identifiers only',()=>{
  const icon=(name,role='policy')=>groupIcon({name},role);
  assert.equal(icon('🇭🇰 香港','node'),'flag:hk');
  assert.equal(icon('JP01','node'),'flag:jp');
  assert.equal(icon('Australia','node'),'flag:au');
  assert.equal(icon('油管'),'YouTube');
  assert.equal(icon('奈飞'),'Netflix');
  assert.equal(icon('🐭 Disney+'),'Disney+');
  assert.equal(groupIcon({name:'My group'},'policy',['Disney+']),'Disney+');
  assert.equal(groupIcon({name:'日本','x-lovest-icon':'Netflix'},'node'),'Netflix');
  assert.equal(groupIcon({name:'日本','x-lovest-icon':'https://example.org'},'node'),'flag:jp');
});

test('proxy glyphs keep a stable label while artwork loads, detaches or fails',async()=>{
  let frame;
  const previous=globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame=callback=>{frame=callback;};
  const painted=Promise.withResolvers();
  const el=tag=>({tag,dataset:{},isConnected:true,replaceChildren(child){
    this.child=child;
    if(child)painted.resolve(child);
  }});
  try{
    const icon=iconView(el,'Netflix',{glyphOnly:true});
    const detached=iconView(el,'YouTube',{glyphOnly:true});
    detached.isConnected=false;
    const glyph=icon.dataset.glyph;
    assert.ok(glyph);
    assert.equal(icon.child,undefined);
    frame();
    const image=await painted.promise;
    assert.equal(icon.dataset.glyph,undefined);
    assert.equal(detached.child,undefined);
    assert.match(image.src,/^data:image\/svg\+xml/);
    image.onerror();
    assert.equal(icon.dataset.glyph,glyph);
    assert.equal(icon.child,undefined);
  }finally{
    if(previous===undefined)delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame=previous;
  }
});

const catalog={GEOSITE:['disney','category-entertainment','cn','private-test'],GEOIP:['CN']};
const library=libraryRows(catalog);
const fixture=()=>({'node-groups':[{name:'A'},{name:'a'}],rules:[{fixrule:['MATCH,DIRECT'],priority:10}]});
test('offline directory merges legacy services, Chinese aliases and local-only tags',()=>{
  assert.ok(library.services.length>=102);
  assert.deepEqual(library.services.find(s=>s.search.includes('迪士尼')).sets,['geosite:disney']);
  assert.deepEqual(library.services.find(s=>s.name==='Google').sets,['geosite:google']);
  assert.ok(library.sets.some(s=>s.name==='geosite:private-test'));
  assert.ok(!availability('geosite:private-test','meta',library.local));
  assert.equal(library.sets.length,new Set(library.sets.map(s=>s.name)).size);
});
test('invalid selection is atomic and duplicate handling preserves target case',()=>{
  const doc=fixture(),add=(keys,target)=>addCatalogRules(doc,keys,'local',target,'','after-group',library.local);
  assert.throws(()=>add(['geosite:disney','geoip:disney'],'A'));
  assert.deepEqual(doc,fixture());
  assert.equal(add(['geosite:disney','geoip:cn'],'A').added,2);
  assert.equal(add(['geosite:disney'],'A').skipped,1);
  assert.equal(add(['geosite:disney'],'a').added,1);
  assert.equal(inspectRouting(doc,catalog).summary.routeConflict,1);
  assert.deepEqual(manualRuleEntries(doc).map(e=>e.raw),['GEOSITE,disney,A','GEOIP,CN,A,no-resolve','GEOSITE,disney,a','MATCH,DIRECT']);
});
test('transitive broad rules, unknown local tags and online source collisions',()=>{
  for(const source of ['meta','bett']){
    const doc=fixture();
    doc.rules[0].fixrule.unshift('GEOSITE,category-entertainment,A','GEOSITE,missing,A');
    doc.rules.push({type:'rule-set',name:'geosite-disney',url:'https://example.org/custom.mrs',behavior:'domain',format:'mrs'});
    const add=()=>addCatalogRules(doc,['geosite:disney'],source,'a','A','after-group',library.local);
    const result=add();
    assert.equal(result.providers[0].name,'geosite-disney-Template');
    assert.equal(result.providers[0].proxy,'A');
    assert.equal(add().added,0);
    const {summary}=inspectRouting(doc,catalog);
    assert.equal(summary.routeOverlap,1);
    assert.equal(summary.missingGeo,1);
  }
});

test('access diagnostics follow active mode and rule order without changing targets',()=>{
  const check=(mode,...rules)=>{
    const doc=fixture();
    doc.rules[0].fixrule=rules;
    const analysis=inspectRouting(doc,catalog,mode);
    return [...analysis.issuesById.values()].flat().filter(i=>i.code==='accessMode').map(i=>i.message);
  };
  const direct=['GEOSITE,cn,DIRECT','GEOIP,CN,DIRECT,no-resolve','DOMAIN,test.example,DIRECT','MATCH,DIRECT'];
  assert.equal(check('fakeip',...direct).length,4);
  assert.match(check('fakeip','MATCH,DIRECT')[0],/协作模式直连流量/);
  assert.deepEqual(check('legacy',...direct),[]);
  assert.deepEqual(check('fakeip','MATCH,A'),[]);
  assert.match(check('standalone','MATCH,A')[0],/独立模式建议添加国内直连/);
  for(const rule of direct.slice(0,2))assert.deepEqual(check('standalone',rule,'MATCH,A'),[]);
  assert.deepEqual(check('standalone','MATCH,DIRECT'),[]);
  assert.deepEqual(check('standalone','MATCH,REJECT'),[]);
  assert.equal(check('standalone','MATCH,A',direct[0]).length,1);
});
