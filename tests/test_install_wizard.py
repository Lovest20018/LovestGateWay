from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'integration'))
from manage_common import Layout, atomic_write, operation_lock, ManagementError
from manage_deploy import Deployer, verify_package
from manage_common import error_text
from manage_model import load_settings
from types import SimpleNamespace


class InstallWizardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = tempfile.TemporaryDirectory()
        cls.base = Path(cls.fixture.name)
        binary = cls.base / 'core'
        binary.write_bytes(b'\x7fELF\x02\x01' + bytes(12) + b'\x3e\x00' + bytes(12))
        subprocess.run([sys.executable, '-B', '-X', 'utf8', str(ROOT / 'scripts/package-debian.py'),
                        '--binary', str(binary), '--version', 'wizard-test', '--commit', 'a'*40,
                        '--source-sha256', 'b'*64, '--arch', 'amd64', '--output', str(cls.base)],
                       capture_output=True, check=True)
        archive = cls.base / 'lovestgateway-wizard-test-debian-amd64.tar.gz'
        import hashlib
        with verify_package(archive, hashlib.sha256(archive.read_bytes()).hexdigest()) as package:
            cls.package = cls.base / 'package'
            shutil.copytree(package.path, cls.package)

    @classmethod
    def tearDownClass(cls): cls.fixture.cleanup()

    def setUp(self):
        # The installed CLI uses -B; in-process imports must also leave the
        # verified package unchanged when the test runner enables bytecode.
        bytecode = patch.object(sys, 'dont_write_bytecode', True)
        bytecode.start(); self.addCleanup(bytecode.stop)
        original_path = list(sys.path)
        self.addCleanup(lambda: sys.path.__setitem__(slice(None), original_path))
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'root'

    def run_install(self, *args):
        return subprocess.run([sys.executable, '-B', '-X', 'utf8', str(self.package / 'deploy.py'),
                               '--root', str(self.root), *args], input='', capture_output=True, encoding='utf-8')

    def test_fresh_headless_install_custom_listeners_and_minimal_defaults(self):
        result = self.run_install('--interface', 'ens18', '--web-listen', '0.0.0.0:18080',
                                  '--dns-listen', '192.0.2.1:53', '--startup', 'disabled', '--yes')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('只安装', result.stdout); self.assertIn('全新安装完成', result.stdout)
        settings = load_settings(Layout(self.root))
        self.assertEqual(settings['service']['PPGW_INTERFACE'], 'ens18')
        self.assertEqual(settings['service']['PPGW_ACCESS_MODE'], 'standalone')
        self.assertEqual(settings['service']['PPGW_WEB_LISTEN'], '0.0.0.0:18080')
        self.assertEqual(settings['service']['PPGW_DNS_LISTEN'], '192.0.2.1:53')
        self.assertEqual(settings['ini']['mode'], 'free')
        for key in ('openport', 'net_rec', 'udp_enable'): self.assertFalse(settings['ini'][key])
        self.assertFalse(settings['maintenance']['auto_update'])
        self.assertFalse(settings['service']['PPGW_IPV6'])
        self.assertEqual(len(settings['ini']['clash_web_password']), 8)
        self.assertNotIn(settings['ini']['clash_web_password'], result.stdout + result.stderr)

    def test_admin_deploy_and_upgrade_without_mode(self):
        import hashlib
        archive = self.base / 'lovestgateway-wizard-test-debian-amd64.tar.gz'
        result = subprocess.run([sys.executable, '-B', str(ROOT / 'integration/manage.py'),
            '--root', str(self.root), 'deploy', '--archive', str(archive), '--sha256',
            hashlib.sha256(archive.read_bytes()).hexdigest(), '--interface', 'ens18',
            '--access-mode', 'fakeip', '--startup', 'disabled', '--yes'], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(load_settings(Layout(self.root))['service']['PPGW_ACCESS_MODE'], 'fakeip')
        env = self.root / 'etc/lovestgw/service.env'
        env.write_text('PPGW_INTERFACE=ens18\n')
        self.assertEqual(self.run_install('--yes').returncode, 0)
        self.assertEqual(load_settings(Layout(self.root))['service']['PPGW_ACCESS_MODE'], 'legacy')

    def test_missing_confirmation_interface_and_invalid_startup_never_install(self):
        for args, expected in [(('--interface', 'ens18'), '显式提供 --yes'),
                               (('--yes',), '全新安装必须指定'),
                               (('--interface', 'ens18', '--startup', 'preserve', '--yes'), '全新安装不能沿用')]:
            result = self.run_install(*args)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(expected, result.stderr)
            self.assertFalse((self.root / 'etc/lovestgw').exists())

    def test_upgrade_preserves_credentials_and_rejects_initial_options(self):
        first = self.run_install('--interface', 'ens18', '--startup', 'disabled', '--yes')
        self.assertEqual(first.returncode, 0, first.stderr)
        config = self.root / 'etc/lovestgw'
        before = {name: (config / name).read_bytes() for name in ('instance-id', 'files/ppgw.ini', 'service.env')}
        failed = self.run_install('--web-listen', '0.0.0.0:9999', '--yes')
        self.assertNotEqual(failed.returncode, 0); self.assertIn('升级保留', failed.stderr)
        # The deployer must skip legacy config in both the staged baseline and snapshot.
        (config / 'api.json').write_text('{"enabled":true}')
        (config / 'read-token').write_text('old')
        (config / 'maintenance.json').write_text('{"history_enabled":true,"auto_update":false}')
        old_unit = self.root / 'etc/systemd/system/lovestgw-api.service'
        old_unit.write_text('legacy')
        result = self.run_install('--yes')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(old_unit.exists())
        self.assertNotIn('api', load_settings(Layout(self.root)))
        self.assertIn('保留原有运行及开机自启状态', result.stdout)
        for name, raw in before.items(): self.assertEqual((config / name).read_bytes(), raw)

    def legacy(self):
        fixtures = {
            'etc/paopaogw/instance-id': b'legacy-instance',
            'etc/paopaogw/revision-key': b'legacy-revision',
            'etc/paopaogw/service.env': b'PPGW_INTERFACE=ens18\nPPGW_ACCESS_MODE=fakeip\n',
            'etc/paopaogw/network': b'# custom',
            'etc/paopaogw/maintenance.json': b'{"auto_update":false}',
            'etc/paopaogw/files/ppgw.ini': b'#paopao-gateway\nclash_web_password="preserved password"\n',
            'etc/paopaogw/files/ppsub.json': b'{"subs":[]}',
            'etc/paopaogw/files/clash-policy.json': b'{}',
            'etc/paopaogw/files/local.yaml': b'port: 7890',
            'etc/paopaogw/files/local.ovpn': b'client',
            'var/lib/paopaogw/hosts': b'127.0.0.1 example',
            'var/lib/paopaogw/subscriptions/cache': b'cache',
            'var/lib/paopaogw/clash/geoip.dat': b'geo',
            'var/lib/paopaogw/clash/cache.db': b'cache-db',
            'var/lib/paopaogw/client-remarks.json': b'{"client":1}',
            'var/lib/paopaogw/smart-history.json': b'{"history":[]}',
            'usr/local/lib/paopaogw/bin/clash': b'current core',
            'usr/local/lib/paopaogw/bin/clash.previous': b'previous core',
            'usr/local/lib/paopaogw/bin/sniffbox': b'old gateway',
            'usr/local/bin/ppgw-admin': b'old launcher',
            'var/backups/paopaogw/old/index.json': b'old backup',
            'etc/systemd/system/paopaogw.service': b'old unit',
            'etc/systemd/system/paopaogw-settings.service': b'settings',
            'etc/systemd/system/paopaogw-core-action@.service': b'template',
            'etc/systemd/system/paopaogw-observe.service': b'obsolete',
            'run/paopaogw/sessions.json': b'old sessions',
        }
        for name, data in fixtures.items():
            atomic_write(Layout(self.root), name, data)
        return fixtures

    def test_migrate_from_package_without_interface_and_upgrade_again(self):
        old = self.legacy()
        result = self.run_install('--yes')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('升级完成', result.stdout)
        self.assertIn('ens18', result.stdout)
        self.assertNotIn('preserved password', result.stdout + result.stderr)
        for name, data in old.items():
            self.assertFalse((self.root / name).exists(), name)
            if name.startswith(('etc/paopaogw/', 'var/lib/', 'usr/local/lib/paopaogw/bin/clash')):
                self.assertEqual((self.root / name.replace('paopaogw', 'lovestgw')).read_bytes(), data)
        self.assertEqual((self.root / 'var/backups/lovestgw/legacy/old/index.json').read_bytes(), b'old backup')
        launcher = self.root / 'usr/local/bin/lovestgw-admin'
        self.assertTrue(launcher.is_file())
        self.assertFalse(launcher.is_symlink())
        (self.root / 'usr/local/bin/ppgw-admin').write_bytes(b'residue')
        self.assertEqual(self.run_install('--yes').returncode, 0)
        self.assertFalse((self.root / 'usr/local/bin/ppgw-admin').exists())

    def test_legacy_conflict_and_incomplete_transaction_refuse_without_changes(self):
        old = self.legacy()
        new = self.root / 'etc/lovestgw'
        new.mkdir()
        self.assertIn('MIGRATION_CONFLICT', self.run_install('--yes').stderr)
        self.assertEqual(list(new.iterdir()), [])
        new.rmdir()
        atomic_write(Layout(self.root), 'var/lib/paopaogw/admin/transaction.json', b'{"phase":"installing"}')
        self.assertIn('RECOVERY_REQUIRED', self.run_install('--yes').stderr)
        for name, raw in old.items():
            self.assertEqual((self.root / name).read_bytes(), raw)

    def test_migration_rejects_existing_target_data_and_linked_launcher(self):
        self.legacy()
        state = 'var/lib/lovestgw/hosts'
        atomic_write(Layout(self.root), state, b'unrelated')
        self.assertIn('MIGRATION_TARGET_BUSY', self.run_install('--yes').stderr)
        self.assertEqual((self.root / state).read_bytes(), b'unrelated')
        (self.root / state).unlink()
        if os.name == 'posix':
            (self.root / 'usr/local/bin/lovestgw-admin').symlink_to('ppgw-admin')
            self.assertIn('SYMLINK_REFUSED', self.run_install('--yes').stderr)
        self.assertEqual((self.root / 'usr/local/bin/ppgw-admin').read_bytes(), b'old launcher')

    def test_migration_interruption_recovers_via_package_without_installed_cli(self):
        import hashlib
        before = self.legacy()
        archive = self.base / 'lovestgateway-wizard-test-debian-amd64.tar.gz'
        def interrupt(package):
            raise SystemExit(11)
        with self.assertRaises(SystemExit):
            Deployer(Layout(self.root), installer=interrupt).deploy(archive, hashlib.sha256(archive.read_bytes()).hexdigest())
        self.assertIn('MIGRATION_PENDING', self.run_install('--yes').stderr)
        result = self.run_install('--recover', '--yes')
        self.assertEqual(result.returncode, 0, result.stderr)
        for name, raw in before.items():
            self.assertEqual((self.root / name).read_bytes(), raw)
        self.assertFalse((self.root / 'etc/lovestgw').exists())

    def test_legacy_preserve_and_failed_readiness_restore_originals(self):
        import hashlib
        from manage_migration import LEGACY, PRIMARY
        from manage_runtime import System
        old = self.legacy()
        archive = self.base / 'lovestgateway-wizard-test-debian-amd64.tar.gz'
        sha = hashlib.sha256(archive.read_bytes()).hexdigest()
        layout = Layout(self.root)
        system = System(layout)
        states = {name: {'active': i in (0, 2, 3), 'enabled': i in (1, 2)} for i, name in enumerate(LEGACY)}
        system.status = lambda units=None: states if units == LEGACY else {}
        restored = []
        system.restore_services = restored.append
        expected = {name.replace('paopaogw', 'lovestgw'): states[name] for name in PRIMARY}
        def fail_after_start(settings):
            self.assertEqual(settings['ini']['clash_web_password'], 'preserved password')
            self.assertEqual(settings['service']['PPGW_ACCESS_MODE'], 'fakeip')
            layout.path('usr/local/lib/lovestgw/bin/clash').write_bytes(b'changed')
            raise ManagementError('READINESS_TIMEOUT')
        system.wait = fail_after_start
        with self.assertRaisesRegex(ManagementError, 'DEPLOY_FAILED_ROLLED_BACK'):
            Deployer(layout, system).deploy(archive, sha)
        self.assertEqual(restored, [expected, states])
        for name, raw in old.items():
            self.assertEqual((self.root / name).read_bytes(), raw)
        for name in ('etc/lovestgw', 'usr/local/bin/lovestgw-admin', 'usr/local/lib/lovestgw',
                     'etc/systemd/system/lovestgw.service', 'var/lib/lovestgw/hosts'):
            self.assertFalse(layout.path(name).exists())
        system.wait = lambda settings: None
        self.assertEqual(Deployer(layout, system).deploy(archive, sha)['services'], expected)

    def test_fresh_interactive_network_list_plan_and_chinese_confirmation(self):
        spec = importlib.util.spec_from_file_location('wizard_under_test', self.package / 'deploy.py')
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        output = io.StringIO()
        answers = iter(['', '2', '127.0.0.1:18080', '127.0.0.1:1053', '3', '是'])
        with patch.object(module, 'interfaces', return_value=[('ens18', '192.0.2.1'), ('ens19', '192.0.2.2')]), \
             patch('sys.stdin.isatty', return_value=True), patch.object(module.getpass, 'getpass', return_value=''), patch('builtins.input', side_effect=lambda _: next(answers)), redirect_stdout(output):
            self.assertEqual(module.main(['--root', str(self.root)]), 0)
        self.assertIn('本机网卡', output.getvalue()); self.assertIn('安装计划', output.getvalue())
        self.assertIn('暂不启动', output.getvalue())
        settings = load_settings(Layout(self.root))
        self.assertEqual(settings['service']['PPGW_INTERFACE'], 'ens19')
        self.assertEqual(settings['service']['PPGW_ACCESS_MODE'], 'standalone')
        self.assertEqual(settings['service']['PPGW_DNS_LISTEN'], '127.0.0.1:1053')

    def test_interactive_password_retries_confirms_and_does_not_print_secret(self):
        spec = importlib.util.spec_from_file_location('password_wizard_under_test', self.package / 'deploy.py')
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        output = io.StringIO(); password = 'Fx8_pass'
        answers = ['seven77', password, 'different-private-password', password, password]
        with patch('sys.stdin.isatty', return_value=True), patch.object(module.getpass, 'getpass', side_effect=answers), \
             patch('builtins.input', return_value='是'), redirect_stdout(output):
            result = module.main(['--root', str(self.root), '--interface', 'ens18', '--web-listen', '127.0.0.1:18080',
                                  '--dns-listen', '127.0.0.1:1053', '--startup', 'disabled', '--access-mode', 'fakeip'])
        self.assertEqual(load_settings(Layout(self.root))['service']['PPGW_ACCESS_MODE'], 'fakeip')
        self.assertEqual(result, 0)
        self.assertIn('接入方式: LovestDNS 协作\n', output.getvalue())
        self.assertEqual(load_settings(Layout(self.root))['ini']['clash_web_password'], password)
        self.assertIn('密码需至少 8 个字符', output.getvalue()); self.assertIn('两次输入的密码不一致', output.getvalue())
        self.assertNotIn(password, output.getvalue())
        with patch.object(module.getpass, 'getpass') as prompt, redirect_stdout(io.StringIO()):
            self.assertEqual(module.main(['--root', str(self.root), '--yes']), 0)
        prompt.assert_not_called()
        self.assertEqual(load_settings(Layout(self.root))['ini']['clash_web_password'], password)

    def test_deployer_rejects_short_initial_password_before_writing(self):
        import hashlib
        archive = self.base / 'lovestgateway-wizard-test-debian-amd64.tar.gz'
        with self.assertRaisesRegex(ManagementError, 'DASHBOARD_PASSWORD_TOO_SHORT'):
            Deployer(Layout(self.root)).deploy(archive, hashlib.sha256(archive.read_bytes()).hexdigest(),
                                              interface='ens18', startup='disabled', initial_password='seven77')
        self.assertFalse((self.root / 'etc/lovestgw').exists())

    def test_chinese_help_argument_errors_and_error_codes(self):
        help_result = self.run_install('--help')
        self.assertIn('用法:', help_result.stdout); self.assertIn('开机自启', help_result.stdout)
        invalid = self.run_install('--startup', 'invalid', '--yes')
        self.assertIn('无效选项', invalid.stderr)
        self.assertNotIn('invalid choice', invalid.stderr)
        self.assertIn('运行依赖', error_text(ManagementError('DEPENDENCY_REQUIRED:private_value')))
        self.assertNotIn('private_value', error_text(ManagementError('DEPENDENCY_REQUIRED:private_value')))


class StartupPlanTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.layout = Layout(self.temp.name)
        self.original = {'lovestgw': {'active': False, 'enabled': True},
                         'lovestgw-subscription': {'active': True, 'enabled': False}}
        self.states = []; self.waits = []
        self.system = SimpleNamespace(status=lambda: self.original, stop_all=lambda: None,
                        restore_services=lambda value: self.states.append(value),
                        wait=lambda settings: self.waits.append('core'))
        self.candidates = {'etc/lovestgw/maintenance.json': b'{"auto_update":false}',
                           'etc/systemd/system/lovestgw-settings.service': b'fixture'}
        def install(_):
            for path, raw in self.candidates.items(): atomic_write(self.layout, path, raw)
        self.deployer = Deployer(self.layout, self.system, install)
        self.package = SimpleNamespace(build={'version': 'fixture'})

    def apply(self, startup=None, fresh=True):
        with operation_lock(self.layout): return self.deployer._apply(self.package, self.candidates, fresh, startup)

    def test_fresh_all_startup_modes_and_optional_features_stay_off(self):
        for mode, active, enabled in [('auto', True, True), ('manual', True, False), ('disabled', False, False)]:
            with self.subTest(mode=mode):
                self.states.clear(); self.waits.clear()
                result = self.apply(mode)
                for unit in ('lovestgw', 'lovestgw-subscription', 'lovestgw-settings'):
                    self.assertEqual(result['services'][unit], {'active': active, 'enabled': enabled})
                self.assertEqual(result['services']['lovestgw-maintenance.timer'], {'active': False, 'enabled': False})
                self.assertEqual(self.waits, ['core'] if active else [])
                self.assertEqual(self.original['lovestgw'], {'active': False, 'enabled': True})

    def test_upgrade_preserves_core_and_initializes_settings(self):
        result = self.apply(fresh=False)
        self.assertEqual(result['startup'], 'preserve')
        self.assertEqual(result['services']['lovestgw'], self.original['lovestgw'])
        self.assertEqual(result['services']['lovestgw-settings'], {'active': False, 'enabled': True})

    def test_failed_startup_verification_restores_original_service_states(self):
        self.system.verify_services = lambda _: (_ for _ in ()).throw(ManagementError('SERVICE_STATE_MISMATCH'))
        with self.assertRaisesRegex(ManagementError, 'DEPLOY_FAILED_ROLLED_BACK'): self.apply('auto')
        self.assertEqual(self.states[-1], self.original)
        self.assertFalse(self.layout.path('etc/systemd/system/lovestgw-settings.service').exists())
        journal = json.loads(self.layout.path('var/lib/lovestgw/admin/transaction.json').read_bytes())
        self.assertEqual(journal['phase'], 'rolled_back')


if __name__ == '__main__': unittest.main()
