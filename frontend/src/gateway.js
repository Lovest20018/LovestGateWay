/* Native gateway settings and PPsub editor. Credentials never enter job metadata. */
import {sessionContext} from './auth.js';
import {checkedPpsub} from './ppsub-panel.js';
import {mountEditor} from './editor.js';
import {accessNames, labels, helpTopics, modeNames, phaseNames, statusNames, message} from './gateway-copy.js';
import {el, card, newAddress, previewDescription, sourceExplanation} from './gateway-view.js';
import {urlSummary} from './url-privacy.js';
import {showToast} from './feedback.js';

const boxDefaults = {'route.block_bittorrent': true, 'route.block_quic': true, 'route.block_unknown': false};
function boxOptions(raw) {
  const values = {...boxDefaults};
  for (const assignment of String(raw ?? '').split(',')) {
    const separator = assignment.indexOf('=');
    if (separator < 0) continue;
    const key = assignment.slice(0, separator).trim();
    if (!Object.hasOwn(values, key)) continue;
    const setting = assignment.slice(separator + 1).trim().replace(/^"+|"+$/g, '').toLowerCase();
    if (['yes','true','on','1'].includes(setting)) values[key] = true;
    if (['no','false','off','0'].includes(setting)) values[key] = false;
  }
  return values;
}
export function mountGateway(root, options) {
  root.classList.add('layout-page');
  root.replaceChildren(document.getElementById('ppgw-gateway-view').content.cloneNode(true));
  const $ = id => root.querySelector('#' + id);
  const lifetime = new AbortController();
  const timers = new Set();
  function later(callback, ms) { const id = setTimeout(() => { timers.delete(id); if (!stopped) callback(); }, ms); timers.add(id); }
  function pause(ms) { return new Promise(resolve => { const finish = () => { clearTimeout(id); lifetime.signal.removeEventListener('abort', finish); resolve(); }; const id = setTimeout(finish, ms); lifetime.signal.addEventListener('abort', finish, {once: true}); }); }
  const dirty = new Map();
  let editor;
  const openHelp = new Set();
  let model, category = 'access', subscriptionPage = 'editor', subscriptionControls = null, sourceDraft = null, sourceDetails = null, sourceExpanded = false, searchQuery = '', appliedHashRoute = '', pendingFocusPassword = false;
  let passwordConfirmation = '', proxyCredentials = null;
  let prepared, running = false, editorBusy = false, lastSettingsBusy = null, updatingDirty = false, postUpload = null, stopped = false, modelRequest = 0, corePolling = null;
  let gatewayUpdate = null, gatewayRefreshPromise = null, gatewayInitialFetched = false, lastMaintenanceView = false, maintenanceLoading = false, maintenanceData = null, gatewayPolling = null, jobPolling = null, authPaused = false, managementTimer = null, managementPolling = false;
  let activeActions = 0, unknownJobId = null, unknownReviewVersion = 0;
  const unknownReview = el('section', {class:'card glass unknown-task-review', hidden:true, 'data-unknown-settings-job':'', 'aria-label':'任务结果核对'});
  $('notice').after(unknownReview);
  const editorSettings = {
    setEditorBusy: busy => { if(editorBusy!==busy){editorBusy=busy;if(!updatingDirty)updateDirty();} },
    notifyDraftChange: () => { if(!updatingDirty)updateDirty(); },
    syncEditor: data => {
      if (!data.settings_revision) throw Error('配置已变化，请重新读取后再保存。');
      return load(data.settings_revision, data.source_details);
    },
    discardEditorOptions: () => { for(const key of ['ini.subtime','ini.subcron'])dirty.delete(key);renderSubscriptionGlobals();updateDirty(); },
    editorOptionsChanged: () => ['ini.subtime','ini.subcron'].some(key=>dirty.has(key)),
    editorPatch: revision => {
      if (!model || model.revision !== revision) throw Error('配置已变化，请重新读取后再保存。');
      if (sourceDraft?.changed) throw Error('请先应用或取消来源切换，再保存当前编辑。');
      const body = patchBody();
      if (Object.keys(body.patch).some(ns => ns !== 'ini') || Object.keys(body.patch.ini || {}).some(key => !['subtime','subcron'].includes(key)))
        throw Error('请先在网关设置中应用其他修改，再保存订阅与策略。');
      return body.patch;
    },
    previewEditor: (data, submit) => {
      prepared = {submit};
      $('preview-content').replaceChildren(...previewDescription(data, 'config', model.schema),
        el('p', {class:'subtext', text:'LovestSub 配置与更新计划将统一保存。加载失败时整批恢复。'}));
      openPreview(root.parentElement.querySelector('[data-ppsub-apply]'));
    },
    editorApplied: async () => { dirty.clear(); sourceDraft = null; sourceExpanded = false; await refreshRuntime(); await load(); },
    attachOptions: host => {
      subscriptionControls = host; renderSubscriptionGlobals(); updateDirty();
      return () => { if (subscriptionControls === host) subscriptionControls = null; };
    },
  };
  async function api(path, body, namespace = 'settings') {
    if (stopped) throw new DOMException('View closed', 'AbortError');
    const session = sessionContext();
    if (!session || authPaused) { authPaused = true; options.onUnauthorized(); throw Object.assign(Error(message('LOGIN_REQUIRED')), {status: 401}); }
    const response = await fetch('/sniffbox/' + namespace + '/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {...(body === undefined ? {} : {'Content-Type': 'application/json'})},
      body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]),
    });
    const data = await response.json().catch(() => ({}));
    if (stopped) throw new DOMException('View closed', 'AbortError');
    const activeSession = sessionContext();
    const staleSession = response.status === 401 && Boolean(activeSession) && session !== activeSession;
    // A late response from the old session must not invalidate a new login. Only retry reads.
    if (staleSession && body === undefined) return api(path, body, namespace);
    if (response.status === 401 && !staleSession) { authPaused = true; options.onUnauthorized(); }
    if (!response.ok) throw Object.assign(Error(staleSession ? '登录状态已更新，请重新预览后再提交。' : response.status === 401 ? message('LOGIN_REQUIRED') : (namespace === 'subscription' && typeof data.message === 'string' ? data.message : message(data.error))), {status: response.status, code: data.error, staleSession});
    return data;
  }
  function notice(text, kind = '') {
    if (stopped) return;
    const node = $('notice'); node.replaceChildren(el('span', {text})); node.className = 'notice ' + kind; node.hidden = !text;
    if (text === message('LOGIN_REQUIRED')) node.append(el('button', {type:'button', class:'btn', text:'重新登录并保留编辑', onclick:options.requestLogin}));
  }
  async function refreshRuntime() {
    if (stopped || !options.refreshRuntime) return;
    try { await options.refreshRuntime(() => !stopped); } catch { /* Keep a successful apply result if the follow-up read fails. */ }
  }
  function pending() { try { return JSON.parse(sessionStorage.getItem('lovestgateway-job') || 'null'); } catch { return null; } }
  function pendingCore() {
    try {
      const record = JSON.parse(sessionStorage.getItem('lovestgateway-core-job') || 'null');
      return /^mihomo_[0-9]+$/.test(record?.id || '') && ['check','update','rollback','install-local','scheduled'].includes(record.action) ? record : null;
    } catch { return null; }
  }
  function hasPendingTask() { return Boolean(pending() || pendingCore() || pendingGateway()); }
  function syncRunning() {
    running = Boolean(activeActions || jobPolling || corePolling || gatewayPolling || hasPendingTask());
    if (!stopped) { updateDirty(); paintGateway(); }
  }
  function beginTaskAction() {
    activeActions++; syncRunning();
    return () => { activeActions--; syncRunning(); };
  }
  function identifier() { return [...crypto.getRandomValues(new Uint8Array(16))].map(v => v.toString(16).padStart(2, '0')).join(''); }
  function valueOf(namespace, key) { return dirty.has(namespace + '.' + key) ? dirty.get(namespace + '.' + key) : model.settings[namespace][key]; }
  function setValue(namespace, key, value) {
    const id = namespace + '.' + key;
    const saved = model.settings[namespace][key];
    const unchanged = id === 'ini.box'
      ? JSON.stringify(boxOptions(value)) === JSON.stringify(boxOptions(saved))
      : JSON.stringify(value) === JSON.stringify(saved);
    if (unchanged) dirty.delete(id);
    else dirty.set(id, value);
    updateDirty();
  }
  function editorOption(key) { return key === 'ini.subtime' || key === 'ini.subcron'; }
  function otherSettingsChanged() { return [...dirty.keys()].some(key => !editorOption(key)); }
  function updateDirty() {
    if (stopped || updatingDirty) return;
    updatingDirty = true;
    try {
    const subscriptions = /^#\/(subscriptions|ppsub)(?:[?]|$)/.test(location.hash);
    const otherSettings = otherSettingsChanged();
    const editorDraft = [...dirty.keys()].some(editorOption) || sourceDraft?.changed || editor?.hasChanges();
    window.dispatchEvent(new CustomEvent('ppgw-dirty-change', {detail: {page: 'settings', dirty: otherSettings}}));
    window.dispatchEvent(new CustomEvent('ppgw-dirty-change', {detail: {page: 'subscriptions', dirty: Boolean(editorDraft)}}));
    const draftLocked = subscriptions ? otherSettings : editorDraft;
    const nextSettingsBusy = running || otherSettings;
    if (editor && nextSettingsBusy !== lastSettingsBusy) {
      lastSettingsBusy = nextSettingsBusy;
      editor.setSettingsBusy(nextSettingsBusy);
    }
    const count = dirty.size;
    $('savebar').hidden = !model || subscriptions || draftLocked || (!count && !running);
    $('dirty-count').textContent = running ? (authPaused ? '任务已保留，重新登录后继续查询。' : '正在应用并验证，请稍候…') : `${count} 项设置待应用`;
    $('preview').disabled = running || draftLocked || !count;
    $('discard').disabled = running;
    $('reload').disabled = running;
    const conflict = $('draft-conflict');
    conflict.hidden = !model || !draftLocked || running;
    if (!conflict.hidden) conflict.replaceChildren(
      el('span', {text: subscriptions ? '网关设置有未保存修改，当前订阅与策略暂时只读。请先应用或放弃原草稿。' :
        '订阅与策略有未保存修改，当前网关设置暂时只读。请先保存、重新读取或取消来源切换。'}),
      el('a', {href: subscriptions ? '/ui/#/settings' : '/ui/#/subscriptions', text: subscriptions ? '继续编辑网关设置' : '继续编辑订阅与策略'}));
    root.querySelectorAll('#content input,#content select,#content textarea,#content button').forEach(node => {
      if (node.hasAttribute('data-setting-help')) return;
      if (node.id === 'gateway-release-query' && pendingGateway() && !gatewayPolling && !activeActions) { node.disabled = false; return; }
      if (running || editorBusy || (draftLocked && node.getAttribute('role') !== 'tab')) { if (!('wasDisabled' in node.dataset)) node.dataset.wasDisabled = node.disabled ? '1' : '0'; node.disabled = true; }
      else if ('wasDisabled' in node.dataset) { node.disabled = node.dataset.wasDisabled === '1'; delete node.dataset.wasDisabled; }
    });
    } finally { updatingDirty = false; }
  }
  function field(namespace, key, options = {}) {
    const spec = model.schema[namespace][key], meta = labels[key] || [key, ''];
    const id = 'setting-' + namespace + '-' + key, saved = valueOf(namespace, key);
    const wrap = el('div', {class: 'field' + (options.wide ? ' wide' : '')});
    let input;
    const label = el('label', {htmlFor: id, text: meta[0]});
    const help = el('small', {id: id + '-hint', text: meta[1]});
    const topic = helpTopics[key];
    const helpId = id + '-help', expanded = openHelp.has(id);
    const detail = topic ? el('div', {id: helpId, class: 'setting-help-panel', hidden: !expanded},
      topic.map(([title, text]) => el('p', {}, [el('strong', {text: title + '：'}), document.createTextNode(text)]))) : null;
    const title = el('div', {class: 'setting-field-heading'}, [label, topic ? el('button', {
      type: 'button', class: 'setting-help-trigger', text: '?', 'data-setting-help': '',
      'aria-label': meta[0] + '的说明', 'aria-controls': helpId, 'aria-expanded': String(expanded),
      onclick: event => {
        const show = detail.hidden;
        detail.hidden = !show;
        event.currentTarget.setAttribute('aria-expanded', String(show));
        if (show) openHelp.add(id); else openHelp.delete(id);
      },
    }) : null]);
    const describeInput = () => { if (meta[1]) input.setAttribute('aria-describedby', help.id); };
    if (spec.type === 'bool') {
      wrap.classList.add('toggle-field');
      input = el('input', {id, type: 'checkbox', role: 'switch', checked: saved, class:'ui-switch'});
      describeInput();
      wrap.append(el('div', {}, [title, help, detail]), input);
      input.onchange = () => setValue(namespace, key, input.checked);
      return wrap;
    }
    if (spec.type === 'choice') {
      const names = key === 'core_variant' ? {auto:'自动（按 CPU 选择）',v1:'v1（基础兼容）',v2:'v2',v3:'v3'} : modeNames;
      input = el('select', {id}, spec.constraints[0].map(value => el('option', {value, text: names[value] || value, selected: saved === value})));
    } else if (spec.type === 'asset') {
      const names = [...new Set([saved, ...model.assets.filter(v => key === 'ovpnfile' ? v.endsWith('.ovpn') : /\.ya?ml$/.test(v))])];
      input = el('select', {id}, names.map(value => el('option', {value, text: value, selected: saved === value})));
    } else if (spec.type === 'probe_urls') input = el('textarea', {id, value: saved.join('\n'), rows: 3});
    else input = el('input', {id, type: spec.secret ? 'password' : ['int', 'optional_int'].includes(spec.type) ? 'number' : 'text',
      value: spec.secret ? (dirty.has(namespace + '.' + key) ? String(dirty.get(namespace + '.' + key) ?? '') : '') : saved,
      autocomplete: spec.secret ? 'new-password' : 'off',
      placeholder: spec.secret ? saved ? '已保存，留空保留' : '尚未设置' : ''});
    if (['int', 'optional_int'].includes(spec.type)) {
      input.min = spec.constraints[0]; input.max = spec.constraints[1]; input.step = 1;
      input.required = spec.type === 'int';
    }
    if (spec.type === 'observer_token') { input.minLength = 32; input.maxLength = 256; input.value = dirty.get(namespace + '.' + key) || ''; }
    input.addEventListener('change', () => {
      let value = input.value;
      if (spec.secret && value === '') { dirty.delete(namespace + '.' + key); updateDirty(); return; }
      if (spec.type === 'probe_urls') value = value.split('\n').map(v => v.trim()).filter(Boolean);
      else if (['int', 'optional_int'].includes(spec.type) && value !== '') value = Number(value);
      setValue(namespace, key, value);
    });
    describeInput();
    wrap.append(title, input, help, ...(detail ? [detail] : []));
    if (key === 'admin_cidr') {
      const warning = el('small', {class: 'setting-warning', 'data-admin-acl-warning': '', text: '当前允许所有可到达网关的来源访问管理页面。建议填写可信网段，并保留当前设备的访问范围。'});
      const update = () => { warning.hidden = Boolean(input.value.trim()); };
      input.addEventListener('input', update); update(); wrap.append(warning);
    }
    if (spec.secret && saved && !['secret', 'observer_token'].includes(spec.type)) {
      wrap.append(el('button', {class: 'btn btn-ghost secret-clear', type: 'button', text: '清空已保存的值', onclick: () => { input.value = ''; setValue(namespace, key, ''); }}));
    }
    return wrap;
  }
  function fields(items) { return el('div', {class: 'field-grid'}, items.map(([ns, key, wide]) => field(ns, key, {wide}))); }
  function tabs(items, selected, select, label) {
    const choose = key => { select(key); navigationHost.querySelector('[aria-selected="true"]')?.focus({preventScroll:true}); };
    return el('div', {class:'tabs suite-page-tabs', role:'tablist', 'aria-label':label}, items.map(([key, text], index) => el('button', {
      id:'gateway-tab-'+key, type:'button', role:'tab', class:key===selected?'active':'', 'aria-selected':String(key===selected),
      'aria-controls':key==='editor'?'subscription-editor-panel':'content', tabIndex:key===selected?0:-1, text,
      onclick:()=>choose(key), onkeydown:event=>{
        const next={ArrowRight:(index+1)%items.length,ArrowLeft:(index+items.length-1)%items.length,Home:0,End:items.length-1}[event.key];
        if(next!==undefined){event.preventDefault();choose(items[next][0]);}
      },
    })));
  }
  function passwordCard() {
    const input = el('input', {id: 'setting-password-confirm', type: 'password', autocomplete: 'new-password',
      value: passwordConfirmation, placeholder: '再次输入新密码'});
    input.oninput = () => { passwordConfirmation = input.value; };
    return card('修改管理密码', '填写新密码并再次确认后，页面底部会出现保存栏。点击“预览变更”，再在预览中“确认应用”。留空保留原密码；应用后请用新密码重新登录。', '01', [
      el('div', {class: 'field-grid', 'data-search-atomic': ''}, [field('ini', 'clash_web_password'), el('div', {class: 'field'}, [
        el('div',{class:'setting-field-heading'},[el('label', {htmlFor: input.id, text: '确认新管理密码'})]), input,
      ])]),
    ]);
  }
  function proxyAuthError() {
    if (proxyCredentials) {
      const {username, password} = proxyCredentials;
      if (!username || !password) return '请同时填写代理用户名和密码。';
      if (username.includes(':')) return '代理用户名不能包含英文冒号（:）。';
      if ([username, password].some(value => new TextEncoder().encode(value).length > 255)) return '代理用户名和密码各不能超过 255 字节，请缩短后重试。';
      if (/[\x00-\x1f\x7f]/.test(username + password)) return '代理用户名和密码不能包含控制字符。';
    }
    return valueOf('ini', 'openport') && !valueOf('ini', 'openport_auth') ? message('EXPLICIT_PROXY_AUTH_REQUIRED') : '';
  }
  function proxyAccessCard() {
    const saved = Boolean(model.settings.ini.openport_auth);
    const savedUsername = model.proxy_username || '';
    const toggle = field('ini', 'openport', {wide:true});
    const isRoutableV4 = value => {
      const bare = String(value || '').split('/')[0];
      const parts = bare.split('.');
      if (parts.length !== 4 || !parts.every(p => /^\d{1,3}$/.test(p))) return false;
      const [a, b, c, d] = parts.map(Number);
      if ([a, b, c, d].some(n => n < 0 || n > 255)) return false;
      return a !== 0 && a !== 127 && a < 224 && !(a === 169 && b === 254);
    };
    const hostname = location.hostname;
    const isDirectHost = (isRoutableV4(hostname) || (hostname.includes(':') && !['[::1]', '[::]'].includes(hostname)));
    const lanHost = isDirectHost ? hostname : (Array.isArray(options.getInfo?.()?.interfaces) ? options.getInfo().interfaces : [])
      .filter(item => item?.link !== false && !/^(docker\d*|br-|veth|virbr|lo$|tun\d*|tap\d*|utun\d*)/.test(item.name || ''))
      .flatMap(item => Array.isArray(item.ipv4) ? item.ipv4 : [])
      .map(v => String(v || '').split('/')[0])
      .find(isRoutableV4) || '';
    const host = lanHost || '网关局域网IP';
    const hostAttrs = lanHost ? {text:host} : {text:host, class:'is-placeholder'};
    const exampleAttrs = lanHost ? {text:host + ':1080'} : {text:host + ':1080', class:'is-placeholder'};
    const connection = el('div', {class:'proxy-connection', 'aria-label':'代理连接信息'}, [
      el('strong', {text:'客户端连接信息'}),
      el('dl', {class:'proxy-connection-grid'}, [['服务器地址', host, true], ['代理端口', '1080', false], ['代理类型', 'HTTP / SOCKS5', false]].map(([label, value, isHost]) =>
        el('div', {}, [el('dt', {text:label}), el('dd', {}, [el('code', isHost ? hostAttrs : {text:value})])]))),
      el('p', {class:'subtext'}, [document.createTextNode('连接示例：'), el('code', exampleAttrs), document.createTextNode('。两种协议共用此端口，当前不可修改。')]),
      el('p', {class:'subtext', text:'其他设备连接时，服务器地址请填写网关的局域网 IP，用户名和密码分别填写下方设置的账号。'}),
    ]);
    const username = el('input', {id:'setting-proxy-username', type:'text', autocomplete:'off', spellcheck:false, maxLength:255,
      value:proxyCredentials ? proxyCredentials.username : dirty.get('ini.openport_auth') === '' ? '' : savedUsername,
      placeholder:saved && !savedUsername ? '已保存，修改时重新填写用户名' : '例如 proxyuser'});
    const password = el('input', {id:'setting-proxy-password', type:'password', autocomplete:'new-password', maxLength:255,
      value:proxyCredentials?.password || '', placeholder:saved ? '已保存，留空保留原密码' : '输入代理密码'});
    const reveal = el('button', {type:'button', class:'btn', text:'显示密码', 'aria-controls':password.id, 'aria-pressed':'false', onclick:() => {
      const show = password.type === 'password'; password.type = show ? 'text' : 'password';
      reveal.textContent = show ? '隐藏密码' : '显示密码'; reveal.setAttribute('aria-pressed', String(show));
    }});
    const credentials = el('div', {class:'field-grid proxy-auth-fields', 'data-search-atomic': ''}, [
      el('div', {class:'field'}, [el('div', {class:'setting-field-heading'}, [el('label', {htmlFor:username.id, text:'代理用户名'})]), username]),
      el('div', {class:'field'}, [el('div', {class:'setting-field-heading'}, [el('label', {htmlFor:password.id, text:'代理密码'})]), el('div', {class:'proxy-password-control'}, [password, reveal])]),
    ]);
    const status = el('p', {id:'proxy-auth-status', class:'subtext', 'aria-live':'polite'});
    for (const input of [username, password]) input.setAttribute('aria-describedby', status.id);
    const clear = saved ? el('button', {type:'button', class:'btn btn-ghost secret-clear', text:'清除已保存的代理账号', 'aria-label':'清除已保存的代理账号', onclick:() => {
      proxyCredentials = null; username.value = ''; password.value = ''; setValue('ini', 'openport_auth', ''); showState();
    }}) : null;
    function showState() {
      const error = proxyAuthError();
      status.textContent = error || (proxyCredentials ? '新代理账号待应用；客户端请分别填写用户名和密码。' :
        dirty.get('ini.openport_auth') === '' ? '应用后将清除已保存的代理账号。' :
        saved ? savedUsername ? '已保存代理账号；用户名明文显示，密码留空保留。更换用户名时请同时填写新密码。' :
        '已保存代理账号；两项都留空可继续使用。更换时请同时填写用户名和密码。' : '尚未设置代理账号；启用前请填写用户名和密码。');
      status.classList.toggle('setting-warning', Boolean(error));
      if (clear) clear.disabled = Boolean(valueOf('ini', 'openport')) || dirty.get('ini.openport_auth') === '';
    }
    function editCredentials() {
      const retain = !password.value && (!username.value || username.value === savedUsername);
      proxyCredentials = retain ? null : {username:username.value, password:password.value};
      if (proxyCredentials) setValue('ini', 'openport_auth', proxyCredentials.username + ':' + proxyCredentials.password);
      else { dirty.delete('ini.openport_auth'); updateDirty(); }
      showState();
    }
    username.addEventListener('input', editCredentials); password.addEventListener('input', editCredentials);
    toggle.querySelector('input').addEventListener('change', showState);
    const scope = field('ini', 'proxy_cidr', {wide:true}); scope.classList.add('proxy-client-scope');
    showState();
    return card('局域网代理', '开启后，允许访问范围内的设备使用 HTTP / SOCKS5 代理。修改账号后，请预览变更并确认应用。', '02', [
      toggle, connection, credentials, status,
      ...(clear ? [el('div', {class:'button-row proxy-auth-clear'}, [clear, el('span', {class:'subtext', text:'关闭局域网代理后可清除账号。'})])] : []),
      scope,
    ]);
  }
  async function copyValue(value) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(value);
    const input = el('textarea', {value, readOnly:true, class:'clipboard-helper'});
    const focused = document.activeElement;
    root.append(input); input.select();
    try { if (!document.execCommand('copy')) throw Error('复制失败，请手动选择并复制。'); }
    finally { input.remove(); if (focused?.isConnected) focused.focus(); }
  }
  function observerApiCard() {
    const section = card('对外观测 API', '可选功能，默认关闭。启停和连接设置独立应用，Web 管理与代理转发继续运行。', '03', []);
    const connection = el('div', {class:'observer-api-address', 'aria-live':'polite'});
    function showAddress() {
      const host = valueOf('api','listen'), port = valueOf('api','port');
      const scope = host.startsWith('127.') ? '当前地址仅限本机。' :
        host === '0.0.0.0' ? '监听全部 IPv4 网卡，请使用网关的实际局域网 IP。' : '';
      connection.replaceChildren(el('strong', {text:valueOf('api','enabled') ? 'API 服务根地址' : 'API 已关闭：不监听端口'}),
        el('code', {text:`http://${host === '0.0.0.0' ? '网关局域网IP' : host}:${port}`}),
        el('small', {text:scope + '自动补全版本路径的客户端请填写此根地址和专用 Token。直接调用实例接口时追加 /api/v1/instance。'}));
    }
    const toggle = field('api','enabled',{wide:true});
    toggle.querySelector('input').addEventListener('change', showAddress);
    const grid = fields([['api','name'], ['api','listen'], ['api','port'], ['api','probe_urls'],
      ['maintenance','history_enabled'], ['maintenance','history_retention_days']]);
    for (const key of ['listen','port']) grid.querySelector('#setting-api-'+key).addEventListener('change', showAddress);
    const saved = el('input', {id:'observer-api-current-token',type:'password',readOnly:true,autocomplete:'off',placeholder:'点击查看后显示当前 Token',value:''});
    let version = 0;
    const status = el('small', {'aria-live':'polite',text:'当前 Token 默认隐藏，查看后 60 秒自动隐藏。'});
    const reveal = el('button', {type:'button',class:'btn',text:'查看当前 Token',onclick:async()=>{
      if (saved.value) { hide(); return; }
      reveal.disabled = true;
      try {
        const data = await api('observer-token',{});
        if (!section.isConnected) return;
        saved.value = data.token; saved.type = 'text'; reveal.textContent = '隐藏 Token'; copy.disabled = false;
        const stamp = ++version; later(()=>{if(version===stamp)hide();},60000);
        status.textContent = '当前已保存的 Token；60 秒后自动隐藏。';
      } catch(error) { if(section.isConnected) status.textContent = error.message; }
      finally { if(section.isConnected) {reveal.disabled=false; updateDirty();} }
    }});
    function hide() { version++; saved.value=''; saved.type='password'; reveal.textContent='查看当前 Token'; copy.disabled=true; status.textContent='当前 Token 已隐藏。'; }
    const copy = el('button', {type:'button',class:'btn',text:'复制当前 Token',disabled:true,onclick:async()=>{
      try { await copyValue(saved.value); showToast('当前 Token 已复制。',{tone:'success'}); } catch(error) { showToast(error.message,{tone:'error'}); }
    }});
    const currentField = el('div',{class:'field wide'},[el('label',{htmlFor:saved.id,text:'当前 API Token'}),saved,el('div',{class:'button-row'},[reveal,copy]),status]);
    const replacement = field('api','read_token',{wide:true});
    const newInput = replacement.querySelector('input');
    const newStatus = el('small',{'aria-live':'polite',text:''});
    replacement.append(el('div',{class:'button-row'},[
      el('button',{type:'button',class:'btn',text:'生成新 Token',onclick:()=>{
        const token=[...crypto.getRandomValues(new Uint8Array(32))].map(v=>v.toString(16).padStart(2,'0')).join('');
        newInput.value=token;newInput.setCustomValidity('');setValue('api','read_token',token);newStatus.textContent='已生成，预览并应用后生效。请先复制新 Token。';
      }}),
      el('button',{type:'button',class:'btn',text:'复制新 Token',onclick:async()=>{
        try { if(!newInput.value)throw Error('请先填写或生成新 Token。'); await copyValue(newInput.value);showToast('新 Token 已复制，尚需预览并应用。',{tone:'success'}); }
        catch(error){showToast(error.message,{tone:'error'});}
      }}),
    ]),newStatus);
    section.append(toggle,connection,grid,el('div',{class:'observer-api-token-grid'},[currentField,replacement]));
    showAddress(); return section;
  }
  function accessCard(){
    const key='PPGW_ACCESS_MODE';
    const active=valueOf('service',key);
    const choices=el('div',{class:'gateway-access-options',role:'radiogroup','aria-label':'网关接入方式'});
    const note=el('p',{class:'subtext',role:'status'});
    const update=value=>{
      note.textContent=(value==='legacy'?'尚未初始化，继续沿用原有透明接管范围。':
        value==='standalone'?'让测试终端使用网关作为下一跳，保留可用的常规 DNS。也可仅启用带认证的 HTTP / SOCKS5 供应用使用。':
        '主路由仅将 FakeIP 网段送到网关。请将 MATCH 指向代理组，检查 DIRECT、组成员和失败直连，避免代理流量再次直连。')+
        (!['suburl','yaml'].includes(valueOf('ini','mode'))?' 当前出站未使用 Mihomo，请先安装核心并配置订阅或 YAML，才能使用策略分流。':'');
    };
    for(const [value,description] of [
      ['standalone','无需 LovestDNS。接管送达的非本地流量，Mihomo 根据规则决定直连、代理组或拒绝。'],
      ['fakeip','LovestDNS 先筛选域名，直连流量留在原网络。网关只接管 FakeIP，再由 Mihomo 按服务选代理组。'],
    ]){
      const radio=el('input',{type:'radio',name:'gateway-access',value,checked:active===value});
      radio.onchange=()=>{if(radio.checked){setValue('service',key,value);update(value);}};
      choices.append(el('label',{class:'gateway-access-option'},[radio,el('span',{},[
        el('strong',{text:accessNames[value]}),el('small',{text:description}),
      ])]));
    }
    update(active);
    return card('网关接入方式','选择透明流量的接管范围。切换需预览并确认重启，保留订阅、策略组和显式代理设置，不会修改主路由或 DNS 服务器。','',[choices,note]);
  }

  function settingsContentFor(targetCategory) {
    const result = [];
    if (targetCategory === 'access') {
      result.push(passwordCard());
      result.push(proxyAccessCard());
      result.push(card('管理页面访问', '限制可访问管理页面和管理接口的设备。', '03', [fields([['ini', 'admin_cidr', true]])]));
      result.push(card('流量记录', '核心统计与 API 持久历史分别控制。', '04', [fields([
        ['ini', 'net_rec'], ['ini', 'max_rec'], ['ini', 'net_cleanday'], ['ini', 'traffic_window_min'],
      ])]));
    } else if (targetCategory === 'maintenance') {
      result.push(gatewayUpdateCard());
      result.push(card('维护计划', '按需开启 Mihomo 自动更新，调度时区同时用于订阅和维护。', '01', [fields([
        ['maintenance', 'auto_update'], ['service', 'TZ'],
      ])]));
      const status = el('p', {class: 'subtext', id: 'maintenance-state', text: (model.mihomo_installed ? 'Mihomo 已安装' : '尚未安装 Mihomo') + ' · 尚未检查官方版本，可点击下方“检查稳定版”；安装按钮也会先检查版本。'});
      const actions = el('div', {class: 'button-row'}, [['检查稳定版', 'check'], ['安装 / 更新 Mihomo', 'update'], ['回退上一版本', 'rollback']].map(([label, action]) => el('button', {
        class: 'button secondary', type: 'button', text: label, onclick: () => coreAction(action),
      })));
      result.push(card('Mihomo 核心', '自动维护只升级更高稳定版；同版本切换 CPU 型号请点击安装 / 更新。', '02', [
        ...(model.schema.maintenance.core_variant ? [fields([['maintenance','core_variant']])] : []),
        status, el('div', {class: 'divider'}), actions, localCoreForm()]));
      result.push(observerApiCard());
    } else if (targetCategory === 'network') {
      if(model.schema.service.PPGW_ACCESS_MODE)result.push(accessCard());
      result.push(card('网卡与监听', 'Debian 继续管理宿主 IP、默认路由和时钟。', '01', [fields([
        ['service', 'PPGW_INTERFACE'], ['service', 'PPGW_IPV6'], ['service', 'PPGW_WEB_LISTEN'], ['service', 'PPGW_DNS_LISTEN'],
      ])]));
      result.push(card('DNS 与 UDP', '涉及监听和会话额度的变更需要重启网关。', '02', [fields([
        ['ini', 'dns_ip'], ['ini', 'dns_port'], ['ini', 'fake_cidr'], ['ini', 'udp_enable'], ['ini', 'udp_max_sessions'], ['ini', 'udp_reserved_sessions'],
      ])]));
      result.push(card('出站模式', 'Clash/Mihomo 订阅在“订阅与策略”中设置。', '03', [fields([
        ['ini', 'mode'], ['ini', 'socks5_ip'], ['ini', 'socks5_port'], ['ini', 'socks5_username'], ['ini', 'socks5_password'],
        ['ini', 'ovpnfile'], ['ini', 'ovpn_username'], ['ini', 'ovpn_password'],
      ])]));
      result.push(assetCard());
    } else {
      const box = boxOptions(valueOf('ini', 'box'));
      const toggles = el('div', {class: 'field-grid'});
      for (const [key, title] of [['route.block_bittorrent', '阻断 BitTorrent'], ['route.block_quic', '阻断 QUIC'], ['route.block_unknown', '阻断未知流量']]) {
        const id = 'box-' + key, input = el('input', {id, type: 'checkbox', role: 'switch', checked: box[key], class:'ui-switch'});
        input.onchange = () => {
          box[key] = input.checked;
          setValue('ini', 'box', Object.entries(box).map(([name, enabled]) => `${name}=${enabled}`).join(','));
        };
        toggles.append(el('div', {class: 'field toggle-field'}, [el('div', {}, [el('label', {htmlFor: id, text: title}), el('small', {text: key === 'route.block_quic' ? '同时涉及 UDP 防火墙规则，当前按重启应用。' : '按重启应用并校验。'})]), input]));
      }
      result.push(card('流量控制', '仅开放当前 Debian 版支持的阻断选项。', '01', [toggles]));
      result.push(card('连接与订阅高级选项', '未修改的现有值会保留。', '02', [fields([
        ['ini', 'splice_threshold'], ['ini', 'fast_node'], ['ini', 'test_node_url'], ['ini', 'ext_node'],
        ['ini', 'fall_direct'], ['ini', 'dns_burn'], ['ini', 'ex_dns'], ['ini', 'pplog'], ['ini', 'pplog_uuid'],
      ])]));
    }
    return result;
  }
  function settingsContent() {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return settingsContentFor(category);
    const categories = [['access','访问与统计'],['network','网络与出站'],['advanced','高级选项'],['maintenance','维护与 API']];
    const matched = [];
    for (const [key, label] of categories) {
      for (const section of settingsContentFor(key)) {
        const text = (section.textContent || '').toLowerCase();
        const hitFields = [...section.querySelectorAll('.field')].filter(node => (node.textContent || '').toLowerCase().includes(q));
        if (!text.includes(q)) continue;
        for (const unit of section.querySelectorAll('[data-search-unit]')) {
          const unitMatched = hitFields.some(hit => unit.contains(hit)) || (unit.textContent || '').toLowerCase().includes(q);
          if (!unitMatched) { unit.hidden = true; continue; }
          if (unit.tagName === 'DETAILS') unit.open = true;
        }
        if (hitFields.length && hitFields.length < section.querySelectorAll('.field').length) {
          for (const node of section.querySelectorAll('.field')) {
            if (hitFields.includes(node)) continue;
            const unit = node.closest('[data-search-unit]');
            if (unit && !unit.hidden) continue;
            const atomicGroup = node.closest('[data-search-atomic]');
            if (atomicGroup && hitFields.some(hit => atomicGroup.contains(hit))) continue;
            node.hidden = true;
          }
        }
        for (const details of section.querySelectorAll('details:not([data-search-unit])')) {
          if (hitFields.some(hit => details.contains(hit))) details.open = true;
        }
        const heading = section.querySelector('.card-heading');
        if (heading) {
          const title = heading.querySelector('h2');
          const row = el('div', {class: 'card-heading-row'}, [title, el('span', {class: 'ui-badge settings-search-card-tag', 'data-tone': 'info', text: label})]);
          heading.prepend(row);
        }
        section.dataset.searchCategory = key;
        matched.push(section);
      }
    }
    return matched.length ? matched : [el('div', {class: 'card glass empty-state'}, [el('h2', {text: '未找到匹配的设置项'}), el('p', {class: 'subtext', text: '试试更换关键词，例如“密码”“UDP”“QUIC”“DNS”“API”或清空搜索。'})])];
  }
  function assetCard() {
    const filename = el('input', {id: 'asset-name', value: 'custom.ovpn', maxLength: 100});
    const file = el('input', {type: 'file', id: 'asset-file', accept: '.ovpn'});
    const overwrite = el('input', {type: 'checkbox', id: 'asset-overwrite'});
    const upload = el('button', {class: 'button secondary', type: 'button', text: '导入文件', onclick: async () => {
      try {
        const selectingOpenVpn = dirty.size === 1 && dirty.get('ini.mode') === 'ovpn';
        if (dirty.size && !selectingOpenVpn) throw Error('请先应用或放弃当前修改，再导入文件。');
        if (!file.files[0] || file.files[0].size > 1024 * 1024) throw Error('请选择不超过 1 MiB 的 OpenVPN 配置文件。');
        postUpload = filename.value;
        await startJob('asset', {type: 'ovpn', name: filename.value, content: await file.files[0].text(), overwrite: overwrite.checked});
      } catch (error) { postUpload = null; notice(error.message, 'error'); }
    }});
    return card('导入 OpenVPN 配置', '导入后预览并确认切换到 OpenVPN。LovestSub JSON 可在“订阅与策略”中导入。', '04', [
      el('div', {class: 'field-grid', 'data-search-atomic': ''}, [el('div', {class: 'field'}, [el('label', {htmlFor: filename.id, text: '保存名称'}), filename]),
        el('div', {class: 'field wide'}, [el('label', {htmlFor: file.id, text: '选择文件'}), file])]),
      el('label', {class: 'checkline'}, [overwrite, document.createTextNode('允许覆盖同名文件（覆盖前创建备份）')]),
      el('div', {class: 'button-row asset-form'}, [upload, el('button', {class: 'button secondary', text: '重启应用资源', onclick: () => preview(true)})]),
    ]);
  }
  function nativeSource() {
    return model.settings.ini.mode === 'suburl' && (model.source.native_ppsub ||
      sourceDetails?.kind === 'native_ppsub' || (sourceDetails?.url || model.source.url || '').startsWith('ppsub@'));
  }
  function subscriptionGlobals() {
    if (!nativeSource()) return [];
    const manual = valueOf('ini', 'subtime') === 'manual';
    const toggle = el('input', {type:'checkbox', id:'subscription-manual', checked:manual});
    toggle.onchange = () => { setValue('ini','subtime',toggle.checked?'manual':'1d'); if(toggle.checked)setValue('ini','subcron',''); renderSubscriptionGlobals(); };
    return [el('section', {class:'subscription-schedule'}, [
      el('label',{class:'checkline'},[toggle,document.createTextNode('全局默认仅手动更新')]),
      !manual ? fields([['ini','subtime'], ['ini','subcron']]) : null,
      el('small', {class:'subtext', text:'下方每个机场可选择跟随全局、仅手动或独立自动更新。重启使用已保存节点，更新失败保留旧节点；点击“更新此订阅”可单独获取。'})])];
  }
  function sourceCard() {
    const ini = {...model.settings.ini, suburl:sourceDetails?.url || model.source.url || ''};
    const kind = ini.mode === 'yaml' ? 'yaml' : nativeSource() ? 'ppsub' : ini.mode === 'suburl' ? 'remote' : 'other';
    const names = {yaml:'本地 YAML', ppsub:'LovestSub', remote:'远程完整配置', other:modeNames[ini.mode] || ini.mode};
    const locationText = kind === 'yaml' ? ini.yamlfile : kind === 'remote' ? ini.suburl : kind === 'ppsub' ?
      (model.source.native_ppsub ? '本机 LovestSub 配置' : ini.suburl.slice(6)) : '请先切换到配置来源，再维护订阅与策略。';
    const description = kind === 'yaml' || kind === 'remote' ? '正在使用完整 Clash 配置。切换到 LovestSub 后即可使用在线编辑器。' :
      kind === 'ppsub' ? '在“策略编辑”中维护 LovestSub 配置，可添加、删除或重命名订阅提供商。' : '当前使用其他出站模式。';
    const section = card('当前配置来源', description, '', [el('div', {class:'source-summary'}, [
      el('strong', {class:'source-kind', text:names[kind]}), kind==='remote'||kind==='ppsub'&&!model.source.native_ppsub?urlSummary(locationText,copyValue):el('code', {class:'source-location', text:locationText})])]);
    section.classList.add('source-card');
    const explanation = sourceExplanation(sourceDetails);
    if (explanation) section.append(explanation);
    const expanded=sourceExpanded||sourceDraft?.changed;
    if(!expanded)section.append(el('button',{class:'btn',type:'button',text:'切换配置来源',onclick:()=>{sourceExpanded=true;render();}}));
    const details = el('section', {class:'source-switch',hidden:!expanded});
    details.append(el('h3', {text:sourceDraft?.changed ? '切换配置来源 · 尚未应用' : '切换配置来源'}));
    const draft = sourceDraft || {changed:false, reset:false, ppsub:null};
    const type = el('select', {id:'source-type'}, [el('option',{value:'ppsub',text:'LovestSub'})]);
    const form = el('div',{class:'source-form'},[el('div',{class:'field'},[el('label',{htmlFor:type.id,text:'目标来源'}),type])]);
    const file = el('input',{id:'source-ppsub',type:'file',accept:'.json,application/json'});
    file.onchange = async () => {
      const selected = file.files[0];
      const read = {};
      sourceDraft = draft;
      draft.reading = read;
      draft.ppsub = null;
      draft.invalidFile = false;
      try {
        if (!selected) throw Error('请选择 LovestSub JSON。');
        const ppsub = await selected.text();
        if (stopped || sourceDraft !== draft || draft.reading !== read) return;
        draft.ppsub = checkedPpsub(JSON.parse(ppsub)); draft.changed = true;
        updateDirty();
        notice('LovestSub 文件已选中，预览并确认后才会切换来源。');
      } catch(error) {
        if (sourceDraft === draft && draft.reading === read) {
          draft.invalidFile = Boolean(selected);
          notice(error instanceof SyntaxError ? 'LovestSub 文件不是有效的 JSON。' : error.message,'error');
        }
      } finally {
        if (draft.reading === read) delete draft.reading;
      }
    };
    form.append(el('div',{class:'field wide'},[el('label',{htmlFor:file.id,text:'导入 LovestSub JSON 来源'}),file,
      el('small',{text:draft.ppsub ? '已选择 LovestSub 文件，等待预览确认。' : model.source.native_ppsub ? '留空使用已保存的本机 LovestSub。选择文件将替换它。' : '切换到 LovestSub 需导入配置文件。'})]));
    if (model.source.local_policy || model.source.native_ppsub) {
      const reset=el('input',{id:'reset-source',type:'checkbox',checked:draft.reset});
      reset.onchange=()=>{draft.reset=reset.checked;sourceDraft=draft;};
      form.append(el('label',{class:'checkline wide'},[reset,document.createTextNode('允许切换时备份并清除冲突的旧本地 LovestSub / 覆盖策略')]));
    }
    form.append(el('div',{class:'button-row wide'},[
      el('button',{class:'btn',type:'button',text:'取消切换',onclick:()=>{sourceDraft=null;sourceExpanded=false;notice('');render();}}),
      el('button',{class:'btn btn-brand',type:'button',text:'预览来源切换',onclick:async event=>{
        const trigger=event.currentTarget;
        try {
          if (dirty.size || editor?.hasChanges()) throw Error('请先保存或放弃当前编辑，再切换配置来源。');
          if (draft.reading) throw Error('正在读取 LovestSub 文件，请稍后预览。');
          if (draft.invalidFile || (!draft.ppsub && !model.source.native_ppsub)) throw Error('请先选择有效的 LovestSub JSON 文件。');
          const target = {mode:'suburl',suburl:'ppsub@http://127.0.0.1/ppsub.json',fast_node:'no'};
          const body={base_revision:model.revision,patch:{ini:target},reset_source:draft.reset,
            ...(draft.ppsub?{source_ppsub:draft.ppsub}:{})};
          const snapshot=previewSnapshot();
          const data=await api('preview',body);
          prepared={kind:'config',body,source:true,snapshot};
          $('preview-content').replaceChildren(...previewDescription(data,'config',model.schema),el('p',{class:'subtext',text:'确认后切换主配置来源。没有可用缓存或缺少必需提供商的缓存时，将先获取节点。获取或加载失败时保留原配置。'}));
          openPreview(trigger);
        } catch(error){notice(error.message,'error');}
      }})]));
    details.append(form); section.append(details);
    return section;
  }
  function renderSubscriptionGlobals() {
    if (subscriptionControls) { lastSettingsBusy = null; subscriptionControls.replaceChildren(...(model ? subscriptionGlobals() : [])); }
  }
  let sessionReset = false;
  const navigationHost = el('div', {class:'page-navigation'});
  const searchInput = el('input', {type:'search', class:'input', id:'settings-search', placeholder:'搜索设置项，如 密码 / UDP / QUIC / API / DNS…', 'aria-label':'搜索设置项'});
  const searchClear = el('button', {type:'button', class:'btn btn-ghost btn-sm', text:'清除', hidden:true, onclick:() => { searchQuery = ''; searchInput.value = ''; render(); searchInput.focus(); }});
  const searchMeta = el('span', {class:'settings-search-meta', hidden:true});
  searchInput.addEventListener('input', () => { searchQuery = searchInput.value; searchClear.hidden = !searchQuery; render(); });
  const searchBar = el('div', {class:'settings-search-bar', hidden:true}, [searchInput, searchMeta, searchClear]);
  const statusHost = el('section', {class:'ppgw-management', 'aria-label':'运行状态'});
  root.querySelector('#content').before(navigationHost, searchBar, statusHost);
  let statusFingerprint = '', checking = false;
  function renderManagement() {
    const data = model?.management;
    const runtime = model?.runtime?.data || model?.runtime || {};
    const coreLoaded=runtime.configuration_state==='loaded'&&runtime.last_load_result==='success';
    const fingerprint=JSON.stringify([data,model?.running_mode,model?.source.local_policy,coreLoaded,checking]);
    if(fingerprint===statusFingerprint&&statusHost.childElementCount)return;
    statusFingerprint=fingerprint;
    const names = {loaded:'已核对当前运行配置与管理服务',saved_pending:'保存版本与运行状态待核对',retained:'候选校验未通过，沿用上次成功配置',recovery_required:'需要恢复，请检查管理事务',unknown:'运行配置与管理服务尚待核对'};
    const policyText = data?.policy_state==='loaded'?' · 本地覆盖策略已加载':model?.source.local_policy?' · 已保存本地覆盖策略，加载结果待确认':'';
    const coreText=coreLoaded?' · 核心配置已加载':'';
    const heading = el('p',{role:'status',text:'运行模式：' + (modeNames[model?.running_mode] || model?.running_mode || '暂时无法确认') + coreText + ' · ' + (names[data?.state] || names.unknown) + policyText});
    const check = data?.verification;
    const checkNames={core_ini:'网关配置',service_environment:'启动环境',mihomo_source_policy:'Mihomo 来源与策略',management_services:'管理服务',observer_api:'观测 API'};
    const detail=check?.checked_at ? `最近核对：${new Date(check.checked_at*1000).toLocaleString()} · ${!check.current?'运行状态已变化，等待重新核对':check.result==='verified'?'通过':message(check.error)}${check.checks?.length?' · '+check.checks.map(key=>checkNames[key]||key).join('、'):''}` : '自动核对运行配置与管理服务；核对不应用修改或重启服务。';
    const previousDetail=statusHost.querySelector('.management-check-details');
    const checkDetails=el('details',{class:'management-check-details'},[el('summary',{text:'核对详情'}),el('p',{class:'subtext',text:detail})]);
    checkDetails.open=!!(previousDetail?.open||check?.checked_at&&(!check.current||check.result!=='verified')||['retained','recovery_required'].includes(data?.state));
    statusHost.replaceChildren(el('div',{class:'management-status-row'},[heading,el('div',{class:'button-row'},[
      el('a',{href:'#/diagnostics?tab=recent',class:'management-history-link',text:'查看操作记录 →'}),
      el('button',{class:'button',type:'button','data-recheck':'',disabled:checking,text:checking?'正在核对…':'重新核对',onclick:async()=>{
        checking=true;renderManagement();
        try { await api('recheck',{}); const fresh=await api('status'); if(!stopped&&model){model.management=fresh.management;model.runtime=fresh.runtime;model.running_mode=fresh.running_mode;model.recovery_required=fresh.recovery_required;} showToast('已完成运行配置核对。',{tone:'success'}); }
        catch(error){if(!stopped){notice(error.message,'error');showToast(error.message,{tone:'error'});}}
        finally {checking=false;if(!stopped)renderManagement();}
      }}),
    ])]),checkDetails);
  }
  async function pollManagement() {
    clearTimeout(managementTimer); timers.delete(managementTimer);
    if (stopped || authPaused || managementPolling) return;
    managementPolling = true;
    try {
      const data = await api('status');
      if (model && !stopped) { model.management=data.management; model.runtime=data.runtime; model.running_mode=data.running_mode; model.recovery_required=data.recovery_required; if(data.source)model.source.local_policy=data.source.local_policy; renderManagement(); }
    } catch { if (!stopped) { statusFingerprint=''; const heading=statusHost.querySelector('[role=status]'); if(heading)heading.textContent='运行状态暂时无法读取，正在重新连接…'; } }
    finally {
      managementPolling = false;
      if (!stopped && !authPaused) { managementTimer=setTimeout(()=>{timers.delete(managementTimer);pollManagement();},5000);timers.add(managementTimer); }
    }
  }
  function clearSearch() {
    searchQuery = '';
    searchInput.value = '';
    searchClear.hidden = true;
  }
  function replaceHash(nextHash) {
    appliedHashRoute = nextHash;
    if (options.replaceRoute) options.replaceRoute(nextHash);
    else if (location.hash !== nextHash) history.replaceState(history.state, '', nextHash);
  }
  function syncMountedMaintenance(forceRefresh = false) {
    if (stopped || !model) return;
    const mountedGateway = Boolean($('gateway-release-state'));
    const enteringMaintenance = mountedGateway && !lastMaintenanceView;
    lastMaintenanceView = mountedGateway;
    if (mountedGateway) {
      paintGateway();
      if (!gatewayUpdate || enteringMaintenance || forceRefresh) void refreshGatewayStatus({silent: true});
    }
    if ($('maintenance-state')) {
      if (maintenanceData) maintenanceState(maintenanceData);
      if (!maintenanceLoading && !corePolling) {
        const record = pendingCore();
        if (record) { void followCore(record); return; }
        if (enteringMaintenance || forceRefresh || !maintenanceData) {
          maintenanceLoading = true;
          api('maintenance', undefined, 'subscription').then(async data => {
            if (stopped) return;
            maintenanceData = data;
            const state = maintenanceState(data);
            if (state.busy && !running) await followCore(data.operation);
          }).catch(() => {}).finally(() => { maintenanceLoading = false; });
        }
      }
    }
  }
  function focusPassword() {
    if (stopped) return;
    category = 'access';
    clearSearch();
    replaceHash('#/settings?tab=access');
    if (!model) { pendingFocusPassword = true; render(); return; }
    pendingFocusPassword = false;
    render();
    const target = root.querySelector('#setting-ini-clash_web_password');
    if (target) {
      target.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center'});
      target.focus({preventScroll: true});
    }
  }
  function refreshStatus() {
    if (stopped) return;
    void pollManagement();
    syncMountedMaintenance(true);
  }
  function render() {
    if (stopped) return;
    const hash = location.hash || '';
    const page = /^#\/(subscriptions|ppsub)(?:[?]|$)/.test(hash) ? 'subscriptions' : 'settings';
    const editing = page === 'subscriptions';
    const queryIndex = hash.indexOf('?');
    const params = new URLSearchParams(queryIndex >= 0 ? hash.slice(queryIndex + 1) : '');
    const requestedTab = params.get('tab') || '';
    const focusTarget = params.get('focus') || '';
    if (hash !== appliedHashRoute) {
      appliedHashRoute = hash;
      if (editing) { subscriptionPage = ['editor','source'].includes(requestedTab) ? requestedTab : 'editor'; pendingFocusPassword = false; }
      else {
        category = ['access','network','advanced','maintenance'].includes(requestedTab) ? requestedTab : 'access';
        if (focusTarget === 'password') { category = 'access'; clearSearch(); pendingFocusPassword = true; }
        else if (category !== 'access') pendingFocusPassword = false;
      }
    }
    const showEditor = editing && subscriptionPage === 'editor';
    const settingsTabs = [['access','访问与统计'],['network','网络与出站'],['advanced','高级选项'],['maintenance','维护与 API']];
    const subscriptionTabs = [['editor','策略编辑'],['source','配置来源']];
    const activeTabLabel = (editing ? subscriptionTabs : settingsTabs).find(([k]) => k === (editing ? subscriptionPage : category))?.[1] || '';
    root.closest('.ppgw-workspace').dataset.page = page;
    $('page-title').textContent = page === 'subscriptions' ? '订阅与策略' : '系统设置';
    $('page-description').textContent = page === 'subscriptions' ? '在同一编辑器中维护订阅、分组与规则，保存后应用到当前网关。' : '按需配置网关，应用前查看生效方式与影响。';
    window.dispatchEvent(new CustomEvent('ppgw-route-meta', {detail: {primary: page, subLabel: activeTabLabel}}));
    $('mode-label').textContent = model ? modeNames[model.settings.ini.mode] || model.settings.ini.mode : '连接中';
    renderManagement();
    navigationHost.replaceChildren(editing ? tabs(subscriptionTabs, subscriptionPage, key => { pendingFocusPassword = false; subscriptionPage = key; replaceHash(`#/subscriptions?tab=${key}`); render(); }, '订阅与策略分栏') :
      tabs(settingsTabs, category, key => { pendingFocusPassword = false; category = key; clearSearch(); replaceHash(`#/settings?tab=${key}`); render(); }, '系统设置分栏'));
    searchBar.hidden = editing || !model;
    searchMeta.hidden = !searchQuery.trim();
    $('content').setAttribute('role','tabpanel');
    $('content').setAttribute('aria-labelledby','gateway-tab-'+(editing?subscriptionPage:category));
    $('reload').hidden = editing;
    if (options.editorHost) {
      options.editorHost.id = 'subscription-editor-panel';
      options.editorHost.setAttribute('role','tabpanel');
      options.editorHost.setAttribute('aria-labelledby','gateway-tab-editor');
      options.editorHost.hidden = !showEditor;
      if (editing) {
        editor ||= mountEditor(options.editorHost, {
          navigate: options.navigate, settings: editorSettings,
          onUnauthorized: options.onUnauthorized, requestLogin: options.requestLogin,
        });
        editor.refreshIfNeeded();
      }
    }
    const items = [];
    if (!model) {
      if (!editing) items.push(el('div', {class: 'card glass empty-state', text: '正在读取网关配置…'}));
    } else if (!editing) {
      const cards = settingsContent();
      if (searchQuery.trim()) searchMeta.textContent = cards[0]?.classList.contains('empty-state') ? '0 项匹配' : `跨分栏匹配 ${cards.length} 个分区`;
      items.push(...cards);
    }
    else if (subscriptionPage==='source') items.push(sourceCard());
    else if(dirty.size) items.push(el('div',{class:'subscription-draft-actions'},[el('span',{class:'subtext',text:'更新计划有未保存修改，将与编辑器一起应用。'}),el('button',{class:'btn',text:'放弃更新计划',onclick:()=>{for(const key of ['ini.subtime','ini.subcron'])dirty.delete(key);render();}})]));
    renderSubscriptionGlobals();
    $('content').replaceChildren(...items);
    $('content').setAttribute('aria-busy', String(!model));
    $('policy-actions').hidden = !showEditor || !model?.source.local_policy;
    updateDirty();
    syncMountedMaintenance();
    if (!editing && pendingFocusPassword && model) {
      pendingFocusPassword = false;
      replaceHash('#/settings?tab=access');
      const target = root.querySelector('#setting-ini-clash_web_password');
      if (target) {
        target.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center'});
        target.focus({preventScroll: true});
      }
    }
  }
  const fieldCategories = {
    'service.PPGW_ACCESS_MODE':'network',
    'ini.clash_web_password':'access','ini.openport':'access','ini.openport_auth':'access','ini.proxy_cidr':'access',
    'ini.admin_cidr':'access','ini.net_rec':'access','ini.max_rec':'access','ini.net_cleanday':'access','ini.traffic_window_min':'access',
    'service.PPGW_INTERFACE':'network','service.PPGW_IPV6':'network','service.PPGW_WEB_LISTEN':'network','service.PPGW_DNS_LISTEN':'network',
    'ini.dns_ip':'network','ini.dns_port':'network','ini.fake_cidr':'network','ini.udp_enable':'network','ini.udp_max_sessions':'network','ini.udp_reserved_sessions':'network',
    'ini.mode':'network','ini.socks5_ip':'network','ini.socks5_port':'network','ini.socks5_username':'network','ini.socks5_password':'network',
    'ini.ovpnfile':'network','ini.ovpn_username':'network','ini.ovpn_password':'network',
    'ini.box':'advanced','ini.splice_threshold':'advanced','ini.fast_node':'advanced','ini.test_node_url':'advanced','ini.ext_node':'advanced',
    'ini.fall_direct':'advanced','ini.dns_burn':'advanced','ini.ex_dns':'advanced','ini.pplog':'advanced','ini.pplog_uuid':'advanced',
    'maintenance.auto_update':'maintenance','service.TZ':'maintenance','maintenance.core_variant':'maintenance',
    'api.enabled':'maintenance','api.name':'maintenance','api.listen':'maintenance','api.port':'maintenance','api.probe_urls':'maintenance',
    'api.read_token':'maintenance','maintenance.history_enabled':'maintenance','maintenance.history_retention_days':'maintenance',
  };
  function firstInvalidDirtyField() {
    if (!model) return null;
    for (const [path, value] of dirty) {
      if (editorOption(path)) continue;
      const [ns, key] = path.split('.');
      const spec = model.schema?.[ns]?.[key];
      if (!spec) continue;
      if (spec.type === 'int' || spec.type === 'optional_int') {
        if (value === '' || value == null) { if (spec.type === 'int') return {ns, key, category: fieldCategories[path] || category}; continue; }
        const num = Number(value);
        const [min, max] = spec.constraints || [-Infinity, Infinity];
        if (!Number.isInteger(num) || num < min || num > max) return {ns, key, category: fieldCategories[path] || category};
      } else if (spec.type === 'observer_token') {
        if (typeof value === 'string' && value !== '') {
          if (value.length < 32 || value.length > 256) return {ns, key, category: fieldCategories[path] || category, message: '观测 API Token 长度需为 32 到 256 个可见 ASCII 字符，且不能包含空格。'};
          if (!/^[\x21-\x7e]+$/.test(value)) return {ns, key, category: fieldCategories[path] || category, message: '观测 API Token 仅支持可见 ASCII 字符，不能包含空格或中文。'};
        }
      } else if (spec.type === 'choice' && Array.isArray(spec.constraints?.[0])) {
        if (!spec.constraints[0].includes(value)) return {ns, key, category: fieldCategories[path] || category};
      }
    }
    return null;
  }
  function patchBody() {
    const patch = {};
    for (const [path, value] of dirty) { const [ns, key] = path.split('.'); (patch[ns] ||= {})[key] = value; }
    return {base_revision: model.revision, patch, reset_source: sessionReset};
  }
  async function preview(forceRestart = false) {
    const proxyError = proxyAuthError();
    if (proxyError) {
      clearSearch(); category = 'access'; replaceHash('#/settings?tab=access'); render(); notice(proxyError, 'error');
      $('setting-proxy-' + (!proxyCredentials?.username || proxyCredentials.username.includes(':') ? 'username' : 'password'))?.focus();
      return;
    }
    if (dirty.has('ini.clash_web_password')) {
      const password = dirty.get('ini.clash_web_password');
      if (password.length < 8) { clearSearch(); category = 'access'; replaceHash('#/settings?tab=access'); render(); notice('管理密码至少需要 8 个字符。', 'error'); $('setting-ini-clash_web_password')?.focus(); return; }
      if (password !== passwordConfirmation) { clearSearch(); category = 'access'; replaceHash('#/settings?tab=access'); render(); notice('两次输入的管理密码不一致，请重新确认。', 'error'); $('setting-password-confirm')?.focus(); return; }
    }
    const invalidDirty = firstInvalidDirtyField();
    if (invalidDirty) {
      const targetId = `setting-${invalidDirty.ns}-${invalidDirty.key}`;
      const existing = root.querySelector('#' + CSS.escape(targetId));
      if (!existing || existing.closest('[hidden]') || searchQuery.trim() || category !== invalidDirty.category) {
        clearSearch(); category = invalidDirty.category; replaceHash(`#/settings?tab=${invalidDirty.category}`); render();
      }
      const revealed = root.querySelector('#' + CSS.escape(targetId));
      if (revealed) {
        if (invalidDirty.message) {
          revealed.setCustomValidity(invalidDirty.message);
          revealed.addEventListener('input', () => revealed.setCustomValidity(''), {once: true});
          notice(invalidDirty.message, 'error');
        }
        revealed.focus();
        revealed.reportValidity();
      }
      return;
    }
    const controls = [...root.querySelectorAll('#content input,#content select,#content textarea'), ...(subscriptionControls?.querySelectorAll('input,select,textarea') || [])]
      .filter(node => !node.closest('.core-local-form'));
    const invalid = controls.find(node => !node.checkValidity());
    if (invalid) {
      if (invalid.closest('[hidden]') || searchQuery.trim()) {
        const targetCategory = invalid.closest('[data-search-category]')?.dataset.searchCategory || category;
        const targetId = invalid.id;
        clearSearch(); category = targetCategory; replaceHash(`#/settings?tab=${targetCategory}`); render();
        const revealed = targetId ? root.querySelector('#' + CSS.escape(targetId)) : null;
        if (revealed) { revealed.focus(); revealed.reportValidity(); }
      } else {
        invalid.reportValidity();
      }
      return;
    }
    $('preview').disabled = true;
    try {
      if (editor?.hasChanges()) throw Error('请先保存或重新读取编辑器中的修改，再应用全局选项或网关设置。');
      const kind = 'config';
      const body = {...patchBody(), ...(forceRestart ? {restart: true} : {})};
      const snapshot=previewSnapshot();
      const data = await api('preview', body);
      if (data.action === 'none' && !Object.keys(data.changes || {}).length && !data.changed) { notice('配置没有变化，无需应用。'); return; }
      prepared = {kind, body, snapshot, address: newAddress(data.effects?.web_listen)};
      $('preview-content').replaceChildren(...previewDescription(data, kind, model.schema)); openPreview($('preview'));
    } catch (error) { notice(error.message, 'error'); }
    finally { updateDirty(); }
  }
  async function resetPolicy() {
    if (dirty.size || editor?.hasChanges() || editor?.isBusy()) { notice('请先完成当前订阅、规则或全局选项修改。', 'error'); return; }
    prepared = {kind: 'policy_reset', body: {base_revision: model.revision}};
    $('preview-content').replaceChildren(el('div', {class: 'notice', text: '将备份并移除本地策略，重启后使用订阅中的原始分组与规则。现有连接可能中断。'}));
    openPreview($('reset-policy'));
  }
  async function startJob(kind, payload, address) {
    if (running || hasPendingTask() || editor?.hasChanges() || editor?.isBusy()) throw Error('请先完成当前任务或编辑，再应用网关设置。');
    const id = identifier();
    if (address) { const target = new URL(address); target.searchParams.set('job', id); address = target.href; }
    const record = {id, address: address || null, kind};
    sessionStorage.setItem('lovestgateway-job', JSON.stringify(record));
    const finish = beginTaskAction();
    try { await api('apply', {id, kind, payload}); }
    catch (error) {
      if (error.status && error.status < 500) { sessionStorage.removeItem('lovestgateway-job'); clearUnknownJob(); throw error; }
      // The response can be lost after the server accepted a restart. Poll by ID.
    }
    finally { finish(); }
    if (kind === 'config' && Object.hasOwn(payload.patch?.ini || {}, 'clash_web_password')) {
      record.passwordChanged = true;
      sessionStorage.setItem('lovestgateway-job', JSON.stringify(record));
    }
    dirty.clear();
    passwordConfirmation = '';
    proxyCredentials = null;
    root.querySelectorAll('.proxy-auth-fields input').forEach(input => { input.value = ''; });
    root.querySelectorAll('#content input[type=password]').forEach(input => { input.value = ''; });
    notice('任务已提交，正在等待实际加载与验收结果。');
    if (address && new URL(address).origin !== location.origin) {
      showReconnect(address); running = false; updateDirty(); return;
    }
    await followJob(record);
  }
  function showReconnect(address) {
    $('reconnect').replaceChildren(document.createTextNode('管理监听正在切换。请打开新地址登录后查看任务结果： '), el('a', {href: address, text: address}));
    $('reconnect').hidden = false;
  }
  function followJob(record) {
    if (jobPolling) return jobPolling;
    clearUnknownJob();
    running = true; updateDirty();
    jobPolling = pollJob(record).finally(() => { jobPolling = null; syncRunning(); });
    return jobPolling;
  }
  async function pollJob(record) {
    const deadline = Date.now() + 150000;
    while (!stopped && pending()?.id === record.id && Date.now() < deadline) {
      try {
        const job = await api('jobs/' + record.id);
        if (stopped || pending()?.id !== record.id) return;
        if (job.status === 'succeeded' || job.status === 'failed') {
          if (pending()?.id === record.id) sessionStorage.removeItem('lovestgateway-job');
          if (job.status === 'failed') {
            postUpload = null; await load(); notice(message(job.error), 'error'); updateDirty(); return;
          }
          const uploaded = postUpload; postUpload = null; sourceDraft = null; sourceExpanded = false;
          dirty.clear();
          editor?.invalidate();
          await refreshRuntime();
          await load();
          if (uploaded) {
            setValue('ini', 'mode', 'ovpn');
            setValue('ini', 'ovpnfile', uploaded);
            render(); notice('OpenVPN 文件已保存。请预览并确认切换到导入的配置，也可通过“重启应用资源”应用同名资源。', 'success');
            showToast('OpenVPN 文件已保存，可预览切换。', {tone: 'success'});
          } else {
            const doneMsg = job.result?.runtime?.reason === 'core_inactive' ? '配置已保存，转发核心当前未加载此次变更。请通过管理脚本检查服务状态。' : '配置已应用，运行状态验收通过。';
            notice(doneMsg, 'success');
            showToast(job.result?.runtime?.reason === 'core_inactive' ? '配置已保存（核心未运行）。' : '配置已应用并验收通过。', {tone: 'success'});
          }
          return;
        }
      } catch (error) {
        if (stopped || pending()?.id !== record.id) return;
        if (error.status === 401) { notice(record.passwordChanged ? '管理密码已更新，请使用新密码重新登录。' : message('LOGIN_REQUIRED'), 'error'); updateDirty(); return; }
        if (error.code === 'JOB_NOT_FOUND') { showUnknownJob(record); return; }
      }
      await pause(1500);
    }
    if (stopped || pending()?.id !== record.id) return;
    notice('仍未确认任务结果。任务号已保留，刷新或重新登录后继续查询；也可使用管理脚本检查状态。');
    if (!stopped) $('notice').append(el('button',{type:'button',class:'btn',text:'继续查询本次任务',onclick:()=>followJob(record)}));
  }
  function clearUnknownJob() {
    unknownJobId = null; unknownReviewVersion++; unknownReview.hidden = true; unknownReview.replaceChildren();
  }
  function showUnknownJob(record) {
    unknownJobId = record.id; unknownReviewVersion++; unknownReview.hidden = false;
    notice('未查到本次任务，结果尚未确认。任务号已保留，请核对后台状态。', 'error');
    unknownReview.replaceChildren(el('h2',{text:'任务结果核对'}),el('p',{text:'任务号：'+record.id}),
      el('p',{class:'subtext',text:'查询不到记录不能证明任务未执行。先核对运行状态，再决定是否停止本浏览器的追踪。'}),
      el('div',{class:'button-row'},[
        el('button',{type:'button',class:'btn',text:'继续查询本次任务',onclick:()=>followJob(record)}),
        el('button',{type:'button',class:'btn',text:'核对任务状态',onclick:()=>reviewUnknownJob(record)})]));
  }
  async function reviewUnknownJob(record, acknowledged = false) {
    if (stopped || unknownJobId !== record.id || pending()?.id !== record.id) return;
    const version = ++unknownReviewVersion;
    const currentReview = () => !stopped && version === unknownReviewVersion && unknownJobId === record.id && pending()?.id === record.id;
    unknownReview.querySelectorAll('button,input').forEach(node => { node.disabled = true; });
    try {
      const data = await api('diagnostics');
      if (!currentReview()) return;
      const reliable = data?.schema === 1 && typeof data?.recovery?.required === 'boolean' && Array.isArray(data.recent);
      const blocked = !reliable ? '诊断状态无法确认，暂不解除追踪。' : data.recovery.required ? '仍存在待恢复事务，暂不解除追踪。请先通过管理脚本核对并恢复。' :
        activeActions || jobPolling || data.recent.some(row => ['queued','running','applying'].includes(row?.status)) ? '仍有请求或后台任务正在处理，暂不解除追踪。' : '';
      if (acknowledged && !blocked) {
        sessionStorage.removeItem('lovestgateway-job'); postUpload = null; clearUnknownJob();
        await load(); syncRunning();
        if (!authPaused) notice('本浏览器已停止追踪该任务。请核对当前配置后重新预览；没有取消或重新提交服务端任务。');
        return;
      }
      const runtimeNames = {running:'核心响应正常',staged:'暂存环境',unknown:'尚未确认'};
      const sourceNames = {settings:'网关设置',subscription:'订阅',mihomo:'核心维护',gateway:'网关更新'};
      const recent = reliable ? data.recent.slice(0,5).map(row => el('li',{text:(sourceNames[row?.source]||'管理操作')+'：'+(statusNames[row?.status]||'待核对')})) : [];
      unknownReview.replaceChildren(el('h2',{text:'任务结果核对'}),el('p',{text:'任务号：'+record.id}),
        el('p',{text:'运行状态：'+(runtimeNames[data?.runtime?.state]||'尚未确认')}),
        el('p',{text:blocked || '当前诊断没有待恢复事务或正在进行的任务。请结合管理脚本与最近操作核对本次任务。'}),
        ...recent.length ? [el('ul',{},recent)] : []);
      if (!blocked) {
        const acknowledgement = el('input',{type:'checkbox'});
        const release = el('button',{type:'button',class:'btn',text:'仅本浏览器停止追踪',disabled:true,
          onclick:()=>{ if (acknowledgement.checked) reviewUnknownJob(record, true); }});
        acknowledgement.onchange = () => { release.disabled = !acknowledgement.checked; };
        unknownReview.append(el('label',{class:'unknown-task-ack'},[acknowledgement,document.createTextNode('已通过管理脚本或状态核对该任务没有执行或已结束')]),
          el('p',{class:'subtext',text:'只清除本浏览器的追踪记录；不会取消或重新提交服务端任务。'}),release);
      }
    } catch (error) {
      if (currentReview()) unknownReview.replaceChildren(el('h2',{text:'任务结果核对'}),el('p',{text:error.message}));
    } finally {
      if (currentReview()) unknownReview.append(el('div',{class:'button-row'},[
        el('button',{type:'button',class:'btn',text:'继续查询本次任务',onclick:()=>followJob(record)}),
        el('button',{type:'button',class:'btn',text:'重新核对任务状态',onclick:()=>reviewUnknownJob(record)})]));
    }
  }
  function maintenanceState(data) {
    const failed = ['failed','interrupted'].includes(data.operation?.status), busy = ['running','queued'].includes(data.operation?.status);
    const retryAt = data.operation?.retry_at;
    const reason = data.operation?.error === 'RELEASE_RATE_LIMITED' ? 'GitHub 版本查询已限流。' + (retryAt ? `可在 ${new Date(retryAt * 1000).toLocaleString()} 后重试。` : '请稍后重试。') + '已安装的 Mihomo 可继续使用，也可使用下方本地文件更新。' : (data.operation?.message || '核心维护未完成，请检查维护服务状态。');
    const detail = failed ? reason + (data.operation?.error ? `（${data.operation.error}）` : '') : '';
    if (!data.core) {
      if ($('maintenance-state')) $('maintenance-state').textContent = detail || (busy ? '核心维护正在后台执行。' : '暂时无法读取 Mihomo 核心状态。');
      return {failed, busy, detail};
    }
    const cpu = data.core.architecture ? ` · 当前型号 ${data.core.installed_architecture || '未识别'} · ${data.core.selection === 'auto' ? '自动目标' : '指定目标'} ${data.core.architecture}` : '';
    const selection = data.core.selection_supported === false ? ' · 当前系统未确认支持指定型号，请选择自动或较低型号' :
      data.core.cpu_detection === 'baseline-fallback' ? ' · CPU 检测未确认更高等级，按 v1 兼容处理' : '';
    const available = data.core.version_unrecognized ? ' · 当前版本无法比较，自动维护保留现有核心' : data.core.installed_newer ? ' · 当前版本较新，不自动降级' :
      data.core.update_available ? ' · 可安装新稳定版' : data.core.variant_change_available ? ' · 可手动切换同版本 CPU 型号' : '';
    if ($('maintenance-state')) $('maintenance-state').textContent = `当前 Mihomo ${data.core.installed_version || '未安装'} · 官方稳定版 ${data.core.latest_version || (failed ? (data.operation?.error === 'RELEASE_RATE_LIMITED' ? '查询受限' : '未取得版本信息') : '尚未检查')}` + cpu + selection + available + (busy ? ' · 后台正在处理，请稍候…' : detail ? ' · ' + detail : '');
    return {failed, busy, detail};
  }
  async function pollCore(record) {
    for (let attempts = 0; attempts < 100 && !stopped; attempts++) {
      await pause(attempts ? 3000 : 1500);
      if (stopped) return;
      try {
        let data = await api('maintenance', undefined, 'subscription');
        if (data.operation?.id !== record.id) {
          // Another tab can start a newer task before this browser reconnects.
          // Only the saved task's result may finish this browser's tracking.
          const status = await api('status');
          const own = status.management?.recent?.find(row => row.source === 'mihomo' && row.id === record.id);
          if (!own) { notice('尚未查到本次维护任务的结果，正在继续核对；不会重复提交安装。'); continue; }
          data = {...data, operation: own};
        }
        maintenanceData = data;
        const state = maintenanceState(data);
        if (state.busy) { notice('维护任务正在后台执行，重启期间会自动重新连接并继续查询。'); continue; }
        if (!['complete','failed','interrupted'].includes(data.operation?.status)) continue;
        if (record.action !== 'check') editor?.invalidate();
        if (!state.failed && record.action !== 'check') await refreshRuntime();
        if (pendingCore()?.id === record.id) sessionStorage.removeItem('lovestgateway-core-job');
        notice(state.failed ? state.detail : '核心维护已完成。', state.failed ? 'error' : 'success');
        return;
      } catch (error) {
        if (stopped) return;
        notice(error.status === 401 ? message('LOGIN_REQUIRED') : '网关正在重启或暂时断连，正在重新连接并查询维护结果；请勿重复安装。', error.status === 401 ? 'error' : '');
        if (error.status === 401) return;
      }
    }
    if (!stopped) {
      notice('尚未确认维护结果，任务号已保留。可继续查询、刷新或重新登录；不会重复提交安装。');
      $('notice').append(el('button', {type:'button', class:'btn', text:'继续查询维护结果', onclick:() => followCore(record)}));
    }
  }
  async function followCore(operation, action = operation?.action) {
    const record = {id: operation?.id, action};
    if (!/^mihomo_[0-9]+$/.test(record.id || '')) throw Error('维护任务号未确认，请刷新页面核对后台状态后再操作。');
    if (corePolling) return corePolling;
    sessionStorage.setItem('lovestgateway-core-job', JSON.stringify(record));
    running = true; updateDirty();
    corePolling = pollCore(record).finally(() => { corePolling = null; syncRunning(); });
    return corePolling;
  }
  function pendingGateway() {
    try { const value = JSON.parse(sessionStorage.getItem('lovestgateway-release-job') || 'null'); return /^[0-9a-f]{32}$/.test(value?.id || '') ? value : null; } catch { return null; }
  }
  function gatewayUpdateCard() {
    const box = card('LovestGateWay 更新', '检查本项目 GitHub 正式版或上传本地发行包升级；保留配置、密码、订阅、节点和启动设置。', 'GW', [
      el('div', {id:'gateway-release-state', role:'status', 'aria-live':'polite'}),
      el('div', {class:'button-row'}, [
        el('button', {id:'gateway-release-check', type:'button', class:'button secondary', text:'检查网关更新', onclick:()=>gatewayAction('check')}),
        el('button', {id:'gateway-release-install', type:'button', class:'button primary', text:'升级 LovestGateWay', disabled:true, onclick:()=>gatewayAction('update')}),
        el('button', {id:'gateway-release-query', type:'button', class:'button secondary', text:'查询更新结果', onclick:()=>resumeGateway()}),
      ]),
      localGatewayForm(),
    ]);
    return box;
  }
  function localGatewayForm() {
    const file = el('input', {id: 'gateway-local-file', type: 'file', accept: '.tar.gz,.tgz,application/gzip', required: true});
    const sha = el('input', {id: 'gateway-local-sha', type: 'text', placeholder: '64 位官方 SHA256（支持直接粘贴 .sha256 行）', required: true, autocomplete: 'off', spellcheck: false});
    const shaFile = el('input', {type: 'file', accept: '.sha256,.txt,text/plain', hidden: true});
    const progress = el('p', {id: 'gateway-upload-progress', class: 'subtext', role: 'status', text: ''});
    const extractSha = raw => { const m = String(raw || '').trim().match(/\b([0-9a-fA-F]{64})\b/); return m ? m[1].toLowerCase() : String(raw || '').trim().toLowerCase(); };
    shaFile.onchange = async () => {
      const picked = shaFile.files[0];
      if (picked) sha.value = extractSha(await picked.text());
      shaFile.value = '';
    };
    const pickSha = el('button', {type: 'button', class: 'button secondary', text: '读取 .sha256', onclick: () => shaFile.click()});
    const form = el('form', {class: 'core-local-form', 'data-search-atomic': ''}, [
      el('p', {class: 'subtext', text: '遇到 GitHub 限流或无法在线检查/下载时，可手动下载官方 lovestgateway-<版本>-debian-amd64.tar.gz 及对应 64 位 SHA256 在此上传升级。上传后校验外层与包内文件摘要，升级前自动备份，验收失败自动回退。'}),
      el('a', {href: 'https://github.com/Lovest20018/LovestGateWay/releases', target: '_blank', rel: 'noopener noreferrer', text: '打开 LovestGateWay 官方发布页 ↗'}),
      el('div', {class: 'field-grid'}, [
        el('div', {class: 'field'}, [el('label', {htmlFor: file.id, text: '官方发行包（.tar.gz）'}), file]),
        el('div', {class: 'field'}, [el('label', {htmlFor: sha.id, text: '官方 SHA256'}), el('div', {class: 'proxy-password-control'}, [sha, pickSha, shaFile])]),
      ]),
      el('p', {class: 'subtext', text: '最大 256 MiB。升级会短暂重启网关与管理服务，不支持降级安装。'}),
      el('button', {class: 'button primary', type: 'submit', text: '上传并升级 LovestGateWay'}), progress,
    ]);
    form.onsubmit = async event => {
      event.preventDefault();
      if (!coreAvailable() || pendingGateway()) return;
      const archive = file.files[0], checksum = extractSha(sha.value);
      if (!archive || !archive.size || archive.size > 256 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(checksum)) {
        notice('请选择不超过 256 MiB 的官方 .tar.gz 发行包，并填写有效的 64 位 SHA256。', 'error');
        return;
      }
      if (!await options.confirmAction(`上传并升级本地发行包 ${archive.name}？\n将先校验完整摘要与包内清单，再备份并重启网关；验收失败会自动恢复原版本。`, {title: '确认本地上传升级', accept: '确认上传并升级'})) return;
      if (stopped || !coreAvailable() || pendingGateway()) return;
      const finish = beginTaskAction();
      const id = identifier(); let committed = false, committing = false;
      const send = body => api('gateway-update/update', body);
      try {
        progress.textContent = '正在初始化上传会话…';
        const upload = await send({operation: 'begin', id, sha256: checksum, size: archive.size});
        let offset = upload.received;
        while (offset < archive.size && !stopped) {
          const bytes = new Uint8Array(await archive.slice(offset, offset + upload.chunk_bytes).arrayBuffer());
          let binary = ''; for (let n = 0; n < bytes.length; n += 32768) binary += String.fromCharCode(...bytes.subarray(n, n + 32768));
          const result = await send({operation: 'chunk', id, offset, data: btoa(binary)});
          if (result.received <= offset || result.received > archive.size) throw Error('上传进度异常，请重新选择文件上传。');
          offset = result.received;
          progress.textContent = `已上传 ${Math.round(offset / archive.size * 100)}%`;
        }
        if (stopped) return;
        progress.textContent = '上传完成，正在校验 SHA256 并提交后台升级…';
        committing = true;
        sessionStorage.setItem('lovestgateway-release-job', JSON.stringify({id}));
        await send({operation: 'commit', id}); committed = true;
        file.value = ''; sha.value = '';
        progress.textContent = '后台正在校验并升级。刷新页面不会中断任务，可在此查看结果。';
        await followGateway(id);
        progress.textContent = pendingGateway() ? '升级结果尚未确认，已保留任务号继续核对。' : '后台任务已返回结果，请查看上方更新状态。';
      } catch (error) {
        if (error.status && error.status < 500) {
          committing = false;
          if (pendingGateway()?.id === id && !committed) sessionStorage.removeItem('lovestgateway-release-job');
        }
        progress.textContent = '上传或升级未完成，请查看上方提示。';
        if (!stopped) notice(committing && (!error.status || error.status >= 500) ? '提交响应中断，升级可能已在后台启动。请点击“查询更新结果”核对，勿重复提交。' : error.message, 'error');
      } finally {
        if (!committed && !committing && !stopped) { try { await send({operation: 'cancel', id}); } catch {} }
        finish();
      }
    };
    return el('details', {class: 'core-local', 'data-search-unit': ''}, [el('summary', {text: '本地文件更新（手动）'}), form]);
  }
  function paintGateway() {
    const host = $('gateway-release-state'); if (!host) return;
    const data = gatewayUpdate, op = data?.operation;
    const lines = [el('p', {class:'subtext', text:'当前版本：' + (data?.installed?.version || '读取中…')})];
    if (data?.candidate) {
      const candidate = data.candidate;
      lines.push(el('p', {text:`最新正式版：v${candidate.version} · ${data.available ? '可升级（检查结果保留 30 分钟）' : '无需升级或检查已过期'}`}));
      if (/^https:\/\/github\.com\/Lovest20018\/LovestGateWay\/releases\/tag\/v[0-9]+\.[0-9]+\.[0-9]+$/.test(candidate.release_url || ''))
        lines.push(el('a', {href:candidate.release_url, target:'_blank', rel:'noopener noreferrer', text:'查看此版本更新说明 ↗'}));
    }
    if (op) {
      const isUpgrade = op.action === 'update' || op.action === 'update-local';
      lines.push(el('p', {text: op.error ? message(op.error) : op.status === 'succeeded' ? (isUpgrade ? '升级成功；请刷新页面加载新版界面。' : data.available ? '发现新版本，请查看更新说明后确认升级。' : '检查完成；当前没有可升级的更新版本。') : `${phaseNames[op.stage] || '处理中'}，刷新页面不会重复提交。`}));
      if (op.backup) lines.push(el('p', {class:'subtext', text:'升级前备份：' + op.backup}));
      if (isUpgrade && op.status === 'succeeded') lines.push(el('button', {type:'button', class:'button secondary', text:'刷新新版页面', onclick:()=>location.reload()}));
    }
    host.replaceChildren(...lines);
    const busy = Boolean(pendingGateway()) || ['queued','running'].includes(op?.status);
    const check = $('gateway-release-check'), install = $('gateway-release-install');
    if (check) { check.disabled = busy || running; check.dataset.wasDisabled = busy ? '1' : '0'; }
    if (install) { install.disabled = busy || running || !data?.available; install.dataset.wasDisabled = busy || !data?.available ? '1' : '0'; }
  }
  async function followGateway(id) {
    if (gatewayPolling || !/^[0-9a-f]{32}$/.test(id)) return gatewayPolling;
    sessionStorage.setItem('lovestgateway-release-job', JSON.stringify({id}));
    running = true; updateDirty(); paintGateway();
    gatewayPolling = (async () => {
      for (let attempt = 0; attempt < 450 && !stopped; attempt++) {
        if (attempt) await pause(2000);
        try {
          gatewayUpdate = await api('gateway-update/jobs/' + id); paintGateway();
          const op = gatewayUpdate.operation;
          if (!op || ['queued','running'].includes(op.status)) continue;
          if (pendingGateway()?.id === id) sessionStorage.removeItem('lovestgateway-release-job');
          const isUpgrade = op.action === 'update' || op.action === 'update-local';
          notice(op.error ? message(op.error) : isUpgrade ? 'LovestGateWay 升级完成，请刷新页面。' : '网关版本检查完成。', op.error ? 'error' : 'success');
          if (isUpgrade && op.status === 'succeeded') await refreshRuntime();
          return;
        } catch (error) {
          if (stopped) return;
          if (error.status === 401) { notice(message('LOGIN_REQUIRED'), 'error'); return; }
          if (error.code === 'JOB_NOT_FOUND') {
            notice('未查到此任务，提交结果尚未确认；不会自动重试安装。请先核对后台状态。', 'error');
            $('notice').append(el('button', {type:'button',class:'btn',text:'核对后台状态',onclick:async()=>{
              try {
                gatewayUpdate = await api('gateway-update');
                if (stopped || pendingGateway()?.id !== id) return;
                sessionStorage.removeItem('lovestgateway-release-job');
                if (['queued','running'].includes(gatewayUpdate.operation?.status)) await followGateway(gatewayUpdate.operation.id);
                else { syncRunning(); notice('后台没有进行中的网关更新，可重新检查版本。'); }
              } catch (error) { notice(error.message, 'error'); }
            }}));
            return;
          }
          notice('网关更新期间暂时断连，正在重新连接并查询同一任务；请勿重复安装。');
        }
      }
      if (!stopped) notice('更新结果尚未确认，任务号已保留。请点击“查询更新结果”继续核对。');
    })().finally(() => { gatewayPolling = null; syncRunning(); });
    return gatewayPolling;
  }
  async function refreshGatewayStatus({silent = false} = {}) {
    const record = pendingGateway();
    if (record) return followGateway(record.id);
    if (gatewayPolling) return gatewayPolling;
    if (gatewayRefreshPromise) return gatewayRefreshPromise;
    gatewayRefreshPromise = api('gateway-update').then(async data => {
      if (stopped) return;
      gatewayInitialFetched = true;
      gatewayUpdate = data;
      paintGateway();
      if (['queued','running'].includes(gatewayUpdate.operation?.status) && !gatewayPolling) {
        await followGateway(gatewayUpdate.operation.id);
      }
    }).catch(error => {
      if (stopped) return;
      if (silent) { if ($('gateway-release-state')) $('gateway-release-state').textContent = error.message; }
      else notice(error.message, 'error');
    }).finally(() => { gatewayRefreshPromise = null; });
    return gatewayRefreshPromise;
  }
  async function resumeGateway() {
    return refreshGatewayStatus({silent: false});
  }
  async function gatewayAction(action) {
    if (!coreAvailable() || pendingGateway()) return;
    const candidate=gatewayUpdate?.available&&gatewayUpdate.candidate;
    if (action === 'update') {
      if(!candidate || !await options.confirmAction(`升级 LovestGateWay 至 v${candidate.version}？\n将先下载并校验发行包，再备份和重启网关。转发和管理页面会短暂断开；升级失败会恢复原版本。`,{title:'确认网关升级',accept:'确认升级'}))return;
      if(stopped||pendingGateway()||!coreAvailable()||gatewayUpdate?.candidate?.token!==candidate.token)return;
    }
    const id = identifier(), body = {id, ...(action === 'update' ? {candidate:candidate.token} : {})};
    // Retain identity before sending. A lost response is resolved by GET, never another POST.
    sessionStorage.setItem('lovestgateway-release-job', JSON.stringify({id}));
    const finish = beginTaskAction();
    try { await api('gateway-update/' + action, body); }
    catch (error) {
      if (error.status && error.status < 500) {
        sessionStorage.removeItem('lovestgateway-release-job'); notice(error.message, 'error'); return;
      }
    }
    finally { finish(); }
    await followGateway(id);
  }
  function coreAvailable() {
    if (dirty.size || running || editor?.hasChanges() || editor?.isBusy()) { notice('请先完成当前配置操作。', 'error'); return false; }
    return true;
  }
  async function coreAction(action) {
    if (!coreAvailable()) return;
    const finish = beginTaskAction();
    try {
      const operation = await api('core/' + action, {}, 'subscription');
      if ($('maintenance-state')) $('maintenance-state').textContent = '维护已提交，正在处理…';
      await followCore(operation, action);
    } catch (error) { if (!stopped) notice(error.status ? error.message : '提交响应暂时中断，维护可能已在后台启动。请刷新页面核对维护状态，勿重复安装。', 'error'); }
    finally { finish(); }
  }
  function localCoreForm() {
    const file = el('input', {id: 'core-local-file', type: 'file', accept: '.gz,application/gzip', required: true});
    const version = el('input', {id: 'core-local-version', type: 'text', placeholder: 'v1.19.33', required: true, pattern: 'v[0-9]+\\.[0-9]+\\.[0-9]+', autocomplete: 'off'});
    const sha = el('input', {id: 'core-local-sha', type: 'text', placeholder: '64 位官方 SHA256', required: true, pattern: '[0-9a-fA-F]{64}', autocomplete: 'off', spellcheck: false});
    const progress = el('p', {id: 'core-upload-progress', class: 'subtext', role: 'status', text: ''});
    const field = (label, input) => el('div', {class: 'field'}, [el('label', {htmlFor: input.id, text: label}), input]);
    const form = el('form', {class: 'core-local-form', 'data-search-atomic': ''}, [
      el('p', {class: 'subtext', text: '遇到 GitHub 限流或服务器无法下载时，可从官方 Releases 下载适用于 Linux amd64 和本机 CPU 等级的 Mihomo .gz；不确定时选 v1（旧名称 compatible）。复制对应官方 SHA256，上传安装无需在线查询版本。'}),
      el('a', {href: 'https://github.com/MetaCubeX/mihomo/releases', target: '_blank', rel: 'noopener noreferrer', text: '打开 Mihomo 官方发布页 ↗'}),
      el('div', {class: 'field-grid'}, [field('Mihomo 官方 .gz 文件', file), field('核心版本', version), field('官方 SHA256', sha)]),
      el('p', {class: 'subtext', text: '最大 64 MiB。上传完成后验证摘要、架构和版本；安装可能重启网关，启动验收失败会回退。'}),
      el('button', {class: 'button primary', type: 'submit', text: '上传并安装 Mihomo'}), progress,
    ]);
    file.onchange = () => { const match = file.files[0]?.name.match(/-(v[0-9]+\.[0-9]+\.[0-9]+)\.gz$/); if (match) version.value = match[1]; };
    form.onsubmit = async event => {
      event.preventDefault();
      if (!coreAvailable()) return;
      const archive = file.files[0], coreVersion = version.value.trim(), checksum = sha.value.trim().toLowerCase();
      if (!archive || !archive.name.endsWith('.gz') || !archive.size || archive.size > 64 * 1024 * 1024 || !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(coreVersion) || !/^[0-9a-f]{64}$/.test(checksum)) { notice('请选择不超过 64 MiB 的官方 .gz 文件，并填写有效版本和 SHA256。', 'error'); return; }
      const finish = beginTaskAction();
      const id = identifier(); let committed = false, committing = false;
      const send = body => api('core/update', body, 'subscription');
      try {
        const upload = await send({operation: 'begin', id, version: coreVersion, sha256: checksum, size: archive.size});
        let offset = upload.received;
        while (offset < archive.size && !stopped) {
          const bytes = new Uint8Array(await archive.slice(offset, offset + upload.chunk_bytes).arrayBuffer());
          let binary = ''; for (let n = 0; n < bytes.length; n += 32768) binary += String.fromCharCode(...bytes.subarray(n, n + 32768));
          const result = await send({operation: 'chunk', id, offset, data: btoa(binary)});
          if (result.received <= offset || result.received > archive.size) throw Error('上传进度异常，请重新选择文件上传。');
          offset = result.received;
          progress.textContent = `已上传 ${Math.round(offset / archive.size * 100)}%`;
        }
        if (stopped) return;
        progress.textContent = '上传完成，正在校验并提交后台安装…';
        committing = true;
        const operation = await send({operation: 'commit', id}); committed = true;
        progress.textContent = '后台正在安装。刷新页面不会中断安装，可在此查看结果。';
        await followCore(operation, 'install-local');
        progress.textContent = pendingCore() ? '安装结果尚未确认，已保留任务号继续核对。' : '后台任务已返回结果，请查看上方维护状态。';
      } catch (error) {
        if (error.status && error.status < 500) committing = false;
        progress.textContent = '上传或安装未完成，请查看上方提示。';
        if (!stopped) notice(committing && (!error.status || error.status >= 500) ? '提交响应中断，安装可能已在后台启动。请刷新页面检查维护状态后再重试。' : error.message, 'error');
      } finally {
        if (!committed && !committing && !stopped) { try { await send({operation: 'cancel', id}); } catch {} }
        finish();
      }
    };
    return el('details', {class: 'core-local', 'data-search-unit': ''}, [el('summary', {text: '本地文件更新（手动）'}), form]);
  }
  async function load(expectedRevision, details) {
    const request = ++modelRequest;
    $('reload').disabled = true;
    try {
      const value = await api('config');
      if (request !== modelRequest) {
        if (expectedRevision) throw Error('配置已变化，请重新读取后再保存。');
        return false;
      }
      if ((expectedRevision && value.revision !== expectedRevision) ||
          (model && otherSettingsChanged() && value.revision !== model.revision))
        throw Error('配置已变化，请刷新网关设置后重新编辑。');
      const previousRevision = model?.revision;
      model = value;
      if (previousRevision && previousRevision !== value.revision) maintenanceData = null;
      if (details !== undefined) sourceDetails = details;
      else if (value.source_details) sourceDetails = {...value.source_details, url:sourceDetails?.url};
      render();
      if (model.recovery_required) notice(message('RECOVERY_REQUIRED'), 'error');
      return true;
    } catch (error) {
      notice(error.status === 401 ? message('LOGIN_REQUIRED') : error.message, 'error');
      if (expectedRevision) throw error;
      return false;
    }
    finally { if (!stopped) $('reload').disabled = running; }
  }
  function previewSnapshot(){return JSON.stringify({dirty:[...dirty],source:sourceDraft,passwordConfirmation,proxyCredentials});}
  function openPreview(trigger){
    prepared.snapshot??=previewSnapshot();
    options.showDialog($('preview-dialog'),trigger);
  }
  const previewPanel=$('preview-dialog');
  previewPanel.addEventListener('close',()=>{if(!previewPanel.open)prepared=null;});
  $('preview').onclick = () => preview();
  $('cancel-preview').onclick = () => previewPanel.close();
  $('apply').onclick = async () => {
    if (!prepared || running) return;
    const action = prepared; prepared = null; previewPanel.close();
    if(action.snapshot!==previewSnapshot()){notice('编辑内容已变化，请重新预览后再确认应用。','error');return;}
    try { if (action.submit) await action.submit(); else await startJob(action.kind, action.body, action.address); }
    catch (error) { notice(error.message, 'error'); }
  };
  $('discard').onclick = () => { passwordConfirmation = ''; proxyCredentials = null; dirty.clear(); sessionReset = false; notice(''); render(); showToast('已放弃未保存修改。', {tone: 'info'}); };
  $('reload').onclick = async () => {
    if (dirty.size && !await options.confirmAction('刷新会放弃未保存的修改，继续吗？',{title:'刷新配置',accept:'放弃并刷新'})) return;
    if(stopped||running)return;
    passwordConfirmation = ''; proxyCredentials = null; dirty.clear(); sessionReset = false; notice(''); await load();
  };
  function destroy() {
    editor?.destroy();
    editor = null;
    stopped = true;
    lifetime.abort();
    for (const id of timers) clearTimeout(id);
    timers.clear();
    if(previewPanel.open)previewPanel.close();
    window.dispatchEvent(new CustomEvent('ppgw-dirty-change', {detail: {page: 'settings', dirty: false}}));
    window.dispatchEvent(new CustomEvent('ppgw-dirty-change', {detail: {page: 'subscriptions', dirty: false}}));
  }

  async function resumeAfterLogin() {
    if (stopped) return;
    const wasAuthPaused = authPaused; authPaused = false;
    if (wasAuthPaused) notice('已重新登录，任务与未保存的修改仍保留。');
    try {
      if (!model && !await load()) return;
      const record = pending();
      if (record) {
        if (record.address && new URL(record.address).origin !== location.origin) showReconnect(record.address);
        else await followJob(record);
      } else if (pendingCore()) await followCore(pendingCore());
      else if (pendingGateway()) await followGateway(pendingGateway().id);
      if (!stopped && !authPaused) { pollManagement(); await editor?.resumeAfterLogin(); }
    } catch (error) { if (!stopped) notice(error.message, 'error'); }
    finally { if (!stopped) syncRunning(); }
  }

  function allowNavigation(url, type) {
    const sameView = url && url.origin === location.origin && url.pathname === '/ui/' && /^#\/(settings|subscriptions)(?:$|[?])/.test(url.hash);
    if (sameView) {
      if (running || editor?.isBusy()) { notice('正在应用并验证，请等待任务完成后切换。'); return false; }
      return true;
    }
    if (running) { notice('正在应用并验证，请等待任务完成后再离开。'); return false; }
    if (editor?.isBusy()) { notice('正在保存并应用，请等待任务完成后再离开。'); return false; }
    if (!dirty.size && !sourceDraft?.changed && !editor?.hasChanges()) return true;
    if (type === 'leave') return false;
    return options.confirmAction('离开会放弃未保存的修改，继续吗？',{title:'离开当前页面',accept:'确认离开'});
  }
  const incoming = new URL(location.href);
  if (/^[0-9a-f]{32}$/.test(incoming.searchParams.get('job') || '')) {
    sessionStorage.setItem('lovestgateway-job', JSON.stringify({id: incoming.searchParams.get('job'), address: null, kind: 'config'}));
    incoming.searchParams.delete('job'); history.replaceState(history.state, '', incoming.href);
  }
  $('reset-policy').onclick = resetPolicy;
  running = hasPendingTask();
  render();
  later(pollManagement, 5000);
  load().then(async () => {
    if (stopped) return;
    await refreshRuntime();
    if (stopped) return;
    const record = pending();
    if (record) { running = true; updateDirty(); if (record.address && new URL(record.address).origin !== location.origin) { showReconnect(record.address); running = false; updateDirty(); } else followJob(record); }
    else if (pendingCore()) followCore(pendingCore());
    else if (pendingGateway() || !gatewayInitialFetched) resumeGateway();
  });
  return {destroy, refresh: render, refreshStatus, focusPassword, resumeAfterLogin, allowNavigation};
}
