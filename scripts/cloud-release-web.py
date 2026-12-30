"""Restricted SSH commands for the Cloud Web release and its Ada canary."""

import ctypes
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import re
import shlex
import shutil
import sys
import tarfile
import tempfile
import urllib.parse


WEB_ROOT = Path('/var/www/xopc-cloud-web')
RELEASE_ROOT = Path('/var/www/.xopc-cloud-web-releases')
CANARY_FILE = Path('/etc/xopc/cloud-release-canary-workspace')
EDGE_ENV_FILE = Path('/var/www/xopc-platform/.env')
MAX_ARCHIVE_BYTES = 128 * 1024 * 1024


def index_digest(root):
    return hashlib.sha256((root / 'index.html').read_bytes()).hexdigest()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def exchange(live, standby):
    renameat2 = ctypes.CDLL(None, use_errno=True).renameat2
    renameat2.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    renameat2.restype = ctypes.c_int
    at_fdcwd, rename_exchange = -100, 2
    if renameat2(at_fdcwd, os.fsencode(live), at_fdcwd, os.fsencode(standby), rename_exchange):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def release_path(releases, release_id):
    require(re.fullmatch(r'[0-9]+-[0-9]+', release_id), 'Invalid release identifier')
    return releases / release_id


def switch_web(operation, release_id, previous_digest, candidate_digest, live, releases):
    require(all(re.fullmatch(r'[0-9a-f]{64}', digest) for digest in (previous_digest, candidate_digest)),
            'Invalid index digest')
    release = release_path(releases, release_id)
    upload = release / 'upload'
    standby = release / 'standby'
    require(live.is_dir() and not live.is_symlink() and live.stat().st_dev == release.stat().st_dev,
            'Web root must be a real directory on the release filesystem')

    with (releases / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        current_digest = index_digest(live)
        if operation == 'prepare':
            require(current_digest == previous_digest, 'The live Web build changed during release preparation')
            require(index_digest(upload) == candidate_digest, 'Uploaded Web index has the wrong digest')
            require(not standby.exists(), 'A release directory is already staged for this attempt')
            require(not any(path.is_symlink() for root in (live, upload) for path in root.rglob('*')),
                    'Web directories must contain only files and directories')
            try:
                shutil.copytree(live, standby)
                shutil.copytree(upload, standby, dirs_exist_ok=True)
                require(index_digest(standby) == candidate_digest, 'Staged Web index has the wrong digest')
            except Exception:
                shutil.rmtree(standby, ignore_errors=True)
                raise
        elif operation == 'activate':
            require(current_digest == previous_digest and index_digest(standby) == candidate_digest,
                    'The expected current and staged Web builds are missing')
            exchange(live, standby)
        elif operation == 'rollback':
            if current_digest == previous_digest:
                return
            require(current_digest == candidate_digest and index_digest(standby) == previous_digest,
                    'The Web build changed since activation. Inspect production before rollback')
            exchange(live, standby)
        else:
            raise ValueError(f'Unknown operation: {operation}')


def upload_web(release_id):
    release = release_path(RELEASE_ROOT, release_id)
    require(shutil.disk_usage(RELEASE_ROOT).free >= 3 * MAX_ARCHIVE_BYTES,
            'Insufficient space to stage Cloud Web')
    release.mkdir(mode=0o700)
    upload = release / 'upload'
    try:
        upload.mkdir(mode=0o755)
        upload.chmod(0o755)
        with tempfile.TemporaryFile(dir=release) as incoming:
            size = 0
            while chunk := sys.stdin.buffer.read(1024 * 1024):
                size += len(chunk)
                require(size <= MAX_ARCHIVE_BYTES, 'Web archive is too large')
                incoming.write(chunk)
            incoming.seek(0)
            with tarfile.open(fileobj=incoming, mode='r:') as archive:
                unpacked_size = 0
                for count, member in enumerate(archive, start=1):
                    require(member.size >= 0, 'Web archive member has invalid size')
                    unpacked_size += member.size
                    require(count <= 10_000 and unpacked_size <= MAX_ARCHIVE_BYTES and not member.issparse(),
                            'Web archive exceeds extraction limits')
                    path = PurePosixPath(member.name)
                    require(not path.is_absolute() and '..' not in path.parts, 'Invalid Web archive path')
                    target = upload.joinpath(*path.parts)
                    if member.isdir():
                        target.mkdir(mode=0o755, parents=True, exist_ok=True)
                    else:
                        require(member.isfile() and path.parts, 'Invalid Web archive member')
                        target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                        with archive.extractfile(member) as source, target.open('xb') as output:
                            shutil.copyfileobj(source, output)
                        target.chmod(0o644)
        for directory in upload.rglob('*'):
            if directory.is_dir():
                directory.chmod(0o755)
        require((upload / 'index.html').is_file(), 'Web archive is missing index.html')
    except Exception:
        shutil.rmtree(release)
        raise


def snapshot_web():
    require(WEB_ROOT.is_dir() and not WEB_ROOT.is_symlink(), 'Web root must be a real directory')
    with (RELEASE_ROOT / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_SH)
        require(not any(path.is_symlink() for path in WEB_ROOT.rglob('*')), 'Web directory contains a symbolic link')
        with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as archive:
            archive.add(WEB_ROOT, arcname='.')


def edge_request(operation, endpoint=''):
    if operation in ('inspect', 'hibernate', 'upgrade'):
        workspace = CANARY_FILE.read_text().strip()
        require(re.fullmatch(r'[a-zA-Z0-9_-]+', workspace) and endpoint == f'cw_{workspace}:cell',
                'Cell is outside the configured Ada smoke workspace')
        path = f'/cells/{urllib.parse.quote(endpoint, safe="")}/{operation}'
    else:
        path = {'stats': '/stats', 'refresh': '/rollout/refresh'}[operation]
    token = ''
    for line in EDGE_ENV_FILE.read_text().splitlines():
        key, separator, value = line.partition('=')
        if separator and key.strip() == 'CLOUD_CELL_CONTROL_TOKEN':
            token = value.strip()
    if len(token) >= 2 and token[0] == token[-1] and token[0] in ('"', "'"):
        token = token[1:-1]
    require(token, 'Cloud Cell control credential is unavailable on the Edge host')
    method = 'GET' if operation in ('stats', 'inspect') else 'POST'
    connection = http.client.HTTPConnection('127.0.0.1', 3050, timeout=115)
    try:
        connection.request(method, f'/api/cloud/admin{path}', headers={'Authorization': f'Bearer {token}'})
        response = connection.getresponse()
        require(response.status == 200, f'Cloud Edge {operation} returned HTTP {response.status}')
        payload = json.load(response)
    finally:
        connection.close()

    if operation in ('stats', 'refresh'):
        rollout = payload.get('imageRollout')
        result = {'imageRollout': {key: rollout.get(key) for key in ('configuredImage', 'resolvedDigest')} if rollout else None}
        if operation == 'stats':
            result['rolloutPaused'] = {'paused': payload['rolloutPaused']['paused']}
    elif operation == 'inspect':
        sandbox = payload['sandbox']
        result = {'sandbox': {key: sandbox.get(key) for key in (
            'workspaceId', 'lifecycle', 'imageDigest', 'backingNodeId', 'providerVolumeId')}}
    elif operation == 'upgrade':
        result = {'toDigest': payload.get('toDigest')}
    else:
        result = {'ok': True}
    print(json.dumps(result))


def ssh_command():
    args = shlex.split(os.environ.get('SSH_ORIGINAL_COMMAND', ''))
    if args == ['probe']:
        require((WEB_ROOT / 'index.html').is_file(), 'Cloud Web index is unavailable')
        print('xopc-cloud-release-v1')
    elif args == ['snapshot']:
        snapshot_web()
    elif len(args) == 2 and args[0] == 'upload':
        upload_web(args[1])
    elif len(args) == 4 and args[0] in ('prepare', 'activate', 'rollback'):
        switch_web(*args, WEB_ROOT, RELEASE_ROOT)
    elif len(args) == 2 and args[0] == 'cell' and args[1] in ('stats', 'refresh'):
        edge_request(args[1])
    elif len(args) == 3 and args[0] == 'cell' and args[1] in ('inspect', 'hibernate', 'upgrade'):
        edge_request(args[1], args[2])
    else:
        raise RuntimeError('Unsupported Cloud release SSH command')


if __name__ == '__main__':
    if sys.argv[1:] == ['ssh']:
        ssh_command()
    else:
        switch_web(*sys.argv[1:],
                   Path(os.environ.get('XOPC_CLOUD_WEB_ROOT', str(WEB_ROOT))),
                   Path(os.environ.get('XOPC_CLOUD_WEB_RELEASES', str(RELEASE_ROOT))))
