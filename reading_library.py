"""Local reading positions, highlights and notes, keyed by PDF content."""

import json
import math
import re
import sqlite3
from contextlib import closing, contextmanager
from uuid import uuid4


ANNOTATION_COLORS = {
    'yellow': {'label': '黄色', 'fill': '#f1ca47', 'ink': '#805d09'},
    'green': {'label': '绿色', 'fill': '#59cfaa', 'ink': '#137653'},
    'blue': {'label': '蓝色', 'fill': '#70b8ee', 'ink': '#225d9a'},
    'pink': {'label': '粉色', 'fill': '#ef8ea8', 'ink': '#a33860'},
    'purple': {'label': '紫色', 'fill': '#b696eb', 'ink': '#6b4a90'},
}
PEN_WIDTHS = (2, 3, 4, 6)


PREFERENCES = {
    'theme': ('paper', 'white', 'sepia', 'green', 'night'),
    'color': ('standard', 'accessible'),
    'companion': (True, False),
    'auto_update': (True, False),
    'companion_bubbles': (True, False),
    'statusbar': (True, False),
    'follow': (True, False),
    'bubble_interval': (5, 10, 20, 30),
    'minutes': (15, 25, 45, 60),
    'sidebar_open': (True, False),
    'onboarding_seen': (True,),
    'resume_reading': (True, False),
    'qa_reasoning': ('default', 'off', 'low', 'medium', 'high'),
    'markup_color': tuple(ANNOTATION_COLORS),
    'pen_color': tuple(ANNOTATION_COLORS),
    'pen_width': PEN_WIDTHS,
    'reader_sidebar_share': range(1, 100),
    'compare_sidebar_share': range(1, 100),
    'compare_source_share': range(1, 100),
    'reader_tools_share': range(1, 100),
}


def release_number(version):
    return tuple(map(int, version.split('.'))) if isinstance(version, str) and re.fullmatch(r'\d+\.\d+\.\d+', version) else (0, 0, 0)


class ReadingLibrary:
    def __init__(self, folder):
        folder.mkdir(parents=True, exist_ok=True)
        self.path = folder / 'reading.sqlite3'
        with self.connect() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS token_usage (model TEXT, sent INTEGER, received INTEGER);
                CREATE TABLE IF NOT EXISTS replies (
                    document TEXT NOT NULL, thread TEXT NOT NULL, question TEXT NOT NULL,
                    answer TEXT NOT NULL, pages TEXT NOT NULL, page INTEGER NOT NULL, model TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS papers (
                    document TEXT PRIMARY KEY, page INTEGER NOT NULL DEFAULT 1, summary TEXT
                );
                CREATE TABLE IF NOT EXISTS notes (
                    document TEXT NOT NULL, id TEXT NOT NULL, page INTEGER NOT NULL,
                    text TEXT NOT NULL, quote TEXT NOT NULL, boxes TEXT NOT NULL,
                    style TEXT NOT NULL DEFAULT 'highlight', color TEXT NOT NULL DEFAULT 'yellow',
                    PRIMARY KEY(document, id)
                );
                CREATE TABLE IF NOT EXISTS ink_strokes (
                    document TEXT NOT NULL, id TEXT NOT NULL, page INTEGER NOT NULL, points TEXT NOT NULL,
                    color TEXT NOT NULL DEFAULT 'purple', width INTEGER NOT NULL DEFAULT 3,
                    PRIMARY KEY(document, id)
                );
                CREATE TABLE IF NOT EXISTS library (
                    document TEXT PRIMARY KEY, path TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
                    pages INTEGER NOT NULL, opened TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS catalog_details (
                    document TEXT PRIMARY KEY, year TEXT NOT NULL DEFAULT '',
                    journal TEXT NOT NULL DEFAULT '', doi TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
                CREATE TABLE IF NOT EXISTS collection_items (
                    collection TEXT REFERENCES collections(id) ON DELETE CASCADE,
                    document TEXT REFERENCES library(document) ON DELETE CASCADE,
                    PRIMARY KEY(collection, document)
                );
                CREATE TABLE IF NOT EXISTS reader_session (
                    slot INTEGER PRIMARY KEY CHECK(slot = 1), document TEXT
                );
                INSERT OR IGNORE INTO reader_session(slot, document)
                SELECT 1, (SELECT document FROM library ORDER BY opened DESC, rowid DESC LIMIT 1)
                WHERE NOT EXISTS (SELECT 1 FROM reader_session WHERE slot=1);
            ''')
            db.execute('BEGIN IMMEDIATE')
            for table, columns in (
                ('notes', {'style': "TEXT NOT NULL DEFAULT 'highlight'", 'color': "TEXT NOT NULL DEFAULT 'yellow'"}),
                ('ink_strokes', {'color': "TEXT NOT NULL DEFAULT 'purple'", 'width': 'INTEGER NOT NULL DEFAULT 3'}),
            ):
                present = {column['name'] for column in db.execute(f'PRAGMA table_info({table})')}
                for name, definition in columns.items():
                    if name not in present:
                        db.execute(f'ALTER TABLE {table} ADD COLUMN {name} {definition}')

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=8)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            yield db

    def preferences(self):
        with self.connect() as db:
            return {item['key']: json.loads(item['value']) for item in db.execute('SELECT key, value FROM preferences')}

    def preference(self, key, value):
        if key == 'weather_city' and isinstance(value, str) and len(value.strip()) <= 60:
            value = value.strip()
        elif key == 'companion_night_offer' and isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            pass
        elif key not in PREFERENCES or value not in PREFERENCES[key]:
            raise ValueError('阅读设置无效。')
        with self.connect() as db:
            db.execute('INSERT OR REPLACE INTO preferences VALUES (?, ?)', (key, json.dumps(value)))

    def acknowledge_release(self, version):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            seen = db.execute("SELECT value FROM preferences WHERE key='release_seen'").fetchone()
            if not seen or release_number(json.loads(seen['value'])) < release_number(version):
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('release_seen', ?)", (json.dumps(version),))

    def read(self, document):
        with self.connect() as db:
            paper = db.execute('SELECT page, summary FROM papers WHERE document=?', (document,)).fetchone()
            return {'page': paper['page'] if paper else 1,
                    'summary': json.loads(paper['summary']) if paper and paper['summary'] else None,
                    'notes': self._notes(db, document), 'ink': self._ink(db, document)}

    def remember_paper(self, paper, collection=''):
        document = paper['id']
        with self.connect() as db:
            db.execute('''INSERT INTO library VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%f', 'now'))
                          ON CONFLICT(document) DO UPDATE SET path=excluded.path, pages=excluded.pages, opened=excluded.opened''',
                       (document, paper['path'], paper['title'], paper['author'], paper['pages']))
            db.execute('INSERT OR IGNORE INTO catalog_details(document, doi) VALUES (?, ?)', (document, paper['doi']))
            if collection:
                db.execute('INSERT OR IGNORE INTO collection_items VALUES (?, ?)', (collection, document))
            return dict(db.execute('SELECT title, author, doi FROM library JOIN catalog_details USING(document) WHERE document=?',
                                   (document,)).fetchone())

    def has_papers(self):
        with self.connect() as db:
            return bool(db.execute('SELECT EXISTS(SELECT 1 FROM library) OR EXISTS(SELECT 1 FROM papers)').fetchone()[0])

    def last_paper(self):
        with self.connect() as db:
            paper = db.execute('''
                SELECT library.document AS id, path, title FROM reader_session JOIN library USING(document) WHERE slot=1
            ''').fetchone()
            return dict(paper) if paper else None

    def reading_opened(self, document):
        with self.connect() as db:
            db.execute('UPDATE reader_session SET document=? WHERE slot=1', (document,))

    def papers(self):
        with self.connect() as db:
            membership = {}
            for item in db.execute('SELECT document, collection FROM collection_items'):
                membership.setdefault(item['document'], []).append(item['collection'])
            papers = [{**dict(item), 'collections': membership.get(item['id'], [])} for item in db.execute('''
                SELECT library.document AS id, path, title, author, pages, COALESCE(papers.page, 1) AS page,
                       COALESCE(year, '') AS year, COALESCE(journal, '') AS journal,
                       COALESCE(doi, '') AS doi, COALESCE(tags, '') AS tags
                FROM library LEFT JOIN papers USING(document) LEFT JOIN catalog_details USING(document)
                ORDER BY opened DESC
            ''')]
            collections = [dict(item) for item in db.execute('SELECT id, name FROM collections ORDER BY name COLLATE NOCASE')]
            return {'papers': papers, 'collections': collections}

    def save_collection(self, identifier, name):
        name = name.strip()
        if not 1 <= len(name) <= 70:
            raise ValueError('分类名称须为 1 至 70 字符。')
        with self.connect() as db:
            if db.execute('SELECT 1 FROM collections WHERE name=? AND id<>?', (name, identifier)).fetchone():
                raise ValueError('此分类名称已存在。')
            if identifier:
                if not db.execute('UPDATE collections SET name=? WHERE id=?', (name, identifier)).rowcount:
                    raise ValueError('此分类已不存在。')
            else:
                identifier = uuid4().hex
                db.execute('INSERT INTO collections VALUES (?, ?)', (identifier, name))
            return identifier

    def remove_collection(self, identifier):
        with self.connect() as db:
            db.execute('DELETE FROM collections WHERE id=?', (identifier,))

    def save_catalog(self, document, fields, collections):
        names = ('title', 'author', 'year', 'journal', 'doi', 'tags')
        title, author, year, journal, doi, tags = (fields[name].strip() for name in names)
        if not title or max(map(len, (title, author, journal, doi, tags))) > 1000:
            raise ValueError('请填写标题。每个题录字段最多 1,000 字符。')
        if year and not re.fullmatch(r'[0-9]{4}', year):
            raise ValueError('年份须为四位数字。')
        tags = '、'.join(dict.fromkeys(tag.strip() for tag in re.split(r'[,，、;；\n]', tags) if tag.strip()))
        with self.connect() as db:
            if not db.execute('UPDATE library SET title=?, author=? WHERE document=?', (title, author, document)).rowcount:
                raise ValueError('此文献已不存在。')
            db.execute('INSERT OR REPLACE INTO catalog_details VALUES (?, ?, ?, ?, ?)', (document, year, journal, doi, tags))
            db.execute('DELETE FROM collection_items WHERE document=?', (document,))
            db.executemany('INSERT INTO collection_items VALUES (?, ?)', ((key, document) for key in set(collections)))

    @staticmethod
    def _notes(db, document):
        items = db.execute('SELECT id, page, text, quote, boxes, style, color FROM notes WHERE document=? ORDER BY page, rowid', (document,))
        return [{**dict(item), 'boxes': json.loads(item['boxes'])} for item in items]

    @staticmethod
    def _ink(db, document):
        rows = db.execute('SELECT id, page, points, color, width FROM ink_strokes WHERE document=? ORDER BY rowid', (document,))
        return [{**dict(row), 'points': json.loads(row['points'])} for row in rows]

    @staticmethod
    def _ink_values(points, color, width):
        if not 2 <= len(points) <= 1500 or any(len(point) != 2 or not all(isinstance(x, (int, float)) and 0 <= x <= 1
                                                                         for x in point) for point in points):
            raise ValueError('画笔轨迹无效，请重新绘制。')
        if color not in ANNOTATION_COLORS or width not in PEN_WIDTHS:
            raise ValueError('画笔颜色或粗细无效。')
        return json.dumps(points), color, width

    def save_ink(self, document, page, points):
        item = {'page': page, 'points': points, 'color': 'purple', 'width': 3}
        return self.edit_annotations(document, [{'kind': 'ink', 'id': uuid4().hex, 'item': item}])['ink']

    def remove_ink(self, document, identifier):
        return self.edit_annotations(document, [{'kind': 'ink', 'id': identifier, 'item': None}])['ink']

    def position(self, document, page):
        with self.connect() as db:
            db.execute('INSERT INTO papers(document, page) VALUES (?, ?) ON CONFLICT(document) DO UPDATE SET page=excluded.page',
                       (document, page))

    def summary(self, document, result):
        with self.connect() as db:
            db.execute('INSERT INTO papers(document, summary) VALUES (?, ?) ON CONFLICT(document) DO UPDATE SET summary=excluded.summary',
                       (document, json.dumps(result, ensure_ascii=False)))

    @staticmethod
    def _note_values(text, quote, boxes, style, color):
        text = text.strip()
        quote = quote.strip()
        if not (text or quote) or len(text) > 4000 or len(quote) > 6000:
            raise ValueError('请输入笔记或选中原文，笔记最多 4,000 字。')
        if len(boxes) > 250 or any(len(box) != 4 or not all(isinstance(x, (int, float)) and math.isfinite(x) for x in box)
                                   or not (0 <= box[0] < box[2] <= 1 and 0 <= box[1] < box[3] <= 1) for box in boxes):
            raise ValueError('选区过长或位置无效，请缩小选区。')
        if style not in {'highlight', 'underline', 'strikeout'} or color not in ANNOTATION_COLORS:
            raise ValueError('标注样式或颜色无效。')
        return text, quote, json.dumps(boxes), style, color

    def save_note(self, document, page, identifier, text, quote, boxes):
        if not identifier:
            item = {'page': page, 'text': text, 'quote': quote, 'boxes': boxes, 'style': 'highlight', 'color': 'yellow'}
            return self.edit_annotations(document, [{'kind': 'note', 'id': uuid4().hex, 'item': item}])['notes']
        self._note_values(text, quote, boxes, 'highlight', 'yellow')
        with self.connect() as db:
            if not db.execute('UPDATE notes SET text=? WHERE document=? AND id=?', (text.strip(), document, identifier)).rowcount:
                raise ValueError('此笔记已经删除。')
            return self._notes(db, document)

    def remove_note(self, document, identifier):
        return self.edit_annotations(document, [{'kind': 'note', 'id': identifier, 'item': None}])['notes']

    def edit_annotations(self, document, changes):
        """Apply a batch atomically and return the inverse for undo."""
        if not 1 <= len(changes) <= 10000:
            raise ValueError('没有标注可更改。')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            notes = {note['id']: note for note in self._notes(db, document)}
            ink = {stroke['id']: stroke for stroke in self._ink(db, document)}
            inverse = []
            touched = set()
            for change in changes:
                kind, identifier, item = change['kind'], change['id'], change['item']
                if kind not in {'note', 'ink'} or not re.fullmatch(r'[0-9a-f]{32}', identifier):
                    raise ValueError('标注编号无效。')
                if (kind, identifier) in touched:
                    raise ValueError('同一标注只能更改一次。')
                touched.add((kind, identifier))
                table = 'notes' if kind == 'note' else 'ink_strokes'
                records = notes if kind == 'note' else ink
                previous = records.get(identifier)
                if item is None:
                    if previous is None:
                        continue
                    db.execute(f'DELETE FROM {table} WHERE document=? AND id=?', (document, identifier))
                    records.pop(identifier)
                elif kind == 'note':
                    values = self._note_values(item['text'], item['quote'], item['boxes'], item['style'], item['color'])
                    db.execute('''INSERT INTO notes(document, id, page, text, quote, boxes, style, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                  ON CONFLICT(document, id) DO UPDATE SET page=excluded.page, text=excluded.text,
                                  quote=excluded.quote, boxes=excluded.boxes, style=excluded.style, color=excluded.color''',
                               (document, identifier, item['page'], *values))
                    records[identifier] = {**item, 'id': identifier}
                else:
                    values = self._ink_values(item['points'], item['color'], item['width'])
                    db.execute('''INSERT INTO ink_strokes(document, id, page, points, color, width) VALUES (?, ?, ?, ?, ?, ?)
                                  ON CONFLICT(document, id) DO UPDATE SET page=excluded.page, points=excluded.points,
                                  color=excluded.color, width=excluded.width''', (document, identifier, item['page'], *values))
                    records[identifier] = {**item, 'id': identifier}
                inverse.append({'kind': kind, 'id': identifier, 'item': previous})
            return {'notes': self._notes(db, document), 'ink': self._ink(db, document), 'inverse': inverse}
