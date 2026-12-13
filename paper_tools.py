"""Local PDF rendering, text selection, and page-level evidence for paper Q&A."""

import math
import re
from hashlib import file_digest
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile

from pdf_tools import preview_text, tessdata_dir
from reading_library import ANNOTATION_COLORS


@dataclass(frozen=True)
class Word:
    box: tuple[float, float, float, float]
    text: str
    line: int


@dataclass(frozen=True)
class PageImage:
    png: bytes
    width: int
    height: int
    words: tuple[Word, ...]
    ocr: bool = False


def open_pdf(source):
    import pymupdf

    document = pymupdf.open(source)
    if not document.is_pdf or document.needs_pass or not len(document):
        document.close()
        raise ValueError('请打开至少含一页、无需密码的 PDF。')
    return document


def page_sizes(document):
    return [[page.rect.width, page.rect.height] for page in document]


def document_pages(source):
    with open_pdf(source) as document:
        return len(document)


def inspect_paper(source):
    source = source.resolve()
    with open_pdf(source) as document:
        metadata = document.metadata or {}
        front = '\n'.join(preview_text(document[number]) for number in range(min(2, len(document))))
        abstract_heading = re.search(r'(?im)^[ \t]*(?:abstract\b|摘要)[ \t:：.\-—]*', front)
        abstract = ''
        if abstract_heading:
            following = front[abstract_heading.end():].strip()
            boundary = r'(?im)^[ \t]*(?:key\s*words?\b|index terms\b|关键词|introduction\b|引言|\d+[.\s]+[A-Za-z]|I[.\s]+introduction\b)'
            abstract = re.split(boundary, following, maxsplit=1)[0].strip()
            if len(abstract) > 2800:
                abstract = abstract.split('\n\n', 1)[0][:2800]
        doi = re.search(r'(?i)\b10\.\d{4,9}/[-._;()/:A-Z0-9]+', '\n'.join((metadata.get('subject') or '', front)))
        title = (metadata.get('title') or '').strip()
        outline = [{'level': level, 'title': label, 'page': number}
                   for level, label, number in document.get_toc()[:600] if 1 <= number <= len(document)]
        details = {'title': title if title and title.casefold() != 'untitled' else source.stem,
                   'author': (metadata.get('author') or '').strip(), 'doi': doi.group().rstrip('.,;') if doi else '',
                   'abstract': abstract if len(abstract) >= 25 else '', 'outline': outline, 'pages': len(document),
                   'page_sizes': page_sizes(document)}
    with source.open('rb') as stream:
        fingerprint = file_digest(stream, 'sha256').hexdigest()
    return {'id': fingerprint, 'path': str(source), 'name': source.name, **details}


def search_paper(index, query, limit=30):
    query = ' '.join(query.split())
    if not query:
        return []
    if len(query) > 160:
        raise ValueError('检索词最多 160 个字符。')
    pattern = re.compile(re.escape(query), re.IGNORECASE)
    results = []
    for page, text in index:
        text = ' '.join(text.split())
        for match in pattern.finditer(text):
            before, after = max(0, match.start() - 45), min(len(text), match.end() + 60)
            results.append({'page': page, 'before': ('…' if before else '') + text[before:match.start()],
                            'match': match.group(), 'after': text[match.end():after] + ('…' if after < len(text) else '')})
            if len(results) == limit:
                return results
    return results


def export_annotations(source, destination, notes, strokes):
    import pymupdf

    if destination.resolve() == source.resolve() or (destination.exists() and destination.samefile(source)):
        raise ValueError('请选择一个新的文件名，保留原始 PDF。')
    with NamedTemporaryFile(dir=destination.parent, prefix='.wenlan-', suffix='.pdf', delete=False) as stream:
        temporary = Path(stream.name)
    try:
        with open_pdf(source) as document:
            def point(page, xy):
                x, y = xy
                return pymupdf.Point(page.rect.width * x, page.rect.height * y) * page.derotation_matrix

            def rgb(name, role):
                value = ANNOTATION_COLORS[name][role].lstrip('#')
                return tuple(int(value[index:index + 2], 16) / 255 for index in (0, 2, 4))

            page_comments = Counter()
            for note in notes:
                page = document[note['page'] - 1]
                color = note.get('color', 'yellow')
                style = note.get('style', 'highlight')
                if note['boxes']:
                    quads = [pymupdf.Quad(*(point(page, xy) for xy in ((x0, y0), (x1, y0), (x0, y1), (x1, y1))))
                             for x0, y0, x1, y1 in note['boxes']]
                    annotate = {'highlight': page.add_highlight_annot, 'underline': page.add_underline_annot,
                                'strikeout': page.add_strikeout_annot}[style]
                    marker = annotate(quads)
                    marker.set_colors(stroke=rgb(color, 'fill' if style == 'highlight' else 'ink'))
                else:
                    index = page_comments[note['page']]
                    page_comments[note['page']] += 1
                    anchor = (.035 + .034 * ((index // 20) % 18), .055 + .043 * (index % 20))
                    marker = page.add_text_annot(point(page, anchor), note['text'])
                    marker.set_colors(stroke=rgb(color, 'fill'))
                marker.set_info(title='Paperpilot', content=note['text'])
                marker.update()
            for stroke in strokes:
                page = document[stroke['page'] - 1]
                marker = page.add_ink_annot([[tuple(point(page, xy)) for xy in stroke['points']]])
                marker.set_border(width=max(1, page.rect.width * .00115 * stroke.get('width', 3)))
                marker.set_colors(stroke=rgb(stroke.get('color', 'purple'), 'ink'))
                marker.set_info(title='Paperpilot')
                marker.update()
            document.save(temporary, garbage=3, deflate=True)
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)


def _reading_order(page):
    groups = defaultdict(list)
    for word in page.get_text('words'):
        groups[word[5:7]].append(word)
    lines = [(min(w[0] for w in group), min(w[1] for w in group),
              max(w[2] for w in group), max(w[3] for w in group), group) for group in groups.values()]
    middle = page.cropbox.width / 2
    left = [line for line in lines if line[2] <= middle + 2]
    right = [line for line in lines if line[0] >= middle - 2 and line[2] > middle + 2]
    if len(left) < 3 or len(right) < 3:
        return lines
    overlap = min(max(line[3] for line in left), max(line[3] for line in right)) - max(min(line[1] for line in left), min(line[1] for line in right))
    if overlap < page.cropbox.height * 0.10:
        return lines
    spanning = [line for line in lines if line[0] < middle - 2 and line[2] > middle + 2]
    lanes = [sorted(left, key=lambda item: item[1]), sorted(right, key=lambda item: item[1])]
    result = []
    indices = [0, 0]
    for wide in sorted(spanning, key=lambda item: item[1]):
        for side, lane in enumerate(lanes):
            end = indices[side]
            while end < len(lane) and lane[end][1] < wide[1]:
                end += 1
            result.extend(lane[indices[side]:end])
            indices[side] = end
        result.append(wide)
    for side, lane in enumerate(lanes):
        result.extend(lane[indices[side]:])
    return result


def _words(page):
    import pymupdf

    result = []
    for line_index, line in enumerate(_reading_order(page)):
        for word in line[4]:
            box = pymupdf.Rect(word[:4]) * page.rotation_matrix
            unit_box = (box.x0 / page.rect.width, box.y0 / page.rect.height,
                        box.x1 / page.rect.width, box.y1 / page.rect.height)
            result.append(Word(unit_box, word[4], line_index))
    return tuple(result)


def _pixmap(page, width, max_height=3000):
    import pymupdf

    scale = min(width / page.rect.width, max_height / page.rect.height)
    return page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), colorspace=pymupdf.csRGB, alpha=False)


def render_page(source, number, width, *, recognize=False, cached_ocr=None, extract_words=True):
    import pymupdf

    with open_pdf(source) as document:
        page = document[number - 1]
        raster = _pixmap(page, width, max_height=4200)
        words = cached_ocr if cached_ocr is not None else _words(page) if extract_words else ()
        if recognize:
            scan = _pixmap(page, 1900)
            scan.set_dpi(225, 225)
            data = scan.pdfocr_tobytes(language='eng', tessdata=str(tessdata_dir()))
            with pymupdf.open('pdf', data) as recognized:
                words = _words(recognized[0]) or words
        return PageImage(raster.tobytes('png'), raster.width, raster.height, words, recognize or cached_ocr is not None)


def context_image(source, number, region=None):
    with open_pdf(source) as document:
        page = document[number - 1]
        if isinstance(region, list):
            import pymupdf as fitz
            left, top, right, bottom = map(float, region)
            if not (0 <= left < right <= 1 and 0 <= top < bottom <= 1):
                raise ValueError('截图区域无效。')
            rect = page.rect
            clip = fitz.Rect(left*rect.width, top*rect.height, right*rect.width, bottom*rect.height)
            scale = min(4, 1800/max(clip.width, clip.height))
            return page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, annots=False).tobytes('png')
        return _pixmap(page, 1440).tobytes('png')


def selected_text(words):
    text = []
    last_line = None
    for word in words:
        if text:
            text.append(' ' if word.line == last_line else '\n')
        text.append(word.text)
        last_line = word.line
    return ''.join(text)


def index_paper(source, *, cancelled=lambda: False):
    with open_pdf(source) as document:
        result = []
        for number, page in enumerate(document, 1):
            if cancelled():
                raise InterruptedError('已停止读取原文。')
            text = preview_text(page)
            if text:
                result.append((number, text))
        return tuple(result)


TOKEN = re.compile(r"[a-z][a-z0-9-]{1,}|\d+(?:\.\d+)?|[\u3400-\u9fff]", re.I)
STOP = set('the a an in of to and is what where how with about which does did this paper study article work'.split())
PAGE_REF = re.compile(r'\[第\s*(\d+)\s*页\]|第\s*(\d+)\s*页|\bpages?\s*(\d+)', re.I)


def referenced_pages(text):
    return {int(next(group for group in match.groups() if group)) for match in PAGE_REF.finditer(text)}


def _tokens(text):
    return [match for match in TOKEN.findall(text.lower()) if match not in STOP]


FIGURE_REF = re.compile(r'(?i)(\bfig(?:ure)?\.?|\btable|图|表)\s*(\d+[a-z]?|[ivx]+)(?![a-z0-9])')


def figure_refs(text):
    return {('table' if label.lower() in ('table', '表') else 'figure', number.lower())
            for label, number in FIGURE_REF.findall(text)}


def evidence_pages(index, query, page, *, budget=18500, required=()):
    """Rank overlapping excerpts and include requested or currently visible pages."""
    if sum(len(text) + 40 for _, text in index) <= budget:
        return tuple(index)
    keywords = set(_tokens(query))
    references = figure_refs(query)
    documents = [(number, text, Counter(_tokens(text))) for number, text in index]
    frequencies = Counter(token for _, _, tokens in documents for token in keywords.intersection(tokens))
    priority = set(required) | referenced_pages(query) | {page}
    ranked = []
    for number, text, tokens in documents:
        relevance = sum(math.log1p(len(documents) / frequencies[token]) * math.log1p(tokens[token])
                        for token in keywords.intersection(tokens))
        matches = len(references & figure_refs(text)) if references else 0
        rank = (number in priority, matches, relevance, number == 1, -abs(number - page))
        ranked.append((rank, number, text))
    items = []
    for _, number, text in sorted(ranked, reverse=True):
        cap = min(4200, budget - 40)
        if cap < 250:
            break
        if len(text) > cap:
            fragments = [text[start:start + cap - 8] for start in range(0, len(text), max(1, cap - 350))]
            text = max(fragments, key=lambda part: (
                len(references & figure_refs(part)) if references else 0,
                len(keywords.intersection(_tokens(part))),
            ))
        items.append((number, text))
        budget -= len(text) + 40
    return tuple(sorted(items))
