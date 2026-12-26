"""Render Linux entry rules with a stub nft and leave the host routing intact."""
import os
import re
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest


def render(scope, ipv6=True, pool='198.18.1.20/16', udp='yes', quic='true'):
    source = (Path(__file__).resolve().parents[1] / 'FILES/usr/bin/nft.sh').read_text()
    source = source.replace('if [ -f /tmp/ppgw.ini ]; then', 'if false; then')
    source = source.replace('elif grep -q -r eth06 /etc/config/network 2>/dev/null; then',
                            'elif true; then' if ipv6 else 'elif false; then')
    if source.count('/usr/sbin/nft') != 1 or 'command -v nft' not in source or source.count('"$NFT_BIN"') != 3:
        raise AssertionError('Refusing to run unexpected nft commands')
    # Exercise the real PATH lookup and both invocations, without touching host rules.
    with tempfile.TemporaryDirectory() as folder:
        nft = Path(folder) / 'nft'
        nft.write_text('#!/bin/sh\ncase "$1" in\n'
                       'list) exit 1;;\n'
                       '-c) test -s "$3" && touch "$3.checked";;\n'
                       '-f) test -f "$2.checked" && rm "$2.checked" && cat "$2";;\n'
                       '*) exit 2;;\nesac\n')
        nft.chmod(0o755)
        return subprocess.run(['sh'], input=source, text=True, capture_output=True,
                              env=dict(os.environ, PATH=folder + os.pathsep + os.environ['PATH'], TMPDIR=folder,
                                       PPGW_DEBIAN='1', PPGW_IPV6='yes' if ipv6 else 'no', PPGW_INTERFACE='ens18',
                                       PPGW_ACCESS_MODE=scope, fake_cidr=pool, udp_enable=udp,
                                       box=f"block_quic={quic}"))


@unittest.skipUnless(shutil.which('sh') and os.name == 'posix', 'requires POSIX shell')
class AccessModeTests(unittest.TestCase):
    def test_nft_from_path_checks_then_loads_rules(self):
        result = render('fakeip')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('table ip ppgw', result.stdout)

    def test_standalone_preserves_full_ingress(self):
        for mode in ('legacy', 'standalone'):
            rules = render(mode)
            self.assertEqual(rules.returncode, 0, rules.stderr)
            self.assertNotIn('ip daddr !=', rules.stdout)
            self.assertNotIn('telegram_', rules.stdout)
            self.assertNotIn('flush ruleset', rules.stdout)
            self.assertEqual(rules.stdout.count('iifname != "ens18" return'), 2)
            self.assertIn('ip protocol tcp tproxy', rules.stdout)
            self.assertIn('ip protocol udp tproxy', rules.stdout)

    def test_udp_disabled_keeps_local_dns_reachable(self):
        script = render('standalone', udp='no')
        self.assertEqual(script.returncode, 0, script.stderr)
        chain = script.stdout.split('chain ppgw_tproxy {')[1]
        self.assertLess(chain.index('fib daddr type local return'), chain.index('ip protocol udp drop'))
        controller = (Path(__file__).resolve().parents[1] / 'FILES/usr/bin/ppg.sh').read_text()
        self.assertIn('[ "$old_fake_cidr" != "$fake_cidr" ]', controller.split('nft_changed=0')[1].split('nft_changed=1')[0])

    def test_dc_sets_match_sniffbox(self):
        root = Path(__file__).resolve().parents[1]
        ip_rules = (root / 'sniffbox/crates/sniffbox/src/ip_rules.rs').read_text()
        cidrs = re.findall(r'"([^"]+)"', ip_rules.split('const TELEGRAM_CIDRS:')[1].split('];')[0])
        rules = render('fakeip').stdout
        for version, count in ((4, 8), (6, 4)):
            expected = [cidr for cidr in cidrs if (':' in cidr) == (version == 6)]
            self.assertEqual(len(expected), count)
            body = rules.split(f'set telegram_ipv{version} {{')[1].split('}')[0]
            self.assertIn(f'type ipv{version}_addr', body)
            self.assertIn('flags interval', body)
            self.assertCountEqual([item.strip() for item in body.split('elements = {')[1].split(',')], expected)

    def test_pool_or_dcs_reach_tproxy_and_udp_filter(self):
        for udp, quic in [('yes', 'true'), ('no', 'false')]:
            result = render('fakeip', udp=udp, quic=quic)
            self.assertEqual(result.returncode, 0, result.stderr)
            for suffix, guard, proto in (
                ('', 'ip daddr != 198.18.0.0/16 ip daddr != @telegram_ipv4 return', 'ip protocol'),
                ('6', 'ip6 daddr != @telegram_ipv6 return', 'meta l4proto'),
            ):
                chain = result.stdout.split(f'chain ppgw_tproxy{suffix} {{')[1].split('\n        }')[0]
                rules = [line.strip() for line in chain.splitlines()
                         if line.strip() and not line.lstrip().startswith('#')]
                self.assertEqual(rules[1:4], [
                    'iifname != "ens18" return', guard, proto + ' != { tcp, udp } return'])
                # IPv6 is rendered inside a shell string and emits unquoted lo.
                self.assertEqual(shlex.split(rules[4]), ['iif', 'lo', 'return'])
                self.assertEqual(rules[5:7], [
                    f'ip{suffix} daddr @localnetwork{suffix} return', 'fib daddr type local return'])
                self.assertEqual('udp dport 443 reject' in rules, quic == 'true')
                self.assertTrue(rules[-2].startswith(proto + (' udp tproxy' if udp == 'yes' else ' udp drop')))
                self.assertTrue(rules[-1].startswith(proto + ' tcp tproxy'))
        self.assertNotIn('table ip6 ppgw', render('fakeip', ipv6=False).stdout)

    def test_invalid_mode_or_pool_never_generates_rules(self):
        for result in (render('other'), render('fakeip', pool='invalid')):
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, '')


if __name__ == '__main__':
    unittest.main()
