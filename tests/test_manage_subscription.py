import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integration'))
from manage_common import Layout, ManagementError, digest
from manage_subscription_schedule import identity
from manage_backup import BackupStore
from manage_model import load_settings, validate
from manage_subscription import refresh_nodes, payload_content, compare_runtime_candidate


class SubscriptionCacheTransactionTests(unittest.TestCase):
    def test_complete_candidate_equivalence_preserves_types_lists_and_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            running, candidate = Path(temporary) / 'running.yaml', Path(temporary) / 'candidate.yaml'
            running.write_text('proxies: [{name: A, password: yes, port: 443}]\nrules: [MATCH,A]\n')
            system = SimpleNamespace(command=lambda *args: SimpleNamespace(stdout='123'))
            def compare(text):
                candidate.write_text(text)
                return compare_runtime_candidate(system, '123', candidate, runtime=running)
            self.assertEqual(compare('rules: [MATCH,A]\nproxies: [{port: 443, password: yes, name: A}]\n'),
                             'running_config_equivalent')
            for text in ('proxies: [{name: A, password: true, port: 443}]\nrules: [MATCH,A]\n',
                         'proxies: [{name: A, password: yes, port: 443}]\nrules: [MATCH,DIRECT]\n'):
                self.assertEqual(compare(text), 'effective_config_changed')
            self.assertEqual(compare('proxies: []\nproxies: []\n'), 'runtime_uncomparable')
            system.command = lambda *args: SimpleNamespace(stdout='124')
            self.assertEqual(compare('proxies: []\n'), 'runtime_changed_during_comparison')

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.layout = Layout(self.temp.name)
        self.cache = self.layout.path('var/lib/paopaogw/subscriptions')
        self.cache.mkdir(parents=True)
        self.provider = {'name': 'Airport', 'url': 'https://example.com/a'}
        self.filename = identity(self.provider) + '.json'
        self.original = b'{"raw_yaml":"previous valid nodes"}\n'
        (self.cache / self.filename).write_bytes(self.original)
        source=self.layout.path('etc/paopaogw/files/ppsub.json'); source.parent.mkdir(parents=True)
        source.write_text(json.dumps({'subs':[{'name':'Airport','url':'https://example.com/a'}]}))
        self.commands = []
        self.rows = [{'name': 'Airport', 'nodes': 3, 'source': 'fresh', 'update_failed': False}]
        self.validation_fails = False
        self.readiness_fails_once = False
        self.waits = 0
        self.system = SimpleNamespace(command=self.command, wait=self.wait)

    def command(self, *args):
        self.commands.append(args)
        return SimpleNamespace(stdout='123' if 'MainPID' in ' '.join(args) else '')

    def wait(self, settings):
        self.waits += 1
        if self.readiness_fails_once and self.waits == 1:
            raise RuntimeError('synthetic readiness failure')

    def stage_fresh(self, stage, payload, at=2):
        data = {'version': 1, 'name': self.provider['name'], 'url_sha256': digest(self.provider['url'].encode()),
                'raw_yaml': payload, 'saved_at': at}
        (stage / self.filename).write_bytes(json.dumps(data).encode())
        self.rows[0]['payload_sha256'] = digest(payload.encode())
        (stage / 'status.json').write_text(json.dumps({'subscriptions': self.rows}))

    def execute(self, command, **kwargs):
        if '-ppsub' in command:
            stage = Path(kwargs['env']['PPGW_SUB_CACHE_DIR'])
            self.assertEqual(kwargs['env']['PPGW_SUB_CACHE_ONLY'], '0')
            self.assertEqual(list(stage.iterdir()), [])
            self.assertEqual(Path(kwargs['env']['PPGW_SUB_CACHE_FALLBACK']), self.cache)
            self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
            self.stage_fresh(stage, 'new valid nodes')
            Path(command[command.index('-output') + 1]).write_text('proxies: []\n')
        elif '-input' in command:
            self.assertIn('/tmp/clash_base.yaml', command)
            Path(command[command.index('-output') + 1]).write_text('geodata-mode: true\nproxies: []\n')
        elif '-t' in command and '-f' in command and self.validation_fails:
            raise RuntimeError('synthetic invalid subscription')
        elif '-f' in command:
            self.assertIn('geodata-mode: true', Path(command[command.index('-f') + 1]).read_text())
        return SimpleNamespace(returncode=0)

    def test_cache_write_failure_is_not_a_successful_refresh(self):
        self.rows[0].update(source='cache', update_failed=True, cache_write_failed=True)
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            with self.assertRaisesRegex(ManagementError, 'SUBSCRIPTION_CACHE_WRITE_FAILED'):
                refresh_nodes(self.layout, self.system)
        self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
        self.assertEqual(self.waits, 0)

    def test_partial_download_publishes_only_the_fresh_provider(self):
        other = {'name': 'Other', 'url': 'https://example.com/other'}
        old = self.cache / (identity(other) + '.json')
        old.write_bytes(b'prior nodes')
        self.layout.path('etc/paopaogw/files/ppsub.json').write_text(json.dumps({'subs': [self.provider, other]}))
        self.rows.append({'name': 'Other', 'nodes': 2, 'source': 'cache', 'update_failed': True})
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            rows = refresh_nodes(self.layout, self.system)
        self.assertEqual(rows[0]['result'], 'updated')
        self.assertTrue(rows[1]['update_failed'])
        self.assertEqual(old.read_bytes(), b'prior nodes')
        store = BackupStore(self.layout)
        self.assertNotIn(old.relative_to(self.layout.root).as_posix(), store.index(store.list()[0])['files'])

    def test_incomplete_writes_cannot_reuse_old_status_or_report_success(self):
        (self.cache / 'status.json').write_text(json.dumps({'subscriptions': self.rows}))
        for failure in ('missing_status', 'missing_file', 'wrong_provider', 'stale_payload'):
            def execute(command, **kwargs):
                result = self.execute(command, **kwargs)
                if '-ppsub' in command:
                    stage = Path(kwargs['env']['PPGW_SUB_CACHE_DIR'])
                    if failure == 'missing_status': (stage / 'status.json').unlink()
                    elif failure == 'missing_file': (stage / self.filename).unlink()
                    else:
                        value = json.loads((stage / self.filename).read_bytes())
                        value['name' if failure == 'wrong_provider' else 'raw_yaml'] = 'stale'
                        (stage / self.filename).write_text(json.dumps(value))
                return result
            with self.subTest(failure=failure), patch('manage_subscription.subprocess.run', side_effect=execute):
                with self.assertRaises((ManagementError, OSError)):
                    refresh_nodes(self.layout, self.system)
                self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
                self.assertEqual(self.waits, 0)

    def test_scheduled_backups_exclude_other_providers_and_prune_only_completed_jobs(self):
        store = BackupStore(self.layout)
        other = self.cache / ('b'*64 + '.json')
        other.write_bytes(b'not selected')
        manual = store.create([], {'kind': 'subscription', 'trigger': 'manual'})
        pending = store.create([], {'kind': 'subscription', 'trigger': 'scheduled'})
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            refresh_nodes(self.layout, self.system, trigger='scheduled')
            self.original = (self.cache / self.filename).read_bytes()
            refresh_nodes(self.layout, self.system, trigger='scheduled')
        snapshots = set(store.list()) - {manual, pending}
        self.assertEqual(len(snapshots), 1)
        current = snapshots.pop()
        self.assertEqual(set(store.index(current)['files']), {
            'var/lib/paopaogw/subscriptions/' + name for name in (self.filename, 'status.json')})
        another = store.create([], {'kind': 'subscription', 'trigger': 'scheduled'})
        store.finish_scheduled(another, keep=1)
        self.assertEqual(set(store.list()), {manual, pending, another})
        store.finish_scheduled(another, byte_limit=1)
        self.assertEqual(set(store.list()), {manual, pending})

    def test_first_import_and_replacing_all_urls_seed_cache_only_on_commit(self):
        from unittest.mock import PropertyMock
        from manage_config import ConfigManager
        from manage_model import settings_revision
        from test_manage_config import FakeSystem
        from subprocess import CalledProcessError
        system = FakeSystem()
        system.command = self.command
        system.wait = lambda settings: {'status': 'running'}
        system.verify_services = lambda states: None
        manager = ConfigManager(self.layout, system)
        source = self.layout.path('etc/paopaogw/files/ppsub.json')
        source.unlink()
        (self.cache / self.filename).unlink()
        patch_data = {'ini': {'mode': 'suburl', 'suburl': 'ppsub@http://127.0.0.1/ppsub.json'}}
        def generate(layout, pid, path, output, env, timeout):
            self.assertEqual(json.loads(path.read_bytes())['subs'], [self.provider])
            self.assertEqual(json.loads(env['PPGW_SUB_REFRESH_NAMES']), ['Airport'])
            self.stage_fresh(Path(env['PPGW_SUB_CACHE_DIR']), 'first nodes')
        with patch.object(Layout, 'live', new_callable=PropertyMock, return_value=True), \
                patch.object(Layout, 'require_root'), patch('manage_subscription.generate_ppsub') as fetch:
            for url in ('https://example.com/a', 'https://example.com/b'):
                self.provider['url'] = url
                self.filename = identity(self.provider) + '.json'
                raw = json.dumps({'subs': [self.provider]}).encode()
                base = settings_revision(self.layout)
                fetch.reset_mock()
                manager.apply(patch_data, base, dry_run=True, ppsub_update=raw)
                fetch.assert_not_called()
                fetch.side_effect = CalledProcessError(1, 'fixture')
                with self.assertRaisesRegex(ManagementError, 'SUBSCRIPTION_NODES_UNAVAILABLE'):
                    manager.apply(patch_data, base, ppsub_update=raw)
                self.assertEqual(settings_revision(self.layout), base)
                self.assertFalse((self.cache / self.filename).exists())
                fetch.side_effect = generate
                system.fail = True
                with self.assertRaisesRegex(ManagementError, 'APPLY_FAILED_ROLLED_BACK'):
                    manager.apply(patch_data, base, ppsub_update=raw)
                self.assertEqual(settings_revision(self.layout), base)
                self.assertFalse((self.cache / self.filename).exists())
                system.fail = False
                manager.apply(patch_data, base, ppsub_update=raw)
                self.assertEqual(source.read_bytes(), raw)
                self.assertTrue((self.cache / self.filename).is_file())
                self.assertEqual(fetch.call_count, 3)

    def test_process_exit_at_both_publication_boundaries_restores_multiple_providers(self):
        import subprocess
        from manage_common import require_idle
        from manage_config import ConfigManager
        from manage_subscription_schedule import identity
        providers = [{'name': name, 'url': 'https://example.com/' + name} for name in ('A', 'B')]
        self.layout.path('etc/paopaogw/files/ppsub.json').write_text(json.dumps({'subs': providers}))
        original = {identity(row) + '.json': json.dumps({'raw_yaml': 'old ' + row['name']}).encode() for row in providers}
        for name, raw in original.items(): (self.cache / name).write_bytes(raw)
        fixture = Path(__file__).parent / 'fixtures/subscription_crash.py'
        for point in ('first_provider', 'before_verification'):
            with self.subTest(point=point):
                result = subprocess.run([sys.executable, '-B', '-X', 'utf8', str(fixture), str(self.layout.root), point],
                                        capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode, 77, result.stderr)
                payloads = [(self.cache / name).read_bytes() for name in original]
                self.assertEqual(sum(raw != original[name] for name, raw in zip(original, payloads)),
                                 1 if point == 'first_provider' else 2)
                with self.assertRaisesRegex(ManagementError, 'RECOVERY_REQUIRED'): require_idle(self.layout)
                self.assertEqual(ConfigManager(self.layout, self.system).recover()['status'], 'rolled_back')
                self.assertEqual({name: (self.cache / name).read_bytes() for name in original}, original)
                require_idle(self.layout)

    def test_interrupted_publication_is_durable_and_recovery_is_unified(self):
        from manage_common import atomic_write, require_idle
        from manage_config import ConfigManager
        for phase in ('first_provider', 'before_verification'):
            with self.subTest(phase=phase):
                # BaseException models abrupt termination: exception rollback
                # cannot run. The child-process test covers actual os._exit.
                class Interrupted(BaseException): pass
                def publish(layout, path, raw, *args, **kwargs):
                    atomic_write(layout, path, raw, *args, **kwargs)
                    if phase == 'first_provider' and path.endswith(self.filename): raise Interrupted()
                def progress(stage):
                    if phase == 'before_verification' and stage == 'verifying':
                        # Actual startup rewrites derived status metadata.
                        (self.cache / 'status.json').write_text('{"at":123,"source":"cache"}')
                        raise Interrupted()
                with patch('manage_subscription.subprocess.run', side_effect=self.execute), \
                        patch('manage_subscription.atomic_write', side_effect=publish):
                    with self.assertRaises(Interrupted): refresh_nodes(self.layout, self.system, progress=progress)
                with self.assertRaisesRegex(ManagementError, 'RECOVERY_REQUIRED'): require_idle(self.layout)
                journal = json.loads(self.layout.path('var/lib/paopaogw/admin/transaction.json').read_bytes())
                candidate = self.layout.path('var/backups/paopaogw/' + journal['backup'] + '/candidate')
                self.assertTrue(list(candidate.iterdir()))
                self.assertEqual(ConfigManager(self.layout, self.system).recover()['status'], 'rolled_back')
                self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
                require_idle(self.layout)

    def test_external_provider_edit_blocks_restore_without_overwriting_any_cache(self):
        from manage_config import ConfigManager
        from manage_common import require_idle
        class Interrupted(BaseException): pass
        def progress(stage):
            if stage == 'verifying': raise Interrupted()
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            with self.assertRaises(Interrupted): refresh_nodes(self.layout, self.system, progress=progress)
        external = b'{"raw_yaml":"external replacement"}'
        (self.cache / self.filename).write_bytes(external)
        with self.assertRaisesRegex(ManagementError, 'SUBSCRIPTION_ROLLBACK_UNCONFIRMED'):
            ConfigManager(self.layout, self.system).recover()
        self.assertEqual((self.cache / self.filename).read_bytes(), external)
        with self.assertRaisesRegex(ManagementError, 'RECOVERY_REQUIRED'): require_idle(self.layout)

    def test_unconfirmed_recovery_blocks_conflicting_operations_until_retry(self):
        from manage_common import require_idle
        from manage_config import ConfigManager
        self.system.wait = lambda _: (_ for _ in ()).throw(RuntimeError('unavailable'))
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            with self.assertRaisesRegex(ManagementError, 'SUBSCRIPTION_ROLLBACK_UNCONFIRMED'):
                refresh_nodes(self.layout, self.system)
        with self.assertRaisesRegex(ManagementError, 'RECOVERY_REQUIRED'): require_idle(self.layout)
        with self.assertRaisesRegex(ManagementError, 'RECOVERY_REQUIRED'): refresh_nodes(self.layout, self.system)
        with self.assertRaisesRegex(ManagementError, 'SUBSCRIPTION_ROLLBACK_UNCONFIRMED'):
            ConfigManager(self.layout, self.system).recover()
        self.system.wait = self.wait
        self.assertEqual(ConfigManager(self.layout, self.system).recover()['status'], 'rolled_back')
        require_idle(self.layout)

    def test_manual_schedule_is_valid_and_other_interval_values_remain_bounded(self):
        self.assertEqual(validate('ini', 'subtime', 'manual'), 'manual')
        self.assertEqual(validate('ini', 'subtime', '365d'), '365d')
        for value in ('manual; command', '0d', '10000d'):
            with self.assertRaises(ValueError): validate('ini', 'subtime', value)

    def test_invalid_payload_preserves_live_cache_and_running_service(self):
        self.validation_fails = True
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            with self.assertRaises(RuntimeError): refresh_nodes(self.layout, self.system)
        self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
        self.assertFalse(any('restart' in cmd for cmd in self.commands))

    def test_total_download_failure_keeps_nodes_without_restarting(self):
        self.rows[0].update(source='cache', update_failed=True)
        with patch('manage_subscription.subprocess.run', side_effect=self.execute), \
                self.assertLogs('paopaogw.subscription', level='INFO') as events:
            rows = refresh_nodes(self.layout, self.system)
        self.assertIn('trigger=manual', events.output[0])
        self.assertIn('action=none reason=fetch_failed_kept_cache outcome=retained', events.output[0])
        self.assertTrue(rows[0]['update_failed'])
        self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
        self.assertFalse(any('restart' in cmd for cmd in self.commands))

    def test_new_nodes_publish_only_after_validation_and_survive_readiness(self):
        running = self.layout.root / 'running.yaml'
        running.write_text('geodata-mode: true\nproxies: [{name: A}]\n')
        with patch('manage_subscription.subprocess.run', side_effect=self.execute), \
                patch('manage_subscription.compare_runtime_candidate', side_effect=lambda *args: compare_runtime_candidate(*args, runtime=running)), \
                self.assertLogs('paopaogw.subscription', level='INFO') as events:
            rows = refresh_nodes(self.layout, self.system)
        self.assertIn('action=restart reason=effective_config_changed outcome=applied', events.output[0])
        self.assertEqual(rows[0]['result'], 'updated')
        self.assertEqual(rows[0]['name'], self.rows[0]['name'])
        self.assertIn(b'new valid nodes', (self.cache / self.filename).read_bytes())
        self.assertEqual(self.waits, 1)
        self.assertEqual(self.commands.count(('systemctl', 'restart', 'paopaogw')), 1)

    def test_equivalent_generated_candidate_publishes_cache_without_restart(self):
        from clash_ppsub import source_identity
        config = self.layout.path('etc/paopaogw/files/ppgw.ini')
        config.write_text('#paopao-gateway\nmode=suburl\ndns_ip=192.0.2.53\ndns_port=5304\n'
                          'suburl=ppsub@http://127.0.0.1/ppsub.json\ndns_burn=yes\nex_dns=192.0.2.54:53\n')
        config.with_name('clash-policy.json').write_text(json.dumps({
            'schema': 1, 'source_identity': source_identity(load_settings(self.layout)['ini']),
            'sections': {'rules': ['MATCH,DIRECT']}, 'reference_renames': {}}))
        running = self.layout.root / 'running.yaml'
        running.write_text('geodata-mode: true\nproxies: []\nrules:\n- MATCH,DIRECT\n')

        def execute(command, **kwargs):
            if '-ppsub' in command:
                env = kwargs['env']
                self.assertEqual((env['dns_burn'], env['dns_ip'], env['dns_port'], env['ex_dns']),
                                 ('yes', '192.0.2.53', '5304', '192.0.2.54:53'))
            result = self.execute(command, **kwargs)
            if '-input' in command:
                Path(command[-1]).write_text('geodata-mode: yes\nproxies: []\nrules:\n- MATCH,REJECT\n')
            if '-f' in command:
                self.assertIn('MATCH,DIRECT', Path(command[-1]).read_text())
            return result

        with patch('manage_subscription.subprocess.run', side_effect=execute), \
                patch('manage_subscription.compare_runtime_candidate', side_effect=lambda *args: compare_runtime_candidate(*args, runtime=running)), \
                self.assertLogs('paopaogw.subscription', level='INFO') as events:
            rows = refresh_nodes(self.layout, self.system, trigger='scheduled')
        self.assertIn('trigger=scheduled', events.output[0])
        self.assertIn('action=none reason=running_config_equivalent outcome=cached', events.output[0])
        self.assertEqual(rows[0]['core_action'], 'none')
        self.assertIn(b'new valid nodes', (self.cache / self.filename).read_bytes())
        self.assertFalse(any('restart' in command for command in self.commands))

    def test_selected_refresh_sends_only_chosen_names_and_rejects_unknown_provider(self):
        def execute(command, **kwargs):
            if '-ppsub' in command:
                self.assertEqual(json.loads(kwargs['env']['PPGW_SUB_REFRESH_NAMES']), ['Airport'])
            return self.execute(command, **kwargs)
        with patch('manage_subscription.subprocess.run', side_effect=execute):
            refresh_nodes(self.layout, self.system, ['Airport'])
            with self.assertRaisesRegex(ValueError, 'INVALID_EDITOR_REQUEST'):
                refresh_nodes(self.layout, self.system, ['Unknown'])

    def test_failed_load_restores_original_nodes_and_verifies_recovery(self):
        self.readiness_fails_once = True
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            with self.assertRaises(RuntimeError): refresh_nodes(self.layout, self.system)
        self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
        self.assertEqual(self.waits, 2)
        self.assertEqual(self.commands.count(('systemctl', 'restart', 'paopaogw')), 2)

    def test_metadata_only_update_accepts_new_timestamp_without_restart(self):
        from manage_subscription_schedule import identity
        provider = {'name': 'Airport', 'url': 'https://example.com/a'}
        self.filename = identity(provider) + '.json'
        self.original = b'{"raw_yaml":"same payload", "saved_at": 1}\n'
        (self.cache / self.filename).write_bytes(self.original)
        def execute(command, **kwargs):
            result = self.execute(command, **kwargs)
            if '-ppsub' in command:
                stage = Path(kwargs['env']['PPGW_SUB_CACHE_DIR'])
                self.stage_fresh(stage, 'same payload')
            return result
        with patch('manage_subscription.subprocess.run', side_effect=execute):
            rows = refresh_nodes(self.layout, self.system)
        self.assertEqual(rows[0]['result'], 'unchanged')
        self.assertEqual(json.loads((self.cache / self.filename).read_bytes())['saved_at'], 2)
        self.assertEqual(self.waits, 0)
        self.assertFalse(any('restart' in cmd for cmd in self.commands))

    def test_failed_recovery_records_attempt_and_requires_runtime_check(self):
        from manage_subscription_schedule import read_state, identity
        def failed_wait(settings):
            self.waits += 1
            raise ManagementError('READINESS_TIMEOUT')
        self.system.wait = failed_wait
        with patch('manage_subscription.subprocess.run', side_effect=self.execute):
            with self.assertRaisesRegex(ManagementError, '^SUBSCRIPTION_ROLLBACK_UNCONFIRMED$'):
                refresh_nodes(self.layout, self.system)
        self.assertEqual((self.cache / self.filename).read_bytes(), self.original)
        self.assertEqual(self.waits, 2)
        entry = read_state(self.layout)[identity({'name':'Airport','url':'https://example.com/a'})]
        self.assertEqual(entry['result'], 'failed')
        self.assertEqual(entry['error_category'], 'SUBSCRIPTION_ROLLBACK_UNCONFIRMED')

    def test_recovery_error_is_not_hidden_by_failure_to_record_result(self):
        self.system.wait = lambda settings: (_ for _ in ()).throw(ManagementError('READINESS_TIMEOUT'))
        with patch('manage_subscription.subprocess.run', side_effect=self.execute), \
                patch('manage_subscription_schedule.record_results', side_effect=OSError('status unavailable')):
            with self.assertRaisesRegex(ManagementError, '^SUBSCRIPTION_ROLLBACK_UNCONFIRMED$'):
                refresh_nodes(self.layout, self.system)

    def test_comparison_preserves_credentials_scalar_types_hosts_and_node_order(self):
        def content(text): return payload_content(json.dumps({'raw_yaml': text, 'saved_at': 1}).encode())
        baseline = 'proxies: [{name: A, password: yes, port: 443}, {name: B}]\nhosts: {node.test: 192.0.2.1}\n'
        self.assertEqual(content(baseline), content(baseline.replace('name: A, password: yes', 'password: yes, name: A') + '# comment\n'))
        for changed in (baseline.replace('password: yes', 'password: true'),
                        baseline.replace('password: yes', 'password: "yes"'),
                        baseline.replace('192.0.2.1', '192.0.2.2'),
                        baseline.replace('[{name: A, password: yes, port: 443}, {name: B}]', '[{name: B}, {name: A, password: yes, port: 443}]')):
            self.assertNotEqual(content(baseline), content(changed))

    def test_comparison_tracks_dns_resolvers_and_policy_but_ignores_yaml_formatting(self):
        def content(text): return payload_content(json.dumps({'raw_yaml': text}).encode())
        baseline = '''\
proxies: [{name: A, server: node.example}]
dns:
  nameserver: [https://doh.example/dns-query/original]
  proxy-server-nameserver-policy:
    node.example: [https://doh.example/dns-query/private]
    other.example: [tls://dot.example]
'''
        reordered = '''\
dns:
  proxy-server-nameserver-policy:
    other.example: [tls://dot.example] # formatting only
    node.example: [https://doh.example/dns-query/private]
  nameserver: [https://doh.example/dns-query/original]
proxies: [{server: node.example, name: A}]
'''
        self.assertEqual(content(baseline), content(reordered))
        self.assertNotEqual(content(baseline), content(baseline.replace('/original', '/rotated')))
        self.assertNotEqual(content(baseline), content(baseline.replace('/private', '/rotated')))
        self.assertNotEqual(content(baseline), content(baseline.replace('    node.example:', '    new.example:')))


if __name__ == '__main__': unittest.main()
