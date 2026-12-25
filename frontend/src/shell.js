import {displayVersion} from './format.js';
import {icon} from './icons.js';
import {restoreSession,loginSession,logoutSession} from './auth.js';
import {pendingRecoveryJob} from './recovery-job.js';
import {confirmAction,showDialog} from './dialog.js';
import {clearClientRemarksCache} from './client-remarks.js';
import {createRouteAssetLoader} from './route-assets.js';
import './feedback.js';

const loaders={
  overview:()=>import('./overview.js'),proxies:()=>import('./proxies.js'),rules:()=>import('./rules.js'),
  connections:()=>import('./connections.js'),traffic:()=>import('./traffic.js'),distribution:()=>import('./distribution.js'),
  logs:()=>import('./logs.js'),region:()=>import('./region.js'),diagnostics:()=>import('./diagnostics.js'),
};
const monitorMount={connections:'mountConnections',traffic:'mountTraffic',distribution:'mountDistribution',logs:'mountLogs',region:'mountRegion'};
const routeStyles={overview:'./overview.css',proxies:'./proxies.css',rules:'./rules.css',diagnostics:'./diagnostics.css'};
const routeAssets=createRouteAssetLoader(document);
let monitor=null,monitorHost=null,monitorRoute='';
const brandLogoUrl=new URL('./lovestgateway.svg',import.meta.url).pathname;

/* 7-item 3-group navigation aligned with LovestDNS. */
const primaryRoutes=[
  ['overview','概览'],
  ['observe','观测与检测'],
  ['proxies','代理'],
  ['rules','规则'],
  ['subscriptions','订阅与策略'],
  ['diagnostics','诊断与维护'],
  ['settings','系统设置'],
];
const navigationGroups=[
  ['运行观测',['overview','observe']],
  ['代理策略',['proxies','rules','subscriptions']],
  ['运维与系统',['diagnostics','settings']],
];
const routeIcons={
  overview:'gauge',observe:'swap',proxies:'globe',rules:'filter',
  subscriptions:'package',diagnostics:'activity',settings:'settings',
};
const observeTabs=[
  ['connections','活动连接'],
  ['traffic','流量记录'],
  ['distribution','流量分布'],
  ['region','区域检测'],
];
const diagnosticsTabs=[
  ['overview','运行诊断'],
  ['logs','实时日志'],
  ['backups','备份与恢复'],
  ['recent','操作记录'],
];
const settingsTabNames={access:'访问与统计',network:'网络与出站',advanced:'高级选项',maintenance:'维护与更新'};
const subscriptionTabNames={editor:'策略编辑',source:'配置来源'};
const modeSummary=data=>data?.ppsub?'LovestSub':({free:'直连',socks5:'SOCKS5',ovpn:'OpenVPN',yaml:'本地 YAML',suburl:'订阅'})[data?.mode]||data?.mode||'等待连接';

let info=null,gateway=null,workspace=null,diagnostics=null,diagnosticHost=null,overview=null,overviewHost=null,proxies=null,proxyHost=null,rules=null,rulesHost=null;
let route='',primaryRoute='',subTab='',timer=null,authenticated=false,runtimePaused=false,runtimeError=false,routeSequence=0,reauthDialog=null,refreshingTop=false;
let dirtyFlags={settings:false,subscriptions:false};
let navigationIndex=history.state?.ppgwIndex||0,stableUrl=location.href,pendingTraversal=null;
history.replaceState({...history.state,ppgwIndex:navigationIndex},'');

const el=(tag,attrs={},children=[])=>{const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(k==='text')n.textContent=v;else if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else n.setAttribute(k,v);}n.append(...children);return n;};
const button=(text,onclick)=>el('button',{type:'button',class:'btn',text,onclick});

function passwordChangeNotice(){
  try {
    const job=JSON.parse(sessionStorage.getItem('lovestgateway-job'));
    if(job?.passwordChanged!==true)return '';
    delete job.passwordChanged;
    sessionStorage.setItem('lovestgateway-job',JSON.stringify(job));
    return '管理密码已更新，请使用新密码重新登录。';
  } catch {return '';}
}

function expired(){
  runtimePaused=true;clearTimeout(timer);monitor?.expire();updateInstanceCard();
  if(document.getElementById('reauth-panel'))return;
  const status=document.getElementById('shell-status');
  if(status){
    const notice=passwordChangeNotice();
    if(notice){login(true,notice);return;}
    status.hidden=false;
    status.replaceChildren(el('span',{text:'登录已失效，任务与未保存的编辑仍保留。'}),button('重新登录',()=>login(true)));
  }
}

const systemTheme=matchMedia('(prefers-color-scheme: dark)');
const themeChoices=[['system','跟随系统','跟随系统','monitor'],['light','明亮','明亮','sun'],['dark','深色','深色','moon']];
function selectedTheme(){const saved=localStorage.getItem('ppgw-theme');return ['system','light','dark'].includes(saved)?saved:'system';}
function setTheme(value){
  if(!['system','light','dark'].includes(value))return;
  localStorage.setItem('ppgw-theme',value);
  applyTheme();
}
function updateThemeControls(){
  const selected=selectedTheme();
  const index=themeChoices.findIndex(([value])=>value===selected);
  const [value,,name,graphic]=themeChoices[index],next=themeChoices[(index+1)%themeChoices.length][2];
  const topBtn=document.getElementById('shell-theme');
  if(topBtn){
    topBtn.dataset.themeChoice=value;
    topBtn.setAttribute('aria-label',`外观：${name}，点击切换为${next}`);
    topBtn.title=`外观：${name}；切换为${next}`;
    topBtn.replaceChildren(icon(graphic));
  }
  const seg=document.getElementById('shell-appearance');
  if(seg){
    for(const btn of seg.querySelectorAll('button[data-theme-value]')){
      btn.setAttribute('aria-pressed',String(btn.dataset.themeValue===selected));
    }
  }
}
function applyTheme(){
  const selected=selectedTheme(),resolved=selected==='system'?(systemTheme.matches?'dark':'light'):selected;
  document.documentElement.dataset.theme=resolved;
  document.documentElement.style.colorScheme=resolved;
  for(const key of ['--bg','--bg-elev','--text','--nav-bg','--nav-text','--brand','--brand-deep','--brand-text','--brand-soft','--brand-grad'])document.documentElement.style.removeProperty(key);
  updateThemeControls();
}
function themeSegmented(){
  const group=el('div',{id:'shell-appearance',class:'shell-appearance ui-segmented',role:'group','aria-label':'外观模式'});
  for(const [value,label,,graphic]of themeChoices){
    const btn=el('button',{type:'button','data-theme-value':value,title:label,'aria-pressed':'false',onclick:()=>setTheme(value)},[icon(graphic),el('span',{text:label})]);
    group.append(btn);
  }
  return group;
}
function topbarThemeButton(){
  const btn=el('button',{id:'shell-theme',type:'button',class:'shell-icon-button shell-topbar-theme',onclick:()=>{
    const index=themeChoices.findIndex(([value])=>value===selectedTheme());
    setTheme(themeChoices[(index+1)%themeChoices.length][0]);
  }});
  return btn;
}

function updateInstanceCard(){
  const modeNode=document.getElementById('shell-instance-mode');
  const badge=document.getElementById('shell-instance-badge');
  const versionLine=document.getElementById('shell-version-line');
  const recovery=Boolean(pendingRecoveryJob());
  if(modeNode)modeNode.textContent=info?modeSummary(info):'连接中';
  if(badge){
    if(runtimePaused||runtimeError){badge.textContent='失联';badge.dataset.tone='error';}
    else if(recovery){badge.textContent='待恢复';badge.dataset.tone='warning';}
    else if(info){badge.textContent='运行中';badge.dataset.tone='good';}
    else{badge.textContent='连接中';delete badge.dataset.tone;}
  }
  if(versionLine){
    const lines=[el('span',{title:info?.version||'',text:'LovestGateWay'+(info?.version?' '+displayVersion(info.version):'')})];
    if(info?.clash_version)lines.push(el('span',{text:(info.clash_meta?'mihomo ':'Clash ')+info.clash_version}));
    versionLine.replaceChildren(...lines);
  }
  updateNavBadges();
}

function updateNavBadges(){
  const setBadge=(key,text,tone='')=>{
    const link=document.querySelector(`#shell-nav [data-route="${key}"]`);
    if(!link)return;
    let badge=link.querySelector('.shell-nav-badge');
    if(!text){badge?.remove();return;}
    if(!badge){
      badge=el('span',{class:'shell-nav-badge'});
      const chevron=link.querySelector('.shell-nav-chevron');
      if(chevron)link.insertBefore(badge,chevron);else link.append(badge);
    }
    badge.textContent=text;
    if(tone)badge.dataset.tone=tone;else delete badge.dataset.tone;
  };
  setBadge('settings',dirtyFlags.settings?'待保存':'');
  setBadge('subscriptions',dirtyFlags.subscriptions?'待保存':'');
  setBadge('diagnostics',pendingRecoveryJob()?'待恢复':'','error');
}

async function runtime(){
  try{
    const response=await fetch('/sniffbox/info',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(response.ok){info=await response.json();runtimePaused=false;runtimeError=false;updateNav();updateInstanceCard();return true;}
    if(response.status===401){runtimePaused=true;expired();}
    else{runtimeError=true;updateInstanceCard();}
    return false;
  }catch{runtimeError=true;updateInstanceCard();return false;}
}
function scheduleRuntime(){
  clearTimeout(timer);
  if(!authenticated||runtimePaused||document.hidden)return;
  timer=setTimeout(async()=>{if(route!=='overview')await runtime();scheduleRuntime();},30000);
}
document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  if(authenticated&&!runtimePaused&&!document.hidden){if(route!=='overview')runtime();scheduleRuntime();}
});

function updateNav(){
  document.querySelectorAll('#shell-nav [data-route]').forEach(a=>{
    const key=a.dataset.route;
    a.hidden=['proxies','rules'].includes(key)&&!['yaml','suburl'].includes(info?.mode);
    const active=primaryRoute===key;
    a.classList.toggle('active',active);
    if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  });
}

const mobileNavigation=matchMedia('(max-width:900px)');
function syncSidebar(){
  const collapsed=!mobileNavigation.matches&&localStorage.getItem('ppgw-nav-collapsed')==='true';
  app.classList.toggle('shell-sidebar-collapsed',collapsed);
  const toggle=document.getElementById('shell-collapse');
  if(toggle){
    const label=collapsed?'展开侧栏':'收起侧栏';
    toggle.setAttribute('aria-expanded',String(!collapsed));
    toggle.setAttribute('aria-label',label);
    toggle.title=label;
    toggle.replaceChildren(icon(collapsed?'panel-left-open':'panel-left'),el('span',{text:label}));
  }
}
function setNavigation(open,restoreFocus=true){
  const nav=document.getElementById('shell-nav'),menu=document.getElementById('shell-menu');
  if(!nav||!menu)return;
  const wasOpen=nav.classList.contains('open');open=Boolean(open&&mobileNavigation.matches);
  nav.classList.toggle('open',open);menu.setAttribute('aria-expanded',String(open));menu.setAttribute('aria-label',open?'收起导航':'打开导航');
  nav.inert=mobileNavigation.matches&&!open;
  document.getElementById('shell-backdrop').hidden=!open;
  document.querySelector('.shell-main').inert=open;
  document.body.classList.toggle('shell-nav-open',open);
  if(open)(nav.querySelector('.shell-mobile-close')??nav.querySelector('a'))?.focus();
  else if(wasOpen&&restoreFocus)menu.focus();
}
mobileNavigation.addEventListener('change',()=>{syncSidebar();setNavigation(false,false);});
window.addEventListener('keydown',event=>{
  const nav=document.getElementById('shell-nav');
  if(!mobileNavigation.matches||!nav?.classList.contains('open')||document.querySelector('dialog:modal'))return;
  if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();setNavigation(false);}
  if(event.key==='Tab'){
    const items=[...nav.querySelectorAll('a[href],button,input,select')].filter(node=>!node.disabled&&!node.hidden&&node.getClientRects().length);
    const first=items[0],last=items.at(-1);
    if(event.shiftKey&&(document.activeElement===first||!nav.contains(document.activeElement))){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&(document.activeElement===last||!nav.contains(document.activeElement))){event.preventDefault();first?.focus();}
  }
},true);

export function resolveHash(rawHash=location.hash){
  const clean=String(rawHash||'').replace(/^#\/?/,'');
  const [rawPath='',query='']=clean.split('?');
  const path=rawPath.toLowerCase();
  const params=new URLSearchParams(query);
  const tabParam=params.get('tab')||'';
  if(path==='ppsub'||path==='subscriptions'){
    const tab=Object.hasOwn(subscriptionTabNames,tabParam)?tabParam:'editor';
    return {primary:'subscriptions',leaf:'subscriptions',tab,params,canonical:path==='ppsub'?location.hash.replace(/^#\/ppsub/,'#/subscriptions'):''};
  }
  if(path==='settings'){
    const tab=Object.hasOwn(settingsTabNames,tabParam)?tabParam:'access';
    return {primary:'settings',leaf:'settings',tab,params,canonical:''};
  }
  if(['connections','traffic','distribution','region'].includes(path)){
    return {primary:'observe',leaf:path,tab:path,params,canonical:''};
  }
  if(path==='observe'){
    const tab=observeTabs.some(([k])=>k===tabParam)?tabParam:'connections';
    return {primary:'observe',leaf:tab,tab,params,canonical:''};
  }
  if(path==='logs'){
    return {primary:'diagnostics',leaf:'logs',tab:'logs',params,canonical:''};
  }
  if(path==='diagnostics'){
    const tab=diagnosticsTabs.some(([k])=>k===tabParam)?tabParam:'overview';
    return {primary:'diagnostics',leaf:tab==='logs'?'logs':'diagnostics',tab,params,canonical:''};
  }
  if(['overview','proxies','rules'].includes(path)){
    return {primary:path,leaf:path,tab:'',params,canonical:''};
  }
  return {primary:'overview',leaf:'overview',tab:'',params,canonical:''};
}

function updateBreadcrumb(primary,subLabel=''){
  const parentName=primaryRoutes.find(([k])=>k===primary)?.[1]||'概览';
  const parent=document.getElementById('shell-crumb-parent');
  const sep=document.getElementById('shell-crumb-sep');
  const titleNode=document.getElementById('shell-page-title');
  const leafTitle=subLabel||parentName;
  if(parent&&sep&&titleNode){
    const hasSub=Boolean(subLabel&&subLabel!==parentName);
    parent.textContent=parentName;
    parent.hidden=!hasSub;
    sep.toggleAttribute('hidden',!hasSub);
    titleNode.textContent=leafTitle;
  }
  document.title=leafTitle+' · LovestGateWay';
}

function parkSectionTabs(){
  const host=document.getElementById('shell-section-tabs');
  const wrap=document.getElementById('shell-content-wrap');
  const main=document.getElementById('shell-content');
  if(host&&wrap&&main&&host.parentElement!==wrap)wrap.insertBefore(host,main);
}

function placeSectionTabs(pageRoot){
  const host=document.getElementById('shell-section-tabs');
  if(!host||host.hidden||!pageRoot)return;
  const anchor=pageRoot.querySelector(':scope > .page-description')||pageRoot.querySelector(':scope > .layout-heading');
  if(anchor&&host.previousElementSibling!==anchor)anchor.after(host);
}

function renderSectionTabs(resolved){
  parkSectionTabs();
  const host=document.getElementById('shell-section-tabs');
  if(!host)return;
  if(resolved.primary==='observe'){
    host.hidden=false;
    host.setAttribute('aria-label','观测与检测分栏');
    host.replaceChildren(...observeTabs.map(([key,label])=>{
      const href='#/observe?tab='+key;
      const a=el('a',{href,text:label,'aria-current':resolved.tab===key?'page':'false',onclick:e=>{if(e.ctrlKey||e.metaKey||e.shiftKey)return;e.preventDefault();navigate(href);}});
      if(resolved.tab!==key)a.removeAttribute('aria-current');
      return a;
    }));
  }else if(resolved.primary==='diagnostics'){
    host.hidden=false;
    host.setAttribute('aria-label','诊断与维护分栏');
    host.replaceChildren(...diagnosticsTabs.map(([key,label])=>{
      const href='#/diagnostics?tab='+key;
      const a=el('a',{href,text:label,'aria-current':resolved.tab===key?'page':'false',onclick:e=>{if(e.ctrlKey||e.metaKey||e.shiftKey)return;e.preventDefault();navigate(href);}});
      if(resolved.tab!==key)a.removeAttribute('aria-current');
      return a;
    }));
  }else{
    host.hidden=true;
    host.replaceChildren();
  }
}

function allowed(hash,type='goto'){
  const next=hash?new URL(hash,location.href):undefined;
  if(diagnostics&&!diagnostics.allowNavigation(next,type))return false;
  return gateway?gateway.allowNavigation(next,type):true;
}
function replaceRoute(hash){
  const target=new URL(hash,location.href).href;
  if(location.href!==target)history.replaceState({...history.state,ppgwIndex:navigationIndex},'',hash);
  stableUrl=location.href;
}
async function navigate(hash,replace=false){
  const origin=stableUrl;
  if(pendingTraversal||!await allowed(hash)||stableUrl!==origin||pendingTraversal)return false;
  if(new URL(hash,location.href).href===origin){
    setNavigation(false);
    if(hash.includes('focus=password'))gateway?.focusPassword?.();
    return true;
  }
  if(replace)history.replaceState({...history.state,ppgwIndex:navigationIndex},'',hash);
  else history.pushState({...history.state,ppgwIndex:++navigationIndex},'',hash);
  show();scrollTo(0,0);return true;
}

async function triggerGlobalRefresh(){
  if(refreshingTop||!authenticated)return;
  refreshingTop=true;
  const btn=document.getElementById('shell-refresh');
  if(btn){btn.disabled=true;btn.classList.add('is-busy');}
  try{
    await runtime();
    overview?.refresh();proxies?.refresh();rules?.refresh();monitor?.refresh();diagnostics?.refresh();gateway?.refreshStatus?.();
  }finally{
    refreshingTop=false;
    if(btn){btn.disabled=false;btn.classList.remove('is-busy');}
  }
}

async function show(){
  if(!authenticated)return;
  const resolved=resolveHash(location.hash);
  if(resolved.canonical)history.replaceState({...history.state,ppgwIndex:navigationIndex},'',resolved.canonical);
  const next=resolved.leaf,management=['settings','subscriptions'].includes(next);
  route=next;primaryRoute=resolved.primary;subTab=resolved.tab;stableUrl=location.href;setNavigation(false);
  const accountMenu=document.getElementById('shell-account');if(accountMenu)accountMenu.open=false;
  renderSectionTabs(resolved);
  const subLabel=resolved.primary==='observe'?observeTabs.find(([k])=>k===resolved.tab)?.[1]
    :resolved.primary==='diagnostics'?diagnosticsTabs.find(([k])=>k===resolved.tab)?.[1]
    :resolved.primary==='settings'?settingsTabNames[resolved.tab]
    :resolved.primary==='subscriptions'?subscriptionTabNames[resolved.tab]:'';
  updateBreadcrumb(resolved.primary,subLabel);

  if(monitor&&next!==monitorRoute){monitor.dispose();monitor=null;monitorHost.remove();monitorHost=null;monitorRoute='';}
  if(diagnostics&&next!=='diagnostics'){diagnostics.dispose();diagnostics=null;diagnosticHost.remove();diagnosticHost=null;}
  if(overview&&next!=='overview'){overview.dispose();overview=null;overviewHost.remove();overviewHost=null;}
  if(proxies&&next!=='proxies'){proxies.dispose();proxies=null;proxyHost.remove();proxyHost=null;}
  if(rules&&next!=='rules'){rules.dispose();rules=null;rulesHost.remove();rulesHost=null;}
  if(!management&&workspace){gateway?.destroy();gateway=null;workspace.remove();workspace=null;}

  const turn=++routeSequence;let loadedRoute,mountEditor;
  const loading=document.getElementById('shell-loading');loading.hidden=false;loading.textContent='正在加载页面…';
  try{
    if(management)[loadedRoute,mountEditor]=await Promise.all([
      routeAssets.loadGateway(),next==='subscriptions'?routeAssets.loadEditor():undefined,
    ]);
    else [loadedRoute]=await Promise.all([
      loaders[next](),routeAssets.loadStylesheet(monitorMount[next]?'./monitor.css':routeStyles[next]),
    ]);
  }catch{
    if(turn===routeSequence&&authenticated){loading.replaceChildren(document.createTextNode('页面加载失败。 '),button('重试',()=>show()));}
    return;
  }
  if(turn!==routeSequence||!authenticated)return;
  loading.hidden=true;
  const {mountGateway,mountOverview,mountProxies,mountRules,mountDiagnostics}=loadedRoute;
  if(management){
    if(!workspace){
      workspace=el('div',{class:'ppgw-workspace page'});
      const settings=el('div',{class:'ppgw-gateway page'}),editorHost=el('div',{class:'ppgw-subscription-editor',hidden:''});
      workspace.append(settings,editorHost);document.getElementById('shell-content').append(workspace);
      gateway=mountGateway(settings,{editorHost,mountEditor,navigate,replaceRoute,confirmAction,showDialog,onUnauthorized:expired,requestLogin:()=>login(true),
        getInfo:()=>info,
        refreshRuntime:async isCurrent=>{if(isCurrent())await runtime();}});
    }
    workspace.hidden=false;gateway.refresh(mountEditor);
  }
  else if(next==='overview'){if(!overview){overviewHost=el('div');document.getElementById('shell-content').append(overviewHost);overview=mountOverview(overviewHost,{initialInfo:info,onUnauthorized:expired,onInfo:value=>{info=value;runtimePaused=false;runtimeError=false;updateNav();updateInstanceCard();},onError:()=>{runtimeError=true;updateInstanceCard();}});}}
  else if(next==='proxies'){if(!proxies){proxyHost=el('div');document.getElementById('shell-content').append(proxyHost);proxies=mountProxies(proxyHost,{initialInfo:info,onUnauthorized:expired});}}
  else if(next==='rules'){if(!rules){rulesHost=el('div');document.getElementById('shell-content').append(rulesHost);rules=mountRules(rulesHost,{initialInfo:info,onUnauthorized:expired});}}
  else if(next==='diagnostics'){
    if(!diagnostics){diagnosticHost=el('div');document.getElementById('shell-content').append(diagnosticHost);diagnostics=mountDiagnostics(diagnosticHost,{initialTab:resolved.tab,hideTabs:true,onUnauthorized:expired,onComplete:async()=>{await runtime();updateInstanceCard();}});}
    else diagnostics.selectTab?.(resolved.tab);
    placeSectionTabs(diagnosticHost);
  }
  else if(monitorMount[next]){
    if(!monitor){monitorRoute=next;monitorHost=el('div');document.getElementById('shell-content').append(monitorHost);monitor=loadedRoute[monitorMount[next]](monitorHost,{initialInfo:info,onUnauthorized:expired});}
    placeSectionTabs(monitorHost?.firstElementChild);
  }
  updateNav();updateInstanceCard();
}

function shell(){
  if(pendingRecoveryJob())history.replaceState({...history.state,ppgwIndex:navigationIndex},'','#/diagnostics');
  app.replaceChildren();
  const nav=el('nav',{id:'shell-nav','aria-label':'主导航'});
  const brand=el('a',{href:'#/overview',class:'shell-brand','aria-label':'LovestGateWay 概览',title:'LovestGateWay',onclick:e=>{e.preventDefault();navigate('#/overview');}},[
    el('img',{src:brandLogoUrl,width:'30',height:'30',alt:''}),
    el('div',{class:'shell-wordmark'},[
      el('strong',{},[document.createTextNode('Lovest'),el('b',{text:'GateWay'})]),
      el('span',{text:'透明代理控制台'}),
    ]),
  ]);
  const mobileClose=el('button',{type:'button',class:'shell-mobile-close','aria-label':'关闭导航',onclick:()=>setNavigation(false)},[icon('x')]);
  nav.append(el('div',{class:'shell-nav-head'},[brand,mobileClose]));

  const instanceCard=el('a',{href:'#/overview',class:'shell-instance','aria-label':'当前网关状态',onclick:e=>{e.preventDefault();navigate(pendingRecoveryJob()?'#/diagnostics':'#/overview');}},[
    el('div',{class:'shell-instance-icon'},[icon('network')]),
    el('div',{class:'shell-instance-meta'},[
      el('small',{text:'当前网关'}),
      el('strong',{id:'shell-instance-mode',text:'连接中'}),
    ]),
    el('span',{id:'shell-instance-badge',class:'ui-badge',text:'连接中'}),
  ]);
  nav.append(instanceCard);

  const links=el('div',{id:'shell-nav-links',class:'shell-nav-links'});
  for(const[label,keys]of navigationGroups){
    const group=el('div',{class:'shell-nav-group',role:'group','aria-label':label},[el('p',{class:'shell-nav-group-label',text:label,'aria-hidden':'true'})]);
    for(const key of keys){
      const name=primaryRoutes.find(row=>row[0]===key)[1];
      const href='#/'+key;
      const chevron=icon('chevron-right');chevron.classList.add('shell-nav-chevron');
      const link=el('a',{href,'data-route':key,class:'shell-nav-link','aria-label':name,title:name,onclick:e=>{if(e.ctrlKey||e.metaKey||e.shiftKey)return;e.preventDefault();navigate(href);}},[
        icon(routeIcons[key]),el('span',{class:'shell-nav-label',text:name}),chevron,
      ]);
      group.append(link);
    }
    links.append(group);
  }
  const collapse=el('button',{id:'shell-collapse',type:'button','aria-controls':'shell-nav-links',onclick:()=>{
    localStorage.setItem('ppgw-nav-collapsed',String(!app.classList.contains('shell-sidebar-collapsed')));
    syncSidebar();
  }});
  const versionLine=el('small',{id:'shell-version-line',class:'shell-version-line',text:'LovestGateWay'});
  nav.append(links,el('div',{class:'shell-nav-footer'},[versionLine,themeSegmented(),collapse]));

  /* Topbar: mobile menu + breadcrumb + theme toggle (collapsed/mobile) + status refresh + account menu. */
  const menu=el('button',{id:'shell-menu',type:'button','aria-label':'打开导航','aria-expanded':'false','aria-controls':'shell-nav',onclick:()=>setNavigation(!nav.classList.contains('open'))},[icon('menu')]);
  const crumbSep=icon('chevron-right');crumbSep.id='shell-crumb-sep';crumbSep.classList.add('shell-breadcrumb-sep');crumbSep.setAttribute('hidden','');
  const breadcrumb=el('div',{class:'shell-breadcrumb'},[
    el('span',{id:'shell-crumb-parent',class:'shell-breadcrumb-parent',hidden:''}),
    crumbSep,
    el('strong',{id:'shell-page-title'}),
  ]);
  const refreshBtn=el('button',{id:'shell-refresh',type:'button',class:'shell-refresh','aria-label':'刷新状态',title:'刷新运行状态与当前页面',onclick:()=>triggerGlobalRefresh()},[icon('refresh'),el('span',{text:'状态刷新'})]);
  const changePwdBtn=el('button',{type:'button',class:'btn btn-sm',onclick:()=>{
    const account=document.getElementById('shell-account');if(account)account.open=false;
    if(route==='settings'&&gateway?.focusPassword){gateway.focusPassword();return;}
    navigate('#/settings?tab=access&focus=password');
  }},[icon('key'),el('span',{text:'修改管理密码'})]);
  const logoutBtn=el('button',{id:'shell-logout',type:'button',class:'btn btn-sm','aria-label':'退出登录',onclick:async()=>{
    const account=document.getElementById('shell-account');if(account)account.open=false;
    if(!(await allowed('#/logout')))return;
    try{await logoutSession();clearClientRemarksCache();authenticated=false;location.reload();}
    catch{const status=document.getElementById('shell-status');status.hidden=false;status.textContent='退出未确认，请重试以撤销服务器会话。';}
  }},[icon('logout'),el('span',{text:'退出登录'})]);
  const accountCaret=icon('chevron-down');accountCaret.classList.add('shell-account-caret');
  const account=el('details',{id:'shell-account',class:'shell-account'},[
    el('summary',{'aria-label':'账户'},[icon('key'),el('span',{text:'账户'}),accountCaret]),
    el('div',{class:'shell-account-menu'},[changePwdBtn,logoutBtn]),
  ]);
  document.addEventListener('pointerdown',event=>{if(account.open&&!account.contains(event.target))account.open=false;});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&account.open){event.preventDefault();account.open=false;account.querySelector('summary')?.focus();}});

  const topbar=el('header',{class:'shell-bar'},[
    el('div',{class:'shell-bar-left'},[menu,breadcrumb]),
    el('div',{class:'shell-top-actions'},[topbarThemeButton(),refreshBtn,account]),
  ]);
  const sectionTabs=el('nav',{id:'shell-section-tabs',class:'suite-page-tabs',hidden:''});
  const main=el('main',{id:'shell-content'});
  const wrap=el('div',{id:'shell-content-wrap'},[
    el('p',{id:'shell-status',role:'status',hidden:''}),
    el('p',{id:'shell-loading',role:'status',hidden:''}),
    sectionTabs,
    main,
  ]);
  const backdrop=button('',()=>setNavigation(false));backdrop.id='shell-backdrop';backdrop.hidden=true;backdrop.setAttribute('aria-label','关闭导航');
  app.append(backdrop,nav,el('div',{class:'shell-main'},[topbar,wrap]));
  applyTheme();syncSidebar();setNavigation(false,false);updateInstanceCard();show();scheduleRuntime();
}

function login(reauth=false,notice=''){
  if(reauth&&document.getElementById('reauth-panel'))return;
  const password=el('input',{id:'shell-password',class:'input',type:'password',autocomplete:'current-password',required:''});
  const toggle=button('',()=>{
    const reveal=password.type==='password';
    password.type=reveal?'text':'password';
    toggle.setAttribute('aria-label',reveal?'隐藏密码':'显示密码');
    toggle.replaceChildren(icon(reveal?'eye-off':'eye'));
  });
  toggle.className='shell-password-toggle';
  toggle.setAttribute('aria-label','显示密码');
  toggle.append(icon('eye'));
  const status=el('p',{class:'shell-login-status',role:'status','data-tone':'info',text:notice});
  const submit=el('button',{class:'btn btn-brand',type:'submit'},[el('span',{text:'登录'}),icon('arrow-right')]);
  const fields=[
    el('label',{for:'shell-password',text:'管理密码'}),
    el('div',{class:'shell-password-field'},[password,toggle]),
  ];
  let form,dialog=null;
  if(reauth){
    const dismiss=el('button',{type:'button',class:'btn btn-ghost',text:'返回编辑',onclick:()=>{if(dialog?.open)dialog.close();else dialog?.remove();}});
    form=el('form',{class:'shell-login shell-reauth-form'},[
      el('div',{class:'ui-dialog-header'},[
        el('div',{class:'shell-reauth-head'},[
          el('span',{class:'shell-lock'},[icon('lock')]),
          el('h2',{id:'reauth-title',text:'重新登录'}),
        ]),
      ]),
      el('p',{class:'shell-login-hint',text:'验证管理密码后可继续编辑当前草稿。'}),
      ...fields,
      status,
      el('div',{class:'ui-dialog-footer dialog-actions'},[dismiss,submit]),
    ]);
    dialog=el('dialog',{id:'reauth-panel',class:'ui-dialog application-dialog shell-reauth-dialog','aria-labelledby':'reauth-title'},[form]);
  }else{
    form=el('form',{class:'shell-login glass'},[
      el('span',{class:'shell-lock'},[icon('lock')]),
      el('h1',{text:'登录网关管理面板'}),
      el('p',{class:'shell-login-hint',text:'管理代理规则、观测流量与网关服务。'}),
      ...fields,
      submit,
      status,
    ]);
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    submit.disabled=true;
    status.dataset.tone='info';
    status.textContent='正在验证…';
    try{
      await loginSession(password.value);
      password.value='';
      if(!await runtime())throw Error('登录后读取网关状态失败，请重试。');
      authenticated=true;
      if(reauth){
        if(reauthDialog===dialog)reauthDialog=null;
        if(dialog?.open)dialog.close();
        dialog?.remove();
        const banner=document.getElementById('shell-status');if(banner)banner.hidden=true;
        await runtime();
        scheduleRuntime();
        diagnostics?.refresh();overview?.refresh();proxies?.refresh();rules?.refresh();monitor?.refresh();
        gateway?.resumeAfterLogin();
      }else shell();
    }catch(error){
      status.dataset.tone='error';
      status.textContent=error.name==='TimeoutError'?'连接超时，请重试。':error.message;
    }finally{submit.disabled=false;}
  };
  if(reauth){
    reauthDialog=dialog;
    dialog.addEventListener('close',()=>{
      if(reauthDialog!==dialog)return;
      reauthDialog=null;
      dialog.remove();
      expired();
      document.querySelector('#shell-status button')?.focus({preventScroll:true});
    },{once:true});
    document.body.append(dialog);
    dialog.showModal();
    dialog.scrollTop=0;
  }else{
    const brand=el('header',{class:'shell-login-brand'},[
      el('img',{src:brandLogoUrl,width:'34',height:'34',alt:''}),
      el('strong',{},[document.createTextNode('Lovest'),el('b',{text:'GateWay'})]),
    ]);
    const footer=el('footer',{class:'shell-login-footer'},[
      document.createTextNode('忘记密码？请在网关主机终端修改 '),
      el('code',{text:'clash_web_password'}),
      document.createTextNode(' 或通过管理脚本重置。'),
    ]);
    app.replaceChildren(el('main',{class:'shell-login-screen'},[brand,form,footer]));
  }
  password.focus();
}

function finishTraversal(){
  const move=pendingTraversal;
  if(!move.restored||move.accepted===null||move.replaying)return;
  if(move.accepted&&move.delta){move.replaying=true;history.go(move.delta);return;}
  pendingTraversal=null;
  if(move.accepted){history.replaceState({...history.state,ppgwIndex:navigationIndex},'',move.url);show();}
}
function historyChanged(){
  if(!authenticated)return;
  const url=location.href,target=history.state?.ppgwIndex;
  if(pendingTraversal){
    const move=pendingTraversal;
    if(move.replaying&&url===move.url&&target===move.index){pendingTraversal=null;navigationIndex=target;show();return;}
    if(url===stableUrl&&target===navigationIndex){move.restored=true;finishTraversal();return;}
    if(Number.isInteger(target)&&target!==navigationIndex)history.go(navigationIndex-target);
    else{history.replaceState({...history.state,ppgwIndex:navigationIndex},'',stableUrl);move.restored=true;finishTraversal();}
    return;
  }
  if(url===stableUrl)return;
  const targetResolved=resolveHash(new URL(url).hash);
  const decision=route&&targetResolved.leaf!==route?allowed(url):true;
  if(decision===true){
    if(Number.isInteger(target))navigationIndex=target;
    else history.replaceState({...history.state,ppgwIndex:++navigationIndex},'',url);
    show();return;
  }
  const delta=Number.isInteger(target)?target-navigationIndex:0;
  const move={url,index:target,delta,restored:!delta,accepted:null,replaying:false};
  pendingTraversal=move;
  if(delta)history.go(-delta);
  else history.replaceState({...history.state,ppgwIndex:navigationIndex},'',stableUrl);
  Promise.resolve(decision).then(accepted=>{if(pendingTraversal===move){move.accepted=accepted;finishTraversal();}});
}

window.addEventListener('ppgw-route-meta',event=>{
  const {primary,subLabel}=event.detail||{};
  if(primary&&primary===primaryRoute)updateBreadcrumb(primary,subLabel||'');
});
window.addEventListener('ppgw-dirty-change',event=>{
  const {page,dirty}=event.detail||{};
  if(page==='settings'||page==='subscriptions'){dirtyFlags[page]=Boolean(dirty);updateNavBadges();}
});
window.addEventListener('hashchange',()=>{if(!pendingTraversal)historyChanged();});
window.addEventListener('popstate',event=>{event.stopImmediatePropagation();historyChanged();});
window.addEventListener('storage',event=>{if(event.key?.startsWith('ppgw-'))applyTheme();if(event.key==='ppgw-nav-collapsed'||event.key===null)syncSidebar();if(event.key==='PaoPaoGateWay')runtime();});
window.addEventListener('beforeunload',event=>{if(authenticated&&(gateway||diagnostics)&&!allowed(null,'leave')){event.preventDefault();event.returnValue='';}});

if(localStorage.getItem('ppgw-theme')==='custom')localStorage.setItem('ppgw-theme','system');
localStorage.removeItem('ppgw-theme-base');localStorage.removeItem('ppgw-custom-colors');
systemTheme.addEventListener('change',applyTheme);
applyTheme();
try{if(await restoreSession()&&await runtime()){authenticated=true;shell();}else login(false,passwordChangeNotice());}catch{login();}
