#!/usr/bin/env python3
"""Prepare private legacy paths, then run the existing five-mode controller."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import shlex
import stat
import shutil

BASE = Path('/usr/local/lib/lovestgw')


def main():
    from manage_model import validate
    validate('service', 'PPGW_ACCESS_MODE', os.environ.get('PPGW_ACCESS_MODE', 'legacy'))
    # Reject a malformed listener before a wildcard fallback can claim host DNS.
    validate('service', 'PPGW_DNS_LISTEN', os.environ.get('PPGW_DNS_LISTEN', '0.0.0.0:53'))
    interface = os.environ.get('PPGW_INTERFACE', '')
    if not re.fullmatch(r'[A-Za-z0-9_.:-]{1,15}', interface):
        sys.exit('Set PPGW_INTERFACE in /etc/lovestgw/service.env.')
    data = Path('/etc/lovestgw/files/ppgw.ini').read_text()
    if not data.startswith('#paopao-gateway'):
        sys.exit('Invalid ppgw.ini header.')
    result = subprocess.run([str(BASE / 'bin/sniffbox'), 'ppgw', '-ini-export',
                            '/etc/lovestgw/files/ppgw.ini'], capture_output=True, text=True)
    if result.returncode:
        sys.exit('Invalid ppgw.ini.')
    # Never execute source configuration in a shell. Rust emits shell-quoted values.
    values = dict(item.split('=', 1) for item in shlex.split(result.stdout) if '=' in item)
    validate('ini', 'fake_cidr', values.get('fake_cidr') or '7.0.0.0/8', stored=True)
    if values.get('mode') == 'ovpn':
        tun = Path('/dev/net/tun')
        if not shutil.which('openvpn') or not tun.exists() or not stat.S_ISCHR(tun.stat().st_mode):
            sys.exit('OpenVPN mode requires openvpn and a usable /dev/net/tun device.')
    Path('/tmp/ppgw.ini').write_text(data)
    # Obtain effective password from the same Rust parser; output never enters logs.
    password = values.get('clash_web_password', '')
    if len(password) < 8 or password == 'clashpass':
        sys.exit('Set a dashboard password of at least 8 characters.')
    os.environ.setdefault('PPGW_STATIC_SUBS_DIR', '/etc/lovestgw/files/static-subs')
    os.environ.setdefault('PPGW_SUB_CACHE_DIR', '/var/lib/lovestgw/subscriptions')
    os.environ.setdefault('SNIFFBOX_CLIENT_REMARKS', '/var/lib/lovestgw/client-remarks.json')
    os.environ.setdefault('SNIFFBOX_SMART_HISTORY', '/var/lib/lovestgw/smart-history.json')
    os.environ['cloudflared_token'] = ''
    os.environ.setdefault('TZ', 'Asia/Shanghai')
    os.umask(0o077)
    token = Path('/var/lib/lovestgw/core-token')
    pending = token.with_suffix('.new')
    pending.write_text(hashlib.sha256(password.encode()).hexdigest())
    os.chmod(pending, 0o600)
    pending.replace(token)
    os.environ['PPGW_REVISION_KEY'] = Path('/etc/lovestgw/revision-key').read_text().strip()
    Path('/var/lib/lovestgw/logs').mkdir(mode=0o750, exist_ok=True)
    base = (BASE / 'base.yaml').read_text().replace('#eth0', '#' + interface)
    Path('/etc/config/clash/base.yaml').write_text(base)
    os.execv('/bin/sh', ['/bin/sh', str(BASE / 'ppg.sh')])


if __name__ == '__main__':
    main()
