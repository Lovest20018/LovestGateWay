let overviewCache=null;
import {formatBytes} from './format.js';
export {formatBytes} from './format.js';
import {sessionContext} from './auth.js';
import {icon} from './icons.js';
import {pendingRecoveryJob} from './recovery-job.js';
import {showToast} from './feedback.js';

const number=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:null;
const list=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value:'—';
export const modeLabel=data=>data?.ppsub?'LovestSub':({free:'直连',socks5:'SOCKS5',ovpn:'OpenVPN',yaml:'本地 YAML',suburl:'订阅'})[data?.mode]||text(data?.mode);

export function trafficSample(previous,traffic,at,boot=''){
  const down=number(traffic?.downloadTotal),up=number(traffic?.uploadTotal);
  if(down===null||up===null)return null;
  const resetGeneration=number(traffic.resetGeneration);
  const sample={down,up,at,boot,resetGeneration,downRate:null,upRate:null};
  if(previous&&previous.boot===boot&&previous.resetGeneration===resetGeneration&&at>previous.at&&down>=previous.down&&up>=previous.up){
    const seconds=Math.max(.2,(at-previous.at)/1000);
    sample.downRate=(down-previous.down)/seconds;sample.upRate=(up-previous.up)/seconds;
  }
  return sample;
}
export function poolWindow(history,pool,at){
  if(!pool)return [];
  const current={at,cold:number(pool.cold_acquires),dead:number(pool.discarded_dead),warmed:number(pool.warmed),acquires:number(pool.acquires)},last=history.at(-1);
  if(last&&['cold','dead','warmed','acquires'].some(key=>current[key]!==null&&last[key]!==null&&current[key]<last[key]))history=[];
  return [...history.slice(-39),current];
}
function duration(value){value=number(value);if(value===null)return '—';return (value>=86400?Math.floor(value/86400)+'天 ':'')+[Math.floor(value/3600)%24,Math.floor(value/60)%60,Math.floor(value)%60].map(v=>String(v).padStart(2,'0')).join(':');}
function formatCovered(seconds){
  const mins=Math.round((seconds||0)/60);
  if(mins<60)return mins+' 分钟';
  const hours=mins/60;
  return (Number.isInteger(hours)?hours:hours.toFixed(1))+' 小时';
}
function percent(value){return number(value)===null?'—':value.toFixed(1)+'%';}
const make=(tag,content,className)=>{const node=document.createElement(tag);if(content!==undefined)node.textContent=content;if(className)node.className=className;return node;};
async function copyText(value){
  try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);return true;}}catch{}
  const node=make('textarea');node.value=value;node.style.cssText='position:fixed;left:-9999px';document.body.append(node);node.select();
  const ok=document.execCommand('copy');node.remove();return ok;
}

function chart(label,series,format,gapMs=3000){
  const box=make('div',undefined,'overview-chart'),canvas=make('canvas'),tip=make('output',undefined,'overview-chart-tip');
  const scale=make('div',undefined,'overview-chart-scale'),ceiling=make('span'),zero=make('span',format(0));scale.append(ceiling,zero);
  const range=make('div',undefined,'overview-chart-range'),startLabel=make('span'),windowLabel=make('span'),endLabel=make('span');range.append(startLabel,windowLabel,endLabel);
  canvas.setAttribute('role','img');canvas.setAttribute('aria-label',label);canvas.tabIndex=0;
  canvas.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight Home End');
  box.append(canvas,scale,range,tip);tip.hidden=true;
  let values=[],maximum=1,selectedAt=null;
  const time=value=>gapMs>3000?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):new Date(value).toLocaleTimeString('zh-CN',{hour12:false});
  const rangeLabel=seconds=>seconds<60?seconds+' 秒':seconds<3600?(seconds/60).toFixed(seconds%60?1:0)+' 分钟':(seconds/3600).toFixed(seconds%3600?1:0)+' 小时';
  const fraction=(value,index)=>values.length>1?(value.at-values[0].at)/(values.at(-1).at-values[0].at||1):index;
  const redraw=()=>{
    const bounds=box.getBoundingClientRect(),width=Math.max(1,bounds.width),height=box.clientHeight,dpr=devicePixelRatio||1;
    canvas.width=width*dpr;canvas.height=height*dpr;const ctx=canvas.getContext('2d');if(!ctx)return;ctx.scale(dpr,dpr);
    const style=getComputedStyle(box);ctx.clearRect(0,0,width,height);ctx.strokeStyle=style.getPropertyValue('--chart-grid');ctx.lineWidth=1;
    const left=66,right=10,top=12,bottom=26,plotWidth=Math.max(1,width-left-right),plotHeight=Math.max(1,height-top-bottom);
    ctx.setLineDash([4,4]);
    for(let i=0;i<4;i++){const y=top+i*plotHeight/3;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(width-right,y);ctx.stroke();}
    ctx.setLineDash([]);
    series.forEach(([key,,color],seriesIndex)=>{
      const stroke=style.getPropertyValue(color).trim()||color;
      ctx.strokeStyle=stroke;ctx.lineWidth=1.9;
      let segment=[];
      const flush=()=>{
        if(segment.length<2){segment=[];return;}
        ctx.beginPath();
        segment.forEach(([x,y],i)=>{if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
        ctx.stroke();
        if(seriesIndex===0||series.length<=2){
          const grad=ctx.createLinearGradient(0,top,0,top+plotHeight);
          grad.addColorStop(0,stroke);grad.addColorStop(1,'transparent');
          ctx.save();ctx.globalAlpha=.10;ctx.fillStyle=grad;
          ctx.lineTo(segment[segment.length-1][0],top+plotHeight);
          ctx.lineTo(segment[0][0],top+plotHeight);
          ctx.closePath();ctx.fill();ctx.restore();
        }
        segment=[];
      };
      values.forEach((value,index)=>{
        const v=number(value[key]);
        if(v===null){flush();return;}
        if(value.gaps>0||(index&&value.at-values[index-1].at>gapMs))flush();
        const x=left+fraction(value,index)*plotWidth,y=top+plotHeight-Math.min(v/maximum,1)*plotHeight;
        segment.push([x,y]);
      });
      flush();
    });
    if(selectedAt!==null&&values.length){
      const idx=values.findIndex(v=>v.at===selectedAt);
      if(idx>=0){
        const x=left+fraction(values[idx],idx)*plotWidth;
        ctx.save();ctx.strokeStyle=style.getPropertyValue('--ui-border-input').trim()||'#94A3B8';ctx.lineWidth=1;ctx.setLineDash([2,3]);
        ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,top+plotHeight);ctx.stroke();ctx.restore();
      }
    }
  };
  const observer=new ResizeObserver(redraw);observer.observe(box);
  const themeObserver=new MutationObserver(redraw);themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  function read(index){
    const sample=values[Math.max(0,Math.min(values.length-1,index))];
    if(!sample)return;
    selectedAt=sample.at;
    const text=time(sample.at)+' · '+series.map(([key,name])=>name+' '+format(sample[key])).join(' · ');
    if(tip.textContent!==text)tip.textContent=text;
    tip.hidden=false;redraw();
  }
  function readPointer(event){
    if(!values.length)return;
    const {left,width}=canvas.getBoundingClientRect(),at=(event.clientX-left-66)/Math.max(1,width-76);
    let closest=0;
    for(let i=1;i<values.length;i++)if(Math.abs(fraction(values[i],i)-at)<Math.abs(fraction(values[closest],closest)-at))closest=i;
    read(closest);
  }
  const clearRead=()=>{selectedAt=null;tip.hidden=true;redraw();};
  canvas.addEventListener('pointermove',event=>{if(event.pointerType==='mouse')readPointer(event);});
  canvas.addEventListener('pointerdown',readPointer);
  canvas.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse'&&document.activeElement!==canvas)clearRead();});
  canvas.addEventListener('focus',()=>{if(tip.hidden)read(values.length-1);});
  canvas.addEventListener('blur',clearRead);
  canvas.addEventListener('keydown',event=>{
    const index=values.findIndex(value=>value.at===selectedAt),current=index<0?values.length-1:index;
    const next={Home:0,End:values.length-1,ArrowLeft:current-1,ArrowRight:current+1}[event.key];
    if(next!==undefined){event.preventDefault();read(next);}
  });
  return {node:box,update(next,max,visibleSeries=series){
    series=visibleSeries;values=next;box.dataset.samples=String(values.length);maximum=max||Math.max(1,...values.flatMap(row=>series.map(([key])=>number(row[key])||0)))*1.15;
    ceiling.textContent=format(maximum);startLabel.textContent=values.length?time(values[0].at):'';endLabel.textContent=values.length>1?time(values.at(-1).at):'';
    windowLabel.textContent=values.length>1?'近 '+rangeLabel(Math.max(1,Math.round((values.at(-1).at-values[0].at)/1000))):'等待采样…';
    canvas.setAttribute('aria-label',label+'，'+windowLabel.textContent+'，'+(values.length?series.map(([key,name])=>name+' '+format(values.at(-1)[key])).join('，')+'。左右方向键查看采样':'暂无采样'));
    if(selectedAt!==null&&values.length){const index=values.findIndex(row=>row.at===selectedAt);read(Math.max(0,index));}
    else if(!values.length){selectedAt=null;tip.hidden=true;}
    redraw();
  },dispose(){observer.disconnect();themeObserver.disconnect();}};
}

const MISMATCH_CODES=new Set(['RUNNING_CONFIG_MISMATCH','SERVICE_ENV_MISMATCH','SERVICE_STATE_MISMATCH']);
export function classifyOverviewAlerts({recoveryNeeded=false,pollFailed=false,managementReadFailed=false,savedManagement=null,adminCidr=null}={}){
  const items=[];
  if(pollFailed)items.push({tone:'error',title:'无法连接网关状态接口',text:'状态轮询暂时失败，以下指标可能不是最新数据，正在自动重试。'});
  if(recoveryNeeded)items.push({tone:'error',title:'存在待恢复中断事务',text:'请先预览并恢复中断事务，避免继续修改配置。',href:'#/diagnostics',link:'前往诊断与恢复'});
  if(managementReadFailed){
    items.push({tone:'warn',title:'管理状态暂时无法读取',text:savedManagement?'以下管理与核对状态可能已过期，请稍后刷新核实。':'暂时无法读取管理核对状态，请稍后刷新。',href:'#/diagnostics',link:'查看诊断'});
  }
  const verification=savedManagement?.management?.verification;
  if(verification?.checked_at){
    if(verification.current===false){
      items.push({tone:'warn',title:'运行核对已过期',text:'运行状态已变化，等待重新核对。',href:'#/settings?tab=access',link:'前往核对'});
    }else if(verification.result!=='verified'){
      if(MISMATCH_CODES.has(verification.error)||verification.result==='mismatch'||verification.result==='failed'){
        items.push({tone:'warn',title:'运行配置核对存在异常',text:'实际运行状态与已保存配置不一致，请尽快核对。',href:'#/settings?tab=access',link:'查看核对详情'});
      }else if(verification.error==='STATE_SAMPLE_UNAVAILABLE'||verification.result==='unconfirmed'){
        items.push({tone:'warn',title:'运行核对暂未确认',text:'部分运行状态暂时无法采样，请稍后重新核对。',href:'#/settings?tab=access',link:'查看核对详情'});
      }else{
        items.push({tone:'warn',title:'运行配置核对存在异常',text:'实际运行状态与已保存配置不一致，请尽快核对。',href:'#/settings?tab=access',link:'查看核对详情'});
      }
    }
  }
  if(Array.isArray(adminCidr)&&!adminCidr.length){
    items.push({tone:'warn',title:'管理访问未限制网段',text:'当前允许所有可到达网关的来源访问管理面板，建议配置可信网段。',href:'#/settings?tab=access',link:'前往设置'});
  }
  return items;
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
  const listen=String(data.fakeip?.listen||'');
  const parsed=/^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(listen);
  const ips=[...new Set(list(data.interfaces)
    .filter(item=>item?.link!==false&&!/^(docker\d*|br-|veth|virbr|lo$|tun\d*|tap\d*)/.test(item.name||''))
    .flatMap(item=>list(item.ipv4)).map(ip=>String(ip).split('/')[0]).filter(isRoutableIpv4))];
  const lan=ips.includes(hostname)?hostname:ips.length===1?ips[0]:'';
  const ip=parsed?.[1]==='0.0.0.0'?lan:parsed?.[1];
  const endpoint=ip&&isRoutableIpv4(ip)&&Number(parsed[2])>0&&Number(parsed[2])<=65535?ip+':'+parsed[2]:'';
  const cidr=data.fakeip?.cidr;
  if(cidr==='7.0.0.0/8')return {lan,endpoint,route:'当前 7.0.0.0/8 属于公网分配地址。请先评估真实目标冲突，再决定路由；已有部署不要单独修改一端。',
    warning:'请先检查 FakeIP 网段，避免把真实公网流量误送到网关。'};
  return {lan,endpoint,route:cidr&&lan?'目标 '+cidr+' → 下一跳 '+lan:'',
    warning:!listen?'未读取到 FakeIP 监听地址，请检查网络与出站。':!endpoint?'无法唯一确定可达的 IPv4 地址，请核对网关 LAN 网卡和监听端口。':
      endpoint===data.dns?.trusted?.ip+':'+data.dns?.trusted?.port?'信任 DNS 与 FakeIP 入口相同，请改用返回真实 IP 的上游。':''};
}

export function mountOverview(host,{initialInfo=null,onUnauthorized=()=>{},onInfo=()=>{},onError=()=>{}}={}){
  const page=make('div',undefined,'page overview-page layout-page');page.id='overview-page';
  // Fixed application template; all dynamic values use textContent.
  page.innerHTML=`<header class="overview-head layout-heading"><div class="layout-title"><h1 class="page-title">概览</h1></div><div class="layout-actions"><div class="overview-clock" hidden><small data-field="date"></small><strong data-field="clock">—</strong></div></div></header>
  <p class="overview-status" role="status" hidden></p>
  <div class="overview-hero">
    <section class="glass overview-health" data-health-card data-tone="good">
      <div class="overview-health-meta"><span data-field="version"></span><span data-field="clash-version"></span><span data-field="mode"></span><span data-field="geo"></span><span class="ui-badge" data-field="health-badge" data-tone="good">实时运行</span></div>
      <h2><span class="overview-health-icon" data-health-icon></span><span data-field="health-title">网关运行中</span></h2>
      <div class="overview-health-links"><a href="#/proxies" data-link-proxies>节点与代理 ↗</a><a href="#/observe?tab=connections">实时连接 ↗</a><a href="#/diagnostics">诊断与维护 ↗</a><a href="#/settings">系统设置 ↗</a></div>
    </section>
    <section class="glass overview-entry" aria-label="网关入口与关键参数">
      <div class="overview-entry-row"><span>局域网代理</span><span class="overview-entry-val"><code data-field="entry-proxy">—</code><button type="button" class="btn btn-sm" data-copy-proxy hidden>复制</button></span></div>
      <div class="overview-entry-row"><span>信任 DNS（真实 IP）</span><span class="overview-entry-val"><code data-field="entry-dns">—</code></span></div>
      <div class="overview-entry-row"><span>FakeIP DNS 入口</span><span class="overview-entry-val"><code data-field="fake-endpoint">—</code></span></div>
      <div class="overview-entry-row"><span>FakeIP 网段</span><span class="overview-entry-val"><code data-field="entry-fakeip">—</code></span></div>
    </section>
  </div>
  <div class="overview-alerts" data-alerts></div>
  <details class="glass overview-setup">
    <summary>网关初始化与接入 <span data-field="setup-state"></span></summary>
    <p><a href="#/settings?tab=network">选择或切换接入方式 →</a>　<a href="#/settings?tab=maintenance">安装 Mihomo</a>　<a href="#/subscriptions?tab=source">配置订阅</a></p>
    <p data-field="setup-outbound"></p>
    <section data-standalone-guide>
      <div class="setup-path">独立网关 · 终端或应用 → LovestGateWay → Mihomo 规则 → 直连或代理组</div>
      <ol>
        <li><strong>选择入口</strong><p>先试一台终端。将其 IPv4 默认网关指向下方网关地址，保留可用的常规 DNS。也可以只在<a href="#/settings?tab=access">访问与统计</a>开启带认证的 HTTP / SOCKS5 代理，单独配置应用。</p><code data-field="setup-lan"></code></li>
        <li><strong>设置分流</strong><p>在<a href="#/proxies">代理页</a>确认 Mihomo 使用规则模式。为要代理的服务指定策略组，直连规则选择 DIRECT，最后添加 MATCH 兜底。分别从终端访问两类目标，在<a href="#/observe?tab=connections">实时连接</a>核对出口。</p></li>
      </ol>
      <p>独立模式不需要 LovestDNS。FakeIP 监听只提供合成地址，请勿直接当作通用 DNS。透明入口按 IP 和可识别的域名匹配，UDP、IPv6 需要分别启用与验证。</p>
    </section>
    <section data-fakeip-guide>
    <div class="setup-path">终端 → LovestDNS → 需要代理的域名交给网关 → 主路由把 FakeIP 流量送回网关</div>
    <ol>
      <li><strong>按服务选择代理组</strong><p>直连流量留在原网络。Mihomo 保持规则模式，分别设置各服务的代理组，MATCH 兜底也选代理组。已有 DIRECT 规则和组成员仍会生效。</p>
        <a href="#/settings?tab=maintenance">维护与 API</a> · <a href="#/subscriptions?tab=source">配置来源</a> · <a href="#/proxies">代理测速</a></li>
      <li><strong>让 LovestDNS 只转发需要代理的查询</strong>
        <p>开启「CN 智能分流」，在「自定义转发 DNS」填写下方地址。先在「强制转发域名列表」添加一行 <code>full:www.example.com</code>。需要扩大范围时再评估「自动转发非 CN」。</p>
        <code data-field="setup-forward"></code> <button type="button" class="btn btn-sm" data-copy-forward>复制地址</button>
        <p data-field="setup-warning" role="status"></p>
        <p>网关的信任 DNS 要返回真实 IP。节点域名不要再转回 FakeIP 入口，以免循环。两项服务同机时请分开监听地址或端口。</p>
        <a href="#/settings?tab=network">检查网络与出站</a></li>
      <li><strong>配置主路由和一台测试终端</strong>
        <p>在主路由添加静态路由，先核对下一跳能从主路由直接到达，目标网段与现有 LAN、VPN 不重叠。</p>
        <code data-field="setup-route"></code>
        <p>只把测试终端的 DNS 指向 LovestDNS。确认可用后再通过 DHCP 推广。</p></li>
      <li><strong>从终端验证解析和流量</strong>
        <p>运行 <code>nslookup -type=A www.example.com</code>，确认 DNS 服务器为 LovestDNS，返回的 IPv4 落在上方 FakeIP 网段。再访问该域名，到<a href="#/observe?tab=connections">实时连接</a>核对目标和出口。验收后删除测试条目。</p>
        <p>返回真实 IP 时检查转发名单、缓存和浏览器加密 DNS。返回 FakeIP 却没有连接时检查静态路由、代理允许网段和防火墙。失败时先恢复测试终端原 DNS。</p></li>
    </ol>
    <p>可选观测：在<a href="#/settings?tab=maintenance">维护与 API</a>配置只读观测，再到 LovestDNS「系统设置 → 外部接入」启用网关联动并测试连接。观测功能不会配置 DNS 转发或路由。</p>
    </section>
  </details>
  <section class="glass overview-traffic"><h2>流量总览</h2><div class="overview-traffic-stats">
  <div class="overview-stat total"><small>总速率</small><strong data-field="rate-total">—</strong><b data-field="traffic-total">—</b><span>核心累计流量</span></div><div class="overview-stat down"><small>↓ 下载</small><strong data-field="rate-down">—</strong><b data-field="traffic-down">—</b><span>核心累计流量</span></div><div class="overview-stat up"><small>↑ 上传</small><strong data-field="rate-up">—</strong><b data-field="traffic-up">—</b><span>核心累计流量</span></div>
  <div class="overview-stat mini"><small>TCP / UDP</small><strong data-field="protocols">—</strong><span data-field="active">活跃连接 —</span></div><div class="overview-stat mini"><small>已映射域名</small><strong data-field="mapped">—</strong><span data-field="mapped-active"></span></div><div class="overview-stat mini"><small>客户端</small><strong data-field="clients">—</strong><span>唯一客户端 IP</span></div></div><div data-chart="traffic"></div>
  </section>
  <div class="overview-columns"><section class="glass overview-cpu" data-section="cpu"><h2>CPU <small data-field="cores"></small></h2><p data-field="cpu-model"></p><div class="overview-inline"><strong data-field="cpu-usage">—</strong><span data-field="frequency"></span><span data-field="temperature"></span></div><div class="overview-legend" data-cpu-legend></div><div data-chart="cpu"></div><div class="overview-cores" data-cores></div><dl class="overview-details" data-cpu-processes></dl></section>
  <section class="glass overview-memory" data-section="memory"><h2>内存</h2><div class="overview-memory-summary"><span>已用 <b data-field="memory-used">—</b></span><span>空闲 <b data-field="memory-free">—</b></span><span>总内存 <b data-field="memory-total">—</b></span></div><div class="overview-memory-bar" role="img" aria-label="内存使用比例"><i></i></div><div class="overview-memory-blocks" data-memory-blocks aria-hidden="true"></div><small data-field="memory-block-size"></small><div class="overview-legend" data-memory-legend></div><div data-chart="memory"></div><dl class="overview-details" data-memory-processes></dl></section></div>
  <section class="glass overview-interfaces"><h2 class="overview-interfaces-heading">网络接口</h2><div class="overview-table-wrap"><table><thead><tr><th>IF</th><th>IPv4 / IPv6</th><th>网关</th><th>MAC</th><th>驱动型号 / 协商速率</th></tr></thead><tbody data-interfaces></tbody></table></div></section>
  <section class="glass overview-config"><h2>配置信息</h2><dl class="overview-details" data-config></dl><div class="overview-features" data-features></div></section>
  <section class="glass overview-pool" data-section="pool" hidden><h2>SOCKS 连接池</h2><p>空闲连接与近期活动</p><div class="overview-pool-stats" data-pool></div><div class="overview-memory-blocks" data-pool-blocks aria-hidden="true"></div></section>`;
  host.replaceChildren(page);

  page.querySelector('[data-health-icon]').append(icon('activity'));
  for(const [section,label,selectors]of [['cpu','每核与进程详情',['[data-cores]','[data-cpu-processes]']],['memory','内存分配与进程详情',['[data-memory-blocks]','[data-field=memory-block-size]','[data-memory-processes]']]]){
    const parent=page.querySelector('.overview-'+section),details=make('details',undefined,'overview-resource-details');details.append(make('summary',label));for(const selector of selectors)details.append(parent.querySelector(selector));parent.append(details);
  }

  const fields=Object.fromEntries([...page.querySelectorAll('[data-field]')].map(node=>[node.dataset.field,node]));
  const put=(key,value)=>{if(fields[key])fields[key].textContent=value??'—';};
  const copyProxyBtn=page.querySelector('[data-copy-proxy]');
  const setup=page.querySelector('.overview-setup'),copyForward=page.querySelector('[data-copy-forward]');
  let setupInitialized=false;
  copyForward.addEventListener('click',async()=>{
    const endpoint=dnsHandoff(data,location.hostname).endpoint;
    if(!endpoint)return;
    const ok=await copyText(endpoint);
    showToast(ok?'已复制 FakeIP DNS 地址。':'请选中地址手动复制。',{tone:ok?'success':'error'});
  });
  let currentProxyEndpoint='';
  copyProxyBtn.addEventListener('click',async()=>{
    if(!currentProxyEndpoint)return;
    const ok=await copyText(currentProxyEndpoint);
    showToast(ok?'已复制代理入口地址。':'复制失败，请手动选中复制。',{tone:ok?'success':'error'});
  });

  const trafficChart=chart('流量速率',[['total','总量','--ui-brand-amber'],['down','下载','--down'],['up','上传','--up']],value=>formatBytes(value,true));
  const historySection=make('section',undefined,'glass overview-history');historySection.setAttribute('aria-label','运行历史');
  const historyHeading=make('div',undefined,'overview-history-heading'),historyTitle=make('h2','运行历史'),historyControls=make('div',undefined,'overview-history-controls');
  const historyMetric=make('select'),historyRange=make('select');historyMetric.setAttribute('aria-label','历史指标');historyRange.setAttribute('aria-label','历史时间范围');
  for(const[value,label]of [['traffic','流量速率'],['cpu','CPU 占用'],['memory','内存使用'],['failure','观测连接失败率'],['latency','默认出口检测延迟']]){const option=make('option',label);option.value=value;historyMetric.append(option);}
  for(const[value,label]of [['86400','近 24 小时'],['3600','近 1 小时']]){const option=make('option',label);option.value=value;historyRange.append(option);}
  historyControls.append(historyMetric,historyRange);
  const historyStatus=make('span','正在读取历史采集状态…','ui-status overview-history-status'),historyStats=make('div',undefined,'overview-history-stats');historyStatus.setAttribute('role','status');historyStatus.dataset.live='false';
  historyControls.append(historyStatus);historyHeading.append(historyTitle,historyControls);
  const historyChartHost=make('div'),historyNote=make('p','流量按已覆盖的计数器增量汇总；连接失败率仅统计观测到的 TCP 建连结果，不代表网站成功率。延迟来自默认出口最近的检测，未检测时显示缺口。','overview-history-note');
  historySection.append(historyHeading,historyStats,historyChartHost,historyNote);page.querySelector('.overview-traffic').after(historySection);

  let persistedHistory=null,persistedChart=null,savedManagement=null,managementReadFailed=false,lastAlertSignature='';
  const historicMetrics={traffic:{series:[['download_rate','下载','--down'],['upload_rate','上传','--up']],format:value=>formatBytes(value,true)},
    cpu:{series:[['cpu_percent','整机 CPU','--brand']],format:percent,max:100},memory:{series:[['memory_bytes','整机已用内存','--brand']],format:formatBytes},
    failure:{series:[['failure_percent','观测连接失败率','--err']],format:percent,max:100},latency:{series:[['latency_ms','最近检测延迟','--brand']],format:value=>number(value)===null?'—':value.toFixed(1)+' ms'}};

  function renderAlerts(){
    const alertsHost=page.querySelector('[data-alerts]');
    const healthCard=page.querySelector('[data-health-card]');
    const badge=fields['health-badge'],title=fields['health-title'];
    const recoveryNeeded=Boolean(
      pendingRecoveryJob()
      ||(typeof savedManagement?.recovery_required==='boolean'
        ?savedManagement.recovery_required
        :savedManagement?.management?.state==='recovery_required')
    );
    const items=classifyOverviewAlerts({recoveryNeeded,pollFailed,managementReadFailed,savedManagement,adminCidr:data.acl?.admin_cidr});
    const worst=items.some(i=>i.tone==='error')?'error':items.length?'warn':'good';
    healthCard.dataset.tone=worst;
    badge.dataset.tone=worst;
    badge.textContent=pollFailed?'失联':worst==='error'?'需恢复':worst==='warn'?'需关注':'实时运行';
    title.textContent=pollFailed?'状态接口暂时失联':worst==='error'?'存在中断事务待恢复':worst==='warn'?'网关运行中（有待处理提示）':'网关运行中';
    const signature=JSON.stringify(items);
    if(signature===lastAlertSignature)return;
    lastAlertSignature=signature;
    alertsHost.replaceChildren(...items.map(item=>{
      const row=make('div',undefined,'overview-alert');row.dataset.tone=item.tone;
      const body=make('div',undefined,'overview-alert-body');
      body.append(make('strong',item.title),document.createTextNode(item.text));
      if(item.href){const a=make('a',item.link);a.href=item.href;body.append(a);}
      row.append(icon('alert'),body);
      return row;
    }));
  }

  function renderHistory(){
    const value=persistedHistory,states={
      disabled:{text:'历史采集未开启',full:'历史采集未开启；可在“系统设置 → 维护与 API”开启。',tone:'',live:false},
      waiting:{text:'等待首批指标',full:'采集已开启，等待首批指标。',tone:'info',live:true},
      stale:{text:'采集暂时中断',full:'采集暂时中断，以下为已保存的数据。',tone:'warn',live:false},
      running:{text:'历史采集运行中',full:'历史采集正在运行。',tone:'good',live:true},
    };
    const state=value?.status==='unavailable'?{text:'历史状态暂不可用',full:'暂时无法读取历史数据库，请稍后刷新。',tone:'error',live:false}:
      value?states[value.collector_state]||{text:'历史状态暂不可用',full:'历史状态暂不可用。',tone:'error',live:false}:
      {text:'历史状态暂不可用',full:'历史状态暂不可用；请稍后刷新。',tone:'error',live:false};
    let statusText=state.full;
    if(number(value?.last_sample_at)!==null)statusText+=' 最近采样 '+new Date(value.last_sample_at*1000).toLocaleString('zh-CN')+'。';
    historyStatus.textContent=state.text;historyStatus.title=statusText;
    if(state.tone)historyStatus.dataset.tone=state.tone;else delete historyStatus.dataset.tone;
    historyStatus.dataset.live=String(state.live);
    const points=list(value?.points).filter(row=>number(row.at)!==null&&row.at*1000>=Date.now()-Number(historyRange.value)*1000).map(row=>({...row,at:row.at*1000}));
    const sum=key=>points.reduce((total,row)=>total+(number(row[key])??0),0),covered=sum('coverage_seconds'),total=sum('connected')+sum('failed');
    historyStats.replaceChildren(...[['已覆盖流量',formatBytes(sum('download_bytes')+sum('upload_bytes'))],['已覆盖时长',formatCovered(covered)],['观测连接结果',String(total)+' 次'],['连接记录容量',(value?.connection_rows??0)+' / '+(value?.capacity??100000)]].map(([label,text])=>{const node=make('div');node.append(make('small',label),make('strong',points.length||label==='连接记录容量'?text:'—'));return node;}));
    const config=historicMetrics[historyMetric.value];persistedChart?.dispose();historyChartHost.replaceChildren();
    if(!points.length){historyChartHost.append(make('p','当前时间范围没有指标；开启前和采集中断期间的数据不会补成零。','overview-history-empty'));persistedChart=null;return;}
    persistedChart=chart('运行历史',config.series,config.format,450000);historyChartHost.append(persistedChart.node);persistedChart.update(points,config.max);
    if(points.every(row=>config.series.every(([key])=>number(row[key])===null)))historyChartHost.prepend(make('p',historyMetric.value==='latency'?'暂无近期默认出口检测；采集不会主动发起测速。':'当前指标尚无有效采样。','overview-history-note'));
  }
  historyMetric.onchange=renderHistory;historyRange.onchange=renderHistory;
  const cpuSeries=[['cpu','整机','--ui-brand-amber'],['cpuSb','LovestGateWay','--down'],['cpuCore','出站核心','--up']],cpuChart=chart('CPU 占用',cpuSeries,percent);
  const memorySeries=[['memOther','系统组件','--ui-brand-amber'],['memSb','LovestGateWay','--down'],['memCore','出站核心','--up']],memoryChart=chart('内存占用',memorySeries,formatBytes);
  for(const [key,graphic]of [['traffic',trafficChart],['cpu',cpuChart],['memory',memoryChart]])page.querySelector('[data-chart="'+key+'"]').append(graphic.node);
  page.querySelector('.overview-traffic h2').prepend(icon('swap'));
  page.querySelector('.overview-interfaces-heading').prepend(icon('radio'));
  let cloudflaredSeen=false,pollFailed=false;
  let data={},history=[],poolHistory=[],previous=null,disposed=false,paused=false,timer=null,controller=null,sequence=0,clockAt=performance.now(),lastFull=0;
  let cacheChecked=false;const authIdentity=sessionContext();
  const clockBox=page.querySelector('.overview-clock'),status=page.querySelector('[role=status]');
  const currentBoot=()=>text(data.integration?.data?.boot_id??data.integration?.boot_id);
  function merge(value){
    const previous=data;data={...data,...value};for(const key of ['memory','cpu','fakeip'])if(previous[key]||value[key])data[key]={...previous[key],...value[key]};
  }
  function rows(target,values){target.replaceChildren(...values.flatMap(([label,value,title,className])=>{const dt=make('dt',label),dd=make('dd',value);if(title)dd.title=title;if(className)dd.className=className;return [dt,dd];}));}
  function legend(target,values){target.replaceChildren(...values.map(([label,color])=>{const item=make('span',label),swatch=make('i');swatch.style.background='var('+color+')';item.prepend(swatch);return item;}));}
  function clock(){
    if(disposed)return;const timestamp=number(data.timestamp);
    if(clockBox)clockBox.hidden=timestamp===null;
    if(timestamp===null){put('date','');put('clock','—');return;}
    const date=new Date(timestamp*1000+performance.now()-clockAt);put('date',date.toLocaleDateString('zh-CN'));put('clock',date.toLocaleTimeString('zh-CN',{hour12:false}));
  }
  function render(){
    const m=data.memory||{},c=data.cpu||{},connections=data.connections||{},traffic=data.traffic||{},features=data.features||{},coreName=m.ovpn_rss!=null?'OpenVPN':data.clash_meta?'mihomo':'Clash';
    put('version','LovestGateWay '+text(data.version));put('clash-version',data.clash_version?coreName+' '+text(data.clash_version):'');put('mode',modeLabel(data));
    const proxyLink=page.querySelector('[data-link-proxies]');
    if(proxyLink)proxyLink.hidden=!['yaml','suburl'].includes(data.mode);
    const routableHost=selectProxyHost(location.hostname,data.interfaces);
    if(features.openport&&features.openport_port){
      if(routableHost){
        currentProxyEndpoint=routableHost+':'+features.openport_port;
        put('entry-proxy',currentProxyEndpoint);
        copyProxyBtn.hidden=false;
      }else{
        currentProxyEndpoint='';
        put('entry-proxy','局域网 IP:'+features.openport_port);
        copyProxyBtn.hidden=true;
      }
    }else{
      currentProxyEndpoint='';
      put('entry-proxy',features.openport===false?'未开启':'—');
      copyProxyBtn.hidden=true;
    }
    put('entry-dns',data.dns?.trusted?text(data.dns.trusted.ip)+':'+data.dns.trusted.port:'—');
    put('entry-fakeip',text(data.fakeip?.cidr));
    const handoff=dnsHandoff(data,location.hostname);
    const access=savedManagement?.access_mode;
    if(!setupInitialized&&data.mode){setup.open=data.mode==='free';setupInitialized=true;}
    page.querySelector('[data-standalone-guide]').hidden=access==='fakeip';
    page.querySelector('[data-fakeip-guide]').hidden=access==='standalone';
    put('setup-lan',handoff.lan?'网关 LAN 地址 · '+handoff.lan:'请在网卡信息中核对网关 LAN 地址');
    put('fake-endpoint',handoff.endpoint||data.fakeip?.listen||'未启用');
    put('setup-state',access==='fakeip'?'LovestDNS 协作 · 仅 FakeIP':access==='standalone'?'独立网关':access==='legacy'?'尚未选择 · 沿用原配置':'查看两种接入方式');
    put('setup-outbound',data.mode==='free'?'当前为直连。要按订阅分流，请先安装 Mihomo，再切换配置来源并导入 LovestSub JSON。':
      '当前出口为「'+modeLabel(data)+'」。使用订阅或 YAML 时，请先在代理页确认节点可用。节点测速无法验证终端路径。');
    put('setup-forward',handoff.endpoint||'请核对网关 LAN 地址与 FakeIP DNS 端口');
    put('setup-warning',handoff.warning);
    copyForward.hidden=!handoff.endpoint;
    put('setup-route',handoff.route||'目标网段或下一跳尚不明确，请在网卡信息中核对 LAN 地址。');
    renderAlerts();
    const count=value=>number(value)===null?'—':String(value);
    put('traffic-down',formatBytes(traffic.downloadTotal));put('traffic-up',formatBytes(traffic.uploadTotal));put('traffic-total',formatBytes(number(traffic.downloadTotal)!==null&&number(traffic.uploadTotal)!==null?traffic.downloadTotal+traffic.uploadTotal:null));
    put('rate-down',formatBytes(previous?.downRate,true));put('rate-up',formatBytes(previous?.upRate,true));put('rate-total',formatBytes(previous?.downRate!=null&&previous?.upRate!=null?previous.downRate+previous.upRate:null,true));
    put('protocols',count(connections.tcp)+' / '+count(connections.udp));put('active','活跃连接 '+count(connections.active));put('mapped',count(data.fakeip?.mapped));put('mapped-active','活跃 FakeIP '+count(connections.fakeip)+' · RealIP '+count(connections.realip));put('clients',count(connections.clients));
    const interfaces=page.querySelector('[data-interfaces]');
    const allInterfaces=list(data.interfaces),virtual=allInterfaces.filter(item=>!item.gateway&&/^(docker\d*|br-|veth|virbr|lo$)/.test(item.name||'')),shown=allInterfaces.filter(item=>!virtual.includes(item));
    const buildRows=items=>items.map(item=>{const row=make('tr');const speed=item.link===false?'未连接':number(item.speed)!==null?item.speed+' Mbps'+(item.duplex?' · '+item.duplex:''):'—';
      [text(item.name),[...list(item.ipv4),...list(item.ipv6)].map(text).join('\n')||'—',text(item.gateway),text(item.mac),[item.model||item.driver||'',speed].filter(Boolean).join('\n')].forEach((value,index)=>row.append(make('td',value,index===3?'overview-mac':undefined)));return row;});
    interfaces.replaceChildren(...buildRows(shown));
    let virtualBox=page.querySelector('.overview-virtual');
    if(!virtualBox){virtualBox=make('details',undefined,'overview-virtual');virtualBox.append(make('summary'));const wrap=make('div',undefined,'overview-table-wrap'),table=make('table');table.append(make('tbody'));wrap.append(table);virtualBox.append(wrap);interfaces.closest('.overview-table-wrap').after(virtualBox);}
    virtualBox.hidden=!virtual.length;virtualBox.querySelector('summary').textContent='虚拟接口（'+virtual.length+'）';virtualBox.querySelector('tbody').replaceChildren(...buildRows(virtual));
    if(!interfaces.children.length){const cell=make('td',virtual.length?'其他接口已收起':'暂无数据');cell.colSpan=5;interfaces.append(make('tr'));interfaces.firstChild.append(cell);}
    page.querySelector('[data-section=cpu]').hidden=!data.cpu;page.querySelector('[data-section=memory]').hidden=!data.memory;
    put('cpu-model',text(c.model));put('cores',number(c.cores)!==null?c.cores+' 核':'');put('cpu-usage',percent(c.usage));put('frequency',number(c.freq)!==null?c.freq+' MHz':'');fields.frequency.title=[['最低',c.freq_min],['最高',c.freq_max]].filter(([,v])=>number(v)!==null).map(([label,v])=>label+' '+v+' MHz').join(' · ');
    put('temperature',number(c.temp)!==null?c.temp.toFixed(1)+' °C':'');fields.temperature.title=text(c.temp_sensor);
    const processes=[['LovestGateWay','sniffbox','--down'],[coreName,m.ovpn_rss!=null?'ovpn':'clash','--up'],['Cloudflared','cloudflared','--err']].filter(([,key])=>key==='cloudflared'?cloudflaredSeen:number(m[key+'_rss'])!==null);
    legend(page.querySelector('[data-cpu-legend]'),[['整机','--ui-brand-amber'],...processes.map(([label,,color])=>[label,color])]);legend(page.querySelector('[data-memory-legend]'),[['系统组件','--ui-brand-amber'],...processes.map(([label,,color])=>[label,color])]);
    const cores=page.querySelector('[data-cores]');cores.replaceChildren(...list(c.per_core).map((value,index)=>{const cell=make('span',percent(value),'overview-core');cell.title='核 '+index+'：'+percent(value)+(number(c.freq_per_core?.[index])!==null?' · '+c.freq_per_core[index]+' MHz':'');cell.style.setProperty('--usage',(number(value)===null?0:Math.min(100,value))+'%');return cell;}));
    const used=number(m.total)!==null&&number(m.available)!==null?Math.max(0,m.total-m.available):null;
    put('memory-used',formatBytes(used));put('memory-free',formatBytes(m.available));put('memory-total',formatBytes(m.total));
    const fraction=used!==null&&m.total>0?Math.min(1,used/m.total):0;page.querySelector('.overview-memory-bar i').style.width=fraction*100+'%';page.querySelector('.overview-memory-bar').setAttribute('aria-label','内存已用 '+(fraction*100).toFixed(1)+'%');
    const blocks=page.querySelector('[data-memory-blocks]');blocks.replaceChildren(...Array.from({length:80},(_,index)=>make('i',undefined,index<Math.round(fraction*80)?'used':'')));put('memory-block-size',number(m.total)!==null?'80 块 · 每块 ≈ '+formatBytes(m.total/80):'');
    rows(page.querySelector('[data-cpu-processes]'),[['系统运行时长',duration(data.uptime)],...processes.map(([label,key])=>[label,percent(c[key])])]);
    rows(page.querySelector('[data-memory-processes]'),processes.map(([label,key])=>[label,formatBytes(m[key+'_rss'])+' · '+duration(m[key+'_uptime'])]));
    rows(page.querySelector('[data-config]'),[['允许管理 IP 段',Array.isArray(data.acl?.admin_cidr)?data.acl.admin_cidr.join(', ')||'全部（建议限制可信网段）':'—',Array.isArray(data.acl?.admin_cidr)&&!data.acl.admin_cidr.length?'允许所有可到达网关的来源访问管理页面':undefined,Array.isArray(data.acl?.admin_cidr)&&!data.acl.admin_cidr.length?'overview-acl-warning':undefined],['允许代理客户端 IP 段（含透明 TCP）',Array.isArray(data.acl?.proxy_cidr)?data.acl.proxy_cidr.join(', ')||'全部':'—'],['信任 DNS',data.dns?.trusted?text(data.dns.trusted.ip)+':'+data.dns.trusted.port:'—'],['扩展 DNS',list(data.dns?.ex_dns).join(', ')||'—'],['系统 DNS',list(data.dns?.system).join(', ')||'—'],['FakeIP CIDR 段',text(data.fakeip?.cidr)],...(data.pplog?[['pplog 上报',text(data.pplog)]]:[])]);
    const featureValues=[['流量记录',features.net_rec],['DNS 硬烧录',features.dns_burn],['SOCKS5/HTTP '+(features.openport_port??'')+' 端口入站',features.openport],['启用 UDP',features.udp_enable],['禁止 BT 下载',data.route?.block_bittorrent],['禁止 QUIC 流量',data.route?.block_quic],['禁止未识别流量',data.route?.block_unknown]];
    page.querySelector('[data-features]').replaceChildren(...featureValues.map(([label,value])=>{const item=make('span',label+' · '+(typeof value==='boolean'?value?'开启':'关闭':'—'),'overview-feature');item.dataset.enabled=String(value===true);return item;}),make('span','记录上限 '+count(features.max_rec)+' · 自动清理 '+(features.net_cleanday===0?'关闭':count(features.net_cleanday)+' 天'),'overview-feature'));
    const pool=data.pool,debug=localStorage.getItem('debug')==='1';page.querySelector('[data-section=pool]').hidden=!pool||!debug;
    if(pool&&debug){const first=poolHistory[0],last=poolHistory.at(-1),seconds=first&&last?Math.round((last.at-first.at)/1000):0;
      page.querySelector('[data-pool]').replaceChildren(...[['空闲连接',count(pool.idle)+' / '+count(pool.min)+'（上限 '+count(pool.max)+'）'],['冷连接',count(pool.cold_acquires)],['丢弃失效',count(pool.discarded_dead)],['预热连接',count(pool.warmed)]].map(([label,value],index)=>{const card=make('div');card.append(make('small',label),make('strong',value));if(index&&seconds){const key=['','cold','dead','warmed'][index];card.append(make('span','近 '+seconds+' 秒 +'+(last[key]-first[key])));}return card;}));
      page.querySelector('[data-pool-blocks]').replaceChildren(...Array.from({length:Math.min(80,number(pool.min)||0)},(_,index)=>make('i',undefined,index<(number(pool.idle)||0)?'used':'')));
    }
    clock();
  }
  function accept(value,sample=true){
    if(number(value.cpu?.cloudflared)!==null||number(value.memory?.cloudflared_rss)!==null)cloudflaredSeen=true;
    const oldBoot=currentBoot();merge(value);const boot=currentBoot();if(oldBoot!==boot){history=[];poolHistory=[];previous=null;}
    const identity=[boot,data.version,data.mode,data.clash_version,data.integration?.core?.start_time].join('|');
    if(!cacheChecked){cacheChecked=true;const cached=overviewCache;overviewCache=null;if(cached&&boot!=='—'&&cached.auth===authIdentity&&cached.identity===identity&&Date.now()-cached.at<60000&&Date.now()>=cached.at){history=cached.history;poolHistory=cached.poolHistory;previous=cached.previous;cloudflaredSeen||=cached.cloudflaredSeen;}}
    if(number(value.timestamp)!==null)clockAt=performance.now();
    if(sample){
      const next=trafficSample(previous,value.traffic,performance.now(),boot);if(next){if(previous&&(next.down<previous.down||next.up<previous.up)){history=[];poolHistory=[];}previous=next;}else previous=null;
      const m=data.memory||{},c=data.cpu||{},core=m.ovpn_rss??m.clash_rss,total=number(m.total),free=number(m.available);
      history=[...history.slice(-39),{at:Date.now(),total:previous?.downRate!=null?previous.downRate+previous.upRate:null,down:previous?.downRate,up:previous?.upRate,cpu:c.usage,cpuSb:c.sniffbox,cpuCore:c.ovpn??c.clash,cpuCf:c.cloudflared,memSb:m.sniffbox_rss,memCore:core,memCf:m.cloudflared_rss,memOther:total!==null&&free!==null?Math.max(0,total-free-(m.sniffbox_rss||0)-(core||0)-(m.cloudflared_rss||0)):null}];
      poolHistory=poolWindow(poolHistory,data.pool,performance.now());
    }
    render();trafficChart.update(history);cpuChart.update(history,100,cloudflaredSeen?[...cpuSeries,['cpuCf','Cloudflared','--err']]:cpuSeries);memoryChart.update(history,data.memory?.total||undefined,cloudflaredSeen?[...memorySeries,['memCf','Cloudflared','--err']]:memorySeries);
  }
  async function request(url,signal){const response=await fetch(url,{credentials:'same-origin',cache:'no-store',signal});if(response.status===401){const error=new Error('登录已失效。');error.unauthorized=true;throw error;}if(!response.ok)throw Error('读取状态失败（HTTP '+response.status+'）。');const value=await response.json();if(!value||typeof value!=='object'||Array.isArray(value))throw Error('状态数据格式无效。');return value;}
  async function refresh(full=true){
    clearTimeout(timer);controller?.abort();const current=++sequence,active=new AbortController();controller=active;const timeout=setTimeout(()=>active.abort(),10000);paused=false;
    try{
      const [value,geo,saved]=await Promise.all([request(full?'/sniffbox/info':'/sniffbox/info/dynamic',active.signal),full?request('/sniffbox/geo',active.signal).catch(()=>null):null,full?request('/sniffbox/settings/status',active.signal).catch(error=>{if(error.unauthorized)throw error;return null;}):null]);if(disposed||current!==sequence)return;
      if(full){
        const mgmtSampleFailed=!saved||saved.management?.error==='STATE_SAMPLE_UNAVAILABLE';
        if(saved){
          persistedHistory=saved.history||null;
          if(mgmtSampleFailed){
            managementReadFailed=true;
            savedManagement=savedManagement
              ?{...savedManagement,recovery_required:saved.recovery_required??savedManagement.recovery_required}
              :saved;
          }else{
            savedManagement=saved;
            managementReadFailed=false;
          }
        }else{
          managementReadFailed=true;
          persistedHistory=null;
        }
        renderHistory();
      }
      if(full){const version=geo?.version||list(geo?.files).find(file=>typeof file?.version==='string')?.version;put('geo',version?'GEO '+String(version).slice(0,10):'');}
      pollFailed=false;
      if(full){lastFull=performance.now();onInfo(value);}else{
        const boot=value.integration?.data?.boot_id??value.integration?.boot_id;
        if(boot&&currentBoot()!=='—'&&boot!==currentBoot()){const fresh=await request('/sniffbox/info',active.signal);if(disposed||current!==sequence)return;accept(fresh,false);lastFull=performance.now();onInfo(fresh);}
        else onInfo(data);
      }
      accept(value);status.hidden=true;
    }catch(error){if(disposed||current!==sequence)return;status.hidden=false;status.textContent=error.name==='AbortError'?'状态读取超时，稍后自动重试。':error.message;if(error.unauthorized){overviewCache=null;history=[];poolHistory=[];previous=null;paused=true;onUnauthorized();}else{pollFailed=true;onError(error);renderAlerts();}}
    finally{clearTimeout(timeout);if(!disposed&&current===sequence){if(!paused)timer=setTimeout(()=>refresh(performance.now()-lastFull>30000),1000);}}
  }
  const visibility=()=>{if(document.hidden){clearTimeout(timer);controller?.abort();sequence++;}else if(!disposed&&!paused)refresh();};document.addEventListener('visibilitychange',visibility);
  if(initialInfo)accept(initialInfo,false);else render();
  if(!document.hidden)refresh();const clockTimer=setInterval(clock,1000);
  return {refresh,dispose(){if(!paused&&authIdentity===sessionContext())overviewCache={auth:authIdentity,identity:[currentBoot(),data.version,data.mode,data.clash_version,data.integration?.core?.start_time].join('|'),at:Date.now(),history:history.slice(-40),poolHistory:poolHistory.slice(-40),previous,cloudflaredSeen};else overviewCache=null;disposed=true;sequence++;clearTimeout(timer);clearInterval(clockTimer);controller?.abort();document.removeEventListener('visibilitychange',visibility);trafficChart.dispose();cpuChart.dispose();memoryChart.dispose();persistedChart?.dispose();host.replaceChildren();}};
}
