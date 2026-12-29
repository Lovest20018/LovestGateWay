import {clone,documentModel,exported,move,groupRole,hasNodeFilters,setGroupRole,groupMode,setGroupMode,setGroupFailover,setSmartScope,ruleType,setRuleType,ruleSetDefaults} from './model.js';
import {
  BUILTIN_TARGETS,RULE_TYPE_CATALOG,RULE_TYPE_MAP,NO_RESOLVE_TYPES,ROUTING_TEMPLATES,
  safeName,isValidGroupName,isReservedGroupName,isUsableGroupName,isValidProviderName,uniqueCopyName,
  parseRuleLine,formatRuleLine,validateStructuredRule,replaceRuleTarget,replaceRuleProvider,ruleTypeLabel,ruleTypeTone,
  orderedRuleBlocks,moveOrderedRuleBlock,addRuleBlock,duplicateRuleBlock,materializeLegacyManualBlocks,
  ruleProviderEntries,urlRuleEntries,manualRuleEntries,hasOtherMatchRule,
  insertRuleLine,insertRuleLines,updateRuleLine,removeRuleLine,removeRuleEntries,
  reorderVisualRule,remapFlatIndexAfterMove,batchChangeRuleTarget,
  renameGroupReferences,renameRuleProviderReferences,groupUsageStats,deleteGroupWithMigration,
  analyzeRules,parseBatchPaste,formatBatchItem,applyTemplateSelection,
} from './editor-rules.js';
import {guardUrlInput} from './url-privacy.js';
import {confirmAction} from './dialog.js';
import {showToast} from './feedback.js';
import {clientExportCard} from './client-export.js';
import {mountPpsubPanel} from './ppsub-panel.js';
import {inspectRouting,addCatalogRules} from './routing-library.js';
import {groupIcon,iconView} from './routing-icons.js';

export function mountEditor(host,{navigate,settings,onUnauthorized,requestLogin}) {
  let doc=documentModel(),serial=0,editRevision=0,importSequence=0,stopped=false,editorLocked=true,rulesMutationVersion=0;
  const expanded=new WeakMap(),roles=new WeakMap(),groupNames=new WeakMap(),providerNames=new WeakMap();
  const groupQuickAddOpen=new WeakMap(),groupRuleLimit=new WeakMap();
  const groupRuleDrafts=new Map(),pendingNameDrafts=new Map();
  const activeDialogs=new Set();
  let rulesViewMode='visual',ruleSearch='',ruleTargetFilter='',onlyIssueRules=false;
  let globalQuickAddOpen=false,editingRuleDraft=null,visualRuleLimit=150;
  let providersPanelOpen=null,urlPanelOpen=null;
  const selectedRuleIds=new Set();
  const defaultCipher='aes-128-gcm';

  const el=(tag,attrs={},children=[])=>{
    const node=document.createElement(tag);
    for(const [key,value]of Object.entries(attrs)){
      if(value===undefined||value===null||value===false)continue;
      if(key==='text')node.textContent=value;
      else if(key.startsWith('on'))node.addEventListener(key.slice(2),value);
      else if(key==='class')node.className=value;
      else node.setAttribute(key,value===true?'':value);
    }
    node.append(...children);
    return node;
  };
  // Prevent summary activation, but keep bubbling so the persistence owner sees document edits.
  const button=(text,onclick,attrs={})=>el('button',{type:'button',class:'btn',text,...attrs,onclick:event=>{
    if(event.currentTarget.closest('summary'))event.preventDefault();
    onclick(event);
  }});
  const notifyDocumentChanged=()=>{root.dispatchEvent(new Event('input',{bubbles:true}));};
  const escAttr=value=>typeof CSS!=='undefined'&&CSS.escape?CSS.escape(value):String(value).replace(/["\\]/g,'\\$&');
  const isEditorLocked=()=>stopped||editorLocked||Boolean(panel?.isLocked?.());

  function clearVolatileSelection({keepInlineEdit=false}={}) {
    selectedRuleIds.clear();
    groupRuleDrafts.clear();
    if(!keepInlineEdit)editingRuleDraft=null;
  }

  function clearDraftsForRule(ruleId) {
    groupRuleDrafts.delete(ruleId);
    if(editingRuleDraft?.id===ruleId)editingRuleDraft=null;
  }

  function closeAllDialogs() {
    for(const dialog of [...activeDialogs]){
      try{if(dialog.open)dialog.close();}catch{}
      dialog.remove();
      activeDialogs.delete(dialog);
    }
  }

  function handleStaleRuleRef(message='规则列表已变化，已自动刷新视图，请重试。') {
    clearVolatileSelection();
    render();
    showToast(message,{tone:'info'});
  }

  const root=el('section',{class:'source-editor layout-page','aria-label':'订阅与策略编辑器'}),
    header=el('header',{class:'phead layout-toolbar layout-toolbar--panel'}),
    body=el('div',{class:'editor-body'});
  const menu=(text,action)=>el('span',{class:'menuwrap'},[button(text,action)]);
  const download=()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)],{type:'application/json'}));
    const a=el('a',{href:url,download:'lovestsub.json'});
    a.click();
    showToast('已导出 LovestSub 配置。',{tone:'success'});
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const upload=el('input',{type:'file',accept:'.json,application/json',hidden:''});
  const importStatus=el('p',{'data-import-status':'',role:'status','aria-live':'polite',hidden:''});
  function importNotice(text){importStatus.textContent=text;importStatus.hidden=!text;}

  // File.text cannot be aborted. Reject stale reads after any new edit, action,
  // reload, second import, lock transition, or unmount rather than replacing a newer document.
  const edited=event=>{if(event.target!==upload)++editRevision;};
  for(const type of ['input','change','click'])root.addEventListener(type,edited,true);
  upload.onchange=async()=>{
    const sequence=++importSequence,baseline=JSON.stringify(doc),file=upload.files[0];
    try{
      if(!file||isEditorLocked())return;
      if(panel.hasChanges()&&!await confirmAction('导入将替换未保存的编辑内容，继续吗？',{title:'导入 LovestSub',accept:'替换并导入',trigger:importMenu.firstElementChild}))return;
      if(isEditorLocked()||sequence!==importSequence)return;
      if(baseline!==JSON.stringify(doc)){importNotice('编辑内容已变化，请重新选择文件。');return;}
      const revision=editRevision;
      importNotice('正在读取导入文件；期间的新编辑会保留。');
      const raw=await file.text();
      if(isEditorLocked()||sequence!==importSequence){
        if(!stopped&&sequence===importSequence)importNotice('当前处于锁定或忙碌状态，已取消导入。');
        return;
      }
      if(revision!==editRevision||baseline!==JSON.stringify(doc)){importNotice('编辑内容或操作已变化，已取消迟到的导入。请重新选择文件。');return;}
      const value=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value))throw Error('请选择 LovestSub JSON 配置');
      importConfig(value);importNotice('已导入编辑器，保存并应用后生效。');showToast('已导入编辑器，保存并应用后生效。',{tone:'success'});notifyDocumentChanged();
    }catch(error){if(!stopped&&sequence===importSequence){importNotice('导入失败：'+error.message);showToast('导入失败：'+error.message,{tone:'error'});}}
    finally{if(!stopped&&sequence===importSequence)upload.value='';}
  };
  const importMenu=menu('导入 LovestSub',()=>{if(!isEditorLocked())upload.click();});
  header.append(menu('导出编辑内容',download),importMenu,button('重新读取',()=>panel.loadCurrent()),upload);
  const skeleton=el('div',{class:'editor-skeleton',role:'status',text:'正在读取配置…'});body.hidden=true;root.append(header,importStatus,skeleton,body);host.append(root);

  function hasCommittedGroupIdentity(row) {
    const name=safeName(row?.name);
    if(!isUsableGroupName(name))return false;
    if(groupNames.get(row)!==name)return false;
    let count=0;
    for(const other of doc['node-groups']||[]){
      if(safeName(other.name)===name)count++;
    }
    return count===1;
  }
  function hasOwnedGroupIdentity(row) {
    if(pendingNameDrafts.has(row))return false;
    return hasCommittedGroupIdentity(row);
  }
  function policyGroupNames(){
    const counts=new Map();
    for(const r of doc['node-groups']||[]){const n=safeName(r.name);if(n)counts.set(n,(counts.get(n)||0)+1);}
    return (doc['node-groups']||[]).filter(r=>roles.get(r)==='policy'&&isUsableGroupName(safeName(r.name))&&counts.get(safeName(r.name))===1).map(r=>safeName(r.name));
  }
  function nodeGroupNames(){
    const counts=new Map();
    for(const r of doc['node-groups']||[]){const n=safeName(r.name);if(n)counts.set(n,(counts.get(n)||0)+1);}
    return (doc['node-groups']||[]).filter(r=>roles.get(r)!=='policy'&&isUsableGroupName(safeName(r.name))&&counts.get(safeName(r.name))===1).map(r=>safeName(r.name));
  }
  function ruleProviderNames(){
    return ruleProviderEntries(doc).map(({row})=>safeName(row.name)).filter(name=>isValidProviderName(name));
  }
  function populateTargetSelect(select,currentValue,{includeAll=false,includeIssueFilter=false,excludeNames=[],onlyPreProxy=false}={}) {
    select.replaceChildren();
    const excluded=new Set(excludeNames);
    if(includeAll)select.append(el('option',{value:'',text:'全部目标策略'}));
    if(includeIssueFilter)select.append(el('option',{value:'__issues__',text:'仅看异常规则'}));
    const policies=policyGroupNames().filter(name=>!excluded.has(name));
    const nodes=nodeGroupNames().filter(name=>!excluded.has(name));
    const builtins=(onlyPreProxy?['DIRECT']:BUILTIN_TARGETS).filter(name=>!excluded.has(name));
    const addGroup=(label,items)=>{
      if(!items.length)return;
      const optgroup=el('optgroup',{label});
      for(const name of items)optgroup.append(el('option',{value:name,text:name}));
      select.append(optgroup);
    };
    addGroup('策略组',policies);
    addGroup('节点组',nodes);
    addGroup('内置策略',builtins);
    const known=new Set([...policies,...nodes,...builtins,'','__issues__']);
    if(currentValue&&!known.has(currentValue)){
      select.prepend(el('option',{value:currentValue,text:`${currentValue}（不存在）`}));
    }
    select.value=currentValue??'';
  }
  let geoCatalog={};
  function geoLookup(type,input){
    const box=el('div',{class:'editor-geo-lookup',hidden:true,'aria-live':'polite'});
    function refresh(){
      const kind=type.value;
      box.replaceChildren();
      box.hidden=kind!=='GEOSITE'&&kind!=='GEOIP';
      if(box.hidden)return true;
      const labels=geoCatalog[kind];
      const name=kind==='GEOSITE'?'GeoSite':'GeoIP';
      input.placeholder=kind==='GEOSITE'?'搜索标签，如 disney、openai':'搜索标签，如 CN、TELEGRAM';
      if(!Array.isArray(labels)||!labels.length){
        box.textContent='网关未提供 '+name+' 标签库，无法核验。可手动填写。';
        return true;
      }
      const query=input.value.trim().toLowerCase();
      const exact=labels.find(label=>label.toLowerCase()===query);
      if(exact){
        box.textContent='网关 '+name+' 已收录 · '+exact;
        return true;
      }
      const term=query.replace(/\++$/,'');
      const matches=labels.filter(label=>label.toLowerCase().includes(term));
      const advanced=query.startsWith('!')||query.includes('@');
      const hint=!query?'输入关键词查询':advanced?'复合条件需自行核验':'未找到完全匹配的标签';
      box.append(el('span',{text:'网关 '+name+' · '+hint+'（'+matches.length+'/'+labels.length+'）'}));
      for(const label of matches.slice(0,8)){
        box.append(button(label,()=>{
          if(isEditorLocked())return;
          input.value=label;
          refresh();
          input.focus();
        },{class:'btn btn-ghost btn-sm'}));
      }
      return !query||advanced;
    }
    type.addEventListener('change',refresh);
    input.addEventListener('input',refresh);
    return {box,accept(){
      if(refresh())return true;
      showToast('网关标签库中没有该名称，请选择候选标签或修改输入。',{tone:'error'});
      input.focus();
      return false;
    }};
  }

  function populateRuleTypeSelect(select,currentKind,{allowPlaceholder=false}={}) {
    select.replaceChildren();
    if(allowPlaceholder){
      select.append(el('option',{value:'',disabled:true,text:'请选择规则类型'}));
    }
    for(const item of RULE_TYPE_CATALOG){
      select.append(el('option',{value:item.value,text:`${item.label} (${item.value})`}));
    }
    if(currentKind&&currentKind!=='RAW'&&!RULE_TYPE_MAP.has(currentKind)){
      select.append(el('option',{value:currentKind,text:currentKind}));
    }
    select.value=currentKind&&currentKind!=='RAW'?currentKind:(allowPlaceholder?'':'DOMAIN-SUFFIX');
  }

  function openModalDialog(dialog,trigger=document.activeElement) {
    if(isEditorLocked()||document.querySelector('dialog:modal'))return false;
    document.body.append(dialog);
    activeDialogs.add(dialog);
    const cleanup=()=>{
      activeDialogs.delete(dialog);
      dialog.remove();
      if(trigger?.isConnected)trigger.focus({preventScroll:true});
    };
    dialog.addEventListener('close',cleanup,{once:true});
    dialog.showModal();
    dialog.scrollTop=0;
    return true;
  }

  function field(row,key,label,type='text',options={}) {
    const id='editor-field-'+(++serial),wrap=el('label',{class:'editor-field'+(type==='checkbox'?' editor-check':''),for:id}),input=el(type==='lines'||type==='textarea'?'textarea':type==='select'?'select':'input',{id,'data-field':key});
    wrap.append(el('span',{text:label}),input);input.className=type==='checkbox'?'ui-switch':'input';if(type==='checkbox')input.setAttribute('role','switch');
    if(type==='select') for(const [value,title]of options.choices)input.append(el('option',{value,text:title}));
    else if(type!=='textarea'&&type!=='lines')input.type=type;
    if(type==='checkbox')input.checked=!!row[key];
    else input.value=type==='lines'?(Array.isArray(row[key])?row[key].join('\n'):key==='fixrule'&&typeof row.content==='string'?row.content:''):row[key]??options.default??'';
    if(type==='select'&&input.selectedIndex===-1){
      const invalid=el('option',{value:'',disabled:'',text:'请选择有效选项'});
      input.prepend(invalid);invalid.selected=true;
    }
    if(options.list)input.setAttribute('list',options.list);
    if(options.placeholder)input.placeholder=options.placeholder;
    if(type==='number'){if(options.min!=null)input.min=options.min;if(options.max!=null)input.max=options.max;}
    input.addEventListener(type==='checkbox'||type==='select'?'change':'input',()=>{
      if(isEditorLocked())return;
      if(type==='lines'){
        // Preserve empty lines and comments so visual and raw line indices stay 1:1 aligned.
        row[key]=input.value===''?[]:input.value.split(/\r?\n/);
        if(key==='fixrule'&&typeof row.content==='string')delete row.content;
      }else{
        row[key]=type==='checkbox'?input.checked:type==='number'?(input.value===''?undefined:Number(input.value)):input.value;
      }
      options.change?.(row[key]);
    });
    if(options.commit)input.addEventListener('change',()=>{if(!isEditorLocked())options.commit(row[key]);});
    return wrap;
  }

  function validateRowCandidate(value,{isGroup=false,isRule=false}={}) {
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('需要 JSON 对象');
    if(value.name!==undefined&&value.name!==null&&typeof value.name!=='string')throw Error('name 必须是字符串');
    if(isRule&&ruleType(value)==='manual'){
      if(value.fixrule!==undefined&&value.fixrule!==null){
        if(!Array.isArray(value.fixrule)||value.fixrule.some(item=>typeof item!=='string'))throw Error('fixrule 必须是字符串数组');
      }
    }
    if(isGroup){
      for(const listKey of ['subs','include','keywords','exclude_keywords']){
        if(value[listKey]!==undefined&&value[listKey]!==null){
          if(!Array.isArray(value[listKey])||value[listKey].some(item=>typeof item!=='string'))throw Error(listKey+' 必须是字符串数组');
        }
      }
    }
  }

  function validateRawRuleEdit(next,blockIndex,lineIndex) {
    const parsed=parseRuleLine(next);
    if(parsed.invalid)return {valid:false,error:'规则语法无效，原规则保持不变。'};
    if(parsed.kind==='MATCH'&&hasOtherMatchRule(doc,blockIndex,lineIndex)){
      return {valid:false,error:'已存在兜底规则（MATCH），不能再生成第二条 MATCH。'};
    }
    if(parsed.structured){
      const checked=validateStructuredRule({kind:parsed.kind,payload:parsed.payload,target:parsed.target,extra:parsed.extra});
      if(!checked.valid)return {valid:false,error:checked.error};
    }
    return {valid:true,parsed};
  }

  function advanced(row,title='更多字段（JSON）') {
    const details=el('details',{class:'editor-advanced'}),area=el('textarea',{'aria-label':title,class:'input',rows:'7'}),status=el('p',{role:'status'});
    const apply=button('应用 JSON 修改',()=>{
      if(isEditorLocked())return;
      try{
        const value=JSON.parse(area.value);
        if(!value||typeof value!=='object'||Array.isArray(value))throw Error('需要 JSON 对象');
        if(row===doc){
          importConfig(value);
        }else{
          const isGroup=roles.has(row);
          const isRule=doc.rules.includes(row);
          validateRowCandidate(value,{isGroup,isRule});
          const prevRole=isGroup?roles.get(row):null;
          const prevGroupName=isGroup?groupNames.get(row):undefined;
          const prevProviderName=isRule?providerNames.get(row):undefined;
          const wasProvider=isRule&&ruleType(row)==='rule-set';
          const prevName=isGroup?(prevGroupName||''):wasProvider?(prevProviderName||''):'';

          // Run ALL name & uniqueness validations BEFORE mutating doc so pure validation failures never orphan object references or drafts!
          if(isGroup){
            const nextName=safeName(value.name);
            if(!nextName&&prevName)throw Error('已有组在 JSON 中不能清空名称，如需删除请使用删除按钮');
            if(nextName){
              if(!isValidGroupName(nextName))throw Error('组名称不能包含逗号、换行符或超过 256 字符');
              if(isReservedGroupName(nextName))throw Error(`「${nextName}」是内置策略名称，不能用作组名`);
              if((doc['node-groups']||[]).some(other=>other!==row&&safeName(other.name)===nextName)){
                throw Error(`已存在名为「${nextName}」的组，请使用唯一名称`);
              }
            }
          }else if(isRule&&ruleType(value)==='rule-set'){
            const nextName=safeName(value.name);
            if(!nextName&&wasProvider&&prevName)throw Error('已有规则集提供商在 JSON 中不能清空名称，如需删除请使用删除按钮');
            if(nextName){
              if(!isValidProviderName(nextName))throw Error('规则集名称不能包含逗号、换行符或超过 200 字符');
              if(ruleProviderEntries(doc).some(entry=>entry.row!==row&&safeName(entry.row.name)===nextName)){
                throw Error(`已存在名为「${nextName}」的规则集，请使用唯一名称`);
              }
            }
          }

          // Snapshot doc and UI state (with index-based draft mapping) for full rollback if analysis or render fails.
          const rowBackup=clone(row);
          const groupsBackup=clone(doc['node-groups']);
          const rulesBackup=clone(doc.rules);
          const indexedNameDrafts=[];
          for(const [k,v] of pendingNameDrafts){
            const gIdx=doc['node-groups'].indexOf(k);
            if(gIdx>=0)indexedNameDrafts.push(['group',gIdx,v]);
            else{
              const rIdx=doc.rules.indexOf(k);
              if(rIdx>=0)indexedNameDrafts.push(['rule',rIdx,v]);
            }
          }
          const prevFilter=ruleTargetFilter,prevSearch=ruleSearch,prevOnlyIssues=onlyIssueRules;
          const prevEditing=editingRuleDraft?{...editingRuleDraft}:null;
          const prevGroupDrafts=new Map(groupRuleDrafts);
          const prevSelected=new Set(selectedRuleIds);

          try{
            for(const key of Object.keys(row))delete row[key];
            Object.assign(row,value);
            pendingNameDrafts.delete(row);
            if(isRule)materializeLegacyManualBlocks(doc);
            if(isGroup){
              roles.set(row,groupRole(row));
              const nextName=safeName(row.name);
              const prevAmbiguous=prevName&&(doc['node-groups']||[]).some(other=>other!==row&&safeName(other.name)===prevName);
              if(isUsableGroupName(nextName)){
                if(prevName&&!prevAmbiguous&&prevName!==nextName){
                  renameGroupReferences(doc,prevName,nextName);
                  if(ruleTargetFilter===prevName)ruleTargetFilter=nextName;
                }
                groupNames.set(row,nextName);
              }else{
                groupNames.delete(row);
              }
            }else if(isRule&&ruleType(row)==='rule-set'){
              const nextName=safeName(row.name);
              const prevAmbiguous=prevName&&ruleProviderEntries(doc).some(entry=>entry.row!==row&&safeName(entry.row.name)===prevName);
              if(isValidProviderName(nextName)){
                if(wasProvider&&prevName&&!prevAmbiguous&&prevName!==nextName){
                  renameRuleProviderReferences(doc,prevName,nextName);
                }
                providerNames.set(row,nextName);
              }else{
                providerNames.delete(row);
              }
            }
            // Dry-run rule analysis before committing render
            analyzeRules(doc);
            clearVolatileSelection();
            render();
          }catch(innerError){
            // Full rollback of document AND editor UI state (re-binding pendingNameDrafts onto restored objects!)
            doc['node-groups']=groupsBackup;
            doc.rules=rulesBackup;
            ruleTargetFilter=prevFilter;ruleSearch=prevSearch;onlyIssueRules=prevOnlyIssues;
            editingRuleDraft=prevEditing;
            groupRuleDrafts.clear();for(const [k,v] of prevGroupDrafts)groupRuleDrafts.set(k,v);
            pendingNameDrafts.clear();
            for(const [kind,idx,v] of indexedNameDrafts){
              const restored=kind==='group'?doc['node-groups'][idx]:doc.rules[idx];
              if(restored)pendingNameDrafts.set(restored,v);
            }
            selectedRuleIds.clear();for(const id of prevSelected)selectedRuleIds.add(id);
            for(const key of Object.keys(row))delete row[key];
            Object.assign(row,rowBackup);
            if(isGroup){
              roles.set(row,prevRole);
              if(prevGroupName!==undefined)groupNames.set(row,prevGroupName);else groupNames.delete(row);
            }
            if(isRule){
              if(prevProviderName!==undefined)providerNames.set(row,prevProviderName);else providerNames.delete(row);
            }
            for(const g of doc['node-groups']){roles.set(g,groupRole(g));}
            registerKnownNames();
            render();
            showToast('JSON 修改失败：'+innerError.message,{tone:'error'});
            throw innerError;
          }
        }
        status.textContent='';
        notifyDocumentChanged();
      }catch(error){status.textContent=error.message;}
    });
    details.append(el('summary',{text:title}),el('p',{class:'subtext',text:'保留扩展字段；应用修改后请检查表单。'}),area,apply,status);
    details.addEventListener('toggle',()=>{if(details.open)area.value=JSON.stringify(row,null,2);});
    return details;
  }

  function deferredNameField(row,label,onCommit) {
    const id='editor-field-'+(++serial);
    const draft=pendingNameDrafts.get(row);
    const input=el('input',{id,'data-field':'name',class:'input',type:'text',value:draft?draft.value:(row.name??'')});
    const wrap=el('label',{class:'editor-field',for:id},[el('span',{text:label}),input]);
    if(draft?.error){
      input.setAttribute('aria-invalid','true');
    }
    input.addEventListener('input',()=>{
      if(isEditorLocked())return;
      if(input.value!==(row.name??'')){
        pendingNameDrafts.set(row,{value:input.value,error:''});
      }else{
        pendingNameDrafts.delete(row);
      }
    });
    input.addEventListener('change',()=>{
      if(isEditorLocked())return;
      onCommit(row,input.value);
    });
    input.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&pendingNameDrafts.has(row)){
        event.preventDefault();
        pendingNameDrafts.delete(row);
        render();
      }
    });
    return wrap;
  }

  function commitGroupRename(row,candidate=row.name) {
    if(isEditorLocked())return;
    const rawName=typeof candidate==='string'?candidate:'';
    const nextName=rawName.trim();
    const prevName=groupNames.get(row)||'';
    if(!nextName){
      if(!prevName){
        pendingNameDrafts.delete(row);
        row.name='';
        render();
        return;
      }
      const msg='组名称不能为空，已保留原名称。';
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    if(!isValidGroupName(nextName)){
      const msg='组名称不能包含逗号、换行符或超过 256 字符（未联动已有规则）。';
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    if(isReservedGroupName(nextName)){
      const msg=`「${nextName}」是内置策略名称，不能用作组名（未联动已有规则）。`;
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    // Check collision against committed names BEFORE mutating row.name so no temporary duplicate ever pollutes doc!
    const collision=(doc['node-groups']||[]).some(other=>other!==row&&safeName(other.name)===nextName);
    if(collision){
      const msg=`已存在名为「${nextName}」的组，请改用其他名称（未联动已有规则）。`;
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    pendingNameDrafts.delete(row);
    row.name=nextName;
    if(!prevName){
      groupNames.set(row,nextName);
      render();notifyDocumentChanged();
      return;
    }
    if(prevName===nextName){
      render();
      return;
    }
    const prevAmbiguous=isReservedGroupName(prevName)||(doc['node-groups']||[]).some(other=>other!==row&&safeName(other.name)===prevName);
    if(prevAmbiguous){
      groupNames.set(row,nextName);
      render();notifyDocumentChanged();
      return;
    }
    const stats=renameGroupReferences(doc,prevName,nextName);
    groupNames.set(row,nextName);
    if(ruleTargetFilter===prevName)ruleTargetFilter=nextName;
    // Preserve unrelated inline edit drafts; only rewrite draft target if the draft STILL points to prevName!
    selectedRuleIds.clear();
    if(editingRuleDraft){
      if(editingRuleDraft.structured&&editingRuleDraft.target===prevName)editingRuleDraft.target=nextName;
      if(parseRuleLine(editingRuleDraft.baseRaw).target===prevName){
        editingRuleDraft.baseRaw=replaceRuleTarget(editingRuleDraft.baseRaw,nextName);
      }
      if(!editingRuleDraft.structured&&parseRuleLine(editingRuleDraft.rawText).target===prevName){
        editingRuleDraft.rawText=replaceRuleTarget(editingRuleDraft.rawText,nextName);
      }
    }
    for(const [,d] of groupRuleDrafts){
      if(d.baseRaw&&parseRuleLine(d.baseRaw).target===prevName){
        d.baseRaw=replaceRuleTarget(d.baseRaw,nextName);
      }
      if(d.isRaw&&d.raw&&parseRuleLine(d.raw).target===prevName){
        d.raw=replaceRuleTarget(d.raw,nextName);
      }
    }
    if(stats.rulesUpdated||stats.groupsUpdated||stats.providersUpdated){
      const parts=[];
      if(stats.rulesUpdated)parts.push(`${stats.rulesUpdated} 条分流规则`);
      if(stats.groupsUpdated)parts.push(`${stats.groupsUpdated} 个组引用`);
      if(stats.providersUpdated)parts.push(`${stats.providersUpdated} 个规则集代理`);
      showToast(`已自动同步更新 ${parts.join('、')} 至「${nextName}」。`,{tone:'info'});
    }
    render();
    notifyDocumentChanged();
  }

  function commitProviderRename(row,candidate=row.name) {
    if(isEditorLocked())return;
    const rawName=typeof candidate==='string'?candidate:'';
    const nextName=rawName.trim();
    const prevName=providerNames.get(row)||'';
    if(!nextName){
      if(!prevName){pendingNameDrafts.delete(row);row.name='';render();return;}
      const msg='规则集名称不能为空，已保留原名称。';
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    if(!isValidProviderName(nextName)){
      const msg='规则集名称不能包含逗号、换行符或超过 200 字符（未联动已有引用）。';
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    const collision=ruleProviderEntries(doc).some(entry=>entry.row!==row&&safeName(entry.row.name)===nextName);
    if(collision){
      const msg=`已存在名为「${nextName}」的规则集，请改用其他名称（未联动已有引用）。`;
      pendingNameDrafts.set(row,{value:rawName,error:msg});
      showToast(msg,{tone:'error'});
      render();notifyDocumentChanged();
      return;
    }
    pendingNameDrafts.delete(row);
    row.name=nextName;
    if(!prevName){
      providerNames.set(row,nextName);
      render();notifyDocumentChanged();
      return;
    }
    if(prevName===nextName){render();return;}
    const prevAmbiguous=ruleProviderEntries(doc).some(entry=>entry.row!==row&&safeName(entry.row.name)===prevName);
    if(prevAmbiguous){providerNames.set(row,nextName);render();notifyDocumentChanged();return;}
    const updated=renameRuleProviderReferences(doc,prevName,nextName);
    providerNames.set(row,nextName);
    // Always synchronize active inline edit drafts referencing prevName even when updated === 0
    // (e.g. a draft points to X while committed rules only reference Y, then X->Z and Y->X).
    if(editingRuleDraft){
      if(editingRuleDraft.baseRaw){
        editingRuleDraft.baseRaw=replaceRuleProvider(editingRuleDraft.baseRaw,prevName,nextName);
      }
      if(editingRuleDraft.structured&&editingRuleDraft.kind==='RULE-SET'&&safeName(editingRuleDraft.payload)===prevName){
        editingRuleDraft.payload=nextName;
      }
      if(!editingRuleDraft.structured&&editingRuleDraft.rawText){
        editingRuleDraft.rawText=replaceRuleProvider(editingRuleDraft.rawText,prevName,nextName);
      }
    }
    for(const [,d] of groupRuleDrafts){
      if(d.baseRaw)d.baseRaw=replaceRuleProvider(d.baseRaw,prevName,nextName);
      if(!d.isRaw&&d.kind==='RULE-SET'&&safeName(d.payload)===prevName)d.payload=nextName;
      if(d.isRaw&&d.raw)d.raw=replaceRuleProvider(d.raw,prevName,nextName);
    }
    if(updated>0){
      selectedRuleIds.clear();
      showToast(`已自动同步更新 ${updated} 条 RULE-SET 引用至「${nextName}」。`,{tone:'info'});
    }
    render();
    notifyDocumentChanged();
  }

  function openDeleteGroupDialog(row,role,trigger) {
    if(isEditorLocked())return;
    const title=role==='policy'?'策略组':'节点组';
    const name=safeName(row.name);
    // Always evaluate committed identity so a rejected rename draft never skips reference migration on delete!
    const owned=hasCommittedGroupIdentity(row);
    const stats=owned?groupUsageStats(doc,name):{ruleCount:0,memberOfCount:0,preProxyCount:0,providerProxyCount:0,preProxyHolders:[]};
    const hasRefs=owned&&(stats.ruleCount||stats.memberOfCount||stats.preProxyCount||stats.providerProxyCount);
    if(!hasRefs){
      confirmAction(`删除此${title}？`,{title:`删除${title}`,accept:'确认删除',trigger}).then(accepted=>{
        if(!accepted||isEditorLocked())return;
        const at=doc['node-groups'].indexOf(row);
        if(at<0)return;
        pendingNameDrafts.delete(row);
        doc['node-groups'].splice(at,1);
        if(owned&&ruleTargetFilter===name)ruleTargetFilter='';
        clearVolatileSelection();
        render();notifyDocumentChanged();
        body.querySelector(`[data-editor-section="${role==='policy'?'policy-groups':'node-groups'}"] .editor-add`)?.focus({preventScroll:true});
      });
      return;
    }

    const dialog=el('dialog',{class:'ui-dialog application-dialog editor-dialog','aria-labelledby':'editor-delete-group-title'});
    const heading=el('h2',{id:'editor-delete-group-title',text:`删除${title}：${name}`});
    const summaryParts=[];
    if(stats.ruleCount)summaryParts.push(`${stats.ruleCount} 条分流规则`);
    if(stats.memberOfCount)summaryParts.push(`${stats.memberOfCount} 个组的成员引用`);
    if(stats.preProxyCount)summaryParts.push(`${stats.preProxyCount} 个前置代理配置`);
    if(stats.providerProxyCount)summaryParts.push(`${stats.providerProxyCount} 个规则集下载代理`);
    const desc=el('p',{class:'editor-dialog-desc',text:`「${name}」当前关联了 ${summaryParts.join('、')}。删除前请确认处理方式：`});

    const optionsWrap=el('div',{class:'editor-delete-options'});

    let ruleAction='migrate';
    const targetSelect=el('select',{class:'input','aria-label':'规则迁移目标策略'});
    populateTargetSelect(targetSelect,'DIRECT',{excludeNames:[name]});
    const fallbackCandidates=[...policyGroupNames(),...nodeGroupNames(),'DIRECT','REJECT'].filter(item=>item!==name);
    if(fallbackCandidates.length)targetSelect.value=fallbackCandidates[0];

    if(stats.ruleCount>0){
      const radioName='editor-delete-mode-'+(++serial);
      const migrateRadio=el('input',{type:'radio',name:radioName,value:'migrate',checked:true});
      const deleteRadio=el('input',{type:'radio',name:radioName,value:'delete'});
      const syncRadio=()=>{ruleAction=deleteRadio.checked?'delete':'migrate';targetSelect.disabled=ruleAction==='delete';};
      migrateRadio.onchange=syncRadio;deleteRadio.onchange=syncRadio;
      optionsWrap.append(
        el('label',{class:'editor-radio-card'},[
          migrateRadio,
          el('div',{class:'editor-radio-body'},[
            el('strong',{text:`将 ${stats.ruleCount} 条关联规则迁移到其他策略`}),
            targetSelect,
          ]),
        ]),
        el('label',{class:'editor-radio-card'},[
          deleteRadio,
          el('div',{class:'editor-radio-body'},[
            el('strong',{text:`同时删除这 ${stats.ruleCount} 条关联规则`}),
            el('span',{class:'subtext',text:'其他组中的成员引用与规则集代理将一并清理。'}),
          ]),
        ]),
      );
    }

    let preProxyAction='disable';
    const preProxySelect=el('select',{class:'input','aria-label':'前置代理迁移目标'});
    if(stats.preProxyCount>0){
      populateTargetSelect(preProxySelect,'DIRECT',{excludeNames:[name,...stats.preProxyHolders],onlyPreProxy:true});
      const preRadioName='editor-delete-preproxy-'+(++serial);
      const disablePreRadio=el('input',{type:'radio',name:preRadioName,value:'disable',checked:true});
      const migratePreRadio=el('input',{type:'radio',name:preRadioName,value:'migrate'});
      const syncPre=()=>{preProxyAction=migratePreRadio.checked?'migrate':'disable';preProxySelect.disabled=preProxyAction!=='migrate';};
      disablePreRadio.onchange=syncPre;migratePreRadio.onchange=syncPre;
      syncPre();
      optionsWrap.append(
        el('label',{class:'editor-radio-card'},[
          disablePreRadio,
          el('div',{class:'editor-radio-body'},[
            el('strong',{text:`关闭 ${stats.preProxyCount} 个节点组的前置代理开关`}),
            el('span',{class:'subtext',text:'避免留下无效或空的前置代理配置导致校验失败。'}),
          ]),
        ]),
        el('label',{class:'editor-radio-card'},[
          migratePreRadio,
          el('div',{class:'editor-radio-body'},[
            el('strong',{text:`将这 ${stats.preProxyCount} 个节点组的前置代理改用为：`}),
            preProxySelect,
          ]),
        ]),
      );
    }

    if(!stats.ruleCount&&!stats.preProxyCount){
      optionsWrap.append(el('p',{class:'subtext',text:'确认删除后将自动清理其他组的成员引用或规则集下载代理设置。'}));
    }

    const cancel=button('取消',()=>dialog.close(),{autofocus:true});
    const confirmBtn=button('确认删除',()=>{
      if(isEditorLocked()){dialog.close();return;}
      const at=doc['node-groups'].indexOf(row);
      dialog.close();
      if(at<0)return;
      pendingNameDrafts.delete(row);
      const result=deleteGroupWithMigration(doc,at,{
        ruleAction:stats.ruleCount>0?ruleAction:'delete',
        targetGroup:stats.ruleCount>0?(targetSelect.value||'DIRECT'):'',
        preProxyAction:stats.preProxyCount>0?preProxyAction:'disable',
        preProxyTarget:stats.preProxyCount>0&&preProxyAction==='migrate'?preProxySelect.value:'',
      });
      if(ruleTargetFilter===name)ruleTargetFilter='';
      clearVolatileSelection();
      render();notifyDocumentChanged();
      const parts=[];
      if(result.rulesMigrated)parts.push(`已将 ${result.rulesMigrated} 条规则迁移至「${targetSelect.value}」`);
      if(result.rulesRemoved)parts.push(`已删除 ${result.rulesRemoved} 条关联规则`);
      if(result.preProxyUpdated)parts.push(`已迁移 ${result.preProxyUpdated} 个前置代理`);
      if(result.preProxyDisabled)parts.push(`已关闭 ${result.preProxyDisabled} 个前置代理`);
      showToast(`已删除「${name}」${parts.length?'，'+parts.join('、'):'并清理相关引用'}。`,{tone:'success'});
      body.querySelector(`[data-editor-section="${role==='policy'?'policy-groups':'node-groups'}"] .editor-add`)?.focus({preventScroll:true});
    },{class:'btn btn-danger'});

    dialog.append(heading,desc,optionsWrap,el('div',{class:'ui-dialog-footer dialog-actions'},[cancel,confirmBtn]));
    openModalDialog(dialog,trigger);
  }

  function openBatchImportDialog({target='',lockTarget=false,trigger=document.activeElement}={}) {
    if(isEditorLocked())return;
    const dialog=el('dialog',{class:'ui-dialog application-dialog editor-dialog editor-batch-dialog','aria-labelledby':'editor-batch-title'});
    const heading=el('h2',{id:'editor-batch-title',text:lockTarget&&target?`批量导入规则到「${target}」`:'智能批量粘贴规则'});
    const intro=el('p',{class:'editor-dialog-desc',text:'每行粘贴一条网址、域名、通配符、IP、网段或已有 Clash 规则，系统会自动识别类型并可逐条调整。'});

    let activeTarget=target||policyGroupNames()[0]||nodeGroupNames()[0]||'DIRECT';
    const targetSelect=el('select',{class:'input','aria-label':'目标策略'});
    populateTargetSelect(targetSelect,activeTarget);
    targetSelect.disabled=lockTarget;
    targetSelect.onchange=()=>{activeTarget=targetSelect.value;paintPreview();};
    const targetField=el('label',{class:'editor-field editor-batch-target'},[el('span',{text:'目标策略'}),targetSelect]);

    const textarea=el('textarea',{
      class:'input mono editor-batch-input',rows:'6',
      placeholder:'https://chatgpt.com/\nopenai.com\n*.claude.ai\n8.8.8.8\n192.168.1.0/24',
      'aria-label':'粘贴待识别的规则内容',
    });

    const previewWrap=el('div',{class:'editor-batch-preview'});
    const summaryBar=el('div',{class:'editor-batch-summary'});
    let parsedItems=[];
    const initialEntries=manualRuleEntries(doc);
    const existingSet=new Set(initialEntries.map(e=>e.parsed.trimmed));
    const hasExistingMatch=initialEntries.some(e=>e.parsed.kind==='MATCH');

    function buildValidLine(item) {
      if(!item||item.invalid||!activeTarget)return '';
      const line=formatBatchItem(item,activeTarget);
      if(!line)return '';
      const verified=parseRuleLine(line);
      if(verified.invalid||verified.target!==activeTarget)return '';
      return line;
    }

    const submitBtn=button('确认添加',()=>{
      if(isEditorLocked()){dialog.close();return;}
      if(!activeTarget){showToast('请先选择目标策略。',{tone:'error'});return;}
      const validLines=[];
      let invalidSkipped=0;
      for(const item of parsedItems){
        if(!item.selected)continue;
        const line=buildValidLine(item);
        if(!line){invalidSkipped++;continue;}
        validLines.push(line);
      }
      // Single O(N + M) bulk insertion!
      const bulk=insertRuleLines(doc,validLines,{position:'after-group',targetName:activeTarget,matchMode:'skip'});
      const added=bulk.added,skipped=bulk.skipped+invalidSkipped;
      dialog.close();
      if(added>0){
        clearVolatileSelection();
        render();notifyDocumentChanged();
        showToast(`已添加 ${added} 条规则到「${activeTarget}」${skipped?`（跳过 ${skipped} 条重复或无效项）`:''}。`,{tone:'success'});
      }else{
        showToast(skipped?'所选规则均已存在或无效，未重复添加。':'没有可添加的有效规则。',{tone:'info'});
      }
    },{class:'btn btn-brand'});

    function updateSummary() {
      const seenInBatch=new Set();
      let ready=0,dup=0,invalidCount=0,batchHasMatch=hasExistingMatch;
      for(const item of parsedItems){
        if(!item.selected)continue;
        const line=buildValidLine(item);
        if(!line){invalidCount++;continue;}
        if(item.kind==='MATCH'&&batchHasMatch){dup++;continue;}
        if(existingSet.has(line)||seenInBatch.has(line)){dup++;continue;}
        if(item.kind==='MATCH')batchHasMatch=true;
        seenInBatch.add(line);ready++;
      }
      const notes=[];
      if(dup)notes.push(`跳过 ${dup} 条重复/已有兜底`);
      if(invalidCount)notes.push(`${invalidCount} 条无效`);
      summaryBar.textContent=parsedItems.length
        ?`已识别 ${parsedItems.length} 条，将新增 ${ready} 条${notes.length?`（${notes.join('，')}）`:''}`
        :'粘贴内容后将在此实时展示转换预览。';
      submitBtn.textContent=ready>0?`确认添加（${ready} 条）`:'确认添加';
      submitBtn.disabled=ready===0||!activeTarget;
    }

    function paintPreview() {
      if(!parsedItems.length){
        previewWrap.replaceChildren(el('p',{class:'editor-empty',text:'暂无识别结果。支持粘贴 URL、域名、*.通配符、IP/CIDR、geosite:xxx 或现有 Clash 规则。'}));
        updateSummary();
        return;
      }
      const table=el('table',{class:'editor-batch-table'});
      table.append(el('thead',{},[el('tr',{},[
        el('th',{class:'w-min',text:'选'}),
        el('th',{text:'原始内容'}),
        el('th',{text:'匹配类型'}),
        el('th',{text:'匹配内容'}),
        el('th',{text:'说明'}),
      ])]));
      const tbody=el('tbody');
      const seen=new Set();
      let batchHasMatch=hasExistingMatch;
      const rowPainters=[];
      const isUnchangedManualFix=it=>it.needsManualFix&&String(it.payload||'').trim().toLowerCase()===String(it.initialPayload||'').trim().toLowerCase();
      const refreshAllRowBadges=()=>{
        const liveSeen=new Set();
        let liveMatch=hasExistingMatch;
        parsedItems.forEach((it,i)=>{
          if(!it.preserveRaw&&it.kind!=='RAW'){
            if(isUnchangedManualFix(it)){
              it.invalid=true;
              delete it.validationError;
            }else{
              it.needsManualFix=false;
              const checked=validateStructuredRule({kind:it.kind,payload:it.payload,target:activeTarget||'DIRECT',extra:it.extra||''});
              it.invalid=!checked.valid;
              if(!checked.valid&&checked.error)it.validationError=checked.error;
              else delete it.validationError;
            }
          }
          const l=buildValidLine(it);
          const mDup=it.kind==='MATCH'&&liveMatch;
          const dup=Boolean(l)&&(existingSet.has(l)||liveSeen.has(l)||mDup);
          if(it.selected&&l&&!dup){
            liveSeen.add(l);
            if(it.kind==='MATCH')liveMatch=true;
          }
          rowPainters[i]?.(dup,mDup);
        });
      };

      parsedItems.forEach((item,idx)=>{
        const checkItemValidity=()=>{
          if(!item.preserveRaw&&item.kind!=='RAW'){
            if(isUnchangedManualFix(item)){
              item.invalid=true;
              delete item.validationError;
              return;
            }
            item.needsManualFix=false;
            const checked=validateStructuredRule({kind:item.kind,payload:item.payload,target:activeTarget||'DIRECT',extra:item.extra||''});
            item.invalid=!checked.valid;
            if(!checked.valid&&checked.error)item.validationError=checked.error;
            else delete item.validationError;
          }
        };
        checkItemValidity();
        const line=buildValidLine(item);
        const isMatchDup=item.kind==='MATCH'&&batchHasMatch;
        const isDup=Boolean(line)&&(existingSet.has(line)||seen.has(line)||isMatchDup);
        if(item.selected&&line&&!isDup){
          seen.add(line);
          if(item.kind==='MATCH')batchHasMatch=true;
        }

        const tr=el('tr',{class:item.invalid?'has-issue':isDup?'is-duplicate':''});
        const noteCell=el('td',{class:'editor-batch-note'});
        const paintRowNote=(rowDup,rowMatchDup)=>{
          tr.className=item.invalid?'has-issue':rowDup?'is-duplicate':'';
          noteCell.replaceChildren(el('span',{text:item.validationError||item.note}));
          if(item.extra)noteCell.append(el('span',{class:'badge editor-pill-flag',text:item.extra}));
          if(item.invalid)noteCell.append(el('span',{class:'ui-badge','data-tone':'error',text:'无效'}));
          else if(rowDup)noteCell.append(el('span',{class:'ui-badge','data-tone':'warn',text:rowMatchDup?'已有兜底':'已存在'}));
        };
        rowPainters[idx]=paintRowNote;
        paintRowNote(isDup,isMatchDup);

        const check=el('input',{type:'checkbox',checked:item.selected,'aria-label':`选择第 ${idx+1} 条识别规则：${item.raw}`});
        check.onchange=()=>{item.selected=check.checked;refreshAllRowBadges();updateSummary();};

        const typeCell=el('td');
        const payloadCell=el('td');
        if(item.preserveRaw){
          typeCell.append(el('span',{class:'badge editor-rule-badge','data-tone':'logic',text:item.kind}));
          payloadCell.append(el('span',{class:'mono',text:item.payload}));
        }else{
          const typeSelect=el('select',{class:'input','aria-label':`第 ${idx+1} 条匹配类型`});
          // Never show DOMAIN-SUFFIX while item.kind is 'RAW': show an explicit placeholder option until user chooses a valid type!
          populateRuleTypeSelect(typeSelect,item.kind,{allowPlaceholder:item.kind==='RAW'});
          typeSelect.onchange=()=>{
            item.kind=typeSelect.value;
            item.needsManualFix=false;
            if(NO_RESOLVE_TYPES.has(item.kind)&&!item.extra)item.extra='no-resolve';
            else if(!NO_RESOLVE_TYPES.has(item.kind)&&item.extra==='no-resolve')item.extra='';
            checkItemValidity();
            if(!item.invalid){item.selected=true;item.note='已手动修正规则类型';}
            paintPreview();
          };
          const payloadInput=el('input',{
            class:'input mono',value:item.payload,
            disabled:item.kind==='MATCH',
            placeholder:RULE_TYPE_MAP.get(item.kind)?.placeholder||'',
            'aria-label':`第 ${idx+1} 条匹配内容`,
          });
          payloadInput.oninput=()=>{
            item.payload=payloadInput.value;
            refreshAllRowBadges();
            updateSummary();
          };
          typeCell.append(typeSelect);
          payloadCell.append(payloadInput);
        }

        tr.append(
          el('td',{class:'w-min'},[check]),
          el('td',{class:'mono editor-batch-raw',text:item.raw,title:item.raw}),
          typeCell,
          payloadCell,
          noteCell,
        );
        tbody.append(tr);
      });
      table.append(tbody);
      previewWrap.replaceChildren(table);
      updateSummary();
    }

    textarea.oninput=()=>{
      parsedItems=parseBatchPaste(textarea.value,{knownTargets:[...policyGroupNames(),...nodeGroupNames()]});
      paintPreview();
    };

    paintPreview();
    const cancel=button('取消',()=>dialog.close());
    dialog.append(
      heading,intro,
      el('div',{class:'ui-dialog-body editor-batch-body'},[targetField,textarea,summaryBar,previewWrap]),
      el('div',{class:'ui-dialog-footer dialog-actions'},[cancel,submitBtn]),
    );
    if(openModalDialog(dialog,trigger))textarea.focus({preventScroll:true});
  }

  async function loadDialog(trigger,load){
    if(isEditorLocked())return;
    const revision=editRevision;
    try{
      const module=await load();
      if(!isEditorLocked()&&revision===editRevision&&trigger.isConnected&&!host.hidden)return module;
    }catch{
      if(!stopped)showToast('弹窗加载失败，请检查连接后重试。',{tone:'error'});
    }
  }

  async function openLibrary(trigger,target='',tab='services'){
    const module=await loadDialog(trigger,()=>import('./routing-dialog.js'));
    if(!module)return;
    const {routingDialog}=module;
    const baseline=JSON.stringify(doc);
    const members=[...new Set([...nodeGroupNames(),...policyGroupNames(),'DIRECT','REJECT'])];
    const {dialog,search}=routingDialog({
      el,button,doc,catalog:geoCatalog,target,tab,members,defaultMember:members[0],
      commit(plan,modal){
        if(!modal.open||isEditorLocked())return;
        if(baseline!==JSON.stringify(doc)||hasPendingDrafts()){
          showToast('请先确认未完成的编辑，再重新打开服务库。',{tone:'error'});return;
        }
        const result=addCatalogRules(doc,...plan.args);
        if(!target){
          const row={name:plan.group,subs:[],include:plan.include};
          setGroupMode(row,plan.mode);
          roles.set(row,'policy');groupNames.set(row,row.name);expanded.set(row,true);
          doc['node-groups'].push(row);
        }
        for(const provider of result.providers)providerNames.set(provider,provider.name);
        modal.close();
        clearVolatileSelection();render();notifyDocumentChanged();
        showToast('已为「'+plan.group+'」添加 '+result.added+' 条规则。',{tone:'success'});
      },
    });
    if(openModalDialog(dialog,trigger))search.focus({preventScroll:true});
  }

  function openTemplateDialog({mode='attach',targetGroup='',trigger=document.activeElement}={}) {
    if(isEditorLocked())return;
    const isCreate=mode==='create';
    const dialog=el('dialog',{class:'ui-dialog application-dialog editor-dialog editor-template-dialog','aria-labelledby':'editor-template-title'});
    const heading=el('h2',{id:'editor-template-title',text:isCreate?'从分流模板创建策略组':`从分流模板添加到「${targetGroup}」`});

    let selectedTemplate=ROUTING_TEMPLATES[0];
    let selectedServices=new Set(selectedTemplate.services.filter(s=>s.defaultChecked).map(s=>s.id));
    let sourceMode='online';
    let providerProxy='';
    let newGroupName=selectedTemplate.defaultGroupName;
    let newGroupMode='manual';
    let newGroupMembers=new Set();

    function pickDefaultMembers(tpl) {
      if(tpl.defaultMembers?.length)return new Set(tpl.defaultMembers);
      const nodes=nodeGroupNames();
      if(nodes.length)return new Set([nodes[0]]);
      const policies=policyGroupNames();
      if(policies.length)return new Set([policies[0]]);
      return new Set(['DIRECT']);
    }
    newGroupMembers=pickDefaultMembers(selectedTemplate);

    const grid=el('div',{class:'editor-template-grid',role:'listbox','aria-label':'选择分流模板'});
    const detailHost=el('div',{class:'editor-template-detail'});
    const submitBtn=button(isCreate?'创建策略组并添加规则':'添加到当前策略组',()=>{
      if(isEditorLocked()){dialog.close();return;}
      let finalTarget=targetGroup;
      if(isCreate){
        finalTarget=newGroupName.trim();
        if(!isUsableGroupName(finalTarget)){showToast(isReservedGroupName(finalTarget)?`「${finalTarget}」是内置策略名称，不能用作策略组名。`:'策略组名称不能为空，且不能包含逗号或换行符。',{tone:'error'});return;}
        if((doc['node-groups']||[]).some(r=>safeName(r.name)===finalTarget)){
          showToast(`已存在名为「${finalTarget}」的组，请改用其他名称或直接向该组添加模板。`,{tone:'error'});
          return;
        }
        const created={name:finalTarget,subs:[],include:[...newGroupMembers]};
        setGroupMode(created,newGroupMode);
        roles.set(created,'policy');
        groupNames.set(created,finalTarget);
        expanded.set(created,true);
        doc['node-groups'].push(created);
      }
      const res=applyTemplateSelection(doc,finalTarget,{
        templateId:selectedTemplate.id,
        serviceIds:[...selectedServices],
        sourceMode,
        providerProxy,
      });
      for(const p of res.addedProviders){
        if(safeName(p.name))providerNames.set(p,safeName(p.name));
      }
      dialog.close();
      if(isCreate||res.rulesAdded>0||res.providersAdded>0){
        clearVolatileSelection();
        render();notifyDocumentChanged();
      }
      const conflictNote=res.conflicts.length
        ?`（同名冲突已另建规则集：${res.conflicts.map(c=>`${c.originalName}→${c.resolvedName}`).join('、')}）`
        :'';
      if(isCreate){
        showToast(`已创建策略组「${finalTarget}」，新增 ${res.rulesAdded} 条规则${res.providersAdded?`与 ${res.providersAdded} 个在线规则集`:''}${conflictNote}。`,{tone:'success'});
        const lastPolicy=root.querySelector('[data-editor-section="policy-groups"] > .item:last-of-type');
        lastPolicy?.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      }else if(res.rulesAdded>0||res.providersAdded>0){
        showToast(`已向「${finalTarget}」添加 ${res.rulesAdded} 条规则${res.providersAdded?`、${res.providersAdded} 个在线规则集`:''}${res.rulesSkipped?`（跳过 ${res.rulesSkipped} 条重复）`:''}${conflictNote}。`,{tone:'success'});
      }else{
        showToast('所选模板规则均已存在，当前配置未作改动。',{tone:'info'});
      }
    },{class:'btn btn-brand'});

    function selectTemplate(tpl,focusActive=false) {
      selectedTemplate=tpl;
      selectedServices=new Set(tpl.services.filter(s=>s.defaultChecked).map(s=>s.id));
      newGroupName=tpl.defaultGroupName;
      newGroupMembers=pickDefaultMembers(tpl);
      renderGrid();renderDetail();
      if(focusActive)grid.querySelector('[aria-selected="true"]')?.focus({preventScroll:true});
    }

    function renderGrid() {
      grid.replaceChildren();
      ROUTING_TEMPLATES.forEach((tpl,idx)=>{
        const active=tpl.id===selectedTemplate.id;
        const card=el('button',{
          type:'button',
          class:'editor-template-card'+(active?' is-active':''),
          role:'option',
          tabindex:active?'0':'-1',
          'aria-selected':String(active),
          onclick:()=>selectTemplate(tpl),
          onkeydown:event=>{
            let nextIdx=-1;
            if(event.key==='ArrowRight'||event.key==='ArrowDown')nextIdx=(idx+1)%ROUTING_TEMPLATES.length;
            else if(event.key==='ArrowLeft'||event.key==='ArrowUp')nextIdx=(idx-1+ROUTING_TEMPLATES.length)%ROUTING_TEMPLATES.length;
            else if(event.key==='Home')nextIdx=0;
            else if(event.key==='End')nextIdx=ROUTING_TEMPLATES.length-1;
            if(nextIdx>=0){event.preventDefault();selectTemplate(ROUTING_TEMPLATES[nextIdx],true);}
          },
        },[
          el('span',{class:'editor-template-icon',text:tpl.icon}),
          el('span',{class:'editor-template-name',text:tpl.name}),
        ]);
        grid.append(card);
      });
      if(isCreate){
        grid.append(el('button',{
          type:'button',
          class:'editor-template-card editor-template-custom',
          onclick:()=>{
            if(isEditorLocked()){dialog.close();return;}
            dialog.close();
            const row={name:'',subs:[],include:[]};
            roles.set(row,'policy');
            expanded.set(row,true);
            doc['node-groups'].push(row);
            clearVolatileSelection();
            render();notifyDocumentChanged();
            const last=root.querySelector('[data-editor-section="policy-groups"] > .item:last-of-type');
            last?.querySelector('input')?.focus({preventScroll:true});
            last?.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
          },
        },[
          el('span',{class:'editor-template-icon',text:'＋'}),
          el('span',{class:'editor-template-name',text:'自定义'}),
        ]));
      }
    }

    function computePreviewStats() {
      let rulesCount=0,providersCount=0,conflictCount=0;
      const existingProviders=ruleProviderEntries(doc).map(e=>e.row);
      const defaults=ruleSetDefaults();
      const plannedNames=new Set();
      for(const svc of selectedTemplate.services){
        if(!selectedServices.has(svc.id))continue;
        const useOnline=sourceMode==='online'&&svc.online.length>0&&!svc.alwaysLocal;
        if(useOnline){
          for(const spec of svc.online){
            rulesCount++;
            const exact=existingProviders.find(p=>p.url===spec.url&&(p.behavior||defaults.behavior)===(spec.behavior||defaults.behavior)&&(p.format||defaults.format)===(spec.format||defaults.format));
            if(!exact&&!plannedNames.has(spec.name)){
              plannedNames.add(spec.name);
              providersCount++;
              if(existingProviders.some(p=>safeName(p.name)===spec.name))conflictCount++;
            }
          }
        }else{
          rulesCount+=svc.local.length;
        }
      }
      return {rulesCount,providersCount,conflictCount};
    }

    function renderDetail() {
      detailHost.replaceChildren();
      detailHost.append(
        el('div',{class:'editor-template-header'},[
          el('strong',{text:`${selectedTemplate.icon} ${selectedTemplate.name}`}),
          el('span',{class:'subtext',text:selectedTemplate.summary}),
        ]),
      );

      if(isCreate){
        const groupBox=el('div',{class:'editor-template-group-setup'});
        const nameInput=el('input',{class:'input',value:newGroupName,placeholder:'如 🤖 AI 服务'});
        nameInput.oninput=()=>{newGroupName=nameInput.value;updateSubmitState();};
        const modeBar=el('div',{class:'editor-modes',role:'radiogroup','aria-label':'策略组模式'});
        const modeName='tpl-mode-'+(++serial);
        for(const [val,label] of [['manual','手动选择'],['speedtest','自动测速'],['smart','智能测速']]){
          const radio=el('input',{type:'radio',name:modeName,value:val,checked:newGroupMode===val});
          radio.onchange=()=>{if(radio.checked)newGroupMode=val;};
          modeBar.append(el('label',{},[radio,el('span',{text:label})]));
        }
        const memberChoices=[...new Set([...nodeGroupNames(),...policyGroupNames(),'DIRECT','REJECT'])];
        const memberChips=el('div',{class:'editor-template-members'});
        for(const member of memberChoices){
          const active=newGroupMembers.has(member);
          const chip=el('button',{
            type:'button',
            class:'editor-choice-chip'+(active?' is-selected':''),
            'aria-pressed':String(active),
            text:member,
            onclick:()=>{
              if(newGroupMembers.has(member))newGroupMembers.delete(member);
              else newGroupMembers.add(member);
              chip.classList.toggle('is-selected',newGroupMembers.has(member));
              chip.setAttribute('aria-pressed',String(newGroupMembers.has(member)));
            },
          });
          memberChips.append(chip);
        }
        groupBox.append(
          el('div',{class:'editor-template-row'},[
            el('label',{class:'editor-field'},[el('span',{text:'策略组名称'}),nameInput]),
            el('div',{class:'editor-field'},[el('span',{text:'运行模式'}),modeBar]),
          ]),
          el('div',{class:'editor-field'},[
            el('span',{text:'包含成员（点击勾选节点组或策略）'}),
            memberChips,
          ]),
        );
        detailHost.append(groupBox);
      }

      const svcList=el('div',{class:'editor-template-services'});
      for(const svc of selectedTemplate.services){
        const checked=selectedServices.has(svc.id);
        const cb=el('input',{type:'checkbox',checked});
        cb.onchange=()=>{
          if(cb.checked)selectedServices.add(svc.id);
          else selectedServices.delete(svc.id);
          updatePreviewSummary();
        };
        const badgeText=sourceMode==='online'&&svc.online.length&&!svc.alwaysLocal
          ?`在线规则集 · ${svc.online.map(s=>s.name).join(', ')}`
          :`本地规则 · ${svc.local.length} 条`;
        svcList.append(el('label',{class:'editor-template-service'},[
          cb,
          el('span',{class:'editor-template-service-label',text:svc.label}),
          el('span',{class:'badge',text:badgeText}),
        ]));
      }
      detailHost.append(
        el('div',{class:'editor-field'},[el('span',{text:'勾选需要分流的服务'}),svcList]),
      );

      const hasAnyOnline=selectedTemplate.services.some(s=>s.online.length>0&&!s.alwaysLocal);
      if(hasAnyOnline){
        const srcName='tpl-src-'+(++serial);
        const onlineRadio=el('input',{type:'radio',name:srcName,value:'online',checked:sourceMode==='online'});
        const localRadio=el('input',{type:'radio',name:srcName,value:'local',checked:sourceMode==='local'});
        onlineRadio.onchange=()=>{if(onlineRadio.checked){sourceMode='online';renderDetail();}};
        localRadio.onchange=()=>{if(localRadio.checked){sourceMode='local';renderDetail();}};

        const sourceRow=el('div',{class:'editor-template-source'},[
          el('span',{class:'editor-field-label',text:'规则来源'}),
          el('div',{class:'editor-modes'},[
            el('label',{},[onlineRadio,el('span',{text:'在线规则集（自动更新，MetaCubeX MRS）'})]),
            el('label',{},[localRadio,el('span',{text:'本地域名 / IP 规则'})]),
          ]),
        ]);
        if(sourceMode==='online'){
          const proxySelect=el('select',{class:'input','aria-label':'规则集下载代理（可选）'});
          proxySelect.append(el('option',{value:'',text:'默认直连下载（留空）'}));
          for(const name of [...new Set([...policyGroupNames(),...nodeGroupNames(),'DIRECT'])]){
            proxySelect.append(el('option',{value:name,text:name}));
          }
          proxySelect.value=providerProxy;
          proxySelect.onchange=()=>{providerProxy=proxySelect.value;};
          sourceRow.append(el('label',{class:'editor-field editor-template-proxy'},[
            el('span',{text:'下载规则集使用的代理（可选）'}),
            proxySelect,
          ]));
        }
        detailHost.append(sourceRow);
      }

      const previewNote=el('p',{class:'editor-template-preview-note'});
      detailHost.append(previewNote);
      const updatePreviewSummary=()=>{
        const {rulesCount,providersCount,conflictCount}=computePreviewStats();
        previewNote.textContent=rulesCount>0
          ?`预计添加 ${rulesCount} 条分流规则${providersCount?`，并自动配置 ${providersCount} 个在线规则集提供商`:''}${conflictCount?`（其中 ${conflictCount} 个与现有同名规则集不同，将自动使用独立名称避免覆盖）`:''}。`
          :'请至少勾选一个服务项。';
        updateSubmitState();
      };
      updatePreviewSummary();
    }

    function updateSubmitState() {
      const hasServices=selectedServices.size>0;
      const validName=!isCreate||isUsableGroupName(newGroupName.trim());
      submitBtn.disabled=!hasServices||!validName;
    }

    renderGrid();renderDetail();
    const cancel=button('取消',()=>dialog.close());
    dialog.append(
      heading,
      el('div',{class:'ui-dialog-body editor-template-body'},[grid,detailHost]),
      el('div',{class:'ui-dialog-footer dialog-actions'},[cancel,submitBtn]),
    );
    openModalDialog(dialog,trigger);
  }

  function renderPolicyGroupRules(row,analysis) {
    const renderedVersion=rulesMutationVersion;
    const groupName=safeName(row.name);
    const owned=hasOwnedGroupIdentity(row);
    const matched=owned?(analysis.byTarget.get(groupName)||[]):[];
    const wrap=el('div',{class:'editor-group-rules','data-group-rules':owned?groupName:''});
    const head=el('div',{class:'editor-group-rules-head'},[
      el('span',{class:'editor-group-rules-title',text:'关联规则'}),
      el('span',{class:'badge',text:`${matched.length} 条`}),
    ]);
    wrap.append(head);
    const linked=[...new Set(matched.map(entry=>analysis.labels?.get(entry.id)).filter(Boolean))];
    if(linked.length)wrap.append(el('div',{class:'routing-linked',text:'关联服务 · '+linked.join('、')}));

    if(!owned){
      const nameDraft=pendingNameDrafts.get(row);
      const reason=nameDraft?.error
        ?nameDraft.error
        :nameDraft
          ?'组名称修改尚未确认，请按回车或失焦确认后再操作关联规则。'
          :!groupName
            ?'请先填写策略组名称，再直接在此配置关联分流规则。'
            :isReservedGroupName(groupName)
              ?`「${groupName}」为内置策略名称，请改用其他名称后再配置关联规则。`
              :!isValidGroupName(groupName)
                ?'策略组名称包含非法字符（如逗号或换行），请修正后再配置关联规则。'
                :`「${groupName}」与已有组重名，请修改为唯一名称后再配置关联规则。`;
      wrap.append(el('p',{class:'editor-empty',text:reason}));
      if(nameDraft){
        wrap.append(button('还原原名称',()=>{pendingNameDrafts.delete(row);render();notifyDocumentChanged();},{class:'btn btn-ghost btn-sm'}));
      }
      return wrap;
    }

    const list=el('div',{class:'editor-group-rules-list'});
    if(!matched.length){
      list.append(el('p',{class:'editor-empty',text:'暂无关联规则。可直接添加、批量粘贴域名/IP，或从常用模板一键导入。'}));
    }else{
      const limit=groupRuleLimit.get(row)||60;
      const visible=matched.slice(0,limit);
      for(const entry of visible){
        const {parsed}=entry;
        let draft=groupRuleDrafts.get(entry.id);
        // Drop stale draft if the underlying rule was changed from another view!
        if(draft&&draft.baseRaw!==entry.raw){
          groupRuleDrafts.delete(entry.id);
          draft=undefined;
        }
        const rowEl=el('div',{class:'editor-group-rule-row','data-rule-id':entry.id});
        const issues=analysis.issuesById.get(entry.id)||[];

        if(parsed.structured||(draft&&!draft.isRaw)){
          const activeKind=draft?draft.kind:parsed.kind;
          const activePayload=draft?draft.payload:parsed.payload;
          let activeExtra=draft?draft.extra:(parsed.extra||'');
          const baseRaw=draft?draft.baseRaw:entry.raw;

          const typeSelect=el('select',{class:'input editor-rule-type-select','aria-label':'匹配类型'});
          populateRuleTypeSelect(typeSelect,activeKind);
          const payloadInput=el('input',{
            class:'input mono editor-rule-payload-input',
            value:activePayload,
            disabled:activeKind==='MATCH',
            placeholder:RULE_TYPE_MAP.get(activeKind)?.placeholder||'',
            'aria-label':'匹配内容',
          });
          if(activeKind==='RULE-SET')payloadInput.setAttribute('list','editor-ruleset-choices');
          if(activeKind==='MATCH')payloadInput.placeholder='匹配所有剩余流量';

          const draftBadge=el('span',{class:'ui-badge editor-rule-issue-pill',hidden:!draft});
          const syncDraftBadge=()=>{
            const cur=groupRuleDrafts.get(entry.id);
            if(!cur){draftBadge.hidden=true;return;}
            draftBadge.hidden=false;
            draftBadge.dataset.tone=cur.valid?'info':'error';
            draftBadge.title=cur.error||'按回车或失焦后确认修改';
            draftBadge.textContent=cur.valid?'待确认':'待修正';
          };
          syncDraftBadge();

          // Transactional editing: keystrokes ONLY update the local draft so intermediate values (e.g. /24 -> /3 -> /33)
          // NEVER leak into doc.rules! Commit happens atomically on blur/change/Enter/explicit type/flag action.
          const stageDraft=()=>{
            if(isEditorLocked())return;
            const kind=typeSelect.value,payload=payloadInput.value;
            const checked=validateStructuredRule({kind,payload,target:groupName,extra:activeExtra});
            if(checked.valid&&checked.line===baseRaw){
              groupRuleDrafts.delete(entry.id);
            }else{
              groupRuleDrafts.set(entry.id,{kind,payload,extra:activeExtra,baseRaw,valid:checked.valid,error:checked.error||''});
            }
            syncDraftBadge();
          };

          const commitDraft=({rerender=true,focusPayload=false,silentInvalid=false}={})=>{
            if(isEditorLocked())return;
            if(!hasOwnedGroupIdentity(row)){handleStaleRuleRef('组名称尚未生效，请先修正或还原组名。');return;}
            if(renderedVersion!==rulesMutationVersion){handleStaleRuleRef();return;}
            const kind=typeSelect.value,payload=payloadInput.value;
            if(kind==='MATCH'&&hasOtherMatchRule(doc,entry.blockIndex,entry.lineIndex)){
              showToast('已存在兜底规则（MATCH），不能再将其他规则改为 MATCH，请直接修改现有 MATCH 的目标策略。',{tone:'error'});
              groupRuleDrafts.delete(entry.id);
              if(rerender)render();
              return;
            }
            const checked=validateStructuredRule({kind,payload,target:groupName,extra:activeExtra});
            if(!checked.valid){
              groupRuleDrafts.set(entry.id,{kind,payload,extra:activeExtra,baseRaw,valid:false,error:checked.error});
              if(!silentInvalid)showToast(checked.error+'，原规则保持不变。',{tone:'error'});
              if(rerender){
                render();
                if(focusPayload){
                  root.querySelector(`[data-group-rules="${escAttr(groupName)}"] [data-rule-id="${escAttr(entry.id)}"] .editor-rule-payload-input`)?.focus({preventScroll:true});
                }
              }else{
                syncDraftBadge();
              }
              return;
            }
            if(checked.line===baseRaw){
              groupRuleDrafts.delete(entry.id);
              if(rerender)render();else syncDraftBadge();
              return;
            }
            if(!updateRuleLine(doc,entry.blockIndex,entry.lineIndex,checked.line,baseRaw)){
              handleStaleRuleRef('该规则已在其他位置被修改，已刷新为最新内容，请重新编辑。');
              return;
            }
            clearDraftsForRule(entry.id);
            notifyDocumentChanged();
            if(rerender)render();
          };

          typeSelect.onchange=()=>{
            const nextKind=typeSelect.value;
            if(nextKind==='MATCH')payloadInput.value='';
            if(NO_RESOLVE_TYPES.has(nextKind)&&!activeExtra)activeExtra='no-resolve';
            else if(!NO_RESOLVE_TYPES.has(nextKind)&&activeExtra==='no-resolve')activeExtra='';
            const needsPayload=nextKind!=='MATCH'&&!payloadInput.value.trim();
            commitDraft({rerender:true,focusPayload:needsPayload,silentInvalid:needsPayload});
          };
          payloadInput.oninput=stageDraft;
          payloadInput.onchange=()=>commitDraft({rerender:true});
          payloadInput.onkeydown=event=>{
            if(event.key==='Enter'){event.preventDefault();commitDraft({rerender:true});}
            if(event.key==='Escape'){event.preventDefault();groupRuleDrafts.delete(entry.id);render();}
          };

          rowEl.append(typeSelect,payloadInput);
          if(NO_RESOLVE_TYPES.has(activeKind)||activeExtra==='no-resolve'){
            const nrBtn=button('no-resolve',()=>{
              activeExtra=activeExtra==='no-resolve'?'':'no-resolve';
              commitDraft({rerender:true});
            },{class:'btn btn-ghost editor-flag-toggle'+(activeExtra==='no-resolve'?' is-active':''),'aria-pressed':String(activeExtra==='no-resolve'),title:'IP / GeoIP 规则跳过 DNS 解析'});
            rowEl.append(nrBtn);
          }
          rowEl.append(draftBadge);
          if(draft){
            rowEl.append(button('还原',()=>{groupRuleDrafts.delete(entry.id);render();},{class:'btn btn-ghost btn-sm',title:'放弃未完成修改并恢复原规则'}));
          }
        }else{
          const baseRaw=draft?.isRaw?draft.baseRaw:entry.raw;
          const badge=el('span',{class:'badge editor-rule-badge','data-tone':'logic',text:parsed.kind==='RAW'?'自定义':parsed.kind});
          const rawInput=el('input',{class:'input mono editor-rule-payload-input',value:draft?.isRaw?draft.raw:entry.raw,'aria-label':'原始规则'});
          const rawDraftBadge=el('span',{class:'ui-badge editor-rule-issue-pill',hidden:!draft?.isRaw});
          const syncRawBadge=()=>{
            const cur=groupRuleDrafts.get(entry.id);
            if(!cur||!cur.isRaw){rawDraftBadge.hidden=true;return;}
            rawDraftBadge.hidden=false;
            rawDraftBadge.dataset.tone=cur.valid?'info':'error';
            rawDraftBadge.title=cur.error||'按回车或失焦后确认修改';
            rawDraftBadge.textContent=cur.valid?'待确认':'待修正';
          };
          syncRawBadge();
          const commitRaw=()=>{
            if(isEditorLocked())return;
            if(!hasOwnedGroupIdentity(row)){handleStaleRuleRef('组名称尚未生效，请先修正或还原组名。');return;}
            if(renderedVersion!==rulesMutationVersion){handleStaleRuleRef();return;}
            const next=rawInput.value.trim();
            if(!next||next===baseRaw){groupRuleDrafts.delete(entry.id);render();return;}
            const checked=validateRawRuleEdit(next,entry.blockIndex,entry.lineIndex);
            if(!checked.valid){
              groupRuleDrafts.set(entry.id,{isRaw:true,raw:rawInput.value,baseRaw,valid:false,error:checked.error});
              showToast(checked.error,{tone:'error'});
              render();
              return;
            }
            if(!updateRuleLine(doc,entry.blockIndex,entry.lineIndex,next,baseRaw)){
              handleStaleRuleRef();
              return;
            }
            clearDraftsForRule(entry.id);
            render();notifyDocumentChanged();
          };
          rawInput.oninput=()=>{
            if(isEditorLocked())return;
            const trimmed=rawInput.value.trim();
            if(trimmed===baseRaw){groupRuleDrafts.delete(entry.id);}
            else{
              const checked=trimmed?validateRawRuleEdit(trimmed,entry.blockIndex,entry.lineIndex):{valid:false,error:'规则不能为空'};
              groupRuleDrafts.set(entry.id,{isRaw:true,raw:rawInput.value,baseRaw,valid:checked.valid,error:checked.error||''});
            }
            syncRawBadge();
          };
          rawInput.onchange=commitRaw;
          rawInput.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();commitRaw();}if(event.key==='Escape'){groupRuleDrafts.delete(entry.id);render();}};
          rowEl.append(badge,rawInput,rawDraftBadge);
          if(draft?.isRaw){
            rowEl.append(button('还原',()=>{groupRuleDrafts.delete(entry.id);render();},{class:'btn btn-ghost btn-sm',title:'放弃未完成修改并恢复原规则'}));
          }
        }

        if(issues.length&&!draft){
          const firstIssue=issues[0];
          rowEl.append(el('span',{class:'ui-badge editor-rule-issue-pill','data-tone':firstIssue.tone,title:issues.map(i=>i.message).join('；'),text:firstIssue.code==='duplicate'?'重复':firstIssue.code==='invalidProvider'?'规则集未定义':firstIssue.code==='afterMatch'?'兜底后':'异常'}));
        }

        const delBtn=button('×',()=>{
          if(isEditorLocked())return;
          if(!hasOwnedGroupIdentity(row)){handleStaleRuleRef('组名称尚未生效，请先修正或还原组名。');return;}
          if(renderedVersion!==rulesMutationVersion||!removeRuleLine(doc,entry.blockIndex,entry.lineIndex,entry.raw)){
            handleStaleRuleRef();
            return;
          }
          clearVolatileSelection();
          render();notifyDocumentChanged();
        },{class:'btn btn-ghost editor-rule-del','aria-label':'删除此规则',title:'删除此规则'});
        rowEl.append(delBtn);
        list.append(rowEl);
      }
      if(matched.length>visible.length){
        list.append(button(`显示全部 ${matched.length} 条关联规则（当前显示 ${visible.length} 条）`,()=>{
          groupRuleLimit.set(row,matched.length);
          render();
        },{class:'btn btn-ghost btn-sm'}));
      }
    }
    wrap.append(list);

    // Inline quick-add bar
    const quickOpen=Boolean(groupQuickAddOpen.get(row));
    if(quickOpen){
      const addType=el('select',{class:'input editor-rule-type-select','aria-label':'新规则匹配类型'});
      populateRuleTypeSelect(addType,'DOMAIN-SUFFIX');
      const addPayload=el('input',{class:'input mono editor-rule-payload-input',placeholder:RULE_TYPE_MAP.get('DOMAIN-SUFFIX').placeholder,'aria-label':'新规则匹配内容'});
      let addExtra='';
      const nrToggle=button('no-resolve',()=>{
        addExtra=addExtra==='no-resolve'?'':'no-resolve';
        nrToggle.classList.toggle('is-active',addExtra==='no-resolve');
        nrToggle.setAttribute('aria-pressed',String(addExtra==='no-resolve'));
      },{class:'btn btn-ghost editor-flag-toggle',hidden:true,'aria-pressed':'false'});

      const syncQuickAddType=()=>{
        const kind=addType.value;
        addPayload.disabled=kind==='MATCH';
        addPayload.placeholder=RULE_TYPE_MAP.get(kind)?.placeholder||'';
        if(kind==='RULE-SET')addPayload.setAttribute('list','editor-ruleset-choices');
        else addPayload.removeAttribute('list');
        if(kind==='MATCH')addPayload.value='';
        const supportsNr=NO_RESOLVE_TYPES.has(kind);
        nrToggle.hidden=!supportsNr;
        addExtra=supportsNr?'no-resolve':'';
        nrToggle.classList.toggle('is-active',addExtra==='no-resolve');
        nrToggle.setAttribute('aria-pressed',String(addExtra==='no-resolve'));
      };
      addType.onchange=syncQuickAddType;
      const lookup=geoLookup(addType,addPayload);

      const commitQuickAdd=()=>{
        if(isEditorLocked()||!lookup.accept())return;
        const kind=addType.value;
        const payload=addPayload.value.trim();
        const checked=validateStructuredRule({kind,payload,target:groupName,extra:addExtra});
        if(!checked.valid){
          showToast(checked.error,{tone:'error'});
          addPayload.focus();
          return;
        }
        const res=insertRuleLine(doc,checked.line,{position:kind==='MATCH'?'end':'after-group',targetName:groupName,matchMode:'skip'});
        if(res.duplicate){
          showToast(res.reason==='match-exists'?'已存在兜底规则（MATCH），请在下方规则表修改其目标策略。':'该规则已存在，无需重复添加。',{tone:'info'});
          addPayload.select();
          return;
        }
        clearVolatileSelection();
        render();notifyDocumentChanged();
        const nextInput=root.querySelector(`[data-group-rules="${escAttr(groupName)}"] .editor-quick-add .editor-rule-payload-input`);
        nextInput?.focus({preventScroll:true});
      };
      addPayload.onkeydown=event=>{
        if(event.key==='Enter'){event.preventDefault();commitQuickAdd();}
        if(event.key==='Escape'){event.preventDefault();groupQuickAddOpen.set(row,false);render();}
      };
      const quickBar=el('div',{class:'editor-quick-add'},[
        addType,addPayload,nrToggle,
        button('添加',commitQuickAdd,{class:'btn btn-brand btn-sm'}),
        button('收起',()=>{groupQuickAddOpen.set(row,false);render();},{class:'btn btn-ghost btn-sm'}),
        lookup.box,
      ]);
      wrap.append(quickBar);
    }

    const actions=el('div',{class:'editor-group-rules-actions'},[
      button('＋ 添加规则',()=>{
        if(isEditorLocked())return;
        groupQuickAddOpen.set(row,true);
        render();
        root.querySelector(`[data-group-rules="${escAttr(groupName)}"] .editor-quick-add .editor-rule-payload-input`)?.focus({preventScroll:true});
      },{class:'btn btn-sm editor-rule-action-primary'}),
      button('添加服务',event=>openLibrary(event.currentTarget,groupName),{class:'btn btn-sm btn-brand'}),
      button('规则集查询',event=>openLibrary(event.currentTarget,groupName,'sets'),{class:'btn btn-sm'}),
      button('批量导入',event=>openBatchImportDialog({target:groupName,lockTarget:true,trigger:event.currentTarget}),{class:'btn btn-sm'}),
      button('从模板添加',event=>openTemplateDialog({mode:'attach',targetGroup:groupName,trigger:event.currentTarget}),{class:'btn btn-sm'}),
    ]);
    wrap.append(actions);
    return wrap;
  }

  function section(key,title,create,fields,role,{analysis,extraFooterButtons=[]}={}) {
    const rows=doc[key],entries=rows.map((row,index)=>({row,index})).filter(({row})=>!role||roles.get(row)===role);
    const sectionId=role==='policy'?'policy-groups':key,sectionClass=role==='node'?'groups':sectionId;
    const area=el('section',{class:sectionClass+' editor-section','data-editor-section':sectionId});
    if(role)area.dataset.groupSection=role;
    const top=el('div',{class:'editor-section-heading'},[el('h3',{text:title+'（'+entries.length+'）'})]);
    const focusItem=selector=>{
      const item=root.querySelector(selector);
      item?.querySelector('input')?.focus({preventScroll:true});
      item?.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    };
    const add=button('＋ 添加'+title,()=>{
      if(isEditorLocked())return;
      const row=create();
      if(role)roles.set(row,role);
      expanded.set(row,true);rows.push(row);
      render();notifyDocumentChanged();focusItem('.'+sectionClass+' > .item:last-of-type');
    });add.setAttribute('aria-label','添加'+title);add.classList.add('editor-add');area.append(top);
    if(role==='policy'&&!entries.length)area.append(el('p',{class:'editor-empty',text:'暂无策略组。点击下方「＋ 添加策略组」或「从模板创建」快速开始。'}));
    entries.forEach(({row,index},ordinal)=>{
      const titleText=()=>`${ordinal+1}. ${(pendingNameDrafts.has(row)?pendingNameDrafts.get(row).value:row.name)||row.remark||title}`;
      const item=el('details',{class:'item'}),itemTitle=el('strong',{text:titleText()}),tools=el('summary',{class:'editor-item-tools'},[itemTitle]);
      if(role){item.dataset.groupIndex=index;item.dataset.groupRole=role;}
      if(role){
        const linked=[...new Set((analysis.byTarget.get(safeName(row.name))||[]).map(e=>analysis.labels.get(e.id)).filter(Boolean))];
        const selectIcon=button('',async()=>{
          const module=await loadDialog(selectIcon,()=>import('./routing-picker.js'));
          if(!module)return;
          const {picker}=module;
          const {dialog,search}=picker({el,button,row,role,choose(id,modal){
            if(!modal.open||isEditorLocked()||!doc[key].includes(row))return;
            modal.close();
            if((row['x-lovest-icon']||'')===id)return;
            if(id)row['x-lovest-icon']=id;else delete row['x-lovest-icon'];
            render();notifyDocumentChanged();
          }});
          if(openModalDialog(dialog,selectIcon))search.focus({preventScroll:true});
        },{class:'routing-icon-button',title:'更换图标','aria-label':'更换图标 · '+(row.name||title)});
        selectIcon.append(iconView(el,groupIcon(row,role,linked)));
        tools.prepend(selectIcon);
        const memberCount=(row.include||[]).length;
        const ruleCount=hasOwnedGroupIdentity(row)?(analysis?.countByTarget.get(safeName(row.name))||0):0;
        const metaWrap=el('span',{class:'editor-item-meta'},[
          el('span',{class:'badge',text:`${memberCount} 个成员`}),
          ...(role==='policy'||ruleCount>0?[el('span',{class:'badge'+(ruleCount>0?' editor-badge-accent':''),text:`${ruleCount} 条规则`})]:[]),
        ]);
        tools.append(metaWrap);
      }
      item.open=expanded.get(row)??ordinal===0;
      item.addEventListener('input',event=>{if(['name','remark'].includes(event.target.dataset?.field))itemTitle.textContent=titleText();});
      for(const [label,offset]of [['上移',-1],['下移',1]]){
        const target=entries[ordinal+offset]?.index;
        const b=button(label,()=>{
          if(isEditorLocked())return;
          if(role){rows[index]=rows[target];rows[target]=row;}
          else move(rows,index,offset);
          render();notifyDocumentChanged();
        });
        b.disabled=target===undefined;b.classList.add('btn-ghost');tools.append(b);
      }
      const remove=button('删除',async()=>{
        if(isEditorLocked())return;
        if(role){
          openDeleteGroupDialog(row,role,remove);
          return;
        }
        if(!await confirmAction('删除此'+title+'？',{title:'删除'+title,accept:'确认删除',trigger:remove}))return;
        const at=doc[key]===rows?rows.indexOf(row):-1;
        if(isEditorLocked()||at<0)return;
        rows.splice(at,1);
        render();notifyDocumentChanged();
        body.querySelector('[data-editor-section="'+sectionId+'"] .editor-add')?.focus({preventScroll:true});
      });remove.classList.add('btn-ghost','editor-remove');tools.append(remove);
      const copy=button('复制',()=>{
        if(isEditorLocked())return;
        const duplicate=clone(row);
        delete duplicate._clash_id;
        if(role&&safeName(duplicate.name)){
          const existing=(doc['node-groups']||[]).map(g=>safeName(g.name)).filter(Boolean);
          duplicate.name=uniqueCopyName(duplicate.name,existing);
        }else if(safeName(duplicate.name)){
          const existing=rows.map(r=>safeName(r.name)).filter(Boolean);
          duplicate.name=uniqueCopyName(duplicate.name,existing);
        }
        expanded.set(duplicate,true);
        if(role){
          roles.set(duplicate,role);
          if(isValidGroupName(safeName(duplicate.name)))groupNames.set(duplicate,safeName(duplicate.name));
          rows.push(duplicate);
        }else{
          rows.splice(index+1,0,duplicate);
        }
        render();notifyDocumentChanged();
        if(role)focusItem(`[data-group-index="${rows.length-1}"]`);
      });copy.classList.add('btn-ghost');tools.append(copy);
      if(role){
        const nextRole=role==='node'?'policy':'node',convertText=role==='node'?'转为策略组':'转为节点组';
        const convert=button(convertText,async()=>{
          if(isEditorLocked())return;
          if(role==='node'&&hasNodeFilters(row)&&!await confirmAction('转换将清除订阅来源、关键词和前置代理设置。',{title:convertText,accept:'确认转换',trigger:convert}))return;
          const at=doc[key]===rows?rows.indexOf(row):-1;
          if(isEditorLocked()||at<0)return;
          setGroupRole(row,nextRole);roles.set(row,nextRole);expanded.set(row,true);
          render();notifyDocumentChanged();focusItem(`[data-group-index="${at}"]`);
        });
        convert.classList.add('btn-ghost');tools.append(convert);
      }

      const contentHost=el('div',{class:'editor-item-content'});
      let hydrated=false;
      const hydrate=()=>{
        if(hydrated)return;
        hydrated=true;
        contentHost.replaceChildren(...fields(row,role,{analysis}),advanced(row));
      };
      item._hydrate=hydrate;
      if(item.open||!role)hydrate();
      item.addEventListener('toggle',()=>{
        if(!item.isConnected)return;
        expanded.set(row,item.open);
        if(item.open&&!hydrated){hydrate();panel.editorRendered();}
      });
      item.append(tools,contentHost);
      area.append(item);
    });
    area.append(el('div',{class:'editor-section-footer'},[add,...extraFooterButtons]));
    return area;
  }

  function subscription(row){
    const local=row.source_type==='static';
    const kind=field(row,'source_type','来源','select',{default:'url',choices:[['url','订阅链接'],['static','静态 YAML']],
      change:value=>{
        if(value==='static'){delete row.url;row.update_mode='manual';row.isforced=false;}
        else {delete row.static_file;row.url='';}
        render();notifyDocumentChanged();
      }});
    const source=local?field(row,'static_file','静态文件名','text',{placeholder:'nodes.yaml'}):field(row,'url','订阅链接','url');
    const address=source.querySelector('input');
    const note=el('span',{role:'status'}),picker=el('input',{type:'file',hidden:true,accept:'.yaml,.yml'});
    const choose=button(local?'选择 YAML':'上传 YAML 覆盖',()=>picker.click());
    const tools=el('div',{class:'export-actions'},[choose,note]);
    const text=el('textarea',{class:'input',placeholder:'粘贴包含 proxies 的 YAML，最多 1 MiB',rows:5,spellcheck:'false'});
    picker.onchange=async()=>{
      const file=picker.files[0];picker.value='';
      if(!file||isEditorLocked())return;
      const name=row.name;
      try{
        if(file.size>(local?1:4)*1024*1024)throw Error(local?'文件超过 1 MiB。':'文件超过 4 MiB。');
        const yaml=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
        if(!tools.isConnected||isEditorLocked()||row.name!==name)return;
        if(local){
          text.value=yaml;row.static_file=address.value=file.name;notifyDocumentChanged();
          note.textContent='待保存静态文件。';return;
        }
        if(!name?.trim()){note.textContent='请先填写订阅名称并保存，再上传覆盖节点。';return;}
        if(!await confirmAction('覆盖 '+name+' 的缓存？配置变化时将重启并验收网关。',{title:'上传 YAML',accept:'覆盖节点',trigger:choose}))return;
        if(!tools.isConnected||row.name!==name)return;
        note.textContent='正在校验并应用…';
        await panel.upload(name,yaml);
        note.textContent='已提交，请查看任务状态。';
      }catch(error){note.textContent=error.message;}
    };
    const controls=[el('div',{class:'row editor-grid'},[field(row,'name','名称'),kind,source])];
    if(!local)controls.push(field(row,'isforced','强制覆盖节点名称','checkbox'));
    controls.push(tools);
    if(!local){guardUrlInput(address,()=>row.url);return controls;}
    const files=el('select',{class:'input','aria-label':'已保存的静态源'});
    const reload=async()=>{
      try{
        const data=await panel.request('static');
        files.replaceChildren(el('option',{value:'',text:'选择已保存的文件'}),...data.files.map(f=>
          el('option',{value:f.filename,text:f.filename+' · '+f.nodes+' 个节点'})));
        files.value=data.files.some(f=>f.filename===row.static_file)?row.static_file:'';
      }catch(error){note.textContent=error.message;}
    };
    files.onchange=()=>{if(files.value){row.static_file=address.value=files.value;text.value='';notifyDocumentChanged();}};
    const write=async remove=>{
      const filename=(row.static_file||'').trim();
      if(isEditorLocked())return;
      if(!filename){note.textContent='请先填写静态文件名（如 self.yaml）。';return;}
      if(!remove&&!text.value.trim()){note.textContent='请先选择或粘贴包含 proxies 的 YAML 内容。';return;}
      if((remove||Array.from(files.options).some(o=>o.value===filename))&&
         !await confirmAction((remove?'删除':'覆盖')+'静态文件 '+filename+'？',{title:'管理静态源',accept:'确认',trigger:remove?del:save}))return;
      if(isEditorLocked()||!tools.isConnected)return;
      try{
        const result=await panel.staticFile(remove?{filename,delete:true}:{filename,yaml:text.value});
        note.textContent=remove?'文件已删除。':'已保存 '+result.nodes+' 个节点。请保存并应用订阅配置，已引用的同名文件在网关重启后生效。';
        text.value='';await reload();
      }catch(error){note.textContent=error.message;}
    };
    const save=button('保存静态文件',()=>write(false)),del=button('删除文件',()=>write(true));
    tools.prepend(files);tools.append(save,del);controls.push(el('label',{class:'editor-field'},[text]));
    reload();
    return controls;
  }

  function chips(row,key,label,{choices=[],placeholder='添加',display=value=>value}={}) {
    const wrap=el('div',{class:'editor-token-row',role:'group','aria-label':label}),tokens=el('div',{class:'editor-tokens'}),entry=el('div',{class:'editor-token-entry',hidden:''}),input=el('input',{class:'input','aria-label':'新增'+label,'data-field':key,placeholder}),add=button('＋ '+placeholder,()=>{entry.hidden=false;add.hidden=true;input.focus();});
    add.classList.add('editor-token-add');
    const values=()=>Array.isArray(row[key])?row[key]:[];
    function paint(){tokens.replaceChildren(...values().map((value,index)=>el('span',{class:'editor-token'},[el('span',{text:display(value)}),el('button',{type:'button','aria-label':'移除'+label+'：'+value,text:'×',onclick:()=>{if(isEditorLocked())return;row[key]=values().filter((_,i)=>i!==index);paint();notifyDocumentChanged();}})])));}
    const commit=()=>{if(isEditorLocked())return;const additions=input.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);if(additions.length){row[key]=[...values()];for(const value of additions)if(!row[key].includes(value))row[key].push(value);paint();notifyDocumentChanged();}input.value='';entry.hidden=true;add.hidden=false;};
    input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();commit();}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();input.value='';entry.hidden=true;add.hidden=false;add.focus();}};
    // Keep a typed token in the document when the user moves to another field.
    input.onchange=commit;
    if(typeof choices==='function'||choices.length){
      const id='editor-choices-'+(++serial),list=el('datalist',{id});input.setAttribute('list',id);entry.append(list);
      input.addEventListener('focus',()=>{
        const names=typeof choices==='function'?choices():choices;
        list.replaceChildren(...names.map(value=>el('option',{value})));
      });
    }
    entry.prepend(input);entry.append(button('添加',commit));paint();wrap.append(el('span',{class:'editor-inline-label',text:label}),tokens,add,entry);return wrap;
  }

  function group(row,role,{analysis}={}){
    const policy=role==='policy',title=policy?'策略组':'节点组';
    const mode=groupMode(row),modes=el('div',{class:'editor-modes',role:'radiogroup','aria-label':title+'模式'}),modeName='editor-mode-'+(++serial);
    for(const[value,modeTitle]of [['manual','手动选择'],['speedtest','自动测速'],['smart','智能测速']]){
      const input=el('input',{type:'radio',name:modeName,value});
      input.checked=mode===value;
      input.onchange=()=>{if(!isEditorLocked()&&input.checked){setGroupMode(row,value);render();notifyDocumentChanged();}};
      modes.append(el('label',{},[input,el('span',{text:modeTitle})]));
    }
    const includeChoices=()=>{
      const rows=doc['node-groups'],builtins=['DIRECT','REJECT'];
      const groups=policy?['node','policy'].flatMap(kind=>rows.filter(r=>roles.get(r)===kind).map(r=>safeName(r.name))):rows.map(r=>safeName(r.name));
      return [...new Set([...(policy?[...groups,...builtins]:[...builtins,...groups]),...panel.nodeChoices().map(r=>r.name)])].filter(name=>name&&name!==safeName(row.name));
    };
    const nameField=deferredNameField(row,title+'名称',commitGroupRename);
    const grid=el('div',{class:'editor-group-body'},[el('div',{class:'editor-group-basics'},[nameField,modes])]);
    if(!policy)grid.append(
      chips(row,'keywords','包含关键词',{placeholder:'添加关键词'}),
      chips(row,'exclude_keywords','排除关键词',{placeholder:'添加排除关键词'}),
      chips(row,'subs','订阅来源',{choices:()=>['all',...doc.subs.map(value=>safeName(value.name)).filter(Boolean)],placeholder:'选择订阅来源',display:value=>value==='all'?'全部订阅':value})
    );
    grid.append(chips(row,'include',policy?'包含的组 / 策略':'固定节点 / 组',{choices:includeChoices,placeholder:'添加节点或组'}));
    const extra=el('div',{class:'editor-group-extra'});
    if(mode==='smart'||mode==='speedtest')extra.append(field(row,'speedtest_url','测速地址','url'));
    if(mode==='smart'){
      extra.append(field(row,'smart_sensitivity','切换灵敏度','select',{choices:[['lazy','保守（更少切换）'],['balanced','均衡（默认）'],['active','积极（更快响应）']],default:'balanced',change:value=>{if(value==='balanced')delete row.smart_sensitivity;}}));
      if(!policy){
        const subNames=doc.subs.map(s=>safeName(s.name)).filter(Boolean);
        extra.append(field(row,'smart_scope','智能判定范围','select',{choices:[['global','全组统一判定（默认）'],['per_sub','按订阅分别判定（各机场独立门控）'],['single_sub','限制单个订阅（框定主力机场）']],default:'global',change:value=>{setSmartScope(row,value,subNames[0]||'');render();}}));
        if(row.smart_scope==='single_sub'){
          const choices=[...new Set([...subNames,...(row.smart_sub?[row.smart_sub]:[])])];
          const subOptions=choices.length?choices.map(name=>[name,name]):[['','请先添加订阅']];
          extra.append(field(row,'smart_sub','限定订阅','select',{choices:subOptions,default:choices[0]||''}));
          const fbWrap=el('label',{class:'editor-field editor-check'}),fbInput=el('input',{type:'checkbox','data-field':'smart_fallback_other'});
          fbInput.checked=row.smart_fallback_other!==false;
          fbInput.addEventListener('change',()=>{if(!isEditorLocked())row.smart_fallback_other=fbInput.checked;});
          fbWrap.append(fbInput,el('span',{text:'主力订阅全挂时允许其他订阅兜底'}));
          extra.append(fbWrap,el('p',{class:'subtext',text:'日常仅在限定订阅内智能测速与选点；开启兜底后仅在主力全挂时临时切往其他订阅，恢复后自动切回。'}));
        }
      }
    }
    if(mode==='speedtest')extra.append(field(row,'interval','测速间隔（秒）','number',{min:1,default:600}));
    if(mode==='manual'){
      grid.append(field(row,'failover','故障转移','checkbox',{change:enabled=>{setGroupFailover(row,enabled);render();}}));
      if(row.failover)extra.append(field(row,'monitor_url','检测地址','url'),field(row,'expected_status','期望 HTTP 状态码'),field(row,'retries','重试次数','number',{min:0,max:100,default:3}),
        el('p',{class:'subtext',text:'平时可手动切换节点；当前节点连续检测失败时自动切换到延迟最低的可用节点。'}));
    }
    if(!policy){
      grid.append(field(row,'use_pre_proxy','使用前置代理','checkbox',{change:()=>{expanded.set(row,true);render();}}));
      if(row.use_pre_proxy)extra.append(field(row,'pre_proxy_group','前置代理组','text',{list:'node-choices'}));
    }
    if(extra.childElementCount)grid.append(extra);
    if(policy)grid.append(renderPolicyGroupRules(row,analysis));
    return [grid];
  }

  function ruleBlockFields(row){
    const choices=[['manual','手动规则'],['url','URL 下载'],['rule-set','规则集提供商']];
    const type=el('select',{'aria-label':'规则类型','data-field':'type',class:'input'});
    for(const [value,text]of choices)type.append(el('option',{value,text}));
    type.value=ruleType(row);
    type.onchange=()=>{
      if(isEditorLocked())return;
      pendingNameDrafts.delete(row);
      setRuleType(row,type.value);
      clearVolatileSelection();
      render();notifyDocumentChanged();
    };
    const grid=el('div',{class:'editor-grid'},[field(row,'remark','备注'),el('label',{class:'editor-field'},[el('span',{text:'规则类型'}),type])]);
    if(ruleType(row)==='manual'){
      // Sync policy-group rule lists as soon as raw text changes are committed so indices never drift.
      grid.append(field(row,'fixrule','规则（每行一条，顺序保持不变）','lines',{
        change:()=>{++rulesMutationVersion;},
        commit:()=>{clearVolatileSelection();render();},
      }));
    }else{
      grid.append(field(row,'url','规则链接','url'));
    }
    if(ruleType(row)==='rule-set'){
      const defaults=ruleSetDefaults();
      const formats=['auto','yaml','text','mrs'];
      grid.append(
        deferredNameField(row,'规则集名称',commitProviderRename),
        field(row,'behavior','规则行为','select',{choices:['domain','ipcidr','classical'].map(value=>[value,value]),default:defaults.behavior}),
        field(row,'format','格式','select',{choices:formats.map(value=>[value,value]),default:defaults.format}),
        field(row,'interval','更新间隔（秒）','number',{max:604800,default:defaults.interval}),
        field(row,'proxy','下载使用的代理','text',{list:'node-choices'}),
      );
    }
    if(ruleType(row)!=='rule-set')grid.append(field(row,'isforced','强制规则','checkbox'));
    return [grid];
  }

  function renderSubRulePanel(kind,title,items,createRow) {
    const isProvider=kind==='rule-set';
    const openState=isProvider?(providersPanelOpen??items.length>0):(urlPanelOpen??items.length>0);
    const panelEl=el('details',{class:'editor-subpanel','data-rule-subpanel':kind,open:openState});
    panelEl.addEventListener('toggle',()=>{
      if(!panelEl.isConnected)return;
      if(isProvider)providersPanelOpen=panelEl.open;else urlPanelOpen=panelEl.open;
    });
    const addBtn=button(`＋ 添加${title}`,()=>{
      if(isEditorLocked())return;
      const row=createRow();
      expanded.set(row,true);
      const insertedIdx=addRuleBlock(doc,row,{at:isProvider?'before-manual':'end'});
      if(isProvider)providersPanelOpen=true;else urlPanelOpen=true;
      clearVolatileSelection();
      render();notifyDocumentChanged();
      const item=root.querySelector(`[data-rule-subpanel="${kind}"] [data-rule-block-index="${insertedIdx}"]`);
      item?.querySelector('input')?.focus({preventScroll:true});
    },{class:'btn btn-sm'});
    const summary=el('summary',{class:'editor-subpanel-head'},[
      el('strong',{text:`${title}（${items.length}）`}),
      el('span',{class:'spacer'}),
      addBtn,
    ]);
    panelEl.append(summary);

    const listWrap=el('div',{class:'editor-subpanel-body'});
    if(!items.length){
      listWrap.append(el('p',{class:'editor-empty',text:isProvider?'暂无规则集提供商。从模板添加在线规则集时会自动创建，也可手动添加。':'暂无 URL 规则下载源。'}));
    }else{
      items.forEach(({row,index},ordinal)=>{
        const titleText=()=>`${ordinal+1}. ${row.name||row.remark||row.url||title}`;
        const item=el('details',{class:'item','data-rule-block-index':index});
        item.open=expanded.get(row)??false;
        item.addEventListener('toggle',()=>{if(item.isConnected)expanded.set(row,item.open);});
        const itemTitle=el('strong',{text:titleText()});
        item.addEventListener('input',event=>{if(['name','remark','url'].includes(event.target.dataset?.field))itemTitle.textContent=titleText();});
        const tools=el('summary',{class:'editor-item-tools'},[itemTitle]);
        if(isProvider&&row.format){
          tools.append(el('span',{class:'badge',text:`${row.behavior||'classical'} · ${row.format}`}));
        }
        const remove=button('删除',async()=>{
          if(isEditorLocked())return;
          if(!await confirmAction(`删除此${title}？`,{title:`删除${title}`,accept:'确认删除',trigger:remove}))return;
          const at=doc.rules.indexOf(row);
          if(isEditorLocked()||at<0)return;
          pendingNameDrafts.delete(row);
          doc.rules.splice(at,1);
          clearVolatileSelection();
          render();notifyDocumentChanged();
        },{class:'btn btn-ghost editor-remove'});
        tools.append(remove);

        const grid=el('div',{class:'editor-grid'});
        if(isProvider){
          const defaults=ruleSetDefaults();
          grid.append(
            deferredNameField(row,'规则集名称',commitProviderRename),
            field(row,'url','规则链接','url'),
            field(row,'behavior','规则行为','select',{choices:['domain','ipcidr','classical'].map(value=>[value,value]),default:defaults.behavior}),
            field(row,'format','格式','select',{choices:['auto','yaml','text','mrs'].map(value=>[value,value]),default:defaults.format}),
            field(row,'interval','更新间隔（秒）','number',{max:604800,default:defaults.interval}),
            field(row,'proxy','下载使用的代理','text',{list:'node-choices'}),
            field(row,'remark','备注'),
          );
        }else{
          grid.append(
            field(row,'remark','备注'),
            field(row,'url','规则链接','url'),
            field(row,'isforced','强制规则','checkbox'),
          );
        }
        item.append(tools,grid,advanced(row));
        listWrap.append(item);
      });
    }
    panelEl.append(listWrap);
    return panelEl;
  }

  function moveVisualRuleAndKeepSelection(fromFlat,toFlat) {
    if(isEditorLocked())return false;
    const before=manualRuleEntries(doc);
    const selectedFlats=new Set(before.filter(e=>selectedRuleIds.has(e.id)).map(e=>e.flatIndex));
    const editingFlat=editingRuleDraft?before.find(e=>e.id===editingRuleDraft.id)?.flatIndex:-1;
    if(!reorderVisualRule(doc,fromFlat,toFlat))return false;
    const after=manualRuleEntries(doc);
    selectedRuleIds.clear();
    for(const oldFlat of selectedFlats){
      const mapped=remapFlatIndexAfterMove(oldFlat,fromFlat,toFlat);
      const nextEntry=after[mapped];
      if(nextEntry)selectedRuleIds.add(nextEntry.id);
    }
    if(editingRuleDraft&&editingFlat>=0){
      const mapped=remapFlatIndexAfterMove(editingFlat,fromFlat,toFlat);
      const nextEntry=after[mapped];
      if(nextEntry){
        editingRuleDraft={...editingRuleDraft,id:nextEntry.id,blockIndex:nextEntry.blockIndex,lineIndex:nextEntry.lineIndex};
      }else{
        editingRuleDraft=null;
      }
    }
    groupRuleDrafts.clear();
    return true;
  }

  function renderRulesSection(analysis) {
    const area=el('section',{class:'rules editor-section','data-editor-section':'rules'});
    const totalEntries=analysis.entries.length;
    const providers=ruleProviderEntries(doc);
    const urlBlocks=urlRuleEntries(doc);

    // Clean stale selections and auto-exit issue filter once all issues have been resolved.
    const liveIds=new Set(analysis.entries.map(e=>e.id));
    for(const id of [...selectedRuleIds])if(!liveIds.has(id))selectedRuleIds.delete(id);
    if(editingRuleDraft&&!liveIds.has(editingRuleDraft.id))editingRuleDraft=null;
    if(onlyIssueRules&&analysis.summary.totalIssues===0)onlyIssueRules=false;

    const modeSwitcher=el('div',{class:'ui-segmented',role:'group','aria-label':'规则编辑视图'},[
      button('可视化编辑',()=>{rulesViewMode='visual';render();},{class:'','aria-pressed':String(rulesViewMode==='visual')}),
      button('原始文本',async event=>{
        if(rulesViewMode==='raw')return;
        if((editingRuleDraft||groupRuleDrafts.size>0)&&!await confirmAction('当前存在未保存的行内规则编辑，切换到原始文本将放弃未确认的修改，继续吗？',{title:'切换至原始文本',accept:'放弃草稿并切换',trigger:event.currentTarget}))return;
        if(stopped)return;
        rulesViewMode='raw';
        editingRuleDraft=null;
        groupRuleDrafts.clear();
        render();
      },{class:'','aria-pressed':String(rulesViewMode==='raw')}),
    ]);
    const top=el('div',{class:'editor-section-heading editor-rules-heading'},[
      el('h3',{text:`分流规则（共 ${totalEntries} 条）`}),
      el('span',{class:'spacer'}),
      modeSwitcher,
    ]);
    area.append(top);

    if(rulesViewMode==='raw'){
      // Render in effective priority order while keeping physical doc.rules indices intact so
      // adding/deleting/copying blocks NEVER silently inverts existing priorities!
      const ordered=orderedRuleBlocks(doc);
      const focusItem=selector=>{
        const item=root.querySelector(selector);
        item?.querySelector('input,textarea')?.focus({preventScroll:true});
        item?.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      };
      if(!ordered.length){
        area.append(el('p',{class:'editor-empty',text:'暂无规则块。'}));
      }
      ordered.forEach(({row,index},ordinal)=>{
        const titleText=()=>`${ordinal+1}. ${(pendingNameDrafts.has(row)?pendingNameDrafts.get(row).value:row.name)||row.remark||(ruleType(row)==='rule-set'?'规则集提供商':ruleType(row)==='url'?'URL 下载规则':'手动规则')}`;
        const item=el('details',{class:'item','data-rule-block-index':index});
        item.open=expanded.get(row)??ordinal===0;
        item.addEventListener('toggle',()=>{if(item.isConnected)expanded.set(row,item.open);});
        const itemTitle=el('strong',{text:titleText()});
        item.addEventListener('input',event=>{if(['name','remark'].includes(event.target.dataset?.field))itemTitle.textContent=titleText();});
        const tools=el('summary',{class:'editor-item-tools'},[itemTitle]);
        for(const [label,offset]of [['上移',-1],['下移',1]]){
          const target=ordered[ordinal+offset];
          const b=button(label,()=>{
            if(isEditorLocked())return;
            if(moveOrderedRuleBlock(doc,ordinal,offset)){
              clearVolatileSelection();render();notifyDocumentChanged();
            }
          },{class:'btn btn-ghost'});
          b.disabled=target===undefined;
          tools.append(b);
        }
        const remove=button('删除',async()=>{
          if(isEditorLocked())return;
          if(!await confirmAction('删除此规则块？',{title:'删除规则',accept:'确认删除',trigger:remove}))return;
          const at=doc.rules.indexOf(row);
          if(isEditorLocked()||at<0)return;
          pendingNameDrafts.delete(row);
          doc.rules.splice(at,1);
          clearVolatileSelection();render();notifyDocumentChanged();
        },{class:'btn btn-ghost editor-remove'});
        const copy=button('复制',()=>{
          if(isEditorLocked())return;
          const at=doc.rules.indexOf(row);
          if(at<0)return;
          const dupIdx=duplicateRuleBlock(doc,at);
          if(dupIdx>=0){
            expanded.set(doc.rules[dupIdx],true);
            clearVolatileSelection();render();notifyDocumentChanged();
          }
        },{class:'btn btn-ghost'});
        tools.append(remove,copy);
        item.append(tools,...ruleBlockFields(row),advanced(row));
        area.append(item);
      });
      const add=button('＋ 添加规则块',()=>{
        if(isEditorLocked())return;
        const row={fixrule:[]};
        expanded.set(row,true);
        const insertedIdx=addRuleBlock(doc,row,{at:'end'});
        clearVolatileSelection();render();notifyDocumentChanged();
        focusItem(`[data-rule-block-index="${insertedIdx}"]`);
      },{class:'btn editor-add','aria-label':'添加规则'});
      area.append(el('div',{class:'editor-section-footer'},[add]));
      return area;
    }

    // Visual mode
    const {summary}=analysis;
    if(summary.totalIssues>0){
      const alertBar=el('div',{class:'editor-rule-diagnostics'});
      const addPill=(count,tone,label)=>{
        if(!count)return;
        alertBar.append(el('span',{class:'ui-badge','data-tone':tone,text:`${label} ${count}`}));
      };
      addPill(summary.invalidTarget,'error','失效目标');
      addPill(summary.invalidProvider,'error','未定义规则集');
      addPill(summary.invalidSyntax,'error','语法无效');
      addPill(summary.duplicate,'warn','重复规则');
      addPill(summary.afterMatch,'warn','兜底后规则');
      addPill(summary.missingGeo,'warn','本机缺失');
      addPill(summary.unverified,'warn','待核验');
      addPill(summary.missingSource,'warn','来源缺失');
      addPill(summary.routeOverlap,'warn','可能覆盖');
      addPill(summary.accessMode,'warn','接入方式建议');
      addPill(summary.routeConflict,'warn','跨组冲突');
      alertBar.append(button(onlyIssueRules?'显示全部规则':'仅看异常规则',()=>{
        onlyIssueRules=!onlyIssueRules;
        if(onlyIssueRules)ruleTargetFilter='';
        render();
      },{class:'btn btn-sm btn-ghost'}));
      area.append(alertBar);
    }

    // Filter & action toolbar
    const searchInput=el('input',{
      type:'search',class:'input editor-rule-search',value:ruleSearch,
      placeholder:'搜索域名、IP、规则集或目标…','aria-label':'搜索分流规则',
    });
    searchInput.oninput=()=>{
      ruleSearch=searchInput.value;
      renderRulesTableInto(tableHost);
    };
    const filterSelect=el('select',{class:'input editor-rule-filter','aria-label':'按目标策略筛选'});
    populateTargetSelect(filterSelect,onlyIssueRules?'__issues__':ruleTargetFilter,{includeAll:true,includeIssueFilter:summary.totalIssues>0});
    filterSelect.onchange=()=>{
      if(filterSelect.value==='__issues__'){onlyIssueRules=true;ruleTargetFilter='';}
      else{onlyIssueRules=false;ruleTargetFilter=filterSelect.value;}
      render();
    };
    const toolbar=el('div',{class:'editor-rules-toolbar'},[
      searchInput,
      filterSelect,
      button('＋ 添加规则',()=>{if(!isEditorLocked()){globalQuickAddOpen=!globalQuickAddOpen;render();}},{class:'btn btn-sm editor-rule-action-primary'}),
      button('批量导入',event=>openBatchImportDialog({target:ruleTargetFilter||'',lockTarget:false,trigger:event.currentTarget}),{class:'btn btn-sm'}),
    ]);
    area.append(toolbar);

    // Global quick-add bar
    if(globalQuickAddOpen){
      const addType=el('select',{class:'input editor-rule-type-select','aria-label':'匹配类型'});
      populateRuleTypeSelect(addType,'DOMAIN-SUFFIX');
      const addPayload=el('input',{class:'input mono editor-rule-payload-input',placeholder:RULE_TYPE_MAP.get('DOMAIN-SUFFIX').placeholder,'aria-label':'匹配内容'});
      const addTarget=el('select',{class:'input editor-rule-target-select','aria-label':'目标策略'});
      const validTargets=new Set([...policyGroupNames(),...nodeGroupNames(),...BUILTIN_TARGETS]);
      const defaultTarget=(ruleTargetFilter&&validTargets.has(ruleTargetFilter))?ruleTargetFilter:(policyGroupNames()[0]||nodeGroupNames()[0]||'DIRECT');
      populateTargetSelect(addTarget,defaultTarget);
      const addPos=el('select',{class:'input editor-rule-pos-select','aria-label':'插入位置'});
      for(const [val,label] of [['before-match','兜底规则前'],['after-group','同策略规则后'],['top','最顶部'],['end','最末尾']]){
        addPos.append(el('option',{value:val,text:label}));
      }
      let addExtra='';
      const nrToggle=button('no-resolve',()=>{
        addExtra=addExtra==='no-resolve'?'':'no-resolve';
        nrToggle.classList.toggle('is-active',addExtra==='no-resolve');
        nrToggle.setAttribute('aria-pressed',String(addExtra==='no-resolve'));
      },{class:'btn btn-ghost editor-flag-toggle',hidden:true,'aria-pressed':'false'});

      addType.onchange=()=>{
        const kind=addType.value;
        addPayload.disabled=kind==='MATCH';
        addPayload.placeholder=RULE_TYPE_MAP.get(kind)?.placeholder||'';
        if(kind==='RULE-SET')addPayload.setAttribute('list','editor-ruleset-choices');
        else addPayload.removeAttribute('list');
        if(kind==='MATCH'){addPayload.value='';addPos.value='end';}
        const supportsNr=NO_RESOLVE_TYPES.has(kind);
        nrToggle.hidden=!supportsNr;
        addExtra=supportsNr?'no-resolve':'';
        nrToggle.classList.toggle('is-active',addExtra==='no-resolve');
        nrToggle.setAttribute('aria-pressed',String(addExtra==='no-resolve'));
      };
      const lookup=geoLookup(addType,addPayload);
      const commitGlobalAdd=()=>{
        if(isEditorLocked()||!lookup.accept())return;
        const kind=addType.value,payload=addPayload.value.trim(),target=addTarget.value;
        const checked=validateStructuredRule({kind,payload,target,extra:addExtra});
        if(!checked.valid){
          showToast(checked.error,{tone:'error'});
          if(kind!=='MATCH')addPayload.focus();
          return;
        }
        const res=insertRuleLine(doc,checked.line,{
          position:addPos.value,
          targetName:addPos.value==='after-group'?target:'',
          matchMode:kind==='MATCH'?'skip':'append',
        });
        if(res.duplicate){
          showToast(res.reason==='match-exists'?'已存在兜底规则（MATCH），可直接修改现有 MATCH 的目标策略。':'该规则已存在，无需重复添加。',{tone:'info'});
          return;
        }
        clearVolatileSelection();
        render();notifyDocumentChanged();
      };
      addPayload.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();commitGlobalAdd();}};
      area.append(el('div',{class:'editor-quick-add editor-quick-add-global'},[
        addType,addPayload,nrToggle,addTarget,addPos,
        button('添加',commitGlobalAdd,{class:'btn btn-brand btn-sm'}),
        button('取消',()=>{globalQuickAddOpen=false;render();},{class:'btn btn-ghost btn-sm'}),
        lookup.box,
      ]));
    }

    // Batch selection bar
    const batchBarHost=el('div',{class:'editor-batch-action-host'});
    function paintBatchBar() {
      batchBarHost.replaceChildren();
      if(!selectedRuleIds.size)return;
      const batchTarget=el('select',{class:'input','aria-label':'批量修改目标策略'});
      populateTargetSelect(batchTarget,policyGroupNames()[0]||nodeGroupNames()[0]||'DIRECT');
      const selectedRefs=analysis.entries.filter(e=>selectedRuleIds.has(e.id));
      if(!selectedRefs.length){selectedRuleIds.clear();return;}
      batchBarHost.append(el('div',{class:'editor-batch-action-bar'},[
        el('strong',{text:`已选 ${selectedRefs.length} 条`}),
        el('span',{class:'subtext',text:'修改目标为'}),
        batchTarget,
        button('应用目标',()=>{
          if(isEditorLocked())return;
          const count=batchChangeRuleTarget(doc,selectedRefs,batchTarget.value);
          clearVolatileSelection();
          render();notifyDocumentChanged();
          showToast(`已将 ${count} 条规则的目标修改为「${batchTarget.value}」。`,{tone:'success'});
        },{class:'btn btn-brand btn-sm'}),
        button('批量删除',async event=>{
          if(isEditorLocked())return;
          if(!await confirmAction(`确定删除选中的 ${selectedRefs.length} 条规则吗？`,{title:'批量删除规则',accept:'确认删除',trigger:event.currentTarget}))return;
          if(isEditorLocked())return;
          removeRuleEntries(doc,selectedRefs);
          clearVolatileSelection();
          render();notifyDocumentChanged();
        },{class:'btn btn-danger btn-sm'}),
        button('取消选择',()=>{selectedRuleIds.clear();render();},{class:'btn btn-ghost btn-sm'}),
      ]));
    }
    paintBatchBar();
    area.append(batchBarHost);

    // Table host (re-rendered independently on live search input so focus is preserved)
    const tableHost=el('div',{class:'editor-rule-table-host'});
    function renderRulesTableInto(container) {
      const q=ruleSearch.trim().toLowerCase();
      const isFiltered=Boolean(q||ruleTargetFilter||onlyIssueRules);
      const filtered=analysis.entries.filter(entry=>{
        if(onlyIssueRules&&!analysis.issuesById.has(entry.id))return false;
        if(ruleTargetFilter&&entry.parsed.target!==ruleTargetFilter)return false;
        if(q){
          const hay=`${entry.parsed.kind} ${entry.parsed.payload} ${entry.parsed.target} ${entry.raw}`.toLowerCase();
          if(!hay.includes(q))return false;
        }
        return true;
      });
      if(!filtered.length){
        container.replaceChildren(el('p',{class:'editor-empty',text:totalEntries?'没有匹配当前筛选条件的规则。':'暂无分流规则。可在上方策略组内添加规则，或点击「＋ 添加规则」。'}));
        return;
      }

      const visible=filtered.slice(0,visualRuleLimit);
      const tableWrap=el('div',{class:'table-wrap editor-rule-table-wrap'});
      const table=el('table',{class:'editor-rule-table'});
      const selectAll=el('input',{type:'checkbox','aria-label':'全选当前显示规则'});
      const syncSelectAllState=()=>{
        const count=visible.filter(e=>selectedRuleIds.has(e.id)).length;
        selectAll.checked=visible.length>0&&count===visible.length;
        selectAll.indeterminate=count>0&&count<visible.length;
      };
      syncSelectAllState();
      selectAll.onchange=()=>{
        for(const e of visible){
          if(selectAll.checked)selectedRuleIds.add(e.id);
          else selectedRuleIds.delete(e.id);
        }
        paintBatchBar();
        renderRulesTableInto(container);
      };
      table.append(el('thead',{},[el('tr',{},[
        el('th',{class:'w-min'},[selectAll]),
        el('th',{class:'w-min',text:'排序'}),
        el('th',{text:'匹配类型'}),
        el('th',{text:'匹配内容'}),
        el('th',{text:'目标策略'}),
        el('th',{class:'w-min',text:'操作'}),
      ])]));

      let dragFromFlat=null;
      const locked=isEditorLocked();
      const tbody=el('tbody');
      for(const entry of visible){
        const {parsed}=entry;
        const issues=analysis.issuesById.get(entry.id)||[];
        const isEditing=editingRuleDraft?.id===entry.id;
        const canDrag=!isFiltered&&!isEditing;
        const tr=el('tr',{
          class:(issues.length?'has-issue ':'')+(selectedRuleIds.has(entry.id)?'is-selected ':'')+(isEditing?'is-editing':''),
          'data-rule-id':entry.id,
          'data-flat-index':String(entry.flatIndex),
          'data-rule-draggable':canDrag?'true':undefined,
          draggable:canDrag&&!locked?'true':undefined,
        });

        if(canDrag){
          tr.addEventListener('dragstart',event=>{
            if(isEditorLocked()){event.preventDefault();return;}
            dragFromFlat=entry.flatIndex;
            tr.classList.add('is-dragging');
            event.dataTransfer?.setData?.('text/plain',String(entry.flatIndex));
            if(event.dataTransfer)event.dataTransfer.effectAllowed='move';
          });
          tr.addEventListener('dragend',()=>{
            dragFromFlat=null;
            tbody.querySelectorAll('.is-dragging,.is-drop-before,.is-drop-after').forEach(node=>node.classList.remove('is-dragging','is-drop-before','is-drop-after'));
          });
          tr.addEventListener('dragover',event=>{
            if(isEditorLocked()||dragFromFlat===null||dragFromFlat===entry.flatIndex)return;
            event.preventDefault();
            if(event.dataTransfer)event.dataTransfer.dropEffect='move';
            tbody.querySelectorAll('.is-drop-before,.is-drop-after').forEach(node=>node.classList.remove('is-drop-before','is-drop-after'));
            tr.classList.add(dragFromFlat<entry.flatIndex?'is-drop-after':'is-drop-before');
          });
          tr.addEventListener('drop',event=>{
            event.preventDefault();
            if(isEditorLocked()||dragFromFlat===null||dragFromFlat===entry.flatIndex)return;
            const from=dragFromFlat;
            dragFromFlat=null;
            if(moveVisualRuleAndKeepSelection(from,entry.flatIndex)){
              render();notifyDocumentChanged();
            }
          });
        }

        const cb=el('input',{type:'checkbox',checked:selectedRuleIds.has(entry.id),'aria-label':`选择第 ${entry.flatIndex+1} 条规则`});
        cb.onchange=()=>{
          if(cb.checked)selectedRuleIds.add(entry.id);
          else selectedRuleIds.delete(entry.id);
          tr.classList.toggle('is-selected',cb.checked);
          syncSelectAllState();
          paintBatchBar();
        };

        const sortCell=el('td',{class:'w-min editor-rule-sort'});
        const handle=el('span',{
          class:'editor-drag-handle'+(isFiltered?' is-disabled':''),
          text:'☰',
          title:isFiltered?'清除筛选后可拖动排序':'拖动此行调整匹配优先级',
          'aria-hidden':'true',
        });
        const upBtn=button('↑',()=>{
          if(moveVisualRuleAndKeepSelection(entry.flatIndex,entry.flatIndex-1)){render();notifyDocumentChanged();}
        },{class:'btn btn-ghost editor-sort-btn',disabled:isFiltered||entry.flatIndex===0,'aria-label':'上移规则',title:'上移'});
        const downBtn=button('↓',()=>{
          if(moveVisualRuleAndKeepSelection(entry.flatIndex,entry.flatIndex+1)){render();notifyDocumentChanged();}
        },{class:'btn btn-ghost editor-sort-btn',disabled:isFiltered||entry.flatIndex===analysis.entries.length-1,'aria-label':'下移规则',title:'下移'});
        sortCell.append(handle,el('span',{class:'editor-rule-index num',text:String(entry.flatIndex+1)}),upBtn,downBtn);

        const typeCell=el('td',{class:'editor-rule-type-cell'});
        const payloadCell=el('td',{class:'editor-rule-payload-cell'});
        const targetCell=el('td',{class:'editor-rule-target-cell'});
        const actionCell=el('td',{class:'w-min editor-rule-actions-cell'});

        if(isEditing){
          const draft=editingRuleDraft;
          if(draft.structured){
            const editType=el('select',{class:'input','aria-label':'编辑匹配类型'});
            populateRuleTypeSelect(editType,draft.kind);
            const editPayload=el('input',{class:'input mono',value:draft.payload,disabled:draft.kind==='MATCH','aria-label':'编辑匹配内容'});
            if(draft.kind==='RULE-SET')editPayload.setAttribute('list','editor-ruleset-choices');
            const nrBtn=button('no-resolve',()=>{
              draft.extra=draft.extra==='no-resolve'?'':'no-resolve';
              nrBtn.classList.toggle('is-active',draft.extra==='no-resolve');
              nrBtn.setAttribute('aria-pressed',String(draft.extra==='no-resolve'));
            },{class:'btn btn-ghost editor-flag-toggle'+(draft.extra==='no-resolve'?' is-active':''),'aria-pressed':String(draft.extra==='no-resolve'),hidden:!NO_RESOLVE_TYPES.has(draft.kind)&&draft.extra!=='no-resolve'});
            editType.onchange=()=>{
              const k=editType.value;
              draft.kind=k;
              editPayload.disabled=k==='MATCH';
              if(k==='MATCH'){editPayload.value='';draft.payload='';}
              if(k==='RULE-SET')editPayload.setAttribute('list','editor-ruleset-choices');else editPayload.removeAttribute('list');
              const supportsNr=NO_RESOLVE_TYPES.has(k);
              nrBtn.hidden=!supportsNr&&draft.extra!=='no-resolve';
              if(supportsNr&&!draft.extra)draft.extra='no-resolve';
              else if(!supportsNr&&draft.extra==='no-resolve')draft.extra='';
              nrBtn.classList.toggle('is-active',draft.extra==='no-resolve');
              nrBtn.setAttribute('aria-pressed',String(draft.extra==='no-resolve'));
            };
            editPayload.oninput=()=>{draft.payload=editPayload.value;};
            const editTarget=el('select',{class:'input','aria-label':'编辑目标策略'});
            populateTargetSelect(editTarget,draft.target);
            editTarget.onchange=()=>{draft.target=editTarget.value;};
            const saveEdit=()=>{
              if(isEditorLocked())return;
              if(draft.kind==='MATCH'&&hasOtherMatchRule(doc,entry.blockIndex,entry.lineIndex)){
                showToast('已存在兜底规则（MATCH），不能再将其他规则改为 MATCH，请直接修改现有 MATCH 的目标策略。',{tone:'error'});
                return;
              }
              const checked=validateStructuredRule({kind:draft.kind,payload:draft.payload,target:draft.target,extra:draft.extra});
              if(!checked.valid){
                showToast(checked.error,{tone:'error'});
                if(draft.kind!=='MATCH')editPayload.focus();
                return;
              }
              // Verify against baseRaw captured when editing started so concurrent edits in policy groups are never overwritten!
              if(!updateRuleLine(doc,entry.blockIndex,entry.lineIndex,checked.line,draft.baseRaw)){
                handleStaleRuleRef('该规则已在其他位置被修改，已刷新为最新内容，请重新编辑。');
                return;
              }
              clearDraftsForRule(entry.id);
              render();notifyDocumentChanged();
            };
            editPayload.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();saveEdit();}if(event.key==='Escape'){editingRuleDraft=null;render();}};
            typeCell.append(editType);
            payloadCell.append(el('div',{class:'editor-inline-edit-wrap'},[editPayload,nrBtn]));
            targetCell.append(editTarget);
            actionCell.append(
              button('保存',saveEdit,{class:'btn btn-brand btn-sm'}),
              button('取消',()=>{editingRuleDraft=null;render();},{class:'btn btn-ghost btn-sm'}),
            );
          }else{
            const rawInput=el('input',{class:'input mono',value:draft.rawText,'aria-label':'编辑原始规则'});
            rawInput.oninput=()=>{draft.rawText=rawInput.value;};
            const saveRaw=()=>{
              if(isEditorLocked())return;
              const next=draft.rawText.trim();
              if(!next)return;
              const checked=validateRawRuleEdit(next,entry.blockIndex,entry.lineIndex);
              if(!checked.valid){
                showToast(checked.error,{tone:'error'});
                return;
              }
              if(!updateRuleLine(doc,entry.blockIndex,entry.lineIndex,next,draft.baseRaw)){
                handleStaleRuleRef('该规则已在其他位置被修改，已刷新为最新内容，请重新编辑。');
                return;
              }
              clearDraftsForRule(entry.id);
              render();notifyDocumentChanged();
            };
            rawInput.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();saveRaw();}if(event.key==='Escape'){editingRuleDraft=null;render();}};
            typeCell.append(el('span',{class:'badge editor-rule-badge','data-tone':'logic',text:parsed.kind==='RAW'?'自定义':parsed.kind}));
            payloadCell.colSpan=2;
            payloadCell.append(rawInput);
            actionCell.append(
              button('保存',saveRaw,{class:'btn btn-brand btn-sm'}),
              button('取消',()=>{editingRuleDraft=null;render();},{class:'btn btn-ghost btn-sm'}),
            );
          }
          tr.append(el('td',{class:'w-min'},[cb]),sortCell,typeCell,payloadCell,...(draft.structured?[targetCell]:[]),actionCell);
        }else{
          typeCell.append(el('span',{class:'badge editor-rule-badge','data-tone':ruleTypeTone(parsed.kind),text:ruleTypeLabel(parsed.kind),title:parsed.kind}));

          const payloadLine=el('div',{class:'editor-rule-payload-display'});
          if(parsed.kind==='MATCH'){
            payloadLine.append(el('span',{class:'faint',text:'—（兜底匹配全部剩余流量）'}));
          }else if(parsed.structured){
            payloadLine.append(el('span',{class:'mono',text:parsed.payload}));
            if(parsed.extra)payloadLine.append(el('span',{class:'badge editor-pill-flag',text:parsed.extra}));
          }else{
            payloadLine.append(el('span',{class:'mono',text:entry.raw}));
          }
          payloadCell.append(payloadLine);
          if(issues.length){
            const issueRow=el('div',{class:'editor-rule-issues'});
            for(const issue of issues){
              issueRow.append(el('span',{class:'ui-badge','data-tone':issue.tone,text:issue.message}));
            }
            payloadCell.append(issueRow);
          }

          if(parsed.targetSpan&&parsed.kind!=='SUB-RULE'){
            const targetSelect=el('select',{class:'input editor-rule-target-inline','aria-label':`第 ${entry.flatIndex+1} 条规则目标策略`});
            populateTargetSelect(targetSelect,parsed.target);
            targetSelect.onchange=()=>{
              if(isEditorLocked())return;
              const next=replaceRuleTarget(entry.raw,targetSelect.value);
              if(next!==entry.raw){
                if(!updateRuleLine(doc,entry.blockIndex,entry.lineIndex,next,entry.raw)){
                  handleStaleRuleRef();
                  return;
                }
                clearDraftsForRule(entry.id);
                render();notifyDocumentChanged();
              }
            };
            targetCell.append(targetSelect);
          }else{
            targetCell.append(el('span',{class:'faint',text:parsed.target||'—'}));
          }

          actionCell.append(
            button('编辑',()=>{
              if(isEditorLocked())return;
              editingRuleDraft={
                id:entry.id,blockIndex:entry.blockIndex,lineIndex:entry.lineIndex,
                baseRaw:entry.raw,
                structured:parsed.structured,kind:parsed.kind,payload:parsed.payload,
                target:parsed.target,extra:parsed.extra||'',rawText:entry.raw,
              };
              render();
            },{class:'btn btn-ghost btn-sm'}),
            button('删除',()=>{
              if(isEditorLocked())return;
              if(!removeRuleLine(doc,entry.blockIndex,entry.lineIndex,entry.raw)){
                handleStaleRuleRef();
                return;
              }
              clearVolatileSelection();
              render();notifyDocumentChanged();
            },{class:'btn btn-ghost btn-sm editor-remove'}),
          );
          tr.append(el('td',{class:'w-min'},[cb]),sortCell,typeCell,payloadCell,targetCell,actionCell);
        }
        tbody.append(tr);
      }
      table.append(tbody);
      tableWrap.append(table);

      const children=[tableWrap];
      if(filtered.length>visualRuleLimit){
        children.push(el('div',{class:'editor-section-footer'},[
          button(`显示全部 ${filtered.length} 条规则（当前已显示 ${visible.length} 条）`,()=>{
            visualRuleLimit=filtered.length;
            renderRulesTableInto(container);
          },{class:'btn btn-sm'}),
        ]));
      }
      if(isFiltered){
        children.unshift(el('p',{class:'subtext editor-filter-hint',text:`当前筛选显示 ${filtered.length} / ${totalEntries} 条规则；清除筛选后支持拖动排序。`}));
      }
      container.replaceChildren(...children);
    }

    renderRulesTableInto(tableHost);
    area.append(tableHost);

    // Nested Rule-Set Providers & URL Rule Sources
    area.append(
      renderSubRulePanel('rule-set','规则集提供商',providers,()=>({type:'rule-set',name:'',url:'',...ruleSetDefaults()})),
      renderSubRulePanel('url','URL 下载规则',urlBlocks,()=>({type:'url',remark:'',url:''})),
    );
    return area;
  }

  function features(){
    const area=el('section',{class:'monitor glass'},[el('h3',{text:'全局选项'})]);
    const specs=[['global_monitor','全局连通监测',[['url','检测地址','url'],['retries','重试次数','number'],['expected_status','期望 HTTP 状态','text']]],['shadowsocks_in','Shadowsocks 入站',[['password','入站密码','password'],['cipher','加密方式','select',{choices:[[defaultCipher,defaultCipher],['2022-blake3-aes-128-gcm','2022-blake3-aes-128-gcm']],default:defaultCipher}]]],['restart_cron','定时重启',[['hour','每天重启时间（0–23 时）','number',{min:0,max:23}]]]];
    for(const [key,title,fields]of specs){
      const value=doc[key]||{};
      const groupEl=el('fieldset',{'aria-label':title});
      const enable=field(value,'enable',title,'checkbox',{change:enabled=>{
        if(key==='shadowsocks_in'&&enabled)value.cipher??=defaultCipher;
        doc[key]=value;render();notifyDocumentChanged();
      }});
      groupEl.append(enable);
      if(value.enable){
        const inputs=el('div',{class:'editor-feature-fields'});
        for(const [name,label,type,options]of fields)inputs.append(field(value,name,label,type,options));
        groupEl.append(inputs);
      }
      area.append(groupEl);
    }
    return area;
  }

  function registerKnownNames() {
    const groupCounts=new Map();
    for(const row of doc['node-groups']||[]){
      const name=safeName(row.name);
      if(name)groupCounts.set(name,(groupCounts.get(name)||0)+1);
    }
    for(const row of doc['node-groups']||[]){
      const name=safeName(row.name);
      if(!groupNames.has(row)&&isUsableGroupName(name)&&groupCounts.get(name)===1){
        groupNames.set(row,name);
      }
    }
    const providerCounts=new Map();
    for(const {row} of ruleProviderEntries(doc)){
      const name=safeName(row.name);
      if(name)providerCounts.set(name,(providerCounts.get(name)||0)+1);
    }
    for(const {row} of ruleProviderEntries(doc)){
      const name=safeName(row.name);
      if(!providerNames.has(row)&&isValidProviderName(name)&&providerCounts.get(name)===1){
        providerNames.set(row,name);
      }
    }
  }

  function sectionNavigation(){
    const nav=el('nav',{class:'editor-jumps','aria-label':'编辑器分区'});
    const sections=[['subs','订阅源'],['policy-groups','策略组'],['node-groups','节点组'],['rules','全局规则']];
    for(const [id,label] of sections){
      nav.append(button(label,()=>{
        const section=body.querySelector('[data-editor-section="'+id+'"]');
        section.setAttribute('tabindex','-1');
        section.focus({preventScroll:true});
        section.scrollIntoView({block:'start'});
      },{class:'btn btn-ghost btn-sm'}));
    }
    nav.append(button('客户端导出',()=>{
      if(!exportCard)return;
      exportCard.open=true;
      exportCard.setAttribute('tabindex','-1');
      exportCard.focus({preventScroll:true});
      exportCard.scrollIntoView({block:'start'});
    },{class:'btn btn-ghost btn-sm'}));
    function toggleGroups(open){
      if(isEditorLocked())return;
      for(const item of body.querySelectorAll('details[data-group-index]')){
        expanded.set(doc['node-groups'][item.dataset.groupIndex],open);
        item.open=open;
        if(open)item._hydrate();
      }
      if(open)panel.editorRendered();
    }
    nav.append(el('div',{class:'editor-group-actions',role:'group','aria-label':'策略组与节点组'},[
      button('全部展开',()=>toggleGroups(true),{class:'btn btn-sm'}),
      button('全部折叠',()=>toggleGroups(false),{class:'btn btn-sm'}),
    ]));
    return nav;
  }

  function render(){
    ++editRevision;
    registerKnownNames();
    const optionsHost=root.querySelector('.editor-schedule')||root.querySelector('.ppgw-global-settings');
    const list=el('datalist',{id:'node-choices'}),names=[...new Set(['DIRECT','REJECT',...(doc['node-groups']||[]).map(r=>safeName(r.name)),...panel.nodeChoices().map(r=>r.name)])];
    for(const name of names)if(name)list.append(el('option',{value:name}));
    const rulesetList=el('datalist',{id:'editor-ruleset-choices'});
    for(const name of ruleProviderNames())rulesetList.append(el('option',{value:name}));

    const analysis=inspectRouting(doc,geoCatalog,settings?.accessMode?.());
    const createFromLibraryBtn=button('从服务库创建',event=>openLibrary(event.currentTarget),{class:'btn editor-add-template'});
    const createFromTemplateBtn=button('从模板创建',event=>openTemplateDialog({mode:'create',trigger:event.currentTarget}),{class:'btn editor-add-template'});

    body.replaceChildren(
      list,rulesetList,
      sectionNavigation(),features(),
      section('subs','订阅提供商',()=>({name:'',url:''}),subscription),
      section('node-groups','策略组',()=>({name:'',subs:[],include:[]}),group,'policy',{analysis,extraFooterButtons:[createFromLibraryBtn,createFromTemplateBtn]}),
      section('node-groups','节点组',()=>({name:'',subs:['all'],include:[]}),group,'node',{analysis}),
      renderRulesSection(analysis),
    );
    if(optionsHost)body.querySelector('.monitor').append(optionsHost);
    body.append(advanced(doc,'完整配置与扩展字段（JSON）'));
    panel.editorRendered();
  }

  function groupIssueLocation(index){
    const groups=doc['node-groups'],row=groups[index];
    if(!row)return null;
    const role=roles.get(row)??groupRole(row);
    const position=groups.slice(0,index).filter(g=>(roles.get(g)??groupRole(g))===role).length;
    return {section:role==='policy'?'策略组':'节点组',index:position};
  }

  function selectTextareaLine(textarea,lineNumber) {
    if(!textarea||!Number.isSafeInteger(lineNumber)||lineNumber<0)return;
    const lines=textarea.value.split('\n');
    if(lineNumber>=lines.length)return;
    let start=0;
    for(let i=0;i<lineNumber;i++)start+=lines[i].length+1;
    const end=start+lines[lineNumber].length;
    if(typeof textarea.setSelectionRange==='function')textarea.setSelectionRange(start,end);
  }

  function showIssue(issue,message,errorCode=''){
    if(!Number.isSafeInteger(issue.index)||issue.index<0)return;
    body.querySelector('[data-editor-issue]')?.remove();
    const previous=body.querySelector('[data-editor-invalid]');
    previous?.removeAttribute('aria-invalid');previous?.removeAttribute('aria-describedby');previous?.removeAttribute('data-editor-invalid');

    if(issue.section==='rules'){
      const row=doc.rules[issue.index];
      if(rulesViewMode==='visual'&&issue.field==='fixrule'&&Number.isSafeInteger(issue.line)){
        const targetId=`${issue.index}:${issue.line}`;
        let ruleRow=root.querySelector(`tr[data-rule-id="${escAttr(targetId)}"]`);
        if(!ruleRow){
          // Clear active filters & expand pagination so the offending visual rule row becomes visible.
          const total=manualRuleEntries(doc).length;
          ruleSearch='';ruleTargetFilter='';onlyIssueRules=false;
          if(visualRuleLimit<total)visualRuleLimit=total;
          render();
          ruleRow=root.querySelector(`tr[data-rule-id="${escAttr(targetId)}"]`);
        }
        if(ruleRow){
          const noteId='editor-issue-'+(++serial);
          const note=el('p',{id:noteId,'data-editor-issue':'',class:'subtext editor-inline-issue',text:message});
          ruleRow.querySelector('.editor-rule-payload-cell')?.append(note);
          const isTargetProblem=errorCode==='UNKNOWN_RULE_TARGET'||(!errorCode&&typeof message==='string'&&message.includes('目标代理组'));
          let focusTarget=null;
          if(ruleRow.classList.contains('is-editing')){
            focusTarget=isTargetProblem
              ?(ruleRow.querySelector('select[aria-label="编辑目标策略"]')||ruleRow.querySelector('input[aria-label="编辑原始规则"]'))
              :(ruleRow.querySelector('input[aria-label="编辑匹配内容"]')||ruleRow.querySelector('input[aria-label="编辑原始规则"]'));
          }else{
            const targetSelect=ruleRow.querySelector('select.editor-rule-target-inline');
            const editBtn=ruleRow.querySelector('.editor-rule-actions-cell button');
            focusTarget=(isTargetProblem&&targetSelect)?targetSelect:(editBtn||targetSelect);
          }
          if(focusTarget){
            focusTarget.setAttribute('aria-invalid','true');
            focusTarget.setAttribute('aria-describedby',noteId);
            focusTarget.dataset.editorInvalid='';
            const clearEvt=focusTarget.tagName==='SELECT'?'change':focusTarget.tagName==='INPUT'?'input':'click';
            focusTarget.addEventListener(clearEvt,()=>{focusTarget.removeAttribute('aria-invalid');focusTarget.removeAttribute('aria-describedby');delete focusTarget.dataset.editorInvalid;note.remove();},{once:true});
            focusTarget.focus({preventScroll:true});
          }
          ruleRow.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
          return;
        }
      }
      if(rulesViewMode==='visual'&&row&&ruleType(row)==='rule-set'){
        providersPanelOpen=true;expanded.set(row,true);render();
      }else if(rulesViewMode==='visual'&&row&&ruleType(row)==='url'){
        urlPanelOpen=true;expanded.set(row,true);render();
      }else if(rulesViewMode==='visual'){
        rulesViewMode='raw';if(row)expanded.set(row,true);render();
      }
    }

    const sectionEl=[...body.querySelectorAll('[data-editor-section]')].find(node=>node.dataset.editorSection===issue.section);
    const item=issue.section==='node-groups'
      ?root.querySelector(`[data-group-index="${issue.index}"]`)
      :issue.section==='rules'
        ?root.querySelector(`[data-rule-block-index="${issue.index}"]`)
        :sectionEl?.querySelectorAll(':scope > .item')[issue.index];
    if(!item)return;
    // Open and synchronously hydrate lazy group cards, then re-apply lock state if editor is locked.
    item.open=true;
    if(item._hydrate){
      item._hydrate();
      if(isEditorLocked())panel.editorRendered();
    }
    const parentPanel=item.closest('details.editor-subpanel');
    if(parentPanel)parentPanel.open=true;
    const targetField=[...item.querySelectorAll('[data-field]')].find(node=>node.dataset.field===issue.field);
    const note=el('p',{id:'editor-issue-'+(++serial),'data-editor-issue':'',class:'subtext',text:message});
    item.append(note);
    if(targetField){
      const entry=targetField.closest('.editor-token-entry');
      if(entry?.hidden){entry.hidden=false;entry.parentElement.querySelector('.editor-token-add').hidden=true;}
      targetField.setAttribute('aria-invalid','true');targetField.setAttribute('aria-describedby',note.id);targetField.dataset.editorInvalid='';
      targetField.addEventListener('input',()=>{targetField.removeAttribute('aria-invalid');targetField.removeAttribute('aria-describedby');delete targetField.dataset.editorInvalid;note.remove();},{once:true});
      if(!targetField.closest('[hidden]')){
        targetField.focus({preventScroll:true});
        if(issue.field==='fixrule'&&Number.isSafeInteger(issue.line))selectTextareaLine(targetField,issue.line);
      }
    }
  }

  function importConfig(value){
    // Atomic preparation: validate every structure, materialize legacy content, and analyze rules BEFORE mutating live doc.
    const nextDoc=documentModel(value);
    const nextRoles=[],nextGroupNames=[],nextProviderNames=[];
    const groupCounts=new Map();
    for(const row of nextDoc['node-groups']){
      validateRowCandidate(row,{isGroup:true});
      const name=safeName(row.name);
      if(name)groupCounts.set(name,(groupCounts.get(name)||0)+1);
    }
    for(const row of nextDoc['node-groups']){
      nextRoles.push([row,groupRole(row)]);
      const name=safeName(row.name);
      if(isUsableGroupName(name)&&groupCounts.get(name)===1)nextGroupNames.push([row,name]);
    }
    for(const row of nextDoc.subs){
      validateRowCandidate(row);
    }
    for(const row of nextDoc.rules){
      validateRowCandidate(row,{isRule:true});
    }
    materializeLegacyManualBlocks(nextDoc);
    const providerCounts=new Map();
    for(const {row} of ruleProviderEntries(nextDoc)){
      const name=safeName(row.name);
      if(name)providerCounts.set(name,(providerCounts.get(name)||0)+1);
    }
    for(const {row} of ruleProviderEntries(nextDoc)){
      const name=safeName(row.name);
      if(isValidProviderName(name)&&providerCounts.get(name)===1)nextProviderNames.push([row,name]);
    }
    // Pre-validate rule parsing & diagnostics before switching live doc.
    analyzeRules(nextDoc);

    const prevDoc=doc;
    const prevSearch=ruleSearch,prevTarget=ruleTargetFilter,prevOnlyIssues=onlyIssueRules;
    const prevEditing=editingRuleDraft?{...editingRuleDraft}:null;
    const prevGroupDrafts=new Map(groupRuleDrafts);
    const prevNameDrafts=new Map(pendingNameDrafts);
    const prevSelected=new Set(selectedRuleIds);
    const prevProvidersOpen=providersPanelOpen,prevUrlOpen=urlPanelOpen;
    doc=nextDoc;
    try{
      clearVolatileSelection();
      pendingNameDrafts.clear();
      ruleSearch='';ruleTargetFilter='';onlyIssueRules=false;
      providersPanelOpen=null;
      urlPanelOpen=null;
      for(const [row,role] of nextRoles)roles.set(row,role);
      for(const [row,name] of nextGroupNames)groupNames.set(row,name);
      for(const [row,name] of nextProviderNames)providerNames.set(row,name);
      render();
    }catch(error){
      doc=prevDoc;
      ruleSearch=prevSearch;ruleTargetFilter=prevTarget;onlyIssueRules=prevOnlyIssues;
      editingRuleDraft=prevEditing;
      groupRuleDrafts.clear();for(const [k,v] of prevGroupDrafts)groupRuleDrafts.set(k,v);
      pendingNameDrafts.clear();for(const [k,v] of prevNameDrafts)pendingNameDrafts.set(k,v);
      selectedRuleIds.clear();for(const id of prevSelected)selectedRuleIds.add(id);
      providersPanelOpen=prevProvidersOpen;urlPanelOpen=prevUrlOpen;
      render();
      throw error;
    }
  }

  function hasPendingDrafts() {
    return groupRuleDrafts.size>0||Boolean(editingRuleDraft)||pendingNameDrafts.size>0;
  }

  function beforeSave() {
    if(pendingNameDrafts.size>0){
      throw Error('存在未确认或冲突的组名 / 规则集名称修改，请先修正或还原后再保存。');
    }
    if(groupRuleDrafts.size>0||editingRuleDraft){
      throw Error('存在未完成或格式无效的行内规则修改，请先按回车确认、修正或还原后再保存。');
    }
  }

  const panel=mountPpsubPanel({
    setGeoCatalog(catalog){geoCatalog=catalog||{};},
    header,navigate,confirmAction,exportConfig:()=>exported(doc),importConfig,showIssue,groupIssueLocation,hasPendingDrafts,beforeSave,providers:()=>doc.subs,
    onLockChange(locked){
      const nextLocked=Boolean(locked);
      if(nextLocked!==editorLocked){
        editorLocked=nextLocked;
        // Invalidate any in-flight asynchronous file read that spanned a lock transition.
        ++importSequence;
      }
      root.classList.toggle('is-locked',editorLocked);
      if(editorLocked)closeAllDialogs();
      root.querySelectorAll('tr[data-rule-draggable="true"]').forEach(tr=>{
        if(editorLocked)tr.removeAttribute('draggable');
        else tr.setAttribute('draggable','true');
      });
    },
    setLoading(loading,loaded){
      root.dataset.editorState=loading?'loading':loaded?'loaded':'error';
      root.setAttribute('aria-busy',String(loading));
      body.hidden=loading||!loaded;
      skeleton.hidden=!loading&&loaded;
      skeleton.textContent=loading?'正在读取配置…':'当前配置尚未读取，请重新读取。';
    },
  },{settings,onUnauthorized,requestLogin});
  const exportCard=clientExportCard(el,button,panel.request,()=>(doc.subs||[]).map(row=>row?.name).filter(Boolean));
  root.append(exportCard);
  return {...panel,destroy(){stopped=true;++importSequence;closeAllDialogs();panel.destroy();root.remove();}};
}
