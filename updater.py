"""Signed Paperpilot updates for installations with a compatible runtime."""
import hashlib
import json
import re
import subprocess
import threading
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory

from reading_library import release_number

RELEASES = 'https://github.com/zhanjinbin982-code/Paperpilot/releases'
PATCH = 'Paperpilot-Update-Windows-x64.exe'
PUBLIC_KEY = '629c168447786d41aa73a188d5e8ef6123573025b65260975ab0fa9d3f1a10da'


def fingerprint(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def verified_manifest(raw):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    data = json.loads(raw)
    signature = bytes.fromhex(data.pop('signature'))
    message = json.dumps(data, sort_keys=True).encode()
    Ed25519PublicKey.from_public_bytes(bytes.fromhex(PUBLIC_KEY)).verify(signature, message)
    if not re.fullmatch(r'\d+\.\d+\.\d+', data['version']) or not 0 < data['size'] <= 100_000_000:
        raise ValueError('Invalid update manifest')
    return data


def fetch(url):
    response = urllib.request.urlopen(urllib.request.Request(
        url, headers={'User-Agent': 'Paperpilot-Update', 'Cache-Control': 'no-cache'}), timeout=25)
    if not response.geturl().startswith('https://'):
        response.close()
        raise ValueError('HTTPS required')
    return response


class Updater:
    def __init__(self, root, folder, version):
        self.root = root
        self.folder = folder / 'updates'
        self.version = version
        self.lock = threading.Lock()
        self.pending = None
        self.restart = False
        self.installed = (root / 'installer.version').is_file() and (
            root / 'runtime/bundled-dependencies.ready').is_file()

    def prepare(self):
        if not self.installed:
            return '当前为源码或便携版，请从发行页更新。'
        with self.lock:
            if self.pending:
                return self.pending[0]['version']
            try:
                with fetch(RELEASES + '/latest/download/update.json') as response:
                    data = verified_manifest(response.read(32768))
                version = data['version']
                if release_number(version) <= release_number(self.version):
                    return '当前已是最新版本。'
                if data['requirements'] != fingerprint(self.root / 'requirements.txt'):
                    return f'版本 {version} 需要更新运行环境，请从发行页下载完整安装程序。'
                directory = self.folder / version
                directory.mkdir(parents=True, exist_ok=True)
                path = directory / PATCH
                if not path.is_file() or fingerprint(path) != data['sha256']:
                    with TemporaryDirectory(dir=directory) as tmp:
                        staged = Path(tmp) / PATCH
                        with fetch(f'{RELEASES}/download/v{version}/{PATCH}') as response:
                            with staged.open('wb') as output:
                                while block := response.read(262144):
                                    output.write(block)
                                    if output.tell() > data['size']:
                                        raise ValueError('Unexpected size')
                        if staged.stat().st_size != data['size'] or fingerprint(staged) != data['sha256']:
                            raise ValueError('Unexpected update contents')
                        staged.replace(path)
                self.pending = (data, path)
                return version
            except Exception:
                return '更新下载或校验失败，请检查 GitHub 连接后重试。'

    def launch(self):
        if not self.pending:
            return
        data, path = self.pending
        if fingerprint(path) != data['sha256']:
            raise ValueError('更新文件校验失败。')
        args = [str(path), '/SILENT', '/NORESTART', '/NOCLOSEAPPLICATIONS',
                '/DIR=' + str(self.root)]
        if self.restart:
            args.append('/RESTARTAPP=1')
        subprocess.Popen(args, cwd=str(path.parent))
