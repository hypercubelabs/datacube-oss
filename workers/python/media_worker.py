"""Closed media runtime. Framed input/output shared with the sandbox dispatcher.

No user code, URLs, credentials, subprocess arguments or file paths are accepted.
Native assets are installed from the lock and mounted read-only by the proxy.
"""
import hashlib
import io
import json
import math
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import wave
import zipfile
from xml.etree import ElementTree
from xml.parsers import expat

LIBS = Path('/opt/datacube-media-libs')
sys.path.insert(0, str(LIBS / 'python'))
MAX_BYTES = 16 * 1024 * 1024
MAX_TEXT = 512 * 1024
MAX_PIXELS = 4_000_000
VERSION = 'media-v1'
PARSE_VERSION = 'docparse-v1'
# Document parsing: text + markdown stay well under the 1 MiB output cap (JSON escapes can double them) and the
# time budget stays under the 210 s sandbox cut, so a partial result is returned instead of nothing.
MAX_PARSE_TEXT = 384 * 1024
# Reserve room for the outer JSON frame, version, incomplete marker and newline.
MAX_PARSE_ELEMENTS_BYTES = 1024 * 1024 - 256
TIME_BUDGET = 150
MIN_OCR_SECONDS = 5
clock = time.monotonic
DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
MAX_DOCX_XML = 8 * 1024 * 1024
MAX_DOCX_ENTRIES = 2000
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


class Refused(Exception):
    pass


class Stop(Exception):
    """Ends a parsing extraction early with the elements already read."""

    def __init__(self, error, **where):
        super().__init__(error)
        self.info = {'error': error, **where}


def require(condition, code='unsupported'):
    if not condition:
        raise Refused(code)


def run_native(args, timeout=170):
    env = {'PATH': '/usr/bin:/bin', 'HOME': '/tmp', 'TMPDIR': '/tmp',
           'LD_LIBRARY_PATH': str(LIBS / 'lib'), 'OMP_THREAD_LIMIT': '1', 'LANG': 'C.UTF-8'}
    try:
        result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=timeout, env=env, check=False)
    except subprocess.TimeoutExpired:
        raise Refused('timeout') from None
    require(result.returncode == 0, 'failed')


def ocr(image, folder, language, timeout=45):
    require(image.width * image.height <= MAX_PIXELS, 'limit')
    source = folder / 'page.png'
    image.convert('RGB').save(source)
    target = folder / 'recognized'
    require((LIBS / 'bin/tesseract').exists() and (LIBS / 'tessdata').is_dir(), 'ocr_unavailable')
    langs = {'pt': 'por', 'en': 'eng', 'auto': 'por+eng'}[language]
    run_native([str(LIBS / 'bin/tesseract'), str(source), str(target),
                '--tessdata-dir', str(LIBS / 'tessdata'), '-l', langs, '--psm', '3'], timeout)
    text = target.with_suffix('.txt')
    require(text.exists() and text.stat().st_size <= MAX_TEXT, 'limit')
    return text.read_text(encoding='utf-8').strip()


def safe_xml(xml):
    """Only UTF-8/ASCII XML without DTD or entities: no encoding trick can hide a statement from the check."""
    head = xml[:200]
    require(not xml.startswith((b'\xff\xfe', b'\xfe\xff', b'\x00\x00\xfe\xff', b'\xff\xfe\x00\x00')) and b'\x00' not in xml)
    match = re.match(rb'(?:\xef\xbb\xbf)?\s*<\?xml[^>]*?encoding\s*=\s*["\']([^"\']+)["\']', head)
    require(match is None or match.group(1).lower() in (b'utf-8', b'utf8', b'us-ascii', b'ascii'))
    require(b'<!DOCTYPE' not in xml and b'<!ENTITY' not in xml)

    def refuse(*_):
        raise Refused('unsupported')
    # Defense in depth: the parser itself refuses any DTD or entity declaration.
    parser = expat.ParserCreate()
    parser.StartDoctypeDeclHandler = refuse
    parser.EntityDeclHandler = refuse
    try:
        parser.Parse(xml, True)
    except expat.ExpatError:
        raise Refused('unsupported') from None


def docx_text(node):
    """Text of a paragraph: runs, tabs and line breaks, including hyperlinks and tracked insertions."""
    parts = []
    for item in node.iter():
        if item.tag == W + 't' and item.text:
            parts.append(item.text)
        elif item.tag == W + 'tab':
            parts.append('\t')
        elif item.tag in (W + 'br', W + 'cr'):
            parts.append('\n')
    return ''.join(parts)


def docx_elements(raw):
    """DOCX with the standard library only: ZIP limits, no DTD/entities, paragraphs, headers and tables."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
    except (zipfile.BadZipFile, OSError):
        raise Refused('unsupported') from None
    with archive:
        infos = archive.infolist()
        require(len(infos) <= MAX_DOCX_ENTRIES, 'limit')
        names = {info.filename: info for info in infos}
        require('[Content_Types].xml' in names and 'word/document.xml' in names)
        info = names['word/document.xml']
        require(info.file_size <= MAX_DOCX_XML, 'limit')
        with archive.open(info) as handle:
            xml = handle.read(MAX_DOCX_XML + 1)
    require(len(xml) <= MAX_DOCX_XML, 'limit')
    safe_xml(xml)
    try:
        root = ElementTree.fromstring(xml)
    except ElementTree.ParseError:
        raise Refused('unsupported') from None
    body = root.find(W + 'body')
    require(body is not None)
    for child in body:
        if child.tag == W + 'p':
            text = docx_text(child).strip()
            if not text:
                continue
            style = child.find(W + 'pPr/' + W + 'pStyle')
            style = style.get(W + 'val', '') if style is not None else ''
            match = re.fullmatch(r'(?i)heading\s*([1-9])', style)
            flat = text.replace('\n', ' ')
            if match or style.lower() == 'title':
                level = int(match.group(1)) if match else 1
                yield text, 'section_header', '#' * level + ' ' + flat
            elif child.find(W + 'pPr/' + W + 'numPr') is not None:
                yield text, 'list_item', '- ' + flat
            else:
                yield text, 'paragraph', text
        elif child.tag == W + 'tbl':
            rows = []
            for row in child.iter(W + 'tr'):
                cells = []
                for cell in row.findall(W + 'tc'):
                    paragraphs = [docx_text(p).strip() for p in cell.iter(W + 'p')]
                    cells.append(' '.join(t for t in paragraphs if t))
                if cells:
                    rows.append([c.replace('|', '\\|').replace('\n', ' ') for c in cells])
            if rows:
                width = max(len(r) for r in rows)
                rows = [r + [''] * (width - len(r)) for r in rows]
                lines = ['| ' + ' | '.join(rows[0]) + ' |', '|' + ' --- |' * width]
                lines += ['| ' + ' | '.join(r) + ' |' for r in rows[1:]]
                yield '\n'.join('\t'.join(r) for r in rows), 'table', '\n'.join(lines)


def parse_element(item):
    kind = item.get('type') or ('ocr_text' if item['method'] == 'ocr' else 'page_text')
    return {'index': item['index'], 'page': item.get('page'), 'type': kind, 'text': item['text'],
            'markdown': item.get('markdown', item['text']), 'method': item['method']}


def extract(raw, mime, mode, language, folder, parsing=False):
    segments = []
    total = 0
    encoded = 0
    deadline = clock() + TIME_BUDGET
    incomplete = None

    def add(text, method, **location):
        nonlocal total, encoded
        # Strip controls while preserving useful paragraph/tab boundaries.
        text = ''.join(c for c in text if c in '\n\t' or (ord(c) >= 32 and ord(c) != 127)).strip()
        if not text:
            return
        item = {'index': len(segments), 'text': text, 'method': method, **location}
        total += len(text.encode('utf-8'))
        if parsing:
            element = parse_element(item)
            total += len(element['markdown'].encode('utf-8'))
            if total > MAX_PARSE_TEXT:
                raise Stop('text limit exceeded', fromElement=len(segments))
            # Count JSON escapes, per-element metadata and the comma + space between elements.
            encoded += len(json.dumps(element, ensure_ascii=False).encode('utf-8')) + 2
            if encoded > MAX_PARSE_ELEMENTS_BYTES:
                raise Stop('text limit exceeded', fromElement=len(segments))
        require(total <= MAX_TEXT, 'limit')
        segments.append(item)

    try:
        extract_by_type(raw, mime, mode, language, folder, parsing, add, deadline)
    except Stop as stop:
        incomplete = stop.info
    result = {'segments': segments, 'extractorVersion': VERSION}
    if incomplete:
        result['incomplete'] = incomplete
    return result


def extract_by_type(raw, mime, mode, language, folder, parsing, add, deadline):
    if mime == 'application/pdf':
        require(mode in ['auto', 'ocr'] and raw.startswith(b'%PDF-'))
        import pypdfium2 as pdfium
        from pypdfium2.raw import FPDF_GetDocPermissions, FPDF_GetSecurityHandlerRevision
        try:
            pdf = pdfium.PdfDocument(raw)
        except Exception:
            raise Refused('unsupported') from None
        try:
            require(0 < len(pdf) <= 20, 'limit')
            require(FPDF_GetSecurityHandlerRevision(pdf) == -1)
            # Honor PDF extraction permission instead of bypassing an owner restriction.
            require(bool(FPDF_GetDocPermissions(pdf) & 0x10))
            for n in range(len(pdf)):
                page = pdf[n]
                try:
                    textpage = page.get_textpage()
                    try:
                        require(textpage.count_chars() <= MAX_TEXT, 'limit')
                        text = textpage.get_text_range().strip() if mode == 'auto' else ''
                    finally:
                        textpage.close()
                    if text:
                        add(text, 'embedded', page=n+1)
                    else:
                        width, height = page.get_size()
                        require(math.isfinite(width) and math.isfinite(height) and width > 0 and height > 0)
                        scale = min(160/72, math.sqrt(MAX_PIXELS / (width * height)) * 0.999)
                        require(scale >= 0.2, 'limit')
                        bitmap = page.render(scale=scale)
                        try:
                            image = bitmap.to_pil()
                            try:
                                remaining = deadline - clock()
                                if parsing and remaining < MIN_OCR_SECONDS:
                                    raise Stop('time budget exceeded', fromPage=n+1)
                                try:
                                    recognized = ocr(image, folder, language, min(45, remaining) if parsing else 45)
                                except Refused as error:
                                    if parsing and str(error) == 'timeout':
                                        raise Stop('time budget exceeded', fromPage=n+1) from None
                                    raise
                                add(recognized, 'ocr', page=n+1)
                            finally:
                                image.close()
                        finally:
                            bitmap.close()
                finally:
                    page.close()
        finally:
            pdf.close()
    elif mime in ['image/png', 'image/jpeg']:
        require(mode in ['auto', 'ocr'])
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = MAX_PIXELS
        try:
            with Image.open(io.BytesIO(raw)) as image:
                require(image.format == {'image/png': 'PNG', 'image/jpeg': 'JPEG'}[mime])
                require(image.width * image.height <= MAX_PIXELS, 'limit')
                require(getattr(image, 'n_frames', 1) == 1)
                add(ocr(image, folder, language), 'ocr', page=1)
        except (Image.DecompressionBombError, Image.DecompressionBombWarning):
            raise Refused('limit') from None
    elif mime == DOCX_MIME:
        # Word documents are only admitted by the document parsing job, never by media extraction.
        require(parsing and mode == 'auto')
        for text, kind, markdown in docx_elements(raw):
            add(text, 'docx', type=kind, markdown=markdown)
    elif mime in ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave']:
        require(not parsing and mode in ['auto', 'transcribe'])
        try:
            with wave.open(io.BytesIO(raw), 'rb') as audio:
                require(audio.getcomptype() == 'NONE' and audio.getnchannels() == 1 and
                        audio.getsampwidth() == 2 and audio.getframerate() == 16000)
                require(0 < audio.getnframes() <= 120*16000, 'limit')
                frames = audio.readframes(audio.getnframes())
                require(len(frames) == audio.getnframes()*2)
                duration = math.ceil(audio.getnframes()/16)
        except (wave.Error, EOFError):
            raise Refused('unsupported') from None
        source = folder / 'audio.wav'; source.write_bytes(raw)
        target = folder / 'speech'
        model = LIBS / 'models/tiny-q5_1.bin'
        require(hashlib.sha256(model.read_bytes()).hexdigest() == '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7', 'unavailable')
        run_native([str(LIBS / 'bin/whisper-cli'), '-m', str(model), '-f', str(source), '-l', language,
                    '-t', '1', '-p', '1', '-bs', '1', '-bo', '1', '-mc', '0', '-ng', '-nf', '-ojf', '-of', str(target)])
        output = target.with_suffix('.json')
        require(output.exists() and output.stat().st_size <= 2*1024*1024, 'limit')
        result = json.loads(output.read_text(encoding='utf-8'))
        for item in result['transcription']:
            start, end = item['offsets']['from'], item['offsets']['to']
            require(type(start) is int and type(end) is int and 0 <= start <= end and start < duration)
            # Whisper may align the last boundary to padded audio (12.406 s -> 12.700 s).
            # Preserve recognized text and bound its interval to the actual PCM frames.
            add(item['text'], 'asr', startMillis=start, endMillis=min(end, duration))
    else:
        raise Refused('unsupported')


def main():
    stream = sys.stdin.buffer
    header = stream.readline(16)
    require(header.endswith(b'\n') and header[:-1].isdigit())
    size = int(header)
    require(0 < size <= 65536, 'limit')
    payload = stream.read(size)
    require(len(payload) == size)
    job = json.loads(payload)
    parsing = job.get('source') == 'document-parsing-v1'
    require(job.get('v') == 1 and (parsing and job.get('entrypoint') == 'parse' or
            job.get('source') == 'media-extraction-v1' and job.get('entrypoint') == 'extract'))
    require(not job.get('secrets') and not job.get('inputs') and not job.get('udfs'))
    files = job.get('files', {})
    name = 'doc.dat' if parsing else 'media.dat'
    require(set(files) == {name} and type(files[name]) is int)
    require(0 < files[name] <= MAX_BYTES, 'limit')
    raw = stream.read(files[name])
    require(len(raw) == files[name])
    params = job['parameters']
    require(set(params) == {'mimeType', 'mode', 'language', 'sha256'})
    require(hashlib.sha256(raw).hexdigest() == params['sha256'])
    require(params['mode'] in ['auto', 'ocr', 'transcribe'] and params['language'] in ['pt', 'en', 'auto'])
    with tempfile.TemporaryDirectory(prefix='media-') as directory:
        result = extract(raw, params['mimeType'], params['mode'], params['language'], Path(directory), parsing)
    if not parsing:
        return result
    # Document parsing: one element per page or block, typed; the server keeps one table row per element.
    elements = [parse_element(item) for item in result['segments']]
    out = {'elements': elements, 'extractorVersion': PARSE_VERSION}
    if result.get('incomplete'):
        out['incomplete'] = result['incomplete']
    return out


if __name__ == '__main__':
    try:
        result = main()
    except Refused as error:
        result = {'extractionError': str(error)}
    except MemoryError:
        result = {'extractionError': 'limit'}
    except Exception:
        result = {'extractionError': 'failed'}
    # The dispatcher consumes this result in memory; private text never goes to a log sink.
    print(json.dumps({'v': 1, 'ok': True, 'result': result}, ensure_ascii=False), flush=True)
