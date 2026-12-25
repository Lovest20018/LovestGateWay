import {modeControl} from './mode-control.js';
import {confirmAction,showDialog} from './dialog.js';
import {icon} from './icons.js';
import {groupIcon,iconView} from './routing-icons.js';
import {formatBytes} from './format.js';
import {createProgressTask,showToast} from './feedback.js';
import {snapshot,preferences,groups,classifyGroups,groupOpen,jumpGroups,resolvedNode,curveSamples,isGroup,automatic,lockable,rejected,segment,sorts,delay,state,nodeLabel,members,testUrl,testPath,testTarget,groupTestPlan,testPlan,usage,informationNode,customHiddenNode} from './proxy-model.js';

const make=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
const setText=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
const button=(label,callback)=>{const node=make('button',label,'btn');node.type='button';node.addEventListener('click',callback);return node;};
const label=(text,input)=>{const node=make('label');node.append(make('span',text),input);return node;};
const typeLabel=node=>node?.smart?'智能测速':node?.type==='Selector'&&node.failover===true?'手动 · 故障转移':({Selector:'手动选择',URLTest:'测速模式',Fallback:'故障转移',LoadBalance:'负载均衡',Relay:'中继',Direct:'直连',Reject:'拒绝',RejectDrop:'丢弃'})[node?.type]||node?.type||'未知';
const filters=new Map();
const filterFor=name=>{if(!filters.has(name))filters.set(name,{query:'',region:'',status:'',url:''});return filters.get(name);};
const time=value=>{const date=new Date(typeof value==='number'?value*1000:value);return Number.isFinite(date.getTime())?date.toLocaleString('zh-CN'):'—';};
const latencyText=value=>value===null?'—':value===0?'超时':value+' ms';

export function mountProxies(host,{initialInfo,onUnauthorized=()=>{}}={}){
  let prefs;try{prefs=preferences(JSON.parse(localStorage.getItem('ppgw-proxy-settings')||'{}'));}catch{prefs=preferences({});}
  const save=()=>{try{localStorage.setItem('ppgw-proxy-settings',JSON.stringify(prefs));}catch{}};
  let data=snapshot({}),disposed=false,paused=false,busy=false,reading=false,resumeRequested=false,timer=null,readController=null,sequence=0,etag='',detailsVersion=0,detailName='',detailGroup='',loaded=false;
  let globalRun=null,dialogRun=null;
  const groupRuns=new Map(),nodeTests=new Map();
  const controllers=new Set(),views=new Map(),providerViews=new Map(),labels=new Map();let usageSignature='';
  const batchSize=32;
  let tiers=classifyGroups(data),searchTerm='',jumpSignature='',jumpTarget='';
  let savedIcons=new Map(),iconRequest=0;
  const iconIds=new Map();
  function iconId(name){
    if(!iconIds.has(name)){
      const role=tiers.nodeGroups.includes(name)?'node':'policy';
      iconIds.set(name,groupIcon({name,'x-lovest-icon':savedIcons.get(name)},role));
    }
    return iconIds.get(name);
  }
  function paintIcon(container,id){
    if(container.dataset.iconId===id)return;
    container.dataset.iconId=id;
    container.querySelector('.routing-icon')?.remove();
    if(!id)return;
    const badge=iconView((tag,attrs)=>{
      const el=document.createElement(tag);
      for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);
      return el;
    },id);
    if(badge.textContent){
      badge.dataset.glyph=badge.textContent;
      badge.textContent='';
    }
    container.prepend(badge);
  }
  async function loadIcons(){
    const version=++iconRequest;
    try{
      const result=await request('/sniffbox/subscription/status');
      if(disposed||version!==iconRequest)return;
      savedIcons=new Map(Object.entries(result.value?.group_icons||{}));
      iconIds.clear();
      if(loaded)render();
    }catch{/* The running proxy list remains usable when subscription status is unavailable. */}
  }
  const labelFor=(name,optimize=true)=>{if(!optimize)return nodeLabel(name,false);if(!labels.has(name))labels.set(name,nodeLabel(name));return labels.get(name);};
  const isSpinning=name=>{for(const entry of nodeTests.values())if(entry.name===name)return true;return false;};
  function abortAllTests(){
    globalRun?.controller.abort();
    for(const run of groupRuns.values())run.controller.abort();
    for(const run of nodeTests.values())run.controller.abort();
    dialogRun?.controller.abort();
  }
  const page=make('section',undefined,'proxies-page layout-page');page.id='proxies-page';
  const heading=make('header',undefined,'proxies-head layout-heading'),title=make('h1','代理'),summary=make('span','正在读取…','proxies-summary'),titles=make('div',undefined,'layout-title'),actions=make('div',undefined,'layout-actions');
  const modes=modeControl(next=>perform('切换模式',async()=>{await request('/configs',{method:'PATCH',body:{mode:next}});data.mode=next;if(next==='global')prefs.gcollapse.GLOBAL=false;save();})),modeButton=modes.root;
  const refreshButton=button('刷新',()=>refresh());
  const settingsButton=button('页面设置',()=>openSettings());
  refreshButton.prepend(icon('refresh'));settingsButton.prepend(icon('settings'));settingsButton.setAttribute('aria-expanded','false');settingsButton.setAttribute('aria-controls','proxy-preferences');
  titles.append(title,summary);actions.append(modeButton,refreshButton,settingsButton);heading.append(titles,actions);
  const status=make('p',undefined,'proxies-status');status.setAttribute('role','status');status.hidden=true;
  const modeNotice=make('p',undefined,'proxies-notice');modeNotice.hidden=true;
  const infoBar=make('div',undefined,'proxy-info-bar');infoBar.hidden=true;infoBar.setAttribute('aria-label','节点隐藏提示');

  // Page settings now live in a shared right-side drawer.
  const settingsDialog=make('dialog',undefined,'ui-drawer proxy-settings-dialog');
  settingsDialog.id='proxy-preferences';settingsDialog.setAttribute('aria-labelledby','proxy-settings-title');
  const settingsHeader=make('header',undefined,'ui-dialog-header'),settingsTitle=make('h2','页面设置');settingsTitle.id='proxy-settings-title';
  const settingsClose=button('关闭',()=>settingsDialog.close());settingsClose.classList.add('btn-ghost');
  settingsHeader.append(settingsTitle,settingsClose);
  const settingsBody=make('div',undefined,'ui-dialog-body proxy-settings-body');
  settingsBody.append(make('p','以下显示偏好适用于全部节点组；各组可在筛选栏单独覆盖排序、筛选与手动组测速地址。','proxy-preferences-hint'));
  const input=make('input');input.type='url';input.placeholder='留空使用网关默认 test_node_url';input.value=prefs.testUrl;
  const urlNote=make('p',undefined,'proxy-setting-note');urlNote.hidden=true;
  input.addEventListener('input',()=>{prefs.testUrl=input.value;save();updateUrls();syncSettingsUI();});
  settingsBody.append(label('测速 URL',input),urlNote);
  const globalSort=make('select');for(const [value,text]of sorts.filter(([key])=>key!=='scoreAsc')){const option=make('option',text);option.value=value;globalSort.append(option);}globalSort.value=prefs.sort;globalSort.addEventListener('change',()=>{prefs.sort=globalSort.value;save();render();});
  const sortNote=make('div',undefined,'proxy-setting-note proxy-sort-override');sortNote.hidden=true;
  const sortNoteText=make('span'),resetSort=button('恢复跟随',()=>{
    prefs.gsort=Object.create(null);
    for(const view of views.values())view.order.value='';
    save();render();showToast('已重置各组单独排序，全部跟随全局排序。',{tone:'success'});
  });
  resetSort.classList.add('btn-ghost','proxy-note-action');sortNote.append(sortNoteText,resetSort);
  settingsBody.append(label('组内排序',globalSort),sortNote);
  const prefControls=new Map();
  for(const [key,text]of [['optimize','优化节点名标签显示'],['hideUnavail','隐藏不可用代理'],['hideInfoNodes','隐藏疑似订阅说明节点（仅影响展示）'],['autoClose','切换后关闭旧连接'],['showUdp','显示 UDP 标记'],['accordion','单组展开（手风琴）']]){
    const check=make('input');check.type='checkbox';check.setAttribute('role','switch');check.className='ui-switch';check.checked=prefs[key];check.dataset.preference=key;
    prefControls.set(key,check);
    check.addEventListener('change',()=>{
      prefs[key]=check.checked;
      if(key==='accordion')applyAccordion();
      save();render();
    });
    settingsBody.append(label(text,check));
  }
  const curve=make('input');curve.type='range';curve.min='0';curve.max='100';curve.value=String(100-prefs.curve);
  const curveValue=make('span',undefined,'proxy-setting-value'),curveLabel=make('label',undefined,'proxy-range-field'),curveHead=make('span',undefined,'proxy-setting-row');
  curveHead.append(make('span','延迟曲线背景'),curveValue);curveLabel.append(curveHead,curve);
  curve.addEventListener('input',()=>{prefs.curve=100-Number(curve.value);save();render();});
  settingsBody.append(curveLabel);
  function syncSettingsUI(){
    for(const [key,control]of prefControls)control.checked=Boolean(prefs[key]);
    globalSort.value=prefs.sort;
    const intensity=Math.max(0,Math.min(100,Math.round(100-prefs.curve)));
    curve.value=String(intensity);curveValue.textContent=intensity===0?'0%（已关闭）':intensity+'%';
    const overridden=Object.entries(prefs.gsort).filter(([name,val])=>Boolean(val)&&isGroup(data.proxies[name])).length;
    sortNote.hidden=!overridden;
    if(overridden)sortNoteText.textContent='有 '+overridden+' 个组设置了单独排序，将优先于此项。';
    let urlError='';
    if(prefs.testUrl.trim()){try{testUrl(data,'',prefs);}catch(error){urlError=error.message;}}
    input.setAttribute('aria-invalid',String(Boolean(urlError)));
    if(urlError){urlNote.textContent=urlError;urlNote.dataset.tone='error';urlNote.hidden=false;}
    else{
      const fixedAuto=Object.values(data.proxies).filter(node=>isGroup(node)&&automatic(node)&&node.testUrl).length;
      if(fixedAuto>0){urlNote.textContent='适用于手动选择组与代理集合；当前有 '+fixedAuto+' 个自动/智能测速组固定使用配置自带测速地址。';delete urlNote.dataset.tone;urlNote.hidden=false;}
      else{urlNote.textContent='';delete urlNote.dataset.tone;urlNote.hidden=true;}
    }
  }
  syncSettingsUI();
  const hiddenSettings=make('section',undefined,'proxy-hidden-settings'),hiddenHeading=make('h2','自定义隐藏'),hiddenHelp=make('p','可按完整节点名或关键词添加；关键词不区分大小写，按普通文字匹配。仅在当前浏览器生效，不修改配置、当前选择或测速范围，节点组仍会显示。');
  const hiddenForm=make('form',undefined,'proxy-hidden-form');hiddenForm.setAttribute('aria-label','添加隐藏规则');
  const hiddenType=make('select');hiddenType.setAttribute('aria-label','匹配方式');for(const [value,text]of [['hiddenKeywords','名称包含关键词'],['hiddenNames','完整名称匹配']]){const option=make('option',text);option.value=value;hiddenType.append(option);}
  const hiddenInput=make('input');hiddenInput.type='text';hiddenInput.placeholder='例如：Traffic Reset';hiddenInput.autocomplete='off';hiddenInput.setAttribute('aria-label','隐藏内容');
  const addHidden=button('添加',()=>{});addHidden.type='submit';hiddenForm.append(label('匹配方式',hiddenType),label('隐藏内容',hiddenInput),addHidden);
  hiddenForm.addEventListener('submit',event=>{event.preventDefault();if(!hiddenInput.value.trim()){hiddenInput.focus();return;}addHiddenRule(hiddenType.value,hiddenInput.value);hiddenInput.value='';hiddenInput.focus();});
  const hiddenList=make('ul',undefined,'proxy-hidden-list'),clearHidden=button('清空自定义隐藏',()=>{prefs.hiddenNames=[];prefs.hiddenKeywords=[];save();renderHiddenRules();render();showToast('已清空自定义隐藏规则。',{tone:'success'});});
  hiddenSettings.append(hiddenHeading,hiddenHelp,hiddenForm,hiddenList,clearHidden);settingsBody.append(hiddenSettings);renderHiddenRules();
  settingsDialog.append(settingsHeader,settingsBody);
  settingsDialog.addEventListener('close',()=>settingsButton.setAttribute('aria-expanded','false'));
  function openSettings(){
    if(disposed||settingsDialog.open)return;
    syncSettingsUI();
    settingsButton.setAttribute('aria-expanded','true');
    showDialog(settingsDialog,settingsButton);
  }

  // Compact single-line control bar: segmented view / search / test-all / more menu.
  const controls=make('div',undefined,'proxy-controls');
  const tabs=make('nav',undefined,'page-tabs proxy-tabs'),tabButtons=new Map();
  tabs.setAttribute('aria-label','节点组视图');
  for(const [key,title] of [['tiered','分层视图'],['policy','策略组'],['nodes','节点组'],['original','原始顺序']]){
    const tab=button(title,()=>{prefs.viewMode=key;applyAccordion();save();render();});tabs.append(tab);tabButtons.set(key,tab);
  }
  const globalSearch=make('input');globalSearch.type='search';globalSearch.placeholder='搜索全部组和节点';globalSearch.setAttribute('aria-label',globalSearch.placeholder);
  globalSearch.addEventListener('input',()=>{searchTerm=globalSearch.value.trim().toLocaleLowerCase();render();});
  function bulk(open){
    globalSearch.value='';searchTerm='';
    for(const name of groups(data))prefs.gcollapse[name]=!open;
    save();render();
  }
  const testAll=button('全部测速',()=>{
    if(globalRun){globalRun.controller.abort();return;}
    let plans;try{plans=testPlan(data,prefs);}catch(error){showToast(error.message,{tone:'error'});return;}
    if(!plans.length){showToast('当前筛选下没有可测速节点。',{tone:'info'});return;}
    startGlobalTest(plans,'全部测速');
  });
  testAll.classList.add('btn-brand','proxy-test-all');testAll.dataset.action='test-all';
  const more=make('details',undefined,'proxy-more');
  const moreToggle=make('summary','···','btn btn-ghost proxy-more-toggle');moreToggle.setAttribute('aria-label','更多操作');moreToggle.title='更多操作';
  const moreMenu=make('div',undefined,'proxy-more-menu');moreMenu.setAttribute('role','menu');
  const closeMore=(restoreFocus=false)=>{if(!more.open)return;more.open=false;if(restoreFocus)moreToggle.focus({preventScroll:true});};
  const outsidePointer=event=>{if(more.open&&!more.contains(event.target))closeMore();};
  const outsideFocus=event=>{if(more.open&&!more.contains(event.relatedTarget))closeMore();};
  const escapeMore=event=>{if(event.key==='Escape'&&more.open){event.preventDefault();closeMore(true);}};
  document.addEventListener('pointerdown',outsidePointer);
  document.addEventListener('focusout',outsideFocus);
  document.addEventListener('keydown',escapeMore);
  const collapseAll=button('全部折叠',()=>{more.open=false;bulk(false);});
  const expandAll=button('全部展开',()=>{more.open=false;bulk(true);});
  const updateAll=button('更新所有订阅',()=>{more.open=false;perform('更新所有订阅',updateProviders);});
  updateAll.dataset.action='update-all';
  for(const item of [collapseAll,expandAll,updateAll]){item.classList.add('btn-ghost');item.setAttribute('role','menuitem');moreMenu.append(item);}
  more.append(moreToggle,moreMenu);
  controls.append(tabs,globalSearch,testAll,more);
  const jumps=make('nav',undefined,'proxy-jumps');jumps.setAttribute('aria-label','节点组快速跳转');
  const groupHost=make('div',undefined,'proxy-groups'),providerHost=make('section',undefined,'proxy-providers'),usageHost=make('section',undefined,'proxy-usages');
  const policyHeading=make('h2',undefined,'proxy-section-heading'),nodeHeading=make('h2',undefined,'proxy-section-heading');
  const policies=make('section',undefined,'proxy-policy-grid');policies.setAttribute('aria-label','策略组');
  const empty=make('p','暂无可用的节点组。','glass proxies-empty');empty.hidden=true;
  const detailDialog=make('dialog',undefined,'ui-dialog application-dialog proxy-dialog');detailDialog.setAttribute('aria-label','节点详情');
  const dialogHead=make('header',undefined,'ui-dialog-header'),dialogTitle=make('h2','节点详情'),close=button('关闭',()=>detailDialog.close());
  close.classList.add('btn-ghost');dialogHead.append(dialogTitle,close);
  const dialogBody=make('div',undefined,'ui-dialog-body proxy-detail-body');
  detailDialog.append(dialogHead,dialogBody);
  detailDialog.addEventListener('close',()=>{detailsVersion++;if(dialogRun){dialogRun.controller.abort();dialogRun=null;}detailName='';detailGroup='';});
  let lockTarget=null;
  const lockMenu=make('div',undefined,'proxy-lock-menu');lockMenu.setAttribute('popover','auto');lockMenu.setAttribute('role','menu');lockMenu.setAttribute('aria-label','节点锁定操作');
  const lockText=make('p'),lockConfirm=button('锁定此节点',()=>{const target=lockTarget;lockMenu.hidePopover();if(target&&data.proxies[target.group])fixed(target.group,target.name);}),lockCancel=button('取消',()=>lockMenu.hidePopover());
  for(const control of [lockConfirm,lockCancel])control.setAttribute('role','menuitem');lockMenu.append(lockText,lockConfirm,lockCancel);
  lockMenu.addEventListener('toggle',event=>{if(event.newState==='closed')lockTarget=null;});
  lockMenu.addEventListener('keydown',event=>{if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();(document.activeElement===lockConfirm?lockCancel:lockConfirm).focus();}});
  async function openLock(group,name,anchor){
    if(busy||paused||disposed||!lockable(data.proxies[group]))return;
    const unlocking=data.proxies[group].fixed===name;
    if(typeof lockMenu.showPopover!=='function'){
      if(await confirmAction((unlocking?'解除锁定：':'锁定节点：')+name+'？',{trigger:anchor})&&!disposed&&data.proxies[group])fixed(group,name);
      return;
    }
    lockTarget={group,name};lockText.textContent=group+' · '+name;lockConfirm.textContent=unlocking?'解锁此节点':'锁定此节点';
    const bounds=anchor.getBoundingClientRect();lockMenu.style.left=Math.max(12,Math.min(bounds.left,innerWidth-280))+'px';lockMenu.style.top=Math.max(12,Math.min(bounds.bottom,innerHeight-160))+'px';lockMenu.showPopover();lockConfirm.focus();
  }
  const feedback=make('div',undefined,'layout-feedback');feedback.append(status,modeNotice);
  page.append(heading,controls,infoBar,feedback,settingsDialog,policyHeading,policies,nodeHeading,jumps,groupHost,empty,providerHost,usageHost,detailDialog,lockMenu);host.replaceChildren(page);
  function renderHiddenRules(){
    hiddenList.replaceChildren();const count=prefs.hiddenNames.length+prefs.hiddenKeywords.length;hiddenHeading.textContent='自定义隐藏（'+count+' 条）';clearHidden.hidden=!count;
    for(const key of ['hiddenNames','hiddenKeywords'])for(const value of prefs[key]){
      const row=make('li'),text=make('span',(key==='hiddenNames'?'完整名称：':'关键词：')+value),remove=button(key==='hiddenNames'?'恢复显示':'删除规则',()=>{prefs[key]=prefs[key].filter(item=>item!==value);save();renderHiddenRules();render();showToast('已移除隐藏规则：'+value,{tone:'success'});});
      remove.classList.add('btn-ghost');remove.setAttribute('aria-label',(key==='hiddenNames'?'恢复显示 ':'删除关键词 ')+value);row.append(text,remove);hiddenList.append(row);
    }
    if(!count)hiddenList.append(make('li','尚未添加，可在节点详情中选择“隐藏此节点”。','proxy-hidden-empty'));
  }
  function addHiddenRule(key,value){
    if(key==='hiddenKeywords')value=value.normalize('NFKC').trim().toLowerCase();
    if(!prefs[key].includes(value)){prefs[key].push(value);save();renderHiddenRules();render();}
    showToast('已添加隐藏规则，可在页面设置中恢复显示。',{tone:'success'});
  }
  function message(text){if(disposed)return;status.textContent=text;status.hidden=!text;}
  function authorized(){paused=true;abortAllTests();if(!disposed)onUnauthorized();}
  async function request(url,{method='GET',body,signal,tag,allowNotModified=false}={}){
    if(disposed)throw new DOMException('页面已离开。','AbortError');
    const controller=new AbortController();controllers.add(controller);const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)controller.abort();
    const timeout=setTimeout(cancel,12000);
    try{
      const response=await fetch(url,{method,headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(tag?{'If-None-Match':tag}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:controller.signal,cache:'no-store'});
      if(response.status===401){authorized();const error=Error('登录已失效，请重新登录后读取最新状态。');error.unauthorized=true;throw error;}
      if(allowNotModified&&response.status===304)return {unchanged:true};
      if(!response.ok){const error=Error('请求失败（HTTP '+response.status+'）。');error.status=response.status;throw error;}
      if(response.status===204)return null;
      const text=await response.text();return {value:text?JSON.parse(text):null,etag:response.headers.get('ETag')||''};
    }finally{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);controllers.delete(controller);}
  }
  function actionState(){
    for(const control of page.querySelectorAll('[data-action]')){
      const action=control.dataset.action;
      if(action==='test-all')continue;
      if(action==='group-test'){control.disabled=busy||!loaded||paused;continue;}
      if(action==='provider-test'&&globalRun){control.disabled=true;continue;}
      if(action==='detail-test'&&dialogRun){control.disabled=true;continue;}
      control.disabled=busy||!loaded||paused||control.dataset.unavailable==='true';
    }
    modes.update(data.mode,busy||!loaded||paused||!['global','rule','direct'].includes(data.mode));
    updateAll.disabled=busy||!loaded||paused||!externalProviders().length;
    refreshButton.disabled=busy||reading;
    testAll.textContent=globalRun?'停止测速':'全部测速';
    testAll.classList.toggle('is-running',Boolean(globalRun));
    testAll.disabled=busy||!loaded||paused||(!globalRun&&!groups(data,false).length&&!Object.keys(data.providers).length);
  }
  function hasActiveTests(){return Boolean(globalRun||groupRuns.size||nodeTests.size||dialogRun);}
  function schedule(ms=5000){clearTimeout(timer);if(!disposed&&!paused&&!document.hidden)timer=setTimeout(()=>refresh(false),ms);}
  async function refresh(explicit=true){
    if(disposed||document.hidden)return;
    if(!explicit&&hasActiveTests()){schedule();return;}
    if(busy){if(explicit)resumeRequested=true;return;}
    if(!explicit&&(paused||reading))return;
    if((explicit||!iconRequest)&&initialInfo?.ppsub)void loadIcons();
    paused=false;clearTimeout(timer);readController?.abort();const current=++sequence,controller=new AbortController();readController=controller;reading=true;actionState();
    try{
      if(!loaded){const first=await request('/sniffbox/proxies',{signal:controller.signal});if(disposed||current!==sequence)return;accept(first.value);}
      const fresh=await request('/sniffbox/proxies?fresh=1',{signal:controller.signal,tag:etag,allowNotModified:true});
      if(disposed||current!==sequence)return;
      if(!fresh.unchanged){accept(fresh.value);etag=fresh.etag;}
      if(explicit||status.dataset.readError==='true'){message('');delete status.dataset.readError;}
    }catch(error){if(disposed||current!==sequence)return;message(error.name==='AbortError'?'状态读取超时，稍后自动重试。':error.message);status.dataset.readError='true';}
    finally{if(!disposed&&current===sequence){reading=false;actionState();schedule();}}
  }
  function accept(value){
    if(!value||typeof value!=='object'||Array.isArray(value)||!value.proxies||typeof value.proxies!=='object'||Array.isArray(value.proxies))throw Error('代理状态暂不可用，稍后重试。');
    data=snapshot(value);tiers=classifyGroups(data);iconIds.clear();
    const names=new Set(Object.keys(data.proxies));for(const node of Object.values(data.proxies))if(isGroup(node))for(const name of node.all)names.add(name);
    for(const name of labels.keys())if(!names.has(name))labels.delete(name);
    if(!loaded)applyAccordion();
    loaded=true;render();
  }
  async function perform(description,work){
    if(disposed||busy||paused||!loaded)return false;
    busy=true;clearTimeout(timer);sequence++;readController?.abort();reading=false;actionState();
    let ok=false;
    try{
      const result=await work();if(disposed)return false;
      ok=true;
      showToast(typeof result==='string'?result:description+'完成。',{tone:'success'});
    }catch(error){
      if(disposed)return false;
      if(!error.unauthorized)showToast(description+'未完成：'+(error.name==='AbortError'?'响应未确认，请刷新状态后再决定是否重试。':error.message),{tone:'error'});
    }finally{busy=false;if(!disposed){render();if(resumeRequested){resumeRequested=false;refresh();}else schedule(3200);}}
    return ok;
  }
  async function closeOld(group,node){
    if(!prefs.autoClose)return '';
    let result;try{result=await request('/connections');}catch{return '旧连接未能读取，请重新核对。';}
    if(!Array.isArray(result.value?.connections)&&result.value?.connections!==null)return '旧连接响应无效，请重新核对。';
    const rows=(result.value.connections||[]).filter(connection=>typeof connection.id==='string'&&Array.isArray(connection.chains)&&connection.chains.includes(group)&&!connection.chains.includes(node));
    let index=0,closed=0,stopped=false;
    await Promise.all(Array.from({length:Math.min(8,rows.length)},async()=>{
      while(index<rows.length&&!disposed&&!paused&&!stopped){const connection=rows[index++];try{await request('/connections/'+segment(connection.id),{method:'DELETE'});closed++;}catch(error){if(error.unauthorized||error.status===403)stopped=true;}}
    }));
    return '已关闭 '+closed+' 条旧连接，'+(rows.length-closed)+' 条未关闭。'+(paused||stopped?'后续关闭已停止，请核对访问权限。':'');
  }
  async function updateProviders(){
    let succeeded=0,stopped=false;const failed=[];
    for(const name of externalProviders()){
      if(disposed||paused)break;
      try{await request('/providers/proxies/'+segment(name),{method:'PUT'});succeeded++;}
      catch(error){failed.push(name);if(error.unauthorized||error.status===403){stopped=true;break;}}
    }
    return '订阅更新'+(paused||stopped?'已停止':'完成')+'：成功 '+succeeded+' 个，失败 '+failed.length+' 个'+(failed.length?'（'+failed.join('、')+'）':'')+'。';
  }
  async function select(group,node){
    const target=data.proxies[group];if(target?.type!=='Selector'||target.smart||target.now===node)return;
    await perform('切换节点',async()=>{await request('/proxies/'+segment(group),{method:'PUT',body:{name:node}});if(disposed)return;target.now=node;const result=await closeOld(group,node);return '切换节点完成。'+result;});
  }
  async function fixed(group,node){
    const target=data.proxies[group];if(!lockable(target))return;
    await perform(target.fixed===node?'解除锁定':'锁定节点',async()=>{
      const unlock=target.fixed===node;
      if(target.smart)await request('/sniffbox/smart/fixed',{method:'POST',body:{group,node:unlock?null:node}});
      else await request('/proxies/'+segment(group),{method:unlock?'DELETE':'PUT',...(unlock?{}:{body:{name:node}})});
      if(disposed)return;target.fixed=unlock?'':node;if(!unlock){target.now=node;const result=await closeOld(group,node);return '锁定节点完成。'+result;}
    });
  }

  // Shared bounded worker for all four test scopes. DOM updates stay scoped to the caller.
  function startTestEngine(plans,description,controller,onNode){
    let index=0,finished=0,failures=0,timedOut=0,succeeded=0,permission=false;
    const total=plans.length;
    return Promise.all(Array.from({length:Math.min(total,8)},async()=>{
      while(index<total&&!disposed&&!paused&&!controller.signal.aborted){
        const {name,url}=plans[index++];
        let outcome=null,latency;
        try{
          const result=await request(testPath(data,name,url),{method:'POST',signal:controller.signal});
          latency=result.value?.delay;
          if(controller.signal.aborted||disposed)break;
          if(typeof latency!=='number'||!Number.isFinite(latency)||latency<=0){outcome='timedOut';throw Error('测速超时。');}
          if(data.proxies[name]){const node=data.proxies[name];node.delay=latency;node.alive=true;node.extra={...node.extra,[url]:latency};node.hist=[...(node.hist||[]).slice(-7),latency];}
          outcome='ok';succeeded++;
        }catch(error){
          if(error.unauthorized||error.status===403){permission=true;controller.abort();break;}
          if(controller.signal.aborted||disposed)break;
          if(!outcome)outcome=error?.status?'failed':'timedOut';
          if(outcome==='timedOut')timedOut++;else failures++;
          if(data.proxies[name]){const node=data.proxies[name];node.delay=0;node.alive=false;node.extra={...node.extra,[url]:0};}
        }
        finished++;
        if(disposed)break;
        onNode?.({name,url,outcome,latency,finished,total,failed:failures,timedOut,succeeded,permission});
      }
    })).then(()=>({finished,total,failed:failures,timedOut,succeeded,permission,aborted:controller.signal.aborted||disposed||paused}));
  }

  function flashMatchingCards(name){
    for(const view of views.values())for(const [key,card]of view.cards){
      if(key===name||(view.policy&&isGroup(data.proxies[key])&&resolvedNode(data,key,view.name).leaf===name))flashCard(card);
    }
  }
  function flashCard(card){
    if(!card||!card.row)return;
    card.row.classList.remove('is-flash');
    if(card.flashTimer)clearTimeout(card.flashTimer);
    void card.row.offsetWidth;
    card.row.classList.add('is-flash');
    card.flashTimer=setTimeout(()=>{card.row.classList.remove('is-flash');card.flashTimer=null;},900);
  }
  function startNodeTest(view,name){
    if(busy||paused||disposed||!loaded||isSpinning(name))return;
    const child=data.proxies[name];if(!child||rejected(name))return;
    let target;try{target=testTarget(data,name,view.name,prefs,filterFor(view.name).url);}catch(error){showToast(error.message,{tone:'error'});return;}
    if(!target){showToast('当前节点不可测速。',{tone:'warn'});return;}
    const key=view.name+'\0'+name,controller=new AbortController();
    const leaf=target.name&&target.name!==name?target.name:null;
    const syncViews=flash=>{
      for(const targetName of leaf?[leaf,name]:[name]){
        refreshNodeViews(targetName);
        if(flash)flashMatchingCards(targetName);
      }
    };
    nodeTests.set(key,{controller,viewName:view.name,name});
    syncViews(false);
    const done=startTestEngine([target],'节点测速',controller,()=>{
      nodeTests.delete(key);
      if(disposed)return;
      syncViews(true);
    });
    (async()=>{
      let summary;
      try{summary=await done;}
      finally{
        nodeTests.delete(key);
        if(!disposed){
          syncViews(false);
          if(summary?.permission)showToast('权限或登录状态需要核对。',{tone:'error'});
        }
      }
    })();
  }
  function updateGroupTestUI(view){
    const run=groupRuns.get(view.name);
    if(run){
      view.test.textContent=run.finished+'/'+run.total+' · 停止';
      view.test.classList.add('is-running');
      view.test.setAttribute('aria-label','停止组测速，已完成 '+run.finished+'/'+run.total);
      view.test.disabled=busy||paused;
      view.progress.hidden=false;
      const percent=run.total>0?Math.min(100,run.finished/run.total*100):0;
      view.progressFill.style.width=percent.toFixed(1)+'%';
    }else{
      view.test.textContent='组测速';
      view.test.classList.remove('is-running');
      view.test.setAttribute('aria-label','组测速');
      view.test.disabled=busy||!loaded||paused;
      view.progress.hidden=true;
      view.progressFill.style.width='0%';
    }
  }
  function startGroupRun(group,plans){
    if(groupRuns.has(group)||disposed)return;
    const view=views.get(group),controller=new AbortController();
    const run={controller,total:plans.length,finished:0,succeeded:0,failed:0,timedOut:0,view};
    groupRuns.set(group,run);
    if(view){clearGroupResult(view);updateGroupTestUI(view);}
    const done=startTestEngine(plans,'组测速',controller,info=>{
      run.finished=info.finished;run.succeeded=info.succeeded;run.failed=info.failed;run.timedOut=info.timedOut;
      if(disposed)return;
      refreshNodeViews(info.name);
      if(view)updateGroupTestUI(view);
    });
    (async()=>{
      let summary;
      try{summary=await done;}
      finally{
        if(groupRuns.get(group)===run)groupRuns.delete(group);
        if(!disposed){
          render();
          const currentView=views.get(group);
          if(currentView&&summary){
            const interrupted=summary.permission||paused;
            if(interrupted)showGroupResult(currentView,'权限或登录状态需要核对','error');
            else{
              const parts=[summary.succeeded+' 可用'];
              if(summary.timedOut)parts.push(summary.timedOut+' 超时');
              if(summary.failed)parts.push(summary.failed+' 失败');
              const tone=summary.aborted?'warn':summary.failed>0?'error':summary.timedOut>0?'warn':'good';
              showGroupResult(currentView,(summary.aborted?'已停止 · ':'')+parts.join(' · '),tone);
            }
          }
        }
      }
    })();
  }
  async function testGroup(group){
    if(groupRuns.has(group)||busy||paused||disposed||!loaded)return;
    try{
      const target=data.proxies[group],filter=filterFor(group),names=members(data,group,filter,{...prefs,hideInfoNodes:false}).filter(name=>!rejected(name)),plans=groupTestPlan(data,group,names,prefs,filter.url);
      if(!plans.length){showToast('当前筛选下没有可测速节点。',{tone:'info'});return;}
      if(automatic(target)&&target.fixed){
        let unlocked=false;
        await perform('解除锁定',async()=>{
          if(target.smart)await request('/sniffbox/smart/fixed',{method:'POST',body:{group,node:null}});
          else await request('/proxies/'+segment(group),{method:'DELETE'});
          if(!disposed){target.fixed='';unlocked=true;}
        });
        if(!unlocked)return;
      }
      startGroupRun(group,plans);
    }catch(error){showToast('组测速未完成：'+error.message,{tone:'error'});}
  }
  function startGlobalTest(plans,description='全部测速'){
    if(globalRun||busy||paused||disposed||!loaded||!plans.length)return;
    const controller=new AbortController();
    const task=createProgressTask({title:description,total:plans.length,completed:0,onStop:()=>controller.abort()});
    const run={controller,task,description,total:plans.length,finished:0,succeeded:0,failed:0,timedOut:0};
    globalRun=run;actionState();
    const done=startTestEngine(plans,description,controller,info=>{
      run.finished=info.finished;run.succeeded=info.succeeded;run.failed=info.failed;run.timedOut=info.timedOut;
      if(disposed)return;
      refreshNodeViews(info.name);
      task.update({completed:info.finished,failed:info.failed,timedOut:info.timedOut});
    });
    (async()=>{
      let summary;
      try{summary=await done;}
      finally{
        if(globalRun===run)globalRun=null;
        if(!disposed&&summary){
          const interrupted=summary.permission||paused;
          if(interrupted){
            task.abort({title:description+'已中断',summary:'权限或登录状态需要核对。',tone:'error',completed:summary.finished,total:summary.total,failed:summary.failed,timedOut:summary.timedOut});
          }else if(summary.aborted){
            const parts=['已停止'];
            if(summary.finished)parts.push('已完成 '+summary.finished+'/'+summary.total);
            if(summary.succeeded)parts.push(summary.succeeded+' 可用');
            if(summary.timedOut)parts.push(summary.timedOut+' 超时');
            if(summary.failed)parts.push(summary.failed+' 失败');
            task.abort({title:description+'已停止',summary:parts.join(' · '),completed:summary.finished,total:summary.total,failed:summary.failed,timedOut:summary.timedOut});
          }else{
            const issues=[];
            if(summary.timedOut)issues.push(summary.timedOut+' 超时');
            if(summary.failed)issues.push(summary.failed+' 失败');
            const allOk=issues.length===0;
            const tone=summary.failed>0?'error':summary.timedOut>0?'warn':'good';
            task.complete({title:description+(allOk?'完成':'完成 · 部分不可用'),summary:[summary.succeeded+' 可用',...issues].join(' · '),tone,completed:summary.finished,total:summary.total,failed:summary.failed,timedOut:summary.timedOut});
          }
        }
        if(!disposed)render();
      }
    })();
  }
  function externalProviders(){return Object.keys(data.providers).filter(name=>name!=='default'&&data.providers[name].vehicleType!=='Compatible');}
  function applyAccordion(opened){
    if(!prefs.accordion)return;
    const scopes=tiers.hasTiers&&data.mode!=='global'&&prefs.viewMode!=='original'
      ?[tiers.policyGroups,tiers.nodeGroups]:[groups(data)];
    for(const scope of scopes){
      if(opened!==undefined&&!scope.includes(opened))continue;
      const keep=opened??scope.find(name=>groupOpen(data,name,tiers,prefs));
      for(const other of scope)if(other!==keep&&groupOpen(data,other,tiers,prefs))prefs.gcollapse[other]=true;
    }
  }
  function rememberOpen(name,open){
    prefs.gcollapse[name]=!open;
    if(open)applyAccordion(name);
    save();
  }
  function jumpTo(name){
    if(!isGroup(data.proxies[name]))return;
    if(prefs.viewMode==='policy'&&!tiers.policyGroups.includes(name))prefs.viewMode='tiered';
    jumpTarget=name;searchTerm='';globalSearch.value='';rememberOpen(name,true);render();
    const section=views.get(name)?.section;
    section?.querySelector('summary')?.focus({preventScroll:true});
    section?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
  }
  function setGroupLatency(view,latency){
    const value=latencyText(latency);
    setText(view.latency,value);
    view.latency.dataset.state=latency===null?'unknown':latency===0?'offline':'online';
    view.latency.dataset.latency=latency>=500?'high':latency>=200?'medium':latency===null?'unknown':'low';
    view.latency.title=latency===null?'暂无延迟':latency===0?'测速超时':latency+' ms';
  }
  function renderChain(view,node){
    if(!view.policy){
      const signature=JSON.stringify([node.now,prefs.optimize]);
      if(view.chainSignature!==signature){
        view.chainSignature=signature;view.now.title=node.now||'';
        const current=node.now?labelFor(node.now,prefs.optimize):null;
        const text=current?[current.flag,current.display].filter(Boolean).join(' '):'';
        view.now.replaceChildren(text?'当前：'+text:'');
      }
      setGroupLatency(view,delay(data,view.name,view.name));
      return;
    }
    const {chain,latency}=resolvedNode(data,view.name);
    const signature=JSON.stringify([chain,prefs.optimize,chain.map(key=>isGroup(data.proxies[key]))]);
    if(view.chainSignature!==signature){
      view.chainSignature=signature;view.now.title=chain.join(' → ');view.now.replaceChildren(chain.length?'当前：':'');
      chain.forEach((key,index)=>{
        if(index)view.now.append(' → ');
        if(isGroup(data.proxies[key])){
          const link=button(key,event=>{event.preventDefault();event.stopPropagation();jumpTo(key);});
          link.className='proxy-chain-link';view.now.append(link);
        }else{
          const leaf=labelFor(key,prefs.optimize);
          view.now.append([leaf.flag,leaf.display].filter(Boolean).join(' '));
        }
      });
    }
    setGroupLatency(view,latency);
  }
  function clearGroupResult(view){
    if(view.resultTimer){clearTimeout(view.resultTimer);view.resultTimer=null;}
    if(view.resultNode){view.resultNode.hidden=true;view.resultNode.textContent='';}
  }
  function armGroupResult(view){
    if(view.resultTimer)clearTimeout(view.resultTimer);
    view.resultTimer=setTimeout(()=>{view.resultTimer=null;if(view.resultNode)view.resultNode.hidden=true;},6000);
  }
  function showGroupResult(view,text,tone='good'){
    if(!view.resultNode)return;
    clearGroupResult(view);
    view.resultNode.textContent=text;view.resultNode.dataset.tone=tone;view.resultNode.hidden=false;
    armGroupResult(view);
  }
  function updateGroupHeader(view){
    const name=view.name,node=data.proxies[name];if(!node)return;
    setText(view.kind,typeLabel(node));renderChain(view,node);setText(view.count,node.all.length+' 个节点');
    view.unlock.hidden=!node.fixed;view.unlock.title=node.fixed||'';
    const manual=node.type==='Selector'&&!node.smart;
    setText(view.info,node.fixed?'已锁定 '+node.fixed+(node.now!==node.fixed?'；当前选择已临时按策略切换。':'；组测速会解除锁定。'):manual?(node.failover===true?'支持手动切换；当前节点健康检查失败时会自动故障转移。':'点击节点切换。'):lockable(node)?'由核心自动选择；可长按节点或使用锁定按钮。':'由核心决定节点，支持测速和查看详情。');
    view.info.hidden=manual&&!node.fixed&&node.failover!==true;
  }
  function fieldSelect(text,choices,value,change){const select=make('select');for(const [key,name]of choices){const option=make('option',name);option.value=key;select.append(option);}select.value=value;select.addEventListener('change',()=>change(select.value));return {control:select,node:label(text,select)};}
  function createGroup(name){
    const node=data.proxies[name],filter=filterFor(name),section=make('details',undefined,'glass proxy-group');section.dataset.group=name;
    const head=make('summary'),nameNode=make('strong',name),kind=make('span',undefined,'proxy-type'),now=make('span',undefined,'proxy-current'),count=make('small');
    const groupLatency=make('span',undefined,'proxy-group-latency');
    const actionsWrap=make('div',undefined,'proxy-group-actions');
    const resultNode=make('span',undefined,'proxy-group-result');resultNode.hidden=true;resultNode.setAttribute('role','status');
    const test=button('组测速',event=>{event.preventDefault();event.stopPropagation();const run=groupRuns.get(name);if(run){run.controller.abort();return;}testGroup(name);});
    test.className='btn btn-ghost proxy-group-test';test.dataset.action='group-test';
    const filterToggle=button('',event=>{event.preventDefault();event.stopPropagation();view.showTools=!view.showTools;if(view.showTools&&!view.section.open){rememberOpen(name,true);render();}else renderGroup(view);if(view.showTools)view.tools.querySelector('input[type="search"]')?.focus({preventScroll:true});});
    filterToggle.className='btn btn-ghost btn-icon proxy-group-filter';filterToggle.append(icon('filter'));filterToggle.setAttribute('aria-label','筛选 '+name);filterToggle.title='组内筛选与测速设置';filterToggle.setAttribute('aria-expanded','false');
    const unlock=button('解除锁定',event=>{event.preventDefault();event.stopPropagation();fixed(name,data.proxies[name].fixed);});unlock.className='btn btn-ghost proxy-group-unlock';unlock.dataset.action='unlock';
    actionsWrap.append(resultNode,test,filterToggle,unlock);
    const meta=make('div',undefined,'proxy-group-meta');meta.append(now,groupLatency);
    const progress=make('span',undefined,'proxy-group-progress');progress.setAttribute('aria-hidden','true');progress.hidden=true;
    const progressFill=make('span',undefined,'proxy-group-progress-fill');progress.append(progressFill);
    head.append(nameNode,kind,count,actionsWrap,meta,progress);
    const body=make('div',undefined,'proxy-group-body'),tools=make('div',undefined,'proxy-group-tools layout-toolbar'),search=make('input'),advanced=make('details',undefined,'proxy-group-options'),advancedTitle=make('summary','组内筛选与测速设置'),advancedBody=make('div',undefined,'proxy-group-option-fields');advanced.open=filter.advanced??!!(filter.status||filter.region||prefs.gsort[name]||filter.url);advanced.append(advancedTitle,advancedBody);advanced.addEventListener('toggle',()=>{filter.advanced=advanced.open;});search.type='search';search.placeholder='搜索本组节点';search.value=filter.query;search.setAttribute('aria-label',name+' 搜索节点');
    search.addEventListener('input',()=>{filter.query=search.value;renderGroup(view);});tools.append(search);
    const statusSelect=fieldSelect('状态',[['','全部状态'],['online','在线'],['offline','离线'],['unknown','未测速']],filter.status,value=>{filter.status=value;renderGroup(view);});advancedBody.append(statusSelect.node);
    const region=fieldSelect('区域',[['','全部区域']],filter.region,value=>{filter.region=value;renderGroup(view);});advancedBody.append(region.node);
    const order=fieldSelect('排序',[['','跟随页面'],...sorts],prefs.gsort[name]||'',value=>{prefs.gsort[name]=value;save();syncSettingsUI();renderGroup(view);});advancedBody.append(order.node);
    const url=make('input');url.type='url';url.placeholder='使用页面测速 URL';url.value=filter.url;url.addEventListener('input',()=>filter.url=url.value);url.setAttribute('aria-label',name+' 测速 URL');
    advancedBody.append(label('测速 URL',url));tools.append(advanced);
    const info=make('p',undefined,'proxy-group-info'),grid=make('div',undefined,'proxy-node-grid'),moreButton=button('显示更多',()=>{view.limit+=batchSize;renderGroup(view);});
    body.append(tools,info,grid,moreButton);section.append(head,body);
    const view={name,section,kind,now,count,latency:groupLatency,body,grid,region:region.control,order:order.control,url,unlock,info,more:moreButton,tools,advanced,test,filterToggle,resultNode,progress,progressFill,limit:batchSize,cards:new Map(),showTools:Boolean(filter.advanced??((filter.status||filter.region||prefs.gsort[name]||filter.url)?true:false)),resultTimer:null,chainSignature:null};
    view.nameNode=nameNode;
    resultNode.addEventListener('pointerenter',()=>{if(view.resultTimer){clearTimeout(view.resultTimer);view.resultTimer=null;}});
    resultNode.addEventListener('pointerleave',()=>{if(!resultNode.hidden)armGroupResult(view);});
    section.addEventListener('toggle',()=>{
      if(disposed||!section.isConnected||section.open===view.expectedOpen)return;
      if(!searchTerm)rememberOpen(name,section.open);
      render();
    });return view;
  }
  function updateUrls(){for(const view of views.values()){const node=data.proxies[view.name];view.url.readOnly=automatic(node);view.url.value=automatic(node)?node.testUrl||prefs.testUrl||data.testUrl:filterFor(view.name).url;view.url.placeholder=prefs.testUrl||data.testUrl||'使用网关默认 URL';view.url.title=automatic(node)?'该节点组模式自带只读 URL':'';}}
  function cardFor(view,name){
    const row=make('article',undefined,'proxy-node');row.dataset.node=name;
    const curve=make('div',undefined,'proxy-sparkline');curve.setAttribute('aria-hidden','true');
    const top=make('div',undefined,'proxy-node-top');
    const choice=button('',event=>{if(!event.defaultPrevented)select(view.name,name);});
    choice.className='proxy-node-choice';choice.dataset.action='select';choice.setAttribute('aria-label','选择 '+name);
    const dot=make('span',undefined,'proxy-node-dot');dot.setAttribute('aria-hidden','true');
    const display=make('span',undefined,'proxy-node-name');
    choice.append(dot,display);
    const latency=make('button');latency.type='button';latency.className='proxy-latency';latency.dataset.action='node-test';
    const latencyTextNode=make('span',undefined,'proxy-latency-text');
    const refresh=make('span',undefined,'proxy-latency-refresh');refresh.setAttribute('aria-hidden','true');refresh.append(icon('history'));
    latency.append(latencyTextNode,refresh);
    latency.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();startNodeTest(view,name);});
    top.append(choice,latency);
    const footer=make('div',undefined,'proxy-node-footer'),badges=make('span',undefined,'proxy-node-tags'),udpBadge=make('span','UDP','proxy-udp-badge'),actionWrap=make('div',undefined,'proxy-node-actions');
    udpBadge.hidden=true;
    const details=button('',event=>openDetails(name,view.name,event.currentTarget));details.className='btn btn-ghost btn-icon proxy-node-action';details.setAttribute('aria-label','详情');details.title='详情';details.append(icon('activity'));
    const lock=button('',()=>fixed(view.name,name));lock.className='btn btn-ghost btn-icon proxy-node-action proxy-node-lock';lock.dataset.action='lock';lock.setAttribute('aria-label','锁定');lock.title='锁定';lock.append(icon('lock'));
    actionWrap.append(details,lock);footer.append(badges,udpBadge,actionWrap);
    row.append(curve,top,footer);
    let press=null,suppress=false;const clearPress=()=>{clearTimeout(press);press=null;};const clear=()=>{clearPress();if(card.flashTimer){clearTimeout(card.flashTimer);card.flashTimer=null;}row.classList.remove('is-flash');};choice.addEventListener('pointerdown',event=>{if(event.button!==0||!lockable(data.proxies[view.name])||busy||paused)return;suppress=false;press=setTimeout(()=>{suppress=true;openLock(view.name,name,choice);},650);});
    for(const type of ['pointerup','pointercancel','pointerleave'])choice.addEventListener(type,clearPress);
    choice.addEventListener('click',event=>{if(suppress){event.preventDefault();suppress=false;}},true);
    choice.addEventListener('contextmenu',event=>{if(lockable(data.proxies[view.name])){event.preventDefault();clearPress();openLock(view.name,name,choice);}});
    const card={row,choice,display,dot,latency,latencyText:latencyTextNode,badges,udp:udpBadge,lock,details,curve,clear,flashTimer:null,signature:null};
    return card;
  }
  function updateCard(view,key,card){
    const node=data.proxies[view.name];if(!node)return;
    const child=data.proxies[key],resolved=view.policy&&isGroup(child)?resolvedNode(data,key,view.name):null;
    paintIcon(card.choice,isGroup(child)?iconId(key):'');
    const latency=delay(data,key,view.name),online=state(data,key,view.name),score=node.scores?.[key]?.score,gated=node.scores?.[key]?.gated===true;
    const samples=prefs.curve<100?curveSamples(data,node,key,resolved):[];
    const hasUdp=((resolved?.leaf?data.proxies[resolved.leaf]?.udp:undefined)??child?.udp)===true;
    const spinning=isSpinning(key);
    const signature=JSON.stringify([Boolean(child),child?.type,child?.smart,child?.failover===true,hasUdp,latency,online,resolved?.leaf,view.policy,score,gated,node.type,node.smart,node.failover===true,node.now===key,node.fixed===key,prefs.optimize,prefs.showUdp,prefs.curve,samples,busy,paused,spinning]);
    if(card.signature!==signature){
      const info=labelFor(key,prefs.optimize);
      card.display.textContent=view.policy?key:[info.flag,info.display].filter(Boolean).join(' ');card.display.title=key;
      card.row.dataset.latency=latency>=500?'high':latency>=200?'medium':latency===null?'unknown':'low';
      card.row.dataset.state=online;card.row.classList.toggle('selected',node.now===key);card.choice.setAttribute('aria-pressed',String(node.now===key));card.choice.title=key;
      card.choice.disabled=busy||paused||!child||node.type!=='Selector'||node.smart===true;card.choice.dataset.action=node.type==='Selector'&&!node.smart?'select':'inspect';
      // Automatic groups keep the long-press target available without a selection mutation.
      if(lockable(node))card.choice.disabled=busy||paused;card.choice.setAttribute('aria-label',(lockable(node)?'自动节点 ':'选择 ')+key);
      card.choice.dataset.unavailable=String(!child||node.type!=='Selector'&&!lockable(node));
      const metaParts=[typeLabel(child)];
      if(resolved?.leaf){const leaf=labelFor(resolved.leaf,prefs.optimize);const leafText=[leaf.flag,leaf.display].filter(Boolean).join(' ');if(leafText)metaParts.push('→ '+leafText);}
      metaParts.push(info.tag,info.dns?'@'+info.dns:'',typeof score==='number'?'打分 '+score:'',gated?'门控':'');
      card.badges.textContent=metaParts.filter(Boolean).join(' · ');
      card.udp.hidden=!(prefs.showUdp&&hasUdp);
      card.latencyText.textContent=spinning?'':latencyText(latency);
      card.latency.classList.toggle('is-testing',spinning);
      card.latency.disabled=spinning||rejected(key)||!child||busy||paused;
      card.latency.dataset.unavailable=String(spinning||rejected(key)||!child);
      card.latency.setAttribute('aria-label',spinning?'正在测速 '+key:'测速 '+key);
      card.latency.title=spinning?'正在测速…':'点击重新测速';
      card.lock.hidden=!lockable(node);card.lock.setAttribute('aria-pressed',String(node.fixed===key));card.lock.setAttribute('aria-label',node.fixed===key?'解锁':'锁定');card.lock.title=node.fixed===key?'解锁':'锁定';
      card.curve.hidden=prefs.curve>=100||samples.length<2;
      if(!card.curve.hidden){
        const valid=samples.filter(value=>typeof value==='number'&&Number.isFinite(value)&&value>0),max=Math.max(1,...valid);
        if(!card.line){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');card.line=document.createElementNS(svg.namespaceURI,'polyline');svg.setAttribute('viewBox','0 0 100 40');svg.setAttribute('preserveAspectRatio','none');svg.append(card.line);card.curve.append(svg);}
        const points=samples.map((value,index)=>index/(samples.length-1)*100+','+(typeof value==='number'&&value>0?4+(1-value/max)*32:39)).join(' ');
        if(card.line.getAttribute('points')!==points)card.line.setAttribute('points',points);
        card.curve.style.opacity=String(0.18+(100-prefs.curve)/100*0.42);
      }
      card.signature=signature;
    }
  }
  function renderGroup(view){
    const {name,section}=view,node=data.proxies[name],filter=filterFor(name);if(!node)return;
    updateGroupHeader(view);
    view.tools.hidden=!view.showTools;
    view.filterToggle.setAttribute('aria-expanded',String(view.showTools));
    view.filterToggle.classList.toggle('is-active',view.showTools||Boolean(filter.status||filter.region||prefs.gsort[name]||filter.url));
    updateGroupTestUI(view);
    if(!section.open)return;
    const codes=[...new Set(node.all.map(name=>labelFor(name).code).filter(Boolean))].sort(),regionSignature=JSON.stringify(codes);
    if(view.regionSignature!==regionSignature){const regionValue=filter.region;view.region.replaceChildren(...[['','全部区域'],...codes.map(code=>[code,code])].map(([value,text])=>{const option=make('option',text);option.value=value;return option;}));view.region.value=regionValue;view.regionSignature=regionSignature;}
    if(!codes.includes(filter.region)&&filter.region){filter.region='';view.region.value='';}
    const activeFilter=searchTerm?{query:name.toLocaleLowerCase().includes(searchTerm)?'':searchTerm}:filter;
    const matches=members(data,name,activeFilter,prefs,labelFor),visible=matches.slice(0,view.limit),keep=new Set(visible);view.more.hidden=matches.length<=visible.length;setText(view.more,'显示更多（剩余 '+Math.max(0,matches.length-visible.length)+' 个）');
    for(const [key,card]of view.cards)if(!keep.has(key)){card.clear();card.row.remove();view.cards.delete(key);}
    for(const [index,key]of visible.entries()){
      let card=view.cards.get(key);if(!card){card=cardFor(view,key);view.cards.set(key,card);}
      updateCard(view,key,card);
      if(view.grid.children[index]!==card.row)view.grid.insertBefore(card.row,view.grid.children[index]||null);
    }
    let noResults=view.body.querySelector('.proxy-no-results');if(!noResults){noResults=make('p','当前筛选下没有节点。','proxy-no-results');view.body.append(noResults);}noResults.hidden=visible.length>0;
  }
  function refreshNodeViews(name){
    for(const view of views.values()){
      for(const [key,card]of view.cards){
        if(key===name||(view.policy&&isGroup(data.proxies[key])&&resolvedNode(data,key,view.name).leaf===name))updateCard(view,key,card);
      }
      if(data.proxies[view.name])updateGroupHeader(view);
    }
  }
  function renderInfoBar(infoNames,customNames){
    infoBar.replaceChildren();
    if(infoNames.length&&!prefs.hideInfoNodes){
      const text=make('span','疑似订阅说明节点 '+infoNames.length+' 个：'+infoNames.slice(0,4).join('、')+(infoNames.length>4?' 等':'')+'。按名称识别，仅供参考；不修改配置或测速范围。','proxy-info-text');
      const hide=button('一键隐藏',()=>{prefs.hideInfoNodes=true;save();render();showToast('已隐藏疑似订阅说明节点（仅影响展示）。',{tone:'success'});});
      hide.classList.add('btn-ghost','proxy-info-action');
      infoBar.append(text,hide);infoBar.hidden=false;
    }else if(infoNames.length&&prefs.hideInfoNodes){
      const text=make('span','已隐藏疑似订阅说明节点 '+infoNames.length+' 个（仅影响展示）。','proxy-info-text');
      const restore=button('恢复显示',()=>{prefs.hideInfoNodes=false;save();render();});
      restore.classList.add('btn-ghost','proxy-info-action');
      infoBar.append(text,restore);infoBar.hidden=false;
    }else if(customNames.length){
      infoBar.append(make('span','自定义规则已隐藏 '+customNames.length+' 个节点，可在页面设置中恢复显示。','proxy-info-text'));infoBar.hidden=false;
    }else infoBar.hidden=true;
  }
  function usageCard(name,raw){
    const value=usage(raw),card=make('article',undefined,'glass proxy-usage');card.append(make('h3',name));
    for(const [key,text]of [['used','已用'],['total','总量'],['left','剩余'],['up','上传'],['down','下载']])card.append(make('span',text+' '+formatBytes(value[key])));
    card.append(make('span',value.expire?'到期 '+time(value.expire):'未提供到期时间'));if(raw.at)card.append(make('small','更新于 '+time(raw.at)));
    if(value.total>0&&value.used!==null){const meter=make('meter');meter.min=0;meter.max=value.total;meter.value=Math.min(value.total,value.used);meter.setAttribute('aria-label',name+' 订阅用量');card.append(meter);}return card;
  }
  function render(){
    if(disposed)return;
    syncSettingsUI();
    const leaves=Object.keys(data.proxies).filter(name=>!isGroup(data.proxies[name])),infoNames=leaves.filter(informationNode),customNames=leaves.filter(name=>customHiddenNode(name,prefs));
    renderInfoBar(infoNames,customNames);
    const ordered=groups(data);summary.textContent=ordered.length+' 个节点组';
    const modeMessage=data.mode==='global'?'当前为 GLOBAL 全局模式，仅 GLOBAL 组生效。':
      data.mode==='direct'?'当前为核心直连模式（direct），代理分流未生效；请切换回“规则”或“全局”模式。':'';
    setText(modeNotice,modeMessage);modeNotice.hidden=!modeMessage;
    const available=tiers.hasTiers&&data.mode!=='global',tiered=available&&prefs.viewMode!=='original';
    tabs.hidden=!available;
    for(const [key,tab] of tabButtons){
      tab.classList.toggle('active',key===prefs.viewMode);tab.setAttribute('aria-pressed',String(key===prefs.viewMode));
      if(key==='policy')setText(tab,'策略组 ('+tiers.policyGroups.length+')');
      if(key==='nodes')setText(tab,'节点组 ('+tiers.nodeGroups.length+')');
    }
    const shown=ordered.filter(name=>{
      if(searchTerm)return name.toLocaleLowerCase().includes(searchTerm)||members(data,name,{query:searchTerm},prefs,labelFor).length>0;
      return !tiered||prefs.viewMode==='tiered'||(prefs.viewMode==='policy'?tiers.policyGroups:tiers.nodeGroups).includes(name);
    });
    const jumpItems=jumpGroups(data,tiers,prefs.viewMode,shown).map(name=>[name,data.proxies[name].all.length,iconId(name)]),signature=JSON.stringify(jumpItems);
    jumps.hidden=!jumpItems.length;
    if(!jumps.hidden&&signature!==jumpSignature){
      jumps.replaceChildren(...jumpItems.map(([name,n,id])=>{
        const item=button(name+' ('+n+')',()=>jumpTo(name));
        paintIcon(item,id);return item;
      }));jumpSignature=signature;
    }
    const keep=new Set(shown);for(const [name,view]of views)if(!keep.has(name)){for(const card of view.cards.values())card.clear();clearGroupResult(view);view.section.remove();views.delete(name);}
    let policyCount=0,otherCount=0;
    for(const name of shown){
      let view=views.get(name);if(!view){view=createGroup(name);views.set(name,view);}
      view.policy=tiered&&tiers.policyGroups.includes(name);
      paintIcon(view.nameNode,iconId(name));
      const container=view.policy?policies:groupHost,index=view.policy?policyCount++:otherCount++;
      if(container.children[index]!==view.section)container.insertBefore(view.section,container.children[index]||null);
      view.section.classList.toggle('proxy-group-highlight',name===jumpTarget);
      view.expectedOpen=!!searchTerm||groupOpen(data,name,tiers,prefs);view.section.open=view.expectedOpen;renderGroup(view);
    }
    policies.hidden=!policyCount;groupHost.hidden=!otherCount;
    const showHeadings=available&&prefs.viewMode==='tiered',nodeCount=tiers.nodeGroups.filter(name=>keep.has(name)).length;
    policyHeading.hidden=!showHeadings||!policyCount;setText(policyHeading,'策略组（'+policyCount+'）');
    nodeHeading.hidden=!showHeadings||!nodeCount;setText(nodeHeading,'节点组（'+nodeCount+'）');
    nodeHeading.classList.toggle('proxy-section-divider',!policyHeading.hidden);
    updateUrls();empty.hidden=!loaded||shown.length>0;setText(empty,searchTerm?'没有匹配的组或节点。':'暂无可用的节点组。');
    const providers=externalProviders();providerHost.hidden=!providers.length;
    for(const [name,view]of providerViews)if(!providers.includes(name)){view.card.remove();providerViews.delete(name);}
    if(providers.length&&!providerHost.querySelector('h2'))providerHost.prepend(make('h2','代理集合'));
    for(const name of providers){const provider=data.providers[name];let view=providerViews.get(name);
      if(!view){const card=make('article',undefined,'glass proxy-provider'),kind=make('span'),count=make('span'),updated=make('small');card.dataset.provider=name;card.append(make('h3',name),kind,count,updated);
        const update=button('更新订阅',()=>perform('更新订阅',async()=>request('/providers/proxies/'+segment(name),{method:'PUT'})));
        const health=button('批量测速',()=>{
          let plans;try{const url=testUrl(data,'',prefs);plans=data.providers[name].proxies.filter(node=>!rejected(node)).map(node=>({name:node,url}));}catch(error){showToast(error.message,{tone:'error'});return;}
          if(!plans.length){showToast('当前代理集合没有可测速节点。',{tone:'info'});return;}
          startGlobalTest(plans,'代理集合测速');
        });
        update.dataset.action='provider-update';health.dataset.action='provider-test';update.classList.add('btn-ghost');health.classList.add('btn-ghost');card.append(update,health);providerHost.append(card);view={card,kind,count,updated};providerViews.set(name,view);}
      view.kind.textContent=provider.vehicleType||'代理集合';view.count.textContent=provider.proxies.length+' 个节点';view.updated.textContent=provider.updatedAt?'更新于 '+time(provider.updatedAt):'暂无更新时间';}
    const subscriptions=[...data.subs,...providers.filter(name=>data.providers[name].subscriptionInfo).map(name=>({name,...data.providers[name].subscriptionInfo}))],nextUsage=JSON.stringify(subscriptions);usageHost.hidden=!subscriptions.length;
    if(usageSignature!==nextUsage){usageHost.replaceChildren();if(subscriptions.length){usageHost.append(make('h2','订阅用量'));for(const sub of subscriptions)usageHost.append(usageCard(sub.name,sub));}usageSignature=nextUsage;}
    actionState();
  }
  async function openDetails(name,group,trigger){
    const current=++detailsVersion;detailName=name;detailGroup=group;dialogTitle.textContent=name;dialogBody.replaceChildren(make('p','正在读取节点详情…'));if(!detailDialog.open)showDialog(detailDialog,trigger);
    try{
      const [detail,traffic]=await Promise.all([request('/sniffbox/proxy?name='+encodeURIComponent(name)),request('/sniffbox/nodes').catch(error=>{if(error.unauthorized)throw error;return null;})]);
      if(disposed||current!==detailsVersion)return;
      const node=detail.value||data.proxies[name]||{},rows=[['协议',typeLabel({...node,failover:data.proxies[name]?.failover})],['UDP',node.udp===true?'支持':node.udp===false?'不支持':'—'],['服务器',typeof node.server==='string'?node.server:'—'],['端口',typeof node.port==='number'?String(node.port):'—']];
      const stats=Array.isArray(traffic?.value?.nodes)?traffic.value.nodes.find(item=>item.node===name):null;if(stats)rows.push(['节点流量（分布累计）',formatBytes(stats.up)+' ↑ / '+formatBytes(stats.down)+' ↓ / '+formatBytes(stats.total)]);
      const latencyValue=make('dd',latencyText(delay(data,name,group)),'proxy-detail-latency'),statusValue=make('dd',({online:'在线',offline:'离线',unknown:'未测速'})[state(data,name,group)]);
      rows.push(['延迟',latencyValue],['状态',statusValue]);
      const list=make('dl');for(const [key,value]of rows){list.append(make('dt',key),typeof value==='string'?make('dd',value):value);}
      const historyNode=make('p',undefined,'proxy-detail-history');
      const renderHistory=()=>{const live=data.proxies[name]?.hist;const history=Array.isArray(live)&&live.length?live.slice(-8):Array.isArray(node.history)?node.history.slice(-8).map(item=>item.delay):[];historyNode.textContent='延迟历史：'+(history.length?history.map(value=>value>0?value+' ms':'超时').join(' → '):'暂无测速历史');};
      renderHistory();
      const renderLatency=()=>{
        const testing=dialogRun&&dialogRun.name===name;
        latencyValue.textContent=testing?'测速中…':latencyText(delay(data,name,group));
        latencyValue.classList.toggle('is-testing',Boolean(testing));
        statusValue.textContent=({online:'在线',offline:'离线',unknown:'未测速'})[state(data,name,group)];
      };
      const scoreNode=make('p',undefined,'proxy-detail-score');
      const renderScore=()=>{
        const scores=data.proxies[group]?.scores?.[name];
        const smartMetrics=scores&&scores.tests>0?[
          typeof scores.stability==='number'?'7日稳定度 '+scores.stability:null,
          typeof scores.availability==='number'?'可用率 '+(Math.round(scores.availability*1000)/10)+'%':null,
          typeof scores.median==='number'&&scores.median>0?'中位 '+scores.median+' ms':null,
          typeof scores.swing==='number'?'波动 '+scores.swing+' ms':null,
          typeof scores.spikeRate==='number'?'毛刺 '+(Math.round(scores.spikeRate*1000)/10)+'%':null,
          scores.tests+' 次',
          scores.gated?'当前门控':null,
        ].filter(Boolean).join(' · '):'';
        scoreNode.textContent=scores?'智能测速打分：'+(scores.score??'—')+(smartMetrics?'（'+smartMetrics+'）':'')+'；最近样本：'+(scores.samples||[]).map(value=>value===null?'失败':value+' ms').join(' → '):'';
        scoreNode.hidden=!scores;
      };
      renderScore();
      const custom=make('input');custom.type='url';try{custom.value=testUrl(data,group,prefs,filterFor(group).url);}catch{custom.value=prefs.testUrl||data.testUrl||'';}custom.setAttribute('aria-label','节点详情测速 URL');
      const test=button('测速',async()=>{
        if(dialogRun||busy||paused||disposed||rejected(name))return;
        let target;try{target=testTarget(data,name,'',{...prefs,testUrl:custom.value},custom.value);}catch(error){showToast(error.message,{tone:'error'});return;}
        if(!target){showToast('当前节点不可测速。',{tone:'warn'});return;}
        const controller=new AbortController(),run={controller,name,group};
        dialogRun=run;test.textContent='测速中…';test.disabled=true;renderLatency();
        const done=startTestEngine([target],'节点测速',controller,()=>{
          if(disposed||detailName!==name)return;
          refreshNodeViews(name);renderLatency();renderHistory();renderScore();flashMatchingCards(name);
        });
        try{await done;}
        finally{
          if(dialogRun===run)dialogRun=null;
          if(!disposed&&detailDialog.open&&detailName===name){test.textContent='测速';test.disabled=false;renderLatency();renderHistory();renderScore();refreshNodeViews(name);}
        }
      });
      test.dataset.action='detail-test';test.hidden=rejected(name);
      const hide=button('隐藏此节点',()=>{addHiddenRule('hiddenNames',name);detailDialog.close();settingsButton.focus();});hide.hidden=isGroup(data.proxies[name]);hide.classList.add('btn-ghost');
      const detailActions=make('div',undefined,'ui-dialog-footer dialog-actions');detailActions.append(hide,test);
      dialogBody.replaceChildren(list,historyNode,scoreNode,label('测速 URL',custom),detailActions);actionState();
    }catch(error){if(!disposed&&current===detailsVersion)dialogBody.replaceChildren(make('p',error.message));}
  }
  const visibility=()=>{if(document.hidden){clearTimeout(timer);sequence++;readController?.abort();reading=false;}else if(!disposed&&!paused)refresh(false);};
  const focus=()=>{if(!disposed&&!paused&&!busy)refresh(false);};document.addEventListener('visibilitychange',visibility);window.addEventListener('focus',focus);
  if(initialInfo&&!['yaml','suburl'].includes(initialInfo.mode)){message('当前出站模式不使用 Mihomo 代理组，请在网关设置中选择配置来源。');summary.textContent='当前模式无代理组';controls.hidden=true;modeButton.hidden=true;refreshButton.hidden=true;}else if(!document.hidden)refresh();
  return {refresh,dispose(){
    disposed=true;abortAllTests();
    if(globalRun?.task){globalRun.task.abort({summary:'页面已离开，测速已停止。',tone:'neutral',duration:2600});}
    globalRun=null;dialogRun=null;groupRuns.clear();nodeTests.clear();
    sequence++;detailsVersion++;clearTimeout(timer);for(const controller of controllers)controller.abort();
    for(const view of views.values()){for(const card of view.cards.values())card.clear();clearGroupResult(view);}
    document.removeEventListener('visibilitychange',visibility);window.removeEventListener('focus',focus);
    document.removeEventListener('pointerdown',outsidePointer);document.removeEventListener('focusout',outsideFocus);document.removeEventListener('keydown',escapeMore);closeMore();
    if(detailDialog.open)detailDialog.close();if(settingsDialog.open)settingsDialog.close();
    if(lockMenu.matches(':popover-open'))lockMenu.hidePopover();
    host.replaceChildren();
  }};
}
