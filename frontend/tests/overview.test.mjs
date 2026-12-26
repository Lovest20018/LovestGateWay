import test from 'node:test';
import {displayVersion} from '../src/format.js';
import {dnsHandoff,nftScopeLabel} from '../src/overview.js';

test('transparent scope distinguishes verified Telegram coverage from stale rules',()=>{
  assert.equal(nftScopeLabel('full'),'全量（豁免本地）');
  assert.equal(nftScopeLabel('fakeip:198.18.0.0/16+telegram'),'198.18.0.0/16 + Telegram');
  for(const stale of [null,undefined,'fakeip:7.0.0.0/8','fakeip:7.0.0.0/8+telegram+other'])assert.equal(nftScopeLabel(stale),'待确认');
});

test('only full development Git hashes shorten',()=>{
  assert.equal(displayVersion('dev-29cbc57'+'a'.repeat(33)),'dev-29cbc57');
  for(const value of ['dev-29cbc57','v1.19.36','a'.repeat(40),'dev-'+'Z'.repeat(40),'dev-'+'a'.repeat(41)])assert.equal(displayVersion(value),value);
});

test('LovestDNS guide separates wildcard listener, trusted upstream and route next hop',()=>{
  const data={interfaces:[{ipv4:['192.168.8.99/24']}],fakeip:{listen:'0.0.0.0:5353',cidr:'198.18.0.0/15'}};
  assert.deepEqual(dnsHandoff(data,'dashboard.test'),{lan:'192.168.8.99',endpoint:'192.168.8.99:5353',route:'目标 198.18.0.0/15 → 下一跳 192.168.8.99',warning:''});
  data.interfaces.push({ipv4:['10.0.0.1/24']});
  assert.equal(dnsHandoff(data,'dashboard.test').endpoint,'');
  data.dns={trusted:{ip:'192.168.8.99',port:5353}};
  assert.match(dnsHandoff(data,'192.168.8.99').warning,/信任 DNS/);
  data.fakeip.listen='127.0.0.1:53';
  assert.equal(dnsHandoff(data,'192.168.8.99').endpoint,'');
  assert.equal(dnsHandoff({},'').endpoint,'');
  data.fakeip={listen:'0.0.0.0:53',cidr:'7.0.0.0/8'};
  assert.equal(dnsHandoff(data,'192.168.8.99').route,'目标 7.0.0.0/8 → 下一跳 192.168.8.99');
});
import assert from 'node:assert/strict';
import {formatBytes,trafficSample,poolWindow,modeLabel,classifyOverviewAlerts,isRoutableIpv4,selectProxyHost} from '../src/overview.js';

test('mode badges distinguish LovestSub and retain unknown modes',()=>{
 assert.equal(modeLabel({mode:'suburl'}),'订阅');assert.equal(modeLabel({mode:'suburl',ppsub:true}),'LovestSub');assert.equal(modeLabel({mode:'yaml'}),'本地 YAML');assert.equal(modeLabel({mode:'future'}),'future');
});

test('overview alerts prioritize expired verification and real mismatches over unconfirmed samples',()=>{
  assert.deepEqual(classifyOverviewAlerts({
    savedManagement:{management:{verification:{checked_at:1,result:'verified',current:true}}},
    adminCidr:['192.168.1.0/24'],
  }),[]);
  const expiredVerified=classifyOverviewAlerts({
    savedManagement:{management:{verification:{checked_at:1,result:'verified',current:false}}},
    adminCidr:['192.168.1.0/24'],
  });
  assert.deepEqual(expiredVerified.map(i=>i.title),['运行核对已过期']);
  for(const code of ['RUNNING_CONFIG_MISMATCH','SERVICE_ENV_MISMATCH','SERVICE_STATE_MISMATCH']){
    const mismatch=classifyOverviewAlerts({
      savedManagement:{management:{verification:{checked_at:1,result:'unconfirmed',error:code,current:true}}},
      adminCidr:['192.168.1.0/24'],
    });
    assert.deepEqual(mismatch.map(i=>i.title),['运行配置核对存在异常'],code);
  }
  const unavailable=classifyOverviewAlerts({
    savedManagement:{management:{verification:{checked_at:1,result:'unconfirmed',error:'STATE_SAMPLE_UNAVAILABLE',current:true}}},
    adminCidr:['192.168.1.0/24'],
  });
  assert.deepEqual(unavailable.map(i=>i.title),['运行核对暂未确认']);
  const retained=classifyOverviewAlerts({
    managementReadFailed:true,
    savedManagement:{management:{verification:{checked_at:1,result:'unconfirmed',error:'RUNNING_CONFIG_MISMATCH',current:true}}},
    adminCidr:['192.168.1.0/24'],
  });
  assert.deepEqual(retained.map(i=>i.title),['管理状态暂时无法读取','运行配置核对存在异常']);
  const disconnected=classifyOverviewAlerts({pollFailed:true,adminCidr:['192.168.1.0/24']});
  assert.deepEqual(disconnected.map(i=>i.title),['无法连接网关状态接口']);
});

test('explicit proxy host selects only routable IPv4 addresses and ignores IPv6 or virtual interfaces',()=>{
  assert.equal(isRoutableIpv4('192.168.1.10'),true);
  assert.equal(isRoutableIpv4('127.0.0.1'),false);
  assert.equal(isRoutableIpv4('0.0.0.0'),false);
  assert.equal(isRoutableIpv4('169.254.1.2'),false);
  assert.equal(isRoutableIpv4('224.0.0.1'),false);
  assert.equal(isRoutableIpv4('255.255.255.255'),false);
  assert.equal(isRoutableIpv4('fd00::1'),false);
  assert.equal(selectProxyHost('192.168.1.10',[]),'192.168.1.10');
  assert.equal(selectProxyHost('fd00::1',[{name:'eth0',link:false,ipv4:['10.0.0.9/24']},{name:'eth1',link:true,ipv4:['10.0.0.2/24']}]),'10.0.0.2');
  assert.equal(selectProxyHost('fd00::1',[{name:'docker0',ipv4:['172.17.0.1/16']},{name:'tun0',ipv4:['198.18.0.1/16']},{name:'eth0',ipv4:['10.0.0.2/24']}]),'10.0.0.2');
  assert.equal(selectProxyHost('fd00::1',[{name:'docker0',ipv4:['172.17.0.1/16']},{name:'tap0',ipv4:['10.1.0.2/24']},{name:'eth0',ipv4:['169.254.1.2/16']},{name:'lo',ipv4:['127.0.0.1/8']}]),'');
  assert.equal(selectProxyHost('127.0.0.1',[{name:'eth0',ipv4:['192.168.50.1/24']}]),'192.168.50.1');
});

test('traffic rates require two valid monotonic samples and reset on core or counter changes',()=>{
  const first=trafficSample(null,{downloadTotal:1024,uploadTotal:512},1000,'first');
  assert.equal(first.downRate,null);
  const next=trafficSample(first,{downloadTotal:2048,uploadTotal:768},2000,'first');
  assert.equal(next.downRate,1024);assert.equal(next.upRate,256);
  assert.equal(trafficSample(next,{downloadTotal:2,uploadTotal:1},3000,'first').downRate,null);
  assert.equal(trafficSample(next,{downloadTotal:4096,uploadTotal:900},3000,'second').downRate,null);
  assert.equal(trafficSample(next,{downloadTotal:1},3000,'first'),null);
  const beforeClear=trafficSample(null,{downloadTotal:2048,uploadTotal:768,resetGeneration:0},2000,'first');
  const afterClear=trafficSample(beforeClear,{downloadTotal:4096,uploadTotal:900,resetGeneration:1},3000,'first');
  assert.equal(afterClear.downRate,null);
  assert.equal(trafficSample(afterClear,{downloadTotal:4196,uploadTotal:950,resetGeneration:1},4000,'first').downRate,100);
  for(const bad of [null,undefined,-1,Infinity,NaN,'1'])assert.equal(formatBytes(bad),'—');
  assert.equal(formatBytes(0,true),'0.0 B/s');assert.equal(formatBytes(1024),'1.0 KB');
});
test('pool activity never spans a counter reset and stays bounded',()=>{
  let history=[];
  for(let i=0;i<50;i++)history=poolWindow(history,{acquires:i,cold_acquires:i,discarded_dead:0,warmed:0},i*1000);
  assert.equal(history.length,40);assert.equal(history[0].cold,10);
  history=poolWindow(history,{acquires:0,cold_acquires:0,discarded_dead:0,warmed:0},51000);
  assert.equal(history.length,1);assert.deepEqual(poolWindow(history,null,52000),[]);
});
