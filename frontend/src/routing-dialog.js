import {categories,sources,version,libraryRows,describeSet,availability,addCatalogRules,inspectRouting,customSpec} from './routing-library.js';
import {isUsableGroupName,safeName} from './editor-rules.js';
import {iconView} from './routing-icons.js';

export function routingDialog({el,button,doc,catalog,target,tab,members,defaultMember,commit}){
  const create=!target;
  const library=libraryRows(catalog);
  const chosen=new Set(),included=new Set([defaultMember]);
  let filter='',limit=36,customName=false;
  const dialog=el('dialog',{class:'ui-dialog application-dialog editor-dialog routing-dialog','aria-labelledby':'routing-title'});
  const search=el('input',{class:'input',type:'search','aria-label':'搜索服务或规则集',placeholder:'搜索服务、中文别名或标签，例如 迪士尼、openai'});
  const tabs=el('div',{class:'routing-tabs'});
  const filters=el('div',{class:'routing-tabs'});
  const grid=el('div',{class:'routing-grid'});
  const summary=el('div',{class:'routing-summary','aria-live':'polite'});
  const selected=el('div',{class:'routing-selected'});
  const preview=el('div',{class:'routing-preview'});
  const select=(label,choices)=>{
    const field=el('select',{class:'input','aria-label':label});
    for(const [value,text] of choices)field.append(el('option',{value,text}));
    field.value=choices[0][0];
    return field;
  };
  const name=el('input',{class:'input','aria-label':'策略组名称',placeholder:'选择服务自动填写'});
  const mode=select('运行模式',[['manual','手动选择'],['speedtest','自动测速'],['smart','智能测速']]);
  const memberBar=el('div',{class:'routing-tabs'});
  const source=select('规则来源',Object.entries(sources));
  const custom=el('input',{type:'url',class:'input',autocomplete:'off','aria-label':'自定义 MRS 文件地址',placeholder:'单个规则集的完整 https://…/file.mrs 地址'});
  const proxy=select('下载代理',[['','默认直连下载'],...members.filter(x=>x!=='REJECT').map(x=>[x,x])]);
  const position=select('插入位置',[['after-group','跟随本组，位于兜底前'],['top','置于所有手工规则之前']]);
  const action=button(create?'创建策略组':'确认添加',()=>{
    const plan=review();
    if(plan)commit(plan,dialog);
  },{class:'btn btn-brand'});
  const chip=(label,on,click)=>button(label,click,{class:'btn btn-sm editor-choice-chip'+(on?' is-selected':''),'aria-pressed':String(on)});
  function drawMembers(){
    memberBar.replaceChildren(...members.map(m=>chip(m,included.has(m),()=>{
      if(included.has(m))included.delete(m);else included.add(m);
      drawMembers();review();
    })));
  }
  function toolbar(){
    tabs.replaceChildren(...[['services','服务库'],['sets','规则集']].map(([id,label])=>chip(label+' '+library[id].length,id===tab,()=>{
      tab=id;filter='';limit=36;toolbar();draw();
    })));
    const choices=tab==='services'?categories:{geosite:'GeoSite',geoip:'GeoIP'};
    filters.replaceChildren(...Object.entries({'':'全部',...choices}).map(([id,label])=>chip(label,filter===id,()=>{
      filter=id;limit=36;toolbar();draw();
    })));
  }
  function syncName(){
    if(!create||customName)return;
    const first=chosen.values().next().value;
    const svc=library.services.find(s=>s.sets.includes(first));
    name.value=first?(svc?svc.name:first.split(':')[1]):'';
  }
  function changed(){
    syncName();draw();review();
  }
  function draw(){
    const term=search.value.trim().toLowerCase();
    const rows=library[tab].filter(r=>(!filter||r.category===filter)&&r.search.includes(term));
    grid.replaceChildren();
    for(const row of rows.slice(0,limit)){
      const active=row.sets.every(key=>chosen.has(key));
      const card=button('',()=>{
        for(const key of row.sets)if(active)chosen.delete(key);else chosen.add(key);
        const focused=card===document.activeElement;
        changed();
        if(focused)Array.from(grid.children).find(item=>item.dataset.routingName===row.name)?.focus({preventScroll:true});
      },{class:'routing-card','aria-pressed':String(active),'data-routing-name':row.name});
      const title=el('strong',{class:'routing-card-title'});
      if(tab==='services')title.append(iconView(el,row.name));
      title.append(el('span',{text:(active?'✓ ':'')+row.name}));
      card.append(title);
      for(const key of row.sets){
        const ok=availability(key,source.value,library.local);
        card.append(el('small',{text:(tab==='services'?key+' · ':'')+describeSet(key,library.local)+(ok?'':' · 当前来源未核实')}));
      }
      grid.append(card);
    }
    if(!rows.length)grid.append(el('p',{class:'subtext',text:'没有匹配项，请更换关键词或分类。'}));
    if(rows.length>limit)grid.append(button('显示更多（剩余 '+(rows.length-limit)+'）',()=>{limit+=36;draw();},{class:'btn btn-ghost'}));
  }
  function review(){
    action.disabled=true;
    preview.replaceChildren();selected.replaceChildren();
    proxy.hidden=source.value==='local';
    custom.hidden=source.value!=='custom';
    summary.textContent='已选 '+chosen.size+' 个规则集';
    for(const key of chosen){
      selected.append(button(key+' ×',()=>{chosen.delete(key);changed();},{class:'btn btn-sm btn-ghost','aria-label':'移除 '+key}));
    }
    const warn=text=>preview.append(el('p',{class:'routing-warning',text}));
    if(!chosen.size)return;
    if(source.value==='custom'&&(chosen.size!==1||!customSpec(custom.value,[...chosen][0]))){
      warn('请选择一个标签，并填写不含用户名、密码和片段的 HTTP(S) .mrs 文件地址。');return;
    }
    const missing=[...chosen].filter(k=>!availability(k,source.value,library.local));
    if(missing.length){
      warn((source.value==='local'?'本机未确认标签':'上游清单缺少文件')+' '+missing.join('、')+'。请切换来源或移除该项。');
      return;
    }
    const group=target||name.value.trim();
    if(create){
      if(!isUsableGroupName(group)||doc['node-groups'].some(row=>safeName(row.name)===group)){
        warn('请填写有效且不重复的策略组名称。');return;
      }
      if(!included.size){warn('请至少选择一个成员。');return;}
    }
    const staged={rules:structuredClone(doc.rules),'node-groups':doc['node-groups']};
    const args=[[...chosen],source.value,group,proxy.value,position.value,library.local,custom.value];
    const result=addCatalogRules(staged,...args);
    summary.textContent+=' · 新增 '+result.added+' 条规则、'+result.providers.length+' 个提供商 · 跳过 '+result.skipped+' 条重复';
    if(!result.added)return;
    preview.append(el('pre',{text:result.lines.join('\n')}));
    if(source.value==='custom')warn('自定义 MRS 内容未经核实，请确保其与标签和域名或 IP 类型一致。');
    else if(source.value!=='local')preview.append(el('small',{text:'已核对打包时的上游文件清单，实际下载取决于网关网络。'}));
    const after=inspectRouting(staged,catalog);
    const added=new Set(result.lines);
    const before=inspectRouting(doc,catalog);
    const prior=new Set(before.entries.flatMap(e=>(before.issuesById.get(e.id)||[]).map(i=>e.parsed.trimmed+'|'+i.code)));
    for(const entry of after.entries){
      for(const issue of after.issuesById.get(entry.id)||[]){
        if(!added.has(entry.parsed.trimmed)&&prior.has(entry.parsed.trimmed+'|'+issue.code))continue;
        if(['routeOverlap','routeConflict','duplicate','afterMatch'].includes(issue.code))warn(entry.parsed.trimmed+' · '+issue.message);
      }
    }
    action.disabled=false;
    return {args,group,mode:mode.value,include:[...included]};
  }
  name.oninput=()=>{customName=!!name.value.trim();syncName();review();};
  search.oninput=()=>{limit=36;grid.scrollTop=0;draw();};
  source.onchange=()=>{draw();review();};
  proxy.onchange=position.onchange=review;
  custom.oninput=review;
  const catalogPane=el('div',{class:'routing-catalog'},[tabs,search,filters,grid]);
  const planPane=el('div',{class:'routing-plan'},[selected]);
  const body=el('div',{class:'ui-dialog-body routing-body'},[catalogPane,planPane]);
  if(create){
    drawMembers();
    planPane.append(el('div',{class:'routing-fields'},[name,mode]),el('strong',{text:'策略组成员'}),memberBar);
  }
  planPane.append(el('div',{class:'routing-fields'},[source,proxy,position]),custom,preview,
    el('small',{class:'subtext',text:'Bettbox '+version+' · 条数及包含关系来自目录快照。本机状态以最近读取的 GEO 库为准。'}));
  dialog.append(el('h2',{id:'routing-title',text:create?'从服务库创建策略组':'添加到「'+target+'」'}),body,
    el('div',{class:'ui-dialog-footer dialog-actions'},[summary,button('取消',()=>dialog.close()),action]));
  toolbar();draw();review();
  return {dialog,search};
}
