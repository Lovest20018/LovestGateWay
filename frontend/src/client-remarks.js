import {showDialog as showModal} from './dialog.js';
import {el,button,field} from './monitor-view.js';
import {bytes,date} from './monitor-model.js';

export function normalizeClientIp(raw) {
  if(typeof raw!=='string')return '';
  let value=raw.trim();
  if(!value.includes(':')){
    const parts=value.split('.');
    return parts.length===4&&parts.every(part=>/^(0|[1-9]\d{0,2})$/.test(part)&&Number(part)<=255)?value:'';
  }
  if(value.startsWith('[')&&value.endsWith(']'))value=value.slice(1,-1);
  if(!/^[\da-f:.]+$/i.test(value))return '';
  try {
    const ip=new URL(`http://[${value}]/`).hostname.slice(1,-1);
    const mapped=/^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ip);
    if(!mapped)return ip;
    return mapped.slice(1).flatMap(part=>{const word=parseInt(part,16);return [word>>8,word&255];}).join('.');
  }catch{return '';}
}

export function splitHostPort(raw) {
  const value=typeof raw==='string'?raw.trim():'',parts=/^(?:\[([\da-f:.]+)\]|([\d.]+)):(\d{1,5})$/i.exec(value);
  if(parts){
    const ip=parts[1]||parts[2],port=parts[3];
    if(Number(port)<=65535&&normalizeClientIp(parts[1]?`[${ip}]`:ip))return {ip,port};
  }
  return {ip:value,port:''};
}

export function remarkFor(ip,remarks) {
  const key=normalizeClientIp(ip),value=key&&remarks?.[key];
  return typeof value==='string'?value:'';
}

export const formatClient=(ip,remarks)=>remarkFor(ip,remarks)||ip||'-';

function sourceEndpoint(ip,port) {
  const host=ip||'-';
  if(port==null||port==='')return host;
  return (host.includes(':')&&!host.startsWith('[')?`[${host}]`:host)+':'+port;
}

export const formatSourceDisplay=(ip,port,remarks)=>remarkFor(ip,remarks)||sourceEndpoint(ip,port);
export function formatSourceTitle(ip,port,remarks) {
  const raw=sourceEndpoint(ip,port),remark=remarkFor(ip,remarks);
  return remark?`${remark} · ${raw}`:raw;
}

export function clientSearchText(ip,remarks,extra='') {
  const canonical=normalizeClientIp(ip);
  return [canonical&&remarks?.[canonical],ip,canonical!==ip?canonical:'',extra].filter(Boolean).join(' ');
}

export function matchesClientFilter(ip,filter,remarks,extra='') {
  const key=normalizeClientIp(filter),term=filter.toLocaleLowerCase();
  if(key)return normalizeClientIp(ip)===key||remarkFor(ip,remarks).toLocaleLowerCase()===term;
  return clientSearchText(ip,remarks,extra).toLocaleLowerCase().includes(term);
}

export function clientFilterOptions(ips,remarks={}) {
  const names=new Map();
  for(const raw of ips){
    const ip=normalizeClientIp(raw);
    if(ip&&!names.has(ip))names.set(ip,remarks[ip]||'');
  }
  const counts=new Map();
  for(const value of names.values())counts.set(value,(counts.get(value)||0)+1);
  return Array.from(names,([ip,remark])=>[ip,remark?(counts.get(remark)>1?`${remark} (${ip})`:remark):ip])
    .sort((a,b)=>a[1].localeCompare(b[1],'zh-CN',{numeric:true}));
}

export function matchingRemarkDevices(devices,remark) {
  const name=remark.trim().toLocaleLowerCase();
  return devices.filter(device=>device.id!=null&&device.remark.trim().toLocaleLowerCase()===name);
}

export function clientDeviceKey(ip,deviceIndex) {
  const address=normalizeClientIp(ip)||ip,device=deviceIndex?.[address];
  return device?.id==null?`ip:${address}`:`device:${device.id}`;
}

export function groupClientAddresses(ips,deviceIndex) {
  const groups=new Map();
  for(const ip of ips){
    const key=clientDeviceKey(ip,deviceIndex),group=groups.get(key);
    if(group)group.push(ip);else groups.set(key,[ip]);
  }
  return [...groups.values()];
}

function logSource(text) {
  const arrow=/[ \t]+(-->|->)[ \t]+/.exec(text);
  if(!arrow)return null;
  const source=/(?:^|[ \t])(\S+?)(?:[ \t]+UDP)?$/.exec(text.slice(0,arrow.index));
  if(!source)return null;
  const raw=source[1],start=source.index+source[0].indexOf(raw),{ip,port}=splitHostPort(raw);
  if(!port&&(arrow[1]!=='->'||text.slice(0,start).trim()))return null;
  const canonical=normalizeClientIp(ip);
  return canonical?{start,raw,ip:canonical}:null;
}

export const logSourceIp=text=>logSource(text)?.ip||'';

function logReplacement(text,remarks,row={}) {
  const source=logSource(text),remark=source&&recordName(source.ip,row,remarks);
  return remark?{...source,end:source.start+source.raw.length,remark}:null;
}

export function replaceLogSourceIp(text,remarks,row) {
  const change=logReplacement(text,remarks,row);
  return change?text.slice(0,change.start)+change.remark+text.slice(change.end):text;
}

export function replaceLogAnsiSegments(segments,remarks,row) {
  const change=logReplacement(segments.map(segment=>segment.text).join(''),remarks,row);
  if(!change)return segments;
  const result=[];
  let offset=0;
  for(const segment of segments){
    const start=offset,end=offset+segment.text.length;
    offset=end;
    if(end<=change.start||start>=change.end){result.push(segment);continue;}
    if(start<change.start)result.push({...segment,text:segment.text.slice(0,change.start-start)});
    if(start<=change.start)result.push({...segment,text:change.remark,title:change.raw});
    if(end>change.end)result.push({...segment,text:segment.text.slice(change.end-start)});
  }
  return result;
}

const endpoint='/sniffbox/client-remarks';
const errorMessages={
  INVALID_IP:'请输入有效的 IPv4 或 IPv6 地址。',
  INVALID_REMARK:'备注最多 64 个字符，且不能包含控制字符。',
  REMARK_LIMIT_EXCEEDED:'最多可关联 1000 个来源地址。',
  PERSIST_FAILED:'无法保存设备备注，请稍后重试。',
  ORIGIN_REJECTED:'请求来源校验失败，请从网关页面重试。',
  BAD_REQUEST:'备注请求格式有误，请重试。',
  DEVICE_IP_REQUIRED:'请保留至少一个 IP 地址或已确认的 MAC，也可以删除整个设备。',
  INVALID_MAC:'MAC 或接入接口无效。',
  NEIGHBOR_CHANGED:'来源地址的 MAC 已变化或已过期，请重新查找后确认。',
  MAC_ALREADY_ASSIGNED:'此接入 MAC 已关联另一台设备。',
  MAC_BINDING_CHANGED:'MAC 关联已变化，请重新读取备注。',
  MAC_LIMIT_EXCEEDED:'已达到 MAC 关联数量上限。',
  REMARKS_STORAGE_UNREADABLE:'设备备注文件无法读取。恢复备注文件并重启网关后可继续保存。',
  DEVICE_NOT_FOUND:'这条设备备注已被移除，请重新选择。',
  IP_ALREADY_ASSIGNED:'地址归属已变化，请重新核对并保存。',
  IP_MAC_CONFLICT:'此地址与已确认的 MAC 归属冲突，请先核对设备或解除错误的 MAC 绑定。',
};
const requestError=(code,message=errorMessages[code])=>Object.assign(Error(message),{code});
const newSession=()=>({controller:new AbortController(),loaded:false,pending:null,writes:Promise.resolve(),revision:0});
let session=newSession(),remarks=Object.freeze({}),devices=Object.freeze([]),deviceIndex=Object.freeze({}),deviceSupport=false,signature='';
let savedIndex={},devicesById=new Map(),conflicts={},live={};
const listeners=new Set();

// Absent means an old core. An explicit null is an unassigned historical record.
export function recordedIdentity(row) {
  if(!Object.hasOwn(row,'client_device_id'))return {};
  const id=row.client_device_id;
  return {client_device_id:Number.isSafeInteger(id)&&id>0?id:null};
}
export function recordDevice(ip,row,index=deviceIndex) {
  if(Object.hasOwn(row,'client_device_id'))return devicesById.get(row.client_device_id);
  return index?.[normalizeClientIp(ip)];
}
export function recordName(ip,row,labels=remarks) {
  return Object.hasOwn(row,'client_device_id')?devicesById.get(row.client_device_id)?.remark||'':remarkFor(ip,labels);
}
export function recordKey(ip,row,index=deviceIndex) {
  const id=Object.hasOwn(row,'client_device_id')?row.client_device_id:recordDevice(ip,row,index)?.id;
  return id==null?'ip:'+(normalizeClientIp(ip)||ip):'device:'+id;
}
export function recordLabels(ip,row,labels=remarks) {
  if(!Object.hasOwn(row,'client_device_id'))return labels;
  const name=recordName(ip,row);
  return name?{[normalizeClientIp(ip)]:name}:{};
}
export function canEditRecord(ip,row) {
  return !Object.hasOwn(row,'client_device_id')||row.client_device_id===(deviceIndex[normalizeClientIp(ip)]?.id??null);
}
export function deviceFilterOptions(rows,ipFor) {
  const choices=new Map(),ips=new Set(),namesByIp={};
  for(const row of rows){
    const ip=normalizeClientIp(ipFor(row));
    if(!ip)continue;
    const name=recordName(ip,row);
    namesByIp[ip]=ips.has(ip)&&namesByIp[ip]!==name?'':name;
    ips.add(ip);
    const device=recordDevice(ip,row);
    if(device?.id!=null)choices.set(device.id,device);
  }
  const names=new Map();
  for(const {remark} of choices.values())names.set(remark,(names.get(remark)||0)+1);
  const items=[...choices.values()].map(device=>[deviceFilterValue(device),names.get(device.remark)>1?deviceLabel(device):'整台设备']);
  return [...items,...clientFilterOptions(ips,namesByIp)];
}
function deviceFilterValue(device){return device.remark+' · #'+device.id;}
export function matchesRecordFilter(ip,row,filter,labels=remarks,extra='') {
  const id=/ · #(\d+)$/.exec(filter);
  if(id)return recordDevice(ip,row)?.id===Number(id[1]);
  return matchesClientFilter(ip,filter,recordLabels(ip,row,labels),extra);
}

export const getClientRemarks=()=>remarks;
export const getClientDeviceIndex=()=>deviceIndex;
export function subscribeClientRemarks(listener) {
  listeners.add(listener);
  return ()=>listeners.delete(listener);
}

function publish(value) {
  const supportsDevices=isRecord(value?.devices),next={},byIp={},list=[];
  const entries=supportsDevices?Object.entries(value.devices):Object.entries(isRecord(value?.remarks)?value.remarks:{}).map(([ip,remark])=>[null,{ips:[ip],remark}]);
  for(const [rawId,row] of entries){
    const id=rawId===null?null:Number(rawId);
    if(rawId!==null&&(!Number.isSafeInteger(id)||id<=0||String(id)!==rawId))continue;
    const remark=row?.remark;
    if(typeof remark!=='string'||!remark||!Array.isArray(row.ips))continue;
    const ips=[...new Set(row.ips.map(normalizeClientIp))].filter(ip=>ip&&!byIp[ip]).sort();
    const macs=Array.isArray(row.macs)?row.macs.filter(isMacBinding):[];
    if(!ips.length&&!macs.length)continue;
    const device=Object.freeze({id,remark,ips:Object.freeze(ips),macs:Object.freeze(macs)});
    list.push(device);
    for(const ip of ips){byIp[ip]=device;next[ip]=remark;}
  }
  const current=new Map(list.map(device=>[device.id,device]));
  const active=isRecord(value?.live)?value.live:{},suspended=isRecord(value?.conflicts)?value.conflicts:{};
  const nextSignature=JSON.stringify([supportsDevices,list,active,suspended]);
  if(signature===nextSignature)return;
  signature=nextSignature;deviceSupport=supportsDevices;
  savedIndex={...byIp};devicesById=current;live=active;conflicts=suspended;
  for(const [ip,id] of Object.entries(suspended)){
    if(byIp[ip]?.id===id){delete byIp[ip];delete next[ip];}
  }
  for(const [ip,id] of Object.entries(active)){
    if(normalizeClientIp(ip)!==ip||!ip||!current.has(id))continue;
    byIp[ip]=current.get(id);next[ip]=byIp[ip].remark;
  }
  remarks=Object.freeze(next);devices=Object.freeze(list);deviceIndex=Object.freeze(byIp);
  for(const listener of listeners){
    try{listener(remarks);}catch(error){console.error(error);}
  }
}

export function clearClientRemarksCache() {
  session.controller.abort();
  session=newSession();
  publish({});
}

const requestOptions=state=>({credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([state.controller.signal,AbortSignal.timeout(10000)])});
const isRecord=value=>value&&typeof value==='object'&&!Array.isArray(value);
const isMacBinding=value=>typeof value?.interface==='string'&&/^[a-z0-9_.:-]{1,15}$/i.test(value.interface)
  &&typeof value?.mac==='string'&&/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value.mac);
const deviceIdentifier=device=>device?.ips[0]??device?.macs?.[0]?.mac??'';
const deviceLabel=device=>device.remark+(deviceIdentifier(device)?'（'+deviceIdentifier(device)+'）':'');
function unauthorized(state,onUnauthorized) {
  state.loaded=false;
  onUnauthorized?.();
  return requestError('UNAUTHORIZED','登录已失效，请重新登录。');
}

export function loadClientRemarks({force=false,onUnauthorized}={}) {
  const state=session;
  if(state.pending)return state.pending;
  if(state.loaded&&!force)return Promise.resolve(remarks);
  state.pending=(async()=>{
    await state.writes;
    if(state!==session)return remarks;
    const revision=state.revision,response=await fetch(endpoint+'?view=devices',requestOptions(state));
    if(state!==session)return remarks;
    if(response.status===401)throw unauthorized(state,onUnauthorized);
    if(!response.ok&&response.status!==404)throw Error('无法读取设备备注，请稍后重试。');
    const data=response.ok?await response.json().catch(()=>null):null;
    if(state===session&&revision===state.revision){
      state.loaded=true;
      publish(data);
    }
    return remarks;
  })().finally(()=>{state.pending=null;});
  return state.pending;
}

async function loadClientNeighbor(ip,{signal,onUnauthorized}={}) {
  const state=session,options=requestOptions(state);
  const response=await fetch(endpoint+'?view=neighbor&ip='+encodeURIComponent(ip),{
    ...options,signal:signal?AbortSignal.any([options.signal,signal]):options.signal,
  });
  if(state!==session)throw new DOMException('已停止。','AbortError');
  if(response.status===401)throw unauthorized(state,onUnauthorized);
  if(response.status===404)return {available:false};
  if(!response.ok)throw Error('无法读取来源 MAC，请重试。');
  const value=await response.json();
  if(value?.available!==true)return {available:false};
  const suggestion=value.suggestion;
  return {available:true,suggestion:isMacBinding(suggestion?.binding)?suggestion:null};
}

function validatedRemark(remark) {
  if(remark!=null&&typeof remark!=='string')throw requestError('INVALID_REMARK');
  const value=remark==null?'':remark.trim();
  if(/\p{Cc}/u.test(remark??'')||[...value].length>64)throw requestError('INVALID_REMARK');
  return value;
}

function validatedAddresses(ips) {
  const values=ips.map(normalizeClientIp);
  if(values.includes(''))throw requestError('INVALID_IP');
  return [...new Set(values)];
}

function writeRemarks(state,payload,validate,onUnauthorized) {
  // Each POST returns a whole snapshot. Apply write responses in submission order.
  const work=state.writes.then(async()=>{
    if(state!==session)throw new DOMException('已停止。','AbortError');
    const response=await fetch(endpoint,{...requestOptions(state),method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    if(state!==session)throw new DOMException('已停止。','AbortError');
    if(response.status===401)throw unauthorized(state,onUnauthorized);
    const data=await response.json().catch(()=>null);
    if(!response.ok||!isRecord(data?.remarks)||!validate(data)){
      if(response.status===404)throw Error('当前网关暂未提供设备备注功能。');
      const code=data?.error;
      throw requestError(code,Object.hasOwn(errorMessages,code)?errorMessages[code]:'未能确认备注已保存，请重新读取。');
    }
    if(state===session){state.revision++;state.loaded=true;publish(data);}
    return data;
  });
  state.writes=work.catch(()=>{});
  return work;
}

export async function saveClientRemark(ip,remark,{onUnauthorized}={}) {
  const canonical=normalizeClientIp(ip);
  if(!canonical)throw requestError('INVALID_IP');
  const value=validatedRemark(remark);
  return writeRemarks(session,{ip:canonical,remark:value||null},data=>data.ip===canonical&&typeof data.remark==='string',onUnauthorized);
}

export async function saveDeviceRemark({device,ips,remark,transferFrom,mac},{onUnauthorized}={}) {
  const state=session,value=validatedRemark(remark),addresses=validatedAddresses(ips);
  if(!value&&!device)throw requestError('INVALID_REMARK','请输入设备备注。');
  if(value&&!addresses.length&&!device?.macs?.length&&mac?.action!=='confirm')throw requestError('DEVICE_IP_REQUIRED');
  if(!state.loaded)await loadClientRemarks({onUnauthorized});
  if(state!==session)throw new DOMException('已停止。','AbortError');
  if(!deviceSupport){
    if(mac)throw Error('当前网关版本需升级后才能关联 MAC。');
    const oldIp=device?.ips[0];
    if(addresses.length>1||(value&&oldIp&&addresses[0]!==oldIp))throw Error('当前网关版本需升级后才能为一台设备关联多个地址。');
    return saveClientRemark(addresses[0]||oldIp,value,{onUnauthorized});
  }
  const deviceId=device?.id??savedIndex[device?.ips[0]]?.id??null;
  const payload={device_id:deviceId,ips:value?addresses:[],remark:value||null};
  if(value&&transferFrom&&Object.keys(transferFrom).length)payload.transfer_from=transferFrom;
  if(value&&mac)payload.mac=mac;
  return writeRemarks(state,payload,data=>Number.isSafeInteger(data.device_id)&&isRecord(data.devices),onUnauthorized);
}

function remarkDialog(title) {
  const dialog=el('dialog',undefined,'application-dialog client-remarks-dialog');
  dialog.setAttribute('aria-label',title);
  dialog.append(el('h2',title));
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  return dialog;
}

function remarkInput(value='') {
  const control=el('input');control.type='text';control.maxLength=64;control.value=value;control.autocomplete='off';return control;
}

function deviceForm(dialog,{knownIps,onUnauthorized,onSaved,onCancel=()=>dialog.close(),inlineIp='',neighborLookup=false}) {
  const form=el('form',undefined,'client-remark-form'),entry=el('div',undefined,'client-remark-address-entry');
  const source=el('p',undefined,'client-remark-source');
  const ip=el('input'),input=remarkInput(),choices=el('datalist'),chips=el('div',undefined,'client-remark-addresses');
  const status=el('p',undefined,'client-remark-status'),actions=el('div',undefined,'dialog-actions');
  const deviceSelect=el('select'),deviceField=field('关联已有设备',deviceSelect);
  const duplicates=el('div',undefined,'client-remark-matches'),matchSelect=el('select'),matchField=field('同名设备',matchSelect);
  const matchIps=el('p',undefined,'client-remark-match-ips'),matchActions=el('div',undefined,'client-remark-match-actions');
  const merge=button('合并到已有设备',mergeMatch,'btn btn-brand');
  const separate=button('仍新建独立设备',()=>{if(pending)prepareSave(pending);});
  const add=button('添加地址',addAddresses),save=button('保存',()=>{},'btn btn-brand');
  const transfer=button('确认转移并保存',()=>persist(pending),'btn btn-brand');
  const confirmRemoval=button('确认删除备注',()=>persist(pending),'btn');
  const cancel=button('取消',onCancel),clear=button('清除备注',clearCurrentAddress);
  const extra=el('details',undefined,'client-remark-options');
  const optionsBody=el('div',undefined,'client-remark-options-body');
  const optionsTitle=el('summary');
  extra.append(optionsTitle,optionsBody);
  const macList=el('div',undefined,'client-remark-addresses');
  macList.setAttribute('aria-label','已确认的 MAC');
  const neighborPanel=el('div',undefined,'client-remark-neighbor');
  const neighborStatus=el('p',undefined,'client-remark-status');
  neighborStatus.setAttribute('aria-live','polite');
  const neighborActions=el('div',undefined,'client-remark-match-actions');
  const inspect=button('查找来源 MAC',()=>inspectNeighbor(false));
  const bindMac=el('input');bindMac.type='checkbox';
  const follow=el('label',undefined,'client-remark-follow');
  follow.append(bindMac,el('span','确认此 MAC，自动识别新地址'));
  let detach=null;
  bindMac.addEventListener('change',()=>{changed();if(bindMac.checked)detach=null;paintMacs();});
  const useSuggested=button('关联建议的设备',useSuggestedDevice);
  let current=null,addresses=[],pending=null,busy=false,touched=false;
  let suggestion=null,observedIp='',lookup=null,neighborStatusText='';
  neighborActions.append(inspect,useSuggested);
  neighborPanel.append(neighborStatus,follow,neighborActions);
  neighborPanel.hidden=!neighborLookup;
  ip.type='text';ip.autocomplete='off';ip.spellcheck=false;ip.placeholder='IPv4 或 IPv6';
  deviceSelect.setAttribute('aria-label','关联已有设备');
  matchSelect.setAttribute('aria-label','同名设备');
  input.autofocus=true;save.type='submit';
  choices.id='client-remark-known-ips';ip.setAttribute('list',choices.id);
  chips.setAttribute('aria-label','设备关联地址');status.setAttribute('role','status');
  entry.append(field('来源 IP',ip),add);
  matchActions.append(merge,separate);duplicates.append(matchField,matchIps,matchActions);
  actions.append(cancel,save,transfer,confirmRemoval);
  if(inlineIp)form.append(source);
  form.append(field('备注',input));
  if(inlineIp)optionsBody.append(deviceField,chips,entry);
  else {form.append(chips,entry);optionsBody.append(deviceField);}
  if(inlineIp)form.append(neighborPanel);
  optionsBody.append(macList);
  if(!inlineIp)optionsBody.append(neighborPanel);
  optionsBody.append(clear);
  form.append(choices,extra,status,duplicates,actions);

  let allowDeviceSelection=!!inlineIp;
  function refreshChoices(){
    choices.replaceChildren(...clientFilterOptions([...knownIps,...Object.keys(deviceIndex)],remarks).map(([address,label])=>{
      const option=el('option');option.value=address;option.label=label;return option;
    }));
    const existing=devices.filter(device=>device.id!==null);
    const unset=el('option','选择设备');unset.value='';
    deviceSelect.replaceChildren(unset,...existing.map(device=>{
      const option=el('option',deviceLabel(device));option.value=device.id;return option;
    }));
    deviceSelect.value=current?.id??'';deviceField.hidden=!allowDeviceSelection||!existing.length;
    extra.hidden=!inlineIp&&!neighborLookup&&!current&&deviceField.hidden;
    paintNeighbor();
  }
  function paintAddresses(){
    if(inlineIp){
      source.textContent='当前来源 · '+inlineIp;
      if(current&&live[inlineIp]===current.id&&!current.ips.includes(inlineIp))source.textContent+='（自动识别）';
      if(addresses.length>1)source.textContent+='（此备注用于该设备的 '+addresses.length+' 个地址）';
    }
    chips.replaceChildren(...addresses.map(address=>{
      const chip=el('span',undefined,'client-remark-address'),remove=button('×',()=>{
        addresses=addresses.filter(value=>value!==address);changed();paintAddresses();ip.focus();
      });
      remove.setAttribute('aria-label',`移除 ${address}`);remove.disabled=busy;
      chip.append(el('code',address,'client-remark-ip'),remove);return chip;
    }));
    chips.hidden=!addresses.length;
  }
  function paintMacs(){
    macList.replaceChildren(...(current?.macs??[]).map(binding=>{
      const chip=el('span',undefined,'client-remark-address');
      const pendingRemoval=detach===binding;
      const remove=button(pendingRemoval?'撤销解绑':'解绑',()=>{
        changed();detach=pendingRemoval?null:binding;bindMac.checked=false;paintMacs();
        status.textContent=detach?'保存后将解绑 '+binding.mac+'，手动地址会保留。':'';
      });
      remove.setAttribute('aria-label',(pendingRemoval?'撤销解绑 MAC ':'解绑 MAC ')+binding.mac);
      chip.classList.toggle('is-removing',pendingRemoval);
      remove.disabled=busy;
      chip.append(el('code',binding.interface+' · '+binding.mac,'client-remark-ip'),remove);
      return chip;
    }));
    macList.hidden=!macList.childElementCount;
  }

  function suggestedDevice(){
    return suggestion?.device_id==null?null:devices.find(device=>device.id===suggestion.device_id);
  }

  function paintNeighbor(){
    const owner=suggestedDevice();
    optionsTitle.textContent=inlineIp?'地址与设备关联':'更多设备操作';
    if(owner&&suggestion.confirmable&&current?.id!==owner.id)optionsTitle.textContent+=' · 建议关联「'+owner.remark+'」';
    if(suggestion){
      const {binding,locally_administered,confirmable,conflict}=suggestion;
      let detail=(inlineIp?'':observedIp+' · ')+binding.interface+' · '+binding.mac;
      if(locally_administered)detail+='\n此 MAC 可能随机变化，变更后需重新确认。';
      if(owner)detail+='\n已关联「'+owner.remark+'」';
      if(conflict)detail+='。此地址的原绑定与当前 MAC 不一致，原备注已暂停。';
      else if(!confirmable)detail+='。邻居缓存未近期确认，可手动保存 IP。';
      else if(owner&&current?.id===owner.id)detail+='。已按 MAC 识别，无需手动添加此地址。';
      neighborStatus.textContent=detail;
    }else{
      neighborStatus.textContent=inlineIp&&conflicts[inlineIp]?'此地址曾被其他设备使用，原备注已暂停。'+neighborStatusText:neighborStatusText;
    }
    inspect.hidden=!!suggestion?.confirmable;
    inspect.disabled=busy||!!lookup;
    neighborActions.hidden=inspect.hidden&&(!owner||owner.id===current?.id);
    follow.hidden=!suggestion?.confirmable||suggestion.device_id!=null;
    neighborPanel.classList.toggle('is-conflict',!!suggestion?.conflict||!!conflicts[inlineIp]);
    if(follow.hidden)bindMac.checked=false;
    bindMac.disabled=busy||!!lookup;
    useSuggested.hidden=!suggestion?.confirmable||!owner||current?.id===owner.id;
    useSuggested.textContent=owner?'选用「'+owner.remark+'」':'关联建议的设备';
    useSuggested.disabled=busy||!!lookup;
  }

  function clearNeighbor(){
    bindMac.checked=false;lookup?.abort();lookup=null;suggestion=null;observedIp='';neighborStatusText='';paintNeighbor();
  }

  async function inspectNeighbor(initial){
    if(!neighborLookup||busy)return;
    dismissDecision();
    clearNeighbor();
    const raw=inlineIp||(entered()[0]??addresses[0]),source=normalizeClientIp(raw);
    if(!source){
      neighborStatusText='请输入要查询的来源 IP。';paintNeighbor();return;
    }
    const controller=new AbortController();lookup=controller;
    neighborStatusText='正在查询来源 MAC…';paintNeighbor();
    try{
      const result=await loadClientNeighbor(source,{signal:controller.signal,onUnauthorized});
      if(lookup!==controller||!dialog.open)return;
      observedIp=source;suggestion=result.suggestion??null;
      neighborStatusText=result.available?'暂未找到可用的来源 MAC。':'此网关暂时无法提供邻居信息。';
      if(initial&&!result.available)neighborPanel.hidden=true;
    }catch(error){
      if(lookup===controller&&!controller.signal.aborted)neighborStatusText=error.message;
    }finally{
      if(lookup===controller){lookup=null;paintNeighbor();}
    }
  }

  function useSuggestedDevice(){
    const device=suggestedDevice();
    if(!device||!suggestion?.confirmable)return;
    edit(device,live[observedIp]===device.id?device.ips:validatedAddresses([...device.ips,observedIp]));touched=true;input.focus();
  }

  function dismissDecision(){
    pending=null;transfer.hidden=true;duplicates.hidden=true;confirmRemoval.hidden=true;save.hidden=false;
  }
  function changed(){
    touched=true;dismissDecision();status.textContent='';
    ip.removeAttribute('aria-invalid');input.removeAttribute('aria-invalid');
  }
  function edit(device,initial=device?.ips||[]){
    detach=null;bindMac.checked=false;current=device;addresses=[...initial];ip.value='';input.value=device?.remark||'';
    changed();touched=false;deviceSelect.value=current?.id??'';
    updateClear();paintAddresses();paintMacs();paintNeighbor();
  }
  function issue(error){
    status.textContent=error.message;
    const control=error.code==='INVALID_REMARK'?input:['INVALID_IP','DEVICE_IP_REQUIRED'].includes(error.code)?ip:null;
    if(control&&extra.contains(control))extra.open=true;
    control?.setAttribute('aria-invalid','true');return control;
  }
  const entered=()=>ip.value.trim().split(/[\s,，]+/).filter(Boolean);
  function addAddresses(){
    changed();
    try{addresses=validatedAddresses([...addresses,...entered()]);ip.value='';paintAddresses();ip.focus();}
    catch(error){issue(error)?.focus();}
  }
  function setBusy(value){
    busy=value;
    for(const control of [ip,input,deviceSelect,add,save,transfer,cancel,...chips.querySelectorAll('button')])control.disabled=value;
    updateClear();paintMacs();paintNeighbor();
  }
  function updateClear(){
    clear.hidden=inlineIp?!current?.ips.includes(inlineIp):!current||allowDeviceSelection;
    const keepDevice=current?.ips.length>1||current?.macs?.length>0;
    clear.textContent=!inlineIp?'删除设备备注':keepDevice?'移除当前地址（'+inlineIp+'）':'清除备注';
    clear.disabled=busy||clear.hidden;
  }
  function clearCurrentAddress(){
    if(!current||busy)return;
    dismissDecision();
    const keepDevice=inlineIp&&(current.ips.length>1||current.macs.length>0);
    pending=keepDevice
      ?{device:current,ips:current.ips.filter(address=>address!==inlineIp),remark:current.remark}
      :{device:current,ips:[],remark:null};
    status.textContent=keepDevice
      ?'将从「'+current.remark+'」移除 '+inlineIp+'，其余关联保留。'
      :'将删除「'+current.remark+'」的备注及其全部 IP 和 MAC 关联。';
    if(keepDevice&&live[inlineIp]===current.id)status.textContent+=' 此地址仍可通过 MAC 自动识别，停止识别请解绑对应 MAC。';
    confirmRemoval.textContent=keepDevice?'确认移除地址':'确认删除备注';
    save.hidden=true;confirmRemoval.hidden=false;confirmRemoval.focus();
  }
  async function persist(payload){
    if(busy||!payload)return;
    setBusy(true);dismissDecision();status.textContent='正在保存…';
    let focus;
    try{
      await saveDeviceRemark(payload,{onUnauthorized});
      if(!dialog.open)return;
      clearNeighbor();edit(null);
      status.textContent=payload.remark===null?'已清除备注。':'已保存备注。';
      onSaved?.(status.textContent);
    }catch(error){
      focus=issue(error);
      if(['IP_ALREADY_ASSIGNED','IP_MAC_CONFLICT','DEVICE_NOT_FOUND','MAC_ALREADY_ASSIGNED','MAC_BINDING_CHANGED'].includes(error.code)){
        loadClientRemarks({force:true,onUnauthorized}).catch(()=>{});
      }
      if(error.code==='NEIGHBOR_CHANGED')clearNeighbor();
    }finally{setBusy(false);if(dialog.open)focus?.focus();}
  }
  function prepareSave(payload){
    dismissDecision();
    if(payload.ips.some(ip=>live[ip]&&live[ip]!==payload.device?.id&&savedIndex[ip]?.id!==payload.device?.id)){
      status.textContent=errorMessages.IP_MAC_CONFLICT;return;
    }
    const owners=payload.ips.map(address=>[address,savedIndex[address]])
      .filter(([,owner])=>owner?.id!=null&&owner.id!==payload.device?.id);
    if(!owners.length){persist(payload);return;}
    status.textContent='以下地址已关联其他设备。确认后将转移到当前设备。\n'+owners.map(([address,owner])=>`${address} · ${owner.remark}`).join('\n');
    const transferFrom=Object.fromEntries(owners.map(([address,owner])=>[address,owner.id]));
    pending={...payload,transferFrom};transfer.hidden=false;save.hidden=true;transfer.focus();
  }
  function selectedMatch(){
    if(!pending)return;
    return matchingRemarkDevices(devices,pending.remark).find(device=>String(device.id)===matchSelect.value);
  }
  function paintMatch(){
    const device=selectedMatch();
    matchIps.textContent=device?device.remark+' · '+(device.ips.join(' · ')||deviceIdentifier(device)):'';
  }
  function mergeMatch(){
    const device=selectedMatch();
    if(!device){dismissDecision();status.textContent='同名设备已变化，请重新保存。';save.focus();return;}
    const ips=[...new Set([...device.ips,...pending.ips])];
    prepareSave({device,ips,remark:device.remark,mac:pending.mac});
  }
  function confirmDuplicate(payload,matches){
    matchSelect.replaceChildren(...matches.map(device=>{
      const option=el('option',device.remark+'（'+(device.ips.join('、')||deviceIdentifier(device))+'）');option.value=device.id;return option;
    }));
    matchField.hidden=matches.length===1;
    pending=payload;duplicates.hidden=false;save.hidden=true;
    status.textContent='已有同名设备，请选择如何保存。';paintMatch();
    (matchField.hidden?merge:matchSelect).focus();
  }
  async function submit(){
    if(busy)return;
    changed();
    try{
      const remark=validatedRemark(input.value);
      let ips=validatedAddresses([...addresses,...entered()]);
      let mac;
      if(bindMac.checked&&suggestion?.confirmable){
        mac={action:'confirm',ip:observedIp,binding:suggestion.binding};
        ips=validatedAddresses([...ips,observedIp]);
      }else if(detach){
        if(!ips.length&&current?.macs.length===1)throw requestError('DEVICE_IP_REQUIRED');
        mac={action:'remove',binding:detach};
      }
      if(!remark)throw requestError('INVALID_REMARK','请输入设备备注。');
      if(!ips.length&&!current?.macs?.length&&mac?.action!=='confirm')throw requestError('DEVICE_IP_REQUIRED');
      if(!session.loaded||session.pending){
        setBusy(true);status.textContent='正在读取设备备注…';
        try{await loadClientRemarks({onUnauthorized});}
        finally{setBusy(false);}
        if(!dialog.open)return;
      }
      const payload={device:current,ips,remark,mac},matches=current?[]:matchingRemarkDevices(devices,remark);
      if(matches.length)confirmDuplicate(payload,matches);else prepareSave(payload);
    }catch(error){issue(error)?.focus();}
  }
  input.addEventListener('input',changed);
  ip.addEventListener('input',()=>{changed();if(!inlineIp)clearNeighbor();});
  matchSelect.addEventListener('change',paintMatch);
  deviceSelect.addEventListener('change',()=>{
    if(deviceSelect.value===''){
      edit(null,inlineIp?[inlineIp]:[]);touched=true;(inlineIp?input:ip).focus();return;
    }
    const device=devices.find(value=>String(value.id)===deviceSelect.value);
    if(!device)return;
    try{
      const draft=current?(inlineIp?[inlineIp]:[]):[...addresses,...entered()];
      const ips=validatedAddresses([...device.ips,...draft]);
      edit(device,ips);touched=true;input.focus();
    }catch(error){deviceSelect.value=current?.id??'';issue(error)?.focus();}
  });
  ip.addEventListener('keydown',event=>{if(event.key==='Enter'&&ip.value.trim()){event.preventDefault();addAddresses();}});
  form.addEventListener('submit',event=>{event.preventDefault();if(!pending)submit();});
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>lookup?.abort(),{once:true});
  edit(null);refreshChoices();
  function startManagerEdit(device){
    allowDeviceSelection=!device;
    clearNeighbor();edit(device);refreshChoices();extra.open=false;
    input.focus();input.select();
  }
  return {form,edit,startManagerEdit,refreshChoices,inspectNeighbor,message:text=>{if(!busy)status.textContent=text;},get busy(){return busy;},get touched(){return touched;}};
}

export function openRemarkEditor({ip,knownIps=[],showDialog=showModal,onUnauthorized,trigger,neighborLookup}={}) {
  const canonical=normalizeClientIp(ip);
  if(!canonical||document.querySelector('dialog:modal'))return;
  const dialog=remarkDialog('编辑设备备注'),editor=deviceForm(dialog,{knownIps,onUnauthorized,onSaved:()=>dialog.close(),inlineIp:canonical,neighborLookup});
  const selectDevice=()=>{
    const device=deviceIndex[canonical];editor.edit(device,device?.ips||[canonical]);editor.refreshChoices();
  };
  selectDevice();dialog.append(editor.form);document.body.append(dialog);showDialog(dialog,trigger);
  loadClientRemarks({force:true,onUnauthorized}).then(()=>{
    if(!dialog.open)return;
    if(!editor.touched&&!editor.busy)selectDevice();
    editor.inspectNeighbor(true);
  }).catch(error=>{if(dialog.open)editor.message(error.message);});
  return dialog;
}

export function openRemarksManager({knownIps=[],showDialog=showModal,onUnauthorized,trigger,neighborLookup}={}) {
  if(document.querySelector('dialog:modal'))return;
  const dialog=remarkDialog('设备管理'),heading=dialog.querySelector('h2');
  const editor=deviceForm(dialog,{knownIps,onUnauthorized,neighborLookup,onSaved:showList,onCancel:()=>showList()});
  const browse=el('div'),create=button('新增备注',()=>showEditor(null),'btn btn-brand');
  const message=el('p',undefined,'client-remark-status');
  message.setAttribute('role','status');
  let editingKey;
  const search=el('input',undefined,'client-device-search');
  search.type='search';search.placeholder='搜索名称、IP 或 MAC';search.setAttribute('aria-label','搜索设备');
  let activity={};
  search.addEventListener('input',paint);
  const list=el('ul',undefined,'client-remarks-list'),actions=el('div',undefined,'dialog-actions');
  list.setAttribute('aria-label','已配置的设备备注');
  actions.append(button('关闭',()=>dialog.close()));
  browse.append(search,list,message,actions);
  const header=el('div',undefined,'client-remarks-heading');
  header.append(heading,create);dialog.append(header,browse,editor.form);editor.form.hidden=true;
  function showEditor(device){
    editingKey=device&&(device.id??deviceIdentifier(device));
    heading.textContent=device?'编辑设备备注':'新增设备备注';
    dialog.setAttribute('aria-label',heading.textContent);
    browse.hidden=true;create.hidden=true;editor.form.hidden=false;
    dialog.scrollTop=0;editor.startManagerEdit(device);
  }
  function showList(feedback=''){
    heading.textContent='设备管理';dialog.setAttribute('aria-label',heading.textContent);
    message.textContent=feedback;
    if(feedback){search.value='';paint();}
    editor.form.hidden=true;browse.hidden=false;create.hidden=false;
    const previous=[...list.querySelectorAll('button')].find(node=>node.dataset.key===String(editingKey));
    (previous??create).focus();
  }
  dialog.addEventListener('cancel',event=>{
    if(!editor.form.hidden&&!editor.busy){event.preventDefault();showList();}
  });
  function paint(){
    editor.refreshChoices();
    const term=search.value.trim().toLocaleLowerCase();
    const recent=new Map();
    for(const [ip,id] of Object.entries(live)){
      if(!recent.has(id))recent.set(id,[]);
      recent.get(id).push(ip);
    }
    const matches=devices.filter(d=>!term||[d.remark,...d.ips,...(recent.get(d.id)||[]),...d.macs.map(m=>m.interface+' '+m.mac)].some(v=>v.toLocaleLowerCase().includes(term)));
    list.replaceChildren(...matches.sort((a,b)=>a.remark.localeCompare(b.remark,'zh-CN')||deviceIdentifier(a).localeCompare(deviceIdentifier(b))).map(device=>{
      const item=el('li'),info=el('div'),addresses=el('div',undefined,'client-remark-list-addresses');
      const edit=button('编辑',()=>showEditor(device));
      edit.setAttribute('aria-label','编辑 '+deviceLabel(device));
      edit.dataset.key=device.id??deviceIdentifier(device);
      const observed=recent.get(device.id)||[],summary=activity[device.id];
      const title=el('div',undefined,'client-device-title');
      const changed=device.ips.some(ip=>conflicts[ip]===device.id);
      const badge=el('span',changed?'地址有冲突':observed.length?'近期可达':device.macs.length?'未确认在线':'手动关联','client-device-badge');
      badge.dataset.state=changed?'conflict':observed.length?'active':'manual';
      title.append(el('strong',device.remark),badge);
      for(const ip of new Set([...observed,...device.ips])){
        const flag=conflicts[ip]===device.id?' · 已暂停':!device.ips.includes(ip)?' · 自动识别':'';
        const line=el('div',undefined,'client-device-line');
        line.append(el('code',ip,'client-remark-ip'),el('span',flag));
        addresses.append(line);
      }
      addresses.append(...device.macs.map(binding=>el('code',binding.interface+' · '+binding.mac,'client-remark-ip')));
      info.append(title,addresses);
      if(summary&&Number.isFinite(summary.bytes)&&summary.last_seen)info.append(el('p','窗口流量 '+bytes(summary.bytes)+' · 最近活动 '+date(summary.last_seen),'client-device-activity'));
      item.append(info,edit);return item;
    }));
    if(!list.childElementCount)list.append(el('li',term?'未找到匹配的设备。':'暂无设备备注。','client-remarks-empty'));
  }
  dialog.addEventListener('close',subscribeClientRemarks(paint),{once:true});
  paint();document.body.append(dialog);showDialog(dialog,trigger);
  const state=session;
  fetch(endpoint+'?view=activity',requestOptions(state)).then(response=>response.ok?response.json():null).then(data=>{
    if(dialog.open&&session===state&&isRecord(data?.activity)){activity=data.activity;paint();}
  }).catch(()=>{});
  loadClientRemarks({force:true,onUnauthorized}).catch(error=>{
    if(dialog.open){message.textContent=error.message;editor.message(error.message);}
  });
  return dialog;
}

export function mountRemarkTools({knownIps,onUnauthorized,onChange,neighborLookup=false}) {
  let activeDialog;
  const load=(force=false)=>loadClientRemarks({force,onUnauthorized}).catch(()=>{});
  const manage=button('设备管理',event=>{
    activeDialog=openRemarksManager({knownIps:knownIps(),onUnauthorized,trigger:event.currentTarget,neighborLookup})??activeDialog;
  });
  const unsubscribe=subscribeClientRemarks(onChange);
  load(true);
  const refresh=setInterval(()=>{if(!document.hidden&&!activeDialog?.open)load(true);},10000);
  return {
    manage,
    refresh:()=>load(true),
    control(ipFor=value=>value,observe=()=>true){
      let ip='',canObserve=false;
      const node=button('',event=>{
        event.stopPropagation();
        if(ip)activeDialog=openRemarkEditor({ip,knownIps:knownIps(),onUnauthorized,trigger:node,neighborLookup:neighborLookup&&canObserve})??activeDialog;
      },'monitor-remark-edit');
      return {node,update(row){
        ip=ipFor(row);canObserve=observe(row);node.hidden=!normalizeClientIp(ip);
        const label='编辑设备备注 '+ip;
        node.setAttribute('aria-label',label);node.title=label;
      }};
    },
    dispose(){clearInterval(refresh);unsubscribe();if(activeDialog?.open)activeDialog.close();},
  };
}
