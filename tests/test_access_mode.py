"""Render the Debian entry rules without invoking nft or changing host routing."""
import os
from pathlib import Path
import shutil
import subprocess
import unittest


def render(scope, ipv6=True, pool='198.18.1.20/16', udp='yes'):
    source = (Path(__file__).resolve().parents[1] / 'FILES/usr/bin/nft.sh').read_text()
    source = source.replace('if [ -f /tmp/ppgw.ini ]; then', 'if false; then')
    source = source.replace('if grep -q -r eth06 /etc/config/network 2>/dev/null; then',
                            'if true; then' if ipv6 else 'if false; then')
    source = source.replace('if /usr/sbin/nft list table "$family" ppgw >/dev/null 2>&1; then', 'if false; then')
    source = source.replace('/usr/sbin/nft -c -f "$rules" && /usr/sbin/nft -f "$rules"', 'cat "$rules"')
    if '/usr/sbin/nft' in source:
        raise AssertionError('unexpected nft command')
    return subprocess.run(['sh'], input=source, text=True, capture_output=True,
                          env=dict(os.environ, PPGW_DEBIAN='1', PPGW_INTERFACE='ens18',
                                   PPGW_ACCESS_MODE=scope, fake_cidr=pool, udp_enable=udp))


@unittest.skipUnless(shutil.which('sh') and os.name == 'posix', 'requires POSIX shell')
class AccessModeTests(unittest.TestCase):
    def test_standalone_preserves_full_ingress(self):
        for mode in ('legacy', 'standalone'):
            rules = render(mode)
            self.assertEqual(rules.returncode, 0, rules.stderr)
            self.assertNotIn('ip daddr !=', rules.stdout)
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

    def test_only_pool_reaches_tproxy_and_udp_filter(self):
        for udp in ('yes', 'no'):
            rules = render('fakeip', udp=udp)
            self.assertEqual(rules.returncode, 0, rules.stderr)
            check = rules.stdout.index('ip daddr != 198.18.0.0/16 return')
            self.assertLess(check, rules.stdout.index('ip protocol udp '))
            self.assertLess(check, rules.stdout.index('ip protocol tcp tproxy'))
            chain = rules.stdout.split('chain ppgw_tproxy6 {')[1]
            self.assertLess(chain.index('\n                return\n'), chain.index('meta l4proto'))
        self.assertNotIn('chain ppgw_tproxy6', render('fakeip', ipv6=False).stdout)

    def test_invalid_mode_or_pool_never_generates_rules(self):
        for result in (render('other'), render('fakeip', pool='invalid')):
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, '')


if __name__ == '__main__':
    unittest.main()
