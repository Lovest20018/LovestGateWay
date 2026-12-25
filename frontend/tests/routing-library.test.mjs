import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryRows,inspectRouting,addCatalogRules,availability} from '../src/routing-library.js';
import {manualRuleEntries} from '../src/editor-rules.js';
import {groupIcon} from '../src/routing-icons.js';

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
