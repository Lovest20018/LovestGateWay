from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integration'))
from manage_common import Layout, ManagementError
from manage_model import load_settings
from manage_runtime import MihomoPolicyError, System, policy_validation_detail


class LiveFixture(Layout):
    @property
    def live(self): return True


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.layout = LiveFixture(self.temp.name)
        self.system = System(self.layout, preserve_units={'lovestgw-settings'})
        self.commands = []
        def command(*args, **kw):
            self.commands.append(args)
            return SimpleNamespace(returncode=0, stdout='loaded')
        self.system.command = command

    def test_launch_rejects_invalid_access_before_reading_ini(self):
        import runpy
        import os
        from unittest.mock import patch
        launch = Path(__file__).resolve().parents[1] / 'deploy/debian/launch.py'
        with patch.dict(os.environ, PPGW_ACCESS_MODE='invalid'), self.assertRaisesRegex(
                ManagementError, 'INVALID_SETTING:service.PPGW_ACCESS_MODE'):
            runpy.run_path(str(launch))['main']()

    def test_disabled_dns_and_sniffbox_modes(self):
        settings = load_settings(self.layout)
        info = {'dns': {'owner': 'sniffbox'}, 'fakeip': {'cidr': '7.0.0.0/8', 'mapped': 0, 'listen': '0.0.0.0:53'}}
        for mode in ('legacy', 'fakeip'):
            settings['service']['PPGW_ACCESS_MODE'] = mode
            self.system.verify_dns(settings, info)
            with self.assertRaises(ManagementError): self.system.verify_dns(settings, {})
        settings['service']['PPGW_ACCESS_MODE'] = 'standalone'
        for mode in ('free', 'socks5', 'ovpn'):
            settings['ini']['mode'] = mode
            self.system.verify_dns(settings, {'dns': {'owner': 'disabled'}})
            with self.assertRaises(ManagementError): self.system.verify_dns(settings, info)

    def test_standalone_validates_generated_dns_and_both_mihomo_sockets(self):
        from unittest.mock import patch
        from clash_policy import render_dns_base
        import os
        import yaml
        settings = load_settings(self.layout)
        settings['service'].update(PPGW_ACCESS_MODE='standalone', PPGW_DNS_LISTEN='0.0.0.0:1053')
        settings['ini']['fake_cidr'] = '198.18.0.0/15'
        target = self.layout.path('123/root/tmp/clash.yaml')
        target.parent.mkdir(parents=True)
        self.layout.path('123/cgroup').write_bytes(b'unit')
        self.layout.path('20').mkdir()
        self.layout.path('20/cgroup').write_bytes(b'unit')
        template = (Path(__file__).resolve().parents[1] / 'FILES/etc/config/clash/base.yaml').read_text()
        target.write_text(template.replace('{clashmode}', 'rule').replace('{dns_ip}', '1.1.1.1')
                          .replace('{dns_port}', '53').replace('#eth0', '#ens33'))
        with patch.dict(os.environ, PPGW_DNS_LISTEN='0.0.0.0:1053'):
            render_dns_base(target, '198.18.0.0/15')
        dns = yaml.safe_load(target.read_bytes())['dns']
        for key in ('nameserver', 'default-nameserver', 'proxy-server-nameserver', 'direct-nameserver'):
            self.assertEqual(dns[key], ['1.1.1.1:53#ens33'])
        self.assertTrue(dns['respect-rules'])
        self.assertIn('*.lan', dns['fake-ip-filter'])
        self.assertIn('time.*.com', dns['fake-ip-filter'])
        info = {'dns': {'owner': 'mihomo'}}
        sockets = 'tcp LISTEN 0 4096 *:1053 *:* users:(("clash",pid=20,fd=6))\n'
        self.system.command = lambda cmd,*args: SimpleNamespace(stdout='123' if cmd == 'systemctl' else sockets)
        with patch('manage_runtime.Path', return_value=self.layout.root):
            for mode in ('yaml', 'suburl'):
                settings['ini']['mode'] = mode
                with self.assertRaisesRegex(ManagementError, 'DNS_NOT_READY'):
                    self.system.verify_dns(settings, info)
            sockets += 'udp UNCONN 0 0 0.0.0.0:1053 *:* users:(("clash",pid=20,fd=7))\n'
            self.layout.path('20/cgroup').write_bytes(b'unrelated')
            with self.assertRaisesRegex(ManagementError, 'DNS_NOT_READY'):
                self.system.verify_dns(settings, info)
            self.layout.path('20/cgroup').write_bytes(b'unit')
            self.system.verify_dns(settings, info)
            for key, value in [('listen','127.0.0.1:1053'), ('fake-ip-range','7.0.0.0/8'), ('enable',False)]:
                target.write_text(yaml.safe_dump({'dns': {**dns, key: value}}))
                with self.assertRaisesRegex(ManagementError, 'DNS_NOT_READY'):
                    self.system.verify_dns(settings, info)

    def test_verify_current_rejects_wrong_or_missing_scope(self):
        from unittest.mock import patch
        settings = load_settings(self.layout)
        self.system.status = lambda: {'lovestgw': {'active': True}}
        self.system.verify_loaded = lambda _: None
        info = {}
        self.system.client = lambda: SimpleNamespace(request=lambda _: info)
        with patch.object(self.system, 'verify_dns'):
            for mode, scope in [('legacy','full'), ('standalone','full'), ('fakeip','fakeip:7.0.0.0/8+telegram')]:
                settings['service']['PPGW_ACCESS_MODE'] = mode
                for wrong in (None, 'fakeip:7.0.0.0/8', 'fakeip:198.18.0.0/15+telegram',
                              'fakeip:7.0.0.0/8+telegram+other',
                              'full' if mode == 'fakeip' else 'fakeip:7.0.0.0/8+telegram'):
                    info['nft'] = {'scope': wrong}
                    with self.assertRaisesRegex(ManagementError, 'NFT_SCOPE_MISMATCH'):
                        self.system.verify_current(settings)
                self.system.verify_scope(settings, {'nft': {'scope': scope}})

    def test_verify_scope_normalizes_pool_before_matching_telegram(self):
        settings = load_settings(self.layout)
        settings['service']['PPGW_ACCESS_MODE'] = 'fakeip'
        settings['ini']['fake_cidr'] = '198.18.1.20/16'
        self.system.verify_scope(settings, {'nft': {'scope': 'fakeip:198.18.0.0/16+telegram'}})

    def test_dns_pool_geometry_and_runtime_are_required(self):
        from manage_model import validate
        self.assertEqual(validate('ini', 'fake_cidr', '198.18.0.0/27'), '198.18.0.0/27')
        for prefix in range(28, 33):
            with self.assertRaises(ManagementError):
                validate('ini', 'fake_cidr', '198.18.0.0/' + str(prefix))
        info = {'mode': 'free', 'integration': {'boot_id': 'a'*36, 'config_revision': 'b'*64}}
        self.system.client = lambda: SimpleNamespace(request=lambda _: info)
        self.system.verify_loaded = lambda _: None
        self.system.timeout = .05
        settings = load_settings(self.layout)
        for cidr, mapped in [(None, None), ('198.18.0.0/27', 0), ('7.0.0.0/8', None)]:
            info['fakeip'] = {'cidr': cidr, 'mapped': mapped}
            with self.assertRaisesRegex(ManagementError, 'READINESS_TIMEOUT'):
                self.system.wait(settings)
        info['fakeip'].update(mapped=0, listen='127.0.0.1:1053')
        with self.assertRaisesRegex(ManagementError, 'READINESS_TIMEOUT'):
            self.system.wait(settings)
        info['fakeip']['listen'] = '0.0.0.0:53'
        self.assertEqual(self.system.wait(settings)['status'], 'running')

    def test_initial_bind_preflight_covers_the_companion_channel_and_its_conflicts(self):
        from unittest.mock import patch
        from manage_common import ManagementError
        settings = load_settings(self.layout)
        self.system.command = lambda *args, **kwargs: SimpleNamespace(returncode=1 if args[0] == 'nft' else 0, stdout='[]')
        bindings = []
        blocked = [None]
        class Listener:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def setsockopt(self, *args): pass
            def bind(self, address):
                bindings.append(address)
                if address == blocked[0]: raise OSError('occupied')
            def listen(self, *args): pass
        with patch('manage_runtime.socket.socket', side_effect=lambda *args: Listener()):
            for public, private in [('192.0.2.10:18080', ('127.0.0.1', 18080)),
                                    ('[fd00::10]:18080', ('::1', 18080))]:
                settings['service']['PPGW_WEB_LISTEN'] = public
                bindings.clear(); self.system.preflight_listeners(settings)
                self.assertIn(private, bindings)
                blocked[0] = private
                with self.assertRaisesRegex(ManagementError, 'LISTENER_UNAVAILABLE'):
                    self.system.preflight_listeners(settings)
                blocked[0] = None
            for public in ('0.0.0.0:18080', '[::]:18080', '127.0.0.2:18080'):
                settings['service']['PPGW_WEB_LISTEN'] = public
                bindings.clear(); self.system.preflight_listeners(settings)
                self.assertEqual(sum(port == 18080 for host, port in bindings), 1)

    def test_policy_validation_uses_bounded_redacted_diagnostics(self):
        result = SimpleNamespace(returncode=1, stdout='', stderr=(
            'time=fixture level=fatal msg="Parse config error: rules[3] [DOMAIN,'
            'https://example.com/private?access=synthetic-secret,missing] error: '
            'proxy [synthetic-group-secret] not found /etc/test/private.yaml"'
        ))
        def command(*args, **options):
            if args[0] == 'systemctl':
                return SimpleNamespace(stdout='123')
            self.assertEqual(args[0], 'nsenter')
            self.assertFalse(options['check'])
            self.assertTrue(Path(args[-1]).is_file())
            return result
        self.system.command = command
        with self.assertRaises(MihomoPolicyError) as caught:
            self.system.validate_policy({'rules': ['MATCH,DIRECT']})
        self.assertEqual(caught.exception.detail, '第 4 条规则：找不到规则的目标代理或节点组。')
        self.assertEqual(list(self.layout.path('var/lib/lovestgw/admin/candidates').iterdir()), [])

        result.stderr = ''
        diagnostics = (
            ('rules[0] [IP-CIDR,bogus-synthetic-fixture,DIRECT] error: payloadRule error',
             '第 1 条规则：请检查字段和语法。'),
            ('sub-rule error: circular references [fixture-private-a->fixture-private-b->fixture-private-a]',
             '子规则存在循环引用，请检查引用关系。'),
        )
        for message, detail in diagnostics:
            with self.subTest(detail=detail):
                result.stdout = (f'time="2026-11-27T02:07:46Z" level=error msg="{message}"\n'
                                 'configuration file /etc/test/private.yaml test failed')
                with self.assertRaises(MihomoPolicyError) as caught:
                    self.system.validate_policy({'rules': ['MATCH,DIRECT']})
                self.assertEqual(caught.exception.detail, detail)
                self.assertEqual(list(self.layout.path('var/lib/lovestgw/admin/candidates').iterdir()), [])

        for raw, expected in [
            ('Parse config error: proxy group 0: missing name', '第 1 条节点组'),
            ('Parse config error: proxy group[3]: invalid name', '第 4 条节点组'),
            ('Parse config error: sub-rules[synthetic-rule][2] failure', '第 3 条子规则'),
            ('Parse config error: rule provider 4: invalid format', '第 5 条规则集'),
            ('time="fixture" level=error msg="proxy group[0]: TEST: \'UNKNOWN\' not found"', '第 1 条节点组'),
            ('time="fixture" level=error msg="unsupported format type: synthetic-format"', '请检查规则集定义。'),
            ('time="fixture" level=error msg="parse rule provider test: format invalid"', '请检查规则集定义。'),
            (r'time="fixture" level=error msg="yaml: unmarshal errors:\n  line 1: private text"', '请检查字段和语法。'),
        ]:
            with self.subTest(raw=raw):
                self.assertTrue(policy_validation_detail(raw).startswith(expected))

        result.stdout = 'configuration file /etc/test/private.yaml test failed'
        for diagnostic in (
            'nsenter: cannot open mount namespace /proc/123/ns/mnt',
            'time="fixture" level=error msg="open /etc/test/private.yaml: permission denied"',
            'time="fixture" level=fatal msg="Parse config error: open /etc/test/private.yaml: no such file or directory"',
            'time="fixture" level=error msg="runtime initialization failed"',
            'time="fixture" level=info msg="Parse config error: rules[0] could not be read"',
            'time="fixture" level=info msg="sub-rule error: circular references [a->a]"',
            'time="fixture" level=error msg="runtime error: sub-rule error: circular references [a->a]"',
            'unexpected prefix time="fixture" level=error msg="rules[0] [fixture] error: payloadRule error"',
        ):
            with self.subTest(diagnostic=diagnostic):
                result.stderr = diagnostic
                with self.assertRaisesRegex(ManagementError, '^SYSTEM_OPERATION_FAILED:nsenter$') as failure:
                    self.system.validate_policy({'rules': ['MATCH,DIRECT']})
                self.assertNotIsInstance(failure.exception, MihomoPolicyError)

    def test_rollback_keeps_the_job_worker_alive_and_restores_other_units(self):
        states = {unit: {'active': True, 'enabled': True} for unit in ('lovestgw', 'lovestgw-settings', 'lovestgw-subscription')}
        self.system.stop_all(); self.system.restore_services(states)
        self.assertFalse(any('lovestgw-settings' in command for command in self.commands))
        self.assertIn(('systemctl', 'restart', 'lovestgw'), self.commands)
        self.assertIn(('systemctl', 'restart', 'lovestgw-subscription'), self.commands)

    def test_maintenance_timer_change_does_not_restart_the_forwarder(self):
        self.system.apply('none', load_settings(self.layout), {'maintenance': {'auto_update': False}},
                          {'lovestgw': {'active': True}})
        self.assertEqual(self.commands, [('systemctl', 'disable', '--now', 'lovestgw-maintenance.timer')])

    def test_reload_uses_core_only_endpoint_and_falls_back_when_old_state_unknown(self):
        requests = []
        self.system.client = lambda: SimpleNamespace(request=lambda *args: requests.append(args))
        self.system.wait = lambda *args: {'status': 'running'}
        settings = load_settings(self.layout); before = {'lovestgw': {'active': True}}
        self.system._old_runtime = {'boot_id': 'fixture'}
        self.system.apply('reload', settings, {}, before)
        self.assertEqual(requests, [('/sniffbox/reload/core', {})])
        self.assertEqual(self.commands, [])
        self.system._old_runtime = None
        self.system.apply('reload', settings, {}, before)
        self.assertEqual(self.commands, [('systemctl', 'restart', 'lovestgw')])

    def test_password_preflight_accepts_eight_and_rejects_seven_characters(self):
        from manage_common import ManagementError
        settings = load_settings(self.layout)
        settings['service']['PPGW_INTERFACE'] = 'ens18'
        settings['ini']['clash_web_password'] = 'Fx8_pass'
        self.system.command = lambda *args, **kwargs: SimpleNamespace(
            returncode=0, stdout='[{"addr_info":[{"family":"inet","scope":"global"}]}]')
        self.system.preflight(settings)
        settings['ini']['clash_web_password'] = 'seven77'
        with self.assertRaisesRegex(ManagementError, 'DASHBOARD_PASSWORD_TOO_SHORT'):
            self.system.preflight(settings)

    def test_first_install_rejects_occupied_listener_before_commands(self):
        import socket
        from manage_common import ManagementError
        settings = load_settings(self.layout)
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0)); listener.listen()
            settings['service']['PPGW_WEB_LISTEN'] = '127.0.0.1:' + str(listener.getsockname()[1])
            with self.assertRaisesRegex(ManagementError, 'LISTENER_UNAVAILABLE'):
                self.system.preflight_listeners(settings)
        self.assertEqual(self.commands, [])

    def test_boot_enable_failure_is_reported(self):
        from manage_common import ManagementError
        def failed(*args, **kwargs):
            if args[1] == 'enable':
                self.assertTrue(kwargs.get('check', True))
                raise ManagementError('SYSTEM_OPERATION_FAILED:systemctl')
            return SimpleNamespace(returncode=0, stdout='loaded')
        self.system.command = failed
        with self.assertRaisesRegex(ManagementError, 'SYSTEM_OPERATION_FAILED'):
            self.system.restore_services({'lovestgw': {'active': True, 'enabled': True}})

    def test_boot_state_mismatch_is_not_success(self):
        from manage_common import ManagementError
        self.system.status = lambda: {'lovestgw': {'active': True, 'enabled': False}}
        with self.assertRaisesRegex(ManagementError, 'SERVICE_STATE_MISMATCH'):
            self.system.verify_services({'lovestgw': {'active': True, 'enabled': True}})

    def test_dns_preflight_rejects_tcp_or_udp_occupancy(self):
        import socket
        from unittest.mock import patch
        from manage_common import ManagementError
        settings = load_settings(self.layout)
        settings['service']['PPGW_DNS_LISTEN'] = '127.0.0.1:1053'
        self.system.command = lambda *args, **kw: SimpleNamespace(returncode=1 if args[0] == 'nft' else 0, stdout='[]')
        for occupied in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
            class Listener:
                def __init__(self, family, kind): self.kind = kind
                def __enter__(self): return self
                def __exit__(self, *args): pass
                def setsockopt(self, *args): pass
                def listen(self, *args): pass
                def bind(self, address):
                    if address == ('127.0.0.1', 1053) and self.kind == occupied: raise OSError('occupied')
            with self.subTest(occupied=occupied), patch('manage_runtime.socket.socket', Listener):
                with self.assertRaisesRegex(ManagementError, 'LISTENER_UNAVAILABLE'):
                    self.system.preflight_listeners(settings)
                settings['service']['PPGW_ACCESS_MODE'] = 'standalone'
                self.system.preflight_listeners(settings)
                settings['service']['PPGW_ACCESS_MODE'] = 'legacy'

    def test_missing_fib_table_is_empty_but_route_query_errors_are_not_ignored(self):
        from unittest.mock import patch
        from manage_common import ManagementError
        settings = load_settings(self.layout)
        for stderr, allowed in [('Error: ipv4: FIB table does not exist.', True), ('Operation not permitted', False)]:
            def command(*args, **kwargs):
                if args[0] == 'nft': return SimpleNamespace(returncode=1, stdout='', stderr='No such file or directory')
                if 'route' in args: return SimpleNamespace(returncode=2, stdout='[', stderr=stderr)
                return SimpleNamespace(returncode=0, stdout='[]', stderr='')
            self.system.command = command
            with self.subTest(stderr=stderr), patch('manage_runtime.socket.socket'):
                if allowed: self.system.preflight_listeners(settings)
                else:
                    with self.assertRaisesRegex(ManagementError, 'SYSTEM_OPERATION_FAILED'): self.system.preflight_listeners(settings)


if __name__ == '__main__': unittest.main()
