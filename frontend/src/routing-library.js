import {routingData} from './routing-data.js';
import {ROUTING_TEMPLATES,ensureRuleProvider,insertRuleLines,manualRuleEntries,ruleProviderEntries,formatRuleLine,analyzeRules} from './editor-rules.js';

export const categories={ai:'🤖 AI',streaming:'🎬 流媒体',social:'💬 社交',gaming:'🎮 游戏',tech:'💻 科技',developer:'🛠 开发',finance:'💳 金融',other:'📦 其他'};
export const sources={local:'本地 GEO',meta:'MetaCubeX · MRS',bett:'Bett-Rules · MRS',custom:'自定义 MRS'};
const bases={meta:'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/',bett:'https://cdn.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/'};
export const version='V'+routingData.version+' · '+routingData.commit.slice(0,8);
const index=new Map(routingData.sets.map(row=>[row.key,row]));
const aliases={Netflix:'奈飞 网飞',YouTube:'油管',Telegram:'电报 纸飞机',Google:'谷歌',Apple:'苹果',TikTok:'国际抖音',Spotify:'声田',Steam:'蒸汽',GitHub:'代码托管',ChatGPT:'聊天机器人',Microsoft:'微软'};
const services=routingData.services.map(s=>({...s,sets:[...s.sets]}));
const groups={ai:'ai',google:'tech',apple:'tech',youtube:'streaming',netflix:'streaming',telegram:'social',github:'developer',gaming:'gaming'};
for(const tpl of ROUTING_TEMPLATES){
  for(const svc of tpl.services){
    for(const spec of svc.online){
      const key=spec.url.slice(bases.meta.length,-4).replace('/',':');
      if(!index.has(key)||services.some(s=>s.sets.includes(key)))continue;
      const name=tpl.id==='telegram'?'Telegram':({'google-fcm':'Google FCM','apple-cn':'Apple 国内服务','cn-domain':'中国大陆域名','cn-ip':'中国大陆 IP'}[svc.id]||svc.label.split(' ')[0]);
      const existing=services.find(s=>s.name===name);
      if(existing)existing.sets.push(key);
      else services.push({name,category:groups[tpl.id]||'other',sets:[key],keywords:[svc.label]});
    }
  }
}
const byKey=new Map();
for(const svc of services){
  svc.search=[svc.name,aliases[svc.name],...(svc.keywords||[]),...svc.sets].join(' ').toLowerCase();
  for(const key of svc.sets)byKey.set(key,svc);
}
export function libraryRows(catalog){
  const local=new Set();
  for(const type of ['GEOSITE','GEOIP']){
    for(const tag of catalog[type]||[])local.add(type.toLowerCase()+':'+tag.toLowerCase());
  }
  const keys=new Set([...index.keys(),...local]);
  return {local,services,sets:[...keys].map(key=>({
    name:key,sets:[key],category:key.split(':')[0],search:[key,index.get(key)?.name,byKey.get(key)?.search].join(' ').toLowerCase(),
  }))};
}

export function describeSet(key,local){
  const info=index.get(key);
  return [info?.count!=null?'目录 '+info.count+' 条':'',local.has(key)?'本机已收录':'本机未核实',info?.broad?'宽泛规则':''].filter(Boolean).join(' · ');
}
export function availability(key,source,local){
  if(source==='custom')return true;
  return source==='local'?local.has(key):!!index.get(key)?.sources.includes(source);
}
export function customSpec(value,key){
  let url;
  try{url=new URL(value.trim());}catch{return null;}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.hash||!url.pathname.toLowerCase().endsWith('.mrs'))return null;
  return {...specFor(key,'meta'),url:url.href};
}
function specFor(key,source){
  const [type,tag]=key.split(':');
  return {name:type+'-'+tag,url:bases[source]+type+'/'+tag+'.mrs',behavior:type==='geoip'?'ipcidr':'domain',format:'mrs',interval:86400};
}
const urls=new Map();
for(const row of index.values()){
  for(const source of Object.keys(bases))urls.set(specFor(row.key,source).url,{key:row.key,source});
}
const parents=new Map();
function ancestors(key){
  if(parents.has(key))return parents.get(key);
  const info=index.get(key), result=new Set(), stack=[...(info?.in||[]),...(info?.under||[])];
  while(stack.length){
    const parent=routingData.sets[stack.pop()];
    if(!parent||parent.key===key||result.has(parent.key)||parent.key.split(':')[0]!==key.split(':')[0])continue;
    result.add(parent.key);
    stack.push(...(parent.in||[]));
  }
  parents.set(key,result);
  return result;
}

export function inspectRouting(doc,catalog,accessMode){
  const analysis=analyzeRules(doc);
  const providers=new Map(ruleProviderEntries(doc).map(({row})=>[String(row.name||'').trim(),urls.get(row.url)]));
  const local=new Set();
  for(const type of ['GEOSITE','GEOIP'])for(const tag of catalog[type]||[])local.add(type.toLowerCase()+':'+tag.toLowerCase());
  const seen=new Map(), serviceTargets=new Map();
  analysis.labels=new Map();
  const groups=new Set((doc['node-groups']||[]).map(group=>group.name));
  let domesticDirect=false;
  for(const entry of analysis.entries){
    const {kind,payload,target,invalid}=entry.parsed;
    if(invalid)continue;
    const ref=kind==='RULE-SET'?providers.get(payload):null;
    const direct=kind==='GEOSITE'||kind==='GEOIP';
    const warn=(code,message)=>{
      const issues=analysis.issuesById.get(entry.id)||[];
      if(!issues.length)analysis.summary.totalIssues++;
      issues.push({code,message,tone:'warn'});
      analysis.issuesById.set(entry.id,issues);
      analysis.summary[code]=(analysis.summary[code]||0)+1;
    };
    if(accessMode==='fakeip'&&target==='DIRECT'){
      warn('accessMode','协作模式直连流量已由 LovestDNS 分流，请确认是否误配直连');
    }
    if(target==='DIRECT'&&((direct&&/^cn$/i.test(payload))||
        (kind==='RULE-SET'&&(/^(?:geosite:|geoip:)cn$/i.test(ref?.key)||/^(?:cn|china|geosite-cn|geoip-cn)$/i.test(payload))))){
      domesticDirect=true;
    }
    if(accessMode==='standalone'&&kind==='MATCH'&&!domesticDirect&&(groups.has(target)||target==='GLOBAL')){
      warn('accessMode','独立模式建议添加国内直连规则，避免国内流量绕行代理');
    }
    if(!ref&&!direct)continue;
    const key=ref?.key||kind.toLowerCase()+':'+payload.toLowerCase();
    const svc=byKey.get(key);
    if(svc)analysis.labels.set(entry.id,svc.name);
    if(direct&&!local.has(key)&&!payload.startsWith('!')){
      if(!catalog[kind]?.length)warn('unverified','本机未提供 '+kind+' 标签库，无法核验');
      else if(payload.includes('@'))warn('unverified','本机未核实属性条件 '+payload);
      else warn('missingGeo','本机标签库未找到 '+payload);
    }
    if(ref&&!availability(key,ref.source,local))warn('missingSource','上游文件清单未找到 '+key+'，请核对来源');
    const prev=seen.get(key)||serviceTargets.get(svc);
    if(prev&&prev.parsed.target!==target){
      warn('routeConflict',(svc?.name||key)+' 已在第 '+(prev.flatIndex+1)+' 条指向「'+prev.parsed.target+'」，请核对分流优先级');
    }else if(seen.has(key)&&!analysis.issuesById.get(entry.id)?.some(i=>i.code==='duplicate')){
      warn('routeOverlap','同一标签已在第 '+(seen.get(key).flatIndex+1)+' 条使用');
    }
    for(const parent of ancestors(key)){
      const earlier=seen.get(parent);
      if(!earlier)continue;
      warn('routeOverlap','按 Bettbox 目录，第 '+(earlier.flatIndex+1)+' 条 '+parent+' 可能已覆盖 '+key+'，建议将具体规则前移');
      break;
    }
    if(!seen.has(key))seen.set(key,entry);
    if(svc&&!serviceTargets.has(svc))serviceTargets.set(svc,entry);
  }
  return analysis;
}

export function addCatalogRules(doc,keys,source,target,proxy,position,local,customUrl=''){
  const unique=[...new Set(keys)];
  if(!unique.length||!target||unique.some(key=>!availability(key,source,local)))throw Error('请选择可用的规则来源');
  if(source==='custom'&&(unique.length!==1||!customSpec(customUrl,unique[0])))throw Error('自定义 MRS 需要一个标签和有效的文件地址');
  const lines=[],providers=[];
  const identity=(kind,payload,target)=>JSON.stringify([kind,kind==='RULE-SET'?payload:payload.toLowerCase(),target]);
  const existing=new Set(manualRuleEntries(doc).filter(e=>!e.parsed.invalid).map(({parsed:p})=>identity(p.kind,p.payload,p.target)));
  for(const key of unique){
    const [type,tag]=key.split(':');
    const ip=type==='geoip';
    let kind=type.toUpperCase(),payload=ip?tag.toUpperCase():tag;
    if(source!=='local'){
      const res=ensureRuleProvider(doc,source==='custom'?customSpec(customUrl,key):specFor(key,source),{proxy});
      if(res.added)providers.push(res.row);
      kind='RULE-SET';
      payload=res.name;
    }
    const line=formatRuleLine({kind,payload,target,extra:ip?'no-resolve':''});
    if(!existing.has(identity(kind,payload,target)))lines.push(line);
  }
  const {added}=insertRuleLines(doc,lines,{position,targetName:target});
  return {lines,providers,added,skipped:unique.length-added};
}
