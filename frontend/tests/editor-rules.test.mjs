import test from 'node:test';
import assert from 'node:assert/strict';
import {documentModel,exported,ruleType} from '../src/model.js';
import {
  ROUTING_TEMPLATES,
  parseRuleLine,formatRuleLine,validateStructuredRule,replaceRuleTarget,replaceRuleProvider,
  orderedRuleBlocks,moveOrderedRuleBlock,addRuleBlock,duplicateRuleBlock,materializeLegacyManualBlocks,
  manualRuleEntries,rulesForTarget,ruleCountByTarget,insertRuleLine,insertRuleLines,updateRuleLine,
  removeRuleLine,removeRuleEntries,reorderVisualRule,remapFlatIndexAfterMove,batchChangeRuleTarget,
  renameGroupReferences,renameRuleProviderReferences,groupUsageStats,deleteGroupWithMigration,
  analyzeRules,parseBatchPaste,formatBatchItem,applyTemplateSelection,
} from '../src/editor-rules.js';

test('rule line parser matches Mihomo delimiter rules including logic rules, regex, no-resolve and comments', () => {
  const suffix = parseRuleLine('DOMAIN-SUFFIX,openai.com,🤖 AI 服务');
  assert.equal(suffix.structured, true);
  assert.equal(suffix.kind, 'DOMAIN-SUFFIX');
  assert.equal(suffix.payload, 'openai.com');
  assert.equal(suffix.target, '🤖 AI 服务');
  assert.equal(suffix.extra, '');

  const ip = parseRuleLine('IP-CIDR,192.168.0.0/16,DIRECT,no-resolve');
  assert.equal(ip.structured, true);
  assert.equal(ip.kind, 'IP-CIDR');
  assert.equal(ip.payload, '192.168.0.0/16');
  assert.equal(ip.target, 'DIRECT');
  assert.equal(ip.extra, 'no-resolve');

  const match = parseRuleLine('MATCH,🌍 国外代理');
  assert.equal(match.structured, true);
  assert.equal(match.kind, 'MATCH');
  assert.equal(match.payload, '');
  assert.equal(match.target, '🌍 国外代理');

  const regex = parseRuleLine('DOMAIN-REGEX,^foo{1,3}\\.bar$,Proxy');
  assert.equal(regex.structured, false);
  assert.equal(regex.isLogic, true);
  assert.equal(regex.invalid, false);
  assert.equal(regex.target, 'Proxy');

  const logic = parseRuleLine('AND,((RULE-SET,Ads),(OR,((NOT,((RULE-SET,Geo))),(DOMAIN-SUFFIX,a.com)))),REJECT');
  assert.equal(logic.structured, false);
  assert.equal(logic.isLogic, true);
  assert.equal(logic.invalid, false);
  assert.equal(logic.target, 'REJECT');
  assert.deepEqual(logic.providers, ['Ads', 'Geo']);

  const subRule = parseRuleLine('SUB-RULE,(NETWORK,tcp),Group');
  assert.equal(subRule.invalid, true);

  const comment = parseRuleLine('  # Keep comments untouched');
  assert.equal(comment.isComment, true);
  assert.equal(comment.invalid, false);

  assert.equal(formatRuleLine({kind:'DOMAIN-SUFFIX', payload:'claude.ai', target:'🤖 AI 服务'}), 'DOMAIN-SUFFIX,claude.ai,🤖 AI 服务');
  assert.equal(formatRuleLine({kind:'IP-CIDR', payload:'8.8.8.8/32', target:'Proxy', extra:'no-resolve'}), 'IP-CIDR,8.8.8.8/32,Proxy,no-resolve');
  assert.equal(formatRuleLine({kind:'MATCH', target:'DIRECT'}), 'MATCH,DIRECT');
});

test('target and provider replacement preserve complex logic expressions and skip SUB-RULE', () => {
  const logic = 'AND,((RULE-SET,OpenAI),(DOMAIN-SUFFIX,a.com)),🤖 AI 服务';
  assert.equal(replaceRuleTarget(logic, '人工智能'), 'AND,((RULE-SET,OpenAI),(DOMAIN-SUFFIX,a.com)),人工智能');
  assert.equal(replaceRuleProvider(logic, 'OpenAI', 'OpenAI-MRS'), 'AND,((RULE-SET,OpenAI-MRS),(DOMAIN-SUFFIX,a.com)),🤖 AI 服务');
  assert.equal(replaceRuleTarget('IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'Proxy'), 'IP-CIDR,10.0.0.0/8,Proxy,no-resolve');
  assert.equal(replaceRuleTarget('SUB-RULE,(NETWORK,tcp),Old', 'New'), 'SUB-RULE,(NETWORK,tcp),Old');
});

test('ruleType matches Python/Rust for explicit manual blocks that retain a legacy url field', () => {
  assert.equal(ruleType({type:'manual', url:'https://example.test/legacy', fixrule:['MATCH,DIRECT']}), 'manual');
  assert.equal(ruleType({type:'rules', url:'https://example.test/legacy', fixrule:['MATCH,DIRECT']}), 'manual');
  assert.equal(ruleType({url:'https://example.test/rules.yaml'}), 'url');
  assert.equal(ruleType({type:'url', url:'https://example.test/rules.yaml'}), 'url');
  assert.equal(ruleType({type:'rule-set', name:'Ads', url:'https://example.test/ads.mrs'}), 'rule-set');
});

test('effective priority ordering matches sb-ppgw and no-op template apply leaves document unchanged', () => {
  const doc = documentModel({
    exported_at: 'fixed',
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'Proxy', subs:[], include:['DIRECT']}],
    rules: [
      {priority:90, fixrule:['MATCH,DIRECT']},
      {priority:2, fixrule:['DOMAIN,a.test,Proxy']},
      {priority:50, type:'url', url:'https://example.test/remote.yaml'},
    ],
  });

  const analysis = analyzeRules(doc);
  assert.deepEqual(analysis.entries.map(e => e.raw), ['DOMAIN,a.test,Proxy', 'MATCH,DIRECT']);
  assert.equal(analysis.summary.afterMatch, 0, 'priority 2 block runs before priority 90 MATCH');
  assert.equal(analysis.entries[0].blockIndex, 1);
  assert.equal(analysis.entries[1].blockIndex, 0);

  // Applying a template whose rules all already exist must NOT rewrite priorities or mutate doc.
  const localDoc = documentModel({
    exported_at: 'fixed',
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'Proxy', subs:[], include:['DIRECT']}],
    rules: [
      {priority:90, fixrule:['MATCH,DIRECT']},
      {priority:2, fixrule:['DOMAIN-SUFFIX,githubcopilot.com,Proxy', 'DOMAIN-SUFFIX,copilot.microsoft.com,Proxy', 'DOMAIN,api.githubcopilot.com,Proxy']},
    ],
  });
  const before = JSON.stringify(exported(localDoc));
  const res = applyTemplateSelection(localDoc, 'Proxy', {templateId:'ai', serviceIds:['copilot'], sourceMode:'local'});
  assert.equal(res.rulesAdded, 0);
  assert.equal(res.rulesSkipped, 3);
  assert.equal(JSON.stringify(exported(localDoc)), before);
});

test('legacy content field with consecutive blank lines and comments preserves exact indices on edit/delete/reorder', () => {
  const doc = documentModel({
    rules: [{
      priority: 10,
      content: 'DOMAIN,a.test,DIRECT\n\n# keep comment\nDOMAIN,b.test,DIRECT\nMATCH,DIRECT',
    }],
  });
  const entries = manualRuleEntries(doc);
  assert.equal(entries[1].raw, 'DOMAIN,b.test,DIRECT');
  assert.equal(entries[1].lineIndex, 3);

  assert.equal(removeRuleLine(doc, 0, 3, 'DOMAIN,b.test,DIRECT'), true);
  assert.equal('content' in doc.rules[0], false);
  assert.deepEqual(doc.rules[0].fixrule, ['DOMAIN,a.test,DIRECT', '', '# keep comment', 'MATCH,DIRECT']);
});

test('stale expectedRaw guards prevent editing or deleting the wrong rule after concurrent changes', () => {
  const doc = documentModel({
    rules: [{priority:10, fixrule:['DOMAIN,new.test,DIRECT', 'DOMAIN,a.test,DIRECT']}],
  });
  assert.equal(removeRuleLine(doc, 0, 0, 'DOMAIN,a.test,DIRECT'), false);
  assert.equal(updateRuleLine(doc, 0, 0, 'DOMAIN,x.test,DIRECT', 'DOMAIN,a.test,DIRECT'), false);
  assert.equal(batchChangeRuleTarget(doc, [{blockIndex:0, lineIndex:0, raw:'DOMAIN,a.test,DIRECT'}], 'REJECT'), 0);
  assert.equal(removeRuleEntries(doc, [{blockIndex:0, lineIndex:0, raw:'DOMAIN,a.test,DIRECT'}]), 0);
  assert.deepEqual(doc.rules[0].fixrule, ['DOMAIN,new.test,DIRECT', 'DOMAIN,a.test,DIRECT']);
});

test('single source of truth insertion respects after-group vs before-match and skips duplicate MATCH', () => {
  const doc = documentModel({
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'🤖 AI 服务', subs:[], include:['HK']},
      {name:'🌍 国外代理', subs:[], include:['HK']},
      {name:'HK', subs:['all'], include:[]},
    ],
    rules: [
      {priority:10, remark:'Main', fixrule:[
        '# header comment',
        'DOMAIN-SUFFIX,openai.com,🤖 AI 服务',
        'DOMAIN-SUFFIX,google.com,🌍 国外代理',
        'MATCH,🌍 国外代理',
      ]},
    ],
  });

  // after-group puts claude.ai right after openai.com
  insertRuleLine(doc, 'DOMAIN-SUFFIX,claude.ai,🤖 AI 服务', {position:'after-group', targetName:'🤖 AI 服务'});
  // before-match puts gemini right before MATCH regardless of target
  insertRuleLine(doc, 'DOMAIN-SUFFIX,gemini.google.com,🤖 AI 服务', {position:'before-match', targetName:'🤖 AI 服务'});
  // duplicate MATCH skipped when matchMode is skip
  const dupMatch = insertRuleLine(doc, 'MATCH,DIRECT', {position:'end', matchMode:'skip'});
  assert.equal(dupMatch.added, false);
  assert.equal(dupMatch.reason, 'match-exists');

  assert.deepEqual(doc.rules[0].fixrule, [
    '# header comment',
    'DOMAIN-SUFFIX,openai.com,🤖 AI 服务',
    'DOMAIN-SUFFIX,claude.ai,🤖 AI 服务',
    'DOMAIN-SUFFIX,google.com,🌍 国外代理',
    'DOMAIN-SUFFIX,gemini.google.com,🤖 AI 服务',
    'MATCH,🌍 国外代理',
  ]);
  assert.equal(rulesForTarget(doc, '🤖 AI 服务').length, 3);
  assert.equal(ruleCountByTarget(doc).get('🤖 AI 服务'), 3);
});

test('visual reorder works within a block, across blocks, and remaps selected indices accurately', () => {
  const doc = documentModel({
    rules: [
      {priority:10, fixrule:['# c1', 'DOMAIN,a.com,DIRECT', 'DOMAIN,b.com,DIRECT']},
      {priority:20, fixrule:['DOMAIN,c.com,DIRECT', 'MATCH,DIRECT']},
    ],
  });

  assert.equal(remapFlatIndexAfterMove(0, 0, 1), 1);
  assert.equal(remapFlatIndexAfterMove(1, 0, 1), 0);
  assert.equal(remapFlatIndexAfterMove(2, 2, 0), 0);
  assert.equal(remapFlatIndexAfterMove(0, 2, 0), 1);

  assert.equal(reorderVisualRule(doc, 0, 1), true);
  assert.deepEqual(doc.rules[0].fixrule, ['# c1', 'DOMAIN,b.com,DIRECT', 'DOMAIN,a.com,DIRECT']);

  assert.equal(reorderVisualRule(doc, 2, 0), true);
  assert.deepEqual(manualRuleEntries(doc).map(e => e.raw), [
    'DOMAIN,c.com,DIRECT',
    'DOMAIN,b.com,DIRECT',
    'DOMAIN,a.com,DIRECT',
    'MATCH,DIRECT',
  ]);
  assert.equal(doc.rules[0].fixrule[0], '# c1');

  assert.equal(updateRuleLine(doc, 0, 1, 'DOMAIN-SUFFIX,c.com,DIRECT', 'DOMAIN,c.com,DIRECT'), true);
  const entries = manualRuleEntries(doc);
  assert.equal(batchChangeRuleTarget(doc, entries.slice(0, 2), 'REJECT'), 2);
  assert.equal(doc.rules[0].fixrule[1], 'DOMAIN-SUFFIX,c.com,REJECT');
  assert.equal(removeRuleLine(doc, 0, 1, 'DOMAIN-SUFFIX,c.com,REJECT'), true);
  assert.equal(manualRuleEntries(doc).length, 3);
});

test('rename linkage rejects invalid names and delete migration cleanly disables or migrates pre-proxy', () => {
  const doc = documentModel({
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [
      {name:'🤖 AI 服务', subs:[], include:['US']},
      {name:'总代理', subs:[], include:['🤖 AI 服务', 'US']},
      {name:'US', subs:['all'], include:[], use_pre_proxy:true, pre_proxy_group:'🤖 AI 服务'},
      {name:'JP', subs:['all'], include:[], use_pre_proxy:true, pre_proxy_group:'🤖 AI 服务'},
    ],
    rules: [
      {priority:10, type:'rule-set', name:'OpenAI', url:'https://example.test/openai.mrs', behavior:'domain', format:'mrs', interval:86400, proxy:'🤖 AI 服务'},
      {priority:20, fixrule:[
        'RULE-SET,OpenAI,🤖 AI 服务',
        'AND,((RULE-SET,OpenAI),(DOMAIN-SUFFIX,openai.com)),🤖 AI 服务',
        'MATCH,总代理',
      ]},
    ],
  });

  // Invalid rename containing comma is refused without touching any rule
  assert.deepEqual(renameGroupReferences(doc, '🤖 AI 服务', 'Bad,Name'), {rulesUpdated:0, groupsUpdated:0, providersUpdated:0});
  assert.equal(doc.rules[1].fixrule[0], 'RULE-SET,OpenAI,🤖 AI 服务');

  const renamed = renameGroupReferences(doc, '🤖 AI 服务', '人工智能');
  doc['node-groups'][0].name = '人工智能';
  assert.deepEqual(renamed, {rulesUpdated:2, groupsUpdated:3, providersUpdated:1});
  assert.equal(doc.rules[1].fixrule[2], 'MATCH,总代理');

  const providerUpdated = renameRuleProviderReferences(doc, 'OpenAI', 'OpenAI-New');
  doc.rules[0].name = 'OpenAI-New';
  assert.equal(providerUpdated, 2);

  const usage = groupUsageStats(doc, '人工智能');
  assert.deepEqual(usage, {ruleCount:2, memberOfCount:1, preProxyCount:2, providerProxyCount:1, preProxyHolders:['US', 'JP']});

  // Deleting with invalid preProxyTarget='REJECT' or self-target disables use_pre_proxy cleanly instead of creating invalid config
  const docCopy = documentModel(exported(doc));
  deleteGroupWithMigration(docCopy, 0, {ruleAction:'migrate', targetGroup:'总代理', preProxyAction:'migrate', preProxyTarget:'REJECT'});
  assert.equal(docCopy['node-groups'][1].use_pre_proxy, undefined);
  assert.equal(docCopy['node-groups'][1].pre_proxy_group, undefined);

  // Deleting with preProxyTarget='US' updates JP to 'US' and disables US (avoiding self-reference!)
  const migrated = deleteGroupWithMigration(doc, 0, {ruleAction:'migrate', targetGroup:'总代理', preProxyAction:'migrate', preProxyTarget:'US'});
  assert.equal(migrated.rulesMigrated, 2);
  assert.equal(migrated.preProxyUpdated, 1);
  assert.equal(migrated.preProxyDisabled, 1);
  assert.equal(doc['node-groups'][1].name, 'US');
  assert.equal(doc['node-groups'][1].use_pre_proxy, undefined);
  assert.equal(doc['node-groups'][2].name, 'JP');
  assert.equal(doc['node-groups'][2].use_pre_proxy, true);
  assert.equal(doc['node-groups'][2].pre_proxy_group, 'US');
});

test('smart batch paste handles targetless regex, comma URLs, strict IP/CIDR and rejects RAW/comma payloads', () => {
  const items = parseBatchPaste(`
    # comment ignored
    https://chatgpt.com/c/123
    https://example.com/a,b
    openai.com
    *.claude.ai
    +.gemini.google.com
    8.8.8.8
    999.999.999.999
    192.168.1.0/24
    2001:4860:4860::8888
    ::/0
    1:2
    8.8.8.8/33
    geosite:youtube
    geoip:cn
    - DOMAIN,api.openai.com,OldGroup
    - IP-CIDR,1.1.1.0/24,OldGroup,src
    - IP-CIDR,2.2.2.0/24,no-resolve
    IP-CIDR,1.2.3.4/33,Old
    IP-CIDR6,1:2,Old
    DOMAIN-REGEX,^foo{1,2}$,DIRECT
    DOMAIN-REGEX,^foo{1,2}$
    PROCESS-PATH-REGEX,^/foo{1,3}$
    PROCESS-PATH,/tmp/a,REJECT
    AND,((NETWORK,tcp),(DOMAIN,a.test)),DIRECT
    AND,((NETWORK,tcp),(DOMAIN,a.test))
    DOMAIN,,DIRECT
    customword
  `);

  const byRaw = new Map(items.map(i => [i.raw, i]));
  assert.equal(formatBatchItem(byRaw.get('https://chatgpt.com/c/123'), 'A'), 'DOMAIN-SUFFIX,chatgpt.com,A');
  assert.equal(formatBatchItem(byRaw.get('https://example.com/a,b'), 'A'), 'DOMAIN-SUFFIX,example.com,A');
  assert.equal(formatBatchItem(byRaw.get('*.claude.ai'), 'A'), 'DOMAIN-SUFFIX,claude.ai,A');
  assert.equal(formatBatchItem(byRaw.get('8.8.8.8'), 'A'), 'IP-CIDR,8.8.8.8/32,A,no-resolve');
  assert.equal(byRaw.get('999.999.999.999').invalid, true);
  assert.equal(byRaw.get('999.999.999.999').selected, false);
  assert.equal(formatBatchItem(byRaw.get('::/0'), 'A'), 'IP-CIDR6,::/0,A,no-resolve');
  assert.equal(byRaw.get('1:2').invalid, true);
  assert.equal(byRaw.get('1:2').selected, false);
  assert.equal(byRaw.get('8.8.8.8/33').invalid, true);
  assert.equal(byRaw.get('IP-CIDR,1.2.3.4/33,Old').invalid, true);
  assert.equal(byRaw.get('IP-CIDR,1.2.3.4/33,Old').selected, false);
  assert.equal(byRaw.get('IP-CIDR6,1:2,Old').invalid, true);
  assert.equal(byRaw.get('IP-CIDR6,1:2,Old').selected, false);
  assert.equal(formatBatchItem(byRaw.get('- IP-CIDR,1.1.1.0/24,OldGroup,src'), 'A'), 'IP-CIDR,1.1.1.0/24,A,src');
  assert.equal(formatBatchItem(byRaw.get('- IP-CIDR,2.2.2.0/24,no-resolve'), 'A'), 'IP-CIDR,2.2.2.0/24,A,no-resolve');
  assert.equal(formatBatchItem(byRaw.get('DOMAIN-REGEX,^foo{1,2}$,DIRECT'), 'A'), 'DOMAIN-REGEX,^foo{1,2}$,A');
  assert.equal(formatBatchItem(byRaw.get('DOMAIN-REGEX,^foo{1,2}$'), 'A'), 'DOMAIN-REGEX,^foo{1,2}$,A');
  assert.equal(formatBatchItem(byRaw.get('PROCESS-PATH-REGEX,^/foo{1,3}$'), 'A'), 'PROCESS-PATH-REGEX,^/foo{1,3}$,A');
  assert.equal(formatBatchItem(byRaw.get('PROCESS-PATH,/tmp/a,REJECT'), 'A'), 'PROCESS-PATH,/tmp/a,A');
  assert.equal(formatBatchItem(byRaw.get('AND,((NETWORK,tcp),(DOMAIN,a.test)),DIRECT'), 'A'), 'AND,((NETWORK,tcp),(DOMAIN,a.test)),A');
  assert.equal(formatBatchItem(byRaw.get('AND,((NETWORK,tcp),(DOMAIN,a.test))'), 'A'), 'AND,((NETWORK,tcp),(DOMAIN,a.test)),A');
  assert.equal(byRaw.get('DOMAIN,,DIRECT').invalid, true);
  assert.equal(byRaw.get('DOMAIN,,DIRECT').selected, false);
  assert.equal(formatBatchItem(byRaw.get('customword'), 'A'), 'DOMAIN-KEYWORD,customword,A');

  // validateStructuredRule rejects commas in payload and RAW kind
  assert.equal(validateStructuredRule({kind:'DOMAIN', payload:'new.test,DIRECT', target:'A'}).valid, false);
  assert.equal(validateStructuredRule({kind:'RAW', payload:'ok.test', target:'A'}).valid, false);
  assert.equal(validateStructuredRule({kind:'IP-CIDR', payload:'1.2.3.4/33', target:'A'}).valid, false);
  assert.equal(validateStructuredRule({kind:'DOMAIN', payload:'ok.test', target:'A'}).line, 'DOMAIN,ok.test,A');
});

test('Round3 P1-01 & P1-04: regex with special target names, ambiguous regex, and non-domain URLs without query leakage', () => {
  const knownTargets = ['A', 'Proxy+', 'HK (Auto)', '代理[香港]'];
  const items = parseBatchPaste(`
    DOMAIN-REGEX,^foo$,Proxy+
    DOMAIN-REGEX,^foo$,HK (Auto)
    DOMAIN-REGEX,^foo$,代理[香港]
    DOMAIN-REGEX,^[)]$,A
    PROCESS-PATH-REGEX,^/opt/a,b
    https://intranet/path?key=secret-token
  `, {knownTargets});
  const byRaw = new Map(items.map(i => [i.raw, i]));

  assert.equal(formatBatchItem(byRaw.get('DOMAIN-REGEX,^foo$,Proxy+'), 'B'), 'DOMAIN-REGEX,^foo$,B');
  assert.equal(formatBatchItem(byRaw.get('DOMAIN-REGEX,^foo$,HK (Auto)'), 'B'), 'DOMAIN-REGEX,^foo$,B');
  assert.equal(formatBatchItem(byRaw.get('DOMAIN-REGEX,^foo$,代理[香港]'), 'B'), 'DOMAIN-REGEX,^foo$,B');
  assert.equal(formatBatchItem(byRaw.get('DOMAIN-REGEX,^[)]$,A'), 'B'), 'DOMAIN-REGEX,^[)]$,B');

  // Ambiguous trailing comma segment 'b' is NOT truncated and defaults to unchecked
  const amb = byRaw.get('PROCESS-PATH-REGEX,^/opt/a,b');
  assert.equal(amb.selected, false);
  assert.equal(formatBatchItem(amb, 'B'), 'PROCESS-PATH-REGEX,^/opt/a,b,B');

  // Single-label URL host does NOT leak full URL/query into DOMAIN-KEYWORD
  const urlItem = byRaw.get('https://intranet/path?key=secret-token');
  assert.equal(urlItem.invalid, true);
  assert.equal(urlItem.selected, false);
  assert.doesNotMatch(urlItem.payload, /secret-token|\/path/);
  assert.equal(formatBatchItem(urlItem, 'B'), '');
});

test('Round3 P1-02 & P1-03: replaceRuleTarget blocks comma targets and non-string content on rule-set is preserved', () => {
  assert.equal(replaceRuleTarget('DOMAIN,a.test,A', 'REJECT,DIRECT'), 'DOMAIN,a.test,A');
  const doc = documentModel({
    rules: [
      {priority:10, type:'rule-set', name:'Custom', url:'https://example.test/set.yaml', content:{custom:1}},
      {priority:20, fixrule:['MATCH,DIRECT']},
    ],
  });
  materializeLegacyManualBlocks(doc);
  assert.deepEqual(doc.rules[0].content, {custom:1});
});

test('Round4 P1-03 & P2-01: deleting a group preserves same-name SUB-RULE and schemeless URLs strip query params', () => {
  const doc = documentModel({
    'node-groups': [{name:'A', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:['DOMAIN,a.test,A', 'SUB-RULE,(NETWORK,tcp),A', 'MATCH,DIRECT']}],
  });
  assert.equal(rulesForTarget(doc, 'A').length, 1);
  assert.equal(ruleCountByTarget(doc).get('A'), 1);
  assert.equal(groupUsageStats(doc, 'A').ruleCount, 1);

  deleteGroupWithMigration(doc, 0, {ruleAction:'delete'});
  assert.deepEqual(doc.rules[0].fixrule, ['SUB-RULE,(NETWORK,tcp),A', 'MATCH,DIRECT']);

  const items = parseBatchPaste('example.test?token=dummy\nintranet?secret=123');
  assert.equal(formatBatchItem(items[0], 'A'), 'DOMAIN-SUFFIX,example.test,A');
  assert.doesNotMatch(formatBatchItem(items[0], 'A'), /dummy/);
  assert.equal(items[1].invalid, true);
  assert.equal(items[1].selected, false);
  assert.doesNotMatch(items[1].payload, /secret/);
});

test('raw block add, duplicate, and ordered move preserve effective priority order of existing blocks', () => {
  const doc = documentModel({
    rules: [
      {priority:90, remark:'CatchAll', fixrule:['MATCH,DIRECT']},
      {priority:2, remark:'Important', fixrule:['DOMAIN,important.test,A']},
    ],
  });
  addRuleBlock(doc, {fixrule:[]}, {at:'end'});
  assert.deepEqual(orderedRuleBlocks(doc).map(b => b.row.remark || 'new'), ['Important', 'CatchAll', 'new']);
  assert.equal(doc.rules[0].priority, 90);
  assert.equal(doc.rules[1].priority, 2);

  duplicateRuleBlock(doc, 1);
  assert.deepEqual(orderedRuleBlocks(doc).map(b => b.row.remark || 'new'), ['Important', 'Important', 'CatchAll', 'new']);

  moveOrderedRuleBlock(doc, 0, 2);
  assert.deepEqual(orderedRuleBlocks(doc).map(b => b.row.remark || 'new'), ['Important', 'CatchAll', 'Important', 'new']);
});

test('bulk insertRuleLines adds 500 rules into a 5,000-rule doc in O(N+M) time', () => {
  const lines = [];
  for (let i = 0; i < 5000; i++) lines.push(`DOMAIN-SUFFIX,d${i}.example.test,Proxy`);
  lines.push('MATCH,DIRECT');
  const doc = documentModel({
    'node-groups': [{name:'Proxy', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:lines}],
  });
  const batch = [];
  for (let i = 0; i < 500; i++) batch.push(`DOMAIN-SUFFIX,new${i}.example.test,Proxy`);
  const start = performance.now();
  const res = insertRuleLines(doc, batch, {position:'after-group', targetName:'Proxy'});
  const elapsed = performance.now() - start;
  assert.deepEqual(res, {added:500, skipped:0});
  assert.equal(doc.rules[0].fixrule.length, 5501);
  assert.equal(doc.rules[0].fixrule.at(-1), 'MATCH,DIRECT');
  assert.ok(elapsed < 300, `insertRuleLines took ${elapsed}ms for 5000 + 500 rules`);
});

test('template provider conflict resolves with unique name without overwriting existing provider', () => {
  const doc = documentModel({
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': [{name:'🤖 AI 服务', subs:[], include:['DIRECT']}],
    rules: [
      {priority:10, type:'rule-set', name:'OpenAI', url:'https://example.test/custom-ip.yaml', behavior:'ipcidr', format:'yaml', interval:3600, custom:{keep:true}},
      {priority:20, fixrule:['MATCH,DIRECT']},
    ],
  });

  const first = applyTemplateSelection(doc, '🤖 AI 服务', {
    templateId: 'ai',
    serviceIds: ['openai'],
    sourceMode: 'online',
  });
  assert.equal(first.providersAdded, 1);
  assert.equal(first.rulesAdded, 1);
  assert.deepEqual(first.conflicts, [{originalName:'OpenAI', resolvedName:'OpenAI-Template'}]);
  // Original user provider untouched!
  const original = doc.rules.find(r => r.name === 'OpenAI');
  assert.equal(original.url, 'https://example.test/custom-ip.yaml');
  assert.deepEqual(original.custom, {keep:true});
  // Rule binds to the new template provider, NOT the conflicting IP provider!
  const manual = doc.rules.find(r => !r.type);
  assert.ok(manual.fixrule.includes('RULE-SET,OpenAI-Template,🤖 AI 服务'));
  assert.ok(!manual.fixrule.includes('RULE-SET,OpenAI,🤖 AI 服务'));

  // Re-applying reuses OpenAI-Template and leaves doc unchanged
  const beforeRepeat = JSON.stringify(exported(doc));
  const second = applyTemplateSelection(doc, '🤖 AI 服务', {
    templateId: 'ai',
    serviceIds: ['openai'],
    sourceMode: 'online',
  });
  assert.equal(second.providersAdded, 0);
  assert.equal(second.rulesAdded, 0);
  assert.equal(JSON.stringify(exported(doc)), beforeRepeat);
});

test('analyzeRules single-pass scales cleanly for 5,000 rules and indexes targets', () => {
  const lines = [];
  for (let i = 0; i < 5000; i++) lines.push(`DOMAIN-SUFFIX,d${i}.example.test,Proxy`);
  lines.push('MATCH,DIRECT');
  const doc = documentModel({
    'node-groups': [{name:'Proxy', subs:[], include:['DIRECT']}],
    rules: [{priority:10, fixrule:lines}],
  });
  const start = performance.now();
  const analysis = analyzeRules(doc);
  const elapsed = performance.now() - start;
  assert.equal(analysis.entries.length, 5001);
  assert.equal(analysis.countByTarget.get('Proxy'), 5000);
  assert.equal(analysis.exactLineSet.has('DOMAIN-SUFFIX,d4999.example.test,Proxy'), true);
  assert.ok(elapsed < 1000, `analyzeRules took ${elapsed}ms for 5001 rules`);
});

test('all 11 built-in templates generate valid rules with zero errors', () => {
  const fullDoc = documentModel({
    subs: [{name:'Sub', url:'https://example.test/sub'}],
    'node-groups': ROUTING_TEMPLATES.map(t => ({name:t.defaultGroupName, subs:[], include:['DIRECT']})),
    rules: [],
  });
  for (const tpl of ROUTING_TEMPLATES) {
    applyTemplateSelection(fullDoc, tpl.defaultGroupName, {
      templateId: tpl.id,
      serviceIds: tpl.services.map(s => s.id),
      sourceMode: 'online',
    });
  }
  const check = analyzeRules(fullDoc);
  assert.equal(check.summary.invalidSyntax, 0);
  assert.equal(check.summary.invalidTarget, 0);
  assert.equal(check.summary.invalidProvider, 0);
});
