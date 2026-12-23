import {modeControl} from './mode-control.js';
import {showDialog} from './dialog.js';
import {showToast} from './feedback.js';
import {icon} from './icons.js';
import {snapshot,isGroup,segment,nodeLabel,delay} from './proxy-model.js';
import {rulesSnapshot,providersSnapshot,rulePage,proxyChain,matchLog,testAddress,geoResult,ruleColumns,columnPreferences,date,ruleType} from './rule-model.js';

const make=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
const button=(text,callback)=>{const node=make('button',text,'btn');node.type='button';node.addEventListener('click',callback);return node;};
const field=(name,input)=>{const node=make('label');node.append(make('span',name),input);return node;};
const groupType=node=>node?.smart?'智能测速':node?.type==='Selector'&&node.failover===true?'手动 · 故障转移':({Selector:'手动选择',URLTest:'测速模式',Fallback:'故障转移',LoadBalance:'负载均衡',Relay:'中继'})[node?.type]||node?.type||'未知';
function timestamp(value){
  if(!value)return null;
  const numeric=typeof value==='number'||(typeof value==='string'&&/^-?\d+$/.test(value));
  const parsed=new Date(numeric?Number(value)*(Number(value)>1e12?1:1000):value);
  return parsed.getTime()>=Date.UTC(1971,0,1)?parsed.getTime():null;
}
export function relativeTime(value,now=Date.now()){
  const ms=timestamp(value);if(ms===null)return '—';
  const diff=Math.max(0,now-ms);
  if(diff<60*1000)return '刚刚';
  if(diff<3600*1000)return Math.floor(diff/60000)+' 分钟前';
  if(diff<24*3600*1000)return Math.floor(diff/3600000)+' 小时前';
  const days=Math.floor(diff/(24*3600*1000));
  return days<=1?'昨天':days+' 天前';
}
function timestampOf(value){const ms=timestamp(value);return ms===null?'':date(value);}

export function mountRules(host,{initialInfo,onUnauthorized=()=>{}}={}){
  const supported=!initialInfo||['yaml','suburl'].includes(initialInfo.mode);
  let rows=[],providers=[],providersLoaded=false,proxies={},mode='',geo=[],loaded=false,rulesCurrent=false,proxiesCurrent=false,disposed=false,paused=false,busy=false,reading=false,resumeRequested=false,query='',pageNumber=1,located=null,testResult=null,drawerPath=[],drawerLimit=120;
  let ruleReadError='';
  let pageSize='auto';try{const saved=sessionStorage.getItem('rules_pageSize');if(['auto','20','50','100','all'].includes(saved))pageSize=saved;}catch{}
  let timer=null,sequence=0,readController=null;const controllers=new Set(),rowViews=new Map(),providerViews=new Map();
  const page=make('section',undefined,'rules-page layout-page');page.id='rules-page';
  const header=make('header',undefined,'rules-head layout-heading'),titles=make('div',undefined,'layout-title'),actions=make('div',undefined,'layout-actions'),title=make('h1','规则'),count=make('span','正在读取…','rules-count'),enabledMeta=make('span','已启用 —','rules-enabled'),hitsMeta=make('span','累计命中 —','rules-hits'),search=make('input');
  search.type='search';search.placeholder='搜索规则、目标或匹配内容';search.setAttribute('aria-label','搜索规则');
  search.addEventListener('input',()=>{query=search.value;if(located!==null)setLocated(null);else{pageNumber=1;renderRows();}renderProviders();});
  const geoVersion=make('small',undefined,'rules-geo-version');
  const geoButton=button('手动更新 GEO 数据',()=>{if(!busy&&!paused){confirmText.textContent='数据库每 24 小时会自动尝试更新。手动下载并重新加载 GEO 数据会引起连接中断，确认立即更新吗？';showDialog(confirmDialog,geoButton);}});
  const modes=modeControl(next=>perform('切换模式',async()=>{await request('/configs',{method:'PATCH',body:{mode:next}});mode=next;})),modeButton=modes.root,refreshButton=button('刷新',()=>refresh());
  refreshButton.prepend(icon('refresh'));
  const meta=make('div',undefined,'rules-meta');meta.append(count,enabledMeta,hitsMeta,geoVersion);
  titles.append(title,meta);header.append(titles,actions);

  const status=make('p',undefined,'rules-status');status.setAttribute('role','status');status.hidden=true;
  const notice=make('p','当前为 GLOBAL 全局模式，规则未生效。','rules-notice');notice.hidden=true;
  const testToggle=button('规则测试',()=>togglePanel('test')),dataToggle=button('数据与 GEO',()=>togglePanel('data'));
  for(const [toggle,id] of [[testToggle,'rule-test-panel'],[dataToggle,'rule-data-panel']]){toggle.classList.add('btn-ghost');toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls',id);}
  actions.append(modeButton,testToggle,dataToggle,refreshButton);

  const testSection=make('section',undefined,'rules-panel rule-test');testSection.id='rule-test-panel';testSection.hidden=true;testSection.setAttribute('aria-label','规则测试');testSection.append(make('h2','规则测试'));
  const testForm=make('form'),testInput=make('input');testInput.type='text';testInput.autocomplete='off';testInput.spellcheck=false;testInput.placeholder='输入网址，例如 https://example.com';testInput.setAttribute('aria-label','规则测试网址');
  const testButton=make('button','测试','btn');testButton.type='submit';testButton.dataset.action='test';testButton.classList.add('btn-brand');const clearInput=button('清空',()=>{testInput.value='';testInput.focus();});testForm.append(testInput,clearInput,testButton);
  const testOutput=make('div',undefined,'rule-test-output');testSection.append(testForm,testOutput);testForm.addEventListener('submit',event=>{event.preventDefault();runTest();});

  const dataSection=make('section',undefined,'rules-panel rule-data-tools');dataSection.id='rule-data-panel';dataSection.hidden=true;dataSection.setAttribute('aria-label','数据与 GEO');dataSection.append(make('h2','数据与 GEO'));
  const geoTools=make('div',undefined,'layout-toolbar rules-geo-tools'),geoFiles=make('span');geoTools.append(geoFiles,geoButton);
  const providerSection=make('section',undefined,'rule-providers'),providerHeading=make('h2','规则订阅'),providerActions=make('div',undefined,'rules-provider-actions'),updateAll=button('全部更新',()=>perform('全部更新',async()=>{for(const provider of providers){if(disposed||paused)break;await request('/providers/rules/'+segment(provider.name),{method:'PUT'});}},true)),providerList=make('div',undefined,'rule-provider-list');updateAll.dataset.action='update-all';providerActions.append(updateAll);providerSection.append(providerHeading,providerActions,providerList);dataSection.append(geoTools,providerSection);
  function togglePanel(which){
    if(which==='test'){const open=testSection.hidden;testSection.hidden=!open;dataSection.hidden=true;}
    else{const open=dataSection.hidden;dataSection.hidden=!open;testSection.hidden=true;}
    testToggle.setAttribute('aria-expanded',String(!testSection.hidden));
    dataToggle.setAttribute('aria-expanded',String(!dataSection.hidden));
  }

  const tableCard=make('section',undefined,'glass monitor-card rules-table-card'),tableWrap=make('div',undefined,'rules-table-wrap');
  tableWrap.tabIndex=0;tableWrap.setAttribute('aria-label','规则列表，可横向滚动');
  const table=make('table'),thead=make('thead'),headRow=make('tr'),tbody=make('tbody');
  const numericColumns=new Set(['index','size','hits','misses']);
  let savedColumns;try{savedColumns=JSON.parse(localStorage.getItem('ppgw-rules-columns'));}catch{}
  const visibleColumns=columnPreferences(savedColumns);
  const hasSavedIndex=savedColumns&&typeof savedColumns==='object'&&(Object.hasOwn(savedColumns,'index')||Object.hasOwn(savedColumns,'9'));
  if(!hasSavedIndex)visibleColumns.index=false;
  const columnsDialog=make('dialog',undefined,'ui-drawer rules-columns-dialog');columnsDialog.setAttribute('aria-labelledby','rules-columns-title');
  const columnsHeader=make('header',undefined,'ui-dialog-header'),columnsTitle=make('h2','列设置');columnsTitle.id='rules-columns-title';
  const columnsClose=button('关闭',()=>columnsDialog.close());columnsClose.classList.add('btn-ghost');
  columnsHeader.append(columnsTitle,columnsClose);
  const columnsBody=make('div',undefined,'ui-dialog-body rules-columns-body');columnsDialog.append(columnsHeader,columnsBody);
  function saveColumns(){try{localStorage.setItem('ppgw-rules-columns',JSON.stringify(visibleColumns));}catch{}}
  function applyColumns(){
    for(const row of [headRow,...tbody.children]){
      if(row.classList.contains('rules-empty'))continue;
      for(const cell of row.children)cell.hidden=!visibleColumns[cell.dataset.column];
    }
  }
  for(const [key,name] of ruleColumns){
    const th=make('th',name,numericColumns.has(key)?'num':'');th.scope='col';th.dataset.column=key;headRow.append(th);
    if(['enabled','type','payload','proxy'].includes(key))continue;
    const control=make('input');control.type='checkbox';control.setAttribute('role','switch');control.className='ui-switch';control.checked=visibleColumns[key];control.setAttribute('aria-label','显示规则列 '+name);
    control.addEventListener('change',()=>{visibleColumns[key]=control.checked;saveColumns();applyColumns();});
    columnsBody.append(field(name,control));
  }
  const columnButton=button('列设置',()=>{if(!columnsDialog.open)showDialog(columnsDialog,columnButton);});columnButton.classList.add('btn-ghost');columnButton.prepend(icon('settings'));
  thead.append(headRow);table.append(thead,tbody);tableWrap.append(table);
  function filterSelect(label){
    const select=make('select');select.setAttribute('aria-label',label);
    select.addEventListener('change',()=>{setLocated(null);});
    return select;
  }
  const typeFilter=filterSelect('规则类型'),targetFilter=filterSelect('目标代理');
  function updateFilter(control,title,values){
    const choices=[...new Set(values.filter(Boolean))].sort(),signature=JSON.stringify(choices);
    if(control.dataset.choices===signature)return;
    const previous=control.value;control.dataset.choices=signature;
    control.replaceChildren(...['',...choices].map(key=>{const option=make('option',key||title);option.value=key;return option;}));
    if(choices.includes(previous))control.value=previous;
  }
  const tableTools=make('div',undefined,'layout-toolbar layout-table-tools');
  tableTools.append(make('h2','规则列表'),search,typeFilter,targetFilter,columnButton);tableCard.append(tableTools);
  const locationBar=make('div',undefined,'layout-toolbar'),locationText=make('span');
  locationBar.hidden=true;locationText.setAttribute('role','status');
  locationBar.append(locationText,button('清除定位',()=>{setLocated(null);search.focus();}));
  const pagination=make('div',undefined,'rules-pagination'),size=make('select');size.setAttribute('aria-label','每页规则数');for(const value of ['auto','20','50','100','all']){const option=make('option',({auto:'自动',all:'全部'})[value]||value);option.value=value;size.append(option);}size.value=pageSize;size.addEventListener('change',()=>{pageSize=size.value;pageNumber=1;try{sessionStorage.setItem('rules_pageSize',pageSize);}catch{}renderRows();});
  const previous=button('上一页',()=>{pageNumber--;renderRows();}),next=button('下一页',()=>{pageNumber++;renderRows();}),pageCount=make('span');pagination.append(field('每页',size),previous,pageCount,next);tableCard.append(locationBar,tableWrap,pagination);

  const confirmDialog=make('dialog',undefined,'ui-dialog rules-confirm');confirmDialog.setAttribute('aria-label','确认更新 GEO 数据');
  const confirmHead=make('div',undefined,'ui-dialog-header'),confirmTitle=make('h2','更新 GEO 数据');confirmTitle.id='rules-confirm-title';confirmHead.append(confirmTitle);confirmDialog.setAttribute('aria-labelledby','rules-confirm-title');
  const confirmText=make('p'),confirmActions=make('div',undefined,'ui-dialog-footer dialog-actions');
  const cancel=button('取消',()=>confirmDialog.close()),confirm=button('确认更新',()=>{if(!confirmDialog.open)return;confirmDialog.close();perform('GEO 更新',async()=>{const result=geoResult(await request('/upgrade/geo',{method:'POST',timeout:120000}));geo=result.files;renderGeo();if(!result.complete)throw Error(result.message);return result.message;},true);});
  cancel.classList.add('btn-ghost');confirm.classList.add('btn-brand');confirm.dataset.action='confirm-geo';confirmActions.append(cancel,confirm);confirmDialog.append(confirmHead,confirmText,confirmActions);

  const drawer=make('dialog',undefined,'ui-dialog rule-group-dialog');drawer.setAttribute('aria-label','目标节点组');
  const drawerHead=make('header',undefined,'ui-dialog-header'),drawerTitle=make('h2'),close=button('关闭',()=>drawer.close());
  const back=button('返回上层',()=>navigateDrawer(drawerPath.slice(0,-1)));back.classList.add('btn-ghost');close.classList.add('btn-ghost');drawerHead.append(drawerTitle,back,close);
  const crumbs=make('nav',undefined,'rule-crumbs');crumbs.setAttribute('aria-label','节点组路径');
  const drawerBody=make('div',undefined,'ui-dialog-body rule-group-body');
  const drawerSearch=make('input');drawerSearch.type='search';drawerSearch.placeholder='搜索组内节点';drawerSearch.setAttribute('aria-label',drawerSearch.placeholder);
  drawerSearch.addEventListener('input',()=>{drawerLimit=120;renderDrawer();});
  const drawerHint=make('p',undefined,'rule-group-hint'),drawerList=make('div',undefined,'rule-group-list'),more=button('显示更多',()=>{drawerLimit+=120;renderDrawer();});
  drawerBody.append(crumbs,drawerSearch,drawerHint,drawerList,more);drawer.append(drawerHead,drawerBody);drawer.addEventListener('close',()=>{drawerPath=[];});
  const feedback=make('div',undefined,'layout-feedback');feedback.append(status,notice);
  page.append(header,feedback,testSection,dataSection,tableCard,confirmDialog,drawer,columnsDialog);host.replaceChildren(page);

  function message(text,readError=false){if(disposed)return;status.textContent=text;status.hidden=!text;status.dataset.readError=String(readError);}
  function actionState(){
    for(const control of page.querySelectorAll('[data-action]'))control.disabled=busy||reading||paused||!loaded||control.dataset.unavailable==='true';
    modes.update(mode,busy||reading||paused||!loaded||!['global','rule','direct'].includes(mode));updateAll.disabled||=!providers.length;refreshButton.disabled=busy||reading;
    for(const view of rowViews.values())view.toggle.disabled=busy||paused||reading||!rulesCurrent||mode!=='rule'||!view.row.canToggle;
  }
  async function request(url,{method='GET',body,signal,timeout=15000}={}){
    if(disposed)throw new DOMException('页面已离开。','AbortError');
    const active=new AbortController();controllers.add(active);const abort=()=>active.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();const deadline=setTimeout(abort,timeout);
    try{const response=await fetch(url,{method,headers:{...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),cache:'no-store',signal:active.signal});
      if(response.status===401){paused=true;if(!disposed)onUnauthorized();const error=Error('登录已失效，请重新登录后读取最新状态。');error.unauthorized=true;throw error;}
      if(!response.ok)throw Error(response.status===429?'当前已有测试正在运行，请稍后手动重试。':'请求失败（HTTP '+response.status+'）。');
      if(response.status===204)return null;const text=await response.text();return text?JSON.parse(text):null;
    }finally{clearTimeout(deadline);signal?.removeEventListener('abort',abort);controllers.delete(active);}
  }
  function schedule(){clearTimeout(timer);if(!disposed&&!paused&&!document.hidden)timer=setTimeout(()=>refresh(false),15000);}
  async function refresh(explicit=true){
    if(disposed||document.hidden||!supported)return;if(busy){if(explicit)resumeRequested=true;return;}if(!explicit&&(paused||reading))return;
    clearTimeout(timer);paused=false;readController?.abort();const current=++sequence,active=new AbortController();readController=active;reading=true;
    if(!loaded){ruleReadError='';renderRows();}else actionState();
    try{const [rulesResult,providerResult,configResult,proxyResult,geoState]=await Promise.allSettled([
      request('/rules',{signal:active.signal}),request('/providers/rules',{signal:active.signal}),request('/configs',{signal:active.signal}),request('/sniffbox/proxies?fresh=1',{signal:active.signal}),request('/sniffbox/geo',{signal:active.signal})]);
      if(disposed||current!==sequence)return;
      const errors=[];
      rulesCurrent=false;
      try{
        if(rulesResult.status==='rejected')throw rulesResult.reason;
        rows=rulesSnapshot(rulesResult.value);loaded=true;rulesCurrent=true;
      }catch(error){if(!loaded)ruleReadError=error.message;errors.push('规则：'+error.message);}
      if(providerResult.status==='fulfilled'){try{providers=providersSnapshot(providerResult.value);providersLoaded=true;}catch(error){errors.push(error.message);}}else errors.push('规则订阅：'+providerResult.reason.message);
      if(configResult.status==='fulfilled'&&typeof configResult.value?.mode==='string')mode=configResult.value.mode.toLowerCase();else{mode='';errors.push('运行模式未确认。');}
      proxiesCurrent=false;if(proxyResult.status==='fulfilled'&&proxyResult.value?.proxies&&typeof proxyResult.value.proxies==='object'){proxies=snapshot(proxyResult.value).proxies;proxiesCurrent=true;}else errors.push('目标节点状态未确认。');
      if(geoState.status==='fulfilled'&&Array.isArray(geoState.value?.files))geo=geoState.value.files;else errors.push('GEO 状态未确认。');
      render();if(errors.length)message(errors.join(' '),true);else if(explicit||status.dataset.readError==='true')message('');
    }catch(error){if(!disposed&&current===sequence)message(error.name==='AbortError'?'状态读取超时，请稍后重试。':error.message,true);}
    finally{if(!disposed&&current===sequence){reading=false;actionState();schedule();}}
  }
  async function perform(description,work,reloadOrOptions=false){
    const options=typeof reloadOrOptions==='object'&&reloadOrOptions!==null?reloadOrOptions:{reload:reloadOrOptions===true};
    if(disposed||busy||paused||!loaded)return;
    busy=true;sequence++;readController?.abort();reading=false;clearTimeout(timer);actionState();
    if(!options.toast)message(description+'中…');
    try{
      const detail=await work();if(disposed)return;
      const text=description+'完成。'+(typeof detail==='string'?' '+detail:'');
      if(options.toast)showToast(text,{tone:'success'});else message(text);
    }catch(error){
      if(disposed)return;
      const text=description+'未完成：'+(error.name==='AbortError'?'响应未确认，请刷新状态后再决定是否重试。':error.message);
      if(options.toast)showToast(text,{tone:'error'});else message(text);
    }finally{busy=false;if(!disposed){render();if(resumeRequested){resumeRequested=false;refresh();}else if(options.reload)refresh(false);else schedule();}}
  }
  function renderGeo(){geoFiles.textContent=geo.map(file=>[file?.name,file?.version].filter(Boolean).join(' ')).filter(Boolean).join(' · ');const version=geo.find(file=>typeof file?.version==='string'&&file.version)?.version;geoVersion.textContent=version?'GEO '+version.slice(0,10):'';}
  function createRow(row){
    const tr=make('tr'),cells={};
    for(const [key] of ruleColumns){const cell=make('td',undefined,numericColumns.has(key)?'num':'');cell.dataset.column=key;cells[key]=cell;tr.append(cell);}
    const toggle=make('input');toggle.type='checkbox';toggle.setAttribute('role','switch');toggle.className='ui-switch';toggle.setAttribute('aria-label','启用规则 '+row.index);cells.enabled.append(toggle);
    const target=button('',()=>{if(isGroup(proxies[view.row.proxy]))openGroup(view.row.proxy);});target.className='rule-target';
    const chain=make('span',undefined,'rule-chain'),badge=make('span',undefined,'rule-type');cells.proxy.append(target,chain);cells.type.append(badge);
    const view={tr,cells,toggle,target,chain,badge,row};
    toggle.addEventListener('change',()=>{
      const current=view.row,disabled=!toggle.checked;
      toggle.checked=current.extra.disabled!==true;
      if(!current.canToggle||busy||paused||reading||!rulesCurrent||!mode||mode!=='rule')return;
      perform(disabled?'临时停用规则':'临时启用规则',async()=>{await request('/rules/disable',{method:'PATCH',body:{[String(current.index)]:disabled}});if(disposed)return;current.extra.disabled=disabled;return '下次配置重载后恢复。';},{toast:true});
    });
    return view;
  }
  function renderRows(){
    const selection=rulePage(rows,{query,type:typeFilter.value,target:targetFilter.value,located,page:pageNumber,pageSize}),matched=matchLog(testResult?.logs,rows,proxies)?.row;pageNumber=selection.page;const keep=new Set(),optimized=optimize();
    count.textContent=loaded?rows.length+' 条规则':ruleReadError?'读取失败':'正在读取…';
    enabledMeta.textContent='已启用 '+(loaded?rows.filter(row=>row.extra.disabled!==true).length:'—');
    const hits=rows.map(row=>row.extra.hitCount).filter(Number.isFinite);
    hitsMeta.textContent='累计命中 '+(hits.length?hits.reduce((sum,n)=>sum+n,0).toLocaleString():'—');
    locationBar.hidden=located===null;locationText.textContent=located===null?'':'当前仅显示定位规则 #'+located;
    for(const [position,row]of selection.rows.entries()){
      const key=String(row.position);keep.add(key);let view=rowViews.get(key);if(!view){view=createRow(row);rowViews.set(key,view);}view.row=row;view.tr.dataset.index=String(row.index);view.toggle.setAttribute('aria-label','启用规则 '+row.index);view.toggle.checked=row.extra.disabled!==true;view.toggle.hidden=!row.canToggle;view.tr.classList.toggle('off',row.extra.disabled===true);view.tr.classList.toggle('matched',matched===row);
      view.target.textContent=row.proxy||'—';view.target.dataset.kind=row.proxy;view.target.setAttribute('aria-label',row.proxy||'—');view.target.title=row.proxy;view.target.disabled=!proxiesCurrent||!isGroup(proxies[row.proxy]);const chain=proxyChain(proxies,row.proxy),end=chain.at(-1),label=end?nodeLabel(end,optimized):null;view.chain.textContent=label?'→ '+[label.flag,label.display].filter(Boolean).join(' '):'';view.chain.title=chain.join(' → ');
      const kind=ruleType(row.type),catchAll=kind==='MATCH'&&!row.payload;
      view.badge.textContent=row.type||'—';view.badge.dataset.family=kind.startsWith('DOMAIN')?'domain':['GEOIP','GEOSITE'].includes(kind)?'geo':kind==='RULESET'?'set':'other';
      view.cells.payload.classList.toggle('catch-all',catchAll);
      const values={index:row.index,payload:row.payload||(catchAll?'全部剩余流量':'—'),size:typeof row.size==='number'&&row.size>=0?row.size:null,
        hits:row.extra.hitCount,misses:row.extra.missCount};
      for(const [key,value] of Object.entries(values))view.cells[key].textContent=typeof value==='string'||typeof value==='number'?value:'—';
      const hitRaw=row.extra.hitAt,missRaw=row.extra.missAt;
      view.cells.hitAt.textContent=relativeTime(hitRaw);view.cells.hitAt.title=timestampOf(hitRaw);
      view.cells.missAt.textContent=relativeTime(missRaw);view.cells.missAt.title=timestampOf(missRaw);
      if(tbody.children[position]!==view.tr)tbody.insertBefore(view.tr,tbody.children[position]||null);
    }
    for(const [key,view]of rowViews)if(!keep.has(key)){view.tr.remove();rowViews.delete(key);}
    let empty=tbody.querySelector('.rules-empty');
    if(!selection.rows.length){
      if(!empty){empty=make('tr',undefined,'rules-empty');const cell=make('td');cell.colSpan=ruleColumns.length;empty.append(cell);tbody.append(empty);}
      const cell=empty.firstChild;
      if(!loaded&&ruleReadError){
        cell.replaceChildren(make('span','读取规则失败。'+ruleReadError),' ',button('重试',()=>{tableWrap.focus();refresh();}));
      }else{
        cell.textContent=!loaded?'正在读取规则…':!rows.length?'当前配置没有规则。':'没有匹配的规则。';
        if(loaded&&!rows.length){const link=make('a','前往订阅与策略');link.href='#/subscriptions';cell.append(' ',link);}
      }
    }else empty?.remove();
    pageCount.textContent=selection.page+' / '+selection.pages+' · '+selection.total+' 条';previous.disabled=selection.page<=1;next.disabled=selection.page>=selection.pages;tableCard.classList.toggle('global',mode!=='rule');applyColumns();actionState();
  }
  function renderProviders(){
    providerSection.hidden=!providers.length;providerHeading.textContent='规则订阅（'+providers.length+'）';const term=query.trim().toLocaleLowerCase(),visible=providers.filter(provider=>!term||provider.name.toLocaleLowerCase().includes(term)),keep=new Set();
    for(const provider of visible){keep.add(provider.name);let view=providerViews.get(provider.name);if(!view){const card=make('article',undefined,'rule-provider'),name=make('strong',provider.name),details=make('span'),updated=make('small'),update=button('更新',()=>perform('规则订阅更新',async()=>{await request('/providers/rules/'+segment(provider.name),{method:'PUT'});},true));update.dataset.action='provider-update';update.classList.add('btn-ghost');card.dataset.provider=provider.name;card.append(name,details,updated,update);providerList.append(card);view={card,details,updated};providerViews.set(provider.name,view);}view.details.textContent=[provider.vehicleType,provider.behavior,typeof provider.ruleCount==='number'?provider.ruleCount+' 条':'数量未知'].filter(Boolean).join(' / ');view.updated.textContent='更新于 '+date(provider.updatedAt);}
    for(const [name,view]of providerViews)if(!keep.has(name)){view.card.remove();providerViews.delete(name);}
  }
  function optimize(){try{return JSON.parse(localStorage.getItem('ppgw-proxy-settings')||'{}').optimize!==false;}catch{return true;}}
  function navigateDrawer(path){drawerPath=path;drawerSearch.value='';drawerLimit=120;renderDrawer();}
  function openGroup(name){navigateDrawer([name]);if(!drawer.open)showDialog(drawer);}
  function renderDrawer(){
    const name=drawerPath.at(-1),group=proxies[name];if(!name||!isGroup(group)){if(drawer.open)drawer.close();return;}
    const optimized=optimize();
    const manual=group.type==='Selector'&&!group.smart;
    const hint=manual?(group.failover===true?'支持点击手动切换；当前节点健康检查失败时会自动故障转移。':'点击节点即可切换。'):'由核心自动选择；锁定操作请使用代理页。';
    drawerTitle.textContent=name;back.hidden=drawerPath.length<=1;drawerHint.textContent=groupType(group)+' · '+group.all.length+' 个节点。'+hint;drawerList.replaceChildren();
    crumbs.replaceChildren();drawerPath.forEach((key,index)=>{if(index)crumbs.append(' › ');crumbs.append(index===drawerPath.length-1?make('span',key):button(key,()=>navigateDrawer(drawerPath.slice(0,index+1))));});
    const term=drawerSearch.value.trim().toLocaleLowerCase(),matches=group.all.filter(key=>key.toLocaleLowerCase().includes(term));
    if(!matches.length)drawerList.append(make('p','没有匹配的节点。'));
    for(const member of matches.slice(0,drawerLimit)){
      const child=proxies[member],selected=group.now===member,row=make('div',undefined,'rule-group-row'),info=nodeLabel(member,optimized);
      const choose=button([info.flag,info.display].filter(Boolean).join(' '),()=>perform('切换目标节点',async()=>{const live=proxies[name];if(!proxiesCurrent||!isGroup(live)||live.type!=='Selector'||live.smart||!live.all.includes(member)||live.now===member)return;await request('/proxies/'+segment(name),{method:'PUT',body:{name:member}});if(!disposed)live.now=member;},{toast:true}));
      choose.classList.add('rule-group-choose');choose.dataset.action='group-select';choose.dataset.unavailable=String(!proxiesCurrent||group.type!=='Selector'||group.smart===true||group.now===member);choose.setAttribute('aria-pressed',String(selected));choose.title=member;row.dataset.node=member;
      const check=make('span',selected?'✓':'','rule-group-check');check.setAttribute('aria-hidden','true');
      const latency=delay({proxies},member,name);row.classList.toggle('selected',selected);
      const speed=make('span',latency===null?'—':latency===0?'超时':latency+' ms','rule-speed');speed.dataset.state=latency===null?'unknown':latency===0?'offline':'online';
      row.append(check,choose,make('span',isGroup(child)?groupType(child):child?.type||'未知','rule-protocol'),speed);
      if(isGroup(child)){const drill=button('查看子组',()=>{if(drawerPath.includes(member)){message('节点组存在循环引用，已停止继续展开。');return;}navigateDrawer([...drawerPath,member]);});drill.classList.add('btn-ghost','rule-group-drill');drill.setAttribute('aria-label','查看子组 '+member);row.append(drill);}drawerList.append(row);
    }
    more.hidden=drawerLimit>=matches.length;more.textContent='显示更多（剩余 '+Math.max(0,matches.length-drawerLimit)+' 个）';actionState();
  }
  function setLocated(index){
    located=index;pageNumber=1;renderTest();renderRows();
  }
  async function runTest(){
    if(busy||paused||!loaded)return;let url;try{url=testAddress(testInput.value);}catch(error){message(error.message);return;}
    testResult=null;located=null;renderTest();await perform('规则测试',async()=>{const result=await request('/sniffbox/ruletest',{method:'POST',body:{url},timeout:30000});if(disposed)return;if(result?.ok!==true)throw Error(typeof result?.error==='string'?result.error:'测试结果未确认。');testResult={url:typeof result.url==='string'?result.url:url,probe:result.probe,logs:Array.isArray(result.logs)?result.logs:[],logsError:typeof result.logsError==='string'?result.logsError:''};renderTest();});
  }
  function renderTest(){
    testOutput.replaceChildren();if(!testResult)return;const {probe,logs}=testResult;
    testOutput.append(make('p','测试网址：'+testResult.url,'rule-decision-url'));
    const probeText=probe&&typeof probe==='object'?(typeof probe.status==='number'?'HTTP '+probe.status:typeof probe.error==='string'?probe.error:'结果未确认')+(typeof probe.ms==='number'?' · '+probe.ms+' ms':''):'结果未确认';
    const decision=make('div',undefined,'rule-decision rule-test-match'),flow=make('div',undefined,'rule-decision-flow');
    flow.append(make('span',probeText,'rule-decision-probe'));
    const match=matchLog(logs,rows,proxies);
    if(match){
      flow.append(make('span','→','rule-decision-arrow'));
      const ruleText=match.type?match.type+(match.payload?'('+match.payload+')':''):match.none?'未匹配规则':'日志使用目标';
      flow.append(make('span',ruleText,'rule-decision-rule'));
      flow.append(make('span','→','rule-decision-arrow'));
      const target=button(match.root,()=>{if(proxiesCurrent&&isGroup(proxies[match.root]))openGroup(match.root);});
      target.className='rule-decision-target';target.disabled=!proxiesCurrent||!isGroup(proxies[match.root]);flow.append(target);
      const chain=match.node?[match.node]:proxyChain(proxies,match.root);
      flow.append(make('span','→','rule-decision-arrow'));
      flow.append(make('span',chain.length?chain.join(' → '):'—','rule-decision-node'));
      decision.dataset.tone=match.none?'warn':'good';
    }else{
      flow.append(make('span','→','rule-decision-arrow'));
      flow.append(make('span','未取得可识别的匹配日志，不能据此确定命中规则。','rule-decision-rule'));
      decision.dataset.tone='neutral';
    }
    decision.append(flow);
    if(match?.row){
      const locate=button(located===null?'定位到第 #'+match.row.index+' 行':'取消定位',()=>setLocated(located===null?match.row.index:null));
      locate.className=located===null?'btn btn-ghost rule-decision-locate':'btn rule-decision-locate';
      const actions=make('div',undefined,'rule-decision-actions');actions.append(locate);decision.append(actions);
    }
    testOutput.append(decision);
    const details=make('details'),heading=make('summary','原始日志（'+logs.length+'）'),log=make('pre');log.textContent=logs.slice(0,2000).map(item=>(typeof item?.type==='string'?'['+item.type+'] ':'')+(typeof item?.payload==='string'?item.payload:'')).join('\n')||testResult.logsError||'暂无日志。';details.append(heading,log);testOutput.append(details);
  }
  function render(){if(disposed)return;notice.hidden=mode==='rule'||!mode;notice.textContent=mode==='direct'?'当前为直连模式，规则未生效。':'当前为 GLOBAL 全局模式，规则未生效。';
    updateFilter(typeFilter,'全部类型',rows.map(row=>row.type));updateFilter(targetFilter,'全部目标',rows.map(row=>row.proxy));
    renderGeo();renderRows();renderProviders();if(drawer.open)renderDrawer();actionState();}
  const visibility=()=>{if(document.hidden){clearTimeout(timer);sequence++;readController?.abort();reading=false;}else if(!disposed&&!paused)refresh(false);},focus=()=>{if(!disposed&&!paused&&!busy)refresh(false);};document.addEventListener('visibilitychange',visibility);window.addEventListener('focus',focus);
  if(!supported){message('当前出站模式不使用 Mihomo 规则，请在网关设置中选择配置来源。');count.textContent='当前模式无规则';enabledMeta.hidden=hitsMeta.hidden=true;tableCard.hidden=actions.hidden=true;}else if(!document.hidden)refresh();
  return {refresh,dispose(){disposed=true;sequence++;clearTimeout(timer);for(const controller of controllers)controller.abort();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('focus',focus);for(const dialog of [confirmDialog,drawer,columnsDialog])if(dialog.open)dialog.close();host.replaceChildren();}};
}
