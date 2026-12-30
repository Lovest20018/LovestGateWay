import assert from 'node:assert/strict';
import test from 'node:test';
import {buildBettboxTsOverride, computeBypassCidrs, inferPresetOptions, parseTemplate} from '../src/client-export.js';
import {
  MRS_CATALOG,
  addCustomRule,
  addCustomRuleSet,
  addFakeIpFilters,
  addPolicyGroup,
  addRegionGroup,
  applyModeAndIcons,
  batchAddCustomRules,
  classifyGroups,
  deleteGroup,
  deleteRuleAt,
  enableCatalogRuleSet,
  mergeRecommendedFakeIpFilters,
  mergeSources,
  moveSource,
  partitionRules,
  removeFakeIpFilter,
  renameGroup,
  setMatchTarget,
  setSourceEnabled,
  syncRegionGroup,
  updateRuleTargetAt,
  validateExportConfig,
} from '../src/client-export-model.js';

function sampleConfig() {
  return {
    schema: 1,
    enabled: true,
    profile_name: 'Bettbox.yaml',
    update_interval_hours: 12,
    rule_provider_proxy: '节点选择',
    rule_provider_url_prefix: '',
    sources: [
      {name: 'alpha', enabled: true, prefix: 'alpha_', order: 0, min_nodes: 1, exclude_regex: ''},
      {name: 'beta', enabled: true, prefix: 'beta_', order: 1, min_nodes: 1, exclude_regex: ''},
    ],
    dns: {
      listen: '127.0.0.1:1053',
      fake_ip_range: '198.18.0.1/16',
      default_nameserver: ['223.5.5.5'],
      proxy_server_nameserver: ['223.5.5.5'],
      direct_nameserver: ['223.5.5.5'],
      nameserver: ['https://dns.alidns.com/dns-query'],
      fake_ip_filter: ['*.lan'],
    },
    proxy_groups: [
      {name: '节点选择', type: 'select', proxies: ['香港', '所有节点', 'DIRECT']},
      {name: '香港 · alpha', type: 'url-test', hidden: true, interval: 300, tolerance: 50, source_filter: {sources: ['alpha'], include_regex: '(?i)HK'}},
      {name: '香港 · beta', type: 'url-test', hidden: true, interval: 300, tolerance: 50, source_filter: {sources: ['beta'], include_regex: '(?i)HK'}},
      {name: '香港', type: 'fallback', optional: true, interval: 120, proxies: ['香港 · alpha', '香港 · beta']},
      {name: '所有节点', type: 'select', source_filter: {sort_regions: true}},
      {name: 'AI', type: 'select', proxies: ['香港', '节点选择', 'DIRECT']},
    ],
    rule_providers: {
      ai: {type: 'http', behavior: 'domain', format: 'mrs', url: 'https://cdn.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/geosite/category-ai-!cn.mrs', interval: 86400, path: './ruleset/ai.mrs'},
      cn_domain: {type: 'http', behavior: 'domain', format: 'mrs', url: 'https://cdn.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/geosite/cn.mrs', interval: 86400, path: './ruleset/cn_domain.mrs'},
    },
    rules: [
      'RULE-SET,ai,AI',
      'RULE-SET,cn_domain,DIRECT',
      'MATCH,节点选择',
    ],
  };
}

test('client template rejects invalid JSON, unknown group types and incomplete templates', () => {
  assert.throws(() => parseTemplate('{'), SyntaxError);
  assert.throws(() => parseTemplate('{"dns":{},"proxy_groups":[{"name":"A","type":"smart"}],"rule_providers":{},"rules":["MATCH,A"]}'));
  assert.throws(() => parseTemplate('{"dns":{},"proxy_groups":[],"rule_providers":[],"rules":[]}'));
  assert.ok(parseTemplate('{"dns":{},"proxy_groups":[{"name":"A","type":"url-test"}],"rule_providers":{},"rules":["MATCH,A"]}'));
});

test('inferPresetOptions detects region/sub modes, probe intervals and icons', () => {
  const inferred = inferPresetOptions({
    proxy_groups: [
      {name: '节点选择', type: 'select', icon: 'https://cdn.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/Rocket.png'},
      {name: '香港 · alpha', type: 'url-test', hidden: true, interval: 180, tolerance: 30, source_filter: {sources: ['alpha']}},
      {name: '香港', type: 'fallback', optional: true, interval: 120},
    ],
  });
  assert.deepEqual(inferred, {
    region_mode: 'fallback',
    sub_mode: 'url-test',
    interval: 180,
    tolerance: 30,
    include_icons: true,
  });
  const noIcons = inferPresetOptions({
    proxy_groups: [
      {name: '香港 · alpha', type: 'select', hidden: true, source_filter: {sources: ['alpha']}},
      {name: '香港', type: 'url-test', optional: true, interval: 600, tolerance: 80},
    ],
  });
  assert.deepEqual(noIcons, {
    region_mode: 'url-test',
    sub_mode: 'select',
    interval: 600,
    tolerance: 80,
    include_icons: false,
  });
});

test('batch keeps explicit targets and filters only effective DIRECT domains', () => {
  const cfg = sampleConfig();
  const result = batchAddCustomRules(cfg, [
    'DOMAIN,a.example,DIRECT', '- "DOMAIN,b.example,REJECT"', 'c.example',
    'DOMAIN,d.example,Missing', 'DOMAIN-REGEX,^foo$', 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
  ].join('\n'), {target:'AI', alsoFakeIpFilter:true});
  assert.deepEqual(result, {added:5, skipped:0, invalid:1});
  assert.deepEqual(cfg.rules.slice(0,5), [
    'DOMAIN,a.example,DIRECT','DOMAIN,b.example,REJECT','DOMAIN-SUFFIX,c.example,AI',
    'DOMAIN-REGEX,^foo$,AI','IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
  ]);
  assert.deepEqual(cfg.dns.fake_ip_filter, ['*.lan', 'a.example']);
});

test('source selection preserves per-child tuning and manual membership', () => {
  const cfg = sampleConfig();
  const beta = cfg.proxy_groups[2];
  beta.source_filter.include_regex = 'Hong';
  beta.url = 'https://example.org/probe';
  beta.interval = 700;
  const before = structuredClone(beta);
  syncRegionGroup(cfg, '香港', {splitBySource:true, sources:['alpha','beta']});
  assert.deepEqual(cfg.proxy_groups.find(g => g.name === beta.name), before);
  addRegionGroup(cfg, {name:'台湾', regex:'TW'});
  cfg.sources = mergeSources(cfg.sources, ['gamma']);
  setSourceEnabled(cfg, cfg.sources[2], true);
  assert.ok(!cfg.proxy_groups.some(g => g.name === '香港 · gamma'));
  assert.equal(cfg.proxy_groups.find(g => g.name === '台湾 · gamma').source_filter.include_regex, 'TW');
  setSourceEnabled(cfg, cfg.sources[2], false);
  setSourceEnabled(cfg, cfg.sources[2], true);
  assert.equal(cfg.proxy_groups.filter(g => g.name === '台湾 · gamma').length, 1);
});

test('detect cycles and unreachable rules without reordering mixed priorities', () => {
  const cfg = sampleConfig();
  cfg.proxy_groups[0].proxies.push('AI');
  cfg.rules.splice(1,0,'DOMAIN,a.example,DIRECT');
  assert.equal(partitionRules(cfg).customRules[0].index,1);
  assert.match(validateExportConfig(cfg).join(), /循环引用/);
  cfg.rules.unshift('MATCH,DIRECT');
  assert.match(validateExportConfig(cfg).join(), /MATCH/);
});

test('computeBypassCidrs subtracts home LAN subnet from RFC1918 private blocks', () => {
  const result = computeBypassCidrs('192.168.50.0/24');
  assert.equal(result.length, 1);
  assert.equal(result[0].replaced, '192.168.0.0/16');
  assert.deepEqual(result[0].cidrs, [
    '192.168.0.0/19',
    '192.168.32.0/20',
    '192.168.48.0/23',
    '192.168.51.0/24',
    '192.168.52.0/22',
    '192.168.56.0/21',
    '192.168.64.0/18',
    '192.168.128.0/17',
  ]);
  assert.deepEqual(computeBypassCidrs('invalid, 203.0.113.0/24'), []);
});

test('source ordering and region/policy group management stay linked and valid', () => {
  const cfg = sampleConfig();
  cfg.sources = mergeSources(cfg.sources, ['gamma']);
  assert.equal(cfg.sources.length, 3);
  assert.equal(cfg.sources[2].name, 'gamma');
  assert.equal(cfg.sources[2].enabled, false);

  // Moving beta above alpha reorders managed child groups inside 香港.
  assert.equal(moveSource(cfg, 1, -1), true);
  assert.deepEqual(cfg.proxy_groups.find(g => g.name === '香港').proxies, ['香港 · beta', '香港 · alpha']);

  // Adding a new region group adds hidden sub-groups and inserts into 节点选择.
  assert.equal(addRegionGroup(cfg, {name: '台湾', regex: '(?i)TW|台湾', splitBySource: true}).ok, true);
  assert.ok(cfg.proxy_groups.find(g => g.name === '节点选择').proxies.includes('台湾'));
  assert.ok(cfg.proxy_groups.some(g => g.name === '台湾 · beta' && g.hidden));

  // Switching region group to direct filter removes managed hidden sub-groups cleanly.
  syncRegionGroup(cfg, '台湾', {type: 'url-test', splitBySource: false, includeRegex: '(?i)TW', interval: 200, tolerance: 40});
  assert.equal(cfg.proxy_groups.some(g => g.name === '台湾 · beta'), false);
  assert.equal(cfg.proxy_groups.find(g => g.name === '台湾').source_filter.include_regex, '(?i)TW');

  // Renaming a group updates proxies, rules, hidden sub-groups, and rule_provider_proxy.
  assert.equal(renameGroup(cfg, '香港', '港区').ok, true);
  assert.ok(cfg.proxy_groups.some(g => g.name === '港区 · beta'));
  assert.ok(cfg.proxy_groups.find(g => g.name === 'AI').proxies.includes('港区'));
  assert.equal(renameGroup(cfg, '节点选择', '主选择').ok, true);
  assert.equal(cfg.rule_provider_proxy, '主选择');
  assert.ok(cfg.rules.includes('MATCH,主选择'));

  // Deleting a group migrates referencing rules instead of leaving broken targets.
  assert.equal(deleteGroup(cfg, 'AI', {migrateTarget: '主选择'}), true);
  assert.ok(cfg.rules.includes('RULE-SET,ai,主选择'));
  assert.deepEqual(validateExportConfig(cfg), []);
});

test('custom direct rules, batch paste, MRS rulesets, mode updates and fake-ip-filter preserve user edits', () => {
  const cfg = sampleConfig();
  assert.equal(addCustomRule(cfg, {
    kind: 'DOMAIN-SUFFIX',
    payload: 'corp.example',
    target: 'DIRECT',
    alsoFakeIpFilter: true,
  }).ok, true);
  assert.equal(cfg.rules[0], 'DOMAIN-SUFFIX,corp.example,DIRECT');
  assert.ok(cfg.dns.fake_ip_filter.includes('+.corp.example'));

  const batch = batchAddCustomRules(cfg, 'nas.example\n10.20.0.0/16\nDOMAIN-SUFFIX,corp.example,DIRECT', {
    target: 'DIRECT',
    alsoFakeIpFilter: true,
  });
  assert.equal(batch.added, 2);
  assert.equal(batch.skipped, 1);
  assert.ok(cfg.rules.includes('IP-CIDR,10.20.0.0/16,DIRECT,no-resolve'));
  assert.ok(cfg.dns.fake_ip_filter.includes('+.nas.example'));

  // Adding a policy group with MRS ruleset inserts before cn_domain.
  assert.equal(addPolicyGroup(cfg, {name: 'GitHub', mrsKeys: ['github']}).ok, true);
  assert.ok(cfg.rule_providers.github);
  assert.ok(cfg.rules.indexOf('RULE-SET,github,GitHub') < cfg.rules.indexOf('RULE-SET,cn_domain,DIRECT'));

  // Updating modes & icons preserves custom rules and custom policy groups.
  applyModeAndIcons(cfg, {region_mode: 'url-test', sub_mode: 'select', interval: 240, tolerance: 35, include_icons: true});
  assert.equal(cfg.proxy_groups.find(g => g.name === '香港').type, 'url-test');
  assert.equal(cfg.proxy_groups.find(g => g.name === '香港 · alpha').type, 'select');
  assert.ok(cfg.proxy_groups.find(g => g.name === 'GitHub').icon.endsWith('GitHub.png'));
  assert.ok(cfg.rules.includes('DOMAIN-SUFFIX,corp.example,DIRECT'));

  // Custom MRS ruleset + deletion cleans up unreferenced provider.
  assert.equal(addCustomRuleSet(cfg, {key: 'my_set', url: 'https://example.com/my.mrs', behavior: 'domain', target: 'DIRECT'}).ok, true);
  const parts = partitionRules(cfg);
  const myRule = parts.ruleSetRules.find(r => r.key === 'my_set');
  assert.ok(myRule);
  updateRuleTargetAt(cfg, myRule.index, 'AI');
  assert.ok(cfg.rules.includes('RULE-SET,my_set,AI'));
  deleteRuleAt(cfg, myRule.index);
  assert.equal(Boolean(cfg.rule_providers.my_set), false);

  // Catalog enable, MATCH change, and fake-ip-filter helpers.
  enableCatalogRuleSet(cfg, MRS_CATALOG.find(c => c.key === 'apple'), 'DIRECT');
  assert.ok(cfg.rule_providers.apple);
  setMatchTarget(cfg, 'DIRECT');
  assert.equal(cfg.rules[cfg.rules.length - 1], 'MATCH,DIRECT');
  assert.ok(addFakeIpFilters(cfg, 'custom.lan, +.local.test') === 2);
  removeFakeIpFilter(cfg, 'custom.lan');
  assert.equal(cfg.dns.fake_ip_filter.includes('custom.lan'), false);
  assert.ok(mergeRecommendedFakeIpFilters(cfg) > 5);
  assert.equal(classifyGroups(cfg).regionGroups.length, 2);
  assert.deepEqual(validateExportConfig(cfg), []);
});

test('bettbox tailscale override generator produces valid JS across auth modes and custom parameters', () => {
  for (const mode of ['oauth', 'auth', 'interactive']) {
    const code = buildBettboxTsOverride({
      mode,
      tag: 'tag:client',
      subnets: '192.168.50.0/24, 10.20.0.0/16',
      derpDomains: 'derp.example.com',
      derpIps: '203.0.113.10/32',
    });
    const fn = new Function(`${code}\nreturn main;`)();
    const out = fn({
      dns: {'fake-ip-filter': ['*.lan']},
      proxies: [{name: 'node1', type: 'http'}],
      'proxy-groups': [{name: '节点选择', type: 'select', proxies: ['node1']}],
      rules: ['RULE-SET,private_ip,DIRECT,no-resolve', 'MATCH,节点选择'],
    });
    assert.equal(out.proxies[0].name, 'tailscale');
    assert.equal(out.proxies[0].type, 'tailscale');
    assert.equal('dialer-proxy' in out.proxies[0], false);
    assert.equal(mode === 'oauth', Array.isArray(out.proxies[0]['advertise-tags']));
    assert.equal(mode === 'interactive', !('auth-key' in out.proxies[0]));
    assert.equal(out['proxy-groups'][1].name, '内网·TS');
    assert.match(out['proxy-groups'][1].icon, /^https:\/\/cdn\.jsdelivr\.net\/.*\.png$/);
    assert.ok(out.dns['fake-ip-filter'].includes('derp.example.com'));
    assert.equal(out.rules[0], 'DOMAIN,derp.example.com,DIRECT');
    assert.equal(out.rules[1], 'IP-CIDR,203.0.113.10/32,DIRECT,no-resolve');
    assert.ok(out.rules.includes('IP-CIDR,192.168.50.0/24,内网·TS,no-resolve'));
    assert.ok(out.rules.indexOf('IP-CIDR,192.168.50.0/24,内网·TS,no-resolve') < out.rules.indexOf('RULE-SET,private_ip,DIRECT,no-resolve'));
  }
});

test('client validation covers metadata, DNS, sources, providers and references', () => {
  for (const change of [
    c => { c.profile_name = 'bad name.yaml'; },
    c => { c.sources.forEach(row => { row.enabled = false; }); },
    c => { c.sources[0].exclude_regex = '['; },
    c => { c.update_interval_hours = 1.5; },
    c => { c.proxy_groups[0].proxies = []; },
    c => { c.proxy_groups[0].proxies = ['missing']; },
    c => { c.dns.direct_nameserver = []; },
    c => { c.dns.default_nameserver = ['198.18.0.1']; },
    c => { c.rule_providers.ai.path = '../bad.mrs'; },
    c => { delete c.rule_providers.ai; },
    c => { c.rules.unshift('DOMAIN,DIRECT'); },
  ]) {
    const cfg = sampleConfig();
    change(cfg);
    assert.ok(validateExportConfig(cfg).length, String(change));
  }
  const cfg = sampleConfig();
  cfg.sources[0].exclude_regex = '(?i:HK)';
  assert.deepEqual(validateExportConfig(cfg), []);
  assert.equal(addRegionGroup(cfg, {name:'DIRECT'}).ok, false);
  assert.equal(addPolicyGroup(cfg, {name:'a,b'}).ok, false);
});

test('logical provider references and regex whitespace survive edits', () => {
  const cfg = sampleConfig();
  cfg.rules.unshift('AND,((RULE-SET,ai),(NETWORK,TCP)),AI', 'DOMAIN-REGEX,^foo, bar$,AI');
  deleteRuleAt(cfg, 2);
  assert.ok(cfg.rule_providers.ai);
  renameGroup(cfg, 'AI', '模型');
  assert.equal(cfg.rules[1], 'DOMAIN-REGEX,^foo, bar$,模型');
  assert.deepEqual(validateExportConfig(cfg), []);
});

test('renamed all-nodes group keeps its mode, Tailscale supports dual stack', () => {
  const cfg = sampleConfig();
  renameGroup(cfg, '所有节点', '全节点');
  applyModeAndIcons(cfg, {region_mode:'fallback'});
  assert.equal(cfg.proxy_groups.find(g => g.name === '全节点').type, 'select');
  const code = buildBettboxTsOverride({subnets:'192.168.1.2,fd00::/64', derpIps:'2001:db8::1'});
  const {rules} = Function(code + ';return main({});')();
  assert.ok(rules.includes('IP-CIDR,192.168.1.2/32,内网·TS,no-resolve'));
  assert.ok(rules.includes('IP-CIDR6,fd00::/64,内网·TS,no-resolve'));
  assert.ok(rules.includes('IP-CIDR6,2001:db8::1/128,DIRECT,no-resolve'));
  assert.throws(() => buildBettboxTsOverride({subnets:'bad'}));
});
