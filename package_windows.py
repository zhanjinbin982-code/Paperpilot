"""Build the Windows distribution from an explicit public file list."""

import argparse
import hashlib
import shutil
import subprocess
import tarfile
import urllib.request
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
SUPPORT = ROOT / 'distribution'
PYTHON_BUILD = '20260310'
PYTHON_ARCHIVE = f'cpython-3.12.13%2B{PYTHON_BUILD}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz'
PYTHON_URL = f'https://github.com/astral-sh/python-build-standalone/releases/download/{PYTHON_BUILD}/{PYTHON_ARCHIVE}'
PYTHON_SHA256 = 'a814e8406b698ad491e1073717d644479e86abf34a3d5897b4d581381b4b8164'
APP_FILES = ('updater.py', 'workspace_tools.py', 'desktop/workspace.js', 'desktop/workspace.css', 'agent.py', 'assistant_tools.py', 'companion_weather.py', 'credentials.py', 'desktop_app.py', 'paper_tools.py', 'pdf_tools.py', 'providers.py',
             'reading_library.py', 'translation_jobs.py', 'windows_shortcut.py', 'desktop/index.html', 'desktop/app.css',
             'desktop/studio.css', 'desktop/studio_motion.js', 'desktop/app.js', 'desktop/reading.js', 'desktop/catalog.js', 'desktop/reader_layout.js',
             'desktop/answer_markdown.js', 'desktop/answer_chat.js', 'desktop/reading_companion.js',
             'desktop/pdf_viewer.js', 'desktop/annotations.js', 'desktop/paperpilot.ico', 'desktop/app-icon.png', 'desktop/corgi.png',
             'desktop/release.json',
             'desktop/guide/practice.pdf', 'desktop/vendor/markdown-it/markdown-it.min.js',
             'desktop/vendor/markdown-it/LICENSE', 'desktop/vendor/katex/katex.min.js', 'desktop/vendor/katex/katex.min.css',
             'desktop/vendor/katex/LICENSE', 'desktop/vendor/app-craft-pro/windows-glass.css',
             'desktop/vendor/app-craft-pro/LICENSE', 'desktop/vendor/paperpilot-sans/paperpilot-sans.woff2',
             'desktop/vendor/paperpilot-sans/OFL.txt')
MATH_FONTS = tuple(path.relative_to(ROOT).as_posix()
                   for path in sorted((ROOT / 'desktop/vendor/katex/fonts').glob('KaTeX_*.woff2')))
PUBLIC_FILES = ('start.cmd', 'README.md', 'glossary.csv', 'prompt.txt')


def download(url, destination):
    with urllib.request.urlopen(url, timeout=45) as response, destination.open('wb') as file:
        shutil.copyfileobj(response, file)


def verify(path, sha256):
    with path.open('rb') as file:
        if hashlib.file_digest(file, 'sha256').hexdigest() != sha256:
            raise ValueError(f'{path.name} does not match its published SHA-256.')


def add_runtime(archive, python_tar):
    with tarfile.open(python_tar, 'r:gz') as upstream:
        for member in upstream:
            if not member.isfile():
                continue
            path = PurePosixPath(member.name)
            if len(path.parts) < 2 or path.parts[0] != 'python' or '..' in path.parts:
                raise ValueError(f'Unexpected path in Python release: {path}')
            name = PurePosixPath('PaperAgent', 'runtime', *path.parts[1:])
            with archive.open(str(name), 'w') as dest, upstream.extractfile(member) as source:
                shutil.copyfileobj(source, dest)


def package(output, python_tar=None):
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='paperagent-package-') as directory:
        staging = Path(directory)
        if python_tar is None:
            python_tar = staging / 'python.tar.gz'
            download(PYTHON_URL, python_tar)
        verify(python_tar, PYTHON_SHA256)
        requirements = staging / 'requirements.txt'
        subprocess.run(['uv', 'export', '--project', str(SUPPORT), '--locked', '--no-dev',
                        '--no-emit-project', '--no-header', '--format', 'requirements.txt',
                        '--output-file', str(requirements)], check=True, stdout=subprocess.DEVNULL)
        temp_output = staging / output.name
        with ZipFile(temp_output, 'w', compression=ZIP_DEFLATED, compresslevel=6) as archive:
            for name in (*APP_FILES, *MATH_FONTS):
                archive.write(ROOT / name, f'PaperAgent/{name}')
            for name in PUBLIC_FILES:
                archive.write(SUPPORT / name, f'PaperAgent/{name}')
            archive.write(ROOT / 'LICENSE', 'PaperAgent/LICENSE')
            archive.write(requirements, 'PaperAgent/requirements.txt')
            add_runtime(archive, python_tar)
        with ZipFile(temp_output) as archive:
            if failed := archive.testzip():
                raise ValueError(f'Cannot read ZIP entry {failed}.')
        shutil.copyfile(temp_output, output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT.parent / 'dist' / 'Paperpilot-Windows-x64.zip')
    parser.add_argument('--python-archive', type=Path)
    args = parser.parse_args()
    package(args.output, args.python_archive)
    print(args.output.resolve())
