"""Run the PDF translation worker and capture its public job events."""

import csv
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread

from agent import OUTPUT, PROGRESS_PREFIX, ROOT, audit_dual, stage_label
from paper_tools import document_pages
from pdf_tools import selected_pages
from providers import check_ollama_model


STARTUP_LIMITS = {
    'Preflight': (120, '可先另存 PDF；如果开启了 OCR，也可以关闭后重试。'),
    'AssetWarmup': (300, '请检查网络连接，再重试下载版面模型和字体。'),
    'EngineStarting': (120, '请重启 Paperpilot 后重试。'),
}


class TranslationJobs:
    @property
    def output_directory(self):
        return OUTPUT

    def run_batch(self, files, profile, options, glossary, prompt):
        finished = failed = 0
        try:
            if profile.provider == 'ollama':
                check_ollama_model(profile)
            last_error = ''
            for index, source in enumerate(files, 1):
                if self.cancelled.is_set():
                    break
                self.emit('job_start', f'{index}/{len(files)} · {source.name}')
                status = self.run_document(source.resolve(), profile, options, glossary, prompt, auto_compare=len(files) == 1)
                transient = ('ReadTimeout', 'ConnectTimeout', '连接超时', '连接已中断', 'HTTP 502', 'HTTP 503', 'HTTP 504')
                if status == '失败' and any(reason in self.document_error for reason in transient):
                    self.emit('progress', {'stage':'网络连接中断，稍后自动重试一次', 'percent':0})
                    if self.cancelled.wait(4):
                        break
                    status = self.run_document(source.resolve(), profile, {**options, 'ignore_cache':False},
                                               glossary, prompt, auto_compare=len(files) == 1)
                if status != '已完成':
                    self.emit('refresh', {'source':str(source.resolve()),'status':status,'whole':not options.get('pages'),
                                          'error':self.document_error,'mono':False})
                finished += status == '已完成'
                failed += status == '失败'
                if status == '失败' and len(files) == 1:
                    last_error = self.document_error
            status = '已取消' if self.cancelled.is_set() else '批次结束'
            self.emit('batch_done', (status, last_error or f'成功 {finished} 份 · 失败 {failed} 份 · 共 {len(files)} 份'))
        except Exception as exc:
            self.emit('log', f'\n{exc}\n')
            self.emit('batch_done', ('翻译未启动', str(exc)))

    def run_document(self, source, profile, options, glossary, prompt, *, auto_compare=False):
        now = datetime.now()
        out = self.output_directory / (now.strftime('%Y%m%d-%H%M%S-%f') + '_' + source.stem[:60].replace(',', '_'))
        out.mkdir()
        meta = dict(source=str(source), **profile.public(), **options, started=now.isoformat(timespec='seconds'), status='运行中')
        executable = Path(sys.executable)
        if executable.name.lower() == 'pythonw.exe':
            executable = executable.with_name('python.exe')
        command = [str(executable), '-u', str(ROOT / 'agent.py'), '--paperagent-worker']

        def save():
            tmp = out / 'job.tmp'
            tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')
            tmp.replace(out / 'job.json')

        def redact(text):
            return text.replace(profile.key, '[API Key 已隐藏]') if profile.key else text

        save()
        start = time.monotonic()
        self.document_error = ''
        try:
            if options.get('pages'):
                page_count = document_pages(source)
                if len(selected_pages(options['pages'], page_count)) == page_count:
                    options = {**options, 'pages': None}
                    meta['pages'] = None
            with (out / 'glossary.csv').open('w', encoding='utf-8', newline='') as file:
                writer = csv.writer(file)
                writer.writerow(['source', 'target', 'tgt_lng'])
                writer.writerows((a, b, 'zh-CN') for a, b in glossary)
            (out / 'prompt.txt').write_text(prompt, encoding='utf-8')
            (out / 'worker_command.json').write_text(json.dumps(command, ensure_ascii=False, indent=2), encoding='utf-8')
            self.emit('log', f'\n{source.name} · {profile.label} / {profile.model}\n')
            workers = options['workers']
            self.emit('log', f'全文翻译 · {workers} 路并发 · 每秒最多发起 {options.get("qps", workers)} 个新请求\n')
            env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUNBUFFERED='1', NO_COLOR='1')
            if profile.provider == 'ollama' or profile.loopback:
                env['NO_PROXY'] = ','.join(filter(None, [env.get('NO_PROXY'), '127.0.0.1', 'localhost', profile.host]))
            data = dict(source=str(source), output=str(out), connection=dict(**profile.public(), key=profile.key), **options)
            # The worker's Windows subprocess can hold the OCR PDF open until it exits.
            with TemporaryDirectory(prefix='paperagent-') as staging, subprocess.Popen(
                                  command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  text=True, encoding='utf-8', errors='replace', cwd=ROOT, env=env,
                                  creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0) as proc:
                self.proc = proc
                data['staging'] = staging
                if self.cancelled.is_set():
                    self.kill_process(proc)
                try:
                    json.dump(data, proc.stdin, ensure_ascii=False)
                    proc.stdin.close()
                except BrokenPipeError:
                    pass
                error = self.read_worker(proc, out / 'run.log', redact)
                code = proc.returncode
            if self.cancelled.is_set():
                meta['status'] = '已取消'
            else:
                dual = next(iter(sorted(out.glob('*.dual.pdf'))), None)
                mono = next(iter(sorted(out.glob('*.mono.pdf'))), None)
                if error:
                    raise RuntimeError(error)
                if code or not dual or not mono:
                    raise RuntimeError(f'译文输出不完整（退出码 {code}），见 {out / "run.log"}')
                meta['status'] = '已完成'
                save()
                self.emit('result_ready', {'id': out.name, 'source': str(source), 'whole': not options.get('pages'),
                                           'autoCompare': auto_compare})
                self.emit('progress', {'percent': 100, 'stage': 'PDF 已输出，正在抽查'})
                try:
                    report, flags = audit_dual(dual, glossary)
                    (out / 'audit.md').write_text(report, encoding='utf-8')
                    meta['audit_flags'] = flags
                    self.emit('log', f'\n质量抽查：{flags} 条候选问题。\n')
                except Exception as exc:
                    meta['audit_error'] = str(exc)
                    self.emit('log', f'\n抽查未完成：{exc}\n')
        except Exception as exc:
            meta['status'] = '已取消' if self.cancelled.is_set() else '失败'
            meta['error'] = self.document_error = redact(str(exc))
            self.emit('log', f'\n{meta["error"]}\n')
        finally:
            self.proc = None
            meta['elapsed_seconds'] = round(time.monotonic() - start, 2)
            save()
            if meta['status'] == '已完成':
                self.emit('refresh', {'id': out.name, 'source': str(source), 'status': meta['status'],
                                      'whole': not options.get('pages'), 'mono': True})
        return meta['status']

    def read_worker(self, proc, log_path, redact):
        progress = ({'stage': 'EngineStarting'}, time.monotonic())
        timeout_error = ''
        worker_error = ''
        done = Event()

        def watch():
            nonlocal timeout_error
            while not done.wait(1):
                snapshot = progress
                current, started = snapshot
                limits = STARTUP_LIMITS.get(current['stage'])
                if limits and proc.poll() is None and time.monotonic() - started >= limits[0]:
                    if snapshot is progress and not self.cancelled.is_set():
                        timeout_error = f'{stage_label(current)}超时。{limits[1]}'
                        self.kill_process(proc)
                        return

        watchdog = Thread(target=watch, daemon=True)
        watchdog.start()
        try:
            with log_path.open('w', encoding='utf-8') as log:
                for line in proc.stdout:
                    line = redact(line)
                    if line.startswith(PROGRESS_PREFIX):
                        stage = json.loads(line[len(PROGRESS_PREFIX):])
                        progress = (stage, time.monotonic())
                        self.emit('progress', stage)
                    else:
                        if line.startswith('翻译失败：'):
                            worker_error = line.strip().removeprefix('翻译失败：')
                        self.emit('log', line)
                    log.write(line)
                    log.flush()
            proc.wait()
            if timeout_error:
                with log_path.open('a', encoding='utf-8') as log:
                    log.write(timeout_error + '\n')
        finally:
            done.set()
            watchdog.join()
        return timeout_error or worker_error

    @staticmethod
    def kill_process(proc):
        if proc and proc.poll() is None:
            if os.name == 'nt':
                subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
            else:
                proc.terminate()
