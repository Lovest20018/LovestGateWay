#!/usr/bin/env python3
"""Run owner-requested official core maintenance in an independent service."""
from pathlib import Path
import argparse
import json
import time
from mihomo_update import Updater, STATE, error_details
from manage_common import Layout, ManagementError, operation_lock, require_idle
from manage_operations import begin_mihomo, finish_mihomo, record


def scheduled_step(callback):
    # Retry only lock contention, never a failed download or installation.
    for delay in (1, 2, 4, None):
        try:
            return callback()
        except ManagementError as error:
            if str(error) != 'MANAGEMENT_BUSY' or delay is None:
                raise
            time.sleep(delay)


def update_if_enabled(layout, updater):
    # A settings save can disable automatic updates while we wait for the lock.
    # Updater.update reenters the same lock and verifies the release again.
    with operation_lock(layout):
        require_idle(layout)
        config = json.loads(Path('/etc/lovestgw/maintenance.json').read_bytes())
        if config.get('auto_update', True) and updater.status().get('update_available'):
            updater.update()


def skip_scheduled(layout, operation):
    details = dict(status='skipped', error='MANAGEMENT_BUSY',
                   message='其他管理任务正在执行，本次自动维护已跳过，下次按计划运行。')
    if operation is None:
        # A different invocation owns operation.json. Append only to history.
        now = time.time()
        record(layout, 'mihomo', dict(details, id='scheduled_' + str(time.time_ns()),
                                      kind='scheduled', created_at=now, finished_at=now))
    else:
        finish_mihomo(layout, STATE, operation, **details)
    print(json.dumps(details, ensure_ascii=False))


def main(layout=None):
    layout = layout or Layout()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('scheduled', 'check', 'update', 'rollback', 'install-local'))
    args = parser.parse_args()
    updater = Updater()
    if args.action == 'scheduled':
        try:
            operation = scheduled_step(lambda: begin_mihomo(layout, STATE, 'scheduled'))
        except ManagementError as error:
            if str(error) != 'MANAGEMENT_BUSY':
                raise
            return skip_scheduled(layout, None)
    else:
        operation = begin_mihomo(layout, STATE, args.action)
    upload_id = None
    try:
        if args.action == 'check':
            updater.check()
        elif args.action == 'rollback':
            updater.rollback()
        elif args.action == 'update':
            updater.update()
        elif args.action == 'install-local':
            from mihomo_upload import UploadStore
            store = UploadStore()
            metadata, archive = store.pending()
            upload_id = metadata['id']
            updater.install_local(archive, metadata['sha256'], metadata['version'])
        else:
            try:
                scheduled_step(updater.check)
                scheduled_step(lambda: update_if_enabled(layout, updater))
            except ManagementError as error:
                if str(error) != 'MANAGEMENT_BUSY':
                    raise
                return skip_scheduled(layout, operation)
        finish_mihomo(layout, STATE, operation, status='complete')
    except Exception as error:
        details = error_details(error)
        finish_mihomo(layout, STATE, operation, status='failed', **details)
        print(json.dumps(details, ensure_ascii=False))
        raise SystemExit(1)
    finally:
        if upload_id:
            try: store.cancel(upload_id)
            except Exception: pass  # A concurrent management operation can defer staging cleanup.


if __name__ == '__main__':
    main()
