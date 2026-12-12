import {record,text,number,strings,sortRows} from './monitor-model.js';
import {clientSearchText,formatSourceDisplay,matchesRecordFilter,recordLabels,recordDevice,recordedIdentity} from './client-remarks.js';
const port=value=>typeof value==='string'||typeof value==='number'?String(value):'';
const endpoint=(host,port)=>port?(host.includes(':')?'['+host+']':host)+':'+port:host;
export function connectionRow(value) {
  const raw=record(value), metadata=record(raw.metadata);
  return {id:text(raw.id),download:number(raw.download),upload:number(raw.upload),start:text(raw.start),chains:strings(raw.chains),rule:text(raw.rule),rulePayload:text(raw.rulePayload),metadata:{host:text(metadata.host),sourceIP:text(metadata.sourceIP),sourcePort:port(metadata.sourcePort),destinationIP:text(metadata.destinationIP),destinationPort:port(metadata.destinationPort),type:text(metadata.type),network:text(metadata.network),processPath:text(metadata.processPath),sniffHost:text(metadata.sniffHost)}};
}
export const connectionValues={
  host:row=>endpoint(row.metadata.host||row.metadata.destinationIP||'?',row.metadata.destinationPort),
  dl:row=>row.download,ul:row=>row.upload,dlSpeed:row=>row.dlSpeed,ulSpeed:row=>row.ulSpeed,
  chains:row=>[...row.chains].reverse().join(' / '),rule:row=>row.rule+(row.rulePayload?'('+row.rulePayload+')':''),
  active:row=>row.closedAt??row.lastActive,source:row=>formatSourceDisplay(row.metadata.sourceIP||'?',row.metadata.sourcePort),inbound:row=>(row.metadata.type||'?')+'('+(row.metadata.network||'?')+')'
};
export function connectionTracker(limit=100) {
  const previous=new Map();let closed=[];
  return {
    resetRates(){for(const value of previous.values()){value.at=null;value.row.dlSpeed=null;value.row.ulSpeed=null;}},
    update(value,at=Date.now()) {
      if(!value||typeof value!=='object'||Array.isArray(value)||(value.connections!==null&&!Array.isArray(value.connections)))throw Error('连接状态响应无效，请稍后重试。');
      const normalized=(value.connections||[]).map(connectionRow),ids=new Set();
      for(const row of normalized){if(!row.id||ids.has(row.id))throw Error('连接标识不完整或重复，已保留上次状态。');ids.add(row.id);}
      const active=normalized.map((row,index)=>{
        const old=previous.get(row.id),seconds=old?.at!=null&&at>old.at?(at-old.at)/1000:null;
        const rates=seconds&&row.download>=old.row.download&&row.upload>=old.row.upload?{dlSpeed:(row.download-old.row.download)/seconds,ulSpeed:(row.upload-old.row.upload)/seconds}:{dlSpeed:null,ulSpeed:null};
        const lastActive=!old||row.download!==old.row.download||row.upload!==old.row.upload?at:old.row.lastActive;
        // Active rows follow current labels. Freeze the original owner for closed rows.
        const original=recordedIdentity(value.connections[index]);
        const owner=Object.hasOwn(original,'client_device_id')?original.client_device_id:
          (old?.owner??recordDevice(row.metadata.sourceIP,row)?.id??null);
        const result={...row,...rates,lastActive};previous.set(row.id,{row:result,at,owner});return result;
      });
      for(const [id,old]of previous)if(!ids.has(id)){closed.unshift({...old.row,client_device_id:old.owner,dlSpeed:0,ulSpeed:0,closedAt:at});previous.delete(id);}
      closed=closed.slice(0,limit);
      return {active,closed:[...closed],downloadTotal:number(value.downloadTotal),uploadTotal:number(value.uploadTotal)};
    }
  };
}
export function filterConnections(rows,{query='',filters={},sort='active',direction=-1,remarks}={}) {
  const term=query.trim().toLocaleLowerCase();
  const searchableSource=row=>clientSearchText(row.metadata.sourceIP,recordLabels(row.metadata.sourceIP,row,remarks),connectionValues.source(row));
  return sortRows(rows.filter(row=>{
    if(filters.source&&!matchesRecordFilter(row.metadata.sourceIP,row,filters.source,remarks,connectionValues.source(row)))return false;
    for(const key of ['host','chains','rule','inbound'])if(filters[key]&&!connectionValues[key](row).toLocaleLowerCase().includes(filters[key].toLocaleLowerCase()))return false;
    return !term||[...['host','chains','rule','inbound'].map(key=>connectionValues[key](row)),searchableSource(row),row.metadata.destinationIP,row.metadata.processPath].join(' ').toLocaleLowerCase().includes(term);
  }),sort==='source'?searchableSource:connectionValues[sort]||connectionValues.active,direction);
}
