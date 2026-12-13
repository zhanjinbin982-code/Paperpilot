"""Build a cache repair installer from the pinned BabelDOC offline manifest."""

import argparse
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from babeldoc.assets.assets import generate_all_assets_file_list, verify_file
from babeldoc.const import CACHE_FOLDER, __version__


def build(compiler, chinese_messages, notices, output):
    if __version__ != '0.7.1':
        raise ValueError(f'Expected the Paperpilot runtime version of BabelDOC, got {__version__}.')
    script = Path(__file__).with_name('distribution') / 'PaperpilotAssets.iss'
    with TemporaryDirectory(prefix='paperpilot-assets-') as directory:
        staging = Path(directory)
        payload = staging / 'payload'
        for category, entries in generate_all_assets_file_list().items():
            category_dir = payload / category
            category_dir.mkdir(parents=True)
            for entry in entries:
                source = CACHE_FOLDER / category / entry['name']
                if not verify_file(source, entry['sha3_256']):
                    raise ValueError(f'Missing or invalid BabelDOC asset: {source}')
                shutil.copyfile(source, category_dir / source.name)
        subprocess.run([
            str(compiler), '/Qp', f'/O{staging}', f'/DAssetPayload={payload}',
            f'/DChineseMessages={chinese_messages}', f'/DAssetNotices={notices}', str(script),
        ], check=True)
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(staging / 'Paperpilot-PDF-Assets-Offline-Windows-x64.exe', output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--compiler', required=True, type=Path)
    parser.add_argument('--chinese-messages', required=True, type=Path)
    parser.add_argument('--notices', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    build(args.compiler.resolve(strict=True), args.chinese_messages.resolve(strict=True),
          args.notices.resolve(strict=True), args.output.resolve())
