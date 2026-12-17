import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {sha256} from '../src/auth.js';
import {documentModel,exported,move,groupRole,hasNodeFilters,setGroupRole,groupMode,setGroupMode,setGroupFailover,setSmartScope,setRuleType} from '../src/model.js';
import {maskUrl} from '../src/url-privacy.js';
test('subscription summaries hide path, query, userinfo, fragment and malformed credentials',()=>{
 for(const value of ['https://user:synthetic-password@example.com/path-token?key=query-token#fragment-token','not-a-url-synthetic-token','ss://synthetic-token']){
  const masked=maskUrl(value);assert.doesNotMatch(masked,/synthetic|path-token|query-token|fragment-token|user:/);
 }
 assert.match(maskUrl('https://example.com/secret'),/^https:\/\/example.com\/•••$/);
});
test('new PPsub rule providers default to automatic format detection',()=>{
 const ppsub={};
 setRuleType(ppsub,'rule-set');
 assert.deepEqual(ppsub,{type:'rule-set',url:'',behavior:'classical',format:'auto',interval:86400});
 const existing={behavior:'domain',format:'text',interval:7200};
 setRuleType(existing,'rule-set');
 assert.deepEqual(existing,{type:'rule-set',url:'',behavior:'domain',format:'text',interval:7200});
});
test('PPsub has three group modes and failover stays within manual mode',()=>{
 for(const [row,mode] of [
  [{},'manual'],[{failover:true},'manual'],[{speedtest_url:'https://example.test/204'},'speedtest'],
  [{interval:600},'speedtest'],[{smart:true,speedtest_url:'https://example.test/204',failover:true},'smart'],
 ]) assert.equal(groupMode(row),mode);

 const original={name:'Main',failover:true,monitor_url:'https://example.test/health',custom:{flag:1}};
 for(const [mode,fields] of [
  ['speedtest',{speedtest_url:'https://www.gstatic.com/generate_204',interval:600}],['smart',{smart:true}],
 ]){
  const row=structuredClone(original);
  setGroupMode(row,'manual');
  assert.deepEqual(row,original);
  setGroupMode(row,mode);
  const {failover,...retained}=original;
  assert.deepEqual(row,{...retained,...fields});
  assert.equal(groupMode(row),mode);
  setGroupMode(row,'manual');
  assert.deepEqual(row,retained);
 }
});
test('PPsub group role requires explicit empty subscriptions and no active filters',()=>{
 for(const row of [{subs:[],include:['Pool','DIRECT']},{subs:[],keywords:[],exclude_keywords:[],use_pre_proxy:false},{subs:[],pre_proxy_group:'unused'}])assert.equal(groupRole(row),'policy');
 for(const row of [{},{subs:null},{subs:['all']},{subs:['Airport']},{subs:[],keywords:['HK']},{subs:[],exclude_keywords:['expired']},{subs:[],use_pre_proxy:true}])assert.equal(groupRole(row),'node');
 for(const row of [{},{subs:[]},{subs:['all']},{include:['DIRECT'],failover:true}])assert.equal(hasNodeFilters(row),false);
 for(const row of [{subs:['Airport']},{keywords:['HK']},{exclude_keywords:['JP']},{use_pre_proxy:true},{pre_proxy_group:'DIRECT'}])assert.equal(hasNodeFilters(row),true);
});
test('group conversion preserves the shared array, ordering, identity and hidden fields',()=>{
 const hidden={_clash_id:'g:0',name:'Switch',include:['Pool'],failover:true,retries:0,monitor_url:'https://example.test/health',hidden_feature:{nested:[1,2]},extension:{opaque:{enabled:true}}};
 const original={exported_at:'fixture','node-groups':[
  {...hidden,subs:['Airport'],keywords:['HK'],exclude_keywords:['JP'],use_pre_proxy:true,pre_proxy_group:'DIRECT'},
  {name:'Pool',subs:['all'],extension:{keep:true}}, {name:'Legacy',_clash_id:'g:2'},
 ]};
 const doc=documentModel(original),[row,,legacy]=doc['node-groups'];
 setGroupRole(row,'policy');assert.equal(groupRole(row),'policy');assert.deepEqual(row,{...hidden,subs:[]});
 setGroupRole(row,'node');assert.equal(groupRole(row),'node');assert.deepEqual(row,{...hidden,subs:['all']});
 setGroupRole(legacy,'node');assert.equal(Object.hasOwn(legacy,'subs'),false);
 const result=exported(doc);
 assert.deepEqual(result['node-groups'].slice(1),original['node-groups'].slice(1));
 assert.equal(Object.hasOwn(result,'policy-groups'),false);
 assert.deepEqual(original['node-groups'][0].keywords,['HK']);
});
test('manual failover fills missing defaults and keeps health settings on disable',()=>{
 const row={name:'Manual',custom:{enabled:true}};
 setGroupFailover(row,true);
 assert.deepEqual(row,{name:'Manual',custom:{enabled:true},failover:true,
  monitor_url:'https://www.youtube.com/generate_204',expected_status:'0',retries:3});
 assert.equal(groupMode(row),'manual');

 Object.assign(row,{monitor_url:'https://example.test/check',expected_status:'204',retries:0});
 setGroupFailover(row,false);
 assert.equal(Object.hasOwn(row,'failover'),false);
 setGroupFailover(row,true);
 assert.deepEqual(row,{name:'Manual',custom:{enabled:true},failover:true,
  monitor_url:'https://example.test/check',expected_status:'204',retries:0});
});
test('HTTP LAN password hash agrees with server SHA256 UTF8',()=>{for(const value of ['', 'abc','网关管理密码','a'.repeat(1000)])assert.equal(sha256(value),createHash('sha256').update(value).digest('hex'));});
test('smart scope transitions set defaults and clean stale fields when leaving smart mode',()=>{
 const row={name:'SmartPool',subs:['all'],smart:true};
 setSmartScope(row,'single_sub','Main');
 assert.deepEqual(row,{name:'SmartPool',subs:['all'],smart:true,smart_scope:'single_sub',smart_sub:'Main',smart_fallback_other:true});
 row.smart_sensitivity='lazy';
 row.smart_fallback_other=false;
 setSmartScope(row,'per_sub','Main');
 assert.deepEqual(row,{name:'SmartPool',subs:['all'],smart:true,smart_sensitivity:'lazy',smart_scope:'per_sub'});
 setSmartScope(row,'global','Main');
 assert.deepEqual(row,{name:'SmartPool',subs:['all'],smart:true,smart_sensitivity:'lazy'});
 setGroupMode(row,'manual');
 assert.deepEqual(row,{name:'SmartPool',subs:['all']});
});
test('editing and moving preserve untouched identities, optional secrets, and unknown nested fields',()=>{const value={version:'custom',custom:{a:[1,2]},subs:[{_clash_id:'s:0',name:'test',url:'https://example.invalid',custom:{headers:['a']}}],'node-groups':[{_clash_id:'g:0',name:'a',hidden:123,monitor_url:'https://example.invalid'}],rules:[{_clash_id:'p:rules',fixrule:['MATCH,a']},{_clash_id:'rules',fixrule:['DOMAIN,a,a']}]};const doc=documentModel(value);doc.subs[0].name='renamed';move(doc.rules,0,1);setGroupMode(doc['node-groups'][0],'smart');const result=exported(doc);assert.deepEqual(result.subs[0].custom,value.subs[0].custom);assert.equal(result.subs[0]._clash_id,'s:0');assert.equal(result['node-groups'][0].hidden,123);assert.equal(result['node-groups'][0].monitor_url,'https://example.invalid');assert.equal(result.rules[1]._clash_id,'p:rules');assert.deepEqual(result.custom,value.custom);assert.equal(value.subs[0].name,'test');});
