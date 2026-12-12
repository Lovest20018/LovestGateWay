"""Native editor transactions with a synthetic core namespace and intercepted binaries."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integration'))
import clash_policy
from clash_policy import protected_revision
from clash_ppsub import source_identity
from manage_common import Layout, ManagementError, atomic_write, read_bytes
from manage_config import ConfigManager
from manage_model import load_settings, settings_revision
from manage_runtime import System
from manage_subscription_schedule import identity
from mihomo_reload import NATIVE_RUNTIME, NATIVE_SOURCE, POLICY_STATUS, static_native_groups
import subscription_admin
import unified_editor
from test_mihomo_reload import BASE, Controller


class NativeReloadTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        class Fixture(Layout):
            live = True
            def require_root(self): pass
        self.layout = layout = Fixture(directory.name)
        self.system = system = System(layout, timeout=0.15)
        self.ini = layout.path('etc/paopaogw/files/ppgw.ini')
        ini = b'mode=suburl\nsuburl=ppsub@http://127.0.0.1/ppsub.json\nfast_node=check\nsubtime=1d\n'
        atomic_write(layout, 'etc/paopaogw/files/ppgw.ini', ini)
        atomic_write(layout, 'etc/paopaogw/revision-key', b'synthetic-key')
        provider = {'name': 'Test', 'url': 'https://provider.invalid/'}
        self.saved = {'exported_at': 'first', 'subs': [provider], 'node-groups': [{'name': 'MAIN'}],
                      'rules': [{'fixrule': ['MATCH,MAIN']}]}
        self.old = json.dumps(self.saved).encode()
        for path in (NATIVE_SOURCE, NATIVE_RUNTIME): atomic_write(layout, path, self.old)
        self.cache = 'var/lib/paopaogw/subscriptions/' + identity(provider) + '.json'
        atomic_write(layout, self.cache, b'{"fixture":true}')
        self.proc = layout.root / 'proc'
        self.tmp = self.proc / '123/root/tmp'
        self.tmp.mkdir(parents=True)
        self.tmp.joinpath('sniffbox_running.ini').write_bytes(ini)
        self.proc.joinpath('123/environ').write_bytes(b'')
        self.target = self.tmp / 'clash.yaml'
        self.target.write_text(json.dumps(BASE), encoding='utf-8')
        self.boot = 'a' * 36
        self.loaded_at = 1
        self.controller = Controller()
        self.document = deepcopy(self.saved)
        self.document['rules'][0]['fixrule'].insert(0, 'DOMAIN,example.test,REJECT')
        self.command_calls = []
        self.generated = []
        def command(*args, **kwargs):
            self.command_calls.append(args)
            stdout = '123' if '--property=MainPID' in args else 'a'*32 if '-rulehash' in args else ''
            if '-f' in args: self.assertIsInstance(yaml.safe_load(Path(args[-1]).read_bytes()), dict)
            return SimpleNamespace(returncode=0, stdout=stdout, stderr='')
        def request(path, *args):
            if path == '/sniffbox/reload/core':
                (self.tmp / 'sniffbox_running.ini').write_bytes(self.ini.read_bytes())
                self.loaded_at += 1
            return {'mode': 'suburl', 'clash_version': 'fixture', 'ppsub': True,
                    'fakeip': {'cidr': '7.0.0.0/8', 'mapped': 0},
                    'integration': {'config_revision': 'c'*64, 'boot_id': self.boot, 'loaded_at': self.loaded_at}}
        system.client = lambda: SimpleNamespace(request=request)
        system.command = command
        system.preflight = Mock()
        active = ('paopaogw', 'paopaogw-settings', 'paopaogw-subscription', 'paopaogw-maintenance.timer')
        system.status = lambda: {unit: {'active': unit in active, 'enabled': unit in active}
                                 for unit in (*active, 'paopaogw-api', 'paopaogw-observe')}
        self.admin = SimpleNamespace(core=system.client())
        proc_path = lambda path: self.proc if str(path) == '/proc' else Path(path)
        admin_state = layout.path('var/lib/paopaogw/admin')
        for item in (patch.object(clash_policy, 'STATE', admin_state),
                     patch.object(clash_policy, 'LAST_GOOD', admin_state / 'clash.last-good.yaml'),
                     patch('mihomo_reload.Path', side_effect=proc_path), patch('manage_runtime.Path', side_effect=proc_path),
                     patch('mihomo_reload.UnixController', return_value=self.controller),
                     patch('manage_subscription.subprocess.run', side_effect=self.generate),
                     patch.object(subscription_admin, 'management_layout', return_value=layout),
                     patch.object(subscription_admin, 'FILES', self.ini.parent),
                     patch.object(subscription_admin, 'CONFIG', self.ini),
                     patch.object(subscription_admin, 'config_values', return_value=load_settings(layout)['ini']),
                     patch.object(unified_editor, 'System', return_value=system)):
            item.start()
            self.addCleanup(item.stop)
        self.record_startup_policy()

    def record_startup_policy(self):
        identity = source_identity(load_settings(self.layout)['ini'])
        self.assertTrue(clash_policy.apply_candidate(self.target, identity, None, b'synthetic-key', lambda _: True))

    def generate(self, command, **kwargs):
        output = Path(command[command.index('-output') + 1])
        if '-ppsub' in command:
            env = kwargs['env']
            self.assertEqual(env['PPGW_SUB_CACHE_ONLY'], '1')
            stage = Path(env['PPGW_SUB_CACHE_DIR'])
            self.assertNotEqual(stage, self.layout.path(self.cache).parent)
            self.assertTrue((stage / self.layout.path(self.cache).name).is_file())
            doc = json.loads(Path(command[command.index('-ppsub')+1]).read_bytes())
            physical = deepcopy(BASE)
            physical['rules'] = doc['rules'][0]['fixrule']
            physical['proxy-groups'][0]['name'] = doc['node-groups'][0]['name']
            output.write_text(json.dumps(physical), encoding='utf-8')
            (stage / 'status.json').write_text(json.dumps({'subscriptions': [{'name':'Test','nodes':1,'source':'cache'}]}))
            self.generated.append(physical)
        else:
            self.assertIn('/tmp/clash_base.yaml', command)
            output.write_bytes(Path(command[command.index('-input')+1]).read_bytes())
        return SimpleNamespace(returncode=0)

    def save(self, dry_run=False, schedule=False):
        body = {'edit_kind':'ppsub','value':json.dumps(self.document),'operation_id':'native-test-001',
                'base_revision':subscription_admin.revision(self.ini.read_bytes()), 'settings_revision':settings_revision(self.layout),
                'settings_patch':{'ini':{'subtime':'9h'}} if schedule else {}, 'dry_run':dry_run}
        if dry_run: return unified_editor.handle(self.admin, body)
        layout, system, patch, options, verify = unified_editor.candidate(self.admin, body)
        return ConfigManager(layout, system).apply(patch, body['settings_revision'], verify=verify, **options)

    def test_preview_and_apply_check_live_receipts_and_keep_core_and_selection(self):
        preview = self.save(dry_run=True, schedule=True)
        self.assertEqual(preview['action'], 'mihomo_reload')
        self.assertTrue(preview['editor_changed'])
        self.assertFalse(self.controller.calls)
        self.assertEqual(read_bytes(self.layout, NATIVE_SOURCE), self.old)
        result = self.save(schedule=True)
        self.assertEqual(result['runtime']['boot_id'], self.boot)
        self.assertEqual(result['action'], 'mihomo_reload')
        self.assertEqual(self.loaded_at, 2)
        self.assertEqual(self.controller.selected, 'DIRECT')
        self.assertEqual(self.controller.doc['mode'], 'global')
        self.assertEqual(self.controller.doc['rules'], self.document['rules'][0]['fixrule'])
        self.assertEqual(sum(call[:2] == ('PUT','/configs?force=false') for call in self.controller.calls), 1)
        self.assertFalse(any('restart' in args for args in self.command_calls))
        for path in (NATIVE_SOURCE, NATIVE_RUNTIME):
            self.assertEqual(json.loads(read_bytes(self.layout, path)), self.document)
        self.assertEqual(self.target.read_bytes(), (self.tmp / 'clash.yaml.last').read_bytes())
        stored = yaml.safe_load(self.target.read_bytes())
        self.assertEqual(stored, self.generated[-1])
        baseline = (self.tmp / 'ppgw_state.last').read_text()
        self.assertIn('last_rule_hash='+'a'*32, baseline)
        self.assertIn('last_ppsub_hash='+hashlib.md5(read_bytes(self.layout,NATIVE_RUNTIME)).hexdigest(), baseline)
        status = json.loads(read_bytes(self.layout, POLICY_STATUS))
        self.assertEqual(status['source_revision'], protected_revision(self.generated[-1], b'synthetic-key'))
        self.assertEqual(status['effective_revision'], protected_revision(stored, b'synthetic-key'))
        self.assertIn('mihomo_source_policy', self.system.verify_current(load_settings(self.layout)))

    def test_fallback_or_stale_effective_yaml_fails_readiness(self):
        settings = load_settings(self.layout)
        self.system.timeout = .05
        self.assertEqual(self.system.wait(settings)['status'], 'running')
        self.target.write_text('rules: []')
        with self.assertRaisesRegex(ManagementError, 'READINESS_TIMEOUT'):
            self.system.wait(settings)
        self.assertFalse(clash_policy.apply_candidate(self.target, source_identity(settings['ini']),
                                                      None, b'synthetic-key', lambda _: False))
        with self.assertRaisesRegex(ManagementError, 'READINESS_TIMEOUT'):
            self.system.wait(settings)

    def test_renamed_group_inherits_the_running_selection(self):
        self.document['node-groups'][0]['name'] = 'New'
        self.document['rules'][0]['fixrule'] = ['MATCH,New']
        self.assertEqual(static_native_groups(self.saved, self.document), {'MAIN':'New'})
        self.assertEqual(self.save(dry_run=True)['action'], 'mihomo_reload')
        self.assertEqual(self.save()['action'], 'mihomo_reload')
        self.assertIn(('PUT', '/proxies/New', {'name':'DIRECT'}), self.controller.calls)
        self.assertEqual(self.controller.selected, 'DIRECT')

    def test_incomplete_cache_or_stale_policy_needs_a_restart(self):
        original = read_bytes(self.layout, POLICY_STATUS)
        status = json.loads(original)
        status['policy_revision'] = 'outdated'
        atomic_write(self.layout, POLICY_STATUS, json.dumps(status).encode())
        self.assertEqual(self.save(dry_run=True)['action'], 'restart')
        self.assertFalse(self.generated)
        atomic_write(self.layout, POLICY_STATUS, original)
        self.layout.path(self.cache).unlink()
        self.assertEqual(self.save(dry_run=True)['action'], 'restart')
        self.assertFalse(self.controller.calls)

    def test_schedule_only_reload_requires_same_boot_same_revision_and_fresh_loaded_ini(self):
        self.document = deepcopy(self.saved)
        old = self.system.runtime()
        result = self.save(schedule=True)
        self.assertEqual(result['action'], 'reload')
        self.assertEqual(result['runtime']['boot_id'], self.boot)
        self.assertFalse(self.generated)
        settings = load_settings(self.layout)
        self.assertEqual(settings['ini']['subtime'], '9h')
        self.assertIn('core_ini', self.system.verify_current(settings))
        self.assertFalse(any('restart' in args for args in self.command_calls))
        for bad in ({'boot_id':'b'*36}, {'config_revision':'d'*64}, {'loaded_at':self.loaded_at}):
            with self.subTest(bad=bad), self.assertRaisesRegex(ManagementError, 'READINESS_TIMEOUT'):
                self.system.wait(settings, {**old, **bad}, 'reload', schedule_only=True)
        (self.tmp / 'sniffbox_running.ini').write_bytes(self.ini.read_bytes().replace(b'9h', b'4h'))
        with self.assertRaisesRegex(ManagementError, 'READINESS_TIMEOUT'):
            self.system.wait(settings, old, 'reload', schedule_only=True)

    def test_changed_subscriptions_features_and_dynamic_rules_restart_before_generation(self):
        for section, key, value in [('subs','url','https://other.invalid'),('subs','name','Other'),('subs','isforced',True),
                ('node-groups','smart',True),('node-groups','failover',True),('node-groups','monitor_url','https://test.invalid'),
                ('node-groups','expected_status','200'),('node-groups','retries',3),('node-groups','use_pre_proxy',True),
                ('node-groups','pre_proxy_group','DIRECT'),
                ('rules','url','https://rules.invalid')]:
            with self.subTest(key=key):
                self.document = deepcopy(self.saved)
                self.document[section][0][key] = value
                if key == 'use_pre_proxy': self.document[section][0]['pre_proxy_group'] = 'DIRECT'
                self.assertEqual(self.save(dry_run=True)['action'], 'restart')
        for key in ('global_monitor','restart_cron','shadowsocks_in'):
            self.document = {**self.saved, key:{'enable':False}}
            self.assertEqual(self.save(dry_run=True)['action'], 'restart')
        self.assertFalse(self.generated)

    def test_uncertain_controller_result_restores_both_inputs_and_verifies_original(self):
        self.controller.changed = True  # identity changed after PUT
        def restore(states):
            self.assertEqual(list(states), ['paopaogw'])
            self.assertEqual(read_bytes(self.layout, NATIVE_SOURCE), self.old)
            self.assertEqual(read_bytes(self.layout, NATIVE_RUNTIME), self.old)
            self.controller.doc = deepcopy(BASE)
            self.boot = 'b'*36
        self.system.restore_services = Mock(side_effect=restore)
        self.system.verify_services = Mock()
        self.system.verify_current = Mock()
        with self.assertRaisesRegex(ManagementError, 'APPLY_FAILED_ROLLED_BACK'): self.save()
        self.system.restore_services.assert_called_once()
        self.system.verify_current.assert_called_once()
        self.assertEqual(ConfigManager(self.layout,self.system).journal()['phase'], 'rolled_back')

    def test_failure_after_writing_runtime_files_restarts_and_verifies_original_source(self):
        initial_ini = self.ini.read_bytes()
        original_request = self.controller.request
        def controller(method, path, body=None):
            if path == '/version':
                self.assertEqual(yaml.safe_load(self.target.read_bytes())['rules'], self.document['rules'][0]['fixrule'])
                self.assertEqual(json.loads(read_bytes(self.layout, POLICY_STATUS))['apply_method'], 'mihomo_reload')
                raise OSError('lost final reply')
            return original_request(method, path, body)
        self.controller.request = controller
        original_command = self.system.command
        def command(*args, **kwargs):
            if args == ('systemctl', 'restart', 'paopaogw'):
                self.assertEqual(self.ini.read_bytes(), initial_ini)
                for path in (NATIVE_SOURCE, NATIVE_RUNTIME):
                    self.assertEqual(read_bytes(self.layout, path), self.old)
                self.boot = 'b'*36
                (self.tmp / 'sniffbox_running.ini').write_bytes(initial_ini)
                self.controller.doc = deepcopy(BASE)
                self.target.write_text(json.dumps(BASE), encoding='utf-8')
                self.record_startup_policy()
            return original_command(*args, **kwargs)
        self.system.command = command
        with self.assertRaisesRegex(ManagementError, 'APPLY_FAILED_ROLLED_BACK'):
            self.save(schedule=True)
        self.assertEqual(self.command_calls.count(('systemctl','restart','paopaogw')), 1)
        self.assertEqual(yaml.safe_load(clash_policy.LAST_GOOD.read_bytes()), BASE)
        self.assertEqual(json.loads(read_bytes(self.layout, POLICY_STATUS))['effective_revision'],
                         protected_revision(BASE, b'synthetic-key'))
        self.assertIn('mihomo_source_policy', self.system.verify_current(load_settings(self.layout)))
        self.assertEqual(ConfigManager(self.layout, self.system).journal()['phase'], 'rolled_back')
