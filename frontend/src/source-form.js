import {el} from './gateway-view.js';
import {checkedPpsub} from './ppsub-panel.js';
import {ROUTING_TEMPLATES, ensureRuleProvider, formatRuleLine} from './editor-rules.js';

export function sourceDefaults(native, access) {
  return {changed:false, reset:false, method:native?'file':'manual', domestic:access==='standalone',
    rows:[{name:'默认订阅',url:''}]};
}

export function initialPpsub(rows, domestic) {
  if (!rows.length || rows.length>500) throw Error('请填写 1 至 500 条订阅。');
  const names=new Set();
  const subs=rows.map((row,i)=>{
    const name=row.name.trim(),url=row.url.trim(),prefix='第 '+(i+1)+' 条订阅';
    if (!name || name.length>256 || /[\r\n]/.test(name)) throw Error(prefix+'名称应为 1 至 256 个字符。');
    if (names.has(name)) throw Error(prefix+'名称重复。');
    names.add(name);
    let parsed;
    try { parsed=new URL(url); } catch { /* Never echo credentials in validation errors. */ }
    if (!parsed || !/^https?:\/\/[^/\\?#]/i.test(url) || /[\s\\#\x00-\x1f\x7f]/.test(url) ||
        parsed.username || parsed.password || url.length>8192 || parsed.port==='0') {
      throw Error(prefix+'地址无效，请填写不含用户名、密码或片段的 HTTP 或 HTTPS 链接。');
    }
    return {name,url};
  });
  const doc={exported_at:new Date().toISOString(),subs,'node-groups':[
    {name:'默认代理',subs:[],include:['节点选择','自动选择','DIRECT']},
    {name:'节点选择',subs:['all']},
    {name:'自动选择',subs:['all'],smart:true},
  ],rules:[]};
  const fixrule=[];
  if (domestic) {
    const {services}=ROUTING_TEMPLATES.find(t=>t.id==='cn-direct');
    for (const line of services.find(s=>s.id==='lan-private').local) {
      const [kind,payload,extra]=line.split(',');
      fixrule.push(formatRuleLine({kind,payload,target:'DIRECT',extra}));
    }
    for (const [id,name] of [['cn-domain','geosite-cn'],['cn-ip','geoip-cn']]) {
      const [spec]=services.find(s=>s.id===id).online;
      // The standalone validator has no SAFE_PATHS. Use the same writable home
      // for sniffbox prefetch (arbitrary cwd) and Mihomo's -d /etc/config/clash.
      const {row}=ensureRuleProvider(doc,{...spec,name});
      row.path='/etc/config/clash/lovestsub-'+name+'.mrs';
      fixrule.push(formatRuleLine({kind:'RULE-SET',payload:name,target:'DIRECT',extra:spec.extra}));
    }
  }
  fixrule.push('MATCH,默认代理');
  doc.rules.push({type:'manual',priority:20,fixrule});
  return checkedPpsub(doc);
}

export function sourceForm({draft,access,native,conflict,changed,active,notice,cancel,preview}) {
  const field=(text,input)=>el('div',{class:'field'},[el('label',{htmlFor:input.id,text}),input]);
  const button=(text,onclick)=>el('button',{class:'btn',type:'button',text,onclick});
  const type=el('select',{id:'source-type'},[el('option',{value:'ppsub',text:'LovestSub'})]);
  const methods=el('div',{class:'source-methods'});
  const form=el('div',{class:'source-form'},[field('目标来源',type),methods]);
  const rows=el('div',{class:'source-rows'});
  const domestic=el('input',{id:'source-domestic',type:'checkbox',checked:draft.domestic,
    onchange:()=>{draft.domestic=domestic.checked;changed();}});
  const manual=el('div',{class:'source-manual wide'},[rows,button('＋ 添加订阅',()=>{
    draft.rows.push({name:'',url:''});renderRows();changed();rows.lastChild.querySelector('input').focus();
  }),el('label',{class:'checkline'},[domestic,'附带国内直连规则（MRS 在线规则集，避免国内流量绕行代理）']),
    el('small',{text:(access==='fakeip'?'直连流量已由 LovestDNS 分流，通常无需勾选。':'')+'勾选后局域网直连，首次运行需联网下载国内域名与 IP 规则。下载失败时，国内流量可能走默认代理。'})]);
  function renderRows() {
    rows.replaceChildren(...draft.rows.map((row,i)=>{
      const input=(key,type,placeholder)=>el('input',{id:'source-'+key+'-'+i,type,placeholder,value:row[key],
        autocomplete:'off',spellcheck:false,oninput:event=>{row[key]=event.target.value;changed();}});
      const url=input('url','password','https://…');
      const reveal=button('显示',()=>{
        url.type=url.type==='password'?'text':'password';
        reveal.textContent=url.type==='password'?'显示':'隐藏';
      });
      const address=field('订阅地址 URL',url);
      url.inputMode='url';
      const wrap=el('div',{class:'source-url'},[url,reveal]);
      address.append(wrap);
      const remove=button('删除',()=>{draft.rows.splice(i,1);renderRows();changed();});
      remove.disabled=draft.rows.length===1;
      remove.setAttribute('aria-label','删除第 '+(i+1)+' 条订阅');
      return el('div',{class:'source-row'},[field('订阅名称',input('name','text','如 备用订阅')),address,remove]);
    }));
  }
  renderRows();
  const file=el('input',{id:'source-ppsub',type:'file',accept:'.json,application/json'});
  const filePanel=field('导入 LovestSub JSON 来源',file);
  filePanel.classList.add('wide');
  const hint=el('small');
  function fileHint() {
    hint.textContent=draft.ppsub?'已选择 LovestSub 文件，等待预览确认。':native?'留空使用已保存的本机 LovestSub。选择文件将替换它。':'请选择 LovestSub JSON 文件。';
  }
  fileHint();filePanel.append(hint);
  file.onchange=async()=>{
    const selected=file.files[0],read={};
    draft.reading=read;draft.ppsub=null;draft.invalidFile=false;fileHint();
    try {
      if (!selected) return;
      if (!/\.json$/i.test(selected.name)) throw Error('请选择 .json 格式的 LovestSub 文件。');
      const raw=await selected.text();
      if (!active() || draft.reading!==read) return;
      draft.ppsub=checkedPpsub(JSON.parse(raw));changed();fileHint();
      notice('LovestSub 文件已选中，预览并确认后才会切换来源。');
    } catch(error) {
      if (active() && draft.reading===read) {
        draft.invalidFile=true;
        notice(error instanceof SyntaxError?'LovestSub 文件不是有效的 JSON。':error.message,'error');
      }
    } finally {
      if (draft.reading===read) delete draft.reading;
    }
  };
  function selectMethod() {
    manual.hidden=draft.method!=='manual';
    filePanel.hidden=!manual.hidden;
    for (const input of rows.querySelectorAll('input[id^=source-url]')) {
      input.type='password';input.nextElementSibling.textContent='显示';
    }
  }
  for (const [value,text] of [['manual','手动添加订阅地址'],['file','导入 LovestSub JSON 文件']]) {
    const radio=el('input',{type:'radio',name:'source-method',value,checked:draft.method===value,
      onchange:()=>{draft.method=value;selectMethod();notice('');}});
    methods.append(el('label',{},[radio,text]));
  }
  selectMethod();form.append(manual,filePanel);
  if (conflict) {
    const reset=el('input',{id:'reset-source',type:'checkbox',checked:draft.reset,onchange:()=>{draft.reset=reset.checked;changed();}});
    form.append(el('label',{class:'checkline wide'},[reset,'允许切换时备份并清除冲突的旧本地 LovestSub / 覆盖策略']));
  }
  let previewing=false;
  const submit=button('预览来源切换',async()=>{
    if (previewing) return;
    try {
      const create=draft.method==='manual';
      if (!create && draft.reading) throw Error('正在读取 LovestSub 文件，请稍后预览。');
      if (!create && (draft.invalidFile || (!draft.ppsub && !native))) throw Error('请先选择有效的 LovestSub JSON 文件。');
      selectMethod();
      const config=create?initialPpsub(draft.rows,draft.domestic):draft.ppsub;
      previewing=true;submit.setAttribute('aria-busy','true');
      await preview(submit,config,create);
    } catch(error) { if (active()) notice(error.message,'error'); }
    finally {previewing=false;submit.removeAttribute('aria-busy');}
  });
  submit.classList.add('btn-brand');
  form.append(el('div',{class:'button-row wide'},[button('取消切换',cancel),submit]));
  return form;
}
