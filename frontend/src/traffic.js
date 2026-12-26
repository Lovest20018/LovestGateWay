import {monitorClient} from './monitor-client.js';
import {bytes,date,csv,number,rateWindow} from './monitor-model.js';
import {trafficRanges,selectedTrafficRange,switchTrafficRange,trafficView,filterTraffic,aggregateTraffic,sortTraffic,trafficValues,transport,sniff} from './traffic-model.js';
import {canEditRecord,deviceFilterOptions,getClientDeviceIndex,getClientRemarks,mountRemarkTools,recordName} from './client-remarks.js';
import {el,button,input,select,field,page,table,pager,confirmation,download,metrics,sparkline,streamStatus,actionMenu} from './monitor-view.js';
import {showToast} from './feedback.js';

export function mountTraffic(host,{initialInfo,onUnauthorized=()=>{}}={}) {
  const ui=page(host,'traffic-page','流量记录'),filters={},rates=rateWindow(),expanded=new Set(),dialog=confirmation(ui.root),supported=initialInfo?.features?.net_rec!==false;
  let rows=[],view='domain',query='',range=selectedTrafficRange(),sort='total',direction=-1,pageNumber=1,pageSize=20,auto=true,busy=false,loaded=false,totals=null,currentRate={down:null,up:null},stored={},showFilters=false,ratesOpen=false;
  const columns={ts:true,last_seen:true,client:true,transport:true,domain:true,sniff:true,inbound:true,conns:true,down:true,up:true};
  try{stored=JSON.parse(localStorage.getItem('traffic_cols')||'{}');for(const key of Object.keys(columns))if(typeof stored[key]==='boolean')columns[key]=stored[key];}catch{}
  const client=monitorClient({onUnauthorized,onPause:()=>{rates.reset();currentRate={down:null,up:null};dialog.dispose();render();},onResume:()=>{rates.reset();currentRate={down:null,up:null};}});
  const viewOptions=[['domain','按域名'],['client','按设备'],['full','完整记录']],viewTabs=el('div',undefined,'page-tabs monitor-view-tabs'),viewButtons=new Map();
  viewTabs.setAttribute('role','tablist');viewTabs.setAttribute('aria-label','流量视图');
  for(const [key,label]of viewOptions){const control=button(label,()=>changeView(key));control.setAttribute('role','tab');viewButtons.set(key,control);viewTabs.append(control);}
  viewTabs.addEventListener('keydown',event=>{
    const keys=viewOptions.map(row=>row[0]),index=keys.indexOf(view),next={ArrowLeft:keys[(index-1+keys.length)%keys.length],ArrowRight:keys[(index+1)%keys.length],Home:keys[0],End:keys.at(-1)}[event.key];
    if(next){event.preventDefault();changeView(next);viewButtons.get(next).focus();}
  });
  function changeView(value){if(view===value)return;view=value;sort=value==='full'?'ts':'total';direction=-1;pageNumber=1;expanded.clear();list.columns(definitions());render();}
  const search=input('搜索流量记录',{onInput:value=>{query=value;pageNumber=1;render();}});
  const rangeSummary=el('small',undefined,'monitor-range-summary');
  const rangeControl=select('流量时间范围',trafficRanges,value=>{
    range=value;pageNumber=1;rows=[];expanded.clear();loaded=false;
    rangeSummary.textContent='正在读取区间流量…';
    switchTrafficRange(stream,value);render();
  },range);
  const pause=button('暂停刷新',()=>{auto=!auto;stream.setEnabled(auto);render();}),refresh=button('重新连接',()=>client.refresh()),clear=button('清空记录',event=>{if(!busy&&loaded&&!client.unauthorized)dialog.show('清空流量记录','将清空流量记录和累计统计，确认继续吗？',clearRecords,event.currentTarget);}),exports=actionMenu('导出流量记录',[['csv-filtered','CSV · 当前筛选'],['csv-all','CSV · 区间全部'],['json-filtered','JSON · 当前筛选'],['json-all','JSON · 区间全部']],exportData);clear.classList.add('monitor-danger');
  ui.head.append(pause,refresh);ui.toolbar.append(viewTabs,search,rangeControl);
  const overview=el('section',undefined,'glass monitor-overview'),overviewRow=el('div',undefined,'monitor-overview-row'),stats=el('div',undefined,'monitor-metrics monitor-summary-strip'),rateToggle=button('展开速率图',()=>{ratesOpen=!ratesOpen;render();},'btn btn-ghost monitor-rate-toggle'),graphs=el('div',undefined,'monitor-rate-graphs'),card=el('section',undefined,'glass monitor-card'),columnPanel=el('details',undefined,'monitor-columns');
  rateToggle.setAttribute('aria-expanded','false');overviewRow.append(stats,rateToggle);overview.append(overviewRow,rangeSummary,graphs);columnPanel.append(el('summary','完整记录列设置'));
  const labels={ts:'开始时间',last_seen:'最近活动',client:'客户端',transport:'传输/端口',domain:'域名',sniff:'嗅探',inbound:'入站',conns:'连接数',down:'下载',up:'上传',total:'总流量',clients:'客户端数'};
  for(const key of Object.keys(columns)){const control=el('input');control.type='checkbox';control.checked=columns[key];control.addEventListener('change',()=>{columns[key]=control.checked;try{localStorage.setItem('traffic_cols',JSON.stringify({...stored,...columns}));}catch{}if(view==='full')list.columns(definitions());render();});columnPanel.append(field(labels[key],control));}
  const filterToggle=button('列筛选',()=>{showFilters=!showFilters;list.setFiltersVisible(showFilters&&view==='full');updateFilterToggle();},'btn btn-ghost');filterToggle.setAttribute('aria-expanded','false');
  const tools=el('div',undefined,'layout-toolbar layout-table-tools');tools.append(filterToggle,columnPanel,exports,clear);card.append(tools);ui.root.append(overview,card);
  const display=row=>recordName(row.client,row)||row.client||'-';
  function definitions(){
    const keys=view==='full'?Object.keys(columns).filter(key=>columns[key]):view==='domain'?['domain','down','up','total','clients','conns','last_seen']:['client','down','up','total','conns','last_seen'];
    const definitions=keys.map(key=>{
      if(key==='client')return {key,label:labels[key],filter:view==='full',value:row=>display(row),title:row=>row.clients?.join(' · ')||row.client,
        filterOptions:()=>deviceFilterOptions(rows,row=>row.client),accessory:()=>remarkTools.control(row=>canEditRecord(row.client,row)?row.client:'')};
      if(key==='clients')return {key,label:labels[key],numeric:true,value:row=>row.members.length};
      return {key,label:labels[key],filter:view==='full'&&['domain','transport','sniff','inbound'].includes(key),numeric:['conns','down','up','total'].includes(key),value:row=>['down','up','total'].includes(key)?bytes(trafficValues[key](row)):['ts','last_seen'].includes(key)?date(row[key]):key==='inbound'?row.inbound.join(' / '):key==='sniff'?sniff(row):key==='transport'?transport(row):row[key]??'—'};
    });
    if(view!=='full')definitions.push({key:'details',label:'详情',sortable:false,value:row=>expanded.has(row.key)?'收起':'展开',action:row=>{if(expanded.has(row.key))expanded.delete(row.key);else expanded.add(row.key);render();},accessible:row=>(expanded.has(row.key)?'收起 ':'展开 ')+(view==='client'?display(row):row.domain)});
    return definitions;
  }
  const list=table({columns:definitions(),filters,onSort:key=>{direction=sort===key?-direction:-1;sort=key;render();},onFilter:(key,value)=>{filters[key]=value;pageNumber=1;render();},key:row=>row.key,expansion:row=>{
    if(!expanded.has(row.key))return null;const detail=el('div',undefined,'monitor-detail-list');
    if(view==='domain'){
      detail.append(el('strong','客户端'));
      for(const member of row.members){
        const ip=member.client;
        const badge=el('span',undefined,'monitor-client-badge'),name=el('span',display(member)),edit=remarkTools.control();
        name.title=member.clients.join(' · ');edit.update(canEditRecord(ip,member)?ip:'');badge.append(name,edit.node);detail.append(badge);
      }
    }
    else {detail.append(el('strong','访问域名'));for(const [name,total]of row.domains.slice(0,100))detail.append(el('span',name+' · '+bytes(total)));if(row.domains.length>100)detail.append(el('small','仅展开前 100 个域名，完整数据可导出。'));}return detail;
  }}),pagination=pager((page,size)=>{pageNumber=page;pageSize=size;render();},{size:20});card.append(list.wrap,pagination.root);
  list.setFiltersVisible(showFilters&&view==='full');
  function filtered(){return filterTraffic(rows,{query,filters:view==='full'?filters:{},remarks:getClientRemarks()});}
  function updateFilterToggle(){
    const activeCount=view==='full'?Object.values(filters).filter(value=>String(value??'').trim()!=='').length:0;
    filterToggle.hidden=view!=='full';filterToggle.disabled=!supported;
    filterToggle.textContent=activeCount?'列筛选 ('+activeCount+')':'列筛选';
    filterToggle.setAttribute('aria-expanded',String(showFilters));
    filterToggle.classList.toggle('is-active',showFilters||activeCount>0);
    filterToggle.title=activeCount?'当前有 '+activeCount+' 个筛选条件':'展开或收起列筛选';
  }
  function render(){
    rangeControl.disabled=!supported||busy||!auto;
    if(client.disposed)return;
    list.setFiltersVisible(showFilters&&view==='full');
    updateFilterToggle();
    for(const [key,control]of viewButtons){const selected=key===view;control.classList.toggle('active',selected);control.setAttribute('aria-selected',String(selected));control.tabIndex=selected?0:-1;}
    columnPanel.hidden=!supported||view!=='full';pause.textContent=auto?'暂停刷新':'恢复刷新';pause.setAttribute('aria-pressed',String(!auto));clear.disabled=busy||!loaded||client.unauthorized||!supported;pause.disabled=!supported;refresh.disabled=busy||!supported;exports.disabled=!loaded;
    const selected=filtered(),deviceIndex=getClientDeviceIndex(),remarks=getClientRemarks();
    const grouped=aggregateTraffic(selected,view,deviceIndex);
    const ordered=sortTraffic(grouped,sort,direction,remarks,deviceIndex),selection=pagination.update(ordered,pageNumber,pageSize);pageNumber=selection.page;list.render(selection.rows,{sort,direction});
    metrics(stats,[['累计下载',totals?bytes(totals.downloadTotal):'—'],['累计上传',totals?bytes(totals.uploadTotal):'—'],['当前筛选',selected.length+' 条'],['筛选流量',bytes(selected.reduce((sum,row)=>sum+row.down+row.up,0))]]);
    rateToggle.textContent=ratesOpen?'收起速率图':'展开速率图';rateToggle.setAttribute('aria-expanded',String(ratesOpen));graphs.hidden=!ratesOpen;
    if(ratesOpen)graphs.replaceChildren(...['down','up'].map(key=>{const card=el('div',undefined,'monitor-rate-card');card.append(el('span',key==='down'?'下载速率':'上传速率'),el('strong',bytes(currentRate[key])+(currentRate[key]==null?'':'/s')),sparkline(rates.history[key]));return card;}));
  }
  async function clearRecords(){
    if(busy||client.unauthorized||client.disposed)return;busy=true;client.suspend();render();
    const pending=showToast('正在清空记录…',{tone:'info',duration:Infinity}),finish=(text,tone,duration)=>pending?pending.update({text,tone,duration}):showToast(text,{tone,duration});
    try{
      const result=await client.request('/sniffbox/traffic/clear',{method:'POST'});
      if(client.disposed){pending?.dismiss();return;}
      if(result?.cleared!==true)throw Error('清空结果未确认，请重新连接核对。');
      rows=[];loaded=false;expanded.clear();rangeSummary.textContent='';totals=null;currentRate={down:null,up:null};rates.reset();finish('流量记录已清空。','success',2600);
    }
    catch(error){
      if(client.disposed||error.unauthorized)pending?.dismiss();
      else finish('清空未完成：'+(error.name==='AbortError'?'响应未确认，请重新连接核对。':error.message),'error',5200);
    }
    finally{busy=false;if(!client.disposed){render();client.resume();}}
  }
  function exportData(value){
    if(!loaded||busy)return;
    // Both export scopes use this range. Device rows include every contributing raw address.
    const remarks=getClientRemarks(),[format,scope]=value.split('-'),source=scope==='all'?rows:filtered(),index=getClientDeviceIndex(),items=sortTraffic(aggregateTraffic(source,view,index),sort,direction,remarks,index),stamp=new Date().toISOString().replace(/[-:]/g,'').slice(0,15);
    if(format==='json'){
      const records=items.map(({key,...row})=>Object.hasOwn(row,'client')?{...row,client_remark:recordName(row.client,row,remarks)}:row);
      download(JSON.stringify(records,null,2),'traffic-'+range+'-'+stamp+'.json','application/json');return;
    }
    const keys=view==='full'?Object.keys(columns).filter(key=>columns[key]||key==='client'):view==='domain'?['domain','down','up','total','clients','conns','last_seen']:['client','down','up','total','conns','last_seen'];
    const definition=keys.map(key=>({label:key,value:row=>key==='clients'?row.clients.join(' '):['ts','last_seen'].includes(key)?(row[key]?new Date(row[key]).toISOString():''):key==='sniff'?row.sniff.join(' '):key==='inbound'?row.inbound.join(' '):key==='transport'?transport(row):key==='total'?row.down+row.up:row[key]}));
    if(view!=='domain')definition.push({label:'client_device_id',value:row=>row.client_device_id??''});
    if(view!=='domain')definition.splice(keys.indexOf('client')+1,0,{label:'client_remark',value:row=>recordName(row.client,row,remarks)});
    if(view==='client')definition.push({label:'clients',value:row=>row.clients.join(' ')},{label:'top_domains',value:row=>row.domains.map(([name,total])=>name+':'+total).join(' ')});
    if(view==='full'&&columns.sniff)definition.push({label:'head',value:row=>row.head});download(csv(items,definition),'traffic-'+range+'-'+stamp+'.csv','text/csv;charset=utf-8');
  }
  const badge=streamStatus();ui.titles.append(badge.node);
  const stream=client.stream(()=>'/sniffbox/traffic/view/sse?range='+range,raw=>{
    const next=trafficView(JSON.parse(raw),range);
    rows=next.rows;loaded=true;
    rangeSummary.textContent=next.summary;
    ui.message('');render();
  },{enabled:supported,onState:state=>{ui.root.dataset.stream=state;badge.update(state);},onError:error=>ui.message(error.message)});
  client.poll('/sniffbox/traffic/total',value=>{if(typeof value?.downloadTotal!=='number'||typeof value?.uploadTotal!=='number')throw Error('累计流量响应无效。');totals={downloadTotal:number(value.downloadTotal),uploadTotal:number(value.uploadTotal)};currentRate=rates.sample(totals.downloadTotal,totals.uploadTotal);render();},{interval:3000,enabled:supported,onError:error=>ui.message(error.message)});
  const remarkTools=mountRemarkTools({onUnauthorized,knownIps:()=>rows.map(row=>row.client),onChange:render});
  ui.toolbar.append(remarkTools.manage);remarkTools.manage.classList.add('monitor-toolbar-end');
  if(!supported){ui.message('流量记录未启用，请在网关设置中开启流量采集。');overview.hidden=true;card.hidden=true;columnPanel.hidden=true;badge.update('closed');}
  render();
  return {expire(){client.expire();},refresh(){rates.reset();client.refresh();remarkTools.refresh();},dispose(){remarkTools.dispose();client.dispose();dialog.dispose();host.replaceChildren();}};
}
