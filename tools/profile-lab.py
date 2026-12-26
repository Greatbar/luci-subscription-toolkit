#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-only
"""Check one private provider record, or run the offline synthetic profile demo."""
import argparse
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULES = '/usr/libexec/podkop-tools'
LIMIT = 2097152


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--demo', action='store_true', help='test only generated loopback endpoints')
    mode.add_argument('--file', type=pathlib.Path, help='local subscription or - for stdin, validation only')
    parser.add_argument('--record', help='one-based record or record:outbound from the import report')
    parser.add_argument('--xray', type=pathlib.Path, help='trusted Linux Xray executable for the container')
    parser.add_argument('--sing-box', type=pathlib.Path, help='trusted replacement for the image binary')
    args = parser.parse_args()
    ordinal = re.fullmatch(r'[1-9]\d{0,2}(:[1-9]\d{0,6})?', args.record or '', re.ASCII)
    if (args.demo and args.record is not None) or (not args.demo and not ordinal):
        parser.error('use --demo alone or --file with --record N[:M]')

    cmd = ['docker', '--host=unix:///var/run/docker.sock', 'run', '--pull=never',
           '--rm', '--network=none', '--read-only',
           '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges',
           '--pids-limit=96', '--memory=256m', '--ulimit=core=0:0', '--log-driver=none',
           '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777', '--interactive']

    def mount(path, dest):
        path = path.resolve(strict=True)
        if not path.is_file() or ':' in str(path):
            raise ValueError('invalid mount')
        cmd.extend(['-v', f'{path}:{dest}:ro'])

    for name in ('model.uc', 'policy.uc'):
        mount(ROOT / 'root' / MODULES.lstrip('/') / name, f'{MODULES}/{name}')
    mount(ROOT / 'tests/podkop-tools/profile-lab.uc', '/lab.uc')
    if args.xray:
        mount(args.xray, '/usr/bin/xray')
    if args.sing_box:
        mount(args.sing_box, '/usr/bin/sing-box')

    # No feed, source file name or parsed value in Docker metadata. The
    # in-container timeout also stops a stuck core if the caller disconnects.
    cmd.extend(['--entrypoint=/usr/bin/timeout', 'subscription-toolkit-openwrt:25.12.5',
                '-s', 'KILL', '60', '/usr/bin/ucode', '/lab.uc'])
    data = b''
    if args.demo:
        cmd.append('demo')
    else:
        cmd.extend(['check', *args.record.split(':')])
        if args.file == pathlib.Path('-'):
            data = sys.stdin.buffer.read(LIMIT + 1)
        else:
            if not args.file.is_file():
                raise ValueError('invalid source')
            with args.file.open('rb') as source:
                data = source.read(LIMIT + 1)
        if not 0 < len(data) <= LIMIT:
            raise ValueError('invalid source size')

    result = subprocess.run(cmd, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=75)
    messages = {
        b'demo\n': 'PASS 11 synthetic profiles via loopback, Hysteria 2 also via sing-box. Selector unchanged.',
        b'xray\n': 'PASS Xray configuration only. No connection or Selector change.',
        b'sing-box\n': 'PASS sing-box configuration only. No connection or Selector change.',
    }
    if result.returncode or result.stdout not in messages:
        raise ValueError('validation failed')
    print(messages[result.stdout])


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit('Profile check failed. Verify the local image, trusted binaries, record and options.')
