import {monitorClient} from './monitor-client.js';
import {categories,regionTests} from './region-catalog.js';
import {runRegionTest,probePool} from './region-engine.js';
import {el,button,input,page,copy,download,actionMenu} from './monitor-view.js';
import {isRegionIp,maskRegionIps} from './region-privacy.js';
import {createProgressTask,showToast} from './feedback.js';
import {showDialog} from './dialog.js';

const categoryNames={basic:'基础信息',ai:'人工智能',global:'全球服务',na:'北美',eu:'欧洲',hk:'香港',tw:'台湾',jp:'日本'},stateNames={yes:'可用',no:'不可用',partial:'部分可用',info:'信息',fail:'失败',waiting:'待检测',running:'检测中'};
export function mountRegion(host,{onUnauthorized=()=>{}}={}) {
  const ui=page(host,'region-page','区域检测'),results=new Map(),tiles=new Map(),groups=[],flashTimers=new Map();
  const detail=el('dialog',undefined,'ui-dialog region-detail-dialog'),detailHeader=el('header',undefined,'ui-dialog-header'),detailTitle=el('h2'),detailBody=el('div',undefined,'ui-dialog-body'),detailFields=el('dl',undefined,'region-detail-fields'),raw=el('details'),rawText=el('pre'),detailFooter=el('div',undefined,'ui-dialog-footer dialog-actions');
  let controller=null,runId=0,busy=false,done=0,failed=0,timedOut=0,total=0,masked=true,onlyUnlocked=false,query='',disposed=false,activeRun=null;
  const client=monitorClient({onUnauthorized,onPause:reason=>{if(reason!=='disposed'&&busy){stop(reason==='unauthorized'?'登录已失效，检测已停止；重新登录后请手动开始。':'页面已隐藏，检测已停止。');}}});
  const runAll=button('检测全部',()=>start(regionTests,{scope:'all'})),mask=button('显示 IP',()=>{masked=!masked;render();}),unlocked=button('仅看可用',()=>{onlyUnlocked=!onlyUnlocked;render();}),search=input('搜索检测项目',{onInput:value=>{query=value;render();}}),copyReport=button('复制报告',async()=>{const ok=await copy(report());showToast(ok?'报告已复制。':'复制失败，请导出报告。',{tone:ok?'success':'error'});}),exportReport=button('导出报告',()=>download(report(),'region-report-'+new Date().toISOString().replace(/:/g,'-')+'.txt'));
  const reports=actionMenu('报告',[['copy','复制报告'],['export','导出报告']],action=>(action==='copy'?copyReport:exportReport).click());
  ui.head.append(runAll);ui.toolbar.append(search,unlocked,mask,reports);
  const help=el('details',undefined,'region-help'),helpTitle=el('summary','检测说明');help.append(helpTitle,el('p','检测使用当前网关出口。服务规则和网络状况可能影响结果，可展开详情核对。','monitor-hint'));ui.toolbar.append(help);
  detailTitle.id='region-detail-title';detail.setAttribute('aria-labelledby',detailTitle.id);
  raw.append(el('summary','原始结果'),rawText);detailBody.append(detailFields,raw);
  detailFooter.append(button('关闭',()=>detail.close(),'btn btn-ghost'));detailHeader.append(detailTitle);
  detail.append(detailHeader,detailBody,detailFooter);ui.root.append(detail);
  for(const category of categories){
    const section=el('details',undefined,'monitor-region-section'),head=el('summary',undefined,'monitor-region-head'),grid=el('div',undefined,'monitor-region-grid'),count=el('span',undefined,'monitor-region-count');
    const run=button('检测此组',event=>{event.preventDefault();event.stopPropagation();section.open=true;if(activeRun?.scope==='group'&&activeRun.category===category){stop('检测已停止。',{toast:true});return;}start(regionTests.filter(test=>test.cat===category),{scope:'group',category});},'btn btn-ghost');
    const progress=el('span',undefined,'monitor-region-progress'),progressFill=el('span',undefined,'monitor-region-progress-fill');progress.append(progressFill);progress.hidden=true;
    section.open=['basic','ai','global'].includes(category);head.append(el('h2',categoryNames[category]),count,run,progress);section.append(head,grid);ui.root.append(section);
    groups.push({category,section,run,count,progress,progressFill,filterKey:'',visible:true});
    for(const test of regionTests.filter(test=>test.cat===category)){
      const tile=el('article',undefined,'monitor-region-tile'),top=el('div',undefined,'monitor-region-tile-head'),name=el('h3',test.name),state=el('span',stateNames.waiting,'monitor-region-state'),label=el('p',undefined,'monitor-region-label'),region=el('small'),actions=el('div',undefined,'monitor-actions');
      state.dataset.state='waiting';
      const runTile=button('检测',()=>start([test],{scope:'single',test}),'btn btn-ghost monitor-region-btn'),details=button('详情',event=>showDetail(test,event.currentTarget),'btn btn-ghost monitor-region-btn');
      runTile.setAttribute('aria-label','检测 '+test.name);details.setAttribute('aria-label',test.name+'详情');actions.append(runTile,details);
      let copyIP;
      if(['ip','udp-ip'].includes(test.id)){
        copyIP=button('复制 IP',async()=>{const address=exportIp(results.get(test.id));if(!masked&&address){const ok=await copy(address);showToast(ok?'IP 已复制。':'复制失败，请选择文字复制。',{tone:ok?'success':'error'});}},'btn btn-ghost monitor-region-btn');
        actions.append(copyIP);
      }
      top.append(name,state);tile.dataset.test=test.id;tile.append(top,label,region,actions);grid.append(tile);
      tiles.set(test.id,{test,tile,state,label,region,run:runTile,details,copyIP});
    }
  }
  function flash(testId){
    const view=tiles.get(testId);if(!view)return;
    const previous=flashTimers.get(testId);if(previous)clearTimeout(previous);
    view.tile.classList.remove('is-flash');void view.tile.offsetWidth;view.tile.classList.add('is-flash');
    flashTimers.set(testId,setTimeout(()=>{view.tile.classList.remove('is-flash');flashTimers.delete(testId);},900));
  }
  function stop(message='',{toast=false}={}){
    const info=activeRun;
    runId++;controller?.abort();controller=null;busy=false;activeRun=null;
    for(const [id,value]of results)if(value.state==='running')results.set(id,{...value,state:'waiting',label:'已停止，尚未得出结果'});
    if(info?.task)info.task.abort({completed:done,total,failed,timedOut});
    if(!disposed){
      if(toast&&message)showToast(message,{tone:'warn'});
      else if(message)ui.message(message);
      render();
    }
  }
  const present=value=>masked?maskRegionIps(value||''):value||'';
  const exportIp=value=>[value?.ip,value?.label].find(isRegionIp);
  function showDetail(test,trigger){
    const value=results.get(test.id);
    detailTitle.textContent=test.name+'详情';
    const fields=[['检测项',test.name],['状态',stateNames[value?.state]||'待检测'],['耗时',value?.ms!=null?value.ms+' ms':'—'],['地区',present(value?.region)||'—'],['结果说明',present(value?.label)||'—']];
    if(value?.ip&&value.ip!==value.label)fields.push(['出口 IP',present(value.ip)]);
    detailFields.replaceChildren(...fields.flatMap(([name,value])=>[el('dt',name),el('dd',value)]));
    rawText.textContent=present(value?[value.tooltip,value.extra?JSON.stringify(value.extra,null,2):''].filter(Boolean).join('\n'):'');
    raw.hidden=!rawText.textContent;raw.open=false;
    showDialog(detail,trigger);
  }
  function report(){return ['LovestGateWay 区域检测报告',new Date().toISOString(),...regionTests.map(test=>{const value=results.get(test.id);return test.name+'\t'+(stateNames[value?.state]||'待检测')+'\t'+present(value?.label)+'\t'+present(value?.region)+(value?.tooltip?'\t'+present(value.tooltip):'');})].join('\n');}
  function classify(result){if(result?.state!=='fail')return '';return /超时|timeout/i.test(result.label||'')?'timedOut':'failed';}
  function render(){
    if(disposed)return;runAll.disabled=busy||client.unauthorized;mask.textContent=masked?'显示 IP':'隐藏 IP';mask.setAttribute('aria-pressed',String(!masked));unlocked.setAttribute('aria-pressed',String(onlyUnlocked));
    for(const view of tiles.values()){
      const value=results.get(view.test.id),state=value?.state||'waiting';
      view.tile.dataset.state=state;view.state.dataset.state=state;view.state.textContent=stateNames[state]||state;view.run.textContent=state==='running'?'检测中…':'检测';
      view.label.textContent=state==='waiting'?'':present(value?.label);
      view.region.textContent=[present(value?.region),value?.ms!=null?value.ms+' ms':''].filter(Boolean).join(' · ');
      view.run.disabled=busy||client.unauthorized;view.details.disabled=!value;
      view.tile.hidden=!!query&&!view.test.name.toLowerCase().includes(query.toLowerCase())||onlyUnlocked&&view.test.cat!=='basic'&&!['yes','partial'].includes(state);
      if(view.copyIP){view.copyIP.disabled=masked||!exportIp(value);view.copyIP.title=masked?'先选择“显示 IP”再复制。':'';}
    }
    for(const group of groups){
      const active=activeRun?.scope==='group'&&activeRun.category===group.category&&busy;
      group.run.disabled=client.unauthorized||(busy&&!active);
      group.run.classList.toggle('is-active',active);
      group.run.textContent=active?'停止 '+done+'/'+total:'检测此组';group.run.setAttribute('aria-label',active?'停止检测此组':'检测此组');
      group.progress.hidden=!active;if(active)group.progressFill.style.transform='scaleX('+(total?Math.min(1,done/total):0)+')';
      const members=[...tiles.values()].filter(view=>view.test.cat===group.category),visible=members.some(view=>!view.tile.hidden),filterKey=query+'|'+onlyUnlocked,filtering=!!query||onlyUnlocked;
      group.section.hidden=!visible;
      if(filtering&&(!group.filtering||group.filterKey!==filterKey||!group.visible)){if(!group.filtering)group.savedOpen=group.section.open;if(visible)group.section.open=true;}else if(!filtering&&group.filtering)group.section.open=group.savedOpen;
      group.filtering=filtering;group.filterKey=filterKey;group.visible=visible;
      const complete=members.filter(view=>{const state=results.get(view.test.id)?.state;return state&&!['waiting','running'].includes(state);}).length;
      group.count.textContent=members.length+' 项'+(complete?' · 已检测 '+complete:'');
    }
  }
  async function start(tests,{scope='all',category=null,test=null}={}){
    if(busy||disposed||client.unauthorized)return;
    busy=true;done=0;failed=0;timedOut=0;total=tests.length;
    const id=++runId;controller=new AbortController();const signal=controller.signal,shared={};
    const task=scope==='all'?createProgressTask({title:'区域检测',total,onStop:()=>stop('')}):null;
    activeRun={id,scope,category,testId:test?.id,task};
    ui.message('');
    for(const item of tests)results.set(item.id,{id:item.id,state:'waiting',label:'等待检测'});
    render();
    const probe=probePool(async(body,requestSignal)=>{const result=await client.request('/sniffbox/probe',{method:'POST',body,signal:requestSignal,timeout:Math.min(120000,Math.max(15000,(body.timeoutMs||15000)+5000))});if(typeof result?.ok!=='boolean')throw Error('检测响应无效。');return result;});
    async function run(item){
      if(signal.aborted)return;
      const member=tests.some(row=>row.id===item.id);
      if(member){results.set(item.id,{id:item.id,state:'running',label:'正在检测…'});render();}
      let result;
      try{
        result=await runRegionTest(item,probe,signal,shared);
        if(item.id==='ip'&&isRegionIp(result.label)){shared.ip={ip:result.label,loc:result.region};result.ip=result.label;}
        if(item.id==='udp-ip'&&isRegionIp(result.label)&&result.label!==shared.ip?.ip){
          const address=result.label;const enrich=await Promise.allSettled([{url:'https://ipinfo.io/widget/demo/'+encodeURIComponent(address),headers:{Referer:'https://ipinfo.io/'},maxBody:16384},{url:'https://api.ipapi.is/?q='+encodeURIComponent(address),maxBody:32768}].map(body=>probe(body,signal)));
          result.tooltip=[result.tooltip,...enrich.filter(row=>row.status==='fulfilled'&&row.value.ok).map(row=>{try{return JSON.stringify(JSON.parse(row.value.body));}catch{return '';}})].filter(Boolean).join('\n');
        }
      }catch(error){
        if(signal.aborted||error.name==='AbortError'||error.unauthorized)return;
        result={id:item.id,name:item.name,state:'fail',label:error.message};
      }
      if(signal.aborted||id!==runId||disposed)return;
      results.set(item.id,result);
      if(member){
        done++;const issue=classify(result);if(issue==='failed')failed++;else if(issue==='timedOut')timedOut++;
        if(scope==='single'&&item.id===activeRun?.testId)flash(item.id);
        task?.update({completed:done,failed,timedOut});
      }
      render();
    }
    try{
      await run(regionTests.find(item=>item.id==='ip'));let index=0;const pending=tests.filter(item=>item.id!=='ip');
      await Promise.all(Array.from({length:Math.min(5,pending.length)},async()=>{while(!signal.aborted&&index<pending.length)await run(pending[index++]);}));
    }finally{
      if(id===runId&&!disposed){
        busy=false;controller=null;const info=activeRun;activeRun=null;const stopped=signal.aborted||client.unauthorized;
        if(info?.task){
          if(stopped)info.task.abort({completed:done,total,failed,timedOut});
          else info.task.complete({title:'区域检测',completed:done,total,failed,timedOut,summary:'检测已完成：'+done+' / '+total+(failed?' · 失败 '+failed:'')+(timedOut?' · 超时 '+timedOut:''),tone:failed>0?'error':timedOut>0?'warn':'good'});
        }
        if(info?.scope==='group'&&!stopped)showToast('检测完成：'+done+' / '+total+(failed?' · 失败 '+failed:'')+(timedOut?' · 超时 '+timedOut:''),{tone:failed>0?'error':timedOut>0?'warn':'success'});
        render();
      }
    }
  }
  render();return {expire(){client.expire();},refresh(){client.refresh();render();},dispose(){disposed=true;const task=activeRun?.task;stop('');if(task){task.abort({summary:'检测已停止。'});task.dismiss();}client.dispose();if(detail.open)detail.close();for(const timer of flashTimers.values())clearTimeout(timer);flashTimers.clear();host.replaceChildren();}};
}
