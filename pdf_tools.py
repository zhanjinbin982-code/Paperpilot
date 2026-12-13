"""Page preflight and optional English OCR before BabelDOC translates."""

import os
import re
import urllib.request
from pathlib import Path
from tempfile import NamedTemporaryFile


DATA_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache")) / "PaperAgent"
TESSDATA_URL = "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata"


def selected_pages(spec, page_count):
    if not spec:
        return list(range(1, page_count + 1))
    result = set()
    for part in spec.split(","):
        part = part.strip()
        if not re.fullmatch(r"(?:[0-9]+(?:-[0-9]*)?|-[0-9]+)", part):
            raise ValueError("页码格式应为 1、1,3,8-10、5- 或 -3。")
        start, dash, end = part.partition("-")
        first = int(start or 1)
        last = int(end or page_count) if dash else first
        if not 1 <= first <= last <= page_count:
            raise ValueError(f"页码 {part} 超出范围或顺序无效。该文档共 {page_count} 页。")
        result.update(range(first, last + 1))
    return sorted(result)


def tessdata_dir():
    configured = os.environ.get("TESSDATA_PREFIX")
    if configured and (Path(configured) / "eng.traineddata").is_file():
        return Path(configured)
    folder = DATA_DIR / "tessdata"
    model = folder / "eng.traineddata"
    if model.is_file():
        return folder
    folder.mkdir(parents=True, exist_ok=True)
    try:
        with urllib.request.urlopen(TESSDATA_URL, timeout=25) as response:
            data = response.read(10_000_001)
        if not 1_000_000 <= len(data) <= 10_000_000:
            raise ValueError("unexpected traineddata size")
        with NamedTemporaryFile(dir=folder, delete=False) as temp:
            temporary = Path(temp.name)
            try:
                temp.write(data)
                temp.close()
                temporary.replace(model)
            finally:
                temporary.unlink(missing_ok=True)
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"英文 OCR 模型不可用。首次使用需要下载，或将 eng.traineddata 放入 {folder} 后重试。") from exc
    return folder


def preview_text(page, *, ocr=False):
    import pymupdf as fitz

    flags = fitz.TEXT_PRESERVE_LIGATURES | fitz.TEXT_PRESERVE_WHITESPACE | fitz.TEXT_MEDIABOX_CLIP
    center = page.cropbox.width / 2

    def column(box):
        if box[2] <= center + 2:
            return -1
        if box[0] >= center - 2:
            return 1
        return 0

    blocks = []
    for block in page.get_text("dict", flags=flags)["blocks"]:
        lines = [(*line["bbox"], "".join(span["text"] for span in line["spans"])) for line in block.get("lines", [])]
        lines = [line for line in lines if line[4].strip()]
        sides = {column(line) for line in lines}
        # OCR can group two lines at the same height into a single block across the gutter.
        groups = ([line for line in lines if column(line) == side] for side in (-1, 1)) if sides == {-1, 1} else (lines,)
        for group in groups:
            if group:
                bounds = fitz.Rect(group[0][:4])
                for line in group[1:]:
                    bounds.include_rect(line[:4])
                blocks.append((*bounds, "\n".join(line[4] for line in group)))
    if not blocks:
        return ""
    # Separate columns only when both sides have enough vertically overlapping text.
    left = [b for b in blocks if column(b) == -1]
    right = [b for b in blocks if column(b) == 1]
    overlap = 0
    if left and right:
        overlap = min(max(b[3] for b in left), max(b[3] for b in right)) - max(min(b[1] for b in left), min(b[1] for b in right))

    def by_position(items):
        return sorted(items, key=lambda b: (b[1], b[0]))

    if len(left) >= 2 and len(right) >= 2 and overlap >= page.cropbox.height * 0.10:
        ordered = []
        for spanning in by_position([b for b in blocks if column(b) == 0]):
            for lane in (left, right):
                ordered.extend(by_position([b for b in lane if b[1] < spanning[1]]))
                lane[:] = [b for b in lane if b[1] >= spanning[1]]
            ordered.append(spanning)
        ordered.extend(by_position(left) + by_position(right))
    else:
        ordered = by_position(blocks)

    # Remove discretionary hyphens and presentation ligatures only. Keep printed hyphens and math glyphs.
    ligatures = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "\u00ad": None})
    parts = []
    for index, block in enumerate(ordered):
        if index:
            previous = ordered[index - 1]
            gap = block[1] - previous[3]
            continuous = ocr and 0 <= gap <= block[3] - block[1] and abs(block[0] - previous[0]) < 12
            parts.append("\n" if continuous else "\n\n")
        parts.append(block[4].strip())
    return re.sub(r"\u00ad[ \t]*\n[ \t]*(?!\n)", "", "".join(parts)).translate(ligatures)


def examine_pdf(source, pages, *, ocr=False, prepared_path=None, notify=lambda _msg: None, cancelled=lambda: False):
    import pymupdf as fitz

    results = []
    with fitz.open(source) as doc:
        if doc.needs_pass:
            raise ValueError("该 PDF 有打开密码，请先另存一份可读取的版本。")
        targets = selected_pages(pages, len(doc))
        if not targets:
            raise ValueError("该 PDF 没有可读取的页面。")
        wrote_ocr = False
        for index, number in enumerate(targets, 1):
            if cancelled():
                raise InterruptedError("已取消 PDF 提取")
            notify(f"检查 PDF 文本层 {index}/{len(targets)}" + (f" · 第 {number} 页" if pages else ""))
            page = doc[number - 1]
            text = preview_text(page)
            word_count = len(re.findall(r"[A-Za-z]{2,}", text))
            damaged = bool(re.search(r"[\ufffd\ue000-\uf8ff]", text))
            page_area = abs(page.rect)
            large_image = False
            if word_count < 12:
                bounds = fitz.Rect(0, 0, page.cropbox.width, page.cropbox.height)
                # Inspect drawing bounds without constructing an image-bearing text page.
                large_image = any(kind == "fill-image" and abs(fitz.Rect(box) & bounds) >= page_area * 0.55
                                  for kind, box in page.get_bboxlog())
            if word_count < 12 and large_image:
                state = "疑似扫描页"
                if ocr:
                    notify(f"正在准备第 {number} 页的英文 OCR…")
                    tessdata = tessdata_dir()
                    # Undo rotation only in the in-memory copy so the image and text share coordinates.
                    if page.rotation:
                        page.remove_rotation()
                    # Limit unusually large pages while keeping 300 dpi for normal paper sizes.
                    dpi = max(1, min(300, int(72 * (24_000_000 / page_area) ** 0.5)))
                    pix = page.get_pixmap(dpi=dpi, colorspace=fitz.csRGB, alpha=False, annots=False)
                    notify(f"第 {number}/{len(doc)} 页 · 正在进行本地英文 OCR…")
                    with fitz.open("pdf", pix.pdfocr_tobytes(language="eng", tessdata=str(tessdata))) as recognized:
                        ocr_page = recognized[0]
                        recovered = preview_text(ocr_page, ocr=True)
                        recovered_count = len(re.findall(r"[A-Za-z]{2,}", recovered))
                        if recovered_count > word_count:
                            if prepared_path is not None:
                                for image in ocr_page.get_images():
                                    ocr_page.delete_image(image[0])
                                page.show_pdf_page(page.rect, recognized, 0, keep_proportion=False)
                                wrote_ocr = True
                            text, state = recovered, "本地 OCR"
                        else:
                            state = "OCR 未恢复更多文本"
            elif damaged:
                state = "疑似字符编码异常"
            elif not text:
                state = "空白页或图形页"
            else:
                state = "原生文本层"
            results.append((number, state, text))
        if wrote_ocr:
            doc.save(prepared_path, garbage=3, deflate=True)
    return results, wrote_ocr


def extraction_report(results):
    return "\n\n".join(f"## 第 {number} 页 · {state}\n\n{text or '（无可提取文本）'}" for number, state, text in results)
