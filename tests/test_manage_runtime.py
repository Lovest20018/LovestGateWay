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
        self.system = System(self.layout, preserve_units={'paopaogw-settings'})
        self.commands = []
        def command(*args, **kw):
            self.commands.append(args)
            return SimpleNamespace(returncode=0, stdout='loaded')
        self.system.command = command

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
        self.assertEqual(list(self.layout.path('var/lib/paopaogw/admin/candidates').iterdir()), [])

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
                self.assertEqual(list(self.layout.path('var/lib/paopaogw/admin/candidates').iterdir()), [])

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
        states = {unit: {'active': True, 'enabled': True} for unit in ('paopaogw', 'paopaogw-settings', 'paopaogw-api')}
        self.system.stop_all(); self.system.restore_services(states)
        self.assertFalse(any('paopaogw-settings' in command for command in self.commands))
        self.assertIn(('systemctl', 'restart', 'paopaogw'), self.commands)
        self.assertIn(('systemctl', 'restart', 'paopaogw-api'), self.commands)

    def test_auxiliary_changes_do_not_restart_the_forwarder(self):
        settings = load_settings(self.layout)
        settings['api']['enabled'] = True
        self.system.wait_api = lambda settings: None
        result = self.system.apply('none', settings, {'api': {'name': 'Fixture'}},
                                  {'paopaogw': {'active': True}, 'paopaogw-api': {'active': True}})
        self.assertEqual(result['reason'], 'core_unchanged')
        self.assertEqual(self.commands, [('systemctl', 'restart', 'paopaogw-api')])

    def test_api_toggle_controls_only_listener_and_collector(self):
        settings = load_settings(self.layout)
        self.system.wait_api = lambda _: self.commands.append(('api-ready',))
        before = {'paopaogw': {'active': True}, 'paopaogw-api': {'active': False}}
        for enabled in (True, False):
            with self.subTest(enabled=enabled):
                self.commands.clear(); settings['api']['enabled'] = enabled
                settings['maintenance']['history_enabled'] = True
                self.system.apply('none', settings, {'api': {'enabled': enabled}}, before)
                verb = 'enable' if enabled else 'disable'
                expected = [('systemctl', verb, '--now', 'paopaogw-api')]
                if enabled: expected.append(('api-ready',))
                expected.append(('systemctl', verb, '--now', 'paopaogw-observe'))
                self.assertEqual(self.commands, expected)

    def test_disabled_api_saves_connection_settings_and_blocks_collection(self):
        settings = load_settings(self.layout)
        self.assertFalse(settings['api']['enabled'])
        self.system.apply('none', settings, {'api': {'name': 'Fixture'}},
                          {'paopaogw': {'active': True}, 'paopaogw-api': {'active': False}})
        self.assertEqual(self.commands, [])
        self.system.apply('none', settings, {'maintenance': {'history_enabled': True}}, {})
        self.assertEqual(self.commands, [('systemctl', 'disable', '--now', 'paopaogw-observe')])

    def test_api_toggle_failure_restores_auxiliary_services_without_core_restart(self):
        from manage_common import ManagementError
        from manage_config import ConfigManager
        from manage_model import settings_revision
        self.layout.require_root = lambda: None
        self.system.preflight = lambda _: None
        before = {unit: {'active': unit == 'paopaogw', 'enabled': unit == 'paopaogw'}
                  for unit in ('paopaogw', 'paopaogw-api', 'paopaogw-observe', 'paopaogw-settings')}
        self.system.status = lambda: before
        self.system.wait_api = lambda _: (_ for _ in ()).throw(ManagementError('API_READINESS_TIMEOUT'))
        with self.assertRaisesRegex(ManagementError, 'APPLY_FAILED_ROLLED_BACK'):
            ConfigManager(self.layout, self.system).apply({'api': {'enabled': True}}, settings_revision(self.layout))
        self.assertFalse(load_settings(self.layout)['api']['enabled'])
        self.assertFalse(any('paopaogw' in command or 'paopaogw-settings' in command for command in self.commands))
        self.assertIn(('systemctl', 'disable', 'paopaogw-api'), self.commands)
        self.assertIn(('systemctl', 'stop', 'paopaogw-observe'), self.commands)

    def test_disabled_api_does_not_reserve_a_listener(self):
        import socket
        from unittest.mock import patch
        from manage_common import ManagementError
        settings = load_settings(self.layout)
        with socket.socket() as occupied:
            occupied.bind(('127.0.0.1', 0)); occupied.listen()
            settings['api']['port'] = occupied.getsockname()[1]
            self.system.command = lambda *args, **kw: SimpleNamespace(returncode=1 if args[0] == 'nft' else 0, stdout='[]')
            # Other listeners use their own synthetic sockets; only the API port is occupied.
            class Listener:
                def __enter__(self): return self
                def __exit__(self, *args): pass
                def bind(self, address):
                    if address == ('127.0.0.1', settings['api']['port']): raise OSError('occupied')
                def listen(self, *args): pass
            with patch('manage_runtime.socket.socket', side_effect=lambda *args: Listener()):
                self.system.preflight_listeners(settings)
                settings['api']['enabled'] = True
                with self.assertRaisesRegex(ManagementError, 'LISTENER_UNAVAILABLE'):
                    self.system.preflight_listeners(settings)

    def test_reload_uses_core_only_endpoint_and_falls_back_when_old_state_unknown(self):
        requests = []
        self.system.client = lambda: SimpleNamespace(request=lambda *args: requests.append(args))
        self.system.wait = lambda *args: {'status': 'running'}
        settings = load_settings(self.layout); before = {'paopaogw': {'active': True}}
        self.system._old_runtime = {'boot_id': 'fixture'}
        self.system.apply('reload', settings, {}, before)
        self.assertEqual(requests, [('/sniffbox/reload/core', {})])
        self.assertEqual(self.commands, [])
        self.system._old_runtime = None
        self.system.apply('reload', settings, {}, before)
        self.assertEqual(self.commands, [('systemctl', 'restart', 'paopaogw')])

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
            self.system.restore_services({'paopaogw': {'active': True, 'enabled': True}})

    def test_boot_state_mismatch_is_not_success(self):
        from manage_common import ManagementError
        self.system.status = lambda: {'paopaogw': {'active': True, 'enabled': False}}
        with self.assertRaisesRegex(ManagementError, 'SERVICE_STATE_MISMATCH'):
            self.system.verify_services({'paopaogw': {'active': True, 'enabled': True}})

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
