"""Paperpilot's Windows desktop shell and narrow bridge to the Python backend."""

import base64
import json
import logging
import os
import queue
import sys
import threading
from hashlib import file_digest, sha256
from pathlib import Path
from uuid import uuid4

from agent import GLOSSARY, OUTPUT, PROMPT, ROOT, stage_label, terms
from assistant_tools import answer_paper, summarize_paper, translate_selection
from companion_weather import current_weather
from credentials import CAN_REMEMBER, credential_path, read_key, remove_key, save_key
from paper_tools import document_pages, export_annotations, index_paper, inspect_paper, open_pdf, page_sizes, render_page, search_paper, selected_text
from pdf_tools import DATA_DIR, examine_pdf, selected_pages
from providers import PRESETS, available_models, chat, check_ollama_model, connection, load_profiles, ollama_models, reasoning_options, save_profiles
from reading_library import ANNOTATION_COLORS, ReadingLibrary, release_number
from translation_jobs import TranslationJobs
from updater import RELEASES, Updater
from windows_shortcut import desktop_directory, save_shortcut


DEFAULT_WEATHER_CITY = '成都'


HELP_LINKS = {
    'bailian-console': 'https://bailian.console.aliyun.com/',
    'bailian-create-key': 'https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key',
    'bailian-key': 'https://help.aliyun.com/zh/model-studio/get-api-key',
    'bailian-quota': 'https://help.aliyun.com/zh/model-studio/new-free-quota',
    'bailian-quota-console': 'https://bailian.console.aliyun.com/cn-beijing/costing-balance/free-quota',
    'bailian-billing': 'https://help.aliyun.com/zh/model-studio/bill-query-and-cost-management',
    'student-voucher': 'https://university.aliyun.com/',
    'rednote': 'https://xhslink.cn/o/ANYVsPybSVM',
    'weather-source': 'https://open-meteo.com/',
    'weather-license': 'https://creativecommons.org/licenses/by/4.0/',
}


class DesktopJobs(TranslationJobs):
    def __init__(self):
        self.events = queue.Queue()
        self.cancelled = threading.Event()
        self.proc = None
        self.thread = None
        self.lock = threading.Lock()

    def emit(self, kind, value):
        if kind == 'log':
            return
        if kind == 'progress':
            value = {**value, 'label': stage_label(value)}
        self.events.put({'kind': kind, 'value': value})

    def start(self, files, profile, options, glossary, prompt):
        with self.lock:
            if self.thread and self.thread.is_alive():
                raise ValueError('已有全文翻译任务。')
            self.cancelled.clear()
            self.thread = threading.Thread(target=self.run_batch, args=(files, profile, options, glossary, prompt), daemon=True)
            self.thread.start()

    def cancel(self):
        self.cancelled.set()
        self.kill_process(self.proc)


class PaperAnswer:
    def __init__(self):
        self.id = uuid4().hex
        self.cancelled = threading.Event()
        self.lock = threading.Lock()
        self.pending = {'text': [], 'reasoning': []}
        self.pages = []
        self.status = 'preparing'
        self.truncated = False
        self.error = ''

    def prepare(self, pages):
        with self.lock:
            self.pages = pages
            self.status = 'waiting'

    def append(self, channel, part):
        with self.lock:
            self.pending[channel].append(part)
            self.status = 'thinking' if channel == 'reasoning' and self.status != 'answering' else 'answering'

    def finish(self, status, *, truncated=False, error=''):
        with self.lock:
            self.status = status
            self.truncated = truncated
            self.error = error

    def read(self):
        with self.lock:
            reply = {channel: ''.join(parts) for channel, parts in self.pending.items()}
            for parts in self.pending.values():
                parts.clear()
            return dict(reply, pages=self.pages, status='cancelled' if self.cancelled.is_set() else self.status,
                        error=self.error, truncated=self.truncated)


from workspace_tools import WorkspaceTools


class DesktopApi(WorkspaceTools):
    def __init__(self):
        self._config = DATA_DIR / 'profiles.json'
        self._credentials = self._config.parent / 'credentials'
        first_run = not self._config.is_file()
        try:
            self._selected, self._profiles = load_profiles(self._config, default_provider='bailian')
        except (ValueError, OSError, AttributeError):
            self._selected = 'bailian'
            self._profiles = {name: {'endpoint': preset.endpoint, 'model': preset.model} for name, preset in PRESETS.items()}
            first_run = True
        self._first_run = first_run
        self._session_keys = {}
        self._jobs = DesktopJobs()
        self._reading = ReadingLibrary(DATA_DIR)
        self._release = json.loads((ROOT / 'desktop' / 'release.json').read_text(encoding='utf-8'))
        self._updater = Updater(ROOT, DATA_DIR, self._release['version'])
        self._papers = {}
        self._indexes = {}
        self._ocr = {}
        self._index_lock = threading.Lock()
        self._render_lock = threading.Lock()
        self._answer_lock = threading.Lock()
        self._answer = None
        self._window = None
        self._reading_fullscreen = False
        OUTPUT.mkdir(exist_ok=True)

    def _candidate(self, values):
        return connection(values['provider'], values['endpoint'], values['model'], resolve_env=False, require_key=False)

    def _connection(self, values, entered=''):
        provisional = self._candidate(values)
        identity = (provisional.provider, provisional.endpoint)
        key = entered.strip() or self._session_keys.get(identity, '') or read_key(self._credentials, provisional)
        return connection(**provisional.public(), key=key)

    def _active(self):
        return self._connection(dict(provider=self._selected, **self._profiles[self._selected]))

    def companion_weather(self):
        settings = self._reading.preferences()
        city = settings.get('weather_city', DEFAULT_WEATHER_CITY)
        if not city or not settings.get('companion', True):
            raise ValueError('可在阅读外观里填写天气城市。')
        return current_weather(city)

    def state(self):
        presets = {name: {'label': item.label, 'hint': item.hint, 'key_env': item.key_env,
                          'models': [model for model in (item.model, *item.models) if model]} for name, item in PRESETS.items()}
        reading = self._reading.preferences()
        release = {**self._release, 'unread': release_number(reading.get('release_seen')) < release_number(self._release['version'])}
        return {'selected': self._selected, 'profiles': self._profiles, 'presets': presets,
                'firstRun': self._first_run, 'remember': CAN_REMEMBER,
                'reading': {'weather_city': DEFAULT_WEATHER_CITY, **reading},
                'showOnboarding': self._first_run and not reading and not self._reading.has_papers(),
                'release': release, 'annotationColors': ANNOTATION_COLORS}

    def acknowledge_release(self):
        self._reading.acknowledge_release(self._release['version'])

    def saved_key(self, values):
        possible = self._candidate(values)
        return CAN_REMEMBER and possible.provider != 'ollama' and credential_path(self._credentials, possible).is_file()

    def test_model(self, values, key=''):
        profile = self._connection(values, key)
        if profile.provider == 'ollama':
            check_ollama_model(profile)
        chat(profile, [{'role': 'user', 'content': 'Reply with OK.'}], max_tokens=32, timeout=45)
        return profile.public()

    def discover_ollama(self, endpoint):
        return ollama_models(connection('ollama', endpoint, PRESETS['ollama'].model))

    def discover_models(self, values, key=''):
        return available_models(self._connection({**values, 'model': 'catalog'}, key))

    def chat_reasoning(self):
        profile = self._candidate(dict(provider=self._selected, **self._profiles[self._selected]))
        return {level: ('开启思考' if settings.get('think') is True else '')
                for level, settings in reasoning_options(profile, discover_ollama=True).items()}

    def save_model(self, values, key='', remember=True):
        profile = self._connection(values, key)
        identity = (profile.provider, profile.endpoint)
        if CAN_REMEMBER and profile.provider != 'ollama':
            if remember and key.strip():
                save_key(self._credentials, profile, key.strip())
            elif not remember:
                remove_key(self._credentials, profile)
        if self.saved_key(profile.public()):
            self._session_keys.pop(identity, None)
        else:
            self._session_keys[identity] = profile.key
        profiles = {**self._profiles, profile.provider: {'endpoint': profile.endpoint, 'model': profile.model}}
        self._config.parent.mkdir(parents=True, exist_ok=True)
        save_profiles(self._config, profile.provider, profiles)
        self._profiles = profiles
        self._selected = profile.provider
        self._first_run = False
        return self.state()

    def clear_key(self, values):
        profile = self._candidate(values)
        self._session_keys.pop((profile.provider, profile.endpoint), None)
        return remove_key(self._credentials, profile)

    def select_files(self, multiple=False):
        import webview

        files = self._window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=multiple,
                                                file_types=('PDF 文档 (*.pdf)',))
        return [{'name': Path(file).name, 'path': str(Path(file)), 'size': Path(file).stat().st_size} for file in (files or ())]

    def guide_practice_path(self):
        return str(ROOT / 'desktop' / 'guide' / 'practice.pdf')

    def open_paper(self, filename, expected_document=''):
        paper = inspect_paper(Path(filename))
        if expected_document and paper['id'] != expected_document:
            raise ValueError('上次阅读的 PDF 内容已变更。')
        paper.update(self._reading.remember_paper(paper))
        self._papers[paper['id']] = paper
        return {**paper, 'replies': self.conversations(paper['id']), 'reading': self._reading.read(paper['id']), 'translation': self.reader_latest_translation(paper['id'])}

    def last_paper(self):
        return self._reading.last_paper()

    def reading_opened(self, document):
        self._open_document(document)
        self._reading.reading_opened(document)

    def reading_library(self):
        return self._reading.papers()

    def import_library(self, filenames, collection):
        failures = []
        count = 0
        for filename in filenames:
            try:
                self._reading.remember_paper(inspect_paper(Path(filename)), collection)
                count += 1
            except (OSError, ValueError, RuntimeError):
                failures.append(Path(filename).name)
        return {'count': count, 'failures': failures}

    def save_collection(self, identifier, name):
        return self._reading.save_collection(identifier, name)

    def remove_collection(self, identifier):
        self._reading.remove_collection(identifier)

    def save_catalog(self, document, fields, collections):
        self._reading.save_catalog(document, fields, collections)

    def reading_preference(self, key, value):
        self._reading.preference(key, value)

    def immersive_reading(self, enabled):
        enabled = bool(enabled)
        if enabled != self._reading_fullscreen:
            self._window.toggle_fullscreen()
            self._reading_fullscreen = enabled
        return self._reading_fullscreen

    def _open_document(self, document):
        if document not in self._papers:
            raise ValueError('请先打开这份论文。')
        return self._papers[document]

    def _document_page(self, document, page):
        return max(1, min(int(page), self._open_document(document)['pages']))

    def reading_position(self, document, page):
        self._reading.position(document, self._document_page(document, page))

    def reading_note(self, document, page, identifier, text, quote, boxes):
        return self._reading.save_note(document, self._document_page(document, page), identifier, text, quote, boxes)

    def delete_reading_note(self, document, identifier):
        self._open_document(document)
        return self._reading.remove_note(document, identifier)

    def draw_reading_ink(self, document, page, points):
        return self._reading.save_ink(document, self._document_page(document, page), points)

    def delete_reading_ink(self, document, identifier):
        self._open_document(document)
        return self._reading.remove_ink(document, identifier)

    def edit_annotations(self, document, changes):
        pages = self._open_document(document)['pages']
        if any(change['item'] is not None and not 1 <= change['item']['page'] <= pages for change in changes):
            raise ValueError('标注页码超出论文范围。')
        return self._reading.edit_annotations(document, changes)

    def export_reading_annotations(self, document):
        import webview

        paper = self._open_document(document)
        source = Path(paper['path'])
        saved = self._reading.read(document)
        if not (saved['notes'] or saved['ink']):
            raise ValueError('请先添加批注或画笔标记。')
        selected = self._window.create_file_dialog(webview.FileDialog.SAVE, directory=str(source.parent),
                                                   save_filename=f'{source.stem}（含批注）.pdf', file_types=('PDF 文档 (*.pdf)',))
        if not selected:
            return False
        destination = Path(selected[0])
        if destination.suffix.lower() != '.pdf':
            raise ValueError('请使用 .pdf 文件名保存批注副本。')
        export_annotations(source, destination, saved['notes'], saved['ink'])
        return True

    def search_document(self, document, query):
        paper = self._open_document(document)
        return search_paper(self._paper_index(Path(paper['path'])), query)

    def summarize_document(self, document):
        paper = self._open_document(document)
        profile = self._active()
        result = summarize_paper(profile, self._paper_index(Path(paper['path'])), paper['abstract'])
        result['model'] = profile.model
        self._reading.summary(document, result)
        return result

    def read_page(self, filename, page, width, recognize=False, extract_words=True):
        path = Path(filename)
        page = max(1, int(page))
        width = max(300, min(2800, int(width)))
        with self._render_lock:
            key = (str(path), path.stat().st_mtime_ns, page)
            cached = self._ocr.get(key) if extract_words else None
            result = render_page(path, page, width, recognize=recognize, cached_ocr=cached, extract_words=extract_words)
            if result.ocr:
                if len(self._ocr) >= 24 and key not in self._ocr:
                    self._ocr.pop(next(iter(self._ocr)))
                self._ocr[key] = result.words
        return {'image': base64.b64encode(result.png).decode('ascii'), 'width': result.width, 'height': result.height,
                'words': [[*word.box, word.text, word.line] for word in result.words], 'ocr': result.ocr}

    def preview_pdf(self, filename, spec, ocr):
        pages, _ = examine_pdf(Path(filename), spec, ocr=ocr)
        return pages

    def start_translation(self, filenames, options):
        files = tuple(Path(filename).resolve() for filename in filenames)
        if not files or any(p.suffix.lower() != '.pdf' or not p.is_file() for p in files):
            raise ValueError('请选择有效的 PDF 文件。')
        profile = self._active()
        workers = options.get('workers', 'auto')
        if workers == 'auto':
            workers = 1 if profile.provider == 'ollama' or profile.loopback else 24
        workers = min(24, max(1, int(workers)))
        qps = min(8, max(1, workers // 2))
        defaults = {'ignore_cache': False, 'ocr': True, 'split_short_lines': False}
        settings = {'pages': options['pages'].strip() or None, 'workers': workers, 'qps': qps,
                    **{key: bool(options.get(key, default)) for key, default in defaults.items()}}
        if options.get('document'):
            paper = self._open_document(options['document'])
            if files != (Path(paper['path']),):
                raise ValueError('全文翻译文件与当前论文不匹配。')
            settings['document'] = paper['id']
        self._jobs.start(files, profile, settings, terms(), PROMPT.read_text(encoding='utf-8').strip())
        return profile.public()

    def cancel_translation(self):
        self._jobs.cancel()

    def events(self):
        result = []
        while len(result) < 125:
            try:
                result.append(self._jobs.events.get_nowait())
            except queue.Empty:
                break
        return result

    def history(self):
        results = []
        for folder in sorted(OUTPUT.iterdir(), reverse=True):
            if not folder.is_dir():
                continue
            try:
                data = json.loads((folder / 'job.json').read_text(encoding='utf-8'))
            except (ValueError, OSError):
                data = {}
            results.append({'id': folder.name, 'source': Path(data.get('source', folder.name)).name,
                            'path': data.get('source'), 'pages': data.get('pages') or '', 'error': data.get('error', ''),
                            'model': data.get('model') or '—', 'status': data.get('status') or '无任务记录',
                            'time': data.get('started') or '', 'dual': any(folder.glob('*.dual.pdf')),
                            'mono': any(folder.glob('*.mono.pdf')), 'extraction': (folder / 'extraction.md').is_file(),
                            'audit': (folder / 'audit.md').is_file()})
        return results

    def open_result(self, job='', kind='folder'):
        os.startfile(self._result(job, kind))

    def reader_result(self, job):
        try:
            return str(self._result(job, 'mono'))
        except ValueError:
            return str(self._result(job, 'dual'))

    def reader_result_source(self, job):
        metadata = self._result(job, 'folder') / 'job.json'
        try:
            data = json.loads(metadata.read_text(encoding='utf-8'))
            filename = Path(data['source'])
            if data.get('status') == '已完成' and filename.is_file():
                total = document_pages(filename)
                if len(selected_pages(data.get('pages'), total)) == total:
                    return str(filename)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError):
            pass
        return ''

    def reader_latest_translation(self, document):
        paper = self._open_document(document)
        source = Path(paper['path'])
        modified = source.stat().st_mtime_ns
        for folder in sorted(OUTPUT.iterdir(), reverse=True):
            metadata = folder / 'job.json'
            try:
                data = json.loads(metadata.read_text(encoding='utf-8'))
                if data.get('status') != '已完成':
                    continue
                matches = data.get('document') == document if data.get('document') else (
                    Path(data.get('source', '')) == source and metadata.stat().st_mtime_ns >= modified)
                if matches and len(selected_pages(data.get('pages'), paper['pages'])) == paper['pages'] and any(folder.glob('*.mono.pdf')):
                    return folder.name
            except (OSError, ValueError, AttributeError, TypeError):
                continue
        return ''

    def reader_compare_pdf(self, document, job='', filename=''):
        paper = self._open_document(document)
        path = Path(filename).resolve() if filename else self._result(job, 'mono')
        if path == Path(paper['path']):
            raise ValueError('请选择另一份 PDF 作为译文。')
        with open_pdf(path) as translated:
            if len(translated) != paper['pages']:
                raise ValueError(f'原文有 {paper["pages"]} 页，译文有 {len(translated)} 页。请选择页数对应的译文 PDF。')
            sizes = page_sizes(translated)
        with path.open('rb') as stream:
            fingerprint = file_digest(stream, 'sha256').hexdigest()
        annotation_id = sha256(f'{document}:translation:{fingerprint}'.encode('ascii')).hexdigest()
        self._papers[annotation_id] = {'path': str(path), 'pages': len(sizes)}
        return {'path': str(path), 'page_sizes': sizes, 'id': annotation_id, 'reading': self._reading.read(annotation_id)}

    def _result(self, job, kind):
        if job and (Path(job).name != job or job in {'.', '..'}):
            raise ValueError('没有找到此任务。')
        folder = OUTPUT / job if job else OUTPUT
        if kind == 'folder':
            target = folder
        else:
            patterns = {'dual': '*.dual.pdf', 'mono': '*.mono.pdf', 'extraction': 'extraction.md', 'audit': 'audit.md', 'log': 'run.log'}
            target = next(iter(sorted(folder.glob(patterns[kind]))), None)
        if target is None or not target.exists():
            raise ValueError('这个文件尚未生成。')
        return target

    def translate_selection(self, source):
        text, reason = translate_selection(self._active(), source)
        return {'text': text, 'truncated': reason == 'length'}

    def start_paper_answer(self, filename, page, question, history, quote, image, effort='default', document='', thread=''):
        question = question.strip()
        if not question or len(question) > 4500:
            raise ValueError('请输入 1 至 4,500 字符的问题。')
        paper = Path(filename)
        page = int(page)
        selection = (int(quote[0]), quote[1][:4500]) if quote else None
        profile = self._active()
        answer = PaperAnswer()
        if document and Path(self._open_document(document)['path']) != paper:
            raise ValueError('当前论文已切换。')
        answer.usage = None
        answer.document = document
        answer.thread = thread or uuid4().hex
        with self._answer_lock:
            if self._answer:
                self._answer.cancelled.set()
            self._answer = answer
        threading.Thread(target=self._run_paper_answer,
                         args=(answer, profile, paper, page, question, history[-3:], selection, image, effort),
                         daemon=True).start()
        return answer.id

    def poll_paper_answer(self, identifier):
        with self._answer_lock:
            answer = self._answer
        return answer.read() if answer and answer.id == identifier else {'status': 'cancelled'}

    def stop_paper_answer(self, identifier):
        with self._answer_lock:
            if self._answer and self._answer.id == identifier:
                self._answer.cancelled.set()

    def _run_paper_answer(self, answer, profile, paper, page, question, history, selection, image, effort):
        try:
            result = self._answer_question(answer, profile, paper, page, question, history, selection, image, effort)
            if answer.document and not answer.cancelled.is_set():
                with self._reading.connect() as db:
                    if answer.usage:
                        db.execute('INSERT INTO token_usage VALUES (?,?,?)', (profile.model, *answer.usage))
                    db.execute('INSERT INTO replies VALUES (?,?,?,?,?,?,?)',
                               (answer.document, answer.thread, question, result['text'], json.dumps(result['pages']), page, profile.model))
            answer.finish('done', truncated=result['truncated'])
        except InterruptedError:
            answer.finish('cancelled')
        except (RuntimeError, ValueError) as error:
            answer.finish('error', error=str(error))
        except OSError:
            answer.finish('error', error='无法读取当前论文，请重新打开文件后重试。')
        except Exception:
            logging.getLogger(__name__).exception('Paper answer failed')
            answer.finish('error', error='生成论文回答时发生错误，请重试。')

    def _answer_question(self, answer, profile, paper, page, question, history, selection, image, effort):
        options = reasoning_options(profile, discover_ollama=True) if effort != 'default' else {}
        if effort != 'default' and effort not in options:
            raise ValueError('当前模型不支持这个推理强度，请重新选择。')
        reasoning = options.get(effort, {})
        if profile.provider == 'bailian' and profile.model in {
            'qwen4-max', 'qwen3.8-max', 'qwen3.8-max-0902', 'qwen3.8-flash', 'qwen3.8-omni-flash',
        }:
            reasoning = {**reasoning, 'preserve_thinking': False}
        if answer.cancelled.is_set():
            raise InterruptedError
        return answer_paper(profile, paper, self._paper_index(paper), page, question, history, selection, image,
                            effort=effort, reasoning=reasoning, on_delta=answer.append, prepare=answer.prepare,
                            cancelled=answer.cancelled.is_set,
                            on_usage=lambda sent, received: setattr(answer, 'usage', (int(sent or 0), int(received or 0))))

    def _paper_index(self, paper):
        key = (str(paper), paper.stat().st_mtime_ns)
        with self._index_lock:
            index = self._indexes.get(key)
        if index is None:
            index = index_paper(paper)
            with self._index_lock:
                if len(self._indexes) >= 3 and key not in self._indexes:
                    self._indexes.pop(next(iter(self._indexes)))
                self._indexes[key] = index
        with self._index_lock:
            recognized = self._ocr.copy()
        pages = dict(index)
        for (path, revision, page), words in recognized.items():
            if (path, revision) == key and words:
                pages[page] = selected_text(words)
        return tuple(sorted(pages.items()))

    def glossary(self):
        return GLOSSARY.read_text(encoding='utf-8-sig')

    def save_glossary(self, text):
        temp = GLOSSARY.with_suffix('.tmp')
        try:
            temp.write_text(text.strip() + '\n', encoding='utf-8')
            terms(temp)
            temp.replace(GLOSSARY)
        finally:
            temp.unlink(missing_ok=True)

    def open_prompt(self):
        os.startfile(PROMPT)

    def open_help_link(self, resource):
        if resource not in HELP_LINKS:
            raise ValueError('找不到该帮助链接。')
        os.startfile(HELP_LINKS[resource])

    def shortcut(self):
        runtime = ROOT / 'runtime'
        target = runtime / 'pythonw.exe' if (runtime / 'bundled-dependencies.ready').is_file() else ROOT / '.venv' / 'Scripts' / 'pythonw.exe'
        if not target.is_file():
            target = Path(sys.executable).with_name('pythonw.exe')
            if not target.is_file():
                raise RuntimeError('请先完成 Paperpilot 安装，再创建桌面快捷方式。')
        save_shortcut(desktop_directory() / 'Paperpilot.lnk', target, ('-E', '-B', ROOT / 'agent.py'), ROOT,
                      ROOT / 'desktop' / 'paperpilot.ico')

    def prepare_update(self):
        return self._updater.prepare()

    def open_release_page(self):
        os.startfile(RELEASES + '/latest')

    def restart_for_update(self):
        if not self._updater.pending:
            raise ValueError('请先检查更新。')
        if self._jobs.thread and self._jobs.thread.is_alive():
            raise ValueError('请等待全文翻译结束。')
        self._updater.restart = True
        self._window.destroy()

    def _shutdown(self):
        running = self._jobs.thread and self._jobs.thread.is_alive()
        if running and not self._window.create_confirmation_dialog('退出 Paperpilot', '全文翻译仍在运行。退出会停止当前任务。'):
            return False
        self._jobs.cancel()
        if running:
            self._jobs.thread.join(timeout=3)


def main():
    import webview

    api = DesktopApi()
    window = webview.create_window('Paperpilot · 论文工作台', str(ROOT / 'desktop' / 'index.html'), js_api=api,
                                   width=1440, height=920, min_size=(990, 700), text_select=True,
                                   background_color='#f5f4ee')
    api._window = window
    window.events.closing += api._shutdown
    webview.start(gui='edgechromium', icon=str(ROOT / 'desktop' / 'paperpilot.ico'))
    if api._updater.restart or api._reading.preferences().get('auto_update', True):
        try:
            api._updater.launch()
        except (OSError, ValueError):
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, '无法启动更新，请重新打开 Paperpilot 后重试。', 'Paperpilot', 48)
