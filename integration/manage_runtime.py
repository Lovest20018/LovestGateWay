"""Bounded systemd operations and authenticated local readiness checks."""
import copy
import errno
import ipaddress
from pathlib import Path
import json
import re
import shutil
import socket
from contextlib import ExitStack
import subprocess
import time
from manage_common import ManagementError, check_platform, check_dependencies
from manage_model import load_settings, parse_assignments, validate

SERVICES = ('lovestgw', 'lovestgw-subscription',
            'lovestgw-settings',
            'lovestgw-maintenance.timer', 'lovestgw-maintenance', 'lovestgw-core-action@check',
            'lovestgw-core-action@update', 'lovestgw-core-action@rollback', 'lovestgw-core-action@install-local')


def dns_owner(settings):
    if settings['service'].get('PPGW_ACCESS_MODE', 'legacy') != 'standalone':
        return 'sniffbox'
    return 'mihomo' if settings['ini']['mode'] in {'yaml', 'suburl'} else 'disabled'


def dns_address(value):
    host, port = value.rsplit(':', 1)
    return ipaddress.ip_address(host.strip('[]')), int(port)


def native_schedule_only(ini, changes):
    return (set(changes) == {'ini'} and bool(changes['ini'])
            and set(changes['ini']) <= {'subtime', 'subcron'}
            and ini['mode'] == 'suburl' and ini['suburl'].startswith('ppsub@'))


class MihomoPolicyError(ManagementError):
    def __init__(self, detail):
        super().__init__('MIHOMO_POLICY_INVALID')
        self.detail = detail


def policy_validation_detail(output):
    """Extract only a known error category and an optional position from Mihomo diagnostics."""
    for line in reversed(output[-8192:].splitlines()):
        log = re.fullmatch(r'time=(?:"(?:[^"\\]|\\.)*"|[^\s"]+)\s+level=(?:error|fatal)\s+msg="((?:[^"\\]|\\.)*)"\s*', line)
        error = log[1] if log is not None else line
        marker = re.match(r'\s*parse config error\s*:\s*', error, re.I)
        if marker:
            error = error[marker.end():]
        elif log is None:
            continue
        if re.match(r'(?:nsenter:|(?:open|read|stat)\s+.+:\s*(?:permission denied|no such file or directory)\b)', error, re.I):
            continue
        if re.fullmatch(r'sub-rule error: circular references \[.+->.+\]', error):
            return '子规则存在循环引用，请检查引用关系。'
        position = re.match(
            r'(rules|proxy group|proxy|rule[- ]providers?|sub-rules?)'
            r'(?:\[[^\]\r\n]+\](?=\[))?\s*(?:\[(\d{1,6})\]|(\d{1,6})\b)',
            error, re.I,
        )
        provider = re.match(r'(?:parse\s+)?rule[- ]providers?\b', error, re.I)
        if position is None and marker is None:
            if re.match(r'yaml:\s+(?:unmarshal errors?\b|line [0-9]+:)', error, re.I):
                return '请检查字段和语法。'
            if re.match(r'unsupported format type:\s+\S', error, re.I):
                return '请检查规则集定义。'
            if not provider or not re.search(r'\b(?:payloadRule error|format invalid|duplicate name|circular references|not found)\b', error, re.I):
                continue
        reason = '请检查字段和语法。'
        if re.search(r'\b(?:rule set|rule provider) \[.*?\] not found\b', error, re.I):
            reason = '找不到引用的规则集。'
        elif re.search(r'\bproxy \[.*?\] not found\b', error, re.I):
            reason = '找不到规则的目标代理或节点组。'
        elif re.search(r'\bsub-rule \[.*?\] not found\b', error, re.I):
            reason = '找不到引用的子规则。'
        if position:
            kind = position[1].lower().replace('-', ' ').removesuffix('s')
            label = {'rule': '规则', 'proxy group': '节点组', 'proxy': '代理',
                     'rule provider': '规则集', 'sub rule': '子规则'}[kind]
            return f'第 {int(position[2] or position[3]) + 1} 条{label}：{reason}'
        if reason == '请检查字段和语法。' and provider:
            return '请检查规则集定义。'
        return reason
    return ''


class System:
    def __init__(self, layout, timeout=90, preserve_units=()):
        self.layout = layout; self.timeout = timeout; self.preserve_units = set(preserve_units)
    def command(self, *args, check=True):
        result = subprocess.run(args, capture_output=True, text=True, timeout=45)
        if check and result.returncode: raise ManagementError('SYSTEM_OPERATION_FAILED:' + args[0])
        return result
    def status(self, units=SERVICES):
        if not self.layout.live: return {unit: {'active': False, 'enabled': False} for unit in units}
        return {unit: {'active': self.command('systemctl', 'is-active', '--quiet', unit, check=False).returncode == 0,
                       'enabled': self.command('systemctl', 'is-enabled', unit, check=False).stdout.strip() in {'enabled', 'enabled-runtime'}}
                for unit in units}
    def preflight(self, settings):
        if not self.layout.live: return
        interface = settings['service']['PPGW_INTERFACE']
        if not interface: raise ManagementError('INTERFACE_REQUIRED')
        self.command('ip', 'link', 'show', 'dev', interface)
        addresses = json.loads(self.command('ip', '-j', '-4', 'addr', 'show', 'dev', interface).stdout or '[]')
        if not any(item.get('family') == 'inet' and item.get('scope') == 'global' for link in addresses for item in link.get('addr_info', [])):
            raise ManagementError('INTERFACE_IPV4_REQUIRED')
        ini = settings['ini']; mode = ini['mode']
        if len(ini['clash_web_password']) < 8 or ini['clash_web_password'] == 'clashpass': raise ManagementError('DASHBOARD_PASSWORD_TOO_SHORT')
        if ini['udp_max_sessions'] != '' and ini['udp_reserved_sessions'] >= ini['udp_max_sessions']: raise ManagementError('INVALID_UDP_BUDGET')
        if ini['openport'] and not ini['openport_auth']: raise ManagementError('EXPLICIT_PROXY_AUTH_REQUIRED')
        if mode == 'socks5' and not ini['socks5_ip']: raise ManagementError('SOCKS5_IP_REQUIRED')
        if mode in {'yaml', 'suburl'} and not self.layout.path('usr/local/lib/lovestgw/bin/clash').is_file(): raise ManagementError('MIHOMO_REQUIRED')
        if mode in {'yaml', 'ovpn'}:
            key = 'yamlfile' if mode == 'yaml' else 'ovpnfile'
            asset = self.layout.path('etc/lovestgw/files/' + ini[key])
            if not asset.is_file(): raise ManagementError('ASSET_REQUIRED:' + key)
            if mode == 'yaml':
                binary = self.layout.path('usr/local/lib/lovestgw/bin/clash')
                if not binary.exists(): raise ManagementError('MIHOMO_REQUIRED')
                self.command(str(binary), '-t', '-d', str(self.layout.path('var/lib/lovestgw/clash')), '-f', str(asset))
            else:
                if not shutil.which('openvpn') or not self.layout.path('dev/net/tun').exists(): raise ManagementError('OPENVPN_TUN_REQUIRED')
                from manage_assets import validate_ovpn
                try: validate_ovpn(asset.read_text())
                except (ValueError, UnicodeError): raise ManagementError('UNSAFE_OPENVPN_CONFIG') from None
        if mode == 'suburl' and not ini['suburl'] and not self.layout.path('etc/lovestgw/files/ppsub.json').exists(): raise ManagementError('SUBSCRIPTION_REQUIRED')
        if dns_owner(settings) != 'disabled' and dns_address(settings['service']['PPGW_DNS_LISTEN'])[1] == 53:
            previous = load_settings(self.layout)
            if (dns_owner(previous) == 'disabled'
                    or dns_address(previous['service']['PPGW_DNS_LISTEN'])[1] != 53):
                with ExitStack() as stack:
                    self.check_dns_bind(settings, stack)

    def install_preflight(self):
        check_platform(self.layout)
        if self.layout.live: check_dependencies()

    @staticmethod
    def dns_conflict(host, kind):
        """Only return recognized service names, never raw ss output or process arguments."""
        try:
            result = subprocess.run(['ss', '-Hlnutp', 'sport', '=', ':53'], capture_output=True,
                                    text=True, errors='replace', timeout=3, check=True)
        except (OSError, subprocess.SubprocessError):
            return '其他 DNS 服务'
        protocol = 'udp' if kind == socket.SOCK_DGRAM else 'tcp'
        for row in result.stdout.splitlines():
            fields = row.split()
            if len(fields) < 5 or fields[0] != protocol: continue
            local = fields[4].rsplit(':', 1)[0].split('%', 1)[0].strip('[]')
            if host not in {'0.0.0.0', '::'} and local not in {host, '*', '0.0.0.0', '::'}: continue
            if local in {'127.0.0.53', '127.0.0.54'} or '"systemd-resolve' in row:
                return 'systemd-resolved'
            for service in ('mosdns-filter', 'mosdns', 'dnsmasq', 'named', 'unbound', 'AdGuardHome'):
                if f'"{service}"' in row: return service
        return '其他 DNS 服务'

    def bind_listener(self, stack, endpoint, kind, dns=False):
        host, port = dns_address(endpoint)
        try:
            sock = stack.enter_context(socket.socket(socket.AF_INET6 if host.version == 6 else socket.AF_INET, kind))
            if host.version == 6: sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
            sock.bind((str(host), port))
            if kind == socket.SOCK_STREAM: sock.listen(1)
        except OSError as cause:
            error = ManagementError('LISTENER_UNAVAILABLE:' + endpoint)
            if dns and port == 53 and cause.errno == errno.EADDRINUSE:
                error.dns_service = self.dns_conflict(str(host), kind)
            raise error from None

    def check_dns_bind(self, settings, stack):
        if dns_owner(settings) != 'disabled':
            for kind in (socket.SOCK_DGRAM, socket.SOCK_STREAM):
                self.bind_listener(stack, settings['service']['PPGW_DNS_LISTEN'], kind, dns=True)

    def preflight_listeners(self, settings):
        """Check initial bind addresses before stopping services or writing a new instance."""
        if not self.layout.live: return
        endpoints = [settings['service']['PPGW_WEB_LISTEN'], '127.0.0.1:8789', '127.0.0.1:8790']
        from urllib.parse import urlsplit
        web = urlsplit('http://' + settings['service']['PPGW_WEB_LISTEN'])
        address = ipaddress.ip_address(web.hostname)
        if not address.is_unspecified and not address.is_loopback:
            host = '[::1]' if address.version == 6 else '127.0.0.1'
            endpoints.append(f'{host}:{web.port}')
        with ExitStack() as stack:
            self.check_dns_bind(settings, stack)
            for endpoint in endpoints:
                self.bind_listener(stack, endpoint, socket.SOCK_STREAM)
        for family in ('ip', 'ip6'):
            result = self.command('nft', 'list', 'table', family, 'ppgw', check=False)
            if result.returncode == 0: raise ManagementError('NETWORK_RESOURCE_BUSY')
        families = ('-4', '-6') if settings['service']['PPGW_IPV6'] else ('-4',)
        for family in families:
            result = self.command('ip', family, '-j', 'route', 'show', 'table', '100', check=False)
            # Debian iproute2 may emit an incomplete '[' and exit 2 for a table that does not exist yet.
            if result.returncode:
                if 'FIB table does not exist' not in result.stderr: raise ManagementError('SYSTEM_OPERATION_FAILED:ip')
                routes = []
            else:
                try: routes = json.loads(result.stdout or '[]')
                except ValueError: raise ManagementError('SYSTEM_OPERATION_FAILED:ip') from None
            rules = json.loads(self.command('ip', family, '-j', 'rule', 'show').stdout or '[]')
            if routes or any(rule.get('priority') == 11099 or rule.get('table') == 100 for rule in rules):
                raise ManagementError('NETWORK_RESOURCE_BUSY')

    def verify_services(self, expected):
        if not self.layout.live: return
        actual = self.status()
        persistent = {'lovestgw', 'lovestgw-subscription', 'lovestgw-settings', 'lovestgw-maintenance.timer'}
        for unit, state in expected.items():
            # One-shot maintenance tasks may finish successfully during readiness checks.
            if unit in persistent and unit not in self.preserve_units and actual.get(unit) != state:
                raise ManagementError('SERVICE_STATE_MISMATCH:' + unit)

    def client(self):
        from core_client import CoreClient, core_base_url
        return CoreClient(self.layout.path('var/lib/lovestgw/core-token'), core_base_url(self.layout.path('etc/lovestgw/service.env')))
    def runtime(self): return self.client().request('/sniffbox/info').get('integration', {})
    def validate_policy(self, document):
        import tempfile
        import yaml
        from pathlib import Path
        if not self.layout.live: raise ManagementError('LIVE_POLICY_VALIDATION_REQUIRED')
        pid = self.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
        if not pid.isascii() or not pid.isdigit() or int(pid) <= 0: raise ManagementError('CORE_NOT_RUNNING')
        directory = self.layout.path('var/lib/lovestgw/admin/candidates')
        directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=directory, suffix='.yaml', delete=False) as stream:
            candidate = Path(stream.name)
            try:
                candidate.chmod(0o600)
                stream.write(yaml.safe_dump(document, allow_unicode=True, sort_keys=False).encode())
                stream.close()
                result = self.command('nsenter', '-t', pid, '-m', '--', '/usr/local/lib/lovestgw/bin/clash',
                                      '-t', '-d', '/etc/config/clash', '-f', str(candidate), check=False)
                if result.returncode:
                    detail = policy_validation_detail(result.stderr or '') or policy_validation_detail(result.stdout or '')
                    if detail:
                        raise MihomoPolicyError(detail)
                    raise ManagementError('SYSTEM_OPERATION_FAILED:nsenter')
            finally: candidate.unlink(missing_ok=True)
    def prepare(self, action, before):
        self._old_runtime = None
        if self.layout.live and action in {'reload', 'restart', 'mihomo_reload'} and before.get('lovestgw', {}).get('active'):
            try: self._old_runtime = self.runtime()
            except Exception: pass  # CLI can repair a saved listener that no longer matches the running core.
            schedule = action == 'mihomo_reload' and self._mihomo_update.get('schedule_only')
            if (action == 'reload' or schedule) and self._old_runtime:
                pid = self.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
                if not pid.isascii() or not pid.isdigit() or int(pid) <= 0: raise ManagementError('CORE_NOT_RUNNING')
                # Fence the controller before the persistent INI can change. The
                # reload command replaces this with the target export digest.
                marker = Path('/proc') / pid / 'root/tmp/ppgw-core-only.hash'
                marker.write_text('pending\n', encoding='ascii')
                marker.chmod(0o600)
    def verify_loaded(self, settings):
        pid = self.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
        if not pid.isascii() or not pid.isdigit() or int(pid) <= 0: raise ValueError()
        path = Path('/proc') / pid / 'root/tmp/sniffbox_running.ini'
        if path.stat().st_size > 2*1024*1024: raise ValueError()
        values = parse_assignments(path.read_bytes())
        from manage_model import SCHEMA
        for key, expected in settings['ini'].items():
            value = values.get(key, SCHEMA['ini'][key][1])
            if value == '' and SCHEMA['ini'][key][1] != '': value = SCHEMA['ini'][key][1]
            if validate('ini', key, value, stored=True) != expected: raise ValueError()
    @staticmethod
    def verify_scope(settings, info):
        scope = 'full'
        if settings['service'].get('PPGW_ACCESS_MODE') == 'fakeip':
            pool = ipaddress.IPv4Network(settings['ini']['fake_cidr'], strict=False)
            scope = f'fakeip:{pool}+telegram'
        if (info.get('nft') or {}).get('scope') != scope:
            raise ManagementError('NFT_SCOPE_MISMATCH')

    def verify_mihomo_dns(self, listen, expected):
        import yaml
        pid = self.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
        if not pid.isascii() or not pid.isdigit() or int(pid) <= 0:
            raise ManagementError('CORE_NOT_RUNNING')
        target = Path('/proc') / pid / 'root/tmp/clash.yaml'
        if not 0 < target.stat().st_size <= 2 * 1024 * 1024:
            raise ManagementError('DNS_NOT_READY')
        try:
            dns = yaml.safe_load(target.read_bytes())['dns']
        except yaml.YAMLError:
            raise ManagementError('DNS_NOT_READY') from None
        if (dns.get('enable') is not True or dns.get('enhanced-mode') != 'fake-ip'
                or dns_address(dns['listen']) != listen or dns['fake-ip-range'] != expected):
            raise ManagementError('DNS_NOT_READY')
        # Go may expose an IPv4 wildcard as a dual-stack "*" socket.
        host, port = listen
        sockets = self.command('ss', '-Hlnutp', 'sport', '=', ':' + str(port)).stdout
        found = {}
        service = (Path('/proc') / pid / 'cgroup').read_bytes()
        for row in sockets.splitlines():
            fields = row.split()
            process = re.search(r'\("clash",pid=(\d+),', row)
            if len(fields) < 6 or not process:
                continue
            local = fields[4]
            if local == f'*:{port}' and host.is_unspecified or (
                    not local.startswith('*:') and dns_address(local) == listen):
                found.setdefault(process[1], set()).add(fields[0])
        if not any({'tcp', 'udp'} <= protocols and (Path('/proc') / child / 'cgroup').read_bytes() == service
                   for child, protocols in found.items()):
            raise ManagementError('DNS_NOT_READY')

    def verify_dns(self, settings, info):
        owner = dns_owner(settings)
        pool = info.get('fakeip') or {}
        # Restored versions may predate the owner and listener fields.
        if (info.get('dns') or {}).get('owner', owner) != owner:
            raise ManagementError('DNS_NOT_READY')
        if owner != 'sniffbox' and (pool.get('listen') or pool.get('cidr')):
            raise ManagementError('DNS_NOT_READY')
        if owner == 'disabled':
            return
        expected = str(ipaddress.IPv4Network(settings['ini']['fake_cidr'], strict=False))
        listen = dns_address(settings['service']['PPGW_DNS_LISTEN'])
        try:
            if owner == 'mihomo':
                self.verify_mihomo_dns(listen, expected)
            elif (pool.get('cidr') != expected or type(pool.get('mapped')) is not int
                  or pool['mapped'] < 0 or ('listen' in pool and dns_address(pool['listen']) != listen)):
                raise ManagementError('DNS_NOT_READY')
        except (OSError, ValueError, TypeError, AttributeError, KeyError):
            raise ManagementError('DNS_NOT_READY') from None

    def verify_mihomo(self, settings, pid=None):
        import yaml
        if pid is None:
            pid = self.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
            if not pid.isascii() or not pid.isdigit() or int(pid) <= 0:
                raise ManagementError('CORE_NOT_RUNNING')
        from manage_common import read_bytes
        from clash_policy import protected_revision
        from clash_ppsub import source_identity
        status = json.loads(read_bytes(self.layout, 'var/lib/lovestgw/admin/policy-status.json', b'{}'))
        if status.get('status') != 'loaded' or status.get('source_identity') != source_identity(settings['ini']):
            raise ManagementError('SOURCE_NOT_CONFIRMED')
        key = read_bytes(self.layout, 'etc/lovestgw/revision-key', b'').strip()
        if not key: raise ManagementError('SOURCE_NOT_CONFIRMED')
        policy = read_bytes(self.layout, 'etc/lovestgw/files/clash-policy.json')
        if protected_revision(json.loads(policy) if policy else None, key) != status.get('policy_revision'):
            raise ManagementError('POLICY_NOT_CONFIRMED')
        # Copying the submitted JSON does not prove the generated YAML was accepted.
        target = Path('/proc') / pid / 'root/tmp/clash.yaml'
        if not 0 < target.stat().st_size <= 2 * 1024 * 1024:
            raise ManagementError('SOURCE_NOT_CONFIRMED')
        if protected_revision(yaml.safe_load(target.read_bytes()), key) != status.get('effective_revision'):
            raise ManagementError('SOURCE_NOT_CONFIRMED')

    def verify_current(self, settings):
        """One bounded read-only check; no network subscription fetch or service action."""
        states = self.status()
        if not states.get('lovestgw', {}).get('active'): raise ManagementError('CORE_NOT_RUNNING')
        try: self.verify_loaded(settings)
        except (ValueError, OSError): raise ManagementError('RUNNING_CONFIG_MISMATCH') from None
        info = self.client().request('/sniffbox/info')
        self.verify_dns(settings, info)
        self.verify_scope(settings, info)
        checks = ['core_ini', 'dns', 'nft_scope']
        pid = self.command('systemctl', 'show', 'lovestgw', '--property=MainPID', '--value').stdout.strip()
        if not pid.isascii() or not pid.isdigit() or int(pid) <= 0: raise ManagementError('CORE_NOT_RUNNING')
        raw = (Path('/proc') / pid / 'environ').read_bytes()
        env = dict(item.split('=', 1) for item in raw.decode().split('\0') if '=' in item)
        from manage_model import SCHEMA
        for key, expected in settings['service'].items():
            if validate('service', key, env.get(key, SCHEMA['service'][key][1]), stored=True) != expected:
                raise ManagementError('SERVICE_ENV_MISMATCH')
        checks.append('service_environment')
        if settings['ini']['mode'] in {'yaml', 'suburl'}:
            from manage_common import read_bytes
            self.verify_mihomo(settings, pid)
            native = read_bytes(self.layout, 'etc/lovestgw/files/ppsub.json')
            if settings['ini']['mode'] == 'suburl' and native:
                loaded = read_bytes(self.layout, 'var/lib/lovestgw/clash/clash-dashboard/data/ppsub.json', b'{}')
                saved, current = json.loads(native), json.loads(loaded)
                saved.pop('exported_at', None); current.pop('exported_at', None)
                if saved != current: raise ManagementError('SOURCE_NOT_CONFIRMED')
            elif settings['ini']['mode'] == 'yaml':
                import yaml
                raw = read_bytes(self.layout, 'etc/lovestgw/files/' + settings['ini']['yamlfile'])
                loaded = Path('/proc') / pid / 'root/tmp/ppgw.yaml.down'
                if raw is None or loaded.stat().st_size > 2*1024*1024 or yaml.safe_load(raw) != yaml.safe_load(loaded.read_bytes()):
                    raise ManagementError('SOURCE_NOT_CONFIRMED')
            self.client().request('/proxies')
            checks.append('mihomo_source_policy')
        elif settings['ini']['mode'] == 'ovpn':
            # OpenVPN has no loaded-resource fingerprint yet.
            raise ManagementError('SOURCE_NOT_CONFIRMED')
        expected = {'lovestgw-maintenance.timer': settings['maintenance']['auto_update']}
        for unit, enabled in expected.items():
            # Installation may deliberately use manual startup. Verify live
            # operation here without inventing a different enablement plan.
            if states.get(unit, {}).get('active') != enabled: raise ManagementError('SERVICE_STATE_MISMATCH')
        for unit in ('lovestgw-settings', 'lovestgw-subscription'):
            if not states.get(unit, {}).get('active'): raise ManagementError('SERVICE_STATE_MISMATCH')
        checks.append('management_services')
        return checks
    def wait(self, settings, old=None, action=None, *, schedule_only=False):
        if not self.layout.live: return {'status': 'staged'}
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            try:
                client = self.client(); info = client.request('/sniffbox/info'); runtime = info.get('integration', {})
                if info.get('mode') != settings['ini']['mode']: raise ValueError()
                # Runtime envelope is the core API's versioned projection.
                actual = runtime.get('data', runtime)
                previous = old.get('data', old) if old else {}
                if not isinstance(actual.get('boot_id'), str) or not re.fullmatch(r'[0-9a-f-]{36}', actual['boot_id']) or not re.fullmatch(r'[0-9a-f]{64}', actual.get('config_revision', '')): raise ValueError()
                if action == 'reload':
                    if actual['boot_id'] != previous.get('boot_id'): raise ValueError()
                    # These scheduler inputs appear in the accepted INI, outside the Rust Config.
                    if schedule_only:
                        if (actual['config_revision'] != previous.get('config_revision')
                                or not previous.get('loaded_at') or not actual.get('loaded_at')
                                or actual['loaded_at'] == previous['loaded_at']): raise ValueError()
                    elif actual['config_revision'] == previous.get('config_revision'): raise ValueError()
                if action == 'restart' and previous.get('boot_id') and actual.get('boot_id') == previous.get('boot_id'): raise ValueError()
                self.verify_loaded(settings)
                self.verify_dns(settings, info)
                if 'nft' in info:  # Allow rollback to versions predating scope reporting.
                    self.verify_scope(settings, info)
                if settings['ini']['mode'] in {'yaml', 'suburl'}:
                    if not info.get('clash_version'): raise ValueError()
                    self.verify_mihomo(settings)
                    client.request('/proxies')
                    if self.command('systemctl', 'is-active', '--quiet', 'lovestgw-subscription', check=False).returncode == 0:
                        client.request('/sniffbox/subscription/config')
                return {'status': 'running', 'boot_id': actual.get('boot_id'), 'config_revision': actual.get('config_revision')}
            except Exception: time.sleep(.5)
        raise ManagementError('READINESS_TIMEOUT')

    def apply(self, action, settings, changes, before):
        if not self.layout.live: return {'status': 'staged'}
        old = getattr(self, '_old_runtime', None)
        if action == 'mihomo_reload' and before.get('lovestgw', {}).get('active'):
            if not old: raise ManagementError('MIHOMO_RELOAD_IDENTITY_UNAVAILABLE')
            from mihomo_reload import apply_policy
            if self._mihomo_update.get('schedule_only'):
                self.client().request('/sniffbox/reload/core', {})
                self.wait(settings, old, 'reload', schedule_only=True)
            evidence = apply_policy(self, self._mihomo_update, settings)
            result = self.wait(settings)
            previous = old.get('data', old)
            if result.get('boot_id') != previous.get('boot_id'):
                raise ManagementError('MIHOMO_RELOAD_CORE_CHANGED')
            if 'source_revision' in self._mihomo_update:
                self.verify_current(settings)
            result['application'] = evidence
        elif action in {'reload', 'restart'} and before.get('lovestgw', {}).get('active'):
            if action == 'reload' and not old: action = 'restart'
            if action == 'reload': self.client().request('/sniffbox/reload/core', {})
            else: self.command('systemctl', 'restart', 'lovestgw')
            if action == 'reload' and native_schedule_only(settings['ini'], changes):
                result = self.wait(settings, old, action, schedule_only=True)
            else:
                result = self.wait(settings, old, action)
        else: result = {'status': 'saved', 'reason': 'core_unchanged' if before.get('lovestgw', {}).get('active') else 'core_inactive'}
        if 'TZ' in changes.get('service', {}):
            if before.get('lovestgw-subscription', {}).get('active'):
                self.command('systemctl', 'restart', 'lovestgw-subscription')
        maintenance = changes.get('maintenance', {})
        if 'auto_update' in maintenance:
            self.command('systemctl', 'enable' if maintenance['auto_update'] else 'disable', '--now', 'lovestgw-maintenance.timer')
        return result
    def stop_all(self):
        if self.layout.live:
            for unit in reversed(SERVICES):
                if unit in self.preserve_units: continue
                loaded = self.command('systemctl', 'show', '--property=LoadState', '--value', unit, check=False)
                if loaded.stdout.strip() not in {'', 'not-found'}: self.command('systemctl', 'stop', unit)
    def restore_services(self, states):
        if not self.layout.live: return
        self.command('systemctl', 'daemon-reload')
        for unit, state in states.items():
            if unit in self.preserve_units: continue
            loaded = self.command('systemctl', 'show', '--property=LoadState', '--value', unit, check=False).stdout.strip()
            if loaded in {'', 'not-found'} and not state['active'] and not state['enabled']: continue
            self.command('systemctl', 'enable' if state['enabled'] else 'disable', unit)
        for unit in reversed(tuple(states)):
            if unit in self.preserve_units: continue
            if not states[unit]['active']: self.command('systemctl', 'stop', unit, check=False)
        for unit, state in states.items():
            if unit in self.preserve_units: continue
            if state['active']: self.command('systemctl', 'restart', unit)
