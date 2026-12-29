from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'integration'))


class InstallerTests(unittest.TestCase):
    def test_staging_update_preserves_identity_config_and_state(self):
        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary)
            binary = work / 'sniffbox'
            # Staging only: not claimed as executable validation.
            binary.write_bytes(b'\x7fELF\x02\x01' + bytes(12) + b'\x3e\x00' + bytes(12))
            subprocess.run([sys.executable, str(ROOT / 'scripts/package-debian.py'),
                '--binary', str(binary), '--version', 'test', '--commit', 'a' * 40,
                '--source-sha256', 'b' * 64, '--arch', 'amd64', '--output', str(work)], check=True, capture_output=True)
            from manage_deploy import verify_package
            archive_path = work / 'lovestgateway-test-debian-amd64.tar.gz'
            import hashlib
            with verify_package(archive_path, hashlib.sha256(archive_path.read_bytes()).hexdigest()) as verified:
                for name in ('LICENSE', 'THIRD_PARTY_NOTICES.md', 'lib/core_client.py', 'lib/manage_web.py', 'lib/manage_policy.py', 'lib/manage_subscription.py', 'lib/client_export.py', 'lib/manage_subscription_schedule.py', 'lib/clash_selection.py', 'units/lovestgw-settings.service',
                             'ui/gateway.html', 'ui/ui-build.json', 'docs/debian-web-settings.md',
                             'lib/mihomo_reload.py', 'docs/browser-sessions.md',
                             'docs/gateway-access.md', 'docs/lovestdns-first-run.md', 'docs/routing-library.md',
                             'docs/mihomo-reload-assessment.md', 'docs/mihomo-selection-window.md'):
                    self.assertIn(name, verified.manifest)
            with tarfile.open(work / 'lovestgateway-test-debian-amd64.tar.gz') as archive:
                for name in ('lib/bin/sniffbox', 'lib/network.py', 'lib/ppg.sh', 'uninstall.sh', 'install.py'):
                    self.assertEqual(archive.getmember('lovestgateway-test-debian-amd64/' + name).mode, 0o755)
                self.assertEqual(archive.getmember('lovestgateway-test-debian-amd64/lib/base.yaml').mode, 0o644)
                destination = (work / 'package').resolve()
                for member in archive.getmembers():
                    output = (destination / member.name).resolve()
                    self.assertTrue(output.is_relative_to(destination))
                    if member.isdir():
                        output.mkdir(parents=True, exist_ok=True)
                    else:
                        self.assertTrue(member.isfile())
                        output.parent.mkdir(parents=True, exist_ok=True)
                        output.write_bytes(archive.extractfile(member).read())
                        output.chmod(member.mode & 0o777)
            package = work / 'package/lovestgateway-test-debian-amd64'
            stage = work / 'root'
            args = [sys.executable, str(package / 'install.py'), '--root', str(stage)]
            subprocess.run(args, check=True, capture_output=True)
            identity = (stage / 'etc/lovestgw/instance-id').read_text()
            self.assertNotIn('Group=lovestgw-api', (stage / 'etc/systemd/system/lovestgw.service').read_text())
            for path in ('etc/lovestgw/api.json', 'etc/lovestgw/read-token', 'var/lib/lovestgw/history',
                         'etc/systemd/system/lovestgw-api.service', 'etc/systemd/system/lovestgw-observe.service'):
                self.assertFalse((stage / path).exists(), path)
            config = stage / 'etc/lovestgw/files/ppgw.ini'
            defaults = config.read_text()
            for key in ('openport', 'udp_enable', 'net_rec'):
                self.assertIn(key + '=no', defaults)
            self.assertIn('proxy_cidr="127.0.0.0/8,10.0.0.0/8', defaults)
            self.assertIn('admin_cidr="127.0.0.0/8,10.0.0.0/8', defaults)
            self.assertNotIn('openport_auth="ppgw:', defaults)
            self.assertIn('PPGW_IPV6=no', (stage / 'etc/lovestgw/service.env').read_text())
            maintenance = __import__('json').loads((stage / 'etc/lovestgw/maintenance.json').read_text())
            self.assertFalse(maintenance['auto_update'])
            self.assertFalse({'history_enabled', 'history_retention_days'} & maintenance.keys())
            self.assertEqual(maintenance['core_variant'], 'auto')
            metadata = __import__('json').loads((stage / 'var/lib/lovestgw/clash/clash-dashboard/ui/ui-build.json').read_text())
            self.assertEqual(metadata['source_commit'], 'a' * 40)
            self.assertEqual(metadata['kind'], 'complete-release')
            legacy_units = [stage / ('etc/systemd/system/' + name + '.service')
                            for name in ('lovestgw-api', 'lovestgw-observe')]
            for unit in legacy_units: unit.write_text('[Service]\nExecStart=/bin/true\n')
            (stage / 'etc/lovestgw/api.json').write_text('{"enabled": true}')
            maintenance.update(core_variant='v2', history_enabled=True, history_retention_days='legacy')
            (stage / 'etc/lovestgw/maintenance.json').write_text(__import__('json').dumps(maintenance))
            config.write_text(config.read_text() + 'net_cleanday=15\n')
            state = stage / 'var/lib/lovestgw/clash/retained.json'
            state.write_text('{"keep":true}')
            subprocess.run(args, check=True, capture_output=True)
            self.assertEqual((stage / 'etc/lovestgw/instance-id').read_text(), identity)
            self.assertFalse(any(unit.exists() for unit in legacy_units))
            from manage_common import Layout
            from manage_model import load_settings
            settings = load_settings(Layout(stage))
            self.assertNotIn('api', settings)
            self.assertNotIn('history_enabled', settings['maintenance'])
            self.assertNotIn('history_retention_days', settings['maintenance'])
            self.assertIn('net_cleanday=15', config.read_text())
            self.assertEqual(state.read_text(), '{"keep":true}')
            self.assertEqual(__import__('json').loads((stage / 'etc/lovestgw/maintenance.json').read_text())['core_variant'], 'v2')
            config.write_text(config.read_text() + 'box="route.block_unknown=true,route.block_quic=true"\n')
            (stage / 'etc/lovestgw/test-profile.initialized').unlink()
            subprocess.run(args, check=True, capture_output=True)
            self.assertIn('box="route.block_unknown=true,route.block_quic=true"', config.read_text())
            (package / 'lib/base.yaml').write_text('corrupt')
            self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()
