"""Owner-confirmed gateway releases, executed outside the services they replace."""
import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from manage_common import Layout, ManagementError, atomic_write, read_bytes, write_json, operation_lock, require_idle
from manage_deploy import verify_package
from manage_operations import ACTIVE, alive, execution, interrupted, lifecycle_lock, record, service_state
from manage_release import RELEASES, download, identity, unpack

BASE = 'var/lib/lovestgw/admin/gateway-update/'
BUILD = 'usr/local/lib/lovestgw/build.json'
JOURNAL = 'var/lib/lovestgw/admin/transaction.json'
ID = re.compile(r'[0-9a-f]{32}')
SHA256 = re.compile(r'[0-9a-f]{64}')
TTL = 1800
UPLOAD_CHUNK_BYTES = 1024 * 1024
MAX_ARCHIVE = 256 * 1024 * 1024
UPLOAD_TTL = 3600
MAX_UPLOADS = 2


def version(value):
    match = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)(?:-[A-Za-z0-9._-]+)?', str(value))
    return tuple(int(n) for n in match.groups()) if match else None


class GatewayUpdate:
    def __init__(self, layout=None, start=None, fetch=None, install=None):
        self.layout = layout or Layout()
        self.start = start or self.start_unit
        self.fetch = fetch or download
        self.install = install or self.install_package

    def read(self, name, default=None):
        return json.loads(read_bytes(self.layout, BASE + name, json.dumps(default).encode()))

    def installed(self):
        value = json.loads(read_bytes(self.layout, BUILD, b'{}'))
        return {key: value.get(key) for key in ('version', 'build_commit', 'architecture')}

    def save(self, job):
        write_json(self.layout, BASE + job['id'] + '.json', job)
        record(self.layout, 'gateway', job)

    def job(self, identifier):
        if not isinstance(identifier, str) or not ID.fullmatch(identifier): raise ManagementError('INVALID_JOB_ID')
        value = self.read(identifier + '.json')
        if not value: raise ManagementError('JOB_NOT_FOUND')
        if value['status'] in ACTIVE and self.layout.live:
            # A queued job belongs to its dedicated unit, not the restarting settings process.
            live = alive(value.get('execution'))
            if value['status'] == 'queued':
                state = service_state(self.unit(identifier))
                if time.time() - value['created_at'] < 60 or state is None or state.get('ActiveState') in {'active', 'activating', 'deactivating'}:
                    return value
                live = False
            if live is False:
                value = interrupted(value); self.save(value)
        return value

    @staticmethod
    def unit(identifier): return 'lovestgw-gateway-update@' + identifier + '.service'

    def start_unit(self, identifier):
        if not self.layout.live: raise ManagementError('GATEWAY_UPDATE_REQUIRES_LIVE_SYSTEM')
        subprocess.run(['systemctl', 'start', '--no-block', self.unit(identifier)],
                       check=True, capture_output=True, timeout=10)

    def eligible(self, candidate):
        if not candidate: return False
        installed = self.installed()
        current, target = version(installed['version']), version(candidate['version'])
        return bool(current and target and target > current and installed['architecture'] == 'amd64'
                    and re.fullmatch(r'[0-9a-f]{40}', installed['build_commit'] or '')
                    and installed['build_commit'] == candidate['base_commit']
                    and installed['build_commit'] != candidate['commit'] and time.time() < candidate['expires_at'])

    def status(self, identifier=None):
        with lifecycle_lock(self.layout):
            latest = self.read('latest.json')
            job = self.job(identifier or latest['id']) if identifier or latest else None
            candidate = self.read('candidate.json')
            public = {k: v for k, v in (candidate or {}).items() if k != 'manifest'}
            return {'installed': self.installed(), 'candidate': public or None,
                    'available': self.eligible(candidate), 'operation': self.public_job(job)}

    @staticmethod
    def public_job(job):
        return {k: v for k, v in job.items() if k not in {'request', 'candidate', 'local_upload', 'execution'}} if job else None

    def _upload_dir(self, identifier):
        if not isinstance(identifier, str) or not ID.fullmatch(identifier):
            raise ManagementError('INVALID_GATEWAY_UPLOAD')
        return self.layout.path(BASE + 'uploads/' + identifier)

    def _upload_meta(self, identifier):
        directory = self._upload_dir(identifier)
        path = directory / 'metadata.json'; self.layout.check(path)
        if not path.is_file() or path.stat().st_size > 2048:
            raise ManagementError('GATEWAY_UPLOAD_EXPIRED')
        try: value = json.loads(path.read_bytes())
        except (OSError, ValueError): raise ManagementError('INVALID_GATEWAY_UPLOAD') from None
        if not isinstance(value, dict) or value.get('id') != identifier:
            raise ManagementError('INVALID_GATEWAY_UPLOAD')
        return value

    def _upload_asset(self, identifier):
        path = self._upload_dir(identifier) / 'archive.tar.gz'; self.layout.check(path)
        if not path.is_file():
            raise ManagementError('GATEWAY_UPLOAD_EXPIRED')
        return path

    def _upload_clear(self, identifier):
        directory = self._upload_dir(identifier)
        if not directory.exists(): return
        for name in ('archive.tar.gz', 'metadata.json'):
            path = directory / name; self.layout.check(path); path.unlink(missing_ok=True)
        try: directory.rmdir()
        except OSError: pass

    def _prune_jobs(self, keep_id):
        paths = sorted(self.layout.path(BASE).glob('*.json'), key=lambda p: p.stat().st_mtime, reverse=True)
        for path in paths[100:]:
            if ID.fullmatch(path.stem) and path.stem != keep_id: path.unlink(missing_ok=True)

    def upload(self, body):
        if not isinstance(body, dict): raise ManagementError('INVALID_GATEWAY_UPLOAD')
        operation = body.get('operation')
        if operation == 'begin':
            if set(body) != {'operation', 'id', 'sha256', 'size'}: raise ManagementError('INVALID_GATEWAY_UPLOAD')
            identifier, sha, size = body.get('id'), body.get('sha256'), body.get('size')
            if (not isinstance(sha, str) or not SHA256.fullmatch(sha)
                    or type(size) is not int or not 0 < size <= MAX_ARCHIVE):
                raise ManagementError('INVALID_GATEWAY_UPLOAD')
            directory = self._upload_dir(identifier)
            with lifecycle_lock(self.layout):
                latest = self.read('latest.json')
                if latest and self.job(latest['id'])['status'] in ACTIVE: raise ManagementError('MANAGEMENT_BUSY')
                with operation_lock(self.layout): require_idle(self.layout)
                uploads = self.layout.path(BASE + 'uploads'); uploads.mkdir(parents=True, exist_ok=True, mode=0o700)
                if directory.exists():
                    meta = self._upload_meta(identifier)
                    if meta.get('sha256') != sha or meta.get('size') != size or meta.get('ready'):
                        raise ManagementError('INVALID_GATEWAY_UPLOAD')
                    return {'id': identifier, 'received': self._upload_asset(identifier).stat().st_size, 'chunk_bytes': UPLOAD_CHUNK_BYTES}
                active = 0
                now = time.time()
                for child in list(uploads.iterdir()):
                    if not child.is_dir() or child.is_symlink() or not ID.fullmatch(child.name):
                        raise ManagementError('INVALID_GATEWAY_UPLOAD')
                    try: meta = self._upload_meta(child.name)
                    except ManagementError: self._upload_clear(child.name); continue
                    if now - float(meta.get('created_at', 0)) > UPLOAD_TTL: self._upload_clear(child.name)
                    else: active += 1
                if active >= MAX_UPLOADS: raise ManagementError('GATEWAY_UPLOAD_BUSY')
                if shutil.disk_usage(uploads).free < size * 2 + 256 * 1024 * 1024: raise ManagementError('GATEWAY_DISK_FULL')
                directory.mkdir(mode=0o700)
                try:
                    atomic_write(self.layout, BASE + 'uploads/' + identifier + '/archive.tar.gz', b'')
                    write_json(self.layout, BASE + 'uploads/' + identifier + '/metadata.json',
                               {'id': identifier, 'sha256': sha, 'size': size, 'created_at': now, 'ready': False})
                except Exception:
                    self._upload_clear(identifier)
                    raise
                return {'id': identifier, 'received': 0, 'chunk_bytes': UPLOAD_CHUNK_BYTES}
        if operation == 'chunk':
            if set(body) != {'operation', 'id', 'offset', 'data'}: raise ManagementError('INVALID_GATEWAY_UPLOAD')
            identifier, offset, encoded = body.get('id'), body.get('offset'), body.get('data')
            max_encoded = 4 * ((UPLOAD_CHUNK_BYTES + 2) // 3)
            if type(offset) is not int or offset < 0 or not isinstance(encoded, str) or not 0 < len(encoded) <= max_encoded:
                raise ManagementError('INVALID_GATEWAY_UPLOAD')
            try: raw = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error): raise ManagementError('INVALID_GATEWAY_UPLOAD') from None
            if not 0 < len(raw) <= UPLOAD_CHUNK_BYTES: raise ManagementError('INVALID_GATEWAY_UPLOAD')
            with lifecycle_lock(self.layout):
                meta = self._upload_meta(identifier)
                if meta.get('ready') or offset + len(raw) > meta['size']: raise ManagementError('INVALID_GATEWAY_UPLOAD')
                asset = self._upload_asset(identifier); received = asset.stat().st_size
                with asset.open('r+b') as stream:
                    if offset < received:
                        stream.seek(offset)
                        if offset + len(raw) > received or stream.read(len(raw)) != raw: raise ManagementError('GATEWAY_UPLOAD_OFFSET')
                    elif offset == received:
                        stream.seek(offset); stream.write(raw); stream.flush(); os.fsync(stream.fileno())
                        received += len(raw)
                    else: raise ManagementError('GATEWAY_UPLOAD_OFFSET')
                return {'id': identifier, 'received': received}
        if operation == 'cancel':
            if set(body) != {'operation', 'id'}: raise ManagementError('INVALID_GATEWAY_UPLOAD')
            identifier = body.get('id'); self._upload_dir(identifier)
            with lifecycle_lock(self.layout): self._upload_clear(identifier)
            return {'status': 'cancelled', 'id': identifier}
        if operation == 'commit':
            if set(body) != {'operation', 'id'}: raise ManagementError('INVALID_GATEWAY_UPLOAD')
            identifier = body.get('id'); self._upload_dir(identifier)
            request = {'action': 'update-local', 'id': identifier}
            with lifecycle_lock(self.layout):
                old = self.read(identifier + '.json')
                if old:
                    if old['request'] != request: raise ManagementError('JOB_ID_REUSED')
                    return self.public_job(self.job(identifier))
                latest = self.read('latest.json')
                if latest and self.job(latest['id'])['status'] in ACTIVE: raise ManagementError('MANAGEMENT_BUSY')
                with operation_lock(self.layout): require_idle(self.layout)
                meta = self._upload_meta(identifier); asset = self._upload_asset(identifier)
                if meta.get('ready'): raise ManagementError('INVALID_GATEWAY_UPLOAD')
                if asset.stat().st_size != meta['size']: raise ManagementError('GATEWAY_UPLOAD_INCOMPLETE')
                with asset.open('rb') as stream:
                    actual_sha = hashlib.file_digest(stream, 'sha256').hexdigest()
                if actual_sha != meta['sha256']:
                    self._upload_clear(identifier)
                    raise ManagementError('GATEWAY_RELEASE_INVALID')
                meta['ready'] = True
                write_json(self.layout, BASE + 'uploads/' + identifier + '/metadata.json', meta)
                installed = self.installed()
                job = {'id': identifier, 'kind': 'gateway_update_local', 'action': 'update-local', 'request': request,
                       'status': 'queued', 'stage': 'queued', 'created_at': time.time(),
                       'local_upload': {'id': identifier, 'sha256': meta['sha256'], 'size': meta['size'],
                                        'base_commit': installed['build_commit']}}
                self.save(job); write_json(self.layout, BASE + 'latest.json', {'id': identifier})
                try: self.start(identifier)
                except Exception:
                    self._upload_clear(identifier)
                    job.update(status='failed', stage='complete', error='GATEWAY_UPDATE_START_FAILED', finished_at=time.time())
                    self.save(job)
                self._prune_jobs(identifier)
                return self.public_job(job)
        raise ManagementError('INVALID_GATEWAY_UPLOAD')

    def submit(self, action, body):
        keys = {'id'} if action == 'check' else {'id', 'candidate'}
        if (action not in {'check', 'update'} or not isinstance(body, dict) or set(body) != keys
                or not isinstance(body.get('id'), str) or not ID.fullmatch(body['id'])
                or (action == 'update' and not re.fullmatch(r'[0-9a-f]{64}', str(body['candidate'])))):
            raise ManagementError('INVALID_GATEWAY_UPDATE_REQUEST')
        identifier = body['id']
        with lifecycle_lock(self.layout):
            old = self.read(identifier + '.json')
            request = {'action': action, **body}
            if old:
                if old['request'] != request: raise ManagementError('JOB_ID_REUSED')
                return self.public_job(self.job(identifier))
            latest = self.read('latest.json')
            if latest and self.job(latest['id'])['status'] in ACTIVE: raise ManagementError('MANAGEMENT_BUSY')
            candidate = self.read('candidate.json') if action == 'update' else None
            if action == 'update' and (not self.eligible(candidate) or candidate['token'] != body['candidate']):
                raise ManagementError('GATEWAY_UPDATE_CHECK_REQUIRED')
            # Checks never install. Updates reserve a pinned identity, never re-read /latest.
            with operation_lock(self.layout): require_idle(self.layout)
            job = {'id': identifier, 'kind': 'gateway_' + action, 'action': action, 'request': request,
                   'status': 'queued', 'stage': 'queued', 'created_at': time.time(), 'candidate': candidate}
            self.save(job); write_json(self.layout, BASE + 'latest.json', {'id': identifier})
            if action == 'check': write_json(self.layout, BASE + 'candidate.json', None)
            try: self.start(identifier)
            except Exception:
                job.update(status='failed', stage='complete', error='GATEWAY_UPDATE_START_FAILED', finished_at=time.time())
                self.save(job)
            # Bound metadata; retain the current job and recent terminal jobs for refresh recovery.
            paths = sorted(self.layout.path(BASE).glob('*.json'), key=lambda p: p.stat().st_mtime, reverse=True)
            for path in paths[100:]:
                if ID.fullmatch(path.stem) and path.stem != identifier: path.unlink(missing_ok=True)
            return self.public_job(job)

    def install_package(self, package, archive, candidate):
        # Incoming installer understands its own package layout and owns the deployment lock.
        # This worker is a separate systemd unit and survives the settings/core restart.
        script = '''import sys,json
sys.path.insert(0, sys.argv[1])
from manage_common import Layout,operation_lock,read_bytes,ManagementError
from manage_deploy import Deployer
layout=Layout(sys.argv[5])
with operation_lock(layout):
    if json.loads(read_bytes(layout,'usr/local/lib/lovestgw/build.json',b'{}')).get('build_commit') != sys.argv[4]:
        raise ManagementError('GATEWAY_UPDATE_CHECK_REQUIRED')
    Deployer(layout).deploy(sys.argv[2],sys.argv[3],startup='preserve')
'''
        sha256 = candidate['sha256'] if 'sha256' in candidate else identity(candidate['manifest'])[3]['sha256']
        result = subprocess.run([sys.executable, '-B', '-X', 'utf8', '-c', script, str(package / 'lib'),
                                 str(archive), sha256, candidate['base_commit'], str(self.layout.root)], stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode:
            journal = json.loads(read_bytes(self.layout, JOURNAL, b'{}'))
            code = {'rolled_back': 'DEPLOY_FAILED_ROLLED_BACK', 'conflict': 'EXTERNAL_CONFIG_CONFLICT',
                    'rollback_unconfirmed': 'ROLLBACK_UNCONFIRMED'}.get(journal.get('phase'), 'GATEWAY_INSTALL_FAILED')
            raise ManagementError(code)

    def run(self, identifier):
        with lifecycle_lock(self.layout):
            job = self.job(identifier)
            if job['status'] != 'queued': return
            job.update(status='running', stage='checking' if job['action'] == 'check' else 'verifying' if job['action'] == 'update-local' else 'downloading',
                       started_at=time.time(), execution=execution(self.unit(identifier)))
            self.save(job)
        try:
            with tempfile.TemporaryDirectory(prefix='lovestgateway-update-') as temporary:
                stage = Path(temporary)
                if job['action'] == 'check':
                    try:
                        manifest = json.loads(self.fetch(RELEASES + '/latest/download/release-manifest.json', stage / 'release.json', 1024*1024))
                        target, commit, _, _ = identity(manifest)
                        if not re.fullmatch(r'\d+\.\d+\.\d+', target): raise ValueError()
                    except (OSError, ValueError, TypeError, KeyError):
                        raise ManagementError('GATEWAY_RELEASE_CHECK_FAILED') from None
                    candidate = {'version': target, 'commit': commit, 'manifest': manifest,
                                 'base_commit': self.installed()['build_commit'], 'checked_at': time.time(),
                                 'expires_at': time.time() + TTL, 'release_url': RELEASES + '/tag/v' + target}
                    candidate['token'] = hashlib.sha256(json.dumps(candidate, sort_keys=True).encode()).hexdigest()
                    write_json(self.layout, BASE + 'candidate.json', candidate)
                    job['outcome'] = 'update_available' if self.eligible(candidate) else 'checked'
                elif job['action'] == 'update-local':
                    upload = job.get('local_upload') or {}
                    upload_id, sha256 = upload.get('id'), upload.get('sha256')
                    if not isinstance(upload_id, str) or not ID.fullmatch(upload_id) or not isinstance(sha256, str) or not SHA256.fullmatch(sha256):
                        raise ManagementError('INVALID_GATEWAY_UPLOAD')
                    try:
                        installed = self.installed()
                        if (installed['architecture'] != 'amd64'
                                or not re.fullmatch(r'[0-9a-f]{40}', installed['build_commit'] or '')
                                or installed['build_commit'] != upload.get('base_commit')):
                            raise ManagementError('GATEWAY_UPDATE_CHECK_REQUIRED')
                        staged = self._upload_asset(upload_id)
                        archive = stage / 'lovestgateway-local.tar.gz'
                        shutil.copyfile(staged, archive)
                        try:
                            with verify_package(archive, sha256) as package:
                                target = package.build.get('version')
                                commit = package.build.get('build_commit')
                                current_ver, target_ver = version(installed['version']), version(target)
                                if not current_ver or not target_ver or not re.fullmatch(r'[0-9a-f]{40}', commit or ''):
                                    raise ManagementError('GATEWAY_RELEASE_INVALID')
                                if target_ver < current_ver:
                                    raise ManagementError('GATEWAY_UPDATE_VERSION_INVALID')
                                job['stage'] = 'installing'; self.save(job)
                                self.install(package.path, archive, {'version': target, 'commit': commit,
                                                                     'sha256': sha256, 'base_commit': upload['base_commit']})
                        except ManagementError as err:
                            if str(err) in {'GATEWAY_UPDATE_VERSION_INVALID', 'DEPLOY_FAILED_ROLLED_BACK',
                                            'EXTERNAL_CONFIG_CONFLICT', 'ROLLBACK_UNCONFIRMED',
                                            'GATEWAY_INSTALL_FAILED', 'GATEWAY_UPDATE_CHECK_REQUIRED'}:
                                raise
                            raise ManagementError('GATEWAY_RELEASE_INVALID') from None
                        if self.installed()['build_commit'] != commit or self.installed()['version'] != target:
                            raise ManagementError('GATEWAY_INSTALLED_VERSION_MISMATCH')
                        journal = json.loads(read_bytes(self.layout, JOURNAL, b'{}'))
                        if journal.get('phase') != 'complete': raise ManagementError('RECOVERY_REQUIRED')
                        if journal.get('backup'): job['backup'] = journal['backup']
                        job['outcome'] = 'upgraded'
                    finally:
                        with lifecycle_lock(self.layout): self._upload_clear(upload_id)
                else:
                    candidate = job['candidate']
                    if not self.eligible(candidate): raise ManagementError('GATEWAY_UPDATE_CHECK_REQUIRED')
                    target, commit, name, asset = identity(candidate['manifest'])
                    try: raw = self.fetch(RELEASES + '/download/v' + target + '/' + name, stage / name, asset['bytes'])
                    except (OSError, ValueError): raise ManagementError('GATEWAY_DOWNLOAD_FAILED') from None
                    job['stage'] = 'verifying'; self.save(job)
                    try: unpack(raw, stage / 'package', candidate['manifest'])
                    except Exception: raise ManagementError('GATEWAY_RELEASE_INVALID') from None
                    if not self.eligible(candidate): raise ManagementError('GATEWAY_UPDATE_CHECK_REQUIRED')
                    job['stage'] = 'installing'; self.save(job)
                    self.install(stage / 'package', stage / name, candidate)
                    if self.installed()['build_commit'] != commit or self.installed()['version'] != target:
                        raise ManagementError('GATEWAY_INSTALLED_VERSION_MISMATCH')
                    journal = json.loads(read_bytes(self.layout, JOURNAL, b'{}'))
                    if journal.get('phase') != 'complete': raise ManagementError('RECOVERY_REQUIRED')
                    if journal.get('backup'): job['backup'] = journal['backup']
                    job['outcome'] = 'upgraded'
                job.update(status='succeeded', stage='complete')
        except Exception as error:
            code = str(error) if isinstance(error, ManagementError) and re.fullmatch(r'[A-Z_]{3,64}', str(error)) else 'GATEWAY_UPDATE_FAILED'
            job.update(status='failed', stage='complete', error=code)
        finally:
            job['finished_at'] = time.time()
            with lifecycle_lock(self.layout): self.save(job)


if __name__ == '__main__':
    if len(sys.argv) != 2 or not ID.fullmatch(sys.argv[1]): raise SystemExit(2)
    GatewayUpdate().run(sys.argv[1])
