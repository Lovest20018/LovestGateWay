import {confirmAction} from './dialog.js';

export function parseTemplate(text) {
  const value=JSON.parse(text);
  if(!value || typeof value!=='object'||!Array.isArray(value.proxy_groups)||!Array.isArray(value.rules)||
    !value.rules.every(rule=>typeof rule==='string')||!value.rule_providers||Array.isArray(value.rule_providers)||
    typeof value.rule_providers!=='object'||!value.dns||typeof value.dns!=='object'||Array.isArray(value.dns))
    throw Error('请检查 dns、proxy_groups、rule_providers 和 rules 的类型。');
  if(value.proxy_groups.some(g=>!g?.name||!['select','fallback','url-test'].includes(g.type)))
    throw Error('策略组需要名称，类型可选 select、fallback 或 url-test。');
  return value;
}

export function clientExportCard(el,button,request,currentSources=()=>[]) {
  const card=el('details',{class:'editor-section client-export'});
  const message=el('p',{class:'export-msg',role:'status'});
  const statusBar=el('div',{class:'export-status-bar'});
  const content=el('fieldset',{hidden:true}),sources=el('div',{class:'export-sources'});
  const input=(type,attrs={})=>el('input',{class:type==='checkbox'?'ui-switch':'input',type,...attrs});
  const field=(text,control)=>el('label',{class:'editor-field'},[el('span',{text}),control]);
  const enabled=input('checkbox',{role:'switch'});
  const enabledLabel=el('label',{class:'editor-field editor-check'},[el('span',{text:'启用导出'}),enabled]);
  const profile=input('text',{maxlength:100,placeholder:'Bettbox.yaml'});
  const interval=input('number',{min:1,max:168});
  const ruleProxy=input('text',{placeholder:'留空直连下载，如 节点选择 或 DIRECT'});
  const rulePrefix=input('url',{placeholder:'留空使用原规则链接，如 https://gh-proxy.example/'});
  const area=el('textarea',{class:'input',rows:14,spellcheck:'false','aria-label':'客户端模板 JSON'});
  const valid=el('span',{class:'export-valid','aria-live':'polite'});
  const link=input('password',{readonly:true,autocomplete:'off','aria-label':'只读订阅链接',placeholder:'勾选“启用导出”并点击“保存并重建”后生成'});
  let rows=[],busy=false,loaded=false;
  const save=button('保存并重建',()=>run('save'),{class:'btn btn-brand'});
  const show=button('显示',()=>{
    link.type=link.type==='text'?'password':'text';
    show.textContent=link.type==='text'?'隐藏':'显示';
  });
  const copy=button('复制链接',async()=>{
    if(!link.value)return;
    try { await navigator.clipboard.writeText(link.value);showMessage('只读链接已复制。'); }
    catch { link.focus();link.select();showMessage(document.execCommand('copy')?'只读链接已复制。':'请手动复制所选链接。'); }
  });
  const rotate=button('轮换 Token',async()=>{
    if(await confirmAction('旧链接将立即失效，已连接的客户端需要换用新链接。',{title:'轮换只读 Token',accept:'确认轮换',trigger:rotate}))
      run('rotate-token');
  });
  function showMessage(text,failed=false){
    message.textContent=text;
    message.dataset.error=failed?'true':'false';
  }
  function check(){
    try {
      parseTemplate(area.value);
      valid.textContent='JSON 格式有效';
      valid.dataset.invalid='false';
      save.disabled=false;
    }catch(error){
      valid.textContent=error instanceof SyntaxError?'JSON 格式错误，请检查引号、逗号和括号。':error.message;
      valid.dataset.invalid='true';
      save.disabled=true;
    }
  }
  area.oninput=check;
  function fill(config){
    const {
      schema,enabled:on,profile_name,update_interval_hours,
      rule_provider_proxy,rule_provider_url_prefix,sources:entries=[],...template
    }=config;
    enabled.checked=Boolean(on);
    profile.value=profile_name||'Bettbox.yaml';
    interval.value=update_interval_hours??12;
    ruleProxy.value=rule_provider_proxy||'';
    rulePrefix.value=rule_provider_url_prefix||'';
    area.value=JSON.stringify(template,null,2);
    check();
    const merged=[...entries];
    const known=new Set(merged.map(item=>item?.name));
    for(const name of currentSources()){
      if(name&&!known.has(name)){
        known.add(name);
        merged.push({name,enabled:false,prefix:name+'_',order:merged.length,min_nodes:1,
          exclude_regex:'(?i)剩余流量|到期|官网|Traffic|Expire|Reset'});
      }
    }
    sources.replaceChildren();
    if(merged.length){
      sources.append(el('div',{class:'export-row export-row-head'},[
        el('span',{text:'参与导出的订阅源'}),el('span',{text:'节点前缀'}),el('span',{text:'最少节点阈值'}),
      ]));
    }
    rows=merged.map(row=>{
      const active=input('checkbox',{'aria-label':'使用 '+row.name}),prefix=input('text'),min=input('number',{min:1});
      active.checked=row.enabled!==false;prefix.value=row.prefix??'';min.value=row.min_nodes??1;
      sources.append(el('div',{class:'export-row'},[el('label',{},[active,document.createTextNode(row.name)]),
        field('前缀',prefix),field('最少节点',min)]));
      return ()=>({...row,enabled:active.checked,prefix:prefix.value,min_nodes:Number(min.value)});
    });
    sources.hidden=!merged.length;
  }
  function report(data){
    const s=data.status||{};
    const badge=el('span',{class:'badge',text:s.enabled?'下发已启用':'未启用下发'});
    badge.dataset.tone=s.enabled?'good':'muted';
    const meta=el('span',{text:(s.nodes||0)+' 个节点 · '+(s.built_at?'最近构建 '+new Date(s.built_at*1000).toLocaleString():'尚未构建')});
    statusBar.replaceChildren(badge,meta);
    if(s.error)statusBar.append(el('span',{class:'export-status-error',text:'最近失败：'+s.error}));
    link.type='password';show.textContent='显示';
    link.value=data.token?location.origin+'/sub/client?token='+encodeURIComponent(data.token):'';
    copy.disabled=show.disabled=!link.value;
  }
  async function run(action){
    if(busy)return;
    busy=true;content.disabled=true;showMessage('正在处理…');
    try {
      const payload=action==='save'?{
        ...parseTemplate(area.value),schema:1,enabled:enabled.checked,
        profile_name:profile.value.trim(),update_interval_hours:Number(interval.value),
        rule_provider_proxy:ruleProxy.value.trim(),rule_provider_url_prefix:rulePrefix.value.trim(),
        sources:rows.map(read=>read()),
      }:action?{}:undefined;
      const data=await request('client-export'+(action&&action!=='save'?'/'+action:''),payload);
      if(!action||action==='preset'||action==='save')fill(data.config);
      if(action!=='preset')report(data);
      loaded=true;content.hidden=false;
      showMessage(action==='preset'?'已载入推荐模板，勾选启用后保存生效。':action?'操作完成。':'');
    }catch(error){
      showMessage(error.message+(error.code?' ('+error.code+')':''),true);
      if(action==='save'||action==='build'){
        try{report(await request('client-export'));}catch{}
      }
    }finally{busy=false;content.disabled=false;}
  }
  const actions=(...items)=>el('div',{class:'export-actions'},items);
  const linkBox=el('div',{class:'export-link-box'},[
    el('span',{text:'只读订阅链接（填到 Bettbox / Mihomo 客户端，仅允许读取快照）'}),
    actions(link,show,copy,rotate),
  ]);
  content.append(
    enabledLabel,
    el('div',{class:'export-grid'},[
      field('配置文件名',profile),field('刷新间隔（小时）',interval),
      field('规则集下载代理（可选）',ruleProxy),field('规则集镜像前缀（可选）',rulePrefix),
    ]),
    statusBar,
    linkBox,
    sources,
    el('details',{class:'export-template'},[el('summary',{text:'DNS、策略组与 .mrs 分流模板（JSON）'}),area]),
    actions(button('套用推荐预设',()=>run('preset')),valid,button('立即重建',()=>run('build'),{title:'使用已保存的配置重建'}),save),
  );
  card.append(el('summary',{text:'客户端订阅导出（Bettbox / Mihomo）'}),message,content);
  card.ontoggle=()=>{if(card.open&&!loaded)run();if(!card.open){link.type='password';show.textContent='显示';}};
  return card;
}
