"""PaperAgent PDF translation worker and desktop entry point."""
import asyncio
import csv
import json
import logging
import math
import multiprocessing
import os
import re
import sys
import unicodedata
from pathlib import Path

from pdf_tools import examine_pdf, extraction_report
from providers import connection

ROOT = Path(__file__).resolve().parent
GLOSSARY = ROOT / 'glossary.csv'
PROMPT = ROOT / 'prompt.txt'
OUTPUT = ROOT / 'outputs'


def terms(path=GLOSSARY):
    with path.open(encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    result = {}
    for r in rows:
        a, b = (r.get('source') or '').strip(), (r.get('target') or '').strip()
        if not a or not b:
            raise ValueError('术语表包含空的 source 或 target')
        if a.casefold() in result and result[a.casefold()][1] != b:
            raise ValueError(f'术语译法冲突: {a}')
        result[a.casefold()] = (a,b)
    return list(result.values())


def norm(s):
    return unicodedata.normalize('NFKC', s).replace('−','-').replace('–','-').replace('—','-')


def matched_terms(s, glossary):
    s = ' '.join(norm(s).split())
    return [(a,b) for a,b in glossary if re.search(r'(?<![\w])'+re.escape(a)+r'(?![\w])',s,re.I)]


def audit_dual(path, glossary):
    """Page-local heuristics, side-by-side dual only; not a semantic certificate."""
    import pymupdf as fitz
    lines = ['# 译文抽查报告', '', '仅检查同页英文/中文文本层的术语、数字、可疑残留。结果是候选问题，可能误报或漏报；公式及图片需人工对照。', '']
    warnings = 0
    num = re.compile(r'(?<![0-9.])\d+(?:\.\d+)?(?![0-9.])')
    bad = [('quadrature','径向正交'),('quadrature','四阶权重'),('polar transport','极化传输'),('wake state','唤醒态'),('logistic activation','逻辑回归激活'),('20-height','20 米衰减体积')]
    with fitz.open(path) as doc:
        for i,p in enumerate(doc,1):
            r = p.rect
            if r.width < 1.1*r.height:
                lines.append(f'- 第 {i} 页：非典型左右双栏比例，跳过。'); continue
            x = r.x0+r.width/2
            en = norm(p.get_text(clip=fitz.Rect(r.x0,r.y0,x,r.y1)))
            zh = norm(p.get_text(clip=fitz.Rect(x,r.y0,r.x1,r.y1)))
            if not re.search('[\u4e00-\u9fff]',zh):
                lines.append(f'- 第 {i} 页：未检测到中文文本层，需核查。'); warnings+=1; continue
            flags=[]
            for a,b in matched_terms(en,glossary):
                if norm(b).replace(' ','') not in re.sub(r'\s+','',zh):
                    flags.append(f'术语可能未按词典翻译：{a} → {b}')
            for a,b in bad:
                if a in en.casefold() and b in re.sub(r'\s+','',zh): flags.append(f'疑似已知误译：{b}')
            # Only multi-digit or decimal values; ignore order, sign, multiplicity and thousands separators for this heuristic.
            def vals(t):
                t = re.sub(r'(?<=\d),\s*(?=\d{3}(?!\d))','',t)
                return {v for v in num.findall(t) if len(v)>=2}
            missing=sorted(vals(en)-vals(zh))
            added=sorted(vals(zh)-vals(en))
            if missing: flags.append('原文数字可能缺失：'+', '.join(missing[:20]))
            if added: flags.append('译文新增数字候选：'+', '.join(added[:20]))
            if flags:
                lines.extend([f'## 第 {i} 页', *['- '+f for f in flags], '']); warnings+=len(flags)
    lines.insert(3,f'共标记 {warnings} 条候选问题。无标记不代表没有错误。')
    return '\n'.join(lines), warnings


PROGRESS_PREFIX = "PAPERAGENT_PROGRESS "
STAGES = {
    "Preflight": "检查 PDF 文本层",
    "AssetWarmup": "准备版面模型和字体（首次使用可能需要联网下载）",
    "EngineStarting": "启动 PDF 翻译引擎",
    "Parse PDF and Create Intermediate Representation": "PDF 解析",
    "DetectScannedFile": "扫描件检测",
    "Parse Page Layout": "版面分析",
    "Parse Paragraphs": "段落解析",
    "Parse Formulas and Styles": "公式与样式识别",
    "Translate Paragraphs": "正文翻译",
    "Typesetting": "译文排版",
    "Add Fonts": "嵌入字体",
    "Generate drawing instructions": "渲染版面",
    "Subset font": "优化字体",
    "Save PDF": "保存 PDF",
}


def progress_payload(event):
    if event.get("type") not in {"progress_start", "progress_update", "progress_end"}:
        return None
    value = event.get("overall_progress")
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    if not 0 <= value <= 100:
        return None
    return {"percent": float(value), "stage": str(event.get("stage", "处理文档")),
            "current": event.get("stage_current"), "total": event.get("stage_total"),
            "part": event.get("part_index"), "parts": event.get("total_parts")}


def stage_label(data):
    stage = data.get("detail") or STAGES.get(data["stage"], data["stage"])
    if data.get("current") is not None and data.get("total") is not None:
        stage += f' {data["current"]}/{data["total"]}'
    if data.get("parts") and data["parts"] > 1:
        stage += f' · 分卷 {data.get("part")}/{data["parts"]}'
    return stage


def make_settings(job, profile, out, prompt, *, ocr_applied=False):
    from pdf2zh_next.config.model import PDFSettings, SettingsModel, TranslationSettings
    from pdf2zh_next.config.translate_engine_model import OllamaSettings, OpenAISettings

    if profile.provider == 'ollama':
        engine = OllamaSettings(ollama_model=profile.model, ollama_host=profile.endpoint)
    else:
        engine = OpenAISettings(openai_model=profile.model, openai_base_url=profile.endpoint,
                                openai_api_key=profile.bearer_token, openai_timeout='90')
        if profile.extra_body:
            engine._openai_extra_body = profile.extra_body
    qps = job.get('qps', job['workers'])
    return SettingsModel(
        translate_engine_settings=engine,
        report_interval=0.5,
        translation=TranslationSettings(
            lang_in='en', lang_out='zh-CN', output=str(out), glossaries=str(out / 'glossary.csv'),
            custom_system_prompt=prompt, no_auto_extract_glossary=True, qps=qps,
            pool_max_workers=job['workers'], term_qps=qps, ignore_cache=job['ignore_cache'],
        ),
        pdf=PDFSettings(
            pages=job['pages'], only_include_translated_page=bool(job['pages']),
            split_short_lines=job['split_short_lines'], ocr_workaround=ocr_applied,
            auto_enable_ocr_workaround=not ocr_applied,
            translate_table_text=False,
        ),
    )


def emit_progress(payload):
    print(PROGRESS_PREFIX + json.dumps(payload, ensure_ascii=False), flush=True)


async def translate(source, settings):
    from contextlib import aclosing

    emit_progress({'stage': 'AssetWarmup', 'percent': 0})
    from babeldoc.assets.assets import warmup
    from pdf2zh_next.high_level import do_translate_async_stream

    try:
        warmup()
    except Exception as exc:
        raise RuntimeError('版面模型或字体准备失败。请安装离线资源包后重试。' +
                           ('（ReadTimeout）' if 'ReadTimeout' in str(exc) else '')) from exc
    emit_progress({'stage': 'EngineStarting', 'percent': 0})
    finished = False
    async with aclosing(do_translate_async_stream(settings, source)) as events:
        async for event in events:
            payload = progress_payload(event)
            if payload is not None:
                emit_progress(payload)
            elif event.get('type') == 'error':
                raise RuntimeError(str(event.get('error', '翻译失败')))
            elif event.get('type') == 'finish':
                finished = True
    if not finished:
        raise RuntimeError('翻译事件流结束，未收到完成事件。')


async def translation_worker():
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s', force=True)
    for name in ('httpx', 'httpcore', 'openai', 'pdfminer', 'peewee'):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        from pdf2zh_next.config.model import SettingsModel  # fail early if the engine is unavailable
    except ImportError:
        raise RuntimeError('无法导入 PDF 翻译引擎，请从 start.cmd 启动并检查依赖安装结果。') from None

    data = json.load(sys.stdin)
    profile = connection(**data['connection'], resolve_env=False)
    out = Path(data['output'])
    source = Path(data['source'])
    prompt = (out / 'prompt.txt').read_text(encoding='utf-8')
    prepared = Path(data['staging']) / source.name

    def report_preflight(message):
        emit_progress({'stage': 'Preflight', 'detail': message, 'percent': 0})

    emit_progress({'stage': 'Preflight', 'percent': 0})
    results, has_ocr = examine_pdf(
        source, data['pages'], ocr=data['ocr'], prepared_path=prepared,
        notify=report_preflight,
    )
    (out / 'extraction.md').write_text(extraction_report(results), encoding='utf-8')
    issue_pages = [str(n) for n, state, _ in results if state in {'疑似扫描页', 'OCR 未恢复更多文本'}]
    if issue_pages:
        print(f"第 {', '.join(issue_pages)} 页未获得可靠的扫描文本，详情见 extraction.md。", flush=True)
    if not any(text for _, _, text in results):
        raise RuntimeError('选定页没有可翻译的文本，请开启英文 OCR 或检查原 PDF。')
    print(f'已检查 {len(results)} 页 · 文本预检记录 extraction.md', flush=True)
    translation_source = prepared if has_ocr else source
    settings = make_settings(data, profile, out, prompt, ocr_applied=has_ocr)
    await translate(translation_source, settings)


if __name__ == '__main__':
    multiprocessing.freeze_support()
    if len(sys.argv) == 2 and sys.argv[1] == '--paperagent-worker':
        try:
            asyncio.run(translation_worker())
        except Exception as exc:
            print(f'翻译失败：{exc}', file=sys.stderr, flush=True)
            sys.exit(1)
    else:
        from desktop_app import main

        main()
