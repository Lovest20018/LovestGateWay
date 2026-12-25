import {localIcons} from './routing-icons-data.js';
import {libraryRows,categories} from './routing-library.js';

const services=libraryRows({}).services;
const known=new Map(services.map(s=>[s.name,s]));
const extras={'Disney+':'D+','中国大陆域名':'🌐','中国大陆 IP':'📍','非大陆常见网站':'🌍','综合广告与追踪域名':'🛡️'};
const common={hk:'香港 港区',tw:'台湾 台北',cn:'中国 大陆 内地',us:'美国 美区 洛杉矶 西雅图 纽约 美西 美东',jp:'日本 东京 大阪 日区',sg:'新加坡 狮城 新国',kr:'韩国 首尔 韩区',gb:'英国 伦敦 UK',mo:'澳门',de:'德国 法兰克福',au:'澳洲 澳大利亚 悉尼',ca:'加拿大 温哥华',nl:'荷兰 阿姆斯特丹',ru:'俄罗斯 莫斯科',fr:'法国 巴黎',tr:'土耳其 Türkiye'};
const regionName=lang=>typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(lang,{type:'region'}):null;
const zh=regionName('zh-CN'),en=regionName('en');
const flags=Object.keys(localIcons).filter(id=>id.startsWith('flag:')).map(id=>{
  const code=id.slice(5),upper=code.toUpperCase();
  const emoji=String.fromCodePoint(...[...upper].map(c=>127397+c.charCodeAt(0)));
  const title=common[code]?.split(' ')[0]||zh?.of(upper)||upper;
  const aliases=[emoji,code,zh?.of(upper),en?.of(upper),...(common[code]||'').split(' ')].filter(Boolean);
  return {id,title,emoji,aliases,search:aliases.join(' ').toLowerCase()};
});
const flagIndex=new Map(flags.map(f=>[f.id,f]));
const generic={'auto-select':'⚡ 自动选择','manual-select':'🎯 手动选择','fallback':'🛟 故障转移','direct':'🏠 直连','reject':'🛡️ 拦截','proxy':'🌐 代理','game':'🎮 游戏','media':'🎬 流媒体','ai':'🤖 AI'};
const choices=[
  ...services.map(s=>({id:s.name,title:s.name,search:s.search})),
  ...flags,
  ...Object.entries(generic).map(([id,title])=>({id,title:title.split(' ')[1],search:(id+' '+title).toLowerCase()})),
];
const valid=new Set(choices.map(o=>o.id));
const byAlias=services.flatMap(s=>[s.name,...(s.keywords||[]),...s.search.split(' ').filter(x=>/[\u4e00-\u9fff]/.test(x)),...s.sets.map(x=>x.split(':')[1])]
  .filter(a=>a.length>=2&&a!=='cn').map(a=>[a.toLowerCase(),s.name])).sort((a,b)=>b[0].length-a[0].length);
function contains(name,part){
  const key=part.toLowerCase();
  if(!/^[a-z0-9]+$/.test(key))return name.includes(key);
  return new RegExp('(^|[^a-z])'+key+'([^a-z]|$)').test(name);
}

export function groupIcon(row,role,linked=[]){
  if(valid.has(row['x-lovest-icon']))return row['x-lovest-icon'];
  const name=String(row.name||'').toLowerCase();
  if(role==='node'){
    const region=flags.find(f=>name.includes(f.emoji))||flags.find(f=>f.aliases.some(alias=>contains(name,alias)));
    if(region)return region.id;
  }
  const match=byAlias.find(([part])=>contains(name,part));
  if(match)return match[1];
  if(linked.length===1&&known.has(linked[0]))return linked[0];
  for(const [id,label] of Object.entries(generic))if(contains(name,label.split(' ')[1]))return id;
  return role==='node'?'proxy':'manual-select';
}

export function iconView(el,id){
  const fallback=extras[id]||flagIndex.get(id)?.emoji||generic[id]?.split(' ')[0]||categories[known.get(id)?.category]?.split(' ')[0]||'🌐';
  const box=el('span',{class:'routing-icon','aria-hidden':'true'});
  if(localIcons[id]){
    const image=el('img',{alt:'',width:20,height:20});
    image.onerror=()=>{box.textContent=fallback;};
    image.src=localIcons[id];
    box.append(image);
  }else if(id==='Disney+'){
    box.classList.add('routing-disney');
    box.textContent='D+';
  }else box.textContent=fallback;
  return box;
}

export function picker({el,button,row,role,choose}){
  const dialog=el('dialog',{class:'ui-dialog application-dialog editor-dialog routing-icon-dialog','aria-label':'更换图标'});
  const search=el('input',{class:'input',type:'search',placeholder:'搜索服务、地区、国家代码或通用图标','aria-label':'搜索图标'});
  const options=el('div',{class:'routing-icon-options'});
  const list=role==='node'?[...flags,...choices.filter(c=>!flagIndex.has(c.id))]:choices;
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
