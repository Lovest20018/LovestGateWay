import {generic,flags,iconView} from './routing-icons.js';
import {libraryRows} from './routing-library.js';

const services=libraryRows({}).services.map(s=>({id:s.name,title:s.name,search:s.search}));
const symbols=Object.entries(generic).map(([id,title])=>({id,title:title.split(' ')[1],search:(id+' '+title).toLowerCase()}));

export function picker({el,button,row,role,choose}){
  const dialog=el('dialog',{class:'ui-dialog application-dialog editor-dialog routing-icon-dialog','aria-label':'更换图标'});
  const search=el('input',{class:'input',type:'search',placeholder:'搜索服务、地区、国家代码或通用图标','aria-label':'搜索图标'});
  const options=el('div',{class:'routing-icon-options'});
  const list=role==='node'?[...flags,...services,...symbols]:[...services,...flags,...symbols];
  function draw(){
    const term=search.value.trim().toLowerCase();
    options.replaceChildren();
    for(const item of list){
      if(!item.search.includes(term))continue;
      const entry=button('',()=>choose(item.id,dialog),{class:'routing-card','aria-label':item.title,'aria-pressed':String(item.id===row['x-lovest-icon'])});
      entry.append(iconView(el,item.id),el('span',{text:item.title}));
      options.append(entry);
    }
    if(!options.children.length)options.append(el('p',{text:'未找到图标，试试地区代码或英文名。'}));
    options.scrollTop=0;
  }
  search.oninput=draw;
  draw();
  dialog.append(el('h2',{text:'更换图标 · '+(row.name||'未命名组')}),
    el('div',{class:'ui-dialog-body routing-body'},[search,options,el('small',{class:'subtext',text:'图标来自 Simple Icons、flag-icons 和本地设计。只更改显示，不修改组名。'})]),
    el('div',{class:'ui-dialog-footer dialog-actions'},[button('恢复自动匹配',()=>choose('',dialog)),button('取消',()=>dialog.close())]));
  return {dialog,search};
}
