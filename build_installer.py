"""Compile a Windows installer with the locked Python dependencies bundled."""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from package_windows import ROOT, SUPPORT, package


def bundle_dependencies(payload, staging, index_url):
    runtime = payload / 'runtime'
    python = [str(runtime / 'python.exe'), '-I', '-X', 'utf8']
    dependencies = staging / 'dependencies'
    subprocess.run([
        *python, '-m', 'pip', '--isolated', 'install', '--disable-pip-version-check',
        '--target', str(dependencies), '--no-compile', '--no-deps', '--only-binary=:all:',
        '--no-binary=proxy-tools', '--require-hashes', '--index-url', index_url,
        '--progress-bar', 'off', '-r', str(payload / 'requirements.txt'),
    ], check=True)
    site_packages = runtime / 'Lib' / 'site-packages'
    for entry in dependencies.iterdir():
        if entry.name != 'bin':  # pip's generated entry points refer to the build machine.
            entry.rename(site_packages / entry.name)
    subprocess.run([*python, '-m', 'pip', '--isolated', 'check'], check=True)
    subprocess.run([
        *python, '-c', 'import webview, pymupdf, onnxruntime; from pdf2zh_next.config.model import SettingsModel',
    ], check=True)
    (runtime / 'bundled-dependencies.ready').write_text('PaperAgent bundled dependencies\n', encoding='ascii')


def build(compiler, chinese_messages, webview_bootstrapper, output, python_tar, index_url, *, update_only=False, offline_assets=None):
    with TemporaryDirectory(prefix='paperagent-setup-') as directory:
        staging = Path(directory)
        payload_zip = staging / 'public.zip'
        package(payload_zip, python_tar)
        with ZipFile(payload_zip) as archive:
            members = [name for name in archive.namelist() if not update_only or not name.startswith('PaperAgent/runtime/')]
            archive.extractall(staging, members)
        payload = staging / 'PaperAgent'
        version = json.loads((payload / 'desktop' / 'release.json').read_text(encoding='utf-8'))['version']
        if not re.fullmatch(r'\d+\.\d+\.\d+', version):
            raise ValueError('Release version must be major.minor.patch.')
        (payload / 'installer.version').write_text(f'Paperpilot {version}\n', encoding='ascii')
        if update_only:
            expected = hashlib.sha256((payload / 'requirements.txt').read_bytes()).hexdigest()
            mode = ['/DUpdateOnly=1', f'/DRequirementsHash={expected}']
        else:
            bundle_dependencies(payload, staging, index_url)
            mode = [f'/DWebViewBootstrapper={webview_bootstrapper}']
            if offline_assets:
                mode.append(f'/DOfflineAssets={offline_assets.resolve(strict=True)}')
        subprocess.run([
            str(compiler), '/Qp', f'/O{staging}', f'/DPayload={payload}', f'/DAppVersion={version}',
            f'/DChineseMessages={chinese_messages}', *mode,
            str(SUPPORT / 'PaperAgent.iss'),
        ], check=True)
        output.parent.mkdir(parents=True, exist_ok=True)
        assembly = 'Update' if update_only else 'Setup'
        shutil.copyfile(staging / f'Paperpilot-{assembly}-Windows-x64.exe', output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--compiler', required=True, type=Path)
    parser.add_argument('--chinese-messages', required=True, type=Path)
    parser.add_argument('--webview-bootstrapper', type=Path)
    parser.add_argument('--update-only', action='store_true', help='Build an update that reuses the installed runtime.')
    parser.add_argument('--offline-assets', type=Path, help='Verified babeldoc and eng.traineddata directory')
    parser.add_argument('--python-archive', type=Path)
    parser.add_argument('--index-url', default='https://pypi.org/simple', help='PyPI-compatible index used while building')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--local-only', action='store_true', help='Build without publishing')
    parser.add_argument('--include-setup', type=Path, help='Publish full installer with the update')
    args = parser.parse_args()
    if not args.update_only and not args.webview_bootstrapper:
        parser.error('--webview-bootstrapper is required for a full installer')
    output = args.output or ROOT.parent / 'dist' / f"Paperpilot-{'Update' if args.update_only else 'Setup'}-Windows-x64.exe"
    build(args.compiler.resolve(strict=True), args.chinese_messages.resolve(strict=True),
          args.webview_bootstrapper.resolve(strict=True) if args.webview_bootstrapper else None,
          output, args.python_archive, args.index_url, update_only=args.update_only, offline_assets=args.offline_assets)
    print(output.resolve())
    # Only the owner's checkout has this opt-in marker inside its private git directory.
    if args.update_only and not args.local_only and (ROOT/'.git/paperpilot-auto-publish').is_file():
        from publish_release import publish
        from updater import fingerprint
        with TemporaryDirectory() as temp:
            requirements = Path(temp)/'requirements.txt'
            subprocess.run(['uv', 'export', '--project', str(SUPPORT), '--locked', '--no-dev',
                            '--no-emit-project', '--no-header', '--format', 'requirements.txt',
                            '--output-file', str(requirements)], check=True, stdout=subprocess.DEVNULL)
            publish(output.resolve(), fingerprint(requirements), args.include_setup)
