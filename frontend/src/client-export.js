import {confirmAction} from './dialog.js';

const TS_GROUP_ICON = 'https://cdn.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/Server.png';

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

export function inferPresetOptions(config) {
  const groups = Array.isArray(config?.proxy_groups) ? config.proxy_groups : [];
  const subGroup = groups.find(g => g?.hidden && g?.source_filter);
  const regionGroup = groups.find(g => g?.optional && !g?.hidden && !g?.source_filter);
  const interval = [subGroup?.interval, regionGroup?.interval].find(v => Number.isInteger(v) && v >= 30) ?? 300;
  const tolerance = [subGroup?.tolerance, regionGroup?.tolerance].find(v => Number.isInteger(v) && v >= 0) ?? 50;
  return {
    region_mode: ['fallback','url-test','select'].includes(regionGroup?.type) ? regionGroup.type : 'fallback',
    sub_mode: ['url-test','fallback','select'].includes(subGroup?.type) ? subGroup.type : 'url-test',
    interval,
    tolerance,
    include_icons: groups.length ? groups.some(g => typeof g?.icon === 'string' && g.icon.trim() !== '') : true,
  };
}

function splitCsv(text) {
  return String(text||'').split(/[,，\n]+/).map(s=>s.trim()).filter(Boolean);
}

function parseIpv4Cidr(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(String(text || '').trim());
  if (!m) return null;
  const octets = m.slice(1, 5).map(Number);
  const prefix = Number(m[5]);
  if (octets.some(n => n < 0 || n > 255) || prefix < 0 || prefix > 32) return null;
  const raw = (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
  const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
  return [(raw & mask) >>> 0, prefix];
}

function formatIpv4Cidr([start, prefix]) {
  return `${(start >>> 24) & 255}.${(start >>> 16) & 255}.${(start >>> 8) & 255}.${start & 255}/${prefix}`;
}

function subtractCidr([baseStart, basePrefix], [cutStart, cutPrefix]) {
  const baseSize = 2 ** (32 - basePrefix);
  const baseEnd = baseStart + baseSize - 1;
  const cutSize = 2 ** (32 - cutPrefix);
  const cutEnd = cutStart + cutSize - 1;
  if (cutEnd < baseStart || cutStart > baseEnd) return [[baseStart, basePrefix]];
  if (cutStart <= baseStart && cutEnd >= baseEnd) return [];
  const nextPrefix = basePrefix + 1;
  const half = baseSize / 2;
  return [
    ...subtractCidr([baseStart, nextPrefix], [cutStart, cutPrefix]),
    ...subtractCidr([baseStart + half, nextPrefix], [cutStart, cutPrefix]),
  ];
}

export function computeBypassCidrs(homeSubnetsText) {
  const cuts = splitCsv(homeSubnetsText).map(parseIpv4Cidr).filter(Boolean);
  const privateBases = [
    ['10.0.0.0/8', parseIpv4Cidr('10.0.0.0/8')],
    ['172.16.0.0/12', parseIpv4Cidr('172.16.0.0/12')],
    ['192.168.0.0/16', parseIpv4Cidr('192.168.0.0/16')],
  ];
  const replacements = [];
  for (const [label, base] of privateBases) {
    let remaining = [base];
    for (const cut of cuts) {
      remaining = remaining.flatMap(item => subtractCidr(item, cut));
    }
    if (remaining.length !== 1 || remaining[0][0] !== base[0] || remaining[0][1] !== base[1]) {
      replacements.push({replaced: label, cidrs: remaining.map(formatIpv4Cidr)});
    }
  }
  return replacements;
}

export function buildBettboxTsOverride({mode='oauth',tag='tag:bettbox',subnets='',derpDomains='',derpIps=''}={}) {
  const authKey=mode==='oauth'
    ? 'tskey-client-REPLACE_ME?ephemeral=false&preauthorized=true'
    : mode==='auth' ? 'tskey-auth-REPLACE_ME' : '';
  const tags=mode==='oauth' ? splitCsv(tag||'tag:bettbox') : [];
  const homeSubnets=splitCsv(subnets);
  const domains=splitCsv(derpDomains);
  const ips=splitCsv(derpIps);
  const authComment=mode==='oauth'
    ? '// 替换为 Tailscale 后台 OAuth Client Secret（永不过期，需在 ACL 配置 tagOwners）'
    : mode==='auth'
      ? '// 替换为 Tailscale 后台生成的 Reusable Auth Key'
      : '// 留空时首次访问内网会在 Bettbox 日志打印交互登录链接';
  return [
    'function main(config) {',
    `  ${authComment}`,
    `  const TS_AUTH_KEY = ${JSON.stringify(authKey)};`,
    `  const TS_TAGS = ${JSON.stringify(tags)};`,
    `  const DERP_DOMAINS = ${JSON.stringify(domains)};`,
    `  const DERP_IPS = ${JSON.stringify(ips)};`,
    `  const HOME_SUBNETS = ${JSON.stringify(homeSubnets)};`,
    '',
    '  const tsNode = {',
    '    name: "tailscale",',
    '    type: "tailscale",',
    '    "state-dir": "./tailscale",',
    '    ephemeral: false,',
    '    udp: true,',
    '    "accept-routes": true,',
    '  };',
    '  if (TS_AUTH_KEY) tsNode["auth-key"] = TS_AUTH_KEY;',
    '  if (TS_TAGS.length) tsNode["advertise-tags"] = TS_TAGS;',
    '',
    '  config.proxies = [tsNode, ...(config.proxies || []).filter((p) => p?.name !== "tailscale")];',
    '',
    `  const tsGroup = { name: "内网·TS", type: "select", icon: ${JSON.stringify(TS_GROUP_ICON)}, proxies: ["tailscale", "DIRECT"] };`,
    '  const groups = (config["proxy-groups"] || []).filter((g) => g?.name !== "内网·TS" && g?.name !== "🏠 内网·TS");',
    '  groups.splice(Math.min(1, groups.length), 0, tsGroup);',
    '  config["proxy-groups"] = groups;',
    '',
    '  config.dns = config.dns || {};',
    '  const extraFilters = ["tailscale.com", "+.tailscale.com", "+.tailscale.io", ...DERP_DOMAINS];',
    '  config.dns["fake-ip-filter"] = Array.from(new Set([...(config.dns["fake-ip-filter"] || []), ...extraFilters]));',
    '',
    '  const tsRules = [',
    '    ...DERP_DOMAINS.map((d) => `DOMAIN,${d},DIRECT`),',
    '    ...DERP_IPS.map((ip) => `IP-CIDR,${ip},DIRECT,no-resolve`),',
    '    "IP-CIDR,100.64.0.0/10,内网·TS,no-resolve",',
    '    "IP-CIDR6,fd7a:115c:a1e0::/48,内网·TS,no-resolve",',
    '    "DOMAIN-SUFFIX,ts.net,内网·TS",',
    '    ...HOME_SUBNETS.map((cidr) => `IP-CIDR,${cidr},内网·TS,no-resolve`),',
    '  ];',
    '  config.rules = [...tsRules, ...(config.rules || [])];',
    '  return config;',
    '}',
  ].join('\n');
}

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

export function clientExportCard({request, currentSources = () => []}) {
  const el = makeEl;
  const button = makeButton;
  const card = el('section', {class: 'card glass client-export', 'aria-label': '客户端订阅导出'});
  const message = el('p', {class: 'export-msg', role: 'status'});
  const statusBar = el('div', {class: 'export-status-bar'});
  const content = el('fieldset', {hidden: true});
  const sources = el('div', {class: 'export-sources'});
  const input = (type, attrs = {}) => el('input', {class: type === 'checkbox' ? 'ui-switch' : 'input', type, ...attrs});
  const field = (text, control) => el('label', {class: 'editor-field'}, [el('span', {text}), control]);
  const enabled = input('checkbox', {role: 'switch'});
  const enabledLabel = el('label', {class: 'editor-field editor-check'}, [el('span', {text: '启用导出'}), enabled]);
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
    el('span', {text: '策略组彩色图标（Mihomo / Bettbox 图标）'}),
    includeIcons,
  ]);
  const area = el('textarea', {class: 'input', rows: 14, spellcheck: 'false', 'aria-label': '客户端模板 JSON'});
  const valid = el('span', {class: 'export-valid', 'aria-live': 'polite'});
  const link = input('password', {
    readonly: true,
    autocomplete: 'off',
    'aria-label': '只读订阅链接',
    placeholder: '开启“启用导出”并点击“保存并重建”后生成',
  });
  let rows = [], busy = false, loaded = false;
  const save = button('保存并重建', () => run('save'), {class: 'btn btn-brand'});
  const show = button('显示', () => {
    link.type = link.type === 'text' ? 'password' : 'text';
    show.textContent = link.type === 'text' ? '隐藏' : '显示';
  });
  const copyText = async (target, okText) => {
    if (!target.value) return;
    try { await navigator.clipboard.writeText(target.value); showMessage(okText); }
    catch { target.focus(); target.select(); showMessage(document.execCommand('copy') ? okText : '请手动复制所选内容。'); }
  };
  const copy = button('复制链接', () => copyText(link, '只读链接已复制。'));
  const rotate = button('轮换 Token', async () => {
    if (await confirmAction('旧链接将立即失效，已连接的客户端需要换用新链接。', {title: '轮换只读 Token', accept: '确认轮换', trigger: rotate}))
      run('rotate-token');
  });

  function showMessage(text, failed = false) {
    message.textContent = text;
    message.dataset.error = failed ? 'true' : 'false';
  }
  function check() {
    try {
      parseTemplate(area.value);
      valid.textContent = 'JSON 格式有效';
      valid.dataset.invalid = 'false';
      save.disabled = false;
    } catch (error) {
      valid.textContent = error instanceof SyntaxError ? 'JSON 格式错误，请检查引号、逗号和括号。' : error.message;
      valid.dataset.invalid = 'true';
      save.disabled = true;
    }
  }
  area.oninput = check;

  function presetOptions() {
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

  function fill(config, availableSources = [], {preserveMeta = false} = {}) {
    const {
      schema, enabled: on, profile_name, update_interval_hours,
      rule_provider_proxy, rule_provider_url_prefix, sources: entries = [], ...template
    } = config;
    const prevRows = preserveMeta ? new Map(rows.map(read => { const item = read(); return [item.name, item]; })) : new Map();
    if (!preserveMeta) {
      enabled.checked = Boolean(on);
      profile.value = profile_name || 'Bettbox.yaml';
      interval.value = update_interval_hours ?? 12;
      ruleProxy.value = rule_provider_proxy || '';
      rulePrefix.value = rule_provider_url_prefix || '';
      syncModeControls(config);
    }
    area.value = JSON.stringify(template, null, 2);
    check();
    const merged = entries.map(item => prevRows.get(item?.name) || item);
    const known = new Set(merged.map(item => item?.name));
    for (const name of [...availableSources, ...currentSources()]) {
      if (name && !known.has(name)) {
        known.add(name);
        const existing = prevRows.get(name);
        merged.push(existing || {
          name, enabled: false, prefix: name + '_', order: merged.length, min_nodes: 1,
          exclude_regex: '(?i)剩余流量|到期|官网|Traffic|Expire|Reset',
        });
      }
    }
    sources.replaceChildren();
    if (merged.length) {
      sources.append(el('div', {class: 'export-row export-row-head'}, [
        el('span', {text: '参与导出的订阅源'}),
        el('span', {text: '节点前缀'}),
        el('span', {text: '最少节点阈值'}),
      ]));
    }
    rows = merged.map(row => {
      const active = input('checkbox', {'aria-label': '使用 ' + row.name});
      const prefix = input('text');
      const min = input('number', {min: 1});
      active.checked = row.enabled !== false;
      prefix.value = row.prefix ?? '';
      min.value = row.min_nodes ?? 1;
      sources.append(el('div', {class: 'export-row'}, [
        el('label', {}, [active, document.createTextNode(row.name)]),
        field('前缀', prefix),
        field('最少节点', min),
      ]));
      return () => ({...row, enabled: active.checked, prefix: prefix.value, min_nodes: Number(min.value)});
    });
    sources.hidden = !merged.length;
  }

  function report(data) {
    const s = data.status || {};
    const badge = el('span', {class: 'badge', text: s.enabled ? '下发已启用' : '未启用下发'});
    badge.dataset.tone = s.enabled ? 'good' : 'muted';
    const meta = el('span', {text: (s.nodes || 0) + ' 个节点 · ' + (s.built_at ? '最近构建 ' + new Date(s.built_at * 1000).toLocaleString() : '尚未构建')});
    statusBar.replaceChildren(badge, meta);
    if (s.error) statusBar.append(el('span', {class: 'export-status-error', text: '最近失败：' + s.error}));
    link.type = 'password'; show.textContent = '显示';
    link.value = data.token ? location.origin + '/sub/client?token=' + encodeURIComponent(data.token) : '';
    copy.disabled = show.disabled = !link.value;
  }

  async function run(action) {
    if (busy) return;
    busy = true; content.disabled = true; showMessage('正在处理…');
    try {
      const payload = action === 'save' ? {
        ...parseTemplate(area.value), schema: 1, enabled: enabled.checked,
        profile_name: profile.value.trim(), update_interval_hours: Number(interval.value),
        rule_provider_proxy: ruleProxy.value.trim(), rule_provider_url_prefix: rulePrefix.value.trim(),
        sources: rows.map(read => read()),
      } : action === 'preset' ? presetOptions() : action ? {} : undefined;
      const data = await request('client-export' + (action && action !== 'save' ? '/' + action : ''), payload);
      if (!action || action === 'preset' || action === 'save') {
        fill(data.config, data.available_sources || [], {preserveMeta: action === 'preset' && loaded});
      }
      if (action !== 'preset') report(data);
      loaded = true; content.hidden = false;
      showMessage(action === 'preset' ? '已按当前模式与图标选项载入推荐模板，点击“保存并重建”生效。' : action ? '操作完成。' : '');
    } catch (error) {
      showMessage(error.message + (error.code ? ' (' + error.code + ')' : ''), true);
      if (action === 'save' || action === 'build') {
        try { report(await request('client-export')); } catch {}
      }
    } finally { busy = false; content.disabled = false; }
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
    tsTagField.hidden = tsMode.value !== 'oauth';
    tsScript.textContent = buildBettboxTsOverride({
      mode: tsMode.value, tag: tsTag.value, subnets: tsSubnets.value,
      derpDomains: tsDerpDomains.value, derpIps: tsDerpIps.value,
    });
    const replacements = computeBypassCidrs(tsSubnets.value);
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
  refreshTsScript();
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
  const tsSteps = el('ol', {class: 'export-steps'}, [
    el('li', {text: '客户端安装 Bettbox Standard 版，导入上方只读订阅链接（订阅中不含 Tailscale 私钥）。'}),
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
  const modePanel = el('div', {class: 'export-mode-panel'}, [
    el('div', {class: 'export-mode-head'}, [
      el('strong', {text: '测速与分组模式'}),
      button('按此选项生成模板', () => run('preset'), {class: 'btn btn-sm'}),
    ]),
    el('p', {class: 'export-hint', text: '标准 Mihomo 客户端不带网关智能测速；将单订阅子组设为「自动测速（url-test）」后，Bettbox 的「智能接管」会自动接管优选与故障切换。'}),
    el('div', {class: 'export-grid'}, [
      field('地区组模式', regionMode),
      field('单订阅子组模式', subMode),
      field('测速间隔（秒）', probeInterval),
      field('测速容差（ms）', probeTolerance),
    ]),
    includeIconsLabel,
  ]);

  const head = el('div', {class: 'export-head'}, [
    el('div', {}, [
      el('h2', {text: '客户端订阅导出（Bettbox / Mihomo）'}),
      el('p', {class: 'subtext', text: '复用网关已缓存的订阅节点，自动生成含地区分组、.mrs 分流规则与策略组图标的标准 Mihomo 订阅。'}),
    ]),
    enabledLabel,
  ]);

  content.append(
    statusBar,
    linkBox,
    modePanel,
    el('div', {class: 'export-grid'}, [
      field('配置文件名', profile), field('刷新间隔（小时）', interval),
      field('规则集下载代理（可选）', ruleProxy), field('规则集镜像前缀（可选）', rulePrefix),
    ]),
    sources,
    el('details', {class: 'export-template'}, [el('summary', {text: '高级：DNS、策略组与 .mrs 分流模板（JSON）'}), area]),
    tsGuide,
    actions(button('套用推荐预设', () => run('preset')), valid, button('立即重建', () => run('build'), {title: '使用已保存的配置重建'}), save),
  );
  card.append(head, message, content);

  return {
    node: card,
    ensureLoaded(force = false) {
      if (!loaded || force) void run();
    },
    hideToken() {
      link.type = 'password';
      show.textContent = '显示';
    },
  };
}
