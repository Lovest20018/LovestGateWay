import base64
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch, PropertyMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integration'))
from manage_backup import BackupStore
from manage_common import Layout, ManagementError, digest, write_json, operation_lock, operation_lock_descriptor
from manage_config import JOURNAL
from manage_diagnostics import Diagnostics


class SyntheticSystem:
    preserve_units = {'lovestgw-settings'}

    def __init__(self):
        self.states = {'lovestgw': {'active': False, 'enabled': False},
                       'lovestgw-settings': {'active': True, 'enabled': True}}
        self.calls = []

    def status(self): return {name: dict(state) for name, state in self.states.items()}
    def stop_all(self): self.calls.append('stop')
    def restore_services(self, states): self.calls.append('restore'); self.states.update(states)
    def verify_services(self, states): self.calls.append('verify')
    def wait(self, settings): self.calls.append('wait'); return {'status': 'running'}


class DiagnosticsTests(unittest.TestCase):
    def test_public_maintenance_codes_and_legacy_subscription_kind(self):
        from manage_operations import record
        from manage_diagnostics import public_code
        from mihomo_update import ERROR_MESSAGES
        for code in ERROR_MESSAGES:
            self.assertEqual(public_code(code), code)
        self.assertEqual(public_code('private'), 'OPERATION_FAILED')
        record(self.layout, 'subscription', {'id': 'old', 'status': 'applied'})
        record(self.layout, 'mihomo', {'id': 'busy', 'kind': 'scheduled', 'status': 'skipped',
                                        'error': 'MANAGEMENT_BUSY'})
        recent = {row['source']: row for row in self.diagnostics._recent()}
        self.assertEqual(recent['subscription']['kind'], 'apply')
        self.assertEqual(recent['mihomo']['status'], 'skipped')

    def test_packaged_worker_sandbox_allows_atomic_restore_without_broad_mounts(self):
        unit = (Path(__file__).resolve().parents[1] / 'deploy/debian/lovestgw-settings.service').read_text()
        self.assertIn('ProtectSystem=strict', unit.splitlines())
        writable = set(next(line for line in unit.splitlines() if line.startswith('ReadWritePaths=')).split('=', 1)[1].split())
        # An atomic file replacement needs the parent directory writable in the
        # service namespace, including the launcher and managed systemd units.
        for parent in ('/etc/lovestgw', '/var/lib/lovestgw', '/var/backups/lovestgw',
                       '/usr/local/lib/lovestgw', '/usr/local/bin', '/etc/systemd/system'):
            self.assertIn(parent, writable)
        self.assertFalse(writable & {'/', '/etc', '/usr', '/usr/local', '/var'})

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.layout = Layout(self.temp.name)
        with operation_lock(self.layout): pass  # installed layouts already have their coordination file
        self.system = SyntheticSystem()
        self.now = 1000
        self.diagnostics = Diagnostics(self.layout, self.system, clock=lambda: self.now)
        self.ini = self.layout.path('etc/lovestgw/files/ppgw.ini')
        self.ini.parent.mkdir(parents=True)
        self.ini.write_text('#paopao-gateway\nmode=free\nclash_web_password=historical-private-password\n')
        self.layout.path('etc/lovestgw/revision-key').write_text('diagnostic-private-key')
        self.program = self.layout.path('usr/local/lib/lovestgw/build.json')
        self.program.parent.mkdir(parents=True)
        self.program.write_text('{"version":"private-build-label"}')
        self.backup = BackupStore(self.layout).create(metadata={'kind': 'manual', 'services': self.system.status()})

    def preview(self): return self.diagnostics.preview_restore({'backup': self.backup})
    def payload(self, preview=None): return {'preview_token': (preview or self.preview())['preview_token']}
    def snapshot(self):
        return {path.relative_to(self.layout.root).as_posix(): path.read_bytes()
                for path in self.layout.root.rglob('*') if path.is_file()}

    def journal(self, **changes):
        value = {'kind': 'restore', 'phase': 'restoring', 'backup': self.backup,
                 'services': self.system.status(), 'expected': {}}
        value.update(changes); write_json(self.layout, JOURNAL, value)
        return value

    def test_subscription_recovery_preview_and_execution_restore_only_core_and_provider_snapshot(self):
        self.system.states['lovestgw'] = {'active': True, 'enabled': True}
        provider = 'var/lib/lovestgw/subscriptions/' + 'a' * 64 + '.json'
        self.layout.path(provider).parent.mkdir(parents=True)
        self.layout.path(provider).write_bytes(b'old provider')
        backup = BackupStore(self.layout).create([provider], {'kind': 'subscription'})
        self.layout.path(provider).write_bytes(b'candidate provider')
        self.journal(kind='subscription', restart=True, backup=backup,
                     restore_services={'lovestgw': self.system.states['lovestgw']},
                     expected={provider: [digest(b'old provider'), digest(b'candidate provider')]})
        self.system.command = lambda *args: self.system.calls.append(args)
        preview = self.diagnostics.preview_recover({})
        self.assertEqual(preview['action'], 'recover')
        self.assertEqual(preview['backup'], backup)
        self.assertEqual(set(preview['target_services']), {'lovestgw'})
        result = self.diagnostics.execute_recover({'preview_token': preview['preview_token']})
        self.assertEqual(result['status'], 'rolled_back')
        self.assertEqual(self.layout.path(provider).read_bytes(), b'old provider')
        self.assertIn(('systemctl', 'restart', 'lovestgw'), self.system.calls)
        self.assertFalse(any(isinstance(call, tuple) and call[-1] != 'lovestgw' for call in self.system.calls))

    def test_report_backup_listing_and_previews_are_read_only_and_redacted(self):
        write_json(self.layout, 'var/lib/lovestgw/admin/operations/settings-fixture.json',
                   {'source': 'settings', 'kind': 'secret-object-name', 'status': 'failed', 'phase': 'complete',
                    'updated_at': 1, 'error': 'SECRET_ERROR_https://private.test/token',
                    'message': 'private-exception-password', 'result': {'config': 'secret'},
                    'execution': {'service': 'private-service-name'}})
        before = self.snapshot()
        report = self.diagnostics.report()
        listing = self.diagnostics.backups({})
        preview = self.preview()
        self.assertEqual(before, self.snapshot())
        self.assertEqual(self.system.calls, [])
        self.assertEqual(listing['backups'][0]['integrity'], 'verified')
        self.assertEqual(report['recent'][0]['kind'], 'unknown')
        self.assertEqual(report['recent'][0]['error'], 'OPERATION_FAILED')
        raw = json.dumps([report, listing, preview])
        for text in ('historical-private-password', 'private-exception', 'secret-object', 'private-build-label',
                     'https://', 'private-service', 'diagnostic-private-key', 'ppgw.ini', 'sha256', str(self.layout.root)):
            self.assertNotIn(text, raw)

    def test_historical_failures_do_not_become_current_causes(self):
        write_json(self.layout, 'var/lib/lovestgw/admin/operations/settings-history.json',
                   {'source': 'settings', 'kind': 'config', 'status': 'failed',
                    'updated_at': 1, 'error': 'MANAGEMENT_BUSY'})
        report = self.diagnostics.report()
        self.assertNotIn('MANAGEMENT_BUSY', report['causes'])
        self.assertEqual(report['recent'][0]['error'], 'MANAGEMENT_BUSY')

    def test_active_and_unresolved_recovery_errors_remain_current(self):
        for row in ({'status': 'running'}, {'status': 'queued'}, {'status': 'applying'},
                    {'status': 'failed', 'recovery_required': True}):
            with self.subTest(row=row), patch.object(self.diagnostics, '_recent',
                    return_value=[dict(row, error='MANAGEMENT_BUSY')]):
                self.assertIn('MANAGEMENT_BUSY', self.diagnostics.report()['causes'])
        self.journal(phase='restoring')
        self.assertIn('RECOVERY_REQUIRED', self.diagnostics.report()['causes'])

    def test_scope_counts_full_deletion_program_changes_and_preserved_worker(self):
        self.ini.write_text('new persistent settings')
        self.program.write_text('new program')
        extra = self.layout.path('etc/lovestgw/files/private-name.yaml'); extra.write_text('url: secret')
        preview = self.preview()
        self.assertEqual(preview['scope']['configuration']['modified'], 1)
        self.assertEqual(preview['scope']['program']['modified'], 1)
        self.assertEqual(preview['scope']['assets']['removed'], 1)
        self.assertTrue(preview['impact']['version_may_change'])
        self.assertTrue(preview['impact']['settings_worker_restart_required'])
        self.assertEqual(preview['impact']['service_restart'], [])
        self.assertTrue(preview['impact']['historical_credentials_may_return'])

    def test_partial_restore_plans_timer_in_both_directions(self):
        maintenance = 'etc/lovestgw/maintenance.json'
        self.system.states['lovestgw'] = {'active': True, 'enabled': False}
        for enabled in (True, False):
            write_json(self.layout, maintenance, {'history_enabled': True, 'auto_update': enabled})
            self.backup = BackupStore(self.layout).create([maintenance], {'kind': 'config'})
            write_json(self.layout, maintenance, {'history_enabled': False, 'auto_update': not enabled})
            preview = self.preview()
            self.assertEqual(preview['target_services']['lovestgw-maintenance.timer'], {'active': enabled, 'enabled': enabled})
            self.assertEqual(preview['target_services']['lovestgw'], self.system.states['lovestgw'])
            self.diagnostics.execute_restore(self.payload(preview))
            self.assertEqual(self.system.states, preview['target_services'])

    def test_restoring_legacy_fields_keeps_manual_timer_choice(self):
        maintenance = 'etc/lovestgw/maintenance.json'
        write_json(self.layout, maintenance, {'history_enabled': True, 'auto_update': True})
        self.backup = BackupStore(self.layout).create([maintenance], {'kind': 'config'})
        write_json(self.layout, maintenance, {'history_enabled': False, 'auto_update': True})
        manual = {'active': True, 'enabled': False}
        self.system.states['lovestgw-maintenance.timer'] = manual
        desired = self.preview()['target_services']
        self.assertEqual(desired['lovestgw-maintenance.timer'], manual)

    def test_legacy_full_backup_restores_settings_without_retired_services_or_program(self):
        index_path = BackupStore(self.layout).directory(self.backup) / 'index.json'
        index = json.loads(index_path.read_bytes())
        old_paths = ['etc/lovestgw/api.json', 'etc/lovestgw/read-token',
                     'var/lib/lovestgw/history/observations.sqlite3', 'usr/local/lib/lovestgw/gateway_api.py']
        for unit in ('lovestgw-api', 'lovestgw-observe'):
            index['metadata']['services'][unit] = {'active': True, 'enabled': True}
            old_paths.append('etc/systemd/system/' + unit + '.service')
        for name in old_paths: index['files'][name] = index['files']['usr/local/lib/lovestgw/build.json']
        index_path.write_text(json.dumps(index))
        self.ini.write_text('mode=free')
        self.program.write_text('current')
        self.assertEqual(self.diagnostics.backups({})['backups'][0]['integrity'], 'verified')
        preview = self.preview()
        self.assertEqual(preview['target_services'], self.system.status())
        self.assertEqual(self.diagnostics.execute_restore(self.payload(preview))['status'], 'restored')
        self.assertIn('historical-private-password', self.ini.read_text())
        self.assertEqual(self.program.read_text(), 'current')
        for name in old_paths: self.assertFalse(self.layout.path(name).exists())

    def test_partial_backup_keeps_current_services_and_unrelated_files(self):
        self.backup = BackupStore(self.layout).create(['etc/lovestgw/files/ppgw.ini'],
                      {'kind': 'config', 'services': {'lovestgw': {'active': True, 'enabled': True}}})
        extra = self.layout.path('etc/lovestgw/files/extra.yaml'); extra.write_text('keep')
        preview = self.preview()
        self.assertFalse(preview['full'])
        self.assertEqual(preview['scope']['assets']['removed'], 0)
        self.assertEqual(preview['target_services'], self.system.status())

    def test_legacy_bytecode_snapshot_is_verified_but_never_restored(self):
        cache = self.layout.path('usr/local/lib/lovestgw/__pycache__/synthetic.cpython-314.pyc')
        cache.parent.mkdir(); cache.write_bytes(b'historical-bytecode')
        name = cache.relative_to(self.layout.root).as_posix()
        self.backup = BackupStore(self.layout).create([name], {'kind': 'config'})
        cache.write_bytes(b'current-bytecode')
        preview = self.preview()
        self.assertTrue(all(not any(counts.values()) for counts in preview['scope'].values()))
        self.assertFalse(preview['impact']['program_files_changed'])
        self.assertFalse(preview['impact']['settings_worker_restart_required'])
        result = self.diagnostics.execute_restore(self.payload(preview))
        self.assertEqual(result['status'], 'restored')
        self.assertEqual(cache.read_bytes(), b'current-bytecode')
        cache.unlink()
        result = self.diagnostics.execute_restore(self.payload())
        self.assertEqual(result['status'], 'restored')
        self.assertFalse(cache.exists())

    def test_settings_unit_changes_require_worker_restart_but_other_units_do_not(self):
        for name in ('lovestgw-settings', 'lovestgw-subscription'):
            unit = self.layout.path('etc/systemd/system/' + name + '.service')
            unit.parent.mkdir(parents=True, exist_ok=True); unit.write_text('historical unit')
            self.backup = BackupStore(self.layout).create(metadata={'kind': 'manual', 'services': self.system.status()})
            unit.write_text('current unit')
            preview = self.preview()
            self.assertEqual(preview['scope']['services']['modified'], 1)
            self.assertFalse(preview['impact']['program_files_changed'])
            self.assertEqual(preview['impact']['settings_worker_restart_required'], name == 'lovestgw-settings')
            unit.write_text('historical unit')

    def test_preserved_settings_service_state_difference_is_explicit(self):
        original = self.system.status()
        original['lovestgw-settings'] = {'active': False, 'enabled': False}
        self.backup = BackupStore(self.layout).create(metadata={'kind': 'manual', 'services': original})
        preview = self.preview()
        self.assertEqual(preview['target_services']['lovestgw-settings'], original['lovestgw-settings'])
        self.assertEqual(preview['effective_services']['lovestgw-settings'], self.system.states['lovestgw-settings'])
        self.assertTrue(preview['impact']['settings_worker_state_preserved'])
        self.assertFalse(preview['impact']['settings_worker_restart_required'])
        result = self.diagnostics.execute_restore(self.payload(preview))
        self.assertTrue(result['settings_worker_state_preserved'])

    def test_corrupt_target_is_listed_without_content_and_never_executed(self):
        index = BackupStore(self.layout).index(self.backup)
        record = next(record for record in index['files'].values() if record)
        data = self.layout.path(f'var/backups/lovestgw/{self.backup}/data/{record["data"]}')
        data.write_bytes(b'corrupt-private')
        listing = self.diagnostics.backups({})
        self.assertEqual(listing['backups'][0]['integrity'], 'invalid')
        self.assertIsNone(listing['backups'][0]['file_count'])
        with self.assertRaisesRegex(ManagementError, 'BACKUP_CHECKSUM_MISMATCH'): self.preview()
        self.assertEqual(self.system.calls, [])

    def test_corrupt_target_after_preview_fails_before_stop(self):
        payload = self.payload()
        index = BackupStore(self.layout).index(self.backup)
        record = next(record for record in index['files'].values() if record)
        self.layout.path(f'var/backups/lovestgw/{self.backup}/data/{record["data"]}').write_bytes(b'changed')
        with self.assertRaisesRegex(ManagementError, 'BACKUP_CHECKSUM_MISMATCH'):
            self.diagnostics.execute_restore(payload)
        self.assertEqual(self.system.calls, [])

    def test_external_settings_program_asset_add_and_service_change_expire_preview(self):
        changes = [lambda: self.ini.write_text('externally changed'),
                   lambda: self.program.write_text('externally changed'),
                   lambda: self.layout.path('etc/lovestgw/files/new.yaml').write_text('new'),
                   lambda: self.system.states['lovestgw'].update(enabled=True)]
        for change in changes:
            payload = self.payload()
            change()
            with self.assertRaisesRegex(ManagementError, 'STALE_RECOVERY_PREVIEW'):
                self.diagnostics.execute_restore(payload)
        self.assertEqual(self.system.calls, [])

    def test_preview_rejects_file_or_service_changes_while_sampling_its_impact(self):
        original = self.diagnostics._scope
        for action in ('restore', 'recover'):
            if action == 'recover': self.journal()
            for change in (lambda: self.program.write_text('changed during ' + action),
                           lambda: self.system.states['lovestgw'].update(enabled=not self.system.states['lovestgw']['enabled'])):
                def concurrent_scope(index, full):
                    self.assertGreaterEqual(operation_lock_descriptor(self.layout), 0)
                    value = original(index, full)
                    change()
                    return value
                with self.subTest(action=action), patch.object(self.diagnostics, '_scope', concurrent_scope):
                    with self.assertRaisesRegex(ManagementError, 'STALE_RECOVERY_PREVIEW'):
                        if action == 'restore': self.preview()
                        else: self.diagnostics.preview_recover({})
        self.assertEqual(self.system.calls, [])

    def test_preview_rejects_external_file_aba_even_when_final_bytes_match(self):
        historical = self.program.read_bytes()
        original = self.diagnostics._scope
        for action in ('restore', 'recover'):
            if action == 'recover': self.journal()
            self.program.write_bytes(b'current program differs from backup')
            current = self.program.read_bytes()
            def transient_target(index, full):
                self.program.write_bytes(historical)
                value = original(index, full)  # would incorrectly display no program change
                self.program.write_bytes(current)
                return value
            with self.subTest(action=action), patch.object(self.diagnostics, '_scope', transient_target):
                with self.assertRaisesRegex(ManagementError, 'STALE_RECOVERY_PREVIEW'):
                    if action == 'restore': self.preview()
                    else: self.diagnostics.preview_recover({})
            self.assertEqual(self.program.read_bytes(), current)
        self.assertEqual(self.system.calls, [])

    def test_token_expires_and_tampering_cannot_call_transaction(self):
        payload = self.payload()
        self.now += 300
        with self.assertRaisesRegex(ManagementError, 'PREVIEW_EXPIRED'):
            self.diagnostics.execute_restore(payload)
        self.now = 1000
        encoded, signature = payload['preview_token'].split('.')
        claims = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        claims['backup'] = '20000101000000-' + 'a' * 12
        encoded = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
        with self.assertRaisesRegex(ManagementError, 'INVALID_RECOVERY_PREVIEW'):
            self.diagnostics.execute_restore({'preview_token': encoded + '.' + signature})
        self.assertEqual(self.system.calls, [])

    def test_preview_token_does_not_contain_offline_testable_file_digests(self):
        preview = self.preview()
        encoded = preview['preview_token'].split('.')[0]
        claims = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        self.assertEqual(set(claims), {'schema', 'action', 'backup', 'current', 'target', 'expires'})
        self.assertNotIn(digest(self.ini.read_bytes()), json.dumps(claims))

    def test_target_metadata_changes_invalidate_token_even_when_data_unchanged(self):
        payload = self.payload()
        index = BackupStore(self.layout).index(self.backup)
        index['metadata']['kind'] = 'deploy'
        write_json(self.layout, f'var/backups/lovestgw/{self.backup}/index.json', index)
        with self.assertRaisesRegex(ManagementError, 'STALE_RECOVERY_PREVIEW'):
            self.diagnostics.execute_restore(payload)
        self.assertEqual(self.system.calls, [])

    def test_volatile_state_changes_do_not_invalidate_persistent_revision(self):
        payload = self.payload()
        for name in ('var/lib/lovestgw/history/observations.sqlite3',
                     'var/lib/lovestgw/logs/controller.log',
                     'var/lib/lovestgw/subscriptions/schedule.json',
                     'var/lib/lovestgw/subscriptions/status.json',
                     'var/lib/lovestgw/clash/cache.db'):
            write_json(self.layout, name, {'counter': 1})
        with patch('manage.restore_backup', return_value={'status': 'restored'}) as restore:
            self.assertEqual(self.diagnostics.execute_restore(payload)['status'], 'restored')
        restore.assert_called_once_with(self.layout, self.system, self.backup, progress=self.diagnostics.progress)

    def test_persistent_var_payloads_and_unknown_files_invalidate_confirmation(self):
        names = ['var/lib/lovestgw/subscriptions/' + 'a' * 64 + '.json',
                 'var/lib/lovestgw/core-token', 'var/lib/lovestgw/hosts',
                 'var/lib/lovestgw/unknown-state.json',
                 'var/lib/lovestgw/clash/clash-dashboard/ui/index.html']
        for name in names:
            payload = self.payload()
            write_json(self.layout, name, {'changed': True})
            with self.assertRaisesRegex(ManagementError, '^STALE_RECOVERY_PREVIEW$'):
                self.diagnostics.execute_restore(payload)
        self.assertEqual(self.system.calls, [])

    def test_dashboard_assets_are_program_scope_and_require_worker_notice(self):
        write_json(self.layout, 'var/lib/lovestgw/clash/clash-dashboard/ui/index.html', {'changed': True})
        preview = self.preview()
        self.assertEqual(preview['scope']['program']['removed'], 1)
        self.assertTrue(preview['impact']['program_files_changed'])
        self.assertTrue(preview['impact']['runtime_data_in_revision'])
        self.assertTrue(preview['impact']['volatile_runtime_excluded'])

    def test_prepared_configuration_journal_can_be_previewed_and_recovered(self):
        self.journal(kind='config', phase='prepared')
        preview = self.diagnostics.preview_recover({})
        self.assertEqual(self.diagnostics.report()['recovery'], {'required': True, 'phase': 'prepared'})
        self.assertEqual(self.diagnostics.execute_recover(self.payload(preview))['status'], 'rolled_back')

    def test_restore_uses_existing_rescue_and_transaction_workflow(self):
        self.ini.write_text('#paopao-gateway\nmode=free\nclash_web_password=changed-private-password\n')
        value = self.diagnostics.execute_restore(self.payload())
        self.assertEqual(value['status'], 'restored')
        self.assertIn('historical-private-password', self.ini.read_text())
        self.assertNotEqual(value['rescue_backup'], self.backup)
        self.assertEqual(json.loads(self.layout.path(JOURNAL).read_bytes())['phase'], 'complete')

    def test_recover_checks_external_conflicts_without_stopping_services(self):
        self.journal(expected={'etc/lovestgw/files/ppgw.ini': ['0' * 64]})
        before = self.snapshot()
        with self.assertRaisesRegex(ManagementError, 'EXTERNAL_CONFIG_CONFLICT'):
            self.diagnostics.preview_recover({})
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.system.calls, [])

    def test_recover_preview_journal_change_and_action_confusion_are_rejected(self):
        self.journal()
        preview = self.diagnostics.preview_recover({})
        with self.assertRaisesRegex(ManagementError, 'INVALID_RECOVERY_PREVIEW'):
            self.diagnostics.execute_restore(self.payload(preview))
        self.journal(phase='rollback_unconfirmed')
        with self.assertRaisesRegex(ManagementError, 'STALE_RECOVERY_PREVIEW'):
            self.diagnostics.execute_recover(self.payload(preview))
        self.assertEqual(self.system.calls, [])

    def test_recover_calls_existing_manager_under_management_lock(self):
        self.journal()
        preview = self.diagnostics.preview_recover({})
        from manage_common import operation_lock_descriptor
        def recovered():
            self.assertIsInstance(operation_lock_descriptor(self.layout), int)
            return {'status': 'rolled_back'}
        with patch.object(self.diagnostics.manager, 'recover', side_effect=recovered) as recover:
            self.assertEqual(self.diagnostics.execute_recover(self.payload(preview))['status'], 'rolled_back')
        recover.assert_called_once_with()

    def test_recovery_rejects_arbitrary_unit_names_and_invalid_record_types(self):
        index = BackupStore(self.layout).index(self.backup)
        index['metadata']['services']['--private-command'] = {'active': True, 'enabled': True}
        write_json(self.layout, f'var/backups/lovestgw/{self.backup}/index.json', index)
        with self.assertRaisesRegex(ManagementError, 'INVALID_BACKUP'): self.preview()
        self.assertEqual(self.diagnostics.backups({})['backups'][0]['integrity'], 'invalid')
        index['files']['etc/lovestgw/network'] = ['invalid-private-record']
        write_json(self.layout, f'var/backups/lovestgw/{self.backup}/index.json', index)
        with self.assertRaisesRegex(ManagementError, 'INVALID_BACKUP'): self.preview()

    def test_report_projects_known_errors_and_interrupted_operations_without_rewriting(self):
        write_json(self.layout, 'var/lib/lovestgw/admin/operations/settings-fixture.json',
                   {'source': 'settings', 'kind': 'restore', 'status': 'running', 'phase': 'verifying',
                    'updated_at': 15, 'execution': {'boot_id': 'dead', 'start_ticks': '0', 'pid': 99999999}})
        before = self.snapshot()
        with patch('manage_operations.alive', return_value=False): report = self.diagnostics.report()
        self.assertEqual(report['recent'][0]['status'], 'interrupted')
        self.assertTrue(report['recent'][0]['recovery_required'])
        self.assertIn('INTERRUPTED_CHECK_RECOVERY', report['causes'])
        self.assertEqual(self.snapshot(), before)

    def test_backup_list_is_paginated_and_unknown_metadata_is_not_returned(self):
        second = BackupStore(self.layout).create(['etc/lovestgw/files/ppgw.ini'], {'kind': 'private-kind', 'secret': 'hide'})
        rows = []
        for offset in (0, 1): rows += self.diagnostics.backups({'offset': offset, 'limit': 1})['backups']
        self.assertEqual(len(rows), 2)
        row = next(row for row in rows if row['id'] == second)
        self.assertEqual(row['kind'], 'unknown')
        for body in ({'offset': -1}, {'limit': 21}, {'offset': True}, {'path': '/etc/shadow'}):
            with self.assertRaisesRegex(ManagementError, 'INVALID_RECOVERY_REQUEST'): self.diagnostics.backups(body)

    def test_invalid_report_journal_and_failed_runtime_are_safe(self):
        self.layout.path(JOURNAL).parent.mkdir(parents=True, exist_ok=True)
        self.layout.path(JOURNAL).write_text('{private-invalid-journal')
        self.system.runtime = Mock(side_effect=RuntimeError('https://private/password'))
        with patch.object(Layout, 'live', new_callable=PropertyMock, return_value=True): report = self.diagnostics.report()
        self.assertTrue(report['recovery']['required'])
        self.assertEqual(report['runtime']['state'], 'unknown')
        self.assertIn('INVALID_TRANSACTION_JOURNAL', report['causes'])
        self.assertNotIn('private', json.dumps(report))

    def test_stopping_recovery_without_snapshot_has_zero_scope(self):
        self.journal(backup=None, phase='stopping')
        preview = self.diagnostics.preview_recover({})
        self.assertFalse(preview['impact']['historical_credentials_may_return'])
        self.assertTrue(all(not any(counts.values()) for counts in preview['scope'].values()))
        self.assertEqual(self.diagnostics.execute_recover(self.payload(preview))['status'], 'rolled_back')

    def test_live_recovery_failure_retains_unconfirmed_marker_and_supports_explicit_retry(self):
        self.system.states['lovestgw']['active'] = True
        self.journal(phase='rollback_unconfirmed')
        preview = self.diagnostics.preview_recover({})
        self.system.wait = Mock(side_effect=ManagementError('READINESS_TIMEOUT:private-url'))
        with patch.object(Layout, 'live', new_callable=PropertyMock, return_value=True), \
             patch.object(Layout, 'require_root'):
            with self.assertRaisesRegex(ManagementError, '^ROLLBACK_UNCONFIRMED$'):
                self.diagnostics.execute_recover(self.payload(preview))
            self.assertEqual(json.loads(self.layout.path(JOURNAL).read_bytes())['phase'], 'rollback_unconfirmed')
            self.system.wait = Mock(return_value={'status': 'running'})
            retry = self.diagnostics.preview_recover({})
            self.assertEqual(self.diagnostics.execute_recover(self.payload(retry))['status'], 'rolled_back')
        self.assertIn('verify', self.system.calls)

    def test_recovery_retains_worker_verifier_when_restored_program_is_older(self):
        import manage
        self.journal(backup=None, phase='stopping')
        preview = self.diagnostics.preview_recover({})
        acceptance = {'services': 'staged', 'core': 'staged'}
        with patch.object(manage, 'verify_service_restore', Mock(return_value=acceptance)) as verifier:
            def historical_restore():
                # An older restored module may not define this new verifier.
                del manage.verify_service_restore
                return {'status': 'rolled_back'}
            with patch.object(self.diagnostics.manager, 'recover', side_effect=historical_restore):
                result = self.diagnostics.execute_recover(self.payload(preview))
        verifier.assert_called_once()
        self.assertEqual(result['acceptance'], acceptance)

    def test_recovery_expected_paths_cannot_expand_the_managed_boundary(self):
        self.journal(expected={'etc/passwd': [None]})
        with self.assertRaisesRegex(ManagementError, 'INVALID_TRANSACTION_JOURNAL'):
            self.diagnostics.preview_recover({})
        self.assertEqual(self.system.calls, [])

    def test_no_snapshot_configuration_recovery_and_invalid_preview_shape_are_rejected(self):
        self.journal(kind='config', backup=None)
        with self.assertRaisesRegex(ManagementError, 'INVALID_TRANSACTION_JOURNAL'):
            self.diagnostics.preview_recover({})
        for body in ({}, {'preview_token': None}, {'preview_token': 'broken'},
                     {'preview_token': 'a' * 2049}, {'preview_token': '', 'backup': self.backup}):
            with self.assertRaises(ManagementError): self.diagnostics.execute_restore(body)
        self.assertEqual(self.system.calls, [])

    def test_live_backup_and_restore_require_service_and_core_acceptance(self):
        from manage import create_backup, restore_backup
        self.system.states['lovestgw']['active'] = True
        self.backup = BackupStore(self.layout).create(metadata={'kind': 'manual', 'services': self.system.status()})
        self.system.wait = Mock(return_value={'boot_id': 'fixture', 'config_revision': 'fixture'})
        with patch.object(Layout, 'live', new_callable=PropertyMock, return_value=True), patch.object(Layout, 'require_root'):
            backup = create_backup(self.layout, self.system)
            restored = restore_backup(self.layout, self.system, self.backup)
        for value in (backup, restored):
            self.assertEqual(value['acceptance'], {'services': 'verified', 'core': 'verified'})
        self.assertEqual(self.system.wait.call_count, 2)
        self.assertTrue(self.layout.path('var/lib/lovestgw/admin/loaded-settings.json').is_file())

    def test_live_backup_and_restore_never_claim_success_after_unconfirmed_rollback(self):
        from manage import create_backup, restore_backup
        self.system.states['lovestgw']['active'] = True
        self.backup = BackupStore(self.layout).create(metadata={'kind': 'manual', 'services': self.system.status()})
        self.system.wait = Mock(side_effect=ManagementError('READINESS_TIMEOUT'))
        for operation in (lambda: create_backup(self.layout, self.system),
                          lambda: restore_backup(self.layout, self.system, self.backup)):
            with patch.object(Layout, 'live', new_callable=PropertyMock, return_value=True), patch.object(Layout, 'require_root'):
                with self.assertRaisesRegex(ManagementError, '^ROLLBACK_UNCONFIRMED$'): operation()
            self.assertEqual(json.loads(self.layout.path(JOURNAL).read_bytes())['phase'], 'rollback_unconfirmed')
            self.layout.path(JOURNAL).unlink()


class DiagnosticsJobTests(unittest.TestCase):
    payload = DiagnosticsTests.payload
    journal = DiagnosticsTests.journal

    def setUp(self):
        DiagnosticsTests.setUp(self)
        from manage_web import SettingsAdmin
        self.callbacks = []
        self.admin = SettingsAdmin(self.layout, self.system, start_job=self.callbacks.append)
        self.admin.diagnostics.clock = lambda: self.now

    def test_restore_job_is_idempotent_after_revision_key_restore_and_worker_restart(self):
        from manage_web import SettingsAdmin
        self.layout.path('etc/lovestgw/revision-key').write_text('new-key-to-be-restored')
        preview = self.admin.diagnostics.preview_restore({'backup': self.backup})
        body = {'id': 'a' * 32, 'kind': 'restore', 'payload': self.payload(preview)}
        self.assertEqual(self.admin.submit(body)['status'], 'queued')
        self.assertEqual(self.admin.submit(body)['status'], 'queued')
        with self.assertRaisesRegex(ManagementError, 'JOB_ID_REUSED'):
            self.admin.submit({**body, 'kind': 'backup', 'payload': {}})
        self.assertEqual(len(self.callbacks), 1)
        for path in self.layout.path('var/lib/lovestgw/admin/web-jobs').glob('*.json'):
            self.assertNotIn(preview['preview_token'], path.read_text())
        self.callbacks.pop()()
        self.assertEqual(self.admin.job(body['id'])['status'], 'succeeded')
        self.assertEqual(self.layout.path('etc/lovestgw/revision-key').read_text(), 'diagnostic-private-key')
        self.assertEqual(self.admin.submit(body)['status'], 'succeeded')
        restarted = SettingsAdmin(self.layout, self.system, start_job=self.callbacks.append)
        self.assertEqual(restarted.submit(body)['status'], 'succeeded')
        self.assertEqual(self.callbacks, [])
        self.assertNotIn('request_digest', json.dumps(restarted.job(body['id'])))

    def test_backup_job_reuses_existing_workflow_and_reports_acceptance(self):
        body = {'id': 'b' * 32, 'kind': 'backup', 'payload': {}}
        self.admin.submit(body); self.callbacks.pop()()
        value = self.admin.job(body['id'])
        self.assertEqual(value['status'], 'succeeded')
        self.assertEqual(value['result']['status'], 'backed_up')
        self.assertEqual(value['result']['acceptance']['services'], 'staged')
        self.assertEqual(self.system.calls, ['stop', 'restore', 'verify'])

    def test_queued_restore_revalidates_expiry_without_stopping_services(self):
        preview = self.admin.diagnostics.preview_restore({'backup': self.backup})
        body = {'id': 'c' * 32, 'kind': 'restore', 'payload': self.payload(preview)}
        self.admin.submit(body)
        self.now += 301
        self.callbacks.pop()()
        self.assertEqual(self.admin.job(body['id'])['error'], 'PREVIEW_EXPIRED')
        self.assertEqual(self.system.calls, [])

    def test_interrupted_restore_job_is_never_replayed_on_restart(self):
        from manage_web import SettingsAdmin
        preview = self.admin.diagnostics.preview_restore({'backup': self.backup})
        body = {'id': 'd' * 32, 'kind': 'restore', 'payload': self.payload(preview)}
        self.admin.submit(body)
        self.callbacks.clear()
        restarted = SettingsAdmin(self.layout, self.system, start_job=self.callbacks.append)
        value = restarted.submit(body)
        self.assertEqual(value['error'], 'INTERRUPTED_CHECK_RECOVERY')
        self.assertEqual(value['operation_result'], 'unknown')
        self.assertEqual(value['recovery'], 'check_required')
        self.assertEqual(self.callbacks, [])
        self.assertEqual(self.system.calls, [])

    def test_recover_job_uses_fixed_payload_and_private_error_projection(self):
        self.journal()
        preview = self.admin.diagnostics.preview_recover({})
        body = {'id': 'e' * 32, 'kind': 'recover', 'payload': self.payload(preview)}
        self.admin.submit(body)
        with patch.object(self.admin.diagnostics.manager, 'recover', side_effect=ManagementError('PRIVATE_EXCEPTION:https://secret')):
            self.callbacks.pop()()
        self.assertEqual(self.admin.job(body['id'])['error'], 'OPERATION_FAILED')
        self.assertNotIn('secret', json.dumps(self.admin.job(body['id'])))

    def test_duplicate_job_retry_works_while_original_transaction_holds_management_lock(self):
        from manage_common import operation_lock
        body = {'id': 'f' * 32, 'kind': 'backup', 'payload': {}}
        self.admin.submit(body)
        held, release = threading.Event(), threading.Event()
        def hold_lock():
            with operation_lock(self.layout):
                held.set()
                release.wait(5)
        thread = threading.Thread(target=hold_lock)
        thread.start()
        self.assertTrue(held.wait(3))
        try:
            self.assertEqual(self.admin.submit(body)['status'], 'queued')
            with self.assertRaisesRegex(ManagementError, 'JOB_ID_REUSED'):
                self.admin.submit({**body, 'payload': {'unexpected': 'private'}})
        finally:
            release.set(); thread.join(3)
        self.assertFalse(thread.is_alive())




if __name__ == '__main__': unittest.main()
