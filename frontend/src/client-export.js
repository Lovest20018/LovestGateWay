import {message as errorText} from './gateway-copy.js';
import {confirmAction} from './dialog.js';
import {NO_RESOLVE_TYPES} from './editor-rules.js';
import {
  BUILTIN_CLIENT_TARGETS,
  CLIENT_RULE_TYPES,
  DEFAULT_EXCLUDE_REGEX,
  ICON_PRESETS,
  MRS_CATALOG,
  POLICY_PRESETS,
  REGION_PRESETS,
  addCustomRule,
  addCustomRuleSet,
  addFakeIpFilters,
  addPolicyGroup,
  addRegionGroup,
  applyModeAndIcons,
  batchAddCustomRules,
  buildBettboxTsOverride,
  classifyGroups,
  computeBypassCidrs,
  countRulesTargeting,
  deleteGroup,
  deleteRuleAt,
  enableCatalogRuleSet,
  followsSources,
  getClientRuleTarget,
  setSourceEnabled,
  inferPresetOptions,
  mergeRecommendedFakeIpFilters,
  mergeSources,
  moveRuleInPartition,
  moveSource,
  moveVisibleGroup,
  normalizeNetworks,
  normalizeGroupProbeFields,
  parseTemplate,
  partitionRules,
  removeFakeIpFilter,
  renameGroup,
  setMatchTarget,
  splitCsv,
  syncRegionGroup,
  updateRuleTargetAt,
  validateExportConfig,
  visibleGroupNames,
} from './client-export-model.js';

export {parseTemplate, inferPresetOptions, computeBypassCidrs, buildBettboxTsOverride};

const MODE_LABELS = {
  select: '手动选择',
  fallback: '故障转移',
  'url-test': '自动测速',
};

function makeEl(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children);
  return node;
}

function makeButton(text, onclick, attrs = {}) {
  return makeEl('button', {
    type: 'button',
    class: 'btn',
    text,
    ...attrs,
    onclick: event => {
      if (event.currentTarget.closest('summary')) event.preventDefault();
      onclick(event);
    },
  });
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function templatePart(config) {
  return {
    dns: config.dns,
    proxy_groups: config.proxy_groups,
    rule_providers: config.rule_providers,
    rules: config.rules,
  };
}

function targetOptions(config, {includeReject = true, exclude = ''} = {}) {
  const groups = visibleGroupNames(config).filter(name => name !== exclude);
  const builtins = includeReject ? ['DIRECT', 'REJECT'] : ['DIRECT'];
  return [...builtins, ...groups];
}

function fillSelectOptions(select, options, current) {
  select.replaceChildren();
  const list = [...options];
  if (current && !list.includes(current)) list.unshift(current);
  for (const value of list) {
    const label = value === 'DIRECT' ? 'DIRECT（直连）' : value === 'REJECT' ? 'REJECT（拦截）' : value;
    select.append(makeEl('option', {value, text: label}));
  }
  select.value = current || list[0] || 'DIRECT';
}

function iconThumb(url) {
  if (!url) return makeEl('span', {class: 'export-icon-placeholder', 'aria-hidden': 'true', text: '●'});
  const img = makeEl('img', {class: 'export-icon-img', src: url, alt: '', loading: 'lazy', width: 18, height: 18});
  img.onerror = () => { img.replaceWith(makeEl('span', {class: 'export-icon-placeholder', 'aria-hidden': 'true', text: '●'})); };
  return img;
}

export function clientExportCard({request, currentSources = () => [], onDirtyChange = () => {}, notify = () => {}}) {
  const el = makeEl;
  function button(label, handler, attrs) {
    return makeButton(label, async event => {
      const trigger = event.currentTarget;
      const identity = trigger.getAttribute('aria-label') || trigger.textContent;
      const section = trigger.closest('details');
      await handler(event);
      if (trigger.isConnected || !section?.isConnected || document.activeElement !== document.body) return;
      const replacement = [...section.querySelectorAll('button:enabled')].find(b =>
        (b.getAttribute('aria-label') || b.textContent) === identity);
      (replacement || section.querySelector('summary'))?.focus({preventScroll:true});
    }, attrs);
  }
  const card = el('section', {class: 'card glass client-export', 'aria-label': '客户端订阅管理'});
  const message = el('p', {class: 'export-msg', role: 'status'});
  const statusBar = el('div', {class: 'export-status-bar'});
  const dirtyBadge = el('span', {class: 'badge export-dirty-badge', hidden: true, text: '有未保存修改'});
  const content = el('fieldset', {hidden: true});

  const input = (type, attrs = {}) => el('input', {class: type === 'checkbox' ? (attrs.role === 'switch' ? 'ui-switch' : '') : 'input', type, ...attrs});
  const field = (text, control) => el('label', {class: 'editor-field'}, [el('span', {text}), control]);

  const enabled = input('checkbox', {role: 'switch', disabled:true});
  const enabledLabel = el('label', {class: 'editor-field editor-check'}, [el('span', {text: '启用订阅下发'}), enabled]);
  const profile = input('text', {maxlength: 100, placeholder: 'Bettbox.yaml'});
  const interval = input('number', {min: 1, max: 168});
  const ruleProxy = input('text', {placeholder: '留空直连下载，如 节点选择 或 DIRECT'});
  const rulePrefix = input('url', {placeholder: '留空使用原规则链接，如 https://gh-proxy.example/'});

  const regionMode = el('select', {class: 'input', 'aria-label': '地区组模式'}, [
    el('option', {value: 'fallback', text: '故障转移（fallback，优先主力订阅）'}),
    el('option', {value: 'url-test', text: '自动测速（url-test，全订阅延迟优选）'}),
    el('option', {value: 'select', text: '手动选择（select，手动切换订阅）'}),
  ]);
  const subMode = el('select', {class: 'input', 'aria-label': '单订阅子组模式'}, [
    el('option', {value: 'url-test', text: '自动测速（url-test · 适配 Bettbox 智能接管）'}),
    el('option', {value: 'fallback', text: '故障转移（fallback，按节点顺序兜底）'}),
    el('option', {value: 'select', text: '手动选择（select，手动选节点）'}),
  ]);
  const probeInterval = input('number', {min: 30, max: 86400, value: 300});
  const probeTolerance = input('number', {min: 0, max: 5000, value: 50});
  const includeIcons = input('checkbox', {role: 'switch'});
  includeIcons.checked = true;
  const includeIconsLabel = el('label', {class: 'editor-field editor-check'}, [
    el('span', {text: '策略组彩色图标（Mihomo / Bettbox icon）'}),
    includeIcons,
  ]);

  const area = el('textarea', {class: 'input', rows: 14, spellcheck: 'false', 'aria-label': '客户端模板 JSON'});
  const valid = el('span', {class: 'export-valid', 'aria-live': 'polite'});
  const link = input('password', {
    id: 'client-subscription-link', readonly: true,
    autocomplete: 'off',
    'aria-label': '只读订阅链接',
    placeholder: '开启“启用订阅下发”并点击“保存并重建”后生成',
  });

  // Dynamic section hosts
  const sourcesHost = el('div', {class: 'export-sources'});
  const groupsCountBadge = el('span', {class: 'badge'});
  const regionGroupsHost = el('div', {class: 'export-group-list'});
  const policyGroupsHost = el('div', {class: 'export-group-list'});
  const rulesCountBadge = el('span', {class: 'badge'});
  const customRulesHost = el('div', {class: 'export-rules-wrap'});
  const mrsRulesHost = el('div', {class: 'export-mrs-wrap'});
  const matchRuleHost = el('div', {class: 'export-match-row'});
  const dnsCountBadge = el('span', {class: 'badge'});
  const dnsHost = el('div', {class: 'export-dns-wrap'});

  let state = null;
  let savedSnapshot = '';
  let availableSourceNames = [];
  let editingGroup = '';
  let expandedSourceRegex = new Set();
  let ruleFilter = 'all';
  let customMrsOpen = false;
  let busy = false;
  let loaded = false;
  let rawJsonInvalid = false;

  let draftRule = {};
  let draftSet = {};
  const pendingFields = new Map();
  let published = false;
  let changed = false;
  let modePending = false;
  const hasChanges = () => changed || rawJsonInvalid || modePending || pendingFields.size > 0;
  const draftNote = el('span', {class:'export-draft-note', role:'status'});
  const retry = button('重试加载', () => run(), {hidden:true});
  const reload = button('重新读取', async event => {
    if (hasChanges() && !await confirmAction('将放弃本页所有未保存修改并读取网关配置。', {
      title:'放弃修改', accept:'放弃并读取', trigger:event.currentTarget,
    })) return;
    run();
  });
  const rebuild = button('重建已保存版本', () => run('build'), {disabled:true});
  const save = button('保存并重建', () => run('save'), {class: 'btn btn-brand'});
  function maskLink(masked) {
    link.type = masked ? 'password' : 'text';
    show.textContent = masked ? '显示' : '隐藏';
    show.setAttribute('aria-pressed', String(!masked));
  }
  const show = button('显示', () => maskLink(link.type === 'text'), {'aria-controls':link.id, 'aria-pressed':'false'});
  async function copyText(target, success) {
    if (!target.value) return;
    try { await navigator.clipboard.writeText(target.value); showMessage(success); }
    catch {
      const helper = el('textarea', {class:'clipboard-helper', readonly:true});
      const focus = document.activeElement;
      helper.value = target.value;
      document.body.append(helper);
      try {
        helper.select();
        if (!document.execCommand('copy')) throw Error();
        showMessage(success);
      } catch { showMessage('复制失败，请先显示链接再手动复制。', true); }
      finally { helper.remove(); focus?.focus({preventScroll:true}); }
    }
  }
  const copy = button('复制链接', () => copyText(link, '只读链接已复制。'));
  const rotate = button('轮换 Token', async () => {
    if (await confirmAction('旧链接将立即失效，已连接的客户端需要换用新链接。', {title: '轮换只读 Token', accept: '确认轮换', trigger: rotate}))
      run('rotate-token');
  });

  function showMessage(text, failed = false) {
    message.textContent = text;
    if (text && text !== '正在处理…' && card.isConnected) notify(text, failed);
    message.dataset.error = failed ? 'true' : 'false';
  }

  function currentPresetOptions() {
    const intVal = Math.max(30, Math.min(86400, Math.round(Number(probeInterval.value) || 300)));
    const tolVal = Math.max(0, Math.min(5000, Math.round(Number(probeTolerance.value) || 0)));
    probeInterval.value = intVal;
    probeTolerance.value = tolVal;
    return {
      region_mode: regionMode.value,
      sub_mode: subMode.value,
      interval: intVal,
      tolerance: tolVal,
      include_icons: includeIcons.checked,
    };
  }

  function syncModeControls(config) {
    const opts = inferPresetOptions(config);
    regionMode.value = opts.region_mode;
    subMode.value = opts.sub_mode;
    probeInterval.value = opts.interval;
    probeTolerance.value = opts.tolerance;
    includeIcons.checked = opts.include_icons;
  }

  let reportedDirty = false;
  function syncActions() {
    const dirty = hasChanges();
    undoMode.hidden = !modePending;
    enabled.disabled = busy || !loaded || rawJsonInvalid;
    retry.disabled = busy;
    dirtyBadge.hidden = !dirty;
    reload.textContent = dirty ? '放弃修改并读取' : '重新读取';
    rebuild.disabled = dirty || !published;
    draftNote.textContent = modePending ? '批量设置待应用' : pendingFields.size ? '有尚未添加或确认的输入' :
      dirty ? '修改待保存' : published ? '可重建已保存版本' : '下发未启用';
    if (reportedDirty !== dirty) { reportedDirty = dirty; onDirtyChange(); }
  }

  function refreshValidationAndDirty({syncJson = true} = {}) {
    if (!state) return;
    if (syncJson && !rawJsonInvalid) {
      area.value = JSON.stringify(templatePart(state), null, 2);
      rawJsonInvalid = false;
    }
    if (rawJsonInvalid) {
      save.disabled = true;
      syncActions();
      return;
    }
    const issues = validateExportConfig(state);
    if (issues.length) {
      valid.textContent = issues[0] + (issues.length > 1 ? `（共 ${issues.length} 项待修正）` : '');
      valid.dataset.invalid = 'true';
      save.disabled = true;
    } else {
      const targets = new Set([...state.rules.map(getClientRuleTarget), state.rule_provider_proxy]);
      const optional = state.proxy_groups.filter(g => g.optional && targets.has(g.name));
      valid.textContent = optional.length ? '请确认目标有节点：' + optional.map(g => g.name).join('、') : '配置预检通过';
      valid.dataset.invalid = 'false';
      save.disabled = false;
    }
    changed = savedSnapshot !== JSON.stringify(state);
    syncActions();
  }

  function commitVisualChange({rerender = true} = {}) {
    ruleProxy.value = state.rule_provider_proxy;
    refreshValidationAndDirty({syncJson: true});
    if (rerender) renderVisualSections();
  }

  // Bind top-level metadata controls directly to state
  enabled.onchange = () => { if (!state) return; state.enabled = enabled.checked; refreshValidationAndDirty({syncJson: false}); };
  profile.oninput = () => { if (!state) return; state.profile_name = profile.value.trim(); refreshValidationAndDirty({syncJson: false}); };
  interval.oninput = () => { if (!state) return; state.update_interval_hours = Number(interval.value); refreshValidationAndDirty({syncJson: false}); };
  ruleProxy.oninput = () => { if (!state) return; state.rule_provider_proxy = ruleProxy.value.trim(); refreshValidationAndDirty({syncJson: false}); };
  rulePrefix.oninput = () => { if (!state) return; state.rule_provider_url_prefix = rulePrefix.value.trim(); refreshValidationAndDirty({syncJson: false}); };

  function lockVisualEditors(locked) {
    for (const panel of [deliveryPanel, groupsPanel, rulesPanel, dnsPanel]) panel.inert = locked;
    resetPresetBtn.disabled = locked;
    syncActions();
  }

  area.oninput = () => {
    const previous = state;
    try {
      const parsed = parseTemplate(area.value);
      rawJsonInvalid = false;
      if (state) {
        state = {...state};
        state.dns = parsed.dns;
        state.proxy_groups = parsed.proxy_groups;
        for (const key of pendingFields.keys()) {
          if (key.startsWith('rename:') && !state.proxy_groups.some(g => g.name === key.slice(7))) pendingFields.delete(key);
        }
        state.rule_providers = parsed.rule_providers;
        state.rules = parsed.rules;
        if (!modePending) syncModeControls(state);
        renderVisualSections();
      }
      refreshValidationAndDirty({syncJson: false});
      lockVisualEditors(false);
    } catch (error) {
      state = previous;
      rawJsonInvalid = true;
      lockVisualEditors(true);
      valid.textContent = error instanceof SyntaxError ? 'JSON 格式错误，请检查引号、逗号和括号。' : error.message;
      valid.dataset.invalid = 'true';
      save.disabled = true;
    }
  };

  function buildIconPicker(currentUrl, onSelect) {
    const wrap = el('div', {class: 'export-icon-picker'});
    const urlInput = input('url', {'aria-label':'图标地址', value: currentUrl || '', placeholder: '留空不显示图标，或点击下方常用图标'});
    urlInput.onchange = () => onSelect(urlInput.value.trim());
    const topRow = el('div', {class: 'export-icon-input-row'}, [
      iconThumb(currentUrl),
      urlInput,
      button('清除', () => { urlInput.value = ''; onSelect(''); }, {class: 'btn btn-ghost btn-sm'}),
    ]);
    const palette = el('details', {class: 'export-icon-palette'}, [
      el('summary', {text: '从常用图标选择'}),
      el('div', {class: 'export-icon-grid'}, ICON_PRESETS.map(item => {
        const active = item.url === currentUrl;
        return el('button', {
          type: 'button',
          class: 'export-icon-choice' + (active ? ' is-active' : ''),
          title: item.label,
          onclick: () => { urlInput.value = item.url; onSelect(item.url); },
        }, [iconThumb(item.url), el('span', {text: item.label})]);
      })),
    ]);
    wrap.append(topRow, palette);
    return wrap;
  }

  // New items are not part of the saved template until explicitly added.
  function trackInput(control, key, label) {
    control.setAttribute('aria-label', label);
    control.dataset.draft = key;
    const initial = control.value;
    if (pendingFields.has(key)) control.value = pendingFields.get(key);
    control.addEventListener('input', () => {
      if (control.value === initial) pendingFields.delete(key);
      else pendingFields.set(key, control.value);
      syncActions();
    });
  }

  function renderSources() {
    sourcesHost.replaceChildren();
    const list = state.sources || [];
    if (!list.length) {
      sourcesHost.hidden = true;
      return;
    }
    sourcesHost.hidden = false;
    sourcesHost.append(el('div', {class: 'export-row export-row-head'}, [
      el('span', {text: '参与下发的订阅源（顺序即故障转移优先级）'}),
      el('span', {text: '节点前缀'}),
      el('span', {text: '最少节点'}),
      el('span', {text: '优先级 / 过滤'}),
    ]));
    list.forEach((row, index) => {
      const active = input('checkbox', {'aria-label': '使用 ' + row.name});
      active.checked = row.enabled !== false;
      active.onchange = () => { setSourceEnabled(state, row, active.checked); commitVisualChange(); };
      const prefix = input('text', {value: row.prefix ?? ''});
      prefix.oninput = () => { row.prefix = prefix.value; commitVisualChange({rerender: false}); };
      const min = input('number', {min: 1, value: row.min_nodes ?? 1});
      min.oninput = () => { row.min_nodes = Number(min.value); commitVisualChange({rerender: false}); };
      const showRegex = expandedSourceRegex.has(row.name);
      const regexBtn = button(showRegex ? '收起过滤' : '排除正则', () => {
        if (expandedSourceRegex.has(row.name)) expandedSourceRegex.delete(row.name);
        else expandedSourceRegex.add(row.name);
        renderSources(); annotateActions();
      }, {class: 'btn btn-ghost btn-sm'});
      const tools = el('div', {class: 'export-mini-tools'}, [
        button('↑', () => { if (moveSource(state, index, -1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: index === 0, title: '提高优先级'}),
        button('↓', () => { if (moveSource(state, index, 1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: index === list.length - 1, title: '降低优先级'}),
        regexBtn,
      ]);
      const rowEl = el('div', {class: 'export-row'}, [
        el('label', {}, [active, document.createTextNode(row.name)]),
        field('前缀', prefix),
        field('最少节点', min),
        tools,
      ]);
      sourcesHost.append(rowEl);
      if (showRegex) {
        const rxInput = input('text', {value: row.exclude_regex ?? DEFAULT_EXCLUDE_REGEX, placeholder: '留空不过滤节点'});
        rxInput.oninput = () => { row.exclude_regex = rxInput.value; commitVisualChange({rerender: false}); };
        sourcesHost.append(el('div', {class: 'export-source-regex'}, [
          field(`${row.name} 节点排除正则`, rxInput),
        ]));
      }
    });
  }

  function renderRegionEditor(entry) {
    const {group, splitBySource, children} = entry;
    const isAllNodes = Boolean(group.source_filter?.sort_regions);
    const editorBox = el('div', {class: 'export-group-editor'});
    const nameInput = input('text', {value: group.name, placeholder: '地区组名称'});
    trackInput(nameInput, 'rename:' + group.name, '组名称');
    const renameBtn = button('应用改名', () => {
      const res = renameGroup(state, group.name, nameInput.value);
      if (!res.ok) { showMessage(res.error, true); return; }
      pendingFields.delete(nameInput.dataset.draft);
      editingGroup = nameInput.value.trim();
      showMessage(`已重命名为「${editingGroup}」并同步所有引用。`);
      commitVisualChange();
    }, {class: 'btn btn-sm'});
    const modeSelect = el('select', {class: 'input'}, [
      el('option', {value: 'fallback', text: '故障转移 (fallback)'}),
      el('option', {value: 'url-test', text: '自动测速 (url-test)'}),
      el('option', {value: 'select', text: '手动选择 (select)'}),
    ]);
    modeSelect.value = group.type;
    const intInput = input('number', {min: 30, max: 86400, value: group.interval ?? 300});
    const tolInput = input('number', {min: 0, max: 5000, value: group.tolerance ?? 50});
    const splitSwitch = input('checkbox', {role: 'switch'});
    splitSwitch.checked = splitBySource;
    const subModeSelect = el('select', {class: 'input'}, [
      el('option', {value: 'url-test', text: '自动测速 (url-test)'}),
      el('option', {value: 'fallback', text: '故障转移 (fallback)'}),
      el('option', {value: 'select', text: '手动选择 (select)'}),
    ]);
    subModeSelect.value = children[0]?.type || subMode.value || 'url-test';
    const subIntInput = input('number', {min: 30, max: 86400, value: children[0]?.interval ?? Number(probeInterval.value) ?? 300});
    const subTolInput = input('number', {min: 0, max: 5000, value: children[0]?.tolerance ?? Number(probeTolerance.value) ?? 50});

    const sampleFilter = splitBySource ? (children[0]?.source_filter || {}) : (group.source_filter || {});
    const includeInput = input('text', {value: sampleFilter.include_regex || '', placeholder: '如 (?i)香港|HK'});
    const excludeInput = input('text', {value: sampleFilter.exclude_regex || '', placeholder: '可选，排除关键词正则'});

    const selectedSources = new Set(
      splitBySource
        ? children.flatMap(c => c.source_filter?.sources || [])
        : (group.source_filter?.sources || [])
    );
    const allSrcNames = (state.sources || []).map(s => s.name);
    const disabledNames = new Set(state.sources.filter(s => s.enabled === false).map(s => s.name));
    const follow = input('checkbox');
    follow.checked = splitBySource ? followsSources(state, entry) : !selectedSources.size;
    follow.onchange = () => {
      if (follow.checked) selectedSources.clear();
      else if (!selectedSources.size) allSrcNames.forEach(n => selectedSources.add(n));
      applyRegionEdits({rerender: true});
    };
    const sourceChips = el('div', {class: 'export-chip-bar'});
    for (const srcName of allSrcNames) {
      const checked = follow.checked || selectedSources.has(srcName);
      const sourceLabel = disabledNames.has(srcName) ? srcName + '（未启用）' : srcName;
      const cb = el('input', {type: 'checkbox', checked});
      cb.onchange = () => {
        if (follow.checked) allSrcNames.forEach(n => selectedSources.add(n));
        follow.checked = false;
        if (cb.checked) selectedSources.add(srcName);
        else selectedSources.delete(srcName);
        if (!selectedSources.size) { cb.checked = true; selectedSources.add(srcName); }
        applyRegionEdits({rerender: true});
      };
      sourceChips.append(el('label', {class: 'export-chip-check'}, [cb, el('span', {text: sourceLabel})]));
    }

    const currentIcon = group.icon || '';
    const applyRegionEdits = ({rerender = false} = {}) => {
      const chosen = follow.checked ? [] : [...selectedSources];
      syncRegionGroup(state, group.name, {
        type: modeSelect.value,
        icon: currentIcon,
        splitBySource: !isAllNodes && splitSwitch.checked,
        sources: chosen,
        includeRegex: includeInput.value.trim(),
        excludeRegex: excludeInput.value.trim(),
        sortRegions: isAllNodes || Boolean(group.source_filter?.sort_regions),
        interval: Math.max(30, Number(intInput.value) || 300),
        tolerance: Math.max(0, Number(tolInput.value) || 0),
        subMode: subModeSelect.value,
        subInterval: Math.max(30, Number(subIntInput.value) || 300),
        subTolerance: Math.max(0, Number(subTolInput.value) || 0),
      });
      commitVisualChange({rerender});
    };

    modeSelect.onchange = () => {
      group.type = modeSelect.value;
      normalizeGroupProbeFields(group);
      commitVisualChange();
    };
    intInput.onchange = () => { group.interval = Math.max(30, Number(intInput.value) || 300); commitVisualChange({rerender:false}); };
    tolInput.onchange = () => { group.tolerance = Math.max(0, Number(tolInput.value) || 0); commitVisualChange({rerender:false}); };
    splitSwitch.onchange = () => applyRegionEdits({rerender: true});
    subModeSelect.onchange = () => {
      for (const child of children) {
        child.type = subModeSelect.value;
        normalizeGroupProbeFields(child, {isSub:true});
      }
      commitVisualChange();
    };
    subIntInput.onchange = () => {
      for (const child of children) if (child.type !== 'select') child.interval = Math.max(30, Number(subIntInput.value) || 300);
      commitVisualChange({rerender:false});
    };
    subTolInput.onchange = () => {
      for (const child of children) if (child.type === 'url-test') child.tolerance = Math.max(0, Number(subTolInput.value) || 0);
      commitVisualChange({rerender:false});
    };
    function changeFilter(key, value) {
      for (const item of splitBySource ? children : [group]) {
        if (value) item.source_filter[key] = value;
        else delete item.source_filter[key];
      }
      commitVisualChange({rerender:false});
    }
    includeInput.onchange = () => changeFilter('include_regex', includeInput.value.trim());
    excludeInput.onchange = () => changeFilter('exclude_regex', excludeInput.value.trim());

    editorBox.append(
      el('div', {class: 'export-rename-row'}, [field('组名称', nameInput), renameBtn]),
      el('div', {class: 'editor-field'}, [
        el('span', {text: '策略组图标'}),
        buildIconPicker(currentIcon, nextUrl => {
          if (nextUrl) group.icon = nextUrl; else delete group.icon;
          commitVisualChange();
        }),
      ]),
    );
    const gridItems = [field('外层模式', modeSelect)];
    if (modeSelect.value !== 'select') gridItems.push(field('测速间隔（秒）', intInput));
    if (modeSelect.value === 'url-test') gridItems.push(field('测速容差（ms）', tolInput));
    if (!isAllNodes) {
      gridItems.push(field('节点包含正则', includeInput), field('节点排除正则（可选）', excludeInput));
    }
    editorBox.append(el('div', {class: 'export-grid'}, gridItems));

    if (!isAllNodes) {
      editorBox.append(el('label', {class: 'editor-field editor-check'}, [
        el('span', {text: '按订阅自动拆分隐藏子组（每机场独立测速，适配外层故障转移与 Bettbox 智能接管）'}),
        splitSwitch,
      ]));
      if (splitSwitch.checked) {
        const subItems = [field('子组模式', subModeSelect)];
        if (subModeSelect.value !== 'select') subItems.push(field('子组间隔（秒）', subIntInput));
        if (subModeSelect.value === 'url-test') subItems.push(field('子组容差（ms）', subTolInput));
        editorBox.append(el('div', {class: 'export-grid'}, subItems));
      }
      if (allSrcNames.length) {
        editorBox.append(el('div', {class: 'editor-field'}, [
          el('label', {}, [follow, ' 自动跟随新启用的订阅源（取消后手动指定）']),
          sourceChips,
        ]));
      }
    }
    return editorBox;
  }

  function renderPolicyEditor(group) {
    const editorBox = el('div', {class: 'export-group-editor'});
    const nameInput = input('text', {value: group.name, placeholder: '策略组名称'});
    trackInput(nameInput, 'rename:' + group.name, '组名称');
    const renameBtn = button('应用改名', () => {
      const res = renameGroup(state, group.name, nameInput.value);
      if (!res.ok) { showMessage(res.error, true); return; }
      pendingFields.delete(nameInput.dataset.draft);
      editingGroup = nameInput.value.trim();
      showMessage(`已重命名为「${editingGroup}」并同步所有引用。`);
      commitVisualChange();
    }, {class: 'btn btn-sm'});
    const modeSelect = el('select', {class: 'input'}, [
      el('option', {value: 'select', text: '手动选择 (select)'}),
      el('option', {value: 'fallback', text: '故障转移 (fallback)'}),
      el('option', {value: 'url-test', text: '自动测速 (url-test)'}),
    ]);
    modeSelect.value = group.type;
    modeSelect.onchange = () => {
      group.type = modeSelect.value;
      normalizeGroupProbeFields(group, {interval: Number(probeInterval.value) || 300, tolerance: Number(probeTolerance.value) || 50});
      commitVisualChange();
    };

    if (group.type !== 'select') {
      const fields = el('div', {class:'export-grid'});
      for (const [key,label] of [['interval','测速间隔（秒）'],['tolerance','测速容差（ms）']]) {
        if (key === 'tolerance' && group.type !== 'url-test') continue;
        const value = input('number', {min:key === 'interval' ? 1 : 0, value:group[key] ?? (key === 'interval' ? 300 : 50)});
        value.oninput = () => { group[key] = value.valueAsNumber; commitVisualChange({rerender:false}); };
        fields.append(field(label, value));
      }
      editorBox.append(fields);
    }
    const currentMembers = Array.isArray(group.proxies) ? [...group.proxies] : [];
    const candidateNames = targetOptions(state, {includeReject: true, exclude: group.name});
    const memberOrderList = el('div', {class: 'export-member-order'});
    currentMembers.forEach((m, idx) => {
      memberOrderList.append(el('span', {class: 'export-member-pill'}, [
        el('span', {text: m}),
        button('←', () => {
          [group.proxies[idx - 1], group.proxies[idx]] = [group.proxies[idx], group.proxies[idx - 1]];
          commitVisualChange();
        }, {class: 'export-pill-btn', disabled: idx === 0, title: '前移'}),
        button('→', () => {
          [group.proxies[idx + 1], group.proxies[idx]] = [group.proxies[idx], group.proxies[idx + 1]];
          commitVisualChange();
        }, {class: 'export-pill-btn', disabled: idx === currentMembers.length - 1, title: '后移'}),
        button('×', () => {
          if (group.proxies.length <= 1) { showMessage('策略组至少保留 1 个成员。', true); return; }
          group.proxies = group.proxies.filter((_, i) => i !== idx);
          commitVisualChange();
        }, {class: 'export-pill-btn', title: '移除'}),
      ]));
    });

    const addable = candidateNames.filter(name => !currentMembers.includes(name));
    const addMemberBar = el('div', {class: 'export-chip-bar'});
    for (const cand of addable) {
      addMemberBar.append(button('+ ' + cand, () => {
        group.proxies = [...(group.proxies || []), cand];
        commitVisualChange();
      }, {class: 'btn btn-ghost btn-sm'}));
    }

    editorBox.append(
      el('div', {class: 'export-rename-row'}, [field('组名称', nameInput), renameBtn]),
      el('div', {class: 'editor-field'}, [
        el('span', {text: '策略组图标'}),
        buildIconPicker(group.icon || '', nextUrl => {
          if (nextUrl) group.icon = nextUrl; else delete group.icon;
          commitVisualChange();
        }),
      ]),
      el('div', {class: 'export-grid'}, [field('运行模式', modeSelect)]),
      el('div', {class: 'editor-field'}, [
        el('span', {text: '成员优先级顺序（第 1 项为默认选中）'}),
        memberOrderList,
      ]),
    );
    if (addable.length) {
      editorBox.append(el('div', {class: 'editor-field'}, [
        el('span', {text: '点击添加成员'}),
        addMemberBar,
      ]));
    }
    return editorBox;
  }

  async function removeGroup(group, trigger) {
    const parents = state.proxy_groups.filter(g => g.proxies?.includes(group.name));
    const blocked = parents.find(g => !g.optional && !g.source_filter && g.proxies.length === 1);
    if (blocked) return showMessage('请先为「' + blocked.name + '」添加其他成员。', true);
    const fallback = group.name !== '节点选择' && state.proxy_groups.some(g => g.name === '节点选择') ? '节点选择' : 'DIRECT';
    const count = countRulesTargeting(state, group.name);
    const impact = [
      '删除「' + group.name + '」？',
      parents.length ? '将从以下组移除：' + parents.map(g => g.name).join('、') + '。' : '',
      count ? count + ' 条规则将迁移至 ' + fallback + '。' : '',
      state.rule_provider_proxy === group.name ? '规则集下载代理将清空。' : '',
    ].join('');
    if (!await confirmAction(impact, {title:'删除策略组', accept:'确认删除', trigger})) return;
    pendingFields.delete('rename:' + group.name);
    if (editingGroup === group.name) editingGroup = '';
    deleteGroup(state, group.name, {migrateTarget:fallback});
    commitVisualChange();
  }

  function renderGroups() {
    const {regionGroups, policyGroups} = classifyGroups(state);
    groupsCountBadge.textContent = `地区 ${regionGroups.length} · 业务 ${policyGroups.length}`;

    // Region groups
    regionGroupsHost.replaceChildren();
    regionGroups.forEach((entry, index) => {
      const {group, splitBySource, children} = entry;
      const isEditing = editingGroup === group.name;
      const activeCount = children.filter(c => c.source_filter.sources?.some(name =>
        state.sources.some(row => row.name === name && row.enabled !== false))).length;
      const summaryText = Boolean(group.source_filter?.sort_regions)
        ? '全部节点按地区排序'
        : splitBySource
          ? `已启用 ${activeCount} / ${children.length} 个订阅子组（${MODE_LABELS[children[0]?.type] || children[0]?.type || 'url-test'}）`
          : (group.source_filter?.include_regex ? `匹配 ${group.source_filter.include_regex}` : '直接筛选全部节点');
      const cardRow = el('div', {class: 'export-group-item' + (isEditing ? ' is-editing' : '')});
      const head = el('div', {class: 'export-group-head'}, [
        iconThumb(group.icon),
        el('strong', {text: group.name}),
        el('span', {class: 'badge', text: MODE_LABELS[group.type] || group.type}),
        el('span', {class: 'export-group-meta', text: summaryText}),
        el('div', {class: 'export-mini-tools'}, [
          button(isEditing ? '收起' : '编辑', () => { editingGroup = isEditing ? '' : group.name; renderGroups(); annotateActions(); }, {class: 'btn btn-sm'}),
          button('↑', () => { if (moveVisibleGroup(state, 'region', group.name, -1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: index === 0}),
          button('↓', () => { if (moveVisibleGroup(state, 'region', group.name, 1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: index === regionGroups.length - 1}),
          button('删', event => removeGroup(group, event.currentTarget), {class: 'btn btn-ghost btn-sm'}),
        ]),
      ]);
      cardRow.append(head);
      if (isEditing) cardRow.append(renderRegionEditor(entry));
      regionGroupsHost.append(cardRow);
    });

    // Quick add region bar
    const existingNames = new Set((state.proxy_groups || []).map(g => g.name));
    const missingRegions = REGION_PRESETS.filter(p => !existingNames.has(p.name));
    const regionQuickSelect = el('select', {class: 'input export-inline-select', 'aria-label': '选择常见地区预设'}, [
      el('option', {value: '', text: missingRegions.length ? '+ 一键添加常见地区…' : '常见地区已全部添加'}),
      ...missingRegions.map(p => el('option', {value: p.name, text: p.name})),
    ]);
    regionQuickSelect.onchange = () => {
      const preset = REGION_PRESETS.find(p => p.name === regionQuickSelect.value);
      if (!preset) return;
      const opts = currentPresetOptions();
      addRegionGroup(state, {
        name: preset.name, regex: preset.regex, icon: preset.icon, splitBySource: true,
        regionMode: opts.region_mode, subMode: opts.sub_mode, interval: opts.interval,
        tolerance: opts.tolerance, includeIcons: opts.include_icons,
      });
      editingGroup = preset.name;
      commitVisualChange();
    };
    const customRegionName = input('text', {class: 'input export-inline-input', placeholder: '自定义地区组名，如 澳洲'});
    trackInput(customRegionName, 'customRegionName', '新地区组名称');
    const addCustomRegionBtn = button('新建地区组', () => {
      const opts = currentPresetOptions();
      const res = addRegionGroup(state, {
        name: customRegionName.value, regex: '', splitBySource: true,
        regionMode: opts.region_mode, subMode: opts.sub_mode, interval: opts.interval,
        tolerance: opts.tolerance, includeIcons: opts.include_icons,
      });
      if (!res.ok) { showMessage(res.error, true); return; }
      editingGroup = customRegionName.value.trim();
      customRegionName.value = '';
      pendingFields.delete('customRegionName');
      commitVisualChange();
    }, {class: 'btn btn-sm'});
    regionGroupsHost.append(el('div', {class: 'export-add-bar'}, [regionQuickSelect, customRegionName, addCustomRegionBtn]));

    // Policy groups
    policyGroupsHost.replaceChildren();
    policyGroups.forEach((group, index) => {
      const isEditing = editingGroup === group.name;
      const ruleCount = countRulesTargeting(state, group.name);
      const preview = (group.proxies || []).slice(0, 4).join(' › ') + ((group.proxies || []).length > 4 ? ' …' : '');
      const cardRow = el('div', {class: 'export-group-item' + (isEditing ? ' is-editing' : '')});
      const head = el('div', {class: 'export-group-head'}, [
        iconThumb(group.icon),
        el('strong', {text: group.name}),
        el('span', {class: 'badge', text: MODE_LABELS[group.type] || group.type}),
        el('span', {class: 'badge', text: `${ruleCount} 条规则`}),
        el('span', {class: 'export-group-meta', text: preview}),
        el('div', {class: 'export-mini-tools'}, [
          button(isEditing ? '收起' : '编辑', () => { editingGroup = isEditing ? '' : group.name; renderGroups(); annotateActions(); }, {class: 'btn btn-sm'}),
          button('↑', () => { if (moveVisibleGroup(state, 'policy', group.name, -1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: index === 0}),
          button('↓', () => { if (moveVisibleGroup(state, 'policy', group.name, 1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: index === policyGroups.length - 1}),
          button('删', event => removeGroup(group, event.currentTarget), {class: 'btn btn-ghost btn-sm'}),
        ]),
      ]);
      cardRow.append(head);
      if (isEditing) cardRow.append(renderPolicyEditor(group));
      policyGroupsHost.append(cardRow);
    });

    const missingPolicies = POLICY_PRESETS.filter(p => !existingNames.has(p.name));
    const policyQuickSelect = el('select', {class: 'input export-inline-select', 'aria-label': '选择常用业务组预设'}, [
      el('option', {value: '', text: missingPolicies.length ? '+ 一键添加常用业务组（含规则集）…' : '常用业务组已全部添加'}),
      ...missingPolicies.map(p => el('option', {value: p.name, text: p.name})),
    ]);
    policyQuickSelect.onchange = () => {
      const preset = POLICY_PRESETS.find(p => p.name === policyQuickSelect.value);
      if (!preset) return;
      const opts = currentPresetOptions();
      const {regionGroups: rgs} = classifyGroups(state);
      const rNames = rgs.filter(r => !r.group.source_filter?.sort_regions).map(r => r.group.name);
      const hasMain = existingNames.has('节点选择');
      const allName = rgs.find(r => r.group.source_filter?.sort_regions)?.group.name;
      const defaultProxies = preset.preferDirect
        ? ['DIRECT', ...(hasMain ? ['节点选择'] : []), ...rNames, ...(allName ? [allName] : [])]
        : [...(hasMain ? ['节点选择'] : []), ...rNames, ...(allName ? [allName] : []), 'DIRECT'];
      addPolicyGroup(state, {
        name: preset.name, icon: preset.icon, proxies: defaultProxies,
        includeIcons: opts.include_icons, mrsKeys: preset.mrsKeys,
      });
      editingGroup = preset.name;
      commitVisualChange();
    };
    const customPolicyName = input('text', {class: 'input export-inline-input', placeholder: '自定义策略组名，如 公司办公'});
    trackInput(customPolicyName, 'customPolicyName', '新策略组名称');
    const addCustomPolicyBtn = button('新建策略组', () => {
      const opts = currentPresetOptions();
      const res = addPolicyGroup(state, {name: customPolicyName.value, includeIcons: opts.include_icons});
      if (!res.ok) { showMessage(res.error, true); return; }
      editingGroup = customPolicyName.value.trim();
      customPolicyName.value = '';
      pendingFields.delete('customPolicyName');
      commitVisualChange();
    }, {class: 'btn btn-sm'});
    policyGroupsHost.append(el('div', {class: 'export-add-bar'}, [policyQuickSelect, customPolicyName, addCustomPolicyBtn]));
  }

  function openBatchRuleDialog(trigger) {
    if (document.querySelector('dialog:modal')) return;
    const dialog = el('dialog', {class: 'ui-dialog application-dialog export-batch-dialog', 'aria-labelledby': 'export-batch-title'});
    const targetSelect = el('select', {class: 'input'});
    fillSelectOptions(targetSelect, targetOptions(state), 'DIRECT');
    const skipFakeIp = input('checkbox');
    skipFakeIp.checked = true;
    const pasteArea = el('textarea', {
      class: 'input',
      rows: 8, 'aria-label':'批量规则内容',
      spellcheck: 'false',
      placeholder: '每行一条，支持直接粘贴域名、IP/CIDR 或完整 Clash 规则，例如：\ncompany.internal\n10.20.0.0/16\nDOMAIN-SUFFIX,my-nas.example,DIRECT',
    });
    const previewNote = el('pre', {class: 'export-code export-code-sm', text: '已有目标会保留，未知目标会跳过。新增规则插入首个规则集之前。'});
    const preview = () => {
      const draft = cloneJson(state);
      const result = batchAddCustomRules(draft, pasteArea.value, {target:targetSelect.value, alsoFakeIpFilter:skipFakeIp.checked});
      submitBtn.disabled = !result.added;
      const filters = (draft.dns.fake_ip_filter || []).filter(v => !state.dns.fake_ip_filter?.includes(v));
      const original = new Set(state.rules);
      previewNote.textContent = ['预计新增 ' + result.added + ' 条，重复 ' + result.skipped + ' 条，无效 ' + result.invalid + ' 条',
        ...(filters.length ? ['跳过 Fake-IP：' + filters.join('、')] : []),
        ...draft.rules.filter(line => !original.has(line))].join('\n');
    };
    pasteArea.oninput = targetSelect.onchange = skipFakeIp.onchange = preview;
    const submitBtn = button('批量添加规则', () => {
      const result = batchAddCustomRules(state, pasteArea.value, {
        target: targetSelect.value,
        alsoFakeIpFilter: skipFakeIp.checked,
      });
      dialog.close();
      showMessage(`批量导入完成：新增 ${result.added} 条${result.skipped ? `，跳过重复 ${result.skipped} 条` : ''}${result.invalid ? `，忽略无效 ${result.invalid} 条` : ''}。`);
      commitVisualChange();
    }, {class: 'btn btn-brand'});
    submitBtn.disabled = true;
    dialog.append(
      el('h2', {id: 'export-batch-title', text: '批量粘贴直连 / 自定义规则'}),
      el('div', {class: 'ui-dialog-body export-batch-body'}, [
        el('div', {class: 'export-grid'}, [
          field('默认目标策略（若粘贴行未指定目标）', targetSelect),
          el('label', {class: 'editor-field editor-check'}, [el('span', {text: '直连域名同时加入 Fake-IP 跳过名单'}), skipFakeIp]),
        ]),
        pasteArea,
        previewNote,
      ]),
      el('div', {class: 'ui-dialog-footer dialog-actions'}, [
        button('取消', () => dialog.close()),
        submitBtn,
      ]),
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (trigger?.isConnected) trigger.focus({preventScroll: true});
    }, {once: true});
    document.body.append(dialog);
    dialog.showModal(); dialog.scrollTop = 0;
    pasteArea.focus({preventScroll: true});
  }

  function renderRules() {
    const {customRules, ruleSetRules, matchTarget} = partitionRules(state);
    const directCount = customRules.filter(r => r.target === 'DIRECT').length;
    const rejectCount = customRules.filter(r => r.target === 'REJECT').length;
    const proxyCount = customRules.length - directCount - rejectCount;
    rulesCountBadge.textContent = `自定义 ${customRules.length}（直连 ${directCount}）· 规则集 ${ruleSetRules.length}`;

    const targets = targetOptions(state);

    // 1. Custom priority rules (top)
    customRulesHost.replaceChildren();
    if (ruleFilter !== 'all') customRulesHost.append(el('p', {class:'export-hint', text:'切回“全部”后可调整规则顺序。'}));
    if (customRules.at(-1)?.index > ruleSetRules[0]?.index) {
      customRulesHost.append(el('p', {role:'alert', text:'自定义规则与规则集交错，按 # 序号依次生效。请在高级 JSON 中调整跨区顺序。'}));
    }
    const filterBar = el('div', {class: 'export-rule-filter-bar'}, [
      ...[
        ['all', `全部 (${customRules.length})`],
        ['direct', `直连 DIRECT (${directCount})`],
        ['reject', `拦截 REJECT (${rejectCount})`],
        ['proxy', `指定代理 (${proxyCount})`],
      ].map(([key, label]) => button(label, () => { ruleFilter = key; renderRules(); annotateActions(); }, {
        'aria-pressed':String(ruleFilter === key), class: 'btn btn-sm' + (ruleFilter === key ? ' is-active-pill' : ' btn-ghost'),
      })),
      button('批量粘贴域名 / IP', event => openBatchRuleDialog(event.currentTarget), {class: 'btn btn-sm export-push-right'}),
    ]);

    const kindSelect = el('select', {class: 'input export-rule-kind', 'aria-label': '规则类型'},
      CLIENT_RULE_TYPES.map(t => el('option', {value: t.value, text: `${t.label} (${t.value})`}))
    );
    const payloadInput = input('text', {class: 'input export-rule-payload', placeholder: CLIENT_RULE_TYPES[0].placeholder, 'aria-label': '匹配内容'});
    trackInput(payloadInput, 'payloadInput', '匹配内容');
    const targetSelect = el('select', {class: 'input export-rule-target', 'aria-label': '目标策略'});
    fillSelectOptions(targetSelect, targets, 'DIRECT');
    const noResolveCb = el('input', {type: 'checkbox'});
    const noResolveWrap = el('label', {class: 'export-inline-check', hidden: true}, [noResolveCb, el('span', {text: 'no-resolve'})]);
    const fakeIpCb = el('input', {type: 'checkbox', checked: true});
    const fakeIpWrap = el('label', {class: 'export-inline-check'}, [fakeIpCb, el('span', {text: '同时跳过 Fake-IP'})]);

    const syncAddToggles = () => {
      const spec = CLIENT_RULE_TYPES.find(t => t.value === kindSelect.value);
      payloadInput.placeholder = spec?.placeholder || '';
      const isIp = NO_RESOLVE_TYPES.has(kindSelect.value);
      noResolveWrap.hidden = !isIp;
      draftRule = {kind:kindSelect.value, target:targetSelect.value, noResolve:noResolveCb.checked, fakeIp:fakeIpCb.checked};
      const isDomain = ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-WILDCARD'].includes(kindSelect.value);
      fakeIpWrap.hidden = !isDomain || targetSelect.value !== 'DIRECT';
    };
    if (draftRule.kind) kindSelect.value = draftRule.kind;
    if (targets.includes(draftRule.target)) targetSelect.value = draftRule.target;
    noResolveCb.checked = draftRule.noResolve ?? NO_RESOLVE_TYPES.has(kindSelect.value);
    fakeIpCb.checked = draftRule.fakeIp ?? true;
    kindSelect.onchange = () => {
      noResolveCb.checked = NO_RESOLVE_TYPES.has(kindSelect.value);
      syncAddToggles();
    };
    targetSelect.onchange = noResolveCb.onchange = fakeIpCb.onchange = syncAddToggles;
    syncAddToggles();

    const doAddRule = () => {
      const res = addCustomRule(state, {
        kind: kindSelect.value,
        payload: payloadInput.value,
        target: targetSelect.value,
        noResolve: noResolveCb.checked,
        alsoFakeIpFilter: !fakeIpWrap.hidden && fakeIpCb.checked,
      });
      if (!res.ok) { showMessage(res.error, true); return; }
      payloadInput.value = '';
      pendingFields.delete('payloadInput');
      showMessage(`已添加优先规则：${res.line}`);
      commitVisualChange();
    };
    payloadInput.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doAddRule(); } };

    const addRow = el('div', {class: 'export-rule-add'}, [
      kindSelect, payloadInput, targetSelect, noResolveWrap, fakeIpWrap,
      button('添加规则', doAddRule, {class: 'btn btn-sm btn-brand'}),
    ]);

    const filtered = customRules.filter(r => {
      if (ruleFilter === 'direct') return r.target === 'DIRECT';
      if (ruleFilter === 'reject') return r.target === 'REJECT';
      if (ruleFilter === 'proxy') return r.target !== 'DIRECT' && r.target !== 'REJECT';
      return true;
    });
    const listWrap = el('div', {class: 'export-rule-list'});
    if (!filtered.length) {
      listWrap.append(el('p', {class: 'export-hint', text: customRules.length ? '当前筛选条件下无规则。' : '暂无自定义优先规则。可在此添加需要直连的域名/网段（如公司内网、NAS、自建服务），它们将优先于下方所有规则集生效。'}));
    } else {
      const allCustomIndices = customRules.map(r => r.index);
      filtered.forEach(item => {
        const pos = allCustomIndices.indexOf(item.index);
        const inlineTarget = el('select', {class: 'input export-rule-target-sm', 'aria-label': `修改规则 ${item.raw} 目标`});
        fillSelectOptions(inlineTarget, targets, item.target);
        inlineTarget.onchange = () => {
          if (updateRuleTargetAt(state, item.index, inlineTarget.value)) commitVisualChange();
        };
        listWrap.append(el('div', {class: 'export-rule-row'}, [
          el('span', {class: 'badge export-rule-kind-badge', text: '#' + (item.index + 1) + ' ' + item.kind}),
          el('span', {class: 'export-rule-value mono', text: item.structured ? item.payload + (item.noResolve ? ' · no-resolve' : '') : item.raw}),
          inlineTarget,
          el('div', {class: 'export-mini-tools'}, [
            button('↑', () => { if (moveRuleInPartition(state, allCustomIndices, pos, -1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: ruleFilter !== 'all' || pos <= 0}),
            button('↓', () => { if (moveRuleInPartition(state, allCustomIndices, pos, 1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: ruleFilter !== 'all' || pos >= allCustomIndices.length - 1}),
            button('删', async event => {
              const details = item.key ? '如无其他引用，将同时移除规则集及其地址。' : '';
              if (await confirmAction('删除 ' + item.raw + '？' + details, {title:'删除规则', accept:'确认删除', trigger:event.currentTarget})
                  && deleteRuleAt(state, item.index)) commitVisualChange();
            }, {class: 'btn btn-ghost btn-sm'}),
          ]),
        ]));
      });
    }
    customRulesHost.append(filterBar, addRow, listWrap);

    // 2. MRS rule-sets
    mrsRulesHost.replaceChildren();
    const mrsIndices = ruleSetRules.map(r => r.index);
    const mrsList = el('div', {class: 'export-rule-list'});
    if (!ruleSetRules.length) {
      mrsList.append(el('p', {class: 'export-hint', text: '当前未配置 .mrs 规则集。'}));
    } else {
      ruleSetRules.forEach((item, pos) => {
        const meta = MRS_CATALOG.find(c => c.key === item.key);
        const inlineTarget = el('select', {class: 'input export-rule-target-sm', 'aria-label': `修改规则集 ${item.key} 目标`});
        fillSelectOptions(inlineTarget, targets, item.target);
        inlineTarget.onchange = () => {
          if (updateRuleTargetAt(state, item.index, inlineTarget.value)) commitVisualChange();
        };
        mrsList.append(el('div', {class: 'export-rule-row'}, [
          el('span', {class: 'badge export-rule-kind-badge', text: item.provider?.behavior === 'ipcidr' ? 'IP' : '域名'}),
          el('span', {class: 'export-rule-value'}, [
            el('strong', {text: '#' + (item.index + 1) + ' ' + (meta ? `${meta.label} (${item.key})` : item.key)}),
            item.provider?.url ? el('small', {class: 'export-mrs-url', text: item.provider.url}) : '',
          ]),
          inlineTarget,
          el('div', {class: 'export-mini-tools'}, [
            button('↑', () => { if (moveRuleInPartition(state, mrsIndices, pos, -1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: pos === 0}),
            button('↓', () => { if (moveRuleInPartition(state, mrsIndices, pos, 1)) commitVisualChange(); }, {class: 'btn btn-sm', disabled: pos === mrsIndices.length - 1}),
            button('删', async event => {
              const details = item.key ? '如无其他引用，将同时移除规则集及其地址。' : '';
              if (await confirmAction('删除 ' + item.raw + '？' + details, {title:'删除规则', accept:'确认删除', trigger:event.currentTarget})
                  && deleteRuleAt(state, item.index)) commitVisualChange();
            }, {class: 'btn btn-ghost btn-sm'}),
          ]),
        ]));
      });
    }

    const activeKeys = new Set(ruleSetRules.map(r => r.key));
    const availableMrs = MRS_CATALOG.filter(c => !activeKeys.has(c.key));
    const mrsQuickSelect = el('select', {class: 'input export-inline-select', 'aria-label': '添加常用规则集'}, [
      el('option', {value: '', text: availableMrs.length ? '+ 添加常用 .mrs 规则集…' : '内置规则集已全部启用'}),
      ...availableMrs.map(c => el('option', {value: c.key, text: `${c.label} (${c.key}) → ${c.defaultTarget}`})),
    ]);
    mrsQuickSelect.onchange = () => {
      const spec = MRS_CATALOG.find(c => c.key === mrsQuickSelect.value);
      if (!spec) return;
      enableCatalogRuleSet(state, spec);
      commitVisualChange();
    };
    const toggleCustomMrsBtn = button(customMrsOpen ? '收起自定义 .mrs' : '+ 自定义 .mrs 链接', () => {
      customMrsOpen = !customMrsOpen;
      renderRules(); annotateActions();
    }, {class: 'btn btn-ghost btn-sm'});
    mrsRulesHost.append(mrsList, el('div', {class: 'export-add-bar'}, [mrsQuickSelect, toggleCustomMrsBtn]));

    if (customMrsOpen) {
      const kInput = input('text', {placeholder: '名称，如 custom_direct'});
      trackInput(kInput, 'kInput', '规则集标识');
      const uInput = input('url', {placeholder: 'https://.../xxx.mrs'});
      trackInput(uInput, 'uInput', '规则集链接');
      const bSelect = el('select', {class: 'input'}, [
        el('option', {value: 'domain', text: '域名集 (domain)'}),
        el('option', {value: 'ipcidr', text: 'IP 集 (ipcidr)'}),
      ]);
      const tSelect = el('select', {class: 'input'});
      fillSelectOptions(tSelect, targets, targets.includes(draftSet.target) ? draftSet.target : 'DIRECT');
      bSelect.value = draftSet.behavior || 'domain';
      bSelect.onchange = tSelect.onchange = () => { draftSet = {target:tSelect.value, behavior:bSelect.value}; };
      const addBtn = button('确认添加', () => {
        const res = addCustomRuleSet(state, {key: kInput.value, url: uInput.value, behavior: bSelect.value, target: tSelect.value});
        if (!res.ok) { showMessage(res.error, true); return; }
        pendingFields.delete('kInput'); pendingFields.delete('uInput');
        customMrsOpen = false;
        showMessage(`已添加规则集「${kInput.value.trim()}」。`);
        commitVisualChange();
      }, {class: 'btn btn-sm btn-brand'});
      mrsRulesHost.append(el('div', {class: 'export-group-editor'}, [
        el('div', {class: 'export-grid'}, [
          field('规则集标识', kInput), field('类型', bSelect),
          field('.mrs 链接', uInput), field('目标策略', tSelect),
        ]),
        el('div', {class: 'export-actions'}, [addBtn]),
      ]));
    }

    // 3. Bottom MATCH
    matchRuleHost.replaceChildren();
    const matchSelect = el('select', {class: 'input export-rule-target', 'aria-label': '兜底匹配目标'});
    fillSelectOptions(matchSelect, targets, matchTarget);
    matchSelect.onchange = () => {
      setMatchTarget(state, matchSelect.value);
      commitVisualChange();
    };
    matchRuleHost.append(
      el('span', {class: 'badge export-rule-kind-badge', text: 'MATCH'}),
      el('span', {class: 'export-rule-value', text: '兜底规则（未命中以上任何规则的剩余流量）'}),
      matchSelect,
    );
  }

  function renderDns() {
    dnsHost.replaceChildren();
    const dns = state.dns || {};
    const filters = Array.isArray(dns.fake_ip_filter) ? dns.fake_ip_filter : [];
    dnsCountBadge.textContent = `Fake-IP 跳过 ${filters.length} 项`;

    const chipBox = el('div', {class: 'export-filter-chips'});
    for (const item of filters) {
      chipBox.append(el('span', {class: 'export-member-pill'}, [
        el('span', {class: 'mono', text: item}),
        button('×', () => { removeFakeIpFilter(state, item); commitVisualChange(); }, {class: 'export-pill-btn', title: '移除'}),
      ]));
    }
    const addFilterInput = input('text', {class: 'input export-inline-input', placeholder: '新增域名，如 +.corp.example（多个逗号分隔）'});
    trackInput(addFilterInput, 'addFilterInput', '新增跳过域名');
    const doAddFilter = () => {
      const n = addFakeIpFilters(state, addFilterInput.value);
      addFilterInput.value = '';
      pendingFields.delete('addFilterInput');
      syncActions();
      if (n > 0) { showMessage(`已新增 ${n} 条 Fake-IP 跳过项。`); commitVisualChange(); }
    };
    addFilterInput.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doAddFilter(); } };
    const addFilterBtn = button('添加跳过域名', doAddFilter, {class: 'btn btn-sm'});
    const restoreBtn = button('补齐推荐白名单（安卓/三星/Tailscale）', () => {
      const n = mergeRecommendedFakeIpFilters(state);
      showMessage(n ? `已补齐 ${n} 条推荐跳过域名。` : '推荐白名单已完整包含。');
      commitVisualChange();
    }, {class: 'btn btn-ghost btn-sm'});

    const csvField = (label, key, placeholder) => {
      const inp = input('text', {value: (dns[key] || []).join(', '), placeholder});
      inp.oninput = () => {
        state.dns[key] = splitCsv(inp.value);
        commitVisualChange({rerender: false});
      };
      return field(label, inp);
    };

    dnsHost.append(
      el('div', {class: 'export-add-bar'}, [addFilterInput, addFilterBtn, restoreBtn]),
      chipBox,
      el('div', {class: 'export-grid'}, [
        csvField('Bootstrap IPv4 DNS（default_nameserver）', 'default_nameserver', '223.5.5.5, 119.29.29.29'),
        csvField('直连域名 IPv4 DNS（direct_nameserver）', 'direct_nameserver', '223.5.5.5, 119.29.29.29'),
        csvField('节点解析 IPv4 DNS（proxy_server_nameserver）', 'proxy_server_nameserver', '223.5.5.5, 119.29.29.29'),
        csvField('主解析 DoH / DoT（nameserver）', 'nameserver', 'https://dns.alidns.com/dns-query, https://doh.pub/dns-query'),
      ]),
    );
  }

  function annotateActions() {
    for (const row of card.querySelectorAll('.export-row,.export-group-head,.export-rule-row,.export-member-pill')) {
      const identity = row.querySelector('strong,label,.export-rule-value,span')?.textContent || '';
      for (const action of row.querySelectorAll('button')) {
        const verb = {'↑':'上移','↓':'下移','删':'删除','×':'移除','←':'前移','→':'后移'}[action.textContent];
        if (verb) action.setAttribute('aria-label', verb + ' ' + (row.querySelector('.export-rule-value')?.textContent || identity));
      }
    }
  }

  function renderVisualSections() {
    if (!state) return;
    const focused = document.activeElement;
    const focusKey = focused?.getAttribute('aria-label');
    const openPalette = card.querySelector('.export-icon-palette[open]');
    renderSources();
    renderGroups();
    renderRules();
    renderDns();
    if (openPalette) card.querySelector('.export-icon-palette')?.setAttribute('open', '');
    annotateActions();
    if (focusKey && !focused.isConnected) {
      [...card.querySelectorAll('[aria-label]')].find(el => el.getAttribute('aria-label') === focusKey)?.focus({preventScroll:true});
    }
  }

  function fill(config, availableSources = [], {preserveMeta = false, markSaved = true} = {}) {
    availableSourceNames = availableSources;
    rawJsonInvalid = false;
    lockVisualEditors(false);
    pendingFields.clear(); draftRule = {}; draftSet = {};
    modePending = false;
    const incoming = cloneJson(config);
    const mergedSources = mergeSources(incoming.sources || [], [...availableSourceNames, ...currentSources()]);
    if (preserveMeta && state) {
      const prevMap = new Map((state.sources || []).map(s => [s.name, s]));
      state.dns = incoming.dns;
      state.proxy_groups = incoming.proxy_groups;
      state.rule_providers = incoming.rule_providers;
      state.rules = incoming.rules;
      state.sources = mergeSources([...prevMap.values()], mergedSources.map(s => s.name));
      if (state.sources.length) moveSource(state, 0, 0);
      if (state.rule_provider_proxy && ![...visibleGroupNames(state), ...BUILTIN_CLIENT_TARGETS].includes(state.rule_provider_proxy)) {
        state.rule_provider_proxy = ruleProxy.value = '';
      }
    } else {
      state = {
        schema: 1,
        enabled: Boolean(incoming.enabled),
        profile_name: incoming.profile_name || 'Bettbox.yaml',
        update_interval_hours: incoming.update_interval_hours ?? 12,
        rule_provider_proxy: incoming.rule_provider_proxy || '',
        rule_provider_url_prefix: incoming.rule_provider_url_prefix || '',
        sources: mergedSources,
        dns: incoming.dns,
        proxy_groups: incoming.proxy_groups,
        rule_providers: incoming.rule_providers,
        rules: incoming.rules,
      };
      enabled.checked = state.enabled;
      profile.value = state.profile_name;
      interval.value = state.update_interval_hours;
      ruleProxy.value = state.rule_provider_proxy;
      rulePrefix.value = state.rule_provider_url_prefix;
      syncModeControls(state);
    }
    if (markSaved) savedSnapshot = JSON.stringify(state);
    editingGroup = '';
    refreshValidationAndDirty({syncJson: true});
    renderVisualSections();
  }

  function report(data) {
    const s = data.status || {};
    const badge = el('span', {class: 'badge', text: s.enabled ? '下发已启用' : '未启用下发'});
    badge.dataset.tone = s.enabled ? 'good' : 'muted';
    const meta = el('span', {text: (s.nodes || 0) + ' 个节点 · ' + (s.built_at ? '最近构建 ' + new Date(s.built_at * 1000).toLocaleString() : '尚未构建')});
    statusBar.replaceChildren(badge, meta);
    published = Boolean(s.enabled);
    if (s.error) statusBar.append(el('span', {class: 'export-status-error', text: '最近失败：' + errorText(s.error)}));
    maskLink(true);
    link.value = published && data.token ? location.origin + '/sub/client?token=' + encodeURIComponent(data.token) : '';
    rotate.disabled = copy.disabled = show.disabled = !link.value;
  }

  async function run(action) {
    if (busy || (action === 'build' && (hasChanges() || !published))) return;
    if (action === 'save') {
      if (rawJsonInvalid || validateExportConfig(state).length) return;
      if (modePending || pendingFields.size) {
        const key = pendingFields.keys().next().value;
        if (key?.startsWith('rename:')) editingGroup = key.slice(7);
        if (key === 'kInput' || key === 'uInput') customMrsOpen = true;
        renderVisualSections();
        const control = modePending ? applyModeOnlyBtn : [...card.querySelectorAll('[data-draft]')].find(c => c.dataset.draft === key);
        if (control) {
          control.closest('details').open = true;
          control.focus();
        }
        showMessage('请先应用或撤销批量设置，完成添加、改名或清空未提交的输入。', true);
        return;
      }
    }
    busy = true;
    content.disabled = true;
    syncActions();
    showMessage('正在处理…');
    try {
      let payload;
      if (action === 'save') {
        payload = cloneJson(state);
        payload.sources.forEach((row, index) => { row.order = index; });
      } else if (action === 'preset') {
        payload = currentPresetOptions();
      } else if (action) {
        payload = {};
      }
      const data = await request('client-export' + (action && action !== 'save' ? '/' + action : ''), payload);
      if (!action || action === 'preset' || action === 'save') {
        fill(data.config, data.available_sources || [], {
          preserveMeta: action === 'preset' && loaded,
          markSaved: action !== 'preset',
        });
      }
      if (action !== 'preset') report(data);
      loaded = true; content.hidden = false; retry.hidden = true;
      showMessage(action === 'preset' ? '已重置为推荐模板，点击“保存并重建”生效。' : action ? '操作完成。' : '');
    } catch (error) {
      retry.hidden = loaded;
      showMessage(error.staleSession || !error.code ? error.message : errorText(error.code), true);
      if (!error.staleSession && error.status !== 401 && (action === 'save' || action === 'build')) {
        try { report(await request('client-export')); } catch {}
      }
    } finally { busy = false; content.disabled = false; syncActions(); }
  }

  // Local-only Bettbox Tailscale override helper (never sent to gateway)
  const tsMode = el('select', {class: 'input', 'aria-label': 'Tailscale 认证方式'}, [
    el('option', {value: 'oauth', text: 'OAuth Key（永不过期，双端恢复推荐）'}),
    el('option', {value: 'auth', text: '普通 Auth Key（90 天）'}),
    el('option', {value: 'interactive', text: '留空（首次日志登录）'}),
  ]);
  const tsTag = input('text', {value: 'tag:bettbox', placeholder: 'tag:bettbox'});
  const tsTagField = field('OAuth Tag（advertise-tags）', tsTag);
  const tsSubnets = input('text', {placeholder: '可选，如 192.168.50.0/24（多个逗号分隔）'});
  const tsDerpDomains = input('text', {placeholder: '可选，如 derp.example.com'});
  const tsDerpIps = input('text', {placeholder: '可选，如 203.0.113.10/32（多个逗号分隔）'});
  const tsScript = el('pre', {class: 'export-code', 'aria-label': 'Bettbox Tailscale 全局覆写脚本'});
  const bypassBox = el('div', {class: 'export-bypass-box', hidden: true});
  const bypassTitle = el('div', {class: 'export-hint'});
  const bypassCode = el('pre', {class: 'export-code export-code-sm', 'aria-label': '安卓精准绕过局域网网段'});
  const bypassCopyNote = el('span', {role: 'status'});
  const copyBypassBtn = button('复制精准绕过网段', async () => {
    try { await navigator.clipboard.writeText(bypassCode.textContent); bypassCopyNote.textContent = '精准绕过网段已复制。'; }
    catch {
      const range = document.createRange(); range.selectNodeContents(bypassCode);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      bypassCopyNote.textContent = document.execCommand('copy') ? '精准绕过网段已复制。' : '请手动复制所选网段。';
      sel.removeAllRanges();
    }
  }, {class: 'btn btn-sm'});
  bypassBox.append(bypassTitle, bypassCode, el('div', {class: 'export-actions'}, [copyBypassBtn, bypassCopyNote]));
  const refreshTsScript = () => {
    tsCopyNote.textContent = '';
    tsTagField.hidden = tsMode.value !== 'oauth';
    try {
      copyTsScript.disabled = false;
      tsScript.textContent = buildBettboxTsOverride({
        mode: tsMode.value, tag: tsTag.value, subnets: tsSubnets.value,
        derpDomains: tsDerpDomains.value, derpIps: tsDerpIps.value,
      });
    } catch (error) {
      tsScript.textContent = error.message;
      copyTsScript.disabled = true;
      bypassBox.hidden = true;
      return;
    }
    const replacements = computeBypassCidrs(normalizeNetworks(tsSubnets.value).join(','));
    bypassBox.hidden = !replacements.length;
    if (replacements.length) {
      bypassTitle.textContent = `安卓「绕过局域网」精准替换建议：删除 ${replacements.map(r => r.replaced).join('、')} 后，补入以下网段（仅放行家里内网走 Tailscale，避免拦截车机 Wi-Fi Direct 192.168.49.x 等本地连接）：`;
      bypassCode.textContent = replacements.flatMap(r => r.cidrs).join('\n');
    }
  };
  for (const ctrl of [tsMode, tsTag, tsSubnets, tsDerpDomains, tsDerpIps]) {
    ctrl.addEventListener('input', refreshTsScript);
    ctrl.addEventListener('change', refreshTsScript);
  }
  const tsCopyNote = el('span', {role: 'status'});
  const copyTsScript = button('复制覆写脚本', async () => {
    try { await navigator.clipboard.writeText(tsScript.textContent); tsCopyNote.textContent = '覆写脚本已复制。'; }
    catch {
      const range = document.createRange(); range.selectNodeContents(tsScript);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      tsCopyNote.textContent = document.execCommand('copy') ? '覆写脚本已复制。' : '请手动复制所选脚本。';
      sel.removeAllRanges();
    }
  });
  refreshTsScript();
  const tsSteps = el('ol', {class: 'export-steps'}, [
    el('li', {text: '客户端安装 Bettbox Standard 版，导入上方只读订阅链接（订阅中不含 Tailscale 私钥）。'}),
    el('li', {text: '下发配置中的 url-test 策略组默认自带标准测速地址（url）并保持标准 Mihomo 格式、不含网关私有字段；在 Bettbox v1.20.7+ 中开启智能选点 / 节点健康度即可自动接管这些 url-test 组，无需额外覆写。'}),
    el('li', {text: '在 Bettbox「覆写 → 覆写脚本」中新建全局覆写并粘贴下方脚本，按注释替换为自己的 Tailscale Key（下方参数仅在浏览器本地生成脚本，不上传也不保存到网关）。'}),
    el('li', {text: 'Windows 与 Android 均开启 TUN；安卓如需连接车机互联（如三星车联 / CarLife+ / Carlink），建议在「访问控制 → 排除模式」排除对应应用，并按下方自动算出的精准网段替换「绕过局域网」，最后用 WebDAV 备份即可双端一键恢复。'}),
  ]);
  const tsGuide = el('details', {class: 'export-ts-guide'}, [
    el('summary', {text: 'Bettbox 接入说明与 Tailscale 全局覆写脚本'}),
    tsSteps,
    el('div', {class: 'export-grid'}, [
      field('认证方式', tsMode), tsTagField,
      field('家里内网网段（可选）', tsSubnets),
      field('自建 DERP 域名（可选）', tsDerpDomains),
      field('自建 DERP 公网 IP（可选）', tsDerpIps),
    ]),
    bypassBox,
    tsScript,
    el('div', {class: 'export-actions'}, [copyTsScript, tsCopyNote]),
  ]);

  const actions = (...items) => el('div', {class: 'export-actions'}, items);
  const jumpTs = button('Bettbox 接入与 TS 覆写说明 →', () => {
    tsGuide.open = true;
    tsGuide.setAttribute('tabindex', '-1');
    tsGuide.focus({preventScroll: true});
    tsGuide.scrollIntoView({block: 'nearest'});
  }, {class: 'btn btn-ghost btn-sm'});
  const linkBox = el('div', {class: 'export-link-box'}, [
    el('div', {class: 'export-link-head'}, [
      el('span', {text: '只读订阅链接（填到 Bettbox / Mihomo 客户端，仅允许读取快照）'}),
      jumpTs,
    ]),
    actions(link, show, copy, rotate),
  ]);

  const undoMode = button('撤销选项更改', () => {
    syncModeControls(state);
    modePending = false;
    syncActions();
  }, {class:'btn btn-sm', hidden:true});
  for (const control of [regionMode, subMode, probeInterval, probeTolerance, includeIcons]) {
    control.oninput = () => { modePending = true; syncActions(); };
  }
  const applyModeOnlyBtn = button('批量应用模式与图标', async () => {
    if (!state) return;
    const regions = classifyGroups(state).regionGroups.filter(r => !r.group.source_filter?.sort_regions);
    const count = regions.reduce((n,r) => n + r.children.length, 0);
    const icons = includeIcons.checked ? '仅补齐缺失的默认图标。' : '将移除可见组的全部图标，包括自定义图标。';
    if (!await confirmAction('将覆盖 ' + regions.length + ' 个地区组和 ' + count + ' 个子组的独立模式、间隔及容差。' + icons,
      {title:'批量更新策略组', accept:'应用到草稿', trigger:applyModeOnlyBtn})) return;
    modePending = false;
    applyModeAndIcons(state, currentPresetOptions());
    showMessage('已更新草稿中的地区组、子组测速设置和图标，保存并重建后生效。');
    commitVisualChange();
  }, {class: 'btn btn-sm'});

  const resetPresetBtn = button('重置为默认模板', async () => {
    const ok = await confirmAction('将替换草稿中所有策略组、规则集、规则与 DNS，包括已保存的自定义内容。失效的下载代理将清空。保存后才会下发，确认重置吗？', {
      title: '重置客户端模板', accept: '确认重置', trigger: resetPresetBtn,
    });
    if (ok) run('preset');
  }, {class: 'btn btn-ghost'});

  const modeBar = el('div', {class: 'export-mode-panel'}, [
    el('div', {class: 'export-mode-head'}, [
      el('strong', {text: '一键测速模式与图标设置'}),
      actions(undoMode, applyModeOnlyBtn),
    ]),
    el('p', {class: 'export-hint', text: '批量应用会覆盖各地区及子组的单独设置。地区故障转移间隔最多 120 秒。url-test 组默认附带标准测速地址，兼容 Mihomo 与 Bettbox v1.20.7+ 节点健康度接管；业务组模式、规则和 DNS 保持原样。'}),
    el('div', {class: 'export-grid'}, [
      field('地区组模式', regionMode),
      field('单订阅子组模式', subMode),
      field('测速间隔（秒）', probeInterval),
      field('测速容差（ms）', probeTolerance),
    ]),
    includeIconsLabel,
    resetPresetBtn,
  ]);

  const deliveryPanel = el('details', {class: 'export-panel', open: true}, [
    el('summary', {}, [el('span', {text: '订阅源与基础下发'})]),
    el('div', {class: 'export-panel-body'}, [
      el('div', {class: 'export-grid'}, [
        field('配置文件名', profile), field('刷新间隔（小时）', interval),
        field('规则集下载代理（可选）', ruleProxy), field('规则集镜像前缀（可选）', rulePrefix),
      ]),
      sourcesHost,
    ]),
  ]);

  const groupsPanel = el('details', {class: 'export-panel', open: true}, [
    el('summary', {}, [el('span', {text: '策略组管理'}), groupsCountBadge]),
    el('div', {class: 'export-panel-body'}, [
      modeBar,
      el('h3', {class: 'export-subhead', text: '地区节点组'}),
      regionGroupsHost,
      el('h3', {class: 'export-subhead', text: '业务策略组'}),
      policyGroupsHost,
    ]),
  ]);

  const rulesPanel = el('details', {class: 'export-panel', open: true}, [
    el('summary', {}, [el('span', {text: '分流规则与直连白名单'}), rulesCountBadge]),
    el('div', {class: 'export-panel-body'}, [
      el('h3', {class: 'export-subhead', text: '1. 自定义规则（新增规则插入首个规则集之前）'}),
      customRulesHost,
      el('h3', {class: 'export-subhead', text: '2. .mrs 规则集分流映射'}),
      mrsRulesHost,
      el('h3', {class: 'export-subhead', text: '3. 兜底匹配'}),
      matchRuleHost,
    ]),
  ]);

  const dnsPanel = el('details', {class: 'export-panel'}, [
    el('summary', {}, [el('span', {text: 'DNS 与 Fake-IP 跳过名单'}), dnsCountBadge]),
    el('div', {class: 'export-panel-body'}, [dnsHost]),
  ]);

  const head = el('div', {class: 'export-head'}, [
    el('div', {}, [
      el('h2', {text: '客户端订阅管理（Bettbox / Mihomo）'}),
      el('p', {class: 'subtext', text: '复用网关已缓存的订阅节点，统一管理订阅源、策略组、直连白名单、.mrs 分流规则与 DNS，并通过独立只读链接下发。'}),
    ]),
    el('div', {class: 'export-head-controls'}, [dirtyBadge, enabledLabel]),
  ]);

  content.append(
    statusBar,
    linkBox,
    deliveryPanel,
    groupsPanel,
    rulesPanel,
    dnsPanel,
    el('details', {class: 'export-template'}, [el('summary', {text: '高级：原始模板 JSON（与上方可视化面板双向同步）'}), area]),
    tsGuide,
    el('div', {class:'export-commitbar'}, [
      el('div', {class:'export-save-state'}, [draftNote, valid]),
      actions(reload, rebuild, save),
    ]),
  );
  card.append(head, message, retry, content);

  return {
    node: card,
    hasChanges,
    isBusy: () => busy,
    ensureLoaded() {
      if (!loaded) { void run(); return; }
      const merged = mergeSources(state.sources, currentSources());
      if (!busy && !rawJsonInvalid && merged.length > state.sources.length) {
        state.sources = merged;
        if (!hasChanges()) savedSnapshot = JSON.stringify(state);
        commitVisualChange();
      }
    },
    hideToken() {
      maskLink(true);
    },
  };
}
