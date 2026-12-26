const list=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value:'—';
export const modeLabel=data=>data?.ppsub?'LovestSub':({free:'直连',socks5:'SOCKS5',ovpn:'OpenVPN',yaml:'本地 YAML',suburl:'订阅'})[data?.mode]||text(data?.mode);

export const make=(tag,content,className)=>{const node=document.createElement(tag);if(content!==undefined)node.textContent=content;if(className)node.className=className;return node;};
export async function copyText(value){
  try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);return true;}}catch{}
  const node=make('textarea');node.value=value;node.style.cssText='position:fixed;left:-9999px';document.body.append(node);node.select();
  try{return document.execCommand('copy');}finally{node.remove();}
}

export function isRoutableIpv4(host){
  const bare=String(host||'').split('/')[0];
  const parts=bare.split('.');
  if(parts.length!==4||!parts.every(part=>/^\d{1,3}$/.test(part)))return false;
  const [a,b,c,d]=parts.map(Number);
  if([a,b,c,d].some(n=>n<0||n>255))return false;
  if(a===0||a===127||a>=224)return false;
  if(a===169&&b===254)return false;
  return true;
}
export function selectProxyHost(hostname,interfaces){
  if(isRoutableIpv4(hostname))return String(hostname).split('/')[0];
  return list(interfaces)
    .filter(item=>item?.link!==false&&!/^(docker\d*|br-|veth|virbr|lo$|tun\d*|tap\d*|utun\d*)/.test(item.name||''))
    .flatMap(item=>list(item.ipv4))
    .map(v=>String(v||'').split('/')[0])
    .find(isRoutableIpv4)||'';
}

export function dnsHandoff(data,hostname){
  const listen=data.dns?.owner==='disabled'?'':String(data.dns?.listen||data.fakeip?.listen||'');
  const parsed=/^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(listen);
  const ips=[...new Set(list(data.interfaces)
    .filter(item=>item?.link!==false&&!/^(docker\d*|br-|veth|virbr|lo$|tun\d*|tap\d*)/.test(item.name||''))
    .flatMap(item=>list(item.ipv4)).map(ip=>String(ip).split('/')[0]).filter(isRoutableIpv4))];
  const lan=ips.includes(hostname)?hostname:ips.includes(parsed?.[1])?parsed[1]:ips.length===1?ips[0]:'';
  const ip=parsed?.[1]==='0.0.0.0'?lan:parsed?.[1];
  const endpoint=ip&&ips.includes(ip)&&Number(parsed[2])>0&&Number(parsed[2])<=65535?ip+':'+parsed[2]:'';
  const cidr=data.dns?.fake_cidr||data.fakeip?.cidr;
  return {lan,endpoint,route:cidr&&lan?'目标 '+cidr+' → 下一跳 '+lan:'',
    warning:!listen?'未读取到 FakeIP 监听地址，请检查网络与出站。':!endpoint?'无法唯一确定可达的 IPv4 地址，请核对网关 LAN 网卡和监听端口。':
      (endpoint===data.dns?.trusted?.ip+':'+data.dns?.trusted?.port||
        parsed[1]==='0.0.0.0'&&[...ips,'127.0.0.1'].includes(data.dns?.trusted?.ip)&&Number(parsed[2])===Number(data.dns?.trusted?.port))?'信任 DNS 与 FakeIP 入口相同，请改用返回真实 IP 的上游。':''};
}

const telegram4=['91.105.192.0/23','91.108.4.0/22','91.108.8.0/21','91.108.16.0/21','91.108.56.0/22','95.161.64.0/20','149.154.160.0/20','185.76.151.0/24'];
const telegram6=['2001:67c:4e8::/48','2001:b28:f23c::/47','2001:b28:f23f::/48','2a0a:f280::/32'];

export function setupState(data,status,host,resolver=''){
  const access=status?.access_mode;
  const name=access==='standalone'?'独立网关':access==='fakeip'?'LovestDNS 协作':access==='legacy'?'旧版未初始化':'接入方式待确认';
  const installed=status?.mihomo_installed??Boolean(data.clash_version);
  const configured=['suburl','yaml'].includes(data.mode);
  const source=data.mode==='suburl'?((data.ppsub??status?.source?.native_ppsub)?'LovestSub':'远程配置'):
    data.mode==='free'?'直连（未配置订阅）':modeLabel(data);
  const {lan,endpoint,route,warning}=dnsHandoff(data,host);
  const pool=data.dns?.fake_cidr||data.fakeip?.cidr;
  const port=Number(endpoint.split(':')[1]);
  const collab=access==='fakeip';
  const input=resolver.trim(),match=/^(\d+\.\d+\.\d+\.\d+)(?::(\d{1,5}))?$/.exec(input);
  const dnsPort=Number(match?.[2]??53);
  const valid=!input||(match&&isRoutableIpv4(match[1])&&dnsPort>0&&dnsPort<=65535);
  const command=valid?'nslookup -type=A '+(dnsPort!==53?'-port='+dnsPort+' ':'')+'www.example.com'+(match?' '+match[1]:''):'';
  const conflict=match&&endpoint===match[1]+':'+dnsPort;
  const loop=match&&data.dns?.trusted?.ip===match[1]&&Number(data.dns.trusted.port)===dnsPort;
  const issue=warning||(collab&&conflict?'同机端口冲突，转发到自身会造成循环解析，请更换监听地址或端口。':
    collab&&loop?'信任 DNS 指向 LovestDNS，可能循环解析，请更换真实 IP 上游。':'');
  const modeChosen=collab||access==='standalone';
  const scope=collab?'fakeip:'+pool+'+telegram':'full';
  const network=modeChosen&&installed&&configured&&Boolean(route&&endpoint&&!issue)&&
    !status?.recovery_required&&status?.management?.error!=='STATE_SAMPLE_UNAVAILABLE'&&
    (!data.dns?.owner||data.dns.owner===(collab?'sniffbox':'mihomo'))&&(!data.nft?.scope||data.nft.scope===scope);
  const done=[modeChosen,installed,configured,network];
  const count=done.filter(Boolean).length;
  return {name,access,lan,endpoint,route,pool,port,issue,command,count,done,
    telegram:status?.ipv6_enabled?[...telegram4,...telegram6]:telegram4,
    summaries:[name,installed?'已安装'+(data.clash_version?' '+data.clash_version:''):'尚未安装',source,
      !modeChosen?'先选择接入模式':network?'本机已就绪 · 请在终端验证':!installed||!configured?'等待核心与配置来源':'请核对 DNS 与透明接管范围']};
}
