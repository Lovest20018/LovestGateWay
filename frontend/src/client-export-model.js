import {replaceRuleTarget, isIpv4, isIpv6, isIpv4Cidr, isIpv6Cidr, parseRuleLine, formatRuleLine, validateStructuredRule, parseBatchPaste, NO_RESOLVE_TYPES} from './editor-rules.js';

export const ICON_BASE = 'https://cdn.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/';
export const MRS_BASE = 'https://cdn.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/';
export const DEFAULT_EXCLUDE_REGEX = '(?i)剩余流量|到期|官网|Traffic|Expire|Reset';
export const DEFAULT_PROBE_URL = 'https://www.gstatic.com/generate_204';
export const TS_GROUP_ICON = ICON_BASE + 'Server.png';

export const BUILTIN_CLIENT_TARGETS = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'];

export const ICON_PRESETS = [
  {label: '节点选择', file: 'Rocket.png'},
  {label: '香港', file: 'Hong_Kong.png'},
  {label: '美国', file: 'United_States.png'},
  {label: '日本', file: 'Japan.png'},
  {label: '新加坡', file: 'Singapore.png'},
  {label: '台湾', file: 'Taiwan.png'},
  {label: '韩国', file: 'Korea.png'},
  {label: '英国', file: 'United_Kingdom.png'},
  {label: '德国', file: 'Germany.png'},
  {label: '全球', file: 'Global.png'},
  {label: 'AI', file: 'ChatGPT.png'},
  {label: 'YouTube', file: 'YouTube.png'},
  {label: 'Google', file: 'Google_Search.png'},
  {label: 'Disney+', file: 'Disney+.png'},
  {label: 'Telegram', file: 'Telegram.png'},
  {label: 'Microsoft', file: 'Microsoft.png'},
  {label: 'Apple', file: 'Apple.png'},
  {label: 'GitHub', file: 'GitHub.png'},
  {label: 'Netflix', file: 'Netflix.png'},
  {label: 'Spotify', file: 'Spotify.png'},
  {label: '游戏', file: 'Game.png'},
  {label: 'Bilibili', file: 'bilibili.png'},
  {label: 'TikTok', file: 'TikTok.png'},
  {label: 'Twitter', file: 'Twitter.png'},
  {label: 'Emby', file: 'Emby.png'},
  {label: '服务器', file: 'Server.png'},
  {label: '直连', file: 'Direct.png'},
  {label: '广告拦截', file: 'Advertising.png'},
].map(item => ({...item, url: ICON_BASE + item.file}));

export const GROUP_DEFAULT_ICONS = {
  '节点选择': ICON_BASE + 'Rocket.png',
  '香港': ICON_BASE + 'Hong_Kong.png',
  '美国': ICON_BASE + 'United_States.png',
  '日本': ICON_BASE + 'Japan.png',
  '新加坡': ICON_BASE + 'Singapore.png',
  '台湾': ICON_BASE + 'Taiwan.png',
  '韩国': ICON_BASE + 'Korea.png',
  '英国': ICON_BASE + 'United_Kingdom.png',
  '德国': ICON_BASE + 'Germany.png',
  '所有节点': ICON_BASE + 'Global.png',
  '自建': ICON_BASE + 'Server.png',
  'AI': ICON_BASE + 'ChatGPT.png',
  'YouTube': ICON_BASE + 'YouTube.png',
  'Google': ICON_BASE + 'Google_Search.png',
  'Disney': ICON_BASE + 'Disney+.png',
  'Telegram': ICON_BASE + 'Telegram.png',
  'Microsoft': ICON_BASE + 'Microsoft.png',
  'Apple': ICON_BASE + 'Apple.png',
  'GitHub': ICON_BASE + 'GitHub.png',
  'Netflix': ICON_BASE + 'Netflix.png',
  'Spotify': ICON_BASE + 'Spotify.png',
  '游戏': ICON_BASE + 'Game.png',
  'Emby': ICON_BASE + 'Emby.png',
  '广告拦截': ICON_BASE + 'Advertising.png',
};

export const REGION_PRESETS = [
  {name: '香港', regex: '(?i)香港|港澳|HK|Hong Kong|🇭🇰', icon: ICON_BASE + 'Hong_Kong.png'},
  {name: '美国', regex: '(?i)美国|美國|美|US|USA|United States|Seattle|San Jose|Los Angeles|LAX|🇺🇸', icon: ICON_BASE + 'United_States.png'},
  {name: '日本', regex: '(?i)日本|JP|Japan|🇯🇵', icon: ICON_BASE + 'Japan.png'},
  {name: '新加坡', regex: '(?i)新加坡|狮城|SG|Singapore|🇸🇬', icon: ICON_BASE + 'Singapore.png'},
  {name: '台湾', regex: '(?i)台湾|台灣|台北|TW|Taiwan|🇹🇼', icon: ICON_BASE + 'Taiwan.png'},
  {name: '韩国', regex: '(?i)韩国|韓國|首尔|KR|Korea|🇰🇷', icon: ICON_BASE + 'Korea.png'},
  {name: '英国', regex: '(?i)英国|英國|伦敦|UK|GB|Britain|United Kingdom|🇬🇧', icon: ICON_BASE + 'United_Kingdom.png'},
  {name: '德国', regex: '(?i)德国|德國|法兰克福|DE|Germany|🇩🇪', icon: ICON_BASE + 'Germany.png'},
  {name: '自建', regex: '(?i)自建|家宽|专线|VPS|Self', icon: ICON_BASE + 'Server.png'},
];

export const POLICY_PRESETS = [
  {name: 'Apple', icon: ICON_BASE + 'Apple.png', preferDirect: true, mrsKeys: ['apple']},
  {name: 'GitHub', icon: ICON_BASE + 'GitHub.png', mrsKeys: ['github']},
  {name: 'Netflix', icon: ICON_BASE + 'Netflix.png', mrsKeys: ['netflix', 'netflix_ip']},
  {name: 'Spotify', icon: ICON_BASE + 'Spotify.png', mrsKeys: ['spotify']},
  {name: '游戏', icon: ICON_BASE + 'Game.png', mrsKeys: ['steam']},
  {name: 'Emby', icon: ICON_BASE + 'Emby.png', mrsKeys: []},
  {name: 'TikTok', icon: ICON_BASE + 'TikTok.png', mrsKeys: ['tiktok']},
  {name: 'Twitter', icon: ICON_BASE + 'Twitter.png', mrsKeys: ['twitter']},
];

export const MRS_CATALOG = [
  {key: 'private', label: '私有/局域网域名', behavior: 'domain', tag: 'private', defaultTarget: 'DIRECT'},
  {key: 'private_ip', label: '私有/局域网 IP', behavior: 'ipcidr', tag: 'private', defaultTarget: 'DIRECT'},
  {key: 'ads', label: '广告与追踪拦截', behavior: 'domain', tag: 'category-ads-all', defaultTarget: '广告拦截'},
  {key: 'ai', label: 'AI 服务（非大陆）', behavior: 'domain', tag: 'category-ai-!cn', defaultTarget: 'AI'},
  {key: 'openai', label: 'OpenAI / ChatGPT', behavior: 'domain', tag: 'openai', defaultTarget: 'AI'},
  {key: 'youtube', label: 'YouTube', behavior: 'domain', tag: 'youtube', defaultTarget: 'YouTube'},
  {key: 'google', label: 'Google 域名', behavior: 'domain', tag: 'google', defaultTarget: 'Google'},
  {key: 'google_ip', label: 'Google IP', behavior: 'ipcidr', tag: 'google', defaultTarget: 'Google'},
  {key: 'disney', label: 'Disney+', behavior: 'domain', tag: 'disney', defaultTarget: 'Disney'},
  {key: 'telegram', label: 'Telegram 域名', behavior: 'domain', tag: 'telegram', defaultTarget: 'Telegram'},
  {key: 'telegram_ip', label: 'Telegram IP', behavior: 'ipcidr', tag: 'telegram', defaultTarget: 'Telegram'},
  {key: 'microsoft', label: 'Microsoft', behavior: 'domain', tag: 'microsoft', defaultTarget: 'Microsoft'},
  {key: 'onedrive', label: 'OneDrive', behavior: 'domain', tag: 'onedrive', defaultTarget: 'Microsoft'},
  {key: 'apple', label: 'Apple 服务', behavior: 'domain', tag: 'apple', defaultTarget: 'DIRECT'},
  {key: 'apple_cn', label: 'Apple 中国区', behavior: 'domain', tag: 'apple-cn', defaultTarget: 'DIRECT'},
  {key: 'github', label: 'GitHub', behavior: 'domain', tag: 'github', defaultTarget: '节点选择'},
  {key: 'netflix', label: 'Netflix 域名', behavior: 'domain', tag: 'netflix', defaultTarget: '节点选择'},
  {key: 'netflix_ip', label: 'Netflix IP', behavior: 'ipcidr', tag: 'netflix', defaultTarget: '节点选择'},
  {key: 'spotify', label: 'Spotify', behavior: 'domain', tag: 'spotify', defaultTarget: '节点选择'},
  {key: 'steam', label: 'Steam', behavior: 'domain', tag: 'steam', defaultTarget: 'DIRECT'},
  {key: 'bilibili', label: 'Bilibili', behavior: 'domain', tag: 'bilibili', defaultTarget: 'DIRECT'},
  {key: 'tiktok', label: 'TikTok', behavior: 'domain', tag: 'tiktok', defaultTarget: '节点选择'},
  {key: 'twitter', label: 'Twitter / X', behavior: 'domain', tag: 'twitter', defaultTarget: '节点选择'},
  {key: 'geolocation_not_cn', label: '海外常见域名 (!cn)', behavior: 'domain', tag: 'geolocation-!cn', defaultTarget: '节点选择'},
  {key: 'cn_domain', label: '中国大陆域名', behavior: 'domain', tag: 'cn', defaultTarget: 'DIRECT'},
  {key: 'cn_ip', label: '中国大陆 IP', behavior: 'ipcidr', tag: 'cn', defaultTarget: 'DIRECT'},
];

export const CLIENT_RULE_TYPES = [
  {value: 'DOMAIN-SUFFIX', label: '域名后缀', placeholder: '如 example.com'},
  {value: 'DOMAIN', label: '完整域名', placeholder: '如 api.example.com'},
  {value: 'DOMAIN-KEYWORD', label: '域名关键词', placeholder: '如 company'},
  {value: 'DOMAIN-WILDCARD', label: '通配域名', placeholder: '如 *.lan.example.com'},
  {value: 'IP-CIDR', label: 'IPv4 网段', placeholder: '如 10.20.0.0/16', noResolve: true},
  {value: 'IP-CIDR6', label: 'IPv6 网段', placeholder: '如 fd00::/8', noResolve: true},
  {value: 'PROCESS-NAME', label: '进程名', placeholder: '如 Tailscale.exe'},
  {value: 'DST-PORT', label: '目标端口', placeholder: '如 22 或 8000-8080'},
];

export const RECOMMENDED_FAKE_IP_FILTERS = [
  '*.lan', '*.local', '*.localdomain', '*.home.arpa', 'localhost',
  '+.msftconnecttest.com', '+.msftncsi.com', 'time.*.com', 'ntp.*.com',
  '+.pool.ntp.org', '+.stun.*.*', '+.stun.*.*.*',
  'connectivitycheck.gstatic.com', '+.connectivitycheck.gstatic.com',
  'connectivitycheck.android.com', 'clients3.google.com',
  'captive.apple.com', '*.d2d.samsung.com', 'conn.samsung.com',
  '+.samsungqbe.com', 'connect.rom.miui.com', 'wifi.vivo.com.cn',
  'connectivitycheck.platform.hicloud.com',
  'tailscale.com', '+.tailscale.com', '+.tailscale.io',
];

export function splitCsv(text) {
  return String(text || '').split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
}

export function parseTemplate(text) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || !Array.isArray(value.proxy_groups) || !Array.isArray(value.rules) ||
    !value.rules.every(rule => typeof rule === 'string') || !value.rule_providers || Array.isArray(value.rule_providers) ||
    typeof value.rule_providers !== 'object' || !value.dns || typeof value.dns !== 'object' || Array.isArray(value.dns))
    throw Error('请检查 dns、proxy_groups、rule_providers 和 rules 的类型。');
  if (value.proxy_groups.some(g => !g?.name || !['select', 'fallback', 'url-test'].includes(g.type)))
    throw Error('策略组需要名称，类型可选 select、fallback 或 url-test。');
  if (Object.keys(value).some(key => !['dns','proxy_groups','rule_providers','rules'].includes(key)))
    throw Error('模板仅包含 dns、proxy_groups、rule_providers 和 rules。请在基础下发区修改其他设置。');
  if (value.proxy_groups.some(g => typeof g.name !== 'string' ||
      (g.proxies !== undefined && !Array.isArray(g.proxies)) ||
      (g.source_filter?.sources !== undefined && !Array.isArray(g.source_filter.sources))))
    throw Error('请检查策略组名称、成员及来源列表。');
  return value;
}

export function inferPresetOptions(config) {
  const groups = Array.isArray(config?.proxy_groups) ? config.proxy_groups : [];
  const subGroup = groups.find(g => g?.hidden && g?.source_filter);
  const regionGroup = groups.find(g => g?.optional && !g?.hidden && !g?.source_filter);
  const interval = [subGroup?.interval, regionGroup?.interval].find(v => Number.isInteger(v) && v >= 30) ?? 300;
  const tolerance = [subGroup?.tolerance, regionGroup?.tolerance].find(v => Number.isInteger(v) && v >= 0) ?? 50;
  return {
    region_mode: ['fallback', 'url-test', 'select'].includes(regionGroup?.type) ? regionGroup.type : 'fallback',
    sub_mode: ['url-test', 'fallback', 'select'].includes(subGroup?.type) ? subGroup.type : 'url-test',
    interval,
    tolerance,
    include_icons: groups.length ? groups.some(g => typeof g?.icon === 'string' && g.icon.trim() !== '') : true,
  };
}

export function mergeSources(configSources = [], availableSources = []) {
  const merged = [...configSources]
    .filter(item => item && typeof item.name === 'string' && item.name.trim())
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((item, idx) => ({
      exclude_regex: DEFAULT_EXCLUDE_REGEX,
      min_nodes: 1,
      prefix: item.name + '_',
      enabled: true,
      ...item,
      order: idx,
    }));
  const known = new Set(merged.map(item => item.name));
  for (const name of availableSources) {
    if (name && !known.has(name)) {
      known.add(name);
      merged.push({
        name,
        enabled: false,
        prefix: name + '_',
        order: merged.length,
        min_nodes: 1,
        exclude_regex: DEFAULT_EXCLUDE_REGEX,
      });
    }
  }
  return merged;
}

export function isManagedSubGroup(group) {
  return Boolean(group?.hidden && group?.source_filter);
}

export function classifyGroups(config) {
  const groups = Array.isArray(config?.proxy_groups) ? config.proxy_groups : [];
  const hiddenMap = new Map();
  for (const g of groups) {
    if (isManagedSubGroup(g)) hiddenMap.set(g.name, g);
  }
  const regionGroups = [];
  const policyGroups = [];
  for (const g of groups) {
    if (isManagedSubGroup(g)) continue;
    const members = Array.isArray(g.proxies) ? g.proxies : [];
    const hasHiddenChildren = members.length > 0 && members.every(m => hiddenMap.has(m));
    const isRegion = Boolean(g.source_filter || hasHiddenChildren);
    if (isRegion) {
      const children = hasHiddenChildren ? members.map(m => hiddenMap.get(m)) : [];
      regionGroups.push({group: g, splitBySource: hasHiddenChildren, children});
    } else {
      policyGroups.push(g);
    }
  }
  return {regionGroups, policyGroups, hiddenMap};
}

export function visibleGroupNames(config) {
  const {regionGroups, policyGroups} = classifyGroups(config);
  return [...policyGroups.map(g => g.name), ...regionGroups.map(r => r.group.name)];
}

export function moveSource(config, index, delta) {
  const sources = config.sources || [];
  const next = index + delta;
  if (index < 0 || next < 0 || index >= sources.length || next >= sources.length) return false;
  [sources[index], sources[next]] = [sources[next], sources[index]];
  sources.forEach((s, i) => { s.order = i; });
  // Reorder managed per-source child groups inside region groups to match new source priority.
  const orderMap = new Map(sources.map((s, i) => [s.name, i]));
  const {regionGroups, hiddenMap} = classifyGroups(config);
  for (const {group, splitBySource} of regionGroups) {
    if (!splitBySource) continue;
    group.proxies.sort((a, b) => {
      const sa = hiddenMap.get(a)?.source_filter?.sources?.[0];
      const sb = hiddenMap.get(b)?.source_filter?.sources?.[0];
      return (orderMap.get(sa) ?? 999) - (orderMap.get(sb) ?? 999);
    });
  }
  return true;
}

export function normalizeGroupProbeFields(group, {interval = 300, tolerance = 50, isSub = false} = {}) {
  if (group.type === 'select') {
    delete group.url;
    delete group.interval;
    delete group.lazy;
    delete group.tolerance;
    delete group.max_failed_times;
    delete group['max-failed-times'];
    return;
  }
  group.url = group.url || DEFAULT_PROBE_URL;
  group.lazy = group.lazy ?? true;
  group.interval = Number.isInteger(group.interval) && group.interval >= 30 ? group.interval : interval;
  if (isSub) {
    group.max_failed_times = Number.isInteger(group.max_failed_times) && group.max_failed_times >= 1
      ? group.max_failed_times : 3;
  }
  if (group.type === 'url-test') {
    group.tolerance = Number.isInteger(group.tolerance) && group.tolerance >= 0 ? group.tolerance : tolerance;
  } else {
    delete group.tolerance;
  }
}

export function followsSources(config, {group, children}) {
  if (typeof group.follow_sources === 'boolean') return group.follow_sources;
  const selected = new Set(children.flatMap(c => c.source_filter.sources || []));
  return config.sources.every(s => s.enabled === false || selected.has(s.name));
}

export function setSourceEnabled(config, row, enabled) {
  for (const entry of classifyGroups(config).regionGroups) {
    const {group, children, splitBySource} = entry;
    if (!splitBySource) {
      if (enabled && group.follow_sources && group.source_filter && !group.proxies?.length) {
        const opts = inferPresetOptions(config);
        syncRegionGroup(config, group.name, {splitBySource:true, ...group,
          includeRegex:group.source_filter.include_regex, excludeRegex:group.source_filter.exclude_regex,
          subMode:opts.sub_mode, subInterval:opts.interval, subTolerance:opts.tolerance});
      }
      continue;
    }
    group.follow_sources = followsSources(config, entry);
    if (!enabled || !group.follow_sources || children.some(c => c.source_filter.sources?.includes(row.name))) continue;
    const child = structuredClone(children[0]);
    child.name = group.name + ' · ' + row.name;
    child.source_filter.sources = [row.name];
    config.proxy_groups.splice(config.proxy_groups.indexOf(group), 0, child);
    const position = children.findIndex(c => config.sources.findIndex(s => s.name === c.source_filter.sources?.[0]) > config.sources.indexOf(row));
    group.proxies.splice(position < 0 ? group.proxies.length : position, 0, child.name);
  }
  row.enabled = enabled;
}

export function syncRegionGroup(config, groupName, settings) {
  const groups = config.proxy_groups || [];
  const idx = groups.findIndex(g => g.name === groupName);
  if (idx < 0) return false;
  const outer = groups[idx];
  const {
    type = outer.type,
    icon = outer.icon || '',
    splitBySource = false,
    sources = [],
    includeRegex = '',
    excludeRegex = '',
    sortRegions = false,
    interval = 300,
    tolerance = 50,
    subMode = 'url-test',
    subInterval = 300,
    subTolerance = 50,
  } = settings;

  // Identify old hidden sub-groups owned exclusively by this outer group.
  const oldChildren = new Set((outer.proxies || []).filter(name => {
    const child = groups.find(g => g.name === name);
    return isManagedSubGroup(child);
  }));
  const kept = groups.filter(g => !oldChildren.has(g.name));
  const outerIdx = kept.indexOf(outer);

  outer.type = type;
  if (icon && icon.trim()) outer.icon = icon.trim();
  else delete outer.icon;
  normalizeGroupProbeFields(outer, {interval, tolerance, isSub: false});
  if (outer.type === 'fallback' || outer.type === 'url-test') {
    outer.interval = interval;
  }
  if (outer.type === 'url-test') {
    outer.tolerance = tolerance;
  }

  if (splitBySource) {
    outer.follow_sources = !sources.length;
    delete outer.source_filter;
    outer.optional = true;
    const sourceNames = [...(config.sources || [])]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(s => s.name);
    const activeSources = sources.length ? sourceNames.filter(n => sources.includes(n)) : sourceNames;
    if (!activeSources.length) outer.source_filter = {include_regex:includeRegex, exclude_regex:excludeRegex};
    const newChildren = [];
    const childNames = [];
    for (const srcName of activeSources) {
      const existing = groups.find(g => oldChildren.has(g.name) && g.source_filter.sources?.length === 1 &&
        g.source_filter.sources[0] === srcName);
      if (existing) {
        childNames.push(existing.name);
        newChildren.push(existing);
        continue;
      }
      const childName = `${outer.name} · ${srcName}`;
      childNames.push(childName);
      const filter = {sources: [srcName]};
      if (includeRegex) filter.include_regex = includeRegex;
      if (excludeRegex) filter.exclude_regex = excludeRegex;
      const child = {
        name: childName,
        type: subMode,
        hidden: true,
        source_filter: filter,
      };
      normalizeGroupProbeFields(child, {interval: subInterval, tolerance: subTolerance, isSub: true});
      if (subMode === 'fallback' || subMode === 'url-test') child.interval = subInterval;
      if (subMode === 'url-test') child.tolerance = subTolerance;
      newChildren.push(child);
    }
    outer.proxies = childNames;
    kept.splice(outerIdx, 0, ...newChildren);
  } else {
    delete outer.follow_sources;
    delete outer.proxies;
    const filter = {};
    if (sources.length) filter.sources = [...sources];
    if (includeRegex) filter.include_regex = includeRegex;
    if (excludeRegex) filter.exclude_regex = excludeRegex;
    if (sortRegions) filter.sort_regions = true;
    outer.source_filter = filter;
    if (!sortRegions) outer.optional = true;
    else delete outer.optional;
  }

  config.proxy_groups = kept;
  return true;
}

export function renameGroup(config, oldName, rawNewName) {
  const newName = String(rawNewName || '').trim();
  if (!newName || newName === oldName) return {ok: false, error: '名称未变化或为空。'};
  if (/[\r\n,]/.test(newName)) return {ok: false, error: '策略组名称不能包含逗号或换行符。'};
  if (BUILTIN_CLIENT_TARGETS.includes(newName)) return {ok: false, error: `「${newName}」为内置策略名称。`};
  const groups = config.proxy_groups || [];
  if (groups.some(g => g.name === newName)) return {ok: false, error: `已存在名为「${newName}」的策略组。`};
  const target = groups.find(g => g.name === oldName);
  if (!target) return {ok: false, error: '未找到目标策略组。'};

  // Rename owned hidden sub-groups first.
  const subRenames = new Map([[oldName, newName]]);
  for (const childName of target.proxies || []) {
    const child = groups.find(g => g.name === childName);
    if (isManagedSubGroup(child) && child.name.startsWith(oldName + ' · ')) {
      const nextChild = newName + child.name.slice(oldName.length);
      if (!groups.some(g => g.name === nextChild)) {
        subRenames.set(child.name, nextChild);
        child.name = nextChild;
      }
    }
  }
  target.name = newName;

  for (const g of groups) {
    if (Array.isArray(g.proxies)) {
      g.proxies = g.proxies.map(m => subRenames.get(m) || m);
    }
  }
  if (subRenames.has(config.rule_provider_proxy)) config.rule_provider_proxy = subRenames.get(config.rule_provider_proxy);
  for (const provider of Object.values(config.rule_providers || {})) {
    if (subRenames.has(provider?.proxy)) provider.proxy = subRenames.get(provider.proxy);
  }
  config.rules = (config.rules || []).map(line => {
    const target = getClientRuleTarget(line);
    return subRenames.has(target) ? replaceRuleTarget(line, subRenames.get(target)) : line;
  });
  return {ok: true};
}

function replaceClientRuleTarget(line, oldTarget, newTarget) {
  return getClientRuleTarget(line) === oldTarget ? replaceRuleTarget(line, newTarget) : line;
}

export function getClientRuleTarget(line) {
  const parsed = parseRuleLine(line);
  return parsed.invalid ? '' : parsed.target;
}

export function countRulesTargeting(config, groupName) {
  return (config.rules || []).filter(line => getClientRuleTarget(line) === groupName).length;
}

export function deleteGroup(config, groupName, {migrateTarget = 'DIRECT', deleteRules = false} = {}) {
  const groups = config.proxy_groups || [];
  const target = groups.find(g => g.name === groupName);
  if (!target) return false;
  const toRemove = new Set([groupName]);
  for (const childName of target.proxies || []) {
    const child = groups.find(g => g.name === childName);
    if (isManagedSubGroup(child)) toRemove.add(child.name);
  }
  config.proxy_groups = groups.filter(g => !toRemove.has(g.name));
  for (const g of config.proxy_groups) {
    if (Array.isArray(g.proxies)) {
      g.proxies = g.proxies.filter(m => !toRemove.has(m));
    }
  }
  if (toRemove.has(config.rule_provider_proxy)) config.rule_provider_proxy = '';
  for (const provider of Object.values(config.rule_providers || {})) {
    if (toRemove.has(provider?.proxy)) delete provider.proxy;
  }
  const fallback = migrateTarget && migrateTarget !== groupName ? migrateTarget : 'DIRECT';
  const nextRules = [];
  for (const line of config.rules || []) {
    const t = getClientRuleTarget(line);
    if (!toRemove.has(t)) {
      nextRules.push(line);
      continue;
    }
    const isMatch = line.trim().toUpperCase().startsWith('MATCH,');
    if (deleteRules && !isMatch) continue;
    nextRules.push(replaceClientRuleTarget(line, t, fallback));
  }
  config.rules = nextRules;
  return true;
}

export function moveVisibleGroup(config, kind, name, delta) {
  const {regionGroups, policyGroups} = classifyGroups(config);
  const list = kind === 'region' ? regionGroups.map(r => r.group) : policyGroups;
  const pos = list.findIndex(g => g.name === name);
  const next = pos + delta;
  if (pos < 0 || next < 0 || next >= list.length) return false;
  const a = list[pos], b = list[next];
  const groups = config.proxy_groups;
  const ia = groups.indexOf(a), ib = groups.indexOf(b);
  if (ia < 0 || ib < 0) return false;
  [groups[ia], groups[ib]] = [groups[ib], groups[ia]];
  return true;
}

export function addRegionGroup(config, {name, regex = '', icon = '', splitBySource = true, regionMode = 'fallback', subMode = 'url-test', interval = 300, tolerance = 50, includeIcons = true}) {
  const trimmed = String(name || '').trim();
  if (!trimmed || /[,\r\n]/.test(trimmed) || BUILTIN_CLIENT_TARGETS.includes(trimmed) || (config.proxy_groups || []).some(g => g.name === trimmed)) {
    return {ok: false, error: '地区组名称为空或已存在。'};
  }
  const outer = {name: trimmed, type: regionMode, proxies: [], optional: true};
  if (includeIcons && (icon || GROUP_DEFAULT_ICONS[trimmed])) {
    outer.icon = icon || GROUP_DEFAULT_ICONS[trimmed];
  }
  const groups = config.proxy_groups || [];
  const allNodesIdx = groups.findIndex(g => g.source_filter?.sort_regions);
  if (allNodesIdx >= 0) groups.splice(allNodesIdx, 0, outer);
  else groups.push(outer);
  config.proxy_groups = groups;
  syncRegionGroup(config, trimmed, {
    type: regionMode,
    icon: outer.icon || '',
    splitBySource,
    sources: [],
    includeRegex: regex,
    excludeRegex: '',
    interval: regionMode === 'fallback' ? Math.min(interval, 120) : interval,
    tolerance,
    subMode,
    subInterval: interval,
    subTolerance: tolerance,
  });
  // Append to main selector group if present so user can select it immediately.
  const main = groups.find(g => g.name === '节点选择');
  if (main && Array.isArray(main.proxies) && !main.proxies.includes(trimmed)) {
    const pos = main.proxies.indexOf(groups.find(g => g.source_filter?.sort_regions)?.name);
    if (pos >= 0) main.proxies.splice(pos, 0, trimmed);
    else main.proxies.push(trimmed);
  }
  return {ok: true};
}

export function addPolicyGroup(config, {name, type = 'select', icon = '', proxies = null, includeIcons = true, mrsKeys = []}) {
  const trimmed = String(name || '').trim();
  if (!trimmed || /[,\r\n]/.test(trimmed) || BUILTIN_CLIENT_TARGETS.includes(trimmed) || (config.proxy_groups || []).some(g => g.name === trimmed)) {
    return {ok: false, error: '策略组名称无效或已存在。'};
  }
  const {regionGroups} = classifyGroups(config);
  const regionNames = regionGroups.filter(r => !r.group.source_filter?.sort_regions).map(r => r.group.name);
  const hasMain = (config.proxy_groups || []).some(g => g.name === '节点选择');
  const allName = regionGroups.find(r => r.group.source_filter?.sort_regions)?.group.name;
  const members = Array.isArray(proxies) && proxies.length
    ? [...proxies]
    : [...(hasMain ? ['节点选择'] : []), ...regionNames, ...(allName ? [allName] : []), 'DIRECT'];
  const group = {name: trimmed, type, proxies: listUnique(members)};
  if (includeIcons && (icon || GROUP_DEFAULT_ICONS[trimmed])) {
    group.icon = icon || GROUP_DEFAULT_ICONS[trimmed];
  }
  normalizeGroupProbeFields(group);
  config.proxy_groups = [...(config.proxy_groups || []), group];
  for (const key of mrsKeys) {
    const spec = MRS_CATALOG.find(item => item.key === key);
    if (spec) enableCatalogRuleSet(config, spec, trimmed);
  }
  return {ok: true};
}

function listUnique(arr) {
  return [...new Set(arr.filter(Boolean))];
}

export function applyModeAndIcons(config, {region_mode = 'fallback', sub_mode = 'url-test', interval = 300, tolerance = 50, include_icons = true}) {
  const {regionGroups, policyGroups} = classifyGroups(config);
  const regionInterval = region_mode === 'fallback' ? Math.min(interval, 120) : interval;
  for (const {group, splitBySource, children} of regionGroups) {
    if (!group.source_filter?.sort_regions) {
      group.type = region_mode;
      normalizeGroupProbeFields(group, {interval: regionInterval, tolerance, isSub: false});
      if (region_mode === 'fallback' || region_mode === 'url-test') group.interval = regionInterval;
      if (region_mode === 'url-test') group.tolerance = tolerance;
    }
    if (splitBySource) {
      for (const child of children) {
        child.type = sub_mode;
        normalizeGroupProbeFields(child, {interval, tolerance, isSub: true});
        if (sub_mode === 'fallback' || sub_mode === 'url-test') child.interval = interval;
        if (sub_mode === 'url-test') child.tolerance = tolerance;
      }
    }
    if (include_icons) {
      if (!group.icon && GROUP_DEFAULT_ICONS[group.name]) group.icon = GROUP_DEFAULT_ICONS[group.name];
    } else {
      delete group.icon;
    }
  }
  for (const g of policyGroups) {
    if (include_icons) {
      if (!g.icon && GROUP_DEFAULT_ICONS[g.name]) g.icon = GROUP_DEFAULT_ICONS[g.name];
    } else {
      delete g.icon;
    }
  }
  return config;
}

export function partitionRules(config) {
  const rules = Array.isArray(config?.rules) ? config.rules : [];
  const customRules = [];
  const ruleSetRules = [];
  let matchIndex = -1;
  let matchTarget = '节点选择';
  rules.forEach((raw, index) => {
    const parsed = parseRuleLine(raw);
    if (parsed.kind === 'MATCH') {
      matchIndex = index;
      matchTarget = parsed.target || 'DIRECT';
    } else if (parsed.kind === 'RULE-SET') {
      ruleSetRules.push({
        index,
        raw,
        key: parsed.payload,
        target: parsed.target,
        noResolve: parsed.extra === 'no-resolve',
        provider: config.rule_providers?.[parsed.payload] || null,
      });
    } else {
      customRules.push({
        index,
        raw,
        kind: parsed.kind,
        payload: parsed.payload,
        target: parsed.target,
        noResolve: parsed.extra === 'no-resolve',
        structured: parsed.structured,
      });
    }
  });
  return {customRules, ruleSetRules, matchIndex, matchTarget};
}

export function setMatchTarget(config, target) {
  const rules = [...(config.rules || [])];
  const idx = rules.findIndex(line => line.trim().toUpperCase().startsWith('MATCH,'));
  const line = `MATCH,${target}`;
  if (idx >= 0) rules[idx] = line;
  else rules.push(line);
  config.rules = rules;
}

function firstRuleSetOrMatchIndex(rules) {
  const idx = rules.findIndex(line => {
    const upper = line.trim().toUpperCase();
    return upper.startsWith('RULE-SET,') || upper.startsWith('MATCH,');
  });
  return idx >= 0 ? idx : rules.length;
}

function maybeAppendFakeIpFilter(config, kind, payload) {
  const host = String(payload || '').trim().toLowerCase();
  if (!host) return;
  let entry = '';
  if (kind === 'DOMAIN') entry = host;
  else if (kind === 'DOMAIN-SUFFIX') entry = '+.' + host.replace(/^\.+/, '');
  else if (kind === 'DOMAIN-WILDCARD') entry = host;
  if (!entry) return;
  config.dns = config.dns || {};
  const list = Array.isArray(config.dns.fake_ip_filter) ? config.dns.fake_ip_filter : [];
  if (!list.includes(entry)) config.dns.fake_ip_filter = [...list, entry];
}

export function addCustomRule(config, {kind, payload, target, noResolve = false, alsoFakeIpFilter = false}) {
  const extra = NO_RESOLVE_TYPES.has(kind) && noResolve ? 'no-resolve' : '';
  const checked = validateStructuredRule({kind, payload, target, extra});
  if (!checked.valid) return {ok: false, error: checked.error || '规则格式无效。'};
  const rules = [...(config.rules || [])];
  if (rules.includes(checked.line)) return {ok: false, error: '该规则已存在。'};
  const insertAt = firstRuleSetOrMatchIndex(rules);
  rules.splice(insertAt, 0, checked.line);
  config.rules = rules;
  if (alsoFakeIpFilter) maybeAppendFakeIpFilter(config, kind, payload);
  return {ok: true, line: checked.line};
}

export function batchAddCustomRules(config, rawText, {target = 'DIRECT', alsoFakeIpFilter = false} = {}) {
  const knownTargets = [...visibleGroupNames(config), ...BUILTIN_CLIENT_TARGETS];
  const parsed = parseBatchPaste(rawText, {knownTargets});
  const rules = [...(config.rules || [])];
  const existing = new Set(rules);
  let insertAt = firstRuleSetOrMatchIndex(rules);
  let added = 0, skipped = 0, invalid = 0;
  for (const item of parsed) {
    if (item.kind === 'MATCH' || item.kind === 'RULE-SET' || item.kind === 'RAW' || item.invalid) {
      invalid++;
      continue;
    }
    const normalized = item.raw.replace(/^-\s+/, '').replace(/^['"]|['"]$/g, '').trim();
    const original = parseRuleLine(normalized);
    const explicit = original.kind === item.kind && !original.invalid && original.target.toLowerCase() !== 'no-resolve' ? original.target : '';
    const lineTarget = explicit || target;
    if (!knownTargets.includes(lineTarget) || item.selected === false) { invalid++; continue; }
    const line = item.preserveRaw
      ? (explicit ? normalized : item.rawTemplate.replace(/__TARGET__$/, () => lineTarget))
      : formatRuleLine({kind: item.kind, payload: item.payload, target: lineTarget, extra: item.extra || ''});
    if (!item.preserveRaw) {
      const check = validateStructuredRule({kind: item.kind, payload: item.payload, target: lineTarget, extra: item.extra || ''});
      if (!check.valid) { invalid++; continue; }
    }
    if (existing.has(line)) { skipped++; continue; }
    existing.add(line);
    rules.splice(insertAt++, 0, line);
    added++;
    if (alsoFakeIpFilter && lineTarget === 'DIRECT' && !item.preserveRaw) maybeAppendFakeIpFilter(config, item.kind, item.payload);
  }
  config.rules = rules;
  return {added, skipped, invalid};
}

export function updateRuleTargetAt(config, ruleIndex, newTarget) {
  const rules = config.rules || [];
  if (ruleIndex < 0 || ruleIndex >= rules.length) return false;
  const oldTarget = getClientRuleTarget(rules[ruleIndex]);
  if (!oldTarget || oldTarget === newTarget) return false;
  rules[ruleIndex] = replaceClientRuleTarget(rules[ruleIndex], oldTarget, newTarget);
  return true;
}

export function moveRuleInPartition(config, indices, pos, delta) {
  const next = pos + delta;
  if (pos < 0 || next < 0 || pos >= indices.length || next >= indices.length) return false;
  const ia = indices[pos], ib = indices[next];
  const rules = config.rules;
  [rules[ia], rules[ib]] = [rules[ib], rules[ia]];
  return true;
}

export function deleteRuleAt(config, ruleIndex) {
  const rules = config.rules || [];
  if (ruleIndex < 0 || ruleIndex >= rules.length) return false;
  const [removed] = rules.splice(ruleIndex, 1);
  const parsed = parseRuleLine(removed);
  if (parsed.kind === 'RULE-SET' && parsed.payload) {
    const stillUsed = rules.some(line => {
      const p = parseRuleLine(line);
      return p.providers.includes(parsed.payload);
    });
    if (!stillUsed && config.rule_providers) {
      delete config.rule_providers[parsed.payload];
    }
  }
  return true;
}

export function enableCatalogRuleSet(config, spec, targetOverride = '') {
  config.rule_providers = config.rule_providers || {};
  const kind = spec.behavior === 'ipcidr' ? 'geoip' : 'geosite';
  const url = spec.url || `${MRS_BASE}${kind}/${spec.tag}.mrs`;
  if (!config.rule_providers[spec.key]) {
    config.rule_providers[spec.key] = {
      type: 'http',
      behavior: spec.behavior,
      format: 'mrs',
      url,
      interval: 86400,
      path: `./ruleset/${spec.key}.mrs`,
    };
  }
  const availableTargets = new Set([...visibleGroupNames(config), ...BUILTIN_CLIENT_TARGETS]);
  const target = targetOverride && availableTargets.has(targetOverride)
    ? targetOverride
    : (availableTargets.has(spec.defaultTarget) ? spec.defaultTarget : 'DIRECT');
  const suffix = spec.behavior === 'ipcidr' ? ',no-resolve' : '';
  const line = `RULE-SET,${spec.key},${target}${suffix}`;
  const rules = [...(config.rules || [])];
  const exists = rules.some(r => {
    const p = parseRuleLine(r);
    return p.kind === 'RULE-SET' && p.payload === spec.key;
  });
  if (!exists) {
    // Insert before cn_domain / cn_ip / MATCH so service rules match before CN fallback.
    let insertAt = rules.findIndex(r => {
      const p = parseRuleLine(r);
      return (p.kind === 'RULE-SET' && (p.payload === 'cn_domain' || p.payload === 'cn_ip')) || p.kind === 'MATCH';
    });
    if (insertAt < 0) insertAt = rules.length;
    rules.splice(insertAt, 0, line);
    config.rules = rules;
  }
  return {ok: true};
}

export function addCustomRuleSet(config, {key, url, behavior = 'domain', target = 'DIRECT'}) {
  const cleanKey = String(key || '').trim();
  const cleanUrl = String(url || '').trim();
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(cleanKey)) {
    return {ok: false, error: '规则集名称仅支持字母、数字、下划线、点或短横线。'};
  }
  if (!/^https?:\/\/\S+\.mrs(\?\S*)?$/i.test(cleanUrl)) {
    return {ok: false, error: '规则集链接必须是 http/https 且以 .mrs 结尾。'};
  }
  if (!['domain', 'ipcidr'].includes(behavior)) {
    return {ok: false, error: '行为类型仅支持 domain 或 ipcidr。'};
  }
  if (config.rule_providers?.[cleanKey]) {
    return {ok: false, error: `规则集「${cleanKey}」已存在。`};
  }
  return enableCatalogRuleSet(config, {key: cleanKey, url: cleanUrl, behavior, defaultTarget: target}, target);
}

export function addFakeIpFilters(config, rawText) {
  const entries = splitCsv(rawText);
  if (!entries.length) return 0;
  config.dns = config.dns || {};
  const list = Array.isArray(config.dns.fake_ip_filter) ? [...config.dns.fake_ip_filter] : [];
  let added = 0;
  for (const item of entries) {
    if (!list.includes(item)) {
      list.push(item);
      added++;
    }
  }
  config.dns.fake_ip_filter = list;
  return added;
}

export function removeFakeIpFilter(config, item) {
  if (!Array.isArray(config?.dns?.fake_ip_filter)) return;
  config.dns.fake_ip_filter = config.dns.fake_ip_filter.filter(v => v !== item);
}

export function mergeRecommendedFakeIpFilters(config) {
  return addFakeIpFilters(config, RECOMMENDED_FAKE_IP_FILTERS.join('\n'));
}

function validUrl(raw, schemes = ['https:', 'http:']) {
  if (typeof raw !== 'string' || /[\s\\#]/.test(raw) || !/^[a-z]+:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    return schemes.includes(u.protocol) && u.hostname && !u.username && !u.password && u.port !== '0';
  } catch { return false; }
}

function validRegex(pattern) {
  if (pattern === undefined) return true;
  if (typeof pattern !== 'string') return false;
  // Check structure in JS; Python re remains authoritative for inline flags.
  try {
    new RegExp(pattern.replace(/^\(\?[aiLmsux]+\)/, '').replace(/\(\?[aiLmsux-]+:/g, '(?:')
      .replace(/\(\?P</g, '(?<'));
    return true;
  } catch { return false; }
}

function checkDns(dns, issues) {
  const bootstrap = ['default_nameserver','direct_nameserver','proxy_server_nameserver'];
  const allowed = [...bootstrap,'listen','fake_ip_range','nameserver','fake_ip_filter'];
  const network = parseIpv4Cidr(dns.fake_ip_range);
  if (!network || !dns.listen || /[\s\x00-\x1f\x7f]/.test(dns.listen) ||
      Object.keys(dns).some(k => !allowed.includes(k))) issues.push('请检查 DNS 字段、监听地址与 Fake-IP 网段。');
  function usable(host) {
    if (!isIpv4(host)) return false;
    const [a,b] = host.split('.').map(Number);
    return a && a !== 127 && a < 224 && !(a === 169 && b === 254) &&
      !(a === 198 && (b === 18 || b === 19)) &&
      (!network || parseIpv4Cidr(host + '/' + network[1])[0] !== network[0]);
  }
  function encrypted(raw) {
    const clean = raw.split('#')[0];
    if (!validUrl(clean, ['https:', 'tls:'])) return false;
    const host = new URL(clean).hostname.toLowerCase().replace(/\.$/, '');
    return isIpv4(host) ? usable(host) : !['localhost','paopaogateway.dns'].includes(host) &&
      /[a-z]/.test(host) && host.length <= 253 && host.split('.').every(p => /^[a-z0-9_-]{1,63}$/.test(p));
  }
  for (const key of [...bootstrap, 'nameserver']) {
    const list = dns[key];
    if (!Array.isArray(list) || !list.length || !list.every(v => typeof v === 'string' &&
        (usable(v) || (key === 'nameserver' && encrypted(v)))))
      issues.push(key + ' 至少需要一个有效的 IPv4 地址' + (key === 'nameserver' ? '或 DoH / DoT 地址。' : '。'));
  }
  if (dns.fake_ip_filter !== undefined && (!Array.isArray(dns.fake_ip_filter) ||
      dns.fake_ip_filter.some(v => typeof v !== 'string' || !v.trim()))) issues.push('请检查 Fake-IP 跳过名单。');
}

export function validateExportConfig(config) {
  const issues = [];
  if (!config || typeof config !== 'object') return ['配置结构为空。'];
  const groups = Array.isArray(config.proxy_groups) ? config.proxy_groups : [];
  const names = new Set();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(config.profile_name || '') || config.profile_name.includes('..'))
    issues.push('文件名以英文字母或数字开头，仅支持字母、数字、点、短横线和下划线，不能含连续的点。');
  const hours = config.update_interval_hours;
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) issues.push('刷新间隔应为 1 至 168 的整数。');
  if (config.rule_provider_url_prefix && !validUrl(config.rule_provider_url_prefix)) issues.push('镜像前缀需要完整的 HTTP 或 HTTPS 地址。');
  const sources = config.sources || [];
  if (config.enabled && !sources.some(row => row.enabled !== false)) issues.push('启用下发前至少选择一个订阅源。');
  for (const row of sources) {
    if (!Number.isInteger(row.min_nodes) || row.min_nodes < 1) issues.push(row.name + ' 的最少节点数必须是正整数。');
    if (!validRegex(row.exclude_regex)) issues.push(row.name + ' 的排除正则无效。');
  }
  checkDns(config.dns || {}, issues);
  for (const g of groups) {
    if (!g?.name?.trim()) issues.push('存在未命名的策略组。');
    else if (names.has(g.name)) issues.push(`策略组「${g.name}」重名。`);
    else names.add(g.name);
    if (!['select', 'fallback', 'url-test'].includes(g?.type)) {
      issues.push(`策略组「${g?.name || '?'}」模式无效。`);
    }
    if (BUILTIN_CLIENT_TARGETS.includes(g.name) || /[,\r\n]/.test(g.name)) issues.push('策略组名称不能是内置策略或含逗号、换行符。');
    if (!validRegex(g.source_filter?.include_regex) || !validRegex(g.source_filter?.exclude_regex))
      issues.push(g.name + ' 的正则语法有误。');
    if ((g.icon && !validUrl(g.icon)) || (g.url !== undefined && !validUrl(g.url))) issues.push(g.name + ' 的图标或测速地址无效。');
    for (const key of ['interval','tolerance','max_failed_times']) {
      if (key in g && (!Number.isInteger(g[key]) || g[key] < (key === 'tolerance' ? 0 : 1)))
        issues.push(g.name + ' 的 ' + key + ' 需要有效整数。');
    }
  }
  const validTargets = new Set([...names, ...BUILTIN_CLIENT_TARGETS]);
  for (const g of groups) {
    if (!g.source_filter && !g.optional && !g.proxies?.length) issues.push(g.name + ' 至少需要一个成员。');
    for (const member of g.proxies || []) if (!validTargets.has(member)) issues.push(g.name + ' 的成员不存在：' + member);
  }
  for (const [key,p] of Object.entries(config.rule_providers || {})) {
    if (!p || p.type !== 'http' || p.format !== 'mrs' || !['ipcidr','domain'].includes(p.behavior) ||
        !validUrl(p.url) || !new URL(p.url).pathname.endsWith('.mrs') ||
        ('interval' in p && (!Number.isInteger(p.interval) || p.interval < 1)) ||
        ('path' in p && (typeof p.path !== 'string' || !p.path || /[:\\\x00-\x1f]|^\//.test(p.path) || p.path.split('/').includes('..'))) ||
        (!config.rule_provider_proxy && p.proxy && !validTargets.has(p.proxy))) issues.push('规则集 ' + key + ' 配置无效，请检查地址、代理、路径和间隔。');
  }
  const graph = new Map(groups.map(g => [g.name, g.proxies || []]));
  const visiting = new Set(), visited = new Set();
  function visit(name) {
    if (visited.has(name) || !graph.has(name)) return;
    if (visiting.has(name)) {
      issues.push('策略组存在循环引用：' + [...visiting, name].join(' → '));
      return;
    }
    visiting.add(name);
    for (const member of graph.get(name)) visit(member);
    visiting.delete(name);
    visited.add(name);
  }
  for (const name of graph.keys()) visit(name);
  const rules = Array.isArray(config.rules) ? config.rules : [];
  let hasMatch = false;
  for (const line of rules) {
    const t = getClientRuleTarget(line);
    if (!t || !validTargets.has(t)) {
      issues.push(`规则「${line}」指向了不存在的目标「${t || '空'}」。`);
    }
    const parsed = parseRuleLine(line);
    for (const key of parsed.providers) if (!Object.hasOwn(config.rule_providers || {}, key)) issues.push('规则集不存在：' + key);
    if (parsed.kind === 'MATCH') {
      hasMatch = true;
      if (!line.startsWith('MATCH,')) issues.push('兜底规则请使用大写 MATCH 并置于行首。');
    }
  }
  if (!hasMatch) issues.push('缺少兜底规则（MATCH）。');
  else if (!/^MATCH,/i.test(rules.at(-1).trim()) || rules.filter(r => /^MATCH,/i.test(r.trim())).length !== 1)
    issues.push('只能有一条 MATCH，且必须位于最后。');
  if (config.rule_provider_proxy && !validTargets.has(config.rule_provider_proxy)) {
    issues.push(`规则集下载代理「${config.rule_provider_proxy}」不存在。`);
  }
  return issues;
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

export function normalizeNetworks(raw) {
  return splitCsv(raw).map(value => {
    if (isIpv4(value)) return value + '/32';
    if (isIpv6(value)) return value + '/128';
    if (isIpv4Cidr(value) || isIpv6Cidr(value)) return value;
    throw Error('无效的 IP 或网段：' + value);
  });
}

export function buildBettboxTsOverride({mode = 'oauth', tag = 'tag:bettbox', subnets = '', derpDomains = '', derpIps = ''} = {}) {
  const authKey = mode === 'oauth'
    ? 'tskey-client-REPLACE_ME?ephemeral=false&preauthorized=true'
    : mode === 'auth' ? 'tskey-auth-REPLACE_ME' : '';
  const tags = mode === 'oauth' ? splitCsv(tag || 'tag:bettbox') : [];
  const homeSubnets = normalizeNetworks(subnets);
  const domains = splitCsv(derpDomains);
  const ips = normalizeNetworks(derpIps);
  const authComment = mode === 'oauth'
    ? '// 替换为 Tailscale 后台 OAuth Client Secret（永不过期，需在 ACL 配置 tagOwners）'
    : mode === 'auth'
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
    '    ...DERP_IPS.map((ip) => `${ip.includes(":") ? "IP-CIDR6" : "IP-CIDR"},${ip},DIRECT,no-resolve`),',
    '    "IP-CIDR,100.64.0.0/10,内网·TS,no-resolve",',
    '    "IP-CIDR6,fd7a:115c:a1e0::/48,内网·TS,no-resolve",',
    '    "DOMAIN-SUFFIX,ts.net,内网·TS",',
    '    ...HOME_SUBNETS.map((cidr) => `${cidr.includes(":") ? "IP-CIDR6" : "IP-CIDR"},${cidr},内网·TS,no-resolve`),',
    '  ];',
    '  config.rules = [...tsRules, ...(config.rules || [])];',
    '  return config;',
    '}',
  ].join('\n');
}
