import {record,text,number,strings,sortRows,date,bytes} from './monitor-model.js';
import {clientSearchText,groupClientAddresses,matchesRecordFilter,recordedIdentity,recordKey,recordLabels} from './client-remarks.js';
const genericSniff=new Set(['tls','http','quic','bt','FakeIP','RealIP','SOCKS5','httpProxy','skip']);
const compoundSuffixes=new Set(['com.cn','net.cn','org.cn','gov.cn','edu.cn','ac.cn','com.hk','org.hk','com.tw','org.tw','co.jp','ne.jp','or.jp','ac.jp','co.kr','or.kr','co.uk','org.uk','ac.uk','gov.uk','me.uk','com.au','net.au','org.au','co.nz','net.nz','org.nz','com.br','com.mx','com.ar','com.tr','com.sg','com.my','co.in','co.th','co.id','co.za','com.vn','com.ph']);
export const trafficRanges=[
  ['5m','近 5 分钟'],['15m','近 15 分钟'],['30m','近 30 分钟'],['1h','近 1 小时'],
  ['6h','近 6 小时'],['12h','近 12 小时'],['24h','近 24 小时'],['all','全部']
];
const rangeKey='lovestgw-traffic-range';
export function selectedTrafficRange() {
  try {
    const value=sessionStorage.getItem(rangeKey);
    if(trafficRanges.some(([key])=>value===key))return value;
  }catch{}
  return 'all';
}
export function switchTrafficRange(stream,value) {
  try{sessionStorage.setItem(rangeKey,value);}catch{}
  stream.setEnabled(false);
  stream.setEnabled(true);
}
export function trafficView(value,range) {
  const validCounts=c=>c&&[c.up,c.down,c.conns].every(n=>Number.isFinite(n)&&n>=0);
  if(value?.range!==range||!Array.isArray(value.rows)||!validCounts(value.totals)||!validCounts(value.other)||
      !Number.isFinite(value.from)||!Number.isFinite(value.to)||value.from>value.to){
    throw Error('流量时间范围或统计数据无效，请重新连接。');
  }
  const rows=trafficSnapshot(value.rows);
  const summary=[date(value.from)+' 至 '+date(value.to),'区间流量 '+bytes(value.totals.down+value.totals.up)];
  if(value.limited)summary.push('其他流量 '+bytes(value.other.down+value.other.up)+'（明细受限，未计入排行和导出）');
  if(value.metadata_limited)summary.push('部分端口或协议标签已省略');
  return {rows,summary:summary.join(' · ')};
}

export function trafficSnapshot(value) {
  if(!Array.isArray(value))throw Error('流量记录响应无效，请重新连接。');
  return value.filter(item=>item&&typeof item==='object'&&!Array.isArray(item)).map((item,index)=>{
    const row=record(item);return {...recordedIdentity(row),key:JSON.stringify([text(row.client),text(row.domain),text(row.transport),index]),client:text(row.client),domain:text(row.domain),transport:text(row.transport),sniff:strings(row.sniff),inbound:strings(row.inbound),dport:Array.isArray(row.dport)?row.dport.filter(value=>(typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=65535)||typeof value==='string'):[],head:text(row.head),down:number(row.down),up:number(row.up),conns:number(row.conns),ts:number(row.ts),last_seen:number(row.last_seen)};
  });
}
export const transport=row=>[row.transport.toUpperCase(),...row.dport].filter(Boolean).join('/');
export const sniff=row=>row.sniff.join(' / ');
// The server has already selected the time buckets, including partial minutes.
export function filterTraffic(rows,{query='',filters={},remarks}={}) {
  const term=query.trim().toLocaleLowerCase();
  return rows.filter(row=>(!filters.client||matchesRecordFilter(row.client,row,filters.client,remarks))&&
    ['domain','transport','sniff','inbound'].every(key=>!filters[key]||String(trafficValues[key](row)).toLocaleLowerCase().includes(filters[key].toLocaleLowerCase()))&&
    (!term||[row.domain,clientSearchText(row.client,recordLabels(row.client,row,remarks)),transport(row),sniff(row),row.inbound.join(' ')].join(' ').toLocaleLowerCase().includes(term)));
}
export function aggregateTraffic(rows,view='domain',deviceIndex) {
  if(view==='full')return rows;
  const groups=new Map();
  for(const row of rows){
    const label=view==='client'?row.client:row.domain,key=view==='client'&&(deviceIndex||Object.hasOwn(row,'client_device_id'))?recordKey(label,row,deviceIndex):label;
    let item=groups.get(key);
    if(!item){item={key,[view]:label,...(view==='client'?recordedIdentity(row):{members:new Map()}),down:0,up:0,total:0,conns:0,last_seen:0,clients:new Set(),domains:new Map()};groups.set(key,item);}
    if(view==='domain'){
      const device=recordKey(row.client,row,deviceIndex);
      if(!item.members.has(device))item.members.set(device,{...recordedIdentity(row),client:row.client,clients:new Set()});
      item.members.get(device).clients.add(row.client);
    }
    item.down+=row.down;item.up+=row.up;item.total+=row.down+row.up;item.conns+=row.conns;item.last_seen=Math.max(item.last_seen,row.last_seen);item.clients.add(row.client);item.domains.set(row.domain,(item.domains.get(row.domain)||0)+row.down+row.up);
  }
  return [...groups.values()].map(row=>({...row,...(row.members?{members:[...row.members.values()].map(m=>({...m,clients:[...m.clients]}))}:{}),clients:[...row.clients],domains:[...row.domains].sort((a,b)=>b[1]-a[1])}));
}
export const trafficValues={ts:row=>row.ts,last_seen:row=>row.last_seen,client:row=>row.client,domain:row=>row.domain,transport,sniff,inbound:row=>row.inbound.join(' / '),conns:row=>row.conns,down:row=>row.down,up:row=>row.up,total:row=>row.down+row.up,clients:row=>row.clients.length};
export function sortTraffic(rows,key,direction,remarks,deviceIndex) {
  if(key==='client')return sortRows(rows,row=>clientSearchText(row.client,recordLabels(row.client,row,remarks),row.clients?.join(' ')),direction);
  if(key==='clients'&&deviceIndex)return sortRows(rows,row=>row.members?.length??groupClientAddresses(row.clients,deviceIndex).length,direction);
  return sortRows(rows,trafficValues[key]||trafficValues.total,direction);
}
export function apex(domain) {
  const value=domain.toLowerCase().replace(/\.$/,'');if(/^(\d{1,3}\.){3}\d{1,3}$/.test(value)||value.includes(':'))return value;
  const parts=value.split('.');return parts.length<=2?value:compoundSuffixes.has(parts.slice(-2).join('.'))?parts.slice(-3).join('.'):parts.slice(-2).join('.');
}
export function distributions(rows,kind='client',deviceIndex) {
  const values=new Map();
  const groupDevices=kind==='client'&&deviceIndex;
  for(const row of rows){
    const label=kind==='client'?row.client:row.sniff.find(value=>value&&!genericSniff.has(value))||apex(row.domain);
    const key=groupDevices?recordKey(label,row,deviceIndex):label;
    let value=values.get(key);
    if(!value){value={label,down:0,up:0,total:0,conns:0,duration:0,...(groupDevices?{...recordedIdentity(row),clients:new Set()}:{})};values.set(key,value);}
    value.clients?.add(row.client);value.down+=row.down;value.up+=row.up;value.total+=row.down+row.up;value.conns+=row.conns;value.duration=Math.max(value.duration,Math.max(0,row.last_seen-row.ts));
  }
  return [...values.values()].map(value=>value.clients?{...value,clients:[...value.clients]}:value);
}
export function nodeSnapshot(value) {
  if(!Array.isArray(value?.nodes))throw Error('节点分布响应无效，请稍后重试。');
  return {since:number(value.since),nodes:value.nodes.filter(item=>typeof item?.node==='string').map(item=>({node:item.node,up:number(item.up),down:number(item.down),total:number(item.up)+number(item.down)}))};
}
