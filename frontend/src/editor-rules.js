// Pure rule parsing, mutation, diagnostics, batch-paste recognition, and built-in routing templates.
// Operates directly on doc.rules so policy-group rules and global rules share a single source of truth.
import {clone,ruleType,ruleSetDefaults} from './model.js';

export const BUILTIN_TARGETS=['DIRECT','REJECT','REJECT-DROP','COMPATIBLE','PASS','PASS-RULE','GLOBAL'];
export const BUILTIN_TARGET_SET=new Set(BUILTIN_TARGETS);
export const PRIMARY_BUILTIN_TARGETS=['DIRECT','REJECT'];

export const RULE_TYPE_CATALOG=[
  {value:'DOMAIN-SUFFIX',label:'域名后缀',placeholder:'如 openai.com',tone:'domain'},
  {value:'DOMAIN',label:'完整域名',placeholder:'如 api.openai.com',tone:'domain'},
  {value:'DOMAIN-KEYWORD',label:'域名关键词',placeholder:'如 openai',tone:'domain'},
  {value:'DOMAIN-WILDCARD',label:'通配域名',placeholder:'如 *.openai.com',tone:'domain'},
  {value:'RULE-SET',label:'规则集',placeholder:'选择或输入规则集名称',tone:'ruleset'},
  {value:'GEOSITE',label:'GeoSite',placeholder:'如 openai、cn',tone:'geo'},
  {value:'GEOIP',label:'GeoIP',placeholder:'如 CN、TELEGRAM',tone:'geo',noResolve:true},
  {value:'IP-CIDR',label:'IPv4 网段',placeholder:'如 192.168.0.0/16',tone:'ip',noResolve:true},
  {value:'IP-CIDR6',label:'IPv6 网段',placeholder:'如 2001:db8::/32',tone:'ip',noResolve:true},
  {value:'SRC-IP-CIDR',label:'源 IP 网段',placeholder:'如 192.168.1.0/24',tone:'ip'},
  {value:'DST-PORT',label:'目标端口',placeholder:'如 443 或 8000-9000',tone:'net'},
  {value:'SRC-PORT',label:'源端口',placeholder:'如 53',tone:'net'},
  {value:'PROCESS-NAME',label:'进程名',placeholder:'如 curl',tone:'net'},
  {value:'IP-ASN',label:'IP-ASN',placeholder:'如 13335',tone:'ip',noResolve:true},
  {value:'NETWORK',label:'网络协议',placeholder:'tcp 或 udp',tone:'net'},
  {value:'MATCH',label:'兜底匹配',placeholder:'匹配所有剩余流量',tone:'match',noPayload:true},
];

export const RULE_TYPE_MAP=new Map(RULE_TYPE_CATALOG.map(item=>[item.value,item]));
export const LOGIC_RULE_TYPES=new Set(['AND','OR','NOT']);
export const REGEX_RULE_TYPES=new Set(['DOMAIN-REGEX','PROCESS-NAME-REGEX','PROCESS-PATH-REGEX']);
export const COMMA_PAYLOAD_TYPES=new Set([
  'AND','OR','NOT','SUB-RULE','DOMAIN-REGEX','PROCESS-NAME-REGEX','PROCESS-PATH-REGEX',
]);
export const ALL_KNOWN_RULE_TYPES=new Set([
  ...RULE_TYPE_CATALOG.map(item=>item.value),
  'DOMAIN-REGEX','IP-SUFFIX','SRC-GEOIP','SRC-IP-ASN','SRC-IP-SUFFIX',
  'IN-PORT','IN-TYPE','IN-USER','IN-NAME','PROCESS-PATH','PROCESS-NAME-REGEX','PROCESS-PATH-REGEX',
  'UID','DSCP','AND','OR','NOT','SUB-RULE','SCRIPT',
]);
export const NO_RESOLVE_TYPES=new Set(['IP-CIDR','IP-CIDR6','IP-ASN','GEOIP']);

const META_RULES_BASE='https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo';
const mrsDomain=(name,slug)=>({name,url:`${META_RULES_BASE}/geosite/${slug}.mrs`,behavior:'domain',format:'mrs',interval:86400});
const mrsIp=(name,slug)=>({name,url:`${META_RULES_BASE}/geoip/${slug}.mrs`,behavior:'ipcidr',format:'mrs',interval:86400,extra:'no-resolve'});

export const ROUTING_TEMPLATES=[
  {
    id:'ai',icon:'🤖',name:'AI 服务',defaultGroupName:'🤖 AI 服务',
    summary:'OpenAI、Claude、Gemini、Copilot、Grok、Perplexity',
    services:[
      {
        id:'openai',label:'OpenAI / ChatGPT',defaultChecked:true,
        online:[mrsDomain('OpenAI','openai')],
        local:['DOMAIN-SUFFIX,openai.com','DOMAIN-SUFFIX,chatgpt.com','DOMAIN-SUFFIX,oaistatic.com','DOMAIN-SUFFIX,oaiusercontent.com','DOMAIN-SUFFIX,sora.com'],
      },
      {
        id:'claude',label:'Claude (Anthropic)',defaultChecked:true,
        online:[mrsDomain('Anthropic','anthropic')],
        local:['DOMAIN-SUFFIX,claude.ai','DOMAIN-SUFFIX,anthropic.com','DOMAIN-SUFFIX,claude.com','DOMAIN-SUFFIX,claudeusercontent.com'],
      },
      {
        id:'gemini',label:'Google Gemini',defaultChecked:true,
        online:[mrsDomain('Gemini','google-gemini')],
        local:['DOMAIN-SUFFIX,gemini.google.com','DOMAIN-SUFFIX,generativelanguage.googleapis.com','DOMAIN-SUFFIX,aistudio.google.com','DOMAIN-SUFFIX,makersuite.google.com','DOMAIN-SUFFIX,deepmind.google'],
      },
      {
        id:'copilot',label:'GitHub Copilot',defaultChecked:false,
        online:[],
        local:['DOMAIN-SUFFIX,githubcopilot.com','DOMAIN-SUFFIX,copilot.microsoft.com','DOMAIN,api.githubcopilot.com'],
      },
      {
        id:'grok',label:'Grok (xAI)',defaultChecked:false,
        online:[mrsDomain('xAI','xai')],
        local:['DOMAIN-SUFFIX,x.ai','DOMAIN-SUFFIX,grok.com'],
      },
      {
        id:'perplexity',label:'Perplexity',defaultChecked:false,
        online:[mrsDomain('Perplexity','perplexity')],
        local:['DOMAIN-SUFFIX,perplexity.ai','DOMAIN-SUFFIX,pplx.ai'],
      },
    ],
  },
  {
    id:'google',icon:'🔍',name:'Google',defaultGroupName:'🔍 Google',
    summary:'Google 搜索、Gmail、Drive、Scholar、FCM',
    services:[
      {
        id:'google-core',label:'Google 核心服务',defaultChecked:true,
        online:[mrsDomain('Google','google')],
        local:['DOMAIN-SUFFIX,google.com','DOMAIN-SUFFIX,googleapis.com','DOMAIN-SUFFIX,gstatic.com','DOMAIN-SUFFIX,gmail.com','DOMAIN-SUFFIX,googleusercontent.com'],
      },
      {
        id:'google-fcm',label:'Google FCM 推送',defaultChecked:false,
        online:[mrsDomain('Google-FCM','googlefcm')],
        local:['DOMAIN-SUFFIX,mtalk.google.com','DOMAIN-SUFFIX,fcm.googleapis.com'],
      },
    ],
  },
  {
    id:'youtube',icon:'📺',name:'YouTube',defaultGroupName:'📺 YouTube',
    summary:'YouTube 视频、YouTube Music 与媒体 CDN',
    services:[
      {
        id:'youtube-core',label:'YouTube',defaultChecked:true,
        online:[mrsDomain('YouTube','youtube')],
        local:['DOMAIN-SUFFIX,youtube.com','DOMAIN-SUFFIX,youtu.be','DOMAIN-SUFFIX,googlevideo.com','DOMAIN-SUFFIX,ytimg.com','DOMAIN-SUFFIX,ggpht.com'],
      },
    ],
  },
  {
    id:'netflix',icon:'🎬',name:'Netflix / 流媒体',defaultGroupName:'🎬 流媒体',
    summary:'Netflix、Disney+、Spotify、TikTok',
    services:[
      {
        id:'netflix-core',label:'Netflix',defaultChecked:true,
        online:[mrsDomain('Netflix','netflix')],
        local:['DOMAIN-SUFFIX,netflix.com','DOMAIN-SUFFIX,nflxvideo.net','DOMAIN-SUFFIX,nflximg.net','DOMAIN-SUFFIX,nflxso.net'],
      },
      {
        id:'disney',label:'Disney+',defaultChecked:false,
        online:[mrsDomain('Disney','disney')],
        local:['DOMAIN-SUFFIX,disneyplus.com','DOMAIN-SUFFIX,disney-plus.net','DOMAIN-SUFFIX,bamgrid.com'],
      },
      {
        id:'spotify',label:'Spotify',defaultChecked:false,
        online:[mrsDomain('Spotify','spotify')],
        local:['DOMAIN-SUFFIX,spotify.com','DOMAIN-SUFFIX,scdn.co','DOMAIN-SUFFIX,spotifycdn.com'],
      },
      {
        id:'tiktok',label:'TikTok',defaultChecked:false,
        online:[mrsDomain('TikTok','tiktok')],
        local:['DOMAIN-SUFFIX,tiktok.com','DOMAIN-SUFFIX,tiktokv.com','DOMAIN-SUFFIX,tiktokcdn.com'],
      },
    ],
  },
  {
    id:'apple',icon:'🍎',name:'Apple',defaultGroupName:'🍎 Apple',
    summary:'Apple 服务、iCloud、App Store',
    services:[
      {
        id:'apple-core',label:'Apple 服务',defaultChecked:true,
        online:[mrsDomain('Apple','apple')],
        local:['DOMAIN-SUFFIX,apple.com','DOMAIN-SUFFIX,icloud.com','DOMAIN-SUFFIX,mzstatic.com','DOMAIN-SUFFIX,cdn-apple.com'],
      },
      {
        id:'apple-cn',label:'Apple 国内直连服务 (apple@cn)',defaultChecked:false,
        online:[mrsDomain('Apple-CN','apple@cn')],
        local:['DOMAIN-SUFFIX,icloud.com.cn','DOMAIN-SUFFIX,apple.com.cn'],
      },
    ],
  },
  {
    id:'github',icon:'💻',name:'GitHub / 开发',defaultGroupName:'💻 开发工具',
    summary:'GitHub、Docker、npm / PyPI 等开发服务',
    services:[
      {
        id:'github-core',label:'GitHub',defaultChecked:true,
        online:[mrsDomain('GitHub','github')],
        local:['DOMAIN-SUFFIX,github.com','DOMAIN-SUFFIX,githubusercontent.com','DOMAIN-SUFFIX,githubassets.com','DOMAIN-SUFFIX,github.io'],
      },
      {
        id:'docker',label:'Docker Hub / 容器镜像',defaultChecked:false,
        online:[mrsDomain('Docker','docker')],
        local:['DOMAIN-SUFFIX,docker.com','DOMAIN-SUFFIX,docker.io','DOMAIN-SUFFIX,ghcr.io'],
      },
      {
        id:'dev-pkg',label:'npm / PyPI / 常用文档',defaultChecked:false,
        online:[],
        local:['DOMAIN-SUFFIX,npmjs.org','DOMAIN-SUFFIX,pypi.org','DOMAIN-SUFFIX,stackoverflow.com','DOMAIN-SUFFIX,crates.io'],
      },
    ],
  },
  {
    id:'telegram',icon:'💬',name:'Telegram',defaultGroupName:'💬 Telegram',
    summary:'Telegram 域名与官方 IP 网段',
    services:[
      {
        id:'telegram-domain',label:'Telegram 域名',defaultChecked:true,
        online:[mrsDomain('Telegram','telegram')],
        local:['DOMAIN-SUFFIX,t.me','DOMAIN-SUFFIX,telegram.org','DOMAIN-SUFFIX,telegram.me','DOMAIN-SUFFIX,telegra.ph','DOMAIN-SUFFIX,tdesktop.com'],
      },
      {
        id:'telegram-ip',label:'Telegram IP 网段',defaultChecked:true,
        online:[mrsIp('Telegram-IP','telegram')],
        local:['IP-CIDR,91.108.4.0/22,no-resolve','IP-CIDR,91.108.8.0/22,no-resolve','IP-CIDR,91.108.56.0/22,no-resolve','IP-CIDR,149.154.160.0/20,no-resolve'],
      },
    ],
  },
  {
    id:'gaming',icon:'🎮',name:'游戏',defaultGroupName:'🎮 游戏',
    summary:'Steam、Epic Games、PlayStation、Nintendo',
    services:[
      {
        id:'steam',label:'Steam',defaultChecked:true,
        online:[mrsDomain('Steam','steam')],
        local:['DOMAIN-SUFFIX,steampowered.com','DOMAIN-SUFFIX,steamcommunity.com','DOMAIN-SUFFIX,steamstatic.com'],
      },
      {
        id:'epic',label:'Epic Games',defaultChecked:false,
        online:[mrsDomain('EpicGames','epicgames')],
        local:['DOMAIN-SUFFIX,epicgames.com','DOMAIN-SUFFIX,unrealengine.com'],
      },
      {
        id:'playstation',label:'PlayStation',defaultChecked:false,
        online:[mrsDomain('PlayStation','playstation')],
        local:['DOMAIN-SUFFIX,playstation.com','DOMAIN-SUFFIX,playstation.net'],
      },
      {
        id:'nintendo',label:'Nintendo',defaultChecked:false,
        online:[mrsDomain('Nintendo','nintendo')],
        local:['DOMAIN-SUFFIX,nintendo.com','DOMAIN-SUFFIX,nintendo.net'],
      },
    ],
  },
  {
    id:'ads',icon:'🛡️',name:'广告拦截',defaultGroupName:'🛡️ 广告拦截',defaultMembers:['REJECT','DIRECT'],
    summary:'综合广告与遥测拦截规则（建议默认选 REJECT）',
    services:[
      {
        id:'ads-all',label:'综合广告与追踪域名 (category-ads-all)',defaultChecked:true,
        online:[mrsDomain('Ads','category-ads-all')],
        local:['DOMAIN-SUFFIX,doubleclick.net','DOMAIN-SUFFIX,googlesyndication.com','DOMAIN-SUFFIX,googleadservices.com','DOMAIN-SUFFIX,adservice.google.com'],
      },
    ],
  },
  {
    id:'cn-direct',icon:'🇨🇳',name:'国内直连',defaultGroupName:'🇨🇳 国内直连',defaultMembers:['DIRECT'],
    summary:'中国大陆域名、CN IP 与局域网直连',
    services:[
      {
        id:'cn-domain',label:'国内常见网站域名 (cn)',defaultChecked:true,
        online:[mrsDomain('CN-Domain','cn')],
        local:['GEOSITE,cn'],
      },
      {
        id:'cn-ip',label:'中国大陆 IP 网段 (geoip-cn)',defaultChecked:true,
        online:[mrsIp('CN-IP','cn')],
        local:['GEOIP,CN,no-resolve'],
      },
      {
        id:'lan-private',label:'局域网与私有 IP 段',defaultChecked:true,
        online:[],
        local:['IP-CIDR,127.0.0.0/8,no-resolve','IP-CIDR,10.0.0.0/8,no-resolve','IP-CIDR,172.16.0.0/12,no-resolve','IP-CIDR,192.168.0.0/16,no-resolve'],
        alwaysLocal:true,
      },
    ],
  },
  {
    id:'foreign-proxy',icon:'🌍',name:'国外代理',defaultGroupName:'🌍 国外代理',
    summary:'非大陆网站与兜底代理分流',
    services:[
      {
        id:'non-cn',label:'非大陆常见网站 (geolocation-!cn)',defaultChecked:true,
        online:[mrsDomain('Non-CN','geolocation-!cn')],
        local:['GEOSITE,geolocation-!cn'],
      },
      {
        id:'catch-all',label:'兜底规则 (MATCH)',defaultChecked:false,
        online:[],
        local:['MATCH'],
        alwaysLocal:true,
      },
    ],
  },
];

export function safeName(value) {
  return typeof value==='string'?value.trim():'';
}

export function isValidGroupName(value) {
  if(typeof value!=='string')return false;
  const trimmed=value.trim();
  return Boolean(trimmed)&&value===trimmed&&trimmed.length<=256&&!/[\r\n,]/.test(trimmed);
}

export function isReservedGroupName(value) {
  return BUILTIN_TARGET_SET.has(safeName(value));
}

export function isUsableGroupName(value) {
  return isValidGroupName(value)&&!isReservedGroupName(value);
}

export function isValidProviderName(value) {
  if(typeof value!=='string')return false;
  const trimmed=value.trim();
  return Boolean(trimmed)&&value===trimmed&&trimmed.length<=200&&!/[\r\n,]/.test(trimmed);
}

export function uniqueCopyName(baseName,existingNames) {
  const existing=new Set(existingNames);
  const base=safeName(baseName);
  if(!base)return '';
  let candidate=`${base} 副本`;
  let n=2;
  while(existing.has(candidate)){
    candidate=`${base} 副本 ${n++}`;
  }
  return candidate;
}

export function isIpv4(value) {
  const parts=String(value||'').split('.');
  if(parts.length!==4)return false;
  return parts.every(part=>/^(?:0|[1-9]\d{0,2})$/.test(part)&&Number(part)<=255);
}

export function isIpv4Cidr(value) {
  const text=String(value||'');
  const slash=text.indexOf('/');
  if(slash<0||text.indexOf('/',slash+1)>=0)return false;
  const ip=text.slice(0,slash),prefix=text.slice(slash+1);
  if(!/^(?:0|[1-9]\d?)$/.test(prefix))return false;
  const bits=Number(prefix);
  return bits>=0&&bits<=32&&isIpv4(ip);
}

export function isIpv6(value) {
  const text=String(value||'');
  if(!text||!text.includes(':')||!/^[0-9a-fA-F:.]+$/.test(text))return false;
  if(text.includes(':::'))return false;
  const halves=text.split('::');
  if(halves.length>2)return false;
  const parseSide=side=>{
    if(!side)return 0;
    const parts=side.split(':');
    let count=0;
    for(let i=0;i<parts.length;i++){
      const part=parts[i];
      if(!part)return -1;
      if(i===parts.length-1&&part.includes('.')){
        if(!isIpv4(part))return -1;
        count+=2;
      }else if(/^[0-9a-fA-F]{1,4}$/.test(part)){
        count+=1;
      }else{
        return -1;
      }
    }
    return count;
  };
  if(halves.length===1){
    return parseSide(halves[0])===8;
  }
  const left=parseSide(halves[0]);
  const right=parseSide(halves[1]);
  if(left<0||right<0)return false;
  if(halves[0].includes('.'))return false;
  return left+right<8;
}

export function isIpv6Cidr(value) {
  const text=String(value||'');
  const slash=text.indexOf('/');
  if(slash<0||text.indexOf('/',slash+1)>=0)return false;
  const ip=text.slice(0,slash),prefix=text.slice(slash+1);
  if(!/^(?:0|[1-9]\d{0,2})$/.test(prefix))return false;
  const bits=Number(prefix);
  return bits>=0&&bits<=128&&isIpv6(ip);
}

function isDomain(value) {
  const clean=value.replace(/\.$/,'');
  if(!clean||!clean.includes('.')||clean.length>253)return false;
  const labels=clean.split('.');
  if(labels.every(label=>/^\d+$/.test(label)))return false;
  return labels.every(label=>label.length>0&&label.length<=63&&/^[a-zA-Z0-9](?:[a-zA-Z0-9-_]*[a-zA-Z0-9])?$/.test(label));
}

function trimmedSpan(text,start,end) {
  while(start<end&&/\s/.test(text[start]))start++;
  while(end>start&&/\s/.test(text[end-1]))end--;
  return [start,end];
}

function logicalChildren(rule,start,end) {
  if(start>=end||rule[start]!=='('||rule[end-1]!==')')return null;
  const children=[];
  let depth=0,childStart=0;
  for(let pos=start+1;pos<end-1;pos++){
    const ch=rule[pos];
    if(ch==='('){
      if(depth===0)childStart=pos+1;
      depth++;
    }else if(ch===')'){
      depth--;
      if(depth<0)return null;
      if(depth===0)children.push([childStart,pos]);
    }else if(depth===0&&ch!==','&&!/\s/.test(ch)){
      return null;
    }
  }
  return depth===0&&children.length?children:null;
}

export function ruleProviderSpans(rule,kind,payloadSpan) {
  if(!payloadSpan)return [];
  const result=[];
  const pending=[[kind,payloadSpan]];
  while(pending.length){
    const [currentKind,[rawStart,rawEnd]]=pending.pop();
    if(currentKind==='RULE-SET'){
      const comma=rule.indexOf(',',rawStart);
      const end=comma>=0&&comma<rawEnd?comma:rawEnd;
      const span=trimmedSpan(rule,rawStart,end);
      if(span[0]===span[1])return null;
      result.push(span);
    }else if(LOGIC_RULE_TYPES.has(currentKind)){
      const [start,end]=trimmedSpan(rule,rawStart,rawEnd);
      const children=logicalChildren(rule,start,end);
      if(!children)return null;
      if(currentKind==='NOT'&&children.length!==1)return null;
      for(let i=children.length-1;i>=0;i--){
        const [cStart,cEnd]=children[i];
        const first=rule.indexOf(',',cStart);
        if(first<0||first>=cEnd)return null;
        const childKind=rule.slice(cStart,first).trim().toUpperCase();
        const childPayload=trimmedSpan(rule,first+1,cEnd);
        if(!childKind||childKind==='MATCH'||childKind==='SUB-RULE'||childPayload[0]===childPayload[1])return null;
        pending.push([childKind,childPayload]);
      }
    }
  }
  return result;
}

export function parseRuleLine(rawLine) {
  if(rawLine!==null&&rawLine!==undefined&&typeof rawLine!=='string'){
    throw Error('规则行必须是字符串');
  }
  const raw=rawLine??'';
  const trimmed=raw.trim();
  if(!trimmed){
    return {raw,trimmed:'',kind:'EMPTY',payload:'',target:'',extra:'',structured:false,isBlank:true,isComment:false,invalid:false,providers:[],providerSpans:[],targetSpan:null};
  }
  if(trimmed.startsWith('#')){
    return {raw,trimmed,kind:'COMMENT',payload:trimmed,target:'',extra:'',structured:false,isBlank:false,isComment:true,invalid:false,providers:[],providerSpans:[],targetSpan:null};
  }
  const first=raw.indexOf(',');
  const kind=first>0?raw.slice(0,first).trim().toUpperCase():'';
  if(!kind){
    return {raw,trimmed,kind:'RAW',payload:trimmed,target:'',extra:'',structured:false,isBlank:false,isComment:false,invalid:true,providers:[],providerSpans:[],targetSpan:null};
  }
  if(kind==='MATCH'){
    const restStart=first+1;
    const extraComma=raw.indexOf(',',restStart);
    const targetSpan=trimmedSpan(raw,restStart,extraComma<0?raw.length:extraComma);
    if(targetSpan[0]===targetSpan[1]){
      return {raw,trimmed,kind,payload:'',target:'',extra:'',structured:false,isBlank:false,isComment:false,invalid:true,providers:[],providerSpans:[],targetSpan:null};
    }
    const target=raw.slice(targetSpan[0],targetSpan[1]);
    const extra=extraComma<0?'':raw.slice(extraComma+1).trim();
    return {raw,trimmed,kind,payload:'',target,extra,structured:true,isBlank:false,isComment:false,invalid:false,providers:[],providerSpans:[],targetSpan};
  }
  const isCommaPayload=COMMA_PAYLOAD_TYPES.has(kind);
  const separator=isCommaPayload?raw.lastIndexOf(','):raw.indexOf(',',first+1);
  if(separator<=first){
    return {raw,trimmed,kind,payload:raw.slice(first+1).trim(),target:'',extra:'',structured:false,isBlank:false,isComment:false,invalid:true,providers:[],providerSpans:[],targetSpan:null};
  }
  const payloadSpan=trimmedSpan(raw,first+1,separator);
  if(payloadSpan[0]===payloadSpan[1]){
    return {raw,trimmed,kind,payload:'',target:'',extra:'',structured:false,isBlank:false,isComment:false,invalid:true,providers:[],providerSpans:[],targetSpan:null};
  }
  const targetStart=separator+1;
  const extraComma=isCommaPayload?-1:raw.indexOf(',',targetStart);
  const targetSpan=trimmedSpan(raw,targetStart,extraComma<0?raw.length:extraComma);
  if(targetSpan[0]===targetSpan[1]){
    return {raw,trimmed,kind,payload:raw.slice(payloadSpan[0],payloadSpan[1]),target:'',extra:'',structured:false,isBlank:false,isComment:false,invalid:true,providers:[],providerSpans:[],targetSpan:null};
  }
  const payload=raw.slice(payloadSpan[0],payloadSpan[1]);
  const target=raw.slice(targetSpan[0],targetSpan[1]);
  const extra=extraComma<0?'':raw.slice(extraComma+1).trim();
  const spans=kind==='SUB-RULE'?[]:ruleProviderSpans(raw,kind,payloadSpan);
  const invalid=kind==='SUB-RULE'||spans===null;
  const providers=(spans||[]).map(([s,e])=>raw.slice(s,e));
  return {
    raw,trimmed,kind,payload,target,extra,
    structured:!isCommaPayload&&!invalid,
    isLogic:isCommaPayload,
    isBlank:false,isComment:false,invalid,
    providers,providerSpans:spans||[],targetSpan,
  };
}

export function formatRuleLine({kind,payload='',target='',extra='',raw,structured=true}) {
  if(!structured&&typeof raw==='string')return raw;
  const cleanKind=String(kind||'DOMAIN-SUFFIX').trim().toUpperCase();
  const cleanPayload=String(payload||'').trim();
  const cleanTarget=String(target||'').trim();
  const cleanExtra=String(extra||'').trim();
  if(cleanKind==='MATCH')return cleanExtra?`MATCH,${cleanTarget},${cleanExtra}`:`MATCH,${cleanTarget}`;
  return cleanExtra?`${cleanKind},${cleanPayload},${cleanTarget},${cleanExtra}`:`${cleanKind},${cleanPayload},${cleanTarget}`;
}

export function validateStructuredRule({kind,payload='',target='',extra=''}) {
  const cleanKind=String(kind||'').trim().toUpperCase();
  const cleanPayload=String(payload||'').trim();
  const cleanTarget=String(target||'').trim();
  const cleanExtra=String(extra||'').trim();
  if(!cleanKind||cleanKind==='RAW'||cleanKind==='SUB-RULE'||COMMA_PAYLOAD_TYPES.has(cleanKind)){
    return {valid:false,error:'请选择有效的结构化规则类型'};
  }
  if(!cleanTarget||/[\r\n,]/.test(cleanTarget)){
    return {valid:false,error:'请选择有效的目标策略'};
  }
  if(cleanKind!=='MATCH'){
    if(!cleanPayload)return {valid:false,error:'请填写匹配内容'};
    if(/[\r\n,]/.test(cleanPayload))return {valid:false,error:'结构化规则的匹配内容不能包含逗号或换行符'};
    if((cleanKind==='IP-CIDR'||cleanKind==='SRC-IP-CIDR')&&!isIpv4Cidr(cleanPayload)){
      return {valid:false,error:'请填写有效的 IPv4 网段（如 192.168.0.0/16 或 8.8.8.8/32）'};
    }
    if(cleanKind==='IP-CIDR6'&&!isIpv6Cidr(cleanPayload)){
      return {valid:false,error:'请填写有效的 IPv6 网段（如 2001:db8::/32 或 ::/0）'};
    }
  }
  if(/[\r\n]/.test(cleanExtra)){
    return {valid:false,error:'附加参数不能包含换行符'};
  }
  const line=formatRuleLine({kind:cleanKind,payload:cleanPayload,target:cleanTarget,extra:cleanExtra});
  const parsed=parseRuleLine(line);
  if(parsed.invalid||parsed.kind!==cleanKind||parsed.target!==cleanTarget||(cleanKind!=='MATCH'&&parsed.payload!==cleanPayload)){
    return {valid:false,error:'规则语法无效或目标策略被分隔符破坏'};
  }
  return {valid:true,line};
}

export function replaceRuleTarget(rawLine,newTarget) {
  if(!isValidGroupName(newTarget)&&!BUILTIN_TARGET_SET.has(newTarget))return rawLine;
  const parsed=parseRuleLine(rawLine);
  if(!parsed.targetSpan||parsed.kind==='SUB-RULE')return rawLine;
  const [start,end]=parsed.targetSpan;
  const next=rawLine.slice(0,start)+newTarget+rawLine.slice(end);
  const verified=parseRuleLine(next);
  if(verified.invalid||verified.target!==newTarget)return rawLine;
  return next;
}

export function replaceRuleProvider(rawLine,oldName,newName) {
  if(!oldName||!newName||oldName===newName)return rawLine;
  const parsed=parseRuleLine(rawLine);
  if(!parsed.providerSpans.length)return rawLine;
  let next=rawLine;
  const ordered=[...parsed.providerSpans].sort((a,b)=>b[0]-a[0]);
  for(const [start,end] of ordered){
    if(next.slice(start,end)===oldName){
      next=next.slice(0,start)+newName+next.slice(end);
    }
  }
  return next;
}

export function ruleTypeLabel(kind) {
  return RULE_TYPE_MAP.get(kind)?.label||kind;
}

export function ruleTypeTone(kind) {
  if(LOGIC_RULE_TYPES.has(kind))return 'logic';
  return RULE_TYPE_MAP.get(kind)?.tone||'other';
}

export function normalizeRulePriorities(doc) {
  if(!Array.isArray(doc?.rules))return;
  doc.rules.forEach((row,index)=>{row.priority=(index+1)*10;});
}

export function numericPriority(row) {
  return typeof row?.priority==='number'&&Number.isFinite(row.priority)?row.priority:0;
}

export function nextRuleBlockPriority(doc) {
  const rows=Array.isArray(doc?.rules)?doc.rules:[];
  if(!rows.length)return 10;
  return Math.max(...rows.map(numericPriority))+10;
}

// Match sb-ppgw priority_order(): stable sort by priority ascending while preserving original index.
export function orderedRuleBlocks(doc) {
  const rows=Array.isArray(doc?.rules)?doc.rules:[];
  return rows
    .map((row,index)=>({row,index,priority:numericPriority(row)}))
    .sort((a,b)=>a.priority-b.priority||a.index-b.index);
}

// Move a block by offset in effective priority order without reordering any unrelated blocks.
export function moveOrderedRuleBlock(doc,orderedIndex,offset) {
  const ordered=orderedRuleBlocks(doc);
  const targetOrdered=orderedIndex+offset;
  if(orderedIndex<0||targetOrdered<0||orderedIndex>=ordered.length||targetOrdered>=ordered.length)return false;
  const nextOrder=ordered.map(item=>item.row);
  const [moved]=nextOrder.splice(orderedIndex,1);
  nextOrder.splice(targetOrdered,0,moved);
  // Assign strictly increasing priorities matching the new effective order while keeping array positions intact.
  nextOrder.forEach((row,i)=>{row.priority=(i+1)*10;});
  return true;
}

export function addRuleBlock(doc,row,{at='end'}={}) {
  if(!Array.isArray(doc?.rules))return -1;
  if(at==='before-manual'){
    const minP=doc.rules.length?Math.min(...doc.rules.map(numericPriority)):20;
    row.priority=minP>10?minP-10:minP-1;
    const firstManual=doc.rules.findIndex(r=>ruleType(r)==='manual');
    if(firstManual>=0){doc.rules.splice(firstManual,0,row);return firstManual;}
    doc.rules.push(row);
    return doc.rules.length-1;
  }
  row.priority=nextRuleBlockPriority(doc);
  doc.rules.push(row);
  return doc.rules.length-1;
}

export function duplicateRuleBlock(doc,physicalIndex) {
  const rows=doc?.rules;
  const source=rows?.[physicalIndex];
  if(!source)return -1;
  const ordered=orderedRuleBlocks(doc);
  const pos=ordered.findIndex(item=>item.index===physicalIndex);
  const duplicate=clone(source);
  delete duplicate._clash_id;
  if(ruleType(duplicate)==='rule-set'&&safeName(duplicate.name)){
    const existingNames=ruleProviderEntries(doc).map(e=>safeName(e.row.name)).filter(Boolean);
    duplicate.name=uniqueCopyName(duplicate.name,existingNames);
  }else if(safeName(duplicate.name)){
    duplicate.name=`${safeName(duplicate.name)} 副本`;
  }
  const sourceP=numericPriority(source);
  const nextItem=ordered[pos+1];
  if(!nextItem){
    duplicate.priority=sourceP+10;
  }else if(nextItem.priority-sourceP>1){
    duplicate.priority=Math.floor((sourceP+nextItem.priority)/2);
  }else{
    // Bump only blocks strictly after source in effective order so nothing before source moves.
    duplicate.priority=sourceP+1;
    for(let i=pos+1;i<ordered.length;i++){
      if(numericPriority(ordered[i].row)<=numericPriority(ordered[i-1].row)||i===pos+1){
        ordered[i].row.priority=Math.max(numericPriority(ordered[i].row),duplicate.priority)+10*(i-pos);
      }
    }
  }
  rows.splice(physicalIndex+1,0,duplicate);
  return physicalIndex+1;
}

export function materializeLegacyManualBlocks(doc) {
  for(const row of doc?.rules||[]){
    if(ruleType(row)!=='manual')continue;
    if(row.fixrule!==undefined&&row.fixrule!==null){
      if(!Array.isArray(row.fixrule)||row.fixrule.some(item=>typeof item!=='string')){
        throw Error('rules.fixrule 必须是字符串数组');
      }
    }else if(typeof row.content==='string'){
      row.fixrule=row.content===''?[]:row.content.split(/\r?\n/);
      delete row.content;
    }
  }
}

function readManualLines(block) {
  if(Array.isArray(block?.fixrule))return block.fixrule;
  if(typeof block?.content==='string')return block.content===''?[]:block.content.split(/\r?\n/);
  return [];
}

function ensureFixruleArray(block) {
  if(!Array.isArray(block.fixrule)){
    // Preserve exact line indices (including blank lines & comments) when converting legacy string content.
    if(typeof block.content==='string'){
      block.fixrule=block.content===''?[]:block.content.split(/\r?\n/);
      delete block.content;
    }else{
      block.fixrule=[];
    }
  }
  return block.fixrule;
}

export function manualRuleBlocks(doc) {
  return orderedRuleBlocks(doc).filter(({row})=>ruleType(row)==='manual');
}

export function ruleProviderEntries(doc) {
  return orderedRuleBlocks(doc).filter(({row})=>ruleType(row)==='rule-set');
}

export function urlRuleEntries(doc) {
  return orderedRuleBlocks(doc).filter(({row})=>ruleType(row)==='url');
}

export function manualRuleEntries(doc,{includeComments=false}={}) {
  const entries=[];
  for(const {row,index:blockIndex} of manualRuleBlocks(doc)){
    const lines=readManualLines(row);
    for(let lineIndex=0;lineIndex<lines.length;lineIndex++){
      const raw=lines[lineIndex];
      const parsed=parseRuleLine(raw);
      if(parsed.isBlank)continue;
      if(parsed.isComment&&!includeComments)continue;
      entries.push({
        id:`${blockIndex}:${lineIndex}`,
        flatIndex:entries.length,
        blockIndex,
        lineIndex,
        block:row,
        raw,
        parsed,
      });
    }
  }
  return entries;
}

export function rulesForTarget(doc,targetName) {
  if(!targetName)return [];
  return manualRuleEntries(doc).filter(entry=>entry.parsed.kind!=='SUB-RULE'&&entry.parsed.target===targetName);
}

export function ruleCountByTarget(doc) {
  const counts=new Map();
  for(const entry of manualRuleEntries(doc)){
    if(entry.parsed.kind==='SUB-RULE')continue;
    const target=entry.parsed.target;
    if(target)counts.set(target,(counts.get(target)||0)+1);
  }
  return counts;
}

export function hasOtherMatchRule(doc,excludeBlockIndex=-1,excludeLineIndex=-1) {
  return manualRuleEntries(doc).some(entry=>
    entry.parsed.kind==='MATCH'
    &&!(entry.blockIndex===excludeBlockIndex&&entry.lineIndex===excludeLineIndex),
  );
}

export function ruleKey(parsed) {
  if(!parsed||parsed.isBlank||parsed.isComment)return '';
  if(parsed.kind==='MATCH')return 'MATCH';
  return `${parsed.kind},${parsed.payload.toLowerCase()}`;
}

export function hasDuplicateRule(doc,candidateLine,exactLineSet=null) {
  const candidateExact=parseRuleLine(candidateLine).trimmed;
  if(!candidateExact)return false;
  if(exactLineSet)return exactLineSet.has(candidateExact);
  for(const entry of manualRuleEntries(doc)){
    if(entry.parsed.trimmed===candidateExact)return true;
  }
  return false;
}

export function insertRuleLine(doc,rawLine,{position='after-group',targetName='',matchMode='append'}={}) {
  const line=String(rawLine||'').trim();
  if(!line)return {added:false,reason:'empty'};
  const parsedLine=parseRuleLine(line);
  const entries=manualRuleEntries(doc);
  if(entries.some(entry=>entry.parsed.trimmed===parsedLine.trimmed)){
    return {added:false,duplicate:true};
  }
  const isMatchLine=parsedLine.kind==='MATCH';
  if(isMatchLine){
    const existingMatch=entries.find(entry=>entry.parsed.kind==='MATCH');
    if(existingMatch){
      if(matchMode==='skip')return {added:false,duplicate:true,reason:'match-exists'};
      if(matchMode==='replace'){
        const list=ensureFixruleArray(existingMatch.block);
        list[existingMatch.lineIndex]=line;
        return {added:true,replaced:true,blockIndex:existingMatch.blockIndex,lineIndex:existingMatch.lineIndex};
      }
    }
  }

  const blocks=manualRuleBlocks(doc);
  if(!blocks.length){
    const block={priority:nextRuleBlockPriority(doc),remark:'分流规则',fixrule:[line]};
    doc.rules.push(block);
    return {added:true,blockIndex:doc.rules.length-1,lineIndex:0};
  }

  if(position==='top'){
    const firstBlock=blocks[0];
    const list=ensureFixruleArray(firstBlock.row);
    list.unshift(line);
    return {added:true,blockIndex:firstBlock.index,lineIndex:0};
  }
  if(position==='end'||isMatchLine){
    const lastBlock=blocks[blocks.length-1];
    const list=ensureFixruleArray(lastBlock.row);
    list.push(line);
    return {added:true,blockIndex:lastBlock.index,lineIndex:list.length-1};
  }
  const firstMatch=entries.find(entry=>entry.parsed.kind==='MATCH');
  const limitFlat=firstMatch?firstMatch.flatIndex:entries.length;
  if(position==='after-group'&&targetName){
    let lastSameTarget=null;
    for(let i=0;i<limitFlat;i++){
      if(entries[i].parsed.target===targetName)lastSameTarget=entries[i];
    }
    if(lastSameTarget){
      const list=ensureFixruleArray(lastSameTarget.block);
      const insertAt=lastSameTarget.lineIndex+1;
      list.splice(insertAt,0,line);
      return {added:true,blockIndex:lastSameTarget.blockIndex,lineIndex:insertAt};
    }
  }
  if(firstMatch){
    const list=ensureFixruleArray(firstMatch.block);
    list.splice(firstMatch.lineIndex,0,line);
    return {added:true,blockIndex:firstMatch.blockIndex,lineIndex:firstMatch.lineIndex};
  }
  const lastBlock=blocks[blocks.length-1];
  const list=ensureFixruleArray(lastBlock.row);
  list.push(line);
  return {added:true,blockIndex:lastBlock.index,lineIndex:list.length-1};
}

// O(N + M) bulk insertion preserving exact single-insert semantics without re-parsing doc.rules per line.
export function insertRuleLines(doc,rawLines,{position='after-group',targetName='',matchMode='skip'}={}) {
  const entries=manualRuleEntries(doc);
  const existingSet=new Set(entries.map(e=>e.parsed.trimmed));
  let hasMatch=entries.some(e=>e.parsed.kind==='MATCH');
  const normalLines=[],matchLines=[];
  let skipped=0;

  for(const raw of rawLines){
    const line=String(raw||'').trim();
    if(!line){skipped++;continue;}
    const parsed=parseRuleLine(line);
    if(parsed.invalid||existingSet.has(parsed.trimmed)){skipped++;continue;}
    if(parsed.kind==='MATCH'){
      if(hasMatch&&matchMode==='skip'){skipped++;continue;}
      hasMatch=true;
      existingSet.add(parsed.trimmed);
      matchLines.push(line);
    }else{
      existingSet.add(parsed.trimmed);
      normalLines.push(line);
    }
  }
  const added=normalLines.length+matchLines.length;
  if(!added)return {added:0,skipped};

  const blocks=manualRuleBlocks(doc);
  if(!blocks.length){
    const block={priority:nextRuleBlockPriority(doc),remark:'分流规则',fixrule:[...normalLines,...matchLines]};
    doc.rules.push(block);
    return {added,skipped};
  }

  if(normalLines.length){
    if(position==='top'){
      ensureFixruleArray(blocks[0].row).unshift(...normalLines);
    }else if(position==='end'){
      ensureFixruleArray(blocks[blocks.length-1].row).push(...normalLines);
    }else{
      const firstMatch=entries.find(entry=>entry.parsed.kind==='MATCH');
      const limitFlat=firstMatch?firstMatch.flatIndex:entries.length;
      let targetAnchor=null;
      if(position==='after-group'&&targetName){
        for(let i=0;i<limitFlat;i++){
          if(entries[i].parsed.target===targetName)targetAnchor=entries[i];
        }
      }
      if(targetAnchor){
        ensureFixruleArray(targetAnchor.block).splice(targetAnchor.lineIndex+1,0,...normalLines);
      }else if(firstMatch){
        ensureFixruleArray(firstMatch.block).splice(firstMatch.lineIndex,0,...normalLines);
      }else{
        ensureFixruleArray(blocks[blocks.length-1].row).push(...normalLines);
      }
    }
  }
  if(matchLines.length){
    ensureFixruleArray(blocks[blocks.length-1].row).push(...matchLines);
  }
  return {added,skipped};
}

export function updateRuleLine(doc,blockIndex,lineIndex,nextLine,expectedRaw) {
  const block=doc?.rules?.[blockIndex];
  if(!block||ruleType(block)!=='manual')return false;
  const current=readManualLines(block);
  if(lineIndex<0||lineIndex>=current.length)return false;
  if(expectedRaw!==undefined&&current[lineIndex]!==expectedRaw)return false;
  const list=ensureFixruleArray(block);
  list[lineIndex]=String(nextLine??'').trim();
  return true;
}

export function removeRuleLine(doc,blockIndex,lineIndex,expectedRaw) {
  const block=doc?.rules?.[blockIndex];
  if(!block||ruleType(block)!=='manual')return false;
  const current=readManualLines(block);
  if(lineIndex<0||lineIndex>=current.length)return false;
  if(expectedRaw!==undefined&&current[lineIndex]!==expectedRaw)return false;
  const list=ensureFixruleArray(block);
  list.splice(lineIndex,1);
  return true;
}

export function removeRuleEntries(doc,refs) {
  const ordered=[...refs].sort((a,b)=>b.blockIndex-a.blockIndex||b.lineIndex-a.lineIndex);
  let removed=0;
  for(const ref of ordered){
    if(removeRuleLine(doc,ref.blockIndex,ref.lineIndex,ref.raw))removed++;
  }
  return removed;
}

export function reorderVisualRule(doc,fromFlatIndex,toFlatIndex) {
  const entries=manualRuleEntries(doc);
  if(fromFlatIndex===toFlatIndex||fromFlatIndex<0||toFlatIndex<0||fromFlatIndex>=entries.length||toFlatIndex>=entries.length)return false;
  const source=entries[fromFlatIndex];
  const dest=entries[toFlatIndex];
  const sourceList=ensureFixruleArray(source.block);
  const [moved]=sourceList.splice(source.lineIndex,1);
  if(source.block===dest.block){
    sourceList.splice(dest.lineIndex,0,moved);
  }else{
    const destList=ensureFixruleArray(dest.block);
    const insertAt=fromFlatIndex<toFlatIndex?dest.lineIndex+1:dest.lineIndex;
    destList.splice(insertAt,0,moved);
  }
  return true;
}

export function remapFlatIndexAfterMove(index,fromFlat,toFlat) {
  if(index===fromFlat)return toFlat;
  if(fromFlat<toFlat&&index>fromFlat&&index<=toFlat)return index-1;
  if(fromFlat>toFlat&&index>=toFlat&&index<fromFlat)return index+1;
  return index;
}

export function batchChangeRuleTarget(doc,refs,newTarget) {
  if(!isValidGroupName(newTarget)&&!BUILTIN_TARGET_SET.has(newTarget))return 0;
  let updated=0;
  for(const ref of refs){
    const block=doc?.rules?.[ref.blockIndex];
    if(!block||ruleType(block)!=='manual')continue;
    const current=readManualLines(block);
    const line=current[ref.lineIndex];
    if(typeof line!=='string')continue;
    if(ref.raw!==undefined&&line!==ref.raw)continue;
    const next=replaceRuleTarget(line,newTarget);
    if(next!==line){
      const list=ensureFixruleArray(block);
      list[ref.lineIndex]=next;
      updated++;
    }
  }
  return updated;
}

export function renameGroupReferences(doc,oldName,newName) {
  if(!isUsableGroupName(oldName)||!isUsableGroupName(newName)||oldName===newName)return {rulesUpdated:0,groupsUpdated:0,providersUpdated:0};
  let rulesUpdated=0,groupsUpdated=0,providersUpdated=0;
  for(const {row} of manualRuleBlocks(doc)){
    const current=readManualLines(row);
    let blockChanged=false;
    for(let i=0;i<current.length;i++){
      const parsed=parseRuleLine(current[i]);
      if(parsed.target!==oldName||parsed.kind==='SUB-RULE')continue;
      const next=replaceRuleTarget(current[i],newName);
      if(next!==current[i]){
        if(!blockChanged){ensureFixruleArray(row);blockChanged=true;}
        row.fixrule[i]=next;
        rulesUpdated++;
      }
    }
  }
  for(const group of doc['node-groups']||[]){
    let touched=false;
    if(Array.isArray(group.include)&&group.include.includes(oldName)){
      group.include=[...new Set(group.include.map(name=>name===oldName?newName:name))];
      touched=true;
    }
    if(group.pre_proxy_group===oldName){
      group.pre_proxy_group=newName;
      touched=true;
    }
    if(touched)groupsUpdated++;
  }
  for(const {row} of ruleProviderEntries(doc)){
    if(row.proxy===oldName){row.proxy=newName;providersUpdated++;}
  }
  return {rulesUpdated,groupsUpdated,providersUpdated};
}

export function renameRuleProviderReferences(doc,oldName,newName) {
  if(!oldName||!isValidProviderName(newName)||oldName===newName)return 0;
  let updated=0;
  for(const {row} of manualRuleBlocks(doc)){
    const current=readManualLines(row);
    let blockChanged=false;
    for(let i=0;i<current.length;i++){
      const next=replaceRuleProvider(current[i],oldName,newName);
      if(next!==current[i]){
        if(!blockChanged){ensureFixruleArray(row);blockChanged=true;}
        row.fixrule[i]=next;
        updated++;
      }
    }
  }
  return updated;
}

export function groupUsageStats(doc,groupName) {
  if(!groupName)return {ruleCount:0,memberOfCount:0,preProxyCount:0,providerProxyCount:0,preProxyHolders:[]};
  const ruleCount=rulesForTarget(doc,groupName).length;
  let memberOfCount=0,preProxyCount=0,providerProxyCount=0;
  const preProxyHolders=[];
  for(const group of doc['node-groups']||[]){
    if(group.name===groupName)continue;
    if(Array.isArray(group.include)&&group.include.includes(groupName))memberOfCount++;
    if(group.use_pre_proxy&&group.pre_proxy_group===groupName){
      preProxyCount++;
      preProxyHolders.push(safeName(group.name));
    }
  }
  for(const {row} of ruleProviderEntries(doc)){
    if(row.proxy===groupName)providerProxyCount++;
  }
  return {ruleCount,memberOfCount,preProxyCount,providerProxyCount,preProxyHolders};
}

export function deleteGroupWithMigration(doc,groupIndex,{
  ruleAction='migrate',
  targetGroup='DIRECT',
  preProxyAction='disable',
  preProxyTarget='',
}={}) {
  const groups=doc['node-groups'];
  const row=groups?.[groupIndex];
  if(!row)return {removed:false,rulesMigrated:0,rulesRemoved:0,preProxyUpdated:0,preProxyDisabled:0};
  const groupName=safeName(row.name);
  groups.splice(groupIndex,1);
  let rulesMigrated=0,rulesRemoved=0,preProxyUpdated=0,preProxyDisabled=0;
  const remainingNames=new Set(groups.map(g=>safeName(g.name)).filter(Boolean));

  if(groupName){
    for(const {row:block} of manualRuleBlocks(doc)){
      const current=readManualLines(block);
      if(ruleAction==='delete'){
        let changed=false;
        for(let i=current.length-1;i>=0;i--){
          const parsed=parseRuleLine(current[i]);
          if(parsed.kind!=='SUB-RULE'&&parsed.target===groupName){
            if(!changed){ensureFixruleArray(block);changed=true;}
            block.fixrule.splice(i,1);
            rulesRemoved++;
          }
        }
      }else if(targetGroup){
        let changed=false;
        for(let i=0;i<current.length;i++){
          const parsed=parseRuleLine(current[i]);
          if(parsed.target===groupName&&parsed.kind!=='SUB-RULE'){
            const next=replaceRuleTarget(current[i],targetGroup);
            if(next!==current[i]){
              if(!changed){ensureFixruleArray(block);changed=true;}
              block.fixrule[i]=next;
              rulesMigrated++;
            }
          }
        }
      }
    }
    for(const group of groups){
      if(Array.isArray(group.include)){
        group.include=group.include.filter(name=>name!==groupName);
      }
      if(group.pre_proxy_group===groupName){
        const selfName=safeName(group.name);
        const validPreProxy=preProxyAction==='migrate'
          &&preProxyTarget
          &&preProxyTarget!==selfName
          &&(preProxyTarget==='DIRECT'||remainingNames.has(preProxyTarget));
        if(group.use_pre_proxy&&validPreProxy){
          group.pre_proxy_group=preProxyTarget;
          preProxyUpdated++;
        }else{
          delete group.use_pre_proxy;
          delete group.pre_proxy_group;
          preProxyDisabled++;
        }
      }
    }
    for(const {row:provider} of ruleProviderEntries(doc)){
      if(provider.proxy===groupName)provider.proxy='';
    }
  }
  return {removed:true,rulesMigrated,rulesRemoved,preProxyUpdated,preProxyDisabled};
}

export function analyzeRules(doc) {
  const entries=manualRuleEntries(doc);
  const validTargets=new Set([...BUILTIN_TARGETS,...(doc['node-groups']||[]).map(g=>safeName(g.name)).filter(Boolean)]);
  const validProviders=new Set(ruleProviderEntries(doc).map(({row})=>safeName(row.name)).filter(Boolean));
  const seenKeys=new Map();
  const issuesById=new Map();
  const byTarget=new Map();
  const countByTarget=new Map();
  const exactLineSet=new Set();
  let firstMatchFlat=-1;
  const summary={duplicate:0,invalidTarget:0,invalidProvider:0,invalidSyntax:0,afterMatch:0,totalIssues:0};

  for(const entry of entries){
    const issues=[];
    const {parsed}=entry;
    exactLineSet.add(parsed.trimmed);
    if(parsed.kind!=='SUB-RULE'&&parsed.target){
      let list=byTarget.get(parsed.target);
      if(!list){list=[];byTarget.set(parsed.target,list);}
      list.push(entry);
      countByTarget.set(parsed.target,list.length);
    }
    if(parsed.invalid){
      issues.push({code:'invalidSyntax',tone:'error',message:'规则语法无效或包含不支持的类型'});
      summary.invalidSyntax++;
    }else{
      if(parsed.target&&!validTargets.has(parsed.target)){
        issues.push({code:'invalidTarget',tone:'error',message:`目标策略「${parsed.target}」不存在`});
        summary.invalidTarget++;
      }
      for(const provider of parsed.providers){
        if(!validProviders.has(provider)){
          issues.push({code:'invalidProvider',tone:'error',message:`规则集「${provider}」未在规则集提供商中定义`});
          summary.invalidProvider++;
        }
      }
      const key=ruleKey(parsed);
      if(key){
        if(seenKeys.has(key)){
          const prev=seenKeys.get(key);
          issues.push({code:'duplicate',tone:'warn',message:`与第 ${prev.flatIndex+1} 条规则重复`});
          summary.duplicate++;
        }else{
          seenKeys.set(key,entry);
        }
      }
      if(firstMatchFlat>=0){
        issues.push({code:'afterMatch',tone:'warn',message:`位于第 ${firstMatchFlat+1} 条兜底规则（MATCH）之后，不会生效`});
        summary.afterMatch++;
      }
      if(parsed.kind==='MATCH'&&firstMatchFlat<0){
        firstMatchFlat=entry.flatIndex;
      }
    }
    if(issues.length){
      issuesById.set(entry.id,issues);
      summary.totalIssues++;
    }
  }
  return {entries,issuesById,byTarget,countByTarget,exactLineSet,hasMatch:firstMatchFlat>=0,summary};
}

function hasBalancedDelimiters(text) {
  let parens=0,brackets=0,braces=0,escaped=false;
  for(const ch of text){
    if(escaped){escaped=false;continue;}
    if(ch==='\\'){escaped=true;continue;}
    if(ch==='(')parens++;
    else if(ch===')'){if(--parens<0)return false;}
    else if(ch==='[')brackets++;
    else if(ch===']'){if(--brackets<0)return false;}
    else if(ch==='{')braces++;
    else if(ch==='}'){if(--braces<0)return false;}
  }
  return parens===0&&brackets===0&&braces===0;
}

function validateParsedPayloadForBatch(kind,payload) {
  if((kind==='IP-CIDR'||kind==='SRC-IP-CIDR')&&!isIpv4Cidr(payload))return '无效的 IPv4 CIDR 网段';
  if(kind==='IP-CIDR6'&&!isIpv6Cidr(payload))return '无效的 IPv6 CIDR 网段';
  return '';
}

export function formatBatchItem(item,target) {
  if(!item||item.invalid||!target)return '';
  if(item.preserveRaw&&item.rawTemplate){
    return replaceRuleTarget(item.rawTemplate,target);
  }
  const checked=validateStructuredRule({kind:item.kind,payload:item.payload,target,extra:item.extra||''});
  return checked.valid?checked.line:'';
}

export function recognizeBatchLine(rawInput,{knownTargets=[]}={}) {
  const raw=String(rawInput??'').trim();
  if(!raw||raw.startsWith('#')||raw.startsWith('//'))return null;
  // Strip YAML list bullet "- " if pasted from a Clash config.
  const line=raw.replace(/^-\s+/,'').replace(/^['"]|['"]$/g,'').trim();
  if(!line)return null;
  const knownTargetSet=new Set([...BUILTIN_TARGETS,...knownTargets.filter(Boolean)]);

  // 1. Full URL FIRST (so URLs containing commas in path/query like https://example.com/a,b still parse as URLs,
  // and URLs with non-public/invalid hosts never leak path/query parameters into DOMAIN-KEYWORD!)
  if(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(line)){
    try{
      const url=new URL(line);
      const host=url.hostname.replace(/^\[|\]$/g,'').toLowerCase();
      if(isIpv4(host))return {raw,kind:'IP-CIDR',payload:`${host}/32`,extra:'no-resolve',note:'从链接提取 IPv4（自动补 /32）',selected:true};
      if(isIpv6(host))return {raw,kind:'IP-CIDR6',payload:`${host}/128`,extra:'no-resolve',note:'从链接提取 IPv6（自动补 /128）',selected:true};
      if(isDomain(host))return {raw,kind:'DOMAIN-SUFFIX',payload:host,extra:'',note:'从链接提取域名',selected:true};
      return {raw,kind:'DOMAIN',payload:host,initialPayload:host,needsManualFix:true,extra:'',invalid:true,selected:false,note:'链接主机名不是标准域名或 IP（已剥离路径与参数，请手动核对）'};
    }catch{
      return {raw,kind:'RAW',payload:'',initialPayload:'',needsManualFix:true,extra:'',invalid:true,selected:false,note:'无法解析的链接格式（未保留原始链接，请手动填写）'};
    }
  }

  // 2. Existing Clash/Mihomo rule syntax (comma-separated)
  if(line.includes(',')){
    const firstComma=line.indexOf(',');
    const head=line.slice(0,firstComma).trim().toUpperCase();
    const rest=line.slice(firstComma+1).trim();

    if(head==='MATCH'){
      return {raw,kind:'MATCH',payload:'',extra:'',note:'识别为兜底规则',selected:true};
    }
    // Special handling for REGEX rules using known targets first, then balanced delimiter checks,
    // avoiding both targetless quantifier truncation (^foo{1,2}$) and false truncation (^/opt/a,b).
    if(REGEX_RULE_TYPES.has(head)&&rest){
      const lastComma=rest.lastIndexOf(',');
      if(lastComma>0){
        const before=rest.slice(0,lastComma).trim();
        const after=rest.slice(lastComma+1).trim();
        if(knownTargetSet.has(after)){
          return {raw,kind:head,payload:before,extra:'',rawTemplate:line,preserveRaw:true,note:'识别为正则规则（保留表达式并绑定目标）',selected:true};
        }
        if(hasBalancedDelimiters(before)){
          // Ambiguous: trailing segment after comma is not a known target (could be part of regex like ^/opt/a,b or an unknown group name).
          const synthetic=`${head},${rest},__TARGET__`;
          return {raw,kind:head,payload:rest,extra:'',rawTemplate:synthetic,preserveRaw:true,selected:false,note:'含逗号正则规则（末尾并非已知策略名，已保留完整表达式，请勾选确认）'};
        }
      }
      if(!rest.startsWith(',')){
        const synthetic=`${head},${rest},__TARGET__`;
        return {raw,kind:head,payload:rest,extra:'',rawTemplate:synthetic,preserveRaw:true,note:'识别为无目标正则规则（将绑定至目标策略）',selected:true};
      }
    }
    // Special handling for logic rules AND/OR/NOT: check balanced outer parens cleanly
    if(LOGIC_RULE_TYPES.has(head)&&rest){
      const fullParsed=parseRuleLine(line);
      if(!fullParsed.invalid&&fullParsed.isLogic&&fullParsed.targetSpan){
        return {raw,kind:head,payload:fullParsed.payload,extra:'',rawTemplate:line,preserveRaw:true,note:'识别为逻辑规则（保留条件并绑定目标）',selected:true};
      }
      const synthetic=`${head},${rest},__TARGET__`;
      const synParsed=parseRuleLine(synthetic);
      if(!synParsed.invalid&&synParsed.isLogic&&synParsed.target==='__TARGET__'){
        return {raw,kind:head,payload:synParsed.payload,extra:'',rawTemplate:synthetic,preserveRaw:true,note:'识别为无目标逻辑规则（将绑定至目标策略）',selected:true};
      }
      return {raw,kind:'RAW',payload:line,extra:'',invalid:true,selected:false,note:'逻辑规则语法不完整，请核对括号与条件'};
    }
    // Standard known rule types
    if(ALL_KNOWN_RULE_TYPES.has(head)&&head!=='SUB-RULE'&&!COMMA_PAYLOAD_TYPES.has(head)){
      const fullParsed=parseRuleLine(line);
      if(!fullParsed.invalid&&fullParsed.structured&&fullParsed.targetSpan){
        const isTargetlessNoResolve=fullParsed.target.toLowerCase()==='no-resolve'&&!fullParsed.extra;
        const extra=isTargetlessNoResolve?'no-resolve':fullParsed.extra;
        const err=validateParsedPayloadForBatch(fullParsed.kind,fullParsed.payload);
        if(err){
          return {raw,kind:fullParsed.kind,payload:fullParsed.payload,extra,invalid:true,selected:false,note:err};
        }
        return {raw,kind:fullParsed.kind,payload:fullParsed.payload,extra,note:isTargetlessNoResolve?'识别为无目标规则（将绑定至目标策略）':'识别为已有规则（将绑定至目标策略）',selected:true};
      }
      if(rest&&!rest.startsWith(',')&&!rest.includes(',')){
        const err=validateParsedPayloadForBatch(head,rest);
        if(err){
          return {raw,kind:head,payload:rest,extra:NO_RESOLVE_TYPES.has(head)?'no-resolve':'',invalid:true,selected:false,note:err};
        }
        return {raw,kind:head,payload:rest,extra:NO_RESOLVE_TYPES.has(head)?'no-resolve':'',note:'识别为无目标规则（将绑定至目标策略）',selected:true};
      }
    }
    return {raw,kind:'RAW',payload:line,extra:'',invalid:true,selected:false,note:'无法可靠识别的含逗号规则，请核对语法'};
  }

  // 3. geosite:xxx / geoip:xxx shorthand
  if(/^geosite:/i.test(line)){
    const payload=line.slice(8).trim();
    if(payload)return {raw,kind:'GEOSITE',payload,extra:'',note:'识别为 GeoSite 规则',selected:true};
  }
  if(/^geoip:/i.test(line)){
    const payload=line.slice(6).trim().toUpperCase();
    if(payload)return {raw,kind:'GEOIP',payload,extra:'no-resolve',note:'识别为 GeoIP 规则',selected:true};
  }

  // 4. Wildcard / dot-prefixed domain (*.claude.ai, +.claude.ai, .claude.ai)
  const wildcard=line.match(/^(?:\*\.|\+\.|\.)(.+)$/);
  if(wildcard){
    const domain=wildcard[1].trim().toLowerCase().replace(/\/.*$/,'');
    if(isDomain(domain))return {raw,kind:'DOMAIN-SUFFIX',payload:domain,extra:'',note:'通配域名转换为域名后缀',selected:true};
  }

  // 5. IPv4 CIDR / standalone IPv4
  if(isIpv4Cidr(line))return {raw,kind:'IP-CIDR',payload:line,extra:'no-resolve',note:'识别为 IPv4 网段',selected:true};
  if(isIpv4(line))return {raw,kind:'IP-CIDR',payload:`${line}/32`,extra:'no-resolve',note:'单个 IPv4（自动补 /32）',selected:true};

  // 6. IPv6 CIDR / standalone IPv6
  if(isIpv6Cidr(line))return {raw,kind:'IP-CIDR6',payload:line,extra:'no-resolve',note:'识别为 IPv6 网段',selected:true};
  if(isIpv6(line))return {raw,kind:'IP-CIDR6',payload:`${line}/128`,extra:'no-resolve',note:'单个 IPv6（自动补 /128）',selected:true};

  // Reject malformed IP/CIDR literals instead of silently mangling them into domains or keywords.
  if(line.includes('/')){
    const beforeSlash=line.slice(0,line.indexOf('/'));
    if(isIpv4(beforeSlash)||isIpv6(beforeSlash)||/^[0-9a-fA-F:.]+$/.test(beforeSlash)){
      return {raw,kind:'IP-CIDR',payload:line,extra:'no-resolve',invalid:true,selected:false,note:'无效的 IP / CIDR 网段格式'};
    }
  }
  if(/^\d+(?:\.\d+){1,4}$/.test(line)){
    return {raw,kind:'IP-CIDR',payload:line,extra:'no-resolve',invalid:true,selected:false,note:'无效的 IPv4 地址格式'};
  }
  if(line.includes(':')&&/^[0-9a-fA-F:.]+$/.test(line)){
    return {raw,kind:'IP-CIDR6',payload:line,extra:'no-resolve',invalid:true,selected:false,note:'无效的 IPv6 地址格式'};
  }

  // 7. Plain domain (optionally with trailing path, query, fragment, or port)
  const hostCandidate=line.replace(/[/?#].*$/,'').replace(/:\d+$/,'').toLowerCase();
  if(isDomain(hostCandidate)){
    return {raw,kind:'DOMAIN-SUFFIX',payload:hostCandidate,extra:'',note:line.includes('?')||line.includes('#')?'从链接提取域名（已剥离参数）':'识别为域名后缀',selected:true};
  }
  if(line.includes('?')||line.includes('#')){
    return {raw,kind:'DOMAIN',payload:hostCandidate,initialPayload:hostCandidate,needsManualFix:true,extra:'',invalid:true,selected:false,note:'包含查询参数或片段，请核对主机名（已剥离参数）'};
  }

  // 8. Fallback -> DOMAIN-KEYWORD
  return {raw,kind:'DOMAIN-KEYWORD',payload:line,extra:'',note:'未识别为标准域名/IP，按关键词处理',selected:true};
}

export function parseBatchPaste(text,options={}) {
  return String(text||'').split(/\r?\n/).map(line=>recognizeBatchLine(line,options)).filter(Boolean);
}

function providerMatchesSpec(row,spec) {
  const defaults=ruleSetDefaults();
  return row.url===spec.url
    &&(row.behavior||defaults.behavior)===(spec.behavior||defaults.behavior)
    &&(row.format||defaults.format)===(spec.format||defaults.format);
}

export function ensureRuleProvider(doc,spec,{proxy=''}={}) {
  const providers=ruleProviderEntries(doc);
  const exactBySpec=providers.find(({row})=>providerMatchesSpec(row,spec));
  if(exactBySpec){
    return {added:false,name:safeName(exactBySpec.row.name),row:exactBySpec.row,conflictResolved:false};
  }
  const existingNames=new Set(providers.map(({row})=>safeName(row.name)).filter(Boolean));
  let resolvedName=spec.name;
  let conflictResolved=false;
  if(existingNames.has(resolvedName)){
    conflictResolved=true;
    let suffix=1;
    do{
      resolvedName=suffix===1?`${spec.name}-Template`:`${spec.name}-Template-${suffix}`;
      suffix++;
    }while(existingNames.has(resolvedName));
  }
  const defaults=ruleSetDefaults();
  const provider={
    priority:10,
    remark:`模板规则集：${resolvedName}`,
    type:'rule-set',
    name:resolvedName,
    url:spec.url,
    behavior:spec.behavior||defaults.behavior,
    format:spec.format||defaults.format,
    interval:spec.interval||defaults.interval,
    ...(proxy?{proxy}:{}),
  };
  addRuleBlock(doc,provider,{at:'before-manual'});
  return {added:true,name:resolvedName,row:provider,conflictResolved,originalName:spec.name};
}

export function applyTemplateSelection(doc,targetGroup,{templateId,serviceIds=[],sourceMode='online',providerProxy=''}={}) {
  const template=ROUTING_TEMPLATES.find(item=>item.id===templateId);
  if(!template||!targetGroup)return {rulesAdded:0,rulesSkipped:0,providersAdded:0,addedProviders:[],conflicts:[]};
  const selectedIds=new Set(serviceIds);
  let providersAdded=0;
  const addedProviders=[],conflicts=[],pendingLines=[];

  for(const service of template.services){
    if(!selectedIds.has(service.id))continue;
    const useOnline=sourceMode==='online'&&service.online.length>0&&!service.alwaysLocal;
    if(useOnline){
      for(const spec of service.online){
        const ensured=ensureRuleProvider(doc,spec,{proxy:providerProxy});
        if(ensured.added){providersAdded++;addedProviders.push(ensured.row);}
        if(ensured.conflictResolved)conflicts.push({originalName:spec.name,resolvedName:ensured.name});
        pendingLines.push(formatRuleLine({kind:'RULE-SET',payload:ensured.name,target:targetGroup,extra:spec.extra||''}));
      }
    }else{
      for(const localSpec of service.local){
        const parts=localSpec.split(',');
        if(parts[0]==='MATCH'){
          pendingLines.push(formatRuleLine({kind:'MATCH',target:targetGroup}));
        }else if(parts.length>=3&&parts[2]==='no-resolve'){
          pendingLines.push(formatRuleLine({kind:parts[0],payload:parts[1],target:targetGroup,extra:'no-resolve'}));
        }else{
          pendingLines.push(formatRuleLine({kind:parts[0],payload:parts[1],target:targetGroup}));
        }
      }
    }
  }
  const bulk=insertRuleLines(doc,pendingLines,{position:'after-group',targetName:targetGroup,matchMode:'skip'});
  return {rulesAdded:bulk.added,rulesSkipped:bulk.skipped,providersAdded,addedProviders,conflicts};
}
