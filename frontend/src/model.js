// Keep the entire document as the authority. A field changes only on user input.
export const clone=value=>JSON.parse(JSON.stringify(value));
export function documentModel(value={}) {
  const doc=clone(value);
  doc.version ??= 'PaoPaoGateWay 3.1';
  doc.exported_at ??= new Date().toISOString();
  for(const key of ['subs','node-groups','rules']) {
    if(key in doc&&!Array.isArray(doc[key]))throw Error(key+' 必须是数组');
    if(!(key in doc))doc[key]=key==='rules'&&Array.isArray(doc['rule-sets'])?clone(doc['rule-sets']):[];
    if(doc[key].some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw Error(key+' 的每条记录必须是对象');
  }
  for(const key of ['global_monitor','shadowsocks_in','restart_cron'])if(doc[key]&&(typeof doc[key]!=='object'||Array.isArray(doc[key])))throw Error(key+' 必须是对象');
  return doc;
}
export function move(rows,index,offset) {const target=index+offset;if(target<0||target>=rows.length)return;rows.splice(target,0,...rows.splice(index,1));}
export function groupRole(row) {
  return Array.isArray(row?.subs)&&row.subs.length===0&&!row.keywords?.length&&!row.exclude_keywords?.length&&!row.use_pre_proxy?'policy':'node';
}
export function hasNodeFilters(row) {
  const subs=row?.subs;
  return Boolean((Array.isArray(subs)?subs.some(name=>name!=='all'):subs?.length)||row?.keywords?.length||row?.exclude_keywords?.length||row?.use_pre_proxy||row?.pre_proxy_group);
}
export function setGroupRole(row,role) {
  if(role==='policy'){
    row.subs=[];
    delete row.keywords;
    delete row.exclude_keywords;
    delete row.use_pre_proxy;
    delete row.pre_proxy_group;
    delete row.smart_scope;
    delete row.smart_sub;
    delete row.smart_fallback_other;
  }else if(role==='node'&&Array.isArray(row.subs)&&row.subs.length===0)row.subs=['all'];
}
export function groupMode(row) {return row.smart?'smart':row.speedtest_url||row.interval?'speedtest':'manual';}
export function setGroupMode(row,mode) {
  delete row.smart;delete row.speedtest_url;delete row.interval;
  if(mode!=='smart'){delete row.smart_sensitivity;delete row.smart_scope;delete row.smart_sub;delete row.smart_fallback_other;}
  if(mode!=='manual')delete row.failover;
  if(mode==='smart')row.smart=true;
  if(mode==='speedtest'){row.speedtest_url='https://www.gstatic.com/generate_204';row.interval=600;}
}
export function setSmartScope(row,scope,defaultSub='') {
  if(scope==='single_sub'){
    row.smart_scope='single_sub';
    if(!row.smart_sub&&defaultSub)row.smart_sub=defaultSub;
    row.smart_fallback_other ??= true;
  }else if(scope==='per_sub'){
    row.smart_scope='per_sub';
    delete row.smart_sub;delete row.smart_fallback_other;
  }else{
    delete row.smart_scope;delete row.smart_sub;delete row.smart_fallback_other;
  }
}
export function setGroupFailover(row,enabled) {
  if(enabled){
    row.failover=true;
    row.monitor_url ||= 'https://www.youtube.com/generate_204';
    row.expected_status ??= '0';
    row.retries ??= 3;
  }else delete row.failover;
}
export function ruleType(row) {
  const kind=typeof row?.type==='string'?row.type:'';
  if(kind==='rule-set')return 'rule-set';
  if(kind==='url'||(!kind&&row?.url))return 'url';
  return 'manual';
}
export const ruleSetDefaults=()=>({behavior:'classical',format:'auto',interval:86400});
export function setRuleType(row,type) {
  delete row.type;delete row.url;
  if(type==='rule-set'||type==='url'){
    row.type=type;row.url='';
    if(type==='rule-set')for(const [key,value] of Object.entries(ruleSetDefaults()))row[key]??=value;
  }else row.fixrule ||= [];
}
export function exported(doc) {return clone(doc);}
