import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integration'))
import client_export as export
import manage_subscription as sub
from manage_common import Layout, ManagementError, atomic_write, digest, write_json
from manage_subscription_schedule import identity, provider_status, due_providers
from unified_editor import validate_ppsub

URL = {'name': 'alpha', 'url': 'https://alpha.example/feed'}
LOCAL = {'name': 'self', 'source_type': 'static', 'static_file': 'self.yml', 'update_mode': 'manual'}
STATIC = b"""proxies: [{name: HK, type: http, server: hk.self.example, port: 443}]
dns:
  proxy-server-nameserver: ['tls://resolver.self.example#group']
  fake-ip-filter: ['*.lan', time.self.example]
hosts:
  '*.self.example': 192.0.2.1
"""
RAW = b"""proxies:
- {name: JP, type: http, server: jp.alpha.example, port: 443}
- {name: Traffic, type: http, server: other.alpha.example, port: 443}
- {name: IP, type: http, server: 192.0.2.2, port: 80}
dns:
  nameserver: [system, 'quic://ignored.example', 'dhcp://test', 'rcode://test', '127.0.0.1:7874',
    'https://private.alpha.example/dns-query#proxy']
hosts:
  jp.alpha.example: a.alpha.example
  a.alpha.example: b.alpha.example
  b.alpha.example: [127.0.0.1, 198.18.1.1, 192.0.2.5]
  private.alpha.example: 192.0.2.3
  paopaogateway.dns: 192.0.2.4
  other.alpha.example: 192.0.2.6
"""
CACHE_FILE = f'{sub.CACHE}/{identity(URL)}.json'


@pytest.fixture
def layout(tmp_path):
    root = Layout(tmp_path)
    write_json(root, 'etc/lovestgw/files/ppsub.json', {'exported_at': 'fixture', 'subs': [URL, LOCAL]})
    sub.save_static(root, 'self.yml', STATIC)
    write_json(root, CACHE_FILE, {'version': 1, 'name': 'alpha', 'url_sha256': digest(URL['url'].encode()),
                                 'raw_yaml': RAW.decode(), 'saved_at': 123,
                                 'userinfo': {'upload': 1, 'download': 2, 'total': 3, 'expire': 4}})
    return root


def enabled(layout):
    return dict(export.preset(layout), enabled=True)


def test_preset_and_isolation(layout):
    cfg = enabled(layout)
    assert len(cfg['rules']) == 14 and len(cfg['rule_providers']) == 13
    assert len([g for g in cfg['proxy_groups'] if g['type'] == 'fallback']) == 4
    cfg.update(rule_provider_proxy='DIRECT', rule_provider_url_prefix='https://mirror.example/')
    with patch('client_export.subprocess.run', side_effect=AssertionError):
        result = export.save_config(layout, cfg)
    assert result['nodes'] == 3
    assert result['userinfo_header'] == 'upload=1; download=2; total=3; expire=4'
    doc = yaml.safe_load(layout.path(export.LATEST).read_bytes())
    assert doc['ipv6'] is doc['dns']['ipv6'] is False
    assert doc['hosts']['b.alpha.example'] == '192.0.2.5'
    assert doc['hosts']['private.alpha.example'] == '192.0.2.3'
    assert doc['hosts']['hk.self.example'] == '192.0.2.1'
    assert 'paopaogateway.dns' not in doc['hosts'] and 'other.alpha.example' not in doc['hosts']
    policy = doc['dns']['proxy-server-nameserver-policy']
    assert policy == {**{name + '.alpha.example': ['https://private.alpha.example/dns-query']
                         for name in ('jp', 'a', 'b')}, 'hk.self.example': ['tls://resolver.self.example']}
    filters = doc['dns']['fake-ip-filter']
    assert len(filters) == len(set(filters))
    assert set(policy) | {'private.alpha.example', 'resolver.self.example', 'time.self.example'} <= set(filters)
    groups = {g['name']: g for g in doc['proxy-groups']}
    assert '美国' not in groups and '美国' not in groups['节点选择']['proxies']
    assert '日本' in groups['AI']['proxies']
    assert groups['节点选择']['icon'].startswith('https://cdn.jsdelivr.net/')
    assert 'conn.samsung.com' in filters and 'connectivitycheck.gstatic.com' in filters
    assert groups['所有节点']['proxies'] == ['self_HK', 'alpha_JP', 'alpha_IP']
    assert groups['日本 · alpha']['max-failed-times'] == 3
    assert all(p['url'].startswith('https://mirror.example/https://') and p['proxy'] == 'DIRECT'
               for p in doc['rule-providers'].values())
    first = export.admin(layout)['token']
    assert len(first) == 43 and first != export.rotate_token(layout)
    if os.name != 'nt':
        for name, mode in [(export.TOKEN, 0o600), (export.CONFIG, 0o600), (export.LATEST, 0o640),
                           (export.STATUS, 0o640), (sub.static_path('self.yml'), 0o600)]:
            assert layout.path(name).stat().st_mode & 0o777 == mode
    export.save_config(layout, dict(cfg, enabled=False))
    assert export.status(layout)['enabled'] is False


def test_last_good_snapshot_and_redacted_error(layout):
    config = enabled(layout)
    export.save_config(layout, config)
    saved = export.load_config(layout)
    old = layout.path(export.LATEST).read_bytes()
    config['sources'][0]['min_nodes'] = 3
    with pytest.raises(ManagementError, match='CLIENT_MIN_NODES'):
        export.save_config(layout, config)
    assert export.status(layout)['error'] == 'CLIENT_MIN_NODES'
    assert old == layout.path(export.LATEST).read_bytes()
    config['sources'][0].update(min_nodes=1, prefix='new_')
    with pytest.raises(ManagementError, match='CLIENT_VALIDATION_FAILED'):
        export.save_config(layout, config, validator=Mock(side_effect=RuntimeError('private.example')))
    assert 'private.example' not in layout.path(export.STATUS).read_text()
    assert old == layout.path(export.LATEST).read_bytes()
    assert export.load_config(layout) == saved
    binary = layout.path('usr/local/lib/lovestgw/bin/clash')
    binary.parent.mkdir(parents=True)
    binary.touch()
    with patch('client_export.subprocess.run') as run:
        export.save_config(layout, config)
    assert run.call_args.args[0][:3] == [str(binary), '-t', '-d']
    assert old != layout.path(export.LATEST).read_bytes()


@pytest.mark.parametrize('key', ['proxy_server_nameserver', 'default_nameserver', 'direct_nameserver'])
@pytest.mark.parametrize('server', ['https://alpha.example', 'tls://beta.example', '127.0.0.1', '198.18.0.1',
                                    '127.0.0.1:7874', '::1', '0.0.0.0'])
def test_reject_non_bootstrap(layout, key, server):
    cfg = enabled(layout)
    cfg['dns'][key] = [server]
    with pytest.raises(ManagementError, match='INVALID_CLIENT_DNS'):
        export.render(layout, cfg)


@pytest.mark.parametrize('bad', ['cycle', 'smart', 'duplicate', 'unknown', 'provider', 'target', 'profile', 'regex'])
def test_reject_semantic_errors(layout, bad):
    cfg = enabled(layout)
    group = cfg['proxy_groups'][0]
    if bad == 'cycle': group['proxies'] = ['AI']
    if bad == 'smart': group['type'] = 'smart'
    if bad == 'duplicate': group['name'] = 'alpha_IP'
    if bad == 'unknown': group['proxies'] = ['missing']
    if bad == 'provider': cfg['rules'][0] = 'RULE-SET,unknown,DIRECT'
    if bad == 'target': cfg['rules'][-1] = 'MATCH,unknown'
    if bad == 'profile': cfg['profile_name'] = 'file\r\nInjected: header'
    if bad == 'regex': cfg['sources'][0]['exclude_regex'] = '['
    expected = dict(cycle='CLIENT_GROUP_CYCLE', smart='INVALID_CLIENT_GROUP', duplicate='INVALID_CLIENT_NAME',
                    unknown='INVALID_CLIENT_REFERENCE', provider='INVALID_CLIENT_RULE', target='INVALID_CLIENT_RULE',
                    profile='INVALID_CLIENT_PROFILE', regex='INVALID_CLIENT_REGEX')
    with pytest.raises(ManagementError, match=expected[bad]):
        export.render(layout, cfg)


@pytest.mark.parametrize('case', ['proxy', 'rule', 'group', 'path', 'interval'])
def test_failed_candidate_keeps_saved_profile_and_snapshot(layout, case):
    cfg = enabled(layout)
    export.save_config(layout, cfg)
    saved = export.load_config(layout)
    snapshot = layout.path(export.LATEST).read_bytes()
    if case == 'proxy':
        cfg['rule_provider_proxy'] = '美国'
    elif case == 'rule':
        cfg['rules'].insert(0, 'DOMAIN,example.com,美国')
    elif case == 'group':
        cfg['proxy_groups'][0]['proxies'] = ['美国']
    else:
        cfg['rule_providers']['ai'][case] = '../ai.mrs' if case == 'path' else 0
    code = {'group': 'CLIENT_GROUP_EMPTY', 'path': 'INVALID_CLIENT_RULE', 'interval': 'INVALID_CLIENT_RULE'}
    with pytest.raises(ManagementError, match=code.get(case, 'CLIENT_REGION_EMPTY')):
        export.save_config(layout, cfg)
    assert export.load_config(layout) == saved
    assert layout.path(export.LATEST).read_bytes() == snapshot


def test_static_validation_and_schedule(layout):
    assert identity(LOCAL) == digest(b'self\nstatic:self.yml')
    assert identity(URL) == digest(b'alpha\nhttps://alpha.example/feed')
    settings = {'ini': {'subtime': '1m'}}
    due_providers(layout, settings, 1)
    assert due_providers(layout, settings, 100) == ['alpha']
    row = provider_status(layout, settings)[1]
    assert row['source'] == 'static' and row['nodes'] == 1 and row['mtime'] > 0
    assert sub.list_static(layout)[0]['filename'] == 'self.yml'
    doc = {'exported_at': 'fixture', 'subs': [dict(LOCAL, update_mode='auto')]}
    assert json.loads(validate_ppsub(doc))['subs'][0]['update_mode'] == 'manual'
    for name in ('../a.yml', 'bad..name.yml', 'dir/a.yaml', 'a.txt', '/a.yaml', 'x'*102+'.yaml'):
        with pytest.raises(ManagementError):
            sub.save_static(layout, name, STATIC)
    for raw in (b'', b'bad', b'\xff', b'proxies: [{}]', b' ' * (1024**2 + 1)):
        with pytest.raises(ManagementError):
            sub.save_static(layout, 'bad.yaml', raw)
    with pytest.raises(ManagementError, match='STATIC_SUB_IN_USE'):
        sub.delete_static(layout, 'self.yml')
    sub.save_static(layout, 'remove.yaml', STATIC)
    sub.delete_static(layout, 'remove.yaml')
    assert len(sub.list_static(layout)) == 1


def test_static_symlink(layout):
    link = layout.path(sub.static_path('link.yml'))
    try:
        link.symlink_to(layout.path(sub.static_path('self.yml')))
    except OSError:
        pytest.skip('No local symlink privilege')
    for fn in (sub.read_static, sub.delete_static):
        with pytest.raises(ManagementError):
            fn(layout, 'link.yml')
    with pytest.raises(ManagementError):
        sub.save_static(layout, 'link.yml', STATIC)


@pytest.mark.parametrize('failed', [True, False])
def test_upload_uses_stage_and_rolls_back(layout, failed):
    original = layout.path(CACHE_FILE).read_bytes()
    old_status = b'{"subscriptions":[]}'
    atomic_write(layout, sub.CACHE+'/status.json', old_status)
    system = Mock(spec=['command', 'wait'])
    system.command.return_value = SimpleNamespace(stdout='123')
    system.wait.side_effect = [RuntimeError(), None] if failed else [None]

    def generate(layout, pid, source, output, env, timeout):
        assert env['PPGW_SUB_CACHE_ONLY'] == '1'
        assert env['PPGW_STATIC_SUBS_DIR'] == str(layout.path(sub.STATIC_DIR))
        stage = Path(env['PPGW_SUB_CACHE_DIR'])
        entry = json.loads((stage / Path(CACHE_FILE).name).read_bytes())
        assert entry['raw_yaml'] == STATIC.decode() and entry['userinfo'] is None
        assert layout.path(CACHE_FILE).read_bytes() == original
        rows = [{'name': 'alpha', 'source': 'cache', 'nodes': 1, 'fetched_at': entry['saved_at']},
                {'name': 'self', 'source': 'static', 'nodes': 1}]
        (stage / 'status.json').write_text(json.dumps({'subscriptions': rows}))

    with patch.object(sub, 'generate_ppsub', generate), patch.object(sub, 'merge_ppsub') as merge, \
            patch.object(sub.subprocess, 'run') as run, patch.object(export, 'rebuild_if_enabled', side_effect=RuntimeError) as rebuild:
        if failed:
            with pytest.raises(RuntimeError):
                sub.upload_subscription_payload(layout, system, 'alpha', STATIC)
            assert layout.path(CACHE_FILE).read_bytes() == original
            assert layout.path(sub.CACHE+'/status.json').read_bytes() == old_status
            assert system.wait.call_count == 2
            rebuild.assert_not_called()
        else:
            rows = sub.upload_subscription_payload(layout, system, 'alpha', STATIC)
            assert rows[0]['core_action'] == 'restart'
            assert json.loads(layout.path(CACHE_FILE).read_bytes())['raw_yaml'] == STATIC.decode()
            rebuild.assert_called_once()
        merge.assert_called_once()
        assert run.call_args.args[0][-5:-1] == ['-t', '-d', '/etc/config/clash', '-f']
        assert json.loads(layout.path(sub.JOURNAL).read_bytes())['phase'] == ('rolled_back' if failed else 'complete')


def test_publish_failure_keeps_previous_bytes(layout):
    config = enabled(layout)
    export.save_config(layout, config)
    old = layout.path(export.LATEST).read_bytes()
    config['sources'][0]['prefix'] = 'changed_'
    save = export.save_status
    def fail_once(root, value):
        if not value.get('error'):
            raise OSError('synthetic status write failure')
        save(root, value)
    with patch.object(export, 'save_status', side_effect=fail_once), pytest.raises(ManagementError):
        export.save_config(layout, config)
    assert layout.path(export.LATEST).read_bytes() == old
    assert export.status(layout)['error'] == 'CLIENT_VALIDATION_FAILED'


def test_static_only_never_downloads(layout):
    write_json(layout, 'etc/lovestgw/files/ppsub.json', {'subs': [LOCAL]})
    with patch.object(sub, 'generate_ppsub', side_effect=AssertionError):
        assert sub.initial_nodes(layout, None, {}, json.dumps({'subs': [LOCAL]})) == {}
        rows = sub.refresh_nodes(layout, None)
    assert rows[0]['source'] == 'static' and rows[0]['nodes'] == 1


def test_bad_upload_preflight(layout):
    for name, raw in [('self', RAW), ('unknown', RAW), ('alpha', b'\xff'), ('alpha', b'proxies: []'),
                      ('alpha', b'x' * (sub.UPLOAD_LIMIT + 1))]:
        with pytest.raises(ManagementError):
            sub.upload_subscription_payload(layout, None, name, raw)



def test_cli_presets_and_static(layout, tmp_path, capsys):
    from manage import main
    from manage_model import settings_revision
    path = tmp_path / 'incoming.yaml'
    path.write_bytes(STATIC)
    args = ['--root', str(tmp_path)]
    assert main(args + ['subscription', 'static-save', '--file', str(path), '--as', 'extra.yaml']) == 0
    revision = settings_revision(layout)
    for command in ('init-preset', 'status', 'rotate-token'):
        assert main(args + ['client-export', command]) == 0
    assert settings_revision(layout) == revision
    assert export.load_config(layout)['enabled'] is False
    config = enabled(layout)
    write_json(layout, export.CONFIG, config)
    assert main(args + ['client-export', 'build']) == 0
    assert export.status(layout)['nodes'] == 3
    assert 'https://alpha.example' not in capsys.readouterr().out


def test_http_exports_and_static(layout):
    from http.server import ThreadingHTTPServer
    from http.client import HTTPConnection
    from threading import Thread
    import manage_web
    import subscription_admin
    from manage_model import settings_revision
    for module in (manage_web, subscription_admin):
        with ThreadingHTTPServer(('127.0.0.1', 0), module.Handler) as server:
            server.admin = SimpleNamespace(layout=layout, authenticated=lambda auth: auth == 'Bearer fixture')
            if module is subscription_admin:
                server.admin = module.Admin(layout)
                server.admin.authenticated = lambda auth: auth == 'Bearer fixture'
            Thread(target=server.serve_forever, daemon=True).start()

            def request(path, data=None, expected=200, **headers):
                conn = HTTPConnection('127.0.0.1', server.server_port, timeout=30)
                conn.request('GET' if data is None else 'POST', '/api/'+path,
                             None if data is None else json.dumps(data).encode(),
                             {'Authorization': 'Bearer fixture', 'Origin': f'http://127.0.0.1:{server.server_port}',
                              'Content-Type': 'application/json', **headers})
                response = conn.getresponse()
                body = json.loads(response.read())
                conn.close()
                assert response.status == expected, body.get('error')
                return body
            try:
                if module is manage_web:
                    request('client-export', expected=401, Authorization='')
                    request('client-export/rotate-token', {}, 403, Origin='https://other.example')
                    assert not request('client-export')['status']['enabled']
                    cfg = request('client-export/preset', {})['config']
                    cfg['enabled'] = True
                    token = request('client-export', cfg)['token']
                    assert request('client-export/build', {})['status']['nodes'] == 3
                    assert request('client-export/rotate-token', {})['token'] != token
                else:
                    request('static', expected=401, Authorization='')
                    request('upload', {}, 403, Origin='https://other.example')
                    assert request('static')['files'][0]['filename'] == 'self.yml'
                    result = request('static', {'filename': 'temp.yaml', 'yaml': STATIC.decode(),
                                                'settings_revision': settings_revision(layout)})
                    assert result['settings_revision'] == settings_revision(layout)
                    assert request('static', {'filename': 'temp.yaml', 'delete': True})['deleted'] == 'temp.yaml'
                    request('upload', {'name': 'self', 'yaml': RAW.decode()}, 400)
                    ini = layout.path('etc/lovestgw/files/ppgw.ini')
                    ini.write_text('#paopao-gateway\n')
                    with patch.object(module, 'CONFIG', ini), patch.object(server.admin, 'refresh_nodes',
                            return_value={'status': 'applying'}) as refresh:
                        raw = STATIC.ljust(sub.UPLOAD_LIMIT, b' ')
                        result = request('upload', {'name': 'alpha', 'yaml': raw.decode()}, 202)
                        assert result == {'status': 'applying'} and refresh.call_args.kwargs['upload'] == raw
                        request('upload', {'name': 'alpha', 'yaml': raw.decode()+' '}, 400)
            finally:
                server.shutdown()


def test_alias_cycle_hop_limit_and_resolver_conflict(layout):
    hosts, policy, filters = {}, {}, []
    root = {'hosts': {f'a{i}.example': f'a{i+1}.example' for i in range(10)},
            'dns': {'nameserver-policy': {'+.example': ['tls://dns.example#tag']}}}
    root['hosts'].update({'b.example': 'c.example', 'c.example': 'b.example'})
    export.source_dns(root, ['a0.example', 'b.example'], export.FAKE, hosts, policy, filters)
    assert 'a8.example' in policy and 'a9.example' not in policy
    assert 'c.example' not in hosts
    export.source_dns({'hosts': {'c.example': 'b.example'}}, ['c.example'], export.FAKE, hosts, {}, [])
    assert 'c.example' not in hosts
    assert policy['a0.example'] == ['tls://dns.example']
    # A source with no private DNS must not conflict with one that declares private DNS.
    export.source_dns({}, ['a0.example'], export.FAKE, hosts, policy, filters)
    assert policy['a0.example'] == ['tls://dns.example']
    with pytest.raises(ManagementError, match='CLIENT_DNS_CONFLICT'):
        export.source_dns({'dns': {'nameserver': ['tls://other.example']}}, ['a0.example'],
                          export.FAKE, hosts, policy, filters)


def test_duplicate_node_names_and_listen_7874(layout):
    dup = b"""proxies:
- {name: US 01, type: http, server: us1.alpha.example, port: 443}
- {name: US 01, type: http, server: us2.alpha.example, port: 443}
"""
    write_json(layout, CACHE_FILE, {'version': 1, 'name': 'alpha', 'url_sha256': digest(URL['url'].encode()),
                                 'raw_yaml': dup.decode(), 'saved_at': 123, 'userinfo': None})
    cfg = enabled(layout)
    cfg['dns']['listen'] = '127.0.0.1:7874'
    doc, _ = export.render(layout, cfg)
    names = [p['name'] for p in doc['proxies']]
    assert 'alpha_US 01' in names and 'alpha_US 01 #2' in names
    groups = {g['name']: g for g in doc['proxy-groups']}
    assert '美国' in groups and groups['AI']['proxies'][0] == '美国'
    assert groups['美国']['icon'].endswith('United_States.png')

    # Mode selection preset test (url-test outer, select sub, icons off)
    custom = export.preset(layout, {'region_mode': 'url-test', 'sub_mode': 'select',
                                    'interval': 180, 'tolerance': 30, 'include_icons': False})
    custom['enabled'] = True
    doc2, _ = export.render(layout, custom)
    groups2 = {g['name']: g for g in doc2['proxy-groups']}
    assert groups2['美国']['type'] == 'url-test' and groups2['美国']['tolerance'] == 30
    assert groups2['美国 · alpha']['type'] == 'select' and 'tolerance' not in groups2['美国 · alpha']
    assert 'icon' not in groups2['节点选择']
    with pytest.raises(ManagementError, match='INVALID_REQUEST'):
        export.preset(layout, {'unknown_key': True})


def test_url_test_groups_are_standard_mihomo_without_gateway_private_fields(layout):
    private_keys = {
        'smart', 'smart_sensitivity', 'smart_scope', 'smart_sub', 'smart_fallback_other',
        'source_filter', 'follow_sources', 'optional', 'max_failed_times',
    }
    for opts in (None, {'region_mode': 'url-test', 'sub_mode': 'url-test', 'interval': 240, 'tolerance': 40}):
        cfg = dict(export.preset(layout, opts), enabled=True)
        doc, _ = export.render(layout, cfg)
        assert all(p['name'] != 'smartspeedtest@hide' for p in doc['proxies'])
        url_tests = [g for g in doc['proxy-groups'] if g['type'] == 'url-test']
        assert url_tests
        for group in doc['proxy-groups']:
            assert private_keys.isdisjoint(group.keys())
            assert 'smartspeedtest@hide' not in group['proxies']
        for group in url_tests:
            assert group.get('url', '').startswith(('https://', 'http://'))
            assert isinstance(group.get('interval'), int) and group['interval'] >= 30
            assert isinstance(group.get('tolerance'), int) and group['tolerance'] >= 0


def test_advanced_json_strips_smart_private_keys_fills_url_test_url_and_keeps_draft(layout):
    cfg = enabled(layout)
    cfg['proxy_groups'] = [
        {
            'name': '节点选择',
            'type': 'select',
            'smart': False,
            'proxies': ['手动自动', '显式测速', '兜底组', 'DIRECT'],
        },
        {
            'name': '手动自动',
            'type': 'url-test',
            'interval': 180,
            'tolerance': 40,
            'smart': True,
            'smart_sensitivity': 'active',
            'smart_scope': 'per_sub',
            'smart_sub': 'alpha',
            'smart_fallback_other': False,
            'smart_custom': 'ignored',
            'expected-status': '204',
            'disable-udp': False,
            'interface-name': 'eth0',
            'source_filter': {'sources': ['alpha']},
        },
        {
            'name': '显式测速',
            'type': 'url-test',
            'url': 'https://cp.cloudflare.com/generate_204',
            'interval': 240,
            'tolerance': 30,
            'smart': True,
            'smart_sensitivity': 'lazy',
            'expected-status': '200/204',
            'source_filter': {'sources': ['self']},
        },
        {
            'name': '兜底组',
            'type': 'fallback',
            'interval': 120,
            'smart_scope': 'global',
            'expected-status': '204',
            'source_filter': {'sources': ['alpha']},
        },
    ]
    cfg['rules'] = ['MATCH,节点选择']
    draft_before = json.loads(json.dumps(cfg))

    with patch('client_export.subprocess.run', side_effect=AssertionError):
        export.save_config(layout, cfg)

    # Original in-memory draft and saved draft on disk remain untouched.
    assert cfg == draft_before
    assert export.load_config(layout) == draft_before

    doc = yaml.safe_load(layout.path(export.LATEST).read_bytes())
    groups = {g['name']: g for g in doc['proxy-groups']}
    for group in groups.values():
        assert all(k != 'smart' and not k.startswith('smart_') for k in group)
    assert groups['手动自动']['url'] == export.DEFAULT_PROBE_URL
    assert groups['手动自动']['expected-status'] == '204'
    assert groups['手动自动']['disable-udp'] is False
    assert groups['手动自动']['interface-name'] == 'eth0'
    assert groups['显式测速']['url'] == 'https://cp.cloudflare.com/generate_204'
    assert groups['显式测速']['expected-status'] == '200/204'
    assert groups['兜底组']['expected-status'] == '204'
    assert 'url' not in groups['节点选择']

