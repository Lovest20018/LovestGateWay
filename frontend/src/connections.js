import {monitorClient} from './monitor-client.js';
import {bytes,date,duration,number} from './monitor-model.js';
import {connectionTracker,connectionValues,filterConnections} from './connection-model.js';
import {deviceFilterOptions,recordLabels,canEditRecord,recordName,formatSourceDisplay,formatSourceTitle,getClientRemarks,mountRemarkTools} from './client-remarks.js';
import {el,button,input,page,table,pager,field,confirmation,metrics,copy} from './monitor-view.js';
import {showToast} from './feedback.js';

export function mountConnections(host,{onUnauthorized=()=>{}}={}) {
  const ui=page(host,'connections-page','连接'),tracker=connectionTracker(),filters={},dialog=confirmation(ui.root);
  let data={active:[],closed:[]},tab='active',query='',sort='active',direction=-1,pageNumber=1,pageSize=100,auto=true,loaded=false,fresh=false,busy=false,stored={},showFilters=false;
  const columns={host:true,dl:true,ul:true,dlSpeed:true,ulSpeed:true,chains:true,rule:true,active:false,source:true,inbound:false};
  try{stored=JSON.parse(localStorage.getItem('conns_cols')||'{}');for(const key of Object.keys(columns))if(typeof stored[key]==='boolean')columns[key]=stored[key];}catch{}
  const client=monitorClient({onUnauthorized,onPause:()=>{tracker.resetRates();fresh=false;dialog.dispose();render();},onResume:()=>tracker.resetRates()});
  const tabs=el('div',undefined,'page-tabs'),activeTab=button('活动',()=>changeTab('active')),closedTab=button('已关闭',()=>changeTab('closed'));
  const tabButtons={active:activeTab,closed:closedTab};
  tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','连接视图');
  for(const [key,control] of Object.entries(tabButtons)){
    control.id='connections-tab-'+key;control.setAttribute('role','tab');control.setAttribute('aria-controls','connections-table-panel');
  }
  tabs.append(activeTab,closedTab);
  tabs.addEventListener('keydown',event=>{
    const target={Home:'active',End:'closed',ArrowLeft:tab==='active'?'closed':'active',ArrowRight:tab==='active'?'closed':'active'}[event.key];
    if(target){event.preventDefault();changeTab(target);tabButtons[target].focus();}
  });
  const search=input('搜索连接',{onInput:value=>{query=value;pageNumber=1;render();}}),columnPanel=el('details',undefined,'monitor-columns'),columnTitle=el('summary','列设置'),pause=button('暂停刷新',()=>{auto=!auto;reader.setEnabled(auto);tracker.resetRates();render();}),refresh=button('刷新',()=>readOnce()),closeAll=button('关闭全部',event=>{if(!busy&&fresh&&!client.unauthorized)dialog.show('关闭全部连接','将关闭网关当前的全部活动连接，确认继续吗？',()=>perform('/connections'),event.currentTarget);});
  columnPanel.append(columnTitle);ui.head.append(pause,refresh);ui.toolbar.append(tabs);closeAll.classList.add('monitor-danger');closeAll.title='关闭全部活动连接，不受当前筛选限制';
  const stats=el('div',undefined,'monitor-metrics monitor-toolbar-stats'),card=el('section',undefined,'glass monitor-card');ui.root.append(card);
  card.id='connections-table-panel';card.setAttribute('role','tabpanel');
  const labels={host:'目标地址',dl:'下载',ul:'上传',dlSpeed:'下载速率',ulSpeed:'上传速率',chains:'代理链',rule:'匹配规则',active:'最近活动',source:'来源',inbound:'入站'};
  for(const [key,label]of Object.entries(labels)){const control=el('input');control.type='checkbox';control.checked=columns[key];control.addEventListener('change',()=>{columns[key]=control.checked;try{localStorage.setItem('conns_cols',JSON.stringify({...stored,...columns}));}catch{}list.columns(definitions());render();});columnPanel.append(field(label,control));}
  const filterToggle=button('列筛选',()=>{showFilters=!showFilters;list.setFiltersVisible(showFilters);updateFilterToggle();},'btn btn-ghost');filterToggle.setAttribute('aria-expanded','false');
  const list=table({columns:definitions(),onSort:key=>{direction=sort===key?-direction:-1;sort=key;render();},onFilter:(key,value)=>{filters[key]=value;pageNumber=1;render();},filters,key:row=>row.id+(row.closedAt?':'+row.closedAt:'')});
  list.setFiltersVisible(showFilters);
  const pagination=pager((page,size)=>{pageNumber=page;pageSize=size;render();}),tools=el('div',undefined,'layout-toolbar layout-table-tools');tools.append(search,filterToggle,columnPanel,closeAll);card.append(tools,list.wrap,pagination.root);
  ui.toolbar.append(stats);
  function updateFilterToggle(){
    const activeCount=Object.values(filters).filter(value=>String(value??'').trim()!=='').length;
    filterToggle.textContent=activeCount?'列筛选 ('+activeCount+')':'列筛选';
    filterToggle.setAttribute('aria-expanded',String(showFilters));
    filterToggle.classList.toggle('is-active',showFilters||activeCount>0);
    filterToggle.title=activeCount?'当前有 '+activeCount+' 个筛选条件':'展开或收起列筛选';
  }
  function definitions(){
    const action={key:'actions',label:tab==='active'?'操作':'状态',sortable:false,value:()=>tab==='active'?'关闭':'已关闭'};
    if(tab==='active')Object.assign(action,{accessible:row=>'关闭连接 '+row.id,action:row=>{if(fresh&&!busy)perform('/connections/'+encodeURIComponent(row.id));},disabled:()=>busy||!fresh||client.unauthorized});
    return [...Object.keys(columns).filter(key=>columns[key]).map(key=>{
      const copyValue=async row=>{const ok=await copy(connectionValues[key](row));showToast(ok?'已复制。':'复制失败，请选择文字复制。',{tone:ok?'success':'error'});};
      if(key==='source')return {key,label:labels[key],filter:true,action:copyValue,
        value:row=>formatSourceDisplay(row.metadata.sourceIP||'?',row.metadata.sourcePort,recordLabels(row.metadata.sourceIP,row)),
        secondary:row=>recordName(row.metadata.sourceIP,row)?connectionValues.source(row):'',
        title:row=>formatSourceTitle(row.metadata.sourceIP||'?',row.metadata.sourcePort,recordLabels(row.metadata.sourceIP,row)),
        filterOptions:()=>deviceFilterOptions(data[tab],row=>row.metadata.sourceIP),
        accessory:()=>remarkTools.control(row=>canEditRecord(row.metadata.sourceIP,row)?row.metadata.sourceIP:'',row=>row.closedAt==null),
      };
      const filter=['host','chains','rule','inbound'].includes(key);
      return {key,label:labels[key],filter,numeric:['dl','ul','dlSpeed','ulSpeed','active'].includes(key),value:row=>key==='dl'||key==='ul'?bytes(connectionValues[key](row)):key.endsWith('Speed')?bytes(connectionValues[key](row))+(connectionValues[key](row)==null?'':'/s'):key==='active'?duration(Date.now()-(row.closedAt??row.lastActive)):connectionValues[key](row)||'—',title:row=>key==='active'?date(row.closedAt??row.lastActive):String(connectionValues[key](row)??'—'),action:filter?copyValue:undefined};
    }),action];
  }
  function changeTab(value){if(tab===value)return;tab=value;pageNumber=1;list.columns(definitions());render();}
  function render(){
    if(client.disposed)return;
    activeTab.textContent='活动（'+data.active.length+'）';closedTab.textContent='已关闭（'+data.closed.length+'）';
    for(const [key,control] of Object.entries(tabButtons)){const selected=key===tab;control.classList.toggle('active',selected);control.setAttribute('aria-selected',String(selected));control.tabIndex=selected?0:-1;}
    card.setAttribute('aria-labelledby',tabButtons[tab].id);updateFilterToggle();
    pause.textContent=auto?'暂停刷新':'恢复刷新';pause.setAttribute('aria-pressed',String(!auto));closeAll.disabled=busy||!fresh||!loaded||client.unauthorized;refresh.disabled=busy;
    const rows=filterConnections(data[tab],{query,filters,sort,direction,remarks:getClientRemarks()}),selection=pagination.update(rows,pageNumber,pageSize);pageNumber=selection.page;
    const down=rows.reduce((sum,row)=>sum+row.download,0),up=rows.reduce((sum,row)=>sum+row.upload,0),rates=rows.some(row=>row.dlSpeed!=null)?rows.reduce((sum,row)=>sum+number(row.dlSpeed),0):null;
    metrics(stats,[['当前筛选',rows.length+' 条'],['下载',bytes(down)],['上传',bytes(up)],['下载速率',tab==='active'?bytes(rates)+(rates==null?'':'/s'):'—']]);
    list.render(selection.rows,{sort,direction});
  }
  function readOnce(){reader.setEnabled(true);}
  async function perform(path){
    if(busy||!fresh||client.unauthorized||client.disposed)return;busy=true;client.suspend();render();
    try{await client.request(path,{method:'DELETE'});if(!client.disposed)showToast(path==='/connections'?'已关闭全部连接。':'关闭请求已完成。',{tone:'success'});}
    catch(error){if(!client.disposed&&!error.unauthorized)showToast('关闭未完成：'+(error.name==='AbortError'?'响应未确认，请刷新核对。':error.message),{tone:'error'});}
    finally{busy=false;if(!client.disposed){render();client.resume();if(!client.unauthorized&&!auto)readOnce();}}
  }
  const reader=client.poll('/connections',value=>{data=tracker.update(value);loaded=fresh=true;if(!auto)reader.setEnabled(false);if(ui.status.dataset.readError==='true')ui.message('');render();},{interval:1000,onError:error=>{fresh=false;ui.message(error.message);ui.status.dataset.readError='true';render();}});
  const remarkTools=mountRemarkTools({onUnauthorized,neighborLookup:true,knownIps:()=>[...data.active,...data.closed].map(row=>row.metadata.sourceIP),onChange:render});
  ui.toolbar.append(remarkTools.manage);
  render();
  return {expire(){client.expire();},refresh(){tracker.resetRates();client.refresh();remarkTools.refresh();readOnce();},dispose(){remarkTools.dispose();client.dispose();dialog.dispose();host.replaceChildren();}};
}
