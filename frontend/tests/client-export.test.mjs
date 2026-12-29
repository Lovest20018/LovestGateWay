import assert from 'node:assert/strict';
import test from 'node:test';
import {buildBettboxTsOverride, parseTemplate} from '../src/client-export.js';

test('client template rejects invalid JSON, unknown group types and incomplete templates', () => {
  assert.throws(() => parseTemplate('{'), SyntaxError);
  assert.throws(() => parseTemplate('{"dns":{},"proxy_groups":[{"name":"A","type":"smart"}],"rule_providers":{},"rules":["MATCH,A"]}'));
  assert.throws(() => parseTemplate('{"dns":{},"proxy_groups":[],"rule_providers":[],"rules":[]}'));
  assert.ok(parseTemplate('{"dns":{},"proxy_groups":[{"name":"A","type":"url-test"}],"rule_providers":{},"rules":["MATCH,A"]}'));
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
    assert.equal(out['proxy-groups'][1].name, '🏠 内网·TS');
    assert.ok(out.dns['fake-ip-filter'].includes('derp.example.com'));
    assert.equal(out.rules[0], 'DOMAIN,derp.example.com,DIRECT');
    assert.equal(out.rules[1], 'IP-CIDR,203.0.113.10/32,DIRECT,no-resolve');
    assert.ok(out.rules.includes('IP-CIDR,192.168.50.0/24,🏠 内网·TS,no-resolve'));
    assert.ok(out.rules.indexOf('IP-CIDR,192.168.50.0/24,🏠 内网·TS,no-resolve') < out.rules.indexOf('RULE-SET,private_ip,DIRECT,no-resolve'));
  }
});
