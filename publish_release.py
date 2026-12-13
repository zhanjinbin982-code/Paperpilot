"""Publish versioned builds from the maintainer's opted-in Windows checkout."""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from credentials import _dpapi
from package_windows import APP_FILES, MATH_FONTS, PUBLIC_FILES, ROOT
from reading_library import release_number
from updater import PATCH, RELEASES, fingerprint, verified_manifest

REPO = 'zhanjinbin982-code/Paperpilot'
SETUP = 'Paperpilot-Setup-Windows-x64.exe'
PUBLISHER = Path(os.environ.get('LOCALAPPDATA', '.')) / 'PaperpilotPublisher'


def run(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True, encoding='utf8').strip()


def git(*args):
    return run('git', *args)


def signed_manifest(version, patch, requirements):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    secret = _dpapi((PUBLISHER / 'release.dpapi').read_bytes(), protect=False)
    signer = Ed25519PrivateKey.from_private_bytes(secret)
    data = dict(version=version, size=patch.stat().st_size, sha256=fingerprint(patch),
                requirements=requirements)
    data['signature'] = signer.sign(json.dumps(data, sort_keys=True).encode()).hex()
    raw = json.dumps(data, indent=2).encode()
    verified_manifest(raw)
    return raw


def publish(patch, requirements, setup=None):
    cli = shutil.which('gh') or (PUBLISHER / 'gh.exe').as_posix()

    def gh(*args):
        return run(cli, *args)

    if git('remote', 'get-url', 'origin') != f'https://github.com/{REPO}.git' or git('branch','--show-current') != 'main':
        raise RuntimeError('Publish from the Paperpilot main checkout.')
    if gh('api', 'user', '--jq', '.login') != REPO.split('/')[0]:
        raise RuntimeError('Check GitHub CLI account.')
    release = json.loads((ROOT/'desktop/release.json').read_text(encoding='utf8'))
    version = release['version']
    tag = 'v' + version
    latest = json.loads(gh('api', f'repos/{REPO}/releases/latest'))
    if release_number(version) <= release_number(latest['tag_name'].removeprefix('v')):
        raise RuntimeError('Increase desktop/release.json before publishing.')
    if patch.name != PATCH or not patch.is_file():
        raise ValueError('Expected ' + PATCH)
    folder = patch.parent
    metadata = folder/'update.json'
    metadata.write_bytes(signed_manifest(version, patch, requirements))
    assets = [patch, metadata]
    if setup:
        if setup.name != SETUP or not setup.is_file():
            raise ValueError('Expected ' + SETUP)
        assets.append(setup)
    else:
        previous = json.loads(gh('release','download', latest['tag_name'], '--pattern','update.json','--output','-'))
        if previous['requirements'] != requirements:
            raise RuntimeError('Runtime changed. Include a matching full installer.')
    sums = folder/'SHA256SUMS.txt'
    sums.write_text(''.join(f'{fingerprint(p)}  {p.name}\n' for p in assets), encoding='ascii')
    assets.append(sums)
    allowed = set(APP_FILES) | set(MATH_FONTS) | {'distribution/'+f for f in PUBLIC_FILES}
    allowed.update(['distribution/PaperAgent.iss','distribution/pyproject.toml','distribution/uv.lock',
                    'README.md','package_windows.py','build_installer.py','publish_release.py'])
    if git('diff','--cached','--name-only'):
        raise RuntimeError('Review existing staged changes before releasing.')
    paths = sorted(allowed)
    for name in paths:
        content = (ROOT/name).read_bytes()
        if re.search(rb'sk-[a-zA-Z0-9_.-]{20,}|gh[pousr]_[a-zA-Z0-9]{24,}|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----', content):
            raise ValueError('Review possible credential in ' + name)
    git('add','--',*paths)
    if git('diff','--cached','--name-only'):
        git('commit','-m',f"Release Paperpilot {version}")
    head = git('rev-parse','HEAD')
    git('-c','credential.helper=', '-c',f'credential.helper=!"{Path(cli).as_posix()}" auth git-credential',
        'push','origin','main')
    notes = '\n'.join('- ' + line for line in release['changes'])
    notes += '\n\n[首次安装与升级说明](https://github.com/' + REPO + '#安装)'
    records = json.loads(gh('api',f'repos/{REPO}/releases'))
    draft = next((item for item in records if item['tag_name'] == tag), None)
    if not draft:
        gh('release','create',tag,'--target',head,'--draft','--title',f'Paperpilot {version}','--notes',notes)
    elif not draft['draft'] or draft['target_commitish'] != head:
        raise RuntimeError('Release version already in use.')
    gh('release','upload',tag,'--clobber',*(str(p.resolve()) for p in assets))
    release_id = gh('release','view',tag,'--json','databaseId','--jq','.databaseId')
    remote = json.loads(gh('api',f'repos/{REPO}/releases/{release_id}/assets'))
    checks = {a['name']:a['digest'] for a in remote if a['state']=='uploaded'}
    if checks != {p.name:'sha256:'+fingerprint(p) for p in assets}:
        raise RuntimeError('Release checksum mismatch.')
    gh('release','edit',tag,'--draft=false','--latest')
    print(f'{RELEASES}/tag/{tag}')

