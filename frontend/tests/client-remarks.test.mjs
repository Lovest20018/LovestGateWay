import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceFilterOptions,recordName,canEditRecord,normalizeClientIp,splitHostPort,remarkFor,formatClient,formatSourceDisplay,formatSourceTitle,clientSearchText,
  clientFilterOptions,matchingRemarkDevices,groupClientAddresses,logSourceIp,replaceLogSourceIp,replaceLogAnsiSegments,getClientDeviceIndex,getClientRemarks,loadClientRemarks,
  saveClientRemark,saveDeviceRemark,clearClientRemarksCache,subscribeClientRemarks,
} from '../src/client-remarks.js';
import {connectionRow,connectionTracker,filterConnections} from '../src/connection-model.js';
import {trafficSnapshot,aggregateTraffic,distributions,filterTraffic,sortTraffic} from '../src/traffic-model.js';
import {ansiSegments,logBuffer,logEvent} from '../src/log-model.js';

const remarks={'192.0.2.1':'客厅电视','192.0.2.10':'客厅电视','2001:db8::2':'Office $& [TV]'};

test('normalizes strict IP literals and splits raw endpoints',()=>{
  for(const [raw,expected] of [
    [' 192.0.2.1 ','192.0.2.1'],[' [2001:0DB8:0:0:0:0:0:2] ','2001:db8::2'],
    ['::FFFF:192.0.2.1','192.0.2.1'],['[::ffff:c000:0201]','192.0.2.1'],['::192.0.2.1','::c000:201'],
  ])assert.equal(normalizeClientIp(raw),expected);
  for(const raw of ['192.000.2.1','192.0.2.256','[192.0.2.1]','192.0.2.1:443','[::1]:443','fe80::1%eth0','example.com','[::1','::ffff:192.00.2.1',null])assert.equal(normalizeClientIp(raw),'');
  assert.deepEqual(splitHostPort(' 192.0.2.1:32100 '),{ip:'192.0.2.1',port:'32100'});
  assert.deepEqual(splitHostPort('[2001:DB8::2]:443'),{ip:'2001:DB8::2',port:'443'});
  assert.deepEqual(splitHostPort('2001:DB8::2'),{ip:'2001:DB8::2',port:''});
  assert.deepEqual(splitHostPort('192.0.2.1:65536'),{ip:'192.0.2.1:65536',port:''});
});

test('source cells show the remark alone and retain the raw endpoint in the tooltip and search',()=>{
  assert.equal(remarkFor('::ffff:192.0.2.1',remarks),'客厅电视');
  assert.equal(formatClient('',remarks),'-');
  assert.equal(formatClient('2001:DB8::4',remarks),'2001:DB8::4');
  assert.equal(formatSourceDisplay('::ffff:192.0.2.1',32100,remarks),'客厅电视');
  assert.equal(formatSourceTitle('::ffff:192.0.2.1','32100',remarks),'客厅电视 · [::ffff:192.0.2.1]:32100');
  assert.equal(formatSourceDisplay('2001:DB8::1','443',remarks),'[2001:DB8::1]:443');
  assert.equal(formatSourceDisplay('[2001:DB8::1]','443',remarks),'[2001:DB8::1]:443');
  assert.equal(formatSourceDisplay('2001:DB8::1','',remarks),'2001:DB8::1');
  assert.equal(formatSourceTitle('192.0.2.2','0',remarks),'192.0.2.2:0');
  assert.equal(clientSearchText('2001:0DB8::2',remarks,'extra'),'Office $& [TV] 2001:0DB8::2 2001:db8::2 extra');
  assert.deepEqual(new Map(clientFilterOptions(['::ffff:192.0.2.1','192.0.2.1','192.0.2.10','[2001:DB8::2]','invalid'],remarks)),new Map([
    ['192.0.2.1','客厅电视 (192.0.2.1)'],['192.0.2.10','客厅电视 (192.0.2.10)'],['2001:db8::2','Office $& [TV]'],
  ]));
});

test('a new device remark matches all stored names after trimming and folding case',()=>{
  const devices=[
    {id:1,remark:'Media Room',ips:['192.0.2.1','2001:db8::2']},
    {id:2,remark:'MEDIA ROOM',ips:['192.0.2.2']},
    {id:3,remark:'Media Room TV',ips:['192.0.2.3']},
    {id:null,remark:'Media Room',ips:['192.0.2.4']},
  ];
  assert.deepEqual(matchingRemarkDevices(devices,'  media ROOM  '),devices.slice(0,2));
  assert.deepEqual(matchingRemarkDevices(devices,'media'),[]);
});

test('connection and traffic search, filtering and sorting include remark and raw IP',()=>{
  const raw=['192.0.2.1','192.0.2.10','2001:DB8::2'],display={'192.0.2.1':'Zoo','192.0.2.10':'Zoo','2001:db8::2':'Alpha'};
  const connections=raw.map((sourceIP,i)=>connectionRow({id:String(i),metadata:{sourceIP,sourcePort:2000+i}}));
  const traffic=trafficSnapshot(raw.map(client=>({client})));
  assert.deepEqual(filterConnections(connections,{query:'zoo',remarks:display}).map(row=>row.id),['0','1']);
  assert.deepEqual(filterConnections(connections,{filters:{source:'192.0.2.1'},remarks:display}).map(row=>row.id),['0']);
  assert.deepEqual(filterConnections(connections,{query:'[2001:DB8::2]:2002',remarks:display}).map(row=>row.id),['2']);
  assert.deepEqual(filterConnections(connections,{sort:'source',direction:1,remarks:display}).map(row=>row.id),['2','0','1']);
  for(const query of ['Alpha','2001:DB8::2'])assert.deepEqual(filterTraffic(traffic,{query,remarks:display}).map(row=>row.client),[raw[2]]);
  assert.deepEqual(filterTraffic(traffic,{filters:{client:'192.0.2.1'},remarks:display}).map(row=>row.client),[raw[0]]);
  assert.deepEqual(sortTraffic(traffic,'client',1,display).map(row=>row.client),[raw[2],raw[0],raw[1]]);
});

test('core log substitution leaves targets alone, including later arrows, and preserves ANSI style',()=>{
  const source='[TCP] 192.0.2.1:443 --> 192.0.2.10:443 -> [2001:DB8::2]:443';
  assert.equal(replaceLogSourceIp(source,remarks),'[TCP] 客厅电视 --> 192.0.2.10:443 -> [2001:DB8::2]:443');
  assert.equal(replaceLogSourceIp('[UDP] [2001:DB8::2]:54321 -> example.test:443',remarks),'[UDP] Office $& [TV] -> example.test:443');
  assert.equal(logSourceIp('[UDP] [::ffff:192.0.2.1]:54321 -> example.test:443'),'192.0.2.1');
  assert.equal(replaceLogSourceIp('192.0.2.1 -> 192.0.2.10:443',remarks),'客厅电视 -> 192.0.2.10:443');
  for(const line of ['[debug] destination 192.0.2.1','host:443 -> 192.0.2.1:443 --> 192.0.2.10:443','192.0.2.9 -> 192.0.2.1:443','unexpected token 192.0.2.1 -> 192.0.2.10'])assert.equal(replaceLogSourceIp(line,remarks),line);

  const raw='\x1b[33m192.0.2.1\x1b[0m \x1b[90mUDP ->\x1b[0m \x1b[36m192.0.2.1:443\x1b[0m';
  const segments=ansiSegments(raw),display=replaceLogAnsiSegments(segments,remarks);
  assert.deepEqual(display,[{...segments[0],text:'客厅电视',title:'192.0.2.1'},...segments.slice(1)]);
  const split=ansiSegments('[TCP] \x1b[33m192.0.2.1\x1b[31m:32100 -->\x1b[0m example.test:443');
  const changed=replaceLogAnsiSegments(split,remarks);
  assert.equal(changed.map(part=>part.text).join(''),'[TCP] 客厅电视 --> example.test:443');
  assert.equal(changed[1].fg,split[1].fg);
  assert.equal(changed[1].title,'192.0.2.1:32100');
  assert.equal(changed[2].fg,split[2].fg);
  const buffer=logBuffer();buffer.append([logEvent({msg:source,source:'clash'})]);
  for(const query of ['客厅电视','192.0.2.1:443','192.0.2.10:443'])assert.equal(buffer.filter({query,remarks})[0].text,source);
});

test('remarks cache tolerates an older backend and reports unauthorized responses',async t=>{
  clearClientRemarksCache();t.after(clearClientRemarksCache);
  const responses=[new Response(null,{status:404}),Response.json({}),new Response(null,{status:401})];
  const fetch=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'/sniffbox/client-remarks?view=devices');assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');
    return responses.shift();
  });
  assert.deepEqual(await loadClientRemarks(),{});
  assert.deepEqual(await loadClientRemarks(),{});assert.equal(fetch.mock.callCount(),1);
  assert.deepEqual(await loadClientRemarks({force:true}),{});
  let called=0;
  await assert.rejects(loadClientRemarks({force:true,onUnauthorized:()=>called++}),{code:'UNAUTHORIZED'});
  assert.equal(called,1);
});

test('serialized saves and cache clearing cannot publish stale remarks',async t=>{
  clearClientRemarksCache();t.after(clearClientRemarksCache);
  const stale=Promise.withResolvers(),started=Promise.withResolvers(),writes=[],values={},updates=[];
  const unsubscribe=subscribeClientRemarks(value=>updates.push(value));t.after(unsubscribe);
  let later;
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    if(options.method!=='POST'){
      if(later)return later.promise;
      started.resolve();return stale.promise;
    }
    const {ip,remark}=JSON.parse(options.body);writes.push([ip,remark]);
    if(remark)values[ip]=remark;else delete values[ip];
    return Response.json({ip,remark:remark??'',remarks:values});
  });
  const initialRead=loadClientRemarks();await started.promise;
  const first=saveClientRemark('[::FFFF:192.0.2.1]',' 客厅电视 '),second=saveClientRemark('2001:DB8::2','Office');
  await Promise.all([first,second]);
  stale.resolve(Response.json({remarks:{'192.0.2.1':'old'}}));await initialRead;
  assert.deepEqual(writes,[['192.0.2.1','客厅电视'],['2001:db8::2','Office']]);
  assert.deepEqual(getClientRemarks(),{'192.0.2.1':'客厅电视','2001:db8::2':'Office'});
  for(const value of ['🛋'.repeat(65),'bad\n',123])await assert.rejects(saveClientRemark('192.0.2.1',value),{code:'INVALID_REMARK'});
  await assert.rejects(saveClientRemark('example.test','invalid'),{code:'INVALID_IP'});
  await saveClientRemark('192.0.2.1',null);
  assert.deepEqual(writes.at(-1),['192.0.2.1',null]);
  assert.deepEqual(getClientRemarks(),{'2001:db8::2':'Office'});
  later=Promise.withResolvers();const late=loadClientRemarks({force:true});await Promise.resolve();
  clearClientRemarksCache();later.resolve(Response.json({remarks:{'2001:db8::2':'Office'}}));await late;
  assert.deepEqual(getClientRemarks(),{});
  assert.deepEqual(updates,[{'192.0.2.1':'客厅电视'},{'192.0.2.1':'客厅电视','2001:db8::2':'Office'},{'2001:db8::2':'Office'},{}]);
});

test('device identities group IPv4 and IPv6 while preserving address-level data for export',()=>{
  const ipv4='192.0.2.1',ipv6='2001:DB8::1',sameName='192.0.2.2';
  const index={[ipv4]:{id:7},'2001:db8::1':{id:7},[sameName]:{id:8}};
  const rows=trafficSnapshot([
    {client:ipv4,domain:'example.test',down:10,up:2,conns:1,ts:1,last_seen:7},
    {client:ipv6,domain:'example.test',down:20,up:3,conns:2,ts:1,last_seen:10},
    {client:sameName,domain:'example.test',down:2,conns:1,ts:1,last_seen:4},
  ]);
  assert.deepEqual(groupClientAddresses([ipv4,ipv6,sameName],index),[[ipv4,ipv6],[sameName]]);
  const [group,separate]=aggregateTraffic(rows,'client',index);
  assert.deepEqual([group.client,group.clients,group.total,group.conns,separate.client],[ipv4,[ipv4,ipv6],35,3,sameName]);
  assert.deepEqual(aggregateTraffic(rows,'client').map(row=>row.client),[ipv4,ipv6,sameName]);
  assert.deepEqual(aggregateTraffic(rows,'domain',index)[0].clients,[ipv4,ipv6,sameName]);
  assert.deepEqual(distributions(rows,'client',index)[0],{label:ipv4,clients:[ipv4,ipv6],down:30,up:5,total:35,conns:3,duration:9});
});

test('device saves publish membership changes even when the IP labels stay the same',async t=>{
  clearClientRemarksCache();t.after(clearClientRemarksCache);
  const ipv4='192.0.2.1',ipv6='2001:db8::2',remark='客厅电视',remarks={[ipv4]:remark,[ipv6]:remark};
  const initial={1:{ips:[ipv4],remark},2:{ips:[ipv6],remark}},grouped={1:{ips:[ipv4,ipv6],remark}};
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(options.method!=='POST')return Response.json({devices:initial,remarks});
    assert.equal(url,'/sniffbox/client-remarks');
    assert.deepEqual(JSON.parse(options.body),{device_id:1,ips:[ipv4,ipv6],remark,transfer_from:{[ipv6]:2}});
    return Response.json({device_id:1,devices:grouped,remarks});
  });
  await loadClientRemarks();
  const events=[],unsubscribe=subscribeClientRemarks(data=>events.push(data));t.after(unsubscribe);
  const index=getClientDeviceIndex();assert.notEqual(index[ipv4].id,index[ipv6].id);
  await saveDeviceRemark({device:index[ipv4],ips:[ipv4,'[2001:DB8::2]','::ffff:192.0.2.1'],remark,transferFrom:{[ipv6]:2}});
  assert.equal(getClientDeviceIndex()[ipv4],getClientDeviceIndex()[ipv6]);
  assert.deepEqual(events,[remarks]);
});

test('live MAC recognition overrides conflicting manual leases without copying temporary addresses to disk',async t=>{
  clearClientRemarksCache();t.after(clearClientRemarksCache);
  const old='192.0.2.41',rotated='2001:db8::41',binding={interface:'lan0',mac:'02:00:00:00:00:01'};
  const devices={1:{ips:[old],remark:'手机',macs:[binding]},2:{ips:['192.0.2.52'],remark:'电视'}};
  let view={devices,conflicts:{[old]:1},live:{[rotated]:1}};
  t.mock.method(globalThis,'fetch',async()=>Response.json(view));
  await loadClientRemarks();
  assert.equal(getClientRemarks()[old],undefined);
  assert.equal(getClientRemarks()[rotated],'手机');
  assert.deepEqual(getClientDeviceIndex()[rotated].ips,[old]);
  view.live[old]=2;
  await loadClientRemarks({force:true});
  assert.equal(getClientRemarks()[old],'电视');
  assert.equal(getClientDeviceIndex()[old].id,2);
  view.live={};await loadClientRemarks({force:true});
  assert.equal(getClientRemarks()[old],undefined);
  assert.equal(getClientRemarks()[rotated],undefined);
});

test('reused IP keeps separate historical owners, unknown rows, filters and log identities',async t=>{
  clearClientRemarksCache();t.after(clearClientRemarksCache);
  const client='192.0.2.42',v6='2001:db8::42',domain='example.com';
  const devices={1:{ips:[v6],remark:'手机'},2:{ips:[client],remark:'平板'}};
  t.mock.method(globalThis,'fetch',async()=>Response.json({devices}));
  await loadClientRemarks();
  const index=getClientDeviceIndex(),labels=getClientRemarks();
  const tracker=connectionTracker();
  tracker.update({connections:[{id:'1',metadata:{sourceIP:client},client_device_id:1}]});
  const closed=tracker.update({connections:[]}).closed;
  assert.equal(filterConnections(closed,{query:'手机',remarks:labels}).length,1);
  assert.equal(filterConnections(closed,{query:'平板',remarks:labels}).length,0);
  const rows=trafficSnapshot([
    {client,domain,down:100,client_device_id:1},
    {client:v6,domain,down:200,client_device_id:1},
    {client,domain,down:30,client_device_id:2},
    {client,domain,down:4,client_device_id:null},
  ]);
  const grouped=aggregateTraffic(rows,'client',index);
  assert.deepEqual(grouped.map(r=>[recordName(r.client,r),r.total]),[['手机',300],['平板',30],['',4]]);
  assert.deepEqual(grouped[0].clients,[client,v6]);
  assert.equal(aggregateTraffic(rows,'domain',index)[0].members.length,3);
  assert.deepEqual(distributions(rows,'client',index).map(r=>r.total),[300,30,4]);
  assert.deepEqual(filterTraffic(rows,{remarks:labels,query:'手机'}),rows.slice(0,2));
  assert.equal(filterTraffic(rows,{remarks:labels,filters:{client}}).length,3);
  const choice=deviceFilterOptions(rows,row=>row.client).find(([v])=>v.includes('手机'))[0];
  assert.deepEqual(filterTraffic(rows,{remarks:labels,filters:{client:choice}}),rows.slice(0,2));
  assert.equal(canEditRecord(client,rows[0]),false);
  assert.equal(canEditRecord(client,rows[2]),true);
  const msg=client+':8080 --> example.com',buffer=logBuffer();
  buffer.append(rows.slice(0,1).concat(rows.slice(2)).map(r=>logEvent({msg,client_device_id:r.client_device_id})));
  assert.equal(buffer.filter({remarks:labels,query:'平板'}).length,1);
  assert.equal(buffer.filter({remarks:labels,query:'手机'}).length,1);
  assert.equal(replaceLogSourceIp(msg,labels,buffer.rows[0]),'手机 --> example.com');
  assert.equal(replaceLogSourceIp(msg,labels,buffer.rows[2]),msg);
  delete devices[1];await loadClientRemarks({force:true});
  assert.equal(recordName(client,rows[0]),'');
  assert.equal(replaceLogSourceIp(msg,getClientRemarks(),buffer.rows[0]),msg);
});
