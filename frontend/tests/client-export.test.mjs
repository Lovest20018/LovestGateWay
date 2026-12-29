import assert from 'node:assert/strict';
import test from 'node:test';
import {buildBettboxTsOverride, computeBypassCidrs, inferPresetOptions, parseTemplate} from '../src/client-export.js';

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
