"""media_worker `document-parsing-v1` (AIM-02) work tests: DOCX only with the default library, file failure, limits. The actual PDF

proof requires PDFium in the media package or in the isolated Python environment.
"""
import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def docx(body, extra=None, xml=None):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', '<Types/>')
        z.writestr('word/document.xml', xml or f'<?xml version="1.0"?><w:document {NS}><w:body>{body}</w:body></w:document>')
        for name, data in (extra or {}).items():
            z.writestr(name, data)
    return out.getvalue()


def docx_raw(xml_bytes):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', '<Types/>')
        z.writestr('word/document.xml', xml_bytes)
    return out.getvalue()


def para(text, style=None, numbered=False):
    props = (f'<w:pStyle w:val="{style}"/>' if style else '') + ('<w:numPr/>' if numbered else '')
    return f'<w:p><w:pPr>{props}</w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>'


def cell(text):
    return f'<w:tc>{para(text)}</w:tc>'


def run(raw, mime=DOCX, source='document-parsing-v1', entrypoint='parse', mode='auto', sha=None, name='doc.dat'):
    job = {'v': 1, 'source': source, 'entrypoint': entrypoint, 'secrets': {}, 'files': {name: len(raw)},
           'parameters': {'mimeType': mime, 'mode': mode, 'language': 'auto',
                          'sha256': sha or hashlib.sha256(raw).hexdigest()}}
    data = json.dumps(job).encode()
    done = subprocess.run([sys.executable, '-I', '-B', os.path.join(HERE, 'media_worker.py')],
                          input=str(len(data)).encode() + b'\n' + data + raw, capture_output=True, timeout=60)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)['result']


class DocumentParse(unittest.TestCase):
    def test_docx_paragraphs_headings_lists_and_tables(self):
        body = (para('Quarterly report', 'Heading1') + para('Revenue grew.') + para('First point', numbered=True) +
                '<w:tbl><w:tr>' + cell('Region') + cell('Total') + '</w:tr><w:tr>' + cell('North') + cell('10|20') +
                '</w:tr></w:tbl>' + para(''))
        result = run(docx(body))
        self.assertEqual(result['extractorVersion'], 'docparse-v1')
        kinds = [e['type'] for e in result['elements']]
        self.assertEqual(kinds, ['section_header', 'paragraph', 'list_item', 'table'])
        self.assertEqual(result['elements'][0]['markdown'], '# Quarterly report')
        self.assertEqual(result['elements'][2]['markdown'], '- First point')
        table = result['elements'][3]
        self.assertIsNone(table['page'])
        self.assertEqual(table['markdown'].splitlines()[0], '| Region | Total |')
        self.assertIn('10\\|20', table['markdown'])
        self.assertEqual([e['index'] for e in result['elements']], [0, 1, 2, 3])

    def test_corrupted_files_fail_alone_with_a_clear_code(self):
        self.assertEqual(run(b'PK\x03\x04 not a zip at all')['extractionError'], 'unsupported')
        self.assertEqual(run(docx('', xml='<w:document'))['extractionError'], 'unsupported')
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w') as z:
            z.writestr('other.txt', 'x')
        self.assertEqual(run(out.getvalue())['extractionError'], 'unsupported')

    def test_entities_are_refused(self):
        xml = f'<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa">]><w:document {NS}><w:body>{para("&a;")}</w:body></w:document>'
        self.assertEqual(run(docx('', xml=xml))['extractionError'], 'unsupported')

    def test_limits(self):
        # Text plus markdown above the budget: clean truncation with the elements already read, not a lost file.
        big = docx(para('x' * 1000, 'Heading1') * 600)
        result = run(big)
        self.assertEqual(result['incomplete']['error'], 'text limit exceeded')
        self.assertEqual(result['incomplete']['fromElement'], len(result['elements']))
        self.assertTrue(0 < len(result['elements']) < 600)
        self.assertLess(len(json.dumps(result, ensure_ascii=False).encode()), 1024 * 1024)
        many = docx(para('ok'), extra={f'f{i}.txt': 'x' for i in range(2100)})
        self.assertEqual(run(many)['extractionError'], 'limit')
        huge = docx('', xml='<w:document ' + NS + '><w:body>' + ' ' * (9 * 1024 * 1024) + '</w:body></w:document>')
        self.assertEqual(run(huge)['extractionError'], 'limit')

    def test_entities_in_other_encodings_are_refused(self):
        text = f'<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa">]><w:document {NS}><w:body>{para("&a;")}</w:body></w:document>'
        import codecs
        for raw in (codecs.BOM_UTF16_LE + text.encode('utf-16-le'), codecs.BOM_UTF16_BE + text.encode('utf-16-be'),
                    codecs.BOM_UTF32_LE + text.encode('utf-32-le'), text.encode('utf-16-le')):
            self.assertEqual(run(docx_raw(raw))['extractionError'], 'unsupported')
        declared = text.replace('version="1.0"', 'version="1.0" encoding="UTF-16"')
        self.assertEqual(run(docx_raw(declared.encode()))['extractionError'], 'unsupported')
        # The parser refuses entities even when a declaration is not found by the textual check.
        self.assertEqual(run(docx_raw(text.replace('<!DOCTYPE', '<!DOCTYPE').encode()))['extractionError'], 'unsupported')

    def test_docx_is_not_admitted_by_media_extraction(self):
        raw = docx(para('hello'))
        result = run(raw, source='media-extraction-v1', entrypoint='extract', name='media.dat')
        self.assertEqual(result['extractionError'], 'unsupported')

    def test_wrong_hash_and_unknown_type_are_refused(self):
        raw = docx(para('hello'))
        self.assertIn('extractionError', run(raw, sha='0' * 64))
        self.assertEqual(run(b'plain text', mime='text/plain')['extractionError'], 'unsupported')

    def test_short_docx_elements_keep_the_response_within_the_output_limit(self):
        result = run(docx(para('a') * 12000))
        count = len(result['elements'])
        self.assertTrue(0 < count < 12000)
        self.assertEqual(result['incomplete'], {'error': 'text limit exceeded', 'fromElement': count})
        frame = json.dumps({'v': 1, 'ok': True, 'result': result}, ensure_ascii=False) + '\n'
        self.assertLess(len(frame.encode()), 1024 * 1024)

    def test_pdf_text_and_ocr_count_the_markdown_copy_but_media_does_not(self):
        from unittest.mock import patch
        sys.path.insert(0, HERE)
        import media_worker as worker

        def pages(raw, mime, mode, language, folder, parsing, add, deadline):
            for page in range(1, 21):
                add('"' * (24 * 1024), 'embedded' if page % 2 else 'ocr', page=page)

        with patch.object(worker, 'extract_by_type', pages):
            args = (b'', 'application/pdf', 'auto', 'pt', None)
            result = worker.extract(*args, parsing=True)
            self.assertEqual(len(result['segments']), 8)
            self.assertEqual(result['incomplete'], {'error': 'text limit exceeded', 'fromElement': 8})
            self.assertEqual(len(worker.extract(*args)['segments']), 20)

    @unittest.skipUnless(os.path.isdir('/opt/datacube-media-libs/python/pypdfium2') or
                         importlib.util.find_spec('pypdfium2'), 'PDFium ausente')
    def test_text_pdf_page_elements(self):
        objects = [b'<< /Type /Catalog /Pages 2 0 R >>', b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
                   b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
                   b'<< /Length 44 >>\nstream\nBT /F1 18 Tf 10 50 Td (Hello Datacube) Tj ET\nendstream',
                   b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
        pdf, offsets = b'%PDF-1.4\n', []
        for n, body in enumerate(objects, 1):
            offsets.append(len(pdf))
            pdf += f'{n} 0 obj\n'.encode() + body + b'\nendobj\n'
        xref = len(pdf)
        pdf += f'xref\n0 {len(objects) + 1}\n0000000000 65535 f \n'.encode()
        pdf += b''.join(f'{o:010d} 00000 n \n'.encode() for o in offsets)
        pdf += f'trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
        result = run(pdf, mime='application/pdf')
        self.assertEqual(result['elements'][0]['page'], 1)
        self.assertEqual(result['elements'][0]['type'], 'page_text')
        self.assertIn('Hello Datacube', result['elements'][0]['text'])


class FakeClock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class TimeBudget(unittest.TestCase):
    """OCR time budget with an injected clock and a fake PDF engine: pages already read are kept."""

    def test_pages_read_are_returned_and_the_rest_is_reported(self):
        import types
        sys.path.insert(0, HERE)
        import media_worker as worker
        from pathlib import Path
        clock = FakeClock()

        class Bitmap:
            def to_pil(self):
                return types.SimpleNamespace(close=lambda: None)

            def close(self):
                pass

        class TextPage:
            def count_chars(self):
                return 0

            def get_text_range(self):
                return ''

            def close(self):
                pass

        class Page:
            def get_textpage(self):
                return TextPage()

            def get_size(self):
                return (100, 100)

            def render(self, scale):
                return Bitmap()

            def close(self):
                pass

        class Pdf:
            def __len__(self):
                return 20

            def __getitem__(self, n):
                return Page()

            def close(self):
                pass

        fake = types.ModuleType('pypdfium2')
        fake.PdfDocument = lambda raw: Pdf()
        raw_mod = types.ModuleType('pypdfium2.raw')
        raw_mod.FPDF_GetDocPermissions = lambda pdf: 0xFFFF
        raw_mod.FPDF_GetSecurityHandlerRevision = lambda pdf: -1
        seen = []

        def fake_ocr(image, folder, language, timeout=45):
            seen.append(timeout)
            clock.now += 45
            return 'page text'

        saved = (worker.clock, worker.ocr, sys.modules.get('pypdfium2'), sys.modules.get('pypdfium2.raw'))
        worker.clock, worker.ocr = clock, fake_ocr
        sys.modules['pypdfium2'], sys.modules['pypdfium2.raw'] = fake, raw_mod
        try:
            result = worker.extract(b'%PDF-1.4', 'application/pdf', 'auto', 'auto', Path('.'), True)
        finally:
            worker.clock, worker.ocr = saved[0], saved[1]
            for name, value in (('pypdfium2', saved[2]), ('pypdfium2.raw', saved[3])):
                if value is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = value
        self.assertEqual(len(result['segments']), 4)
        self.assertEqual(result['incomplete'], {'error': 'time budget exceeded', 'fromPage': 5})
        self.assertTrue(all(t <= 45 for t in seen) and seen[3] == 15)
        self.assertLessEqual(worker.TIME_BUDGET, 150)


if __name__ == '__main__':
    unittest.main()
