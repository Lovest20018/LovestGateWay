"""Capability checks shared by online, offline and managed Linux installs."""
import ast
import errno
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'integration'))
sys.path.insert(0, str(ROOT / 'deploy/debian'))
import deploy
from manage_common import ManagementError, error_text, stream_sha256
from manage_runtime import System


class CompatibilityTests(unittest.TestCase):
    def test_python39_syntax_and_apis(self):
        forbidden = {'file_digest', 'UTC', 'pairwise', 'batched', 'TaskGroup', 'StrEnum',
                     'ExceptionGroup', 'tomllib', 'Self', 'TypeAlias', 'LiteralString'}
        for folder in ('integration', 'deploy/debian'):
            for path in (ROOT / folder).glob('*.py'):
                with self.subTest(path=path.name):
                    tree = ast.parse(path.read_text(encoding='utf-8'), filename=str(path), feature_version=(3, 9))
                    deferred = any(isinstance(n, ast.ImportFrom) and n.module == '__future__'
                                   and any(a.name == 'annotations' for a in n.names) for n in tree.body)
                    for node in ast.walk(tree):
                        if isinstance(node, ast.Attribute): self.assertNotIn(node.attr, forbidden)
                        if isinstance(node, ast.alias): self.assertNotIn(node.name, forbidden)
                        if isinstance(node, ast.ImportFrom): self.assertNotEqual(node.module, 'tomllib')
                        if not deferred:
                            annotation = getattr(node, 'annotation', None) or getattr(node, 'returns', None)
                            if annotation:
                                self.assertFalse(any(isinstance(n, ast.BitOr) for n in ast.walk(annotation)))

    def test_stream_hash(self):
        for raw in (b'', b'abc' * 900000):
            self.assertEqual(stream_sha256(io.BytesIO(raw)), hashlib.sha256(raw).hexdigest())


class PlatformTests(unittest.TestCase):
    def setUp(self):
        self.layout = Mock(live=True)
        self.system = System(self.layout)
        def start(target, value):
            p = patch(target, return_value=value)
            self.addCleanup(p.stop)
            return p.start()
        self.os = start('manage_common.platform.system', 'Linux')
        self.machine = start('manage_common.platform.machine', 'x86_64')
        self.systemd = start('manage_common.Path.is_dir', True)
        self.which = start('manage_common.shutil.which', '/usr/bin/tool')

    def test_os_release_is_irrelevant(self):
        for distro, version in [('ubuntu', '22.04'), ('ubuntu', '24.04'), ('rocky', '9'),
                                ('almalinux', '9'), ('fedora', '41'), ('arch', ''),
                                ('debian', '12'), ('debian', '13')]:
            with self.subTest(distro=distro, version=version), patch.object(
                    Path, 'read_text', return_value=f'ID={distro}\nVERSION_ID="{version}"\n') as release:
                deploy.check_platform(self.layout)
                self.system.install_preflight()
                release.assert_not_called()
        self.machine.return_value = 'amd64'
        self.system.install_preflight()

    def test_platform_errors(self):
        for probe, bad, code in [(self.os, 'Windows', 'LINUX_REQUIRED'), (self.machine, 'aarch64', 'UNSUPPORTED_ARCHITECTURE'),
                                 (self.systemd, False, 'SYSTEMD_REQUIRED')]:
            original = probe.return_value
            probe.return_value = bad
            with self.assertRaisesRegex(ManagementError, code): self.system.install_preflight()
            probe.return_value = original
        with patch('manage_common.sys.version_info', (3, 8)):
            with self.assertRaisesRegex(ManagementError, 'PYTHON_REQUIRED'): self.system.install_preflight()
        self.which.side_effect = lambda name: name != 'systemctl'
        with self.assertRaisesRegex(ManagementError, 'SYSTEMD_REQUIRED'): self.system.install_preflight()

    def test_missing_dependencies_are_named(self):
        self.which.side_effect = lambda name: name not in {'ip', 'nft', 'ss', 'python3', 'pidof'}
        with patch.dict(sys.modules, yaml=None), self.assertRaises(ManagementError) as failure:
            self.system.install_preflight()
        self.assertIn('nft、ip、ss、python3、pidof、PyYAML', error_text(failure.exception))

    def test_staging_does_not_require_host_services(self):
        self.layout.live = False
        self.system.install_preflight()
        self.os.assert_not_called()
        self.which.assert_not_called()

    def test_full_manual_install_needs_no_manager(self):
        self.which.side_effect = lambda name: name not in ('apt-get', 'dnf', 'yum', 'pacman')
        self.assertIsNone(deploy.package_manager())
        with patch.object(deploy.subprocess, 'run') as run:
            self.system.install_preflight()
            run.assert_not_called()

    def test_package_commands(self):
        for name, prefix in [('apt-get', 'python3 python3-yaml nftables iproute2 procps'),
                             ('dnf', 'python3 python3-pyyaml nftables iproute procps-ng'),
                             ('yum', 'python3 python3-pyyaml nftables iproute procps-ng'),
                             ('pacman', 'python python-yaml nftables iproute2 procps-ng')]:
            self.which.side_effect = lambda tool: tool == name
            with self.subTest(manager=name), patch.object(deploy.subprocess, 'run') as run:
                self.assertEqual(deploy.package_manager(), name)
                deploy.install_dependencies(name)
                args = run.call_args.args[0]
                self.assertEqual(args[0], name)
                self.assertEqual(set(a for a in args[1:] if a != 'install' and not a.startswith('-')),
                                 set((prefix + ' util-linux openvpn openssl ca-certificates curl').split()))
                if name == 'apt-get': run.assert_any_call(['apt-get', 'update'], check=True)

    def test_epel_guidance(self):
        self.which.side_effect = lambda name: name == 'dnf'
        with patch.object(deploy.subprocess, 'run', side_effect=subprocess.CalledProcessError(1, 'dnf')):
            with self.assertRaises(ManagementError) as failure: deploy.install_dependencies('dnf')
        self.assertIn('EPEL', error_text(failure.exception))

    def test_dns_probe_failure_still_reports_conflict_but_not_a_specific_owner(self):
        settings = {'service': {'PPGW_DNS_LISTEN': '0.0.0.0:53', 'PPGW_WEB_LISTEN': '0.0.0.0:80'}}
        for reason in (errno.EADDRINUSE, errno.EADDRNOTAVAIL):
            with patch('manage_runtime.socket.socket') as sock, patch('manage_runtime.subprocess.run', side_effect=FileNotFoundError) as ss:
                sock.return_value.__enter__.return_value.bind.side_effect = OSError(reason, 'failed')
                with self.assertRaises(ManagementError) as failure: self.system.preflight_listeners(settings)
                text = error_text(failure.exception)
                self.assertIn('LISTENER_UNAVAILABLE', text)
                self.assertNotIn('systemd-resolved', text)
                self.assertEqual(ss.called, reason == errno.EADDRINUSE)
                self.assertEqual('其他 DNS 服务' in text, reason == errno.EADDRINUSE)

    def test_dns_bind_diagnostics(self):
        settings = {'service': {'PPGW_DNS_LISTEN': '0.0.0.0:53', 'PPGW_WEB_LISTEN': '0.0.0.0:80',
                                'PPGW_ACCESS_MODE': 'fakeip'}}
        for address, process in [('127.0.0.53%lo', 'systemd-resolved'), ('*', 'mosdns-filter'), ('*', 'dnsmasq')]:
            result = SimpleNamespace(stdout=f'udp UNCONN 0 0 {address}:53 *:* users:(("{process}",pid=42,fd=1))')
            with patch('manage_runtime.socket.socket') as sock, patch('manage_runtime.subprocess.run', return_value=result):
                sock.return_value.__enter__.return_value.bind.side_effect = OSError(errno.EADDRINUSE, 'busy')
                with self.assertRaisesRegex(ManagementError, 'LISTENER_UNAVAILABLE') as failure:
                    self.system.preflight_listeners(settings)
                text = error_text(failure.exception)
                for hint in (process, 'LAN IP', '其他端口', '--dns-listen'): self.assertIn(hint, text)
                self.assertEqual('DNSStubListener' in text, process == 'systemd-resolved')
                self.assertNotIn('pid=', text)

    @unittest.skipUnless(os.name == 'posix' and shutil.which('sh'), 'requires POSIX shell')
    def test_online_package_mapping_matches_deployer(self):
        script = (ROOT / 'install.sh').read_text(encoding='utf-8')
        functions = script[script.index('install_packages()'):script.index('download_ready()')]
        for manager in ('apt-get', 'dnf', 'yum', 'pacman'):
            with tempfile.TemporaryDirectory() as directory:
                stub = Path(directory) / manager
                stub.write_text('#!/bin/sh\necho "$@"\n')
                stub.chmod(0o755)
                result = subprocess.run(['/bin/sh'], input=functions + '\nruntime=yes\ninstall_packages\n',
                                        text=True, capture_output=True, check=True, env={'PATH': directory})
            packages = {arg for arg in result.stdout.splitlines()[-1].split() if not arg.startswith('-') and arg != 'install'}
            self.assertEqual(packages, set(deploy.PACKAGES['dnf' if manager == 'yum' else manager].split()))


if __name__ == '__main__':
    unittest.main()
