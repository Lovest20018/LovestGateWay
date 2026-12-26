import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setupState} from '../src/overview.js';
import {sourceDefaults,initialPpsub} from '../src/source-form.js';
import {accessNames} from '../src/gateway-copy.js';

const info={mode:'suburl',clash_version:'v1.19.36',interfaces:[{ipv4:['192.0.2.10/24']}],
  dns:{owner:'sniffbox',listen:'0.0.0.0:5353',fake_cidr:'7.0.0.0/8',trusted:{ip:'1.1.1.1',port:53}}};
const status={access_mode:'fakeip',source:{native_ppsub:true}};
test('stepper reads live source and installation independently with old status fallback',()=>{
  assert.equal(accessNames.fakeip,'LovestDNS 协作');
  assert.equal(accessNames.standalone,'独立网关');
  const ready=setupState(info,status);
  assert.equal(ready.name,accessNames.fakeip);
  assert.deepEqual(ready.done,[true,true,true,true]);
  assert.equal(ready.summaries[1],'已安装 v1.19.36');
  assert.equal(ready.summaries[2],'LovestSub');
  assert.equal(setupState({...info,ppsub:false},status).summaries[2],'远程配置');
  assert.equal(setupState({...info,mode:'yaml'},status).summaries[2],'本地 YAML');
  assert.equal(setupState({...info,mode:'free'},status).count,2);
  assert.deepEqual(setupState(info,{...status,mihomo_installed:false}).done,[true,false,true,false]);
  assert.deepEqual(setupState({...info,mode:'free',clash_version:''},{access_mode:'legacy'}).done,[false,false,false,false]);
  assert.equal(setupState({...info,nft:{scope:'full'}},status).count,3);
  assert.equal(setupState({...info,dns:{...info.dns,owner:'mihomo'}},{access_mode:'standalone'}).count,4);
});
test('verification command only accepts numeric DNS parameters, flags conflicts and avoids guessed endpoints',()=>{
  assert.equal(setupState(info,status,'','192.0.2.1:1053').command,'nslookup -type=A -port=1053 www.example.com 192.0.2.1');
  assert.match(setupState(info,status,'','192.0.2.10:5353').issue,/端口冲突/);
  assert.match(setupState(info,status,'','1.1.1.1').issue,/循环解析/);
  for(const bad of ['1.1.1.1:99999','8.8.8.8 && echo test','999.0.0.0'])assert.equal(setupState(info,status,'',bad).command,'');
  assert.equal(setupState({...info,interfaces:[]},status).endpoint,'');
});
test('DC networks match the routing core and only include IPv6 when enabled',()=>{
  const rust=readFileSync(new URL('../../sniffbox/crates/sniffbox/src/ip_rules.rs',import.meta.url),'utf8');
  const cidrs=[...rust.split('TELEGRAM_CIDRS:')[1].split('];')[0].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
  assert.equal(cidrs.length,12);
  assert.deepEqual(setupState(info,status).telegram,cidrs.slice(0,8));
  assert.deepEqual(setupState(info,{...status,ipv6_enabled:true}).telegram,cidrs);
});
const rows=[{name:' A ',url:'https://example.org/a?token=test'},{name:'B',url:'http://example.org/b'}];
test('new source defaults, manual groups, smart selection and MRS rules',()=>{
  assert.equal(sourceDefaults(false,'standalone').method,'manual');
  assert.equal(sourceDefaults(true,'standalone').method,'file');
  for(const access of ['fakeip','standalone','legacy'])assert.equal(sourceDefaults(false,access).domestic,access==='standalone');
  const doc=initialPpsub(rows,true);
  assert.equal(doc.subs[0].name,'A');
  assert.deepEqual(doc['node-groups'],[{name:'默认代理',subs:[],include:['节点选择','自动选择','DIRECT']},
    {name:'节点选择',subs:['all']},{name:'自动选择',subs:['all'],smart:true}]);
  assert.deepEqual(doc.rules.slice(0,2).map(r=>[r.type,r.name,r.format,r.behavior]),[
    ['rule-set','geosite-cn','mrs','domain'],['rule-set','geoip-cn','mrs','ipcidr']]);
  assert.deepEqual(doc.rules.slice(0,2).map(r=>r.path),['/etc/config/clash/lovestsub-geosite-cn.mrs','/etc/config/clash/lovestsub-geoip-cn.mrs']);
  assert.deepEqual(doc.rules.at(-1).fixrule.slice(-3),['RULE-SET,geosite-cn,DIRECT','RULE-SET,geoip-cn,DIRECT,no-resolve','MATCH,默认代理']);
  assert.ok(doc.rules.at(-1).fixrule.includes('IP-CIDR,192.168.0.0/16,DIRECT,no-resolve'));
  assert.deepEqual(initialPpsub(rows,false).rules.map(r=>r.fixrule),[['MATCH,默认代理']]);
});
test('manual validation rejects malformed and oversized drafts without echoing URLs',()=>{
  for(const url of ['','ftp://example.org','https://x/#private','https://user:private@example.com','https://x:99999','https://x/\nprivate']){
    assert.throws(()=>initialPpsub([{name:'A',url}]),err=>!err.message.includes('private')&&err.message.includes('地址无效'));
  }
  assert.throws(()=>initialPpsub([]));
  assert.throws(()=>initialPpsub([rows[0],rows[0]]),/重复/);
  assert.throws(()=>initialPpsub([{name:' ',url:rows[0].url}]),/名称/);
  assert.throws(()=>initialPpsub(Array.from({length:200},(_,i)=>({name:String(i),url:'https://example.org/'+'a'.repeat(6000)}))),/1 MiB/);
});
