import {iconIndex} from './routing-icon-index.js';

const {services,images}=iconIndex;
const imageIds=new Set(images);
const known=new Map(services.map(s=>[s.name,s]));
const extras={'Disney+':'D+','中国大陆域名':'🌐','中国大陆 IP':'📍','非大陆常见网站':'🌍','综合广告与追踪域名':'🛡️'};
const common={hk:'香港 港区',tw:'台湾 台北',cn:'中国 大陆 内地',us:'美国 美区 洛杉矶 西雅图 纽约 美西 美东',jp:'日本 东京 大阪 日区',sg:'新加坡 狮城 新国',kr:'韩国 首尔 韩区',gb:'英国 伦敦 UK',mo:'澳门',de:'德国 法兰克福',au:'澳洲 澳大利亚 悉尼',ca:'加拿大 温哥华',nl:'荷兰 阿姆斯特丹',ru:'俄罗斯 莫斯科',fr:'法国 巴黎',tr:'土耳其 Türkiye'};
const regionName=lang=>typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(lang,{type:'region'}):null;
const zh=regionName('zh-CN'),en=regionName('en');
export const flags=images.filter(id=>id.startsWith('flag:')).map(id=>{
  const code=id.slice(5),upper=code.toUpperCase();
  const emoji=String.fromCodePoint(...[...upper].map(c=>127397+c.charCodeAt(0)));
  const title=common[code]?.split(' ')[0]||zh?.of(upper)||upper;
  const aliases=[emoji,code,zh?.of(upper),en?.of(upper),...(common[code]||'').split(' ')].filter(Boolean);
  return {id,title,emoji,aliases,search:aliases.join(' ').toLowerCase()};
});
const flagIndex=new Map(flags.map(f=>[f.id,f]));
export const generic={'auto-select':'⚡ 自动选择','manual-select':'🎯 手动选择','fallback':'🛟 故障转移','direct':'🏠 直连','reject':'🛡️ 拦截','proxy':'🌐 代理','game':'🎮 游戏','media':'🎬 流媒体','ai':'🤖 AI'};
const byAlias=services.flatMap(s=>s.aliases.map(alias=>[alias,s.name])).sort((a,b)=>b[0].length-a[0].length);
function contains(name,part){
  const key=part.toLowerCase();
  if(!/^[a-z0-9]+$/.test(key))return name.includes(key);
  return new RegExp('(^|[^a-z])'+key+'([^a-z]|$)').test(name);
}

export function groupIcon(row,role,linked=[]){
  const saved=row['x-lovest-icon'];
  if(known.has(saved)||flagIndex.has(saved)||(typeof saved==='string'&&Object.hasOwn(generic,saved)))return saved;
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

// Paint the text fallback first. Only groups with local artwork need the SVG bundle.
let artwork, pending;
function loadArtwork(){
  return pending??=new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)))
    .then(()=>import('./routing-icons-data.js'))
    .then(module=>artwork=module.localIcons)
    .catch(()=>{pending=null;});
}

export function iconView(el,id,{glyphOnly=false}={}){
  const fallback=extras[id]||flagIndex.get(id)?.emoji||generic[id]?.split(' ')[0]||known.get(id)?.glyph||'🌐';
  const box=el('span',{class:'routing-icon','aria-hidden':'true'});
  function showFallback(){
    if(glyphOnly){
      box.replaceChildren();
      box.dataset.glyph=fallback;
    }else box.textContent=fallback;
  }
  showFallback();
  function paint(){
    const image=el('img',{alt:'',width:20,height:20});
    image.onerror=showFallback;
    image.src=artwork[id];
    // Proxy buttons use a pseudo-element to keep glyphs out of their text labels.
    delete box.dataset.glyph;
    box.replaceChildren(image);
  }
  if(imageIds.has(id)){
    if(artwork)paint();
    else if(typeof requestAnimationFrame==='function')loadArtwork().then(()=>{
      if(artwork&&box.isConnected)paint();
    });
  }else if(id==='Disney+')box.classList.add('routing-disney');
  return box;
}
