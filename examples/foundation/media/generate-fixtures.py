"""Generate fictional document fixtures; requires reportlab and Poppler, never runs in a production job."""
import argparse
from pathlib import Path
import subprocess
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import Paragraph
from reportlab.pdfgen import canvas


def generate(output: Path, renderer: str):
    output.mkdir(parents=True, exist_ok=True)
    digital = output / 'historical-note-example.pdf'
    scan = output / 'historical-note-scan-example.pdf'
    page = canvas.Canvas(str(digital), pagesize=A4, invariant=1)
    page.setTitle('Fictional foundation archive note')
    page.setAuthor('Fictional foundation sample')
    width, height = A4
    page.setFillColor(colors.HexColor('#F7F5ED'))
    page.rect(0, 0, width, height, fill=1, stroke=0)
    page.setFillColor(colors.HexColor('#20312A'))
    page.setFont('Helvetica-Bold', 11)
    page.drawString(64, height-66, 'FICTIONAL FOUNDATION SAMPLE')
    page.setFont('Helvetica-Bold', 25)
    page.drawString(64, height-110, 'Nota de acervo - exemplo')
    style = ParagraphStyle('body', fontName='Helvetica', fontSize=13, leading=21, textColor=colors.HexColor('#1A211D'))
    paragraphs = [
        'Documento EX-D001 | Item EX-I001 | Data ficticia: 1 de outubro de 2026.',
        'O medidor de agua de latao foi registrado no acervo e esta guardado na reserva EX-U01. '
        'A pesquisa educacional esta autorizada neste exemplo. O emprestimo do item e a cessao de imagem precisam de aprovacao separada.',
        'Este documento e inteiramente ficticio. Nao representa pessoa, instituicao, acervo, autorizacao ou medicao real.',
    ]
    y = height-155
    for text in paragraphs:
        block = Paragraph(text, style)
        _, block_height = block.wrap(width-128, height)
        block.drawOn(page, 64, y-block_height)
        y -= block_height+26
    page.setFont('Helvetica', 10)
    page.drawString(64, 52, 'Example only - EX-D001 - Page 1 / 1')
    page.showPage()
    page.save()
    image_prefix = output / 'historical-note-image-example'
    subprocess.run([renderer, '-singlefile', '-r', '160', '-png', str(digital), str(image_prefix)], check=True, timeout=60)
    image = image_prefix.with_suffix('.png')
    scanned = canvas.Canvas(str(scan), pagesize=A4, invariant=1)
    scanned.setTitle('Fictional foundation raster-only archive note')
    scanned.setAuthor('Fictional foundation sample')
    scanned.drawImage(str(image), 0, 0, width=width, height=height)
    scanned.showPage()
    scanned.save()
    print('Created two one-page fictional PDFs and their raster image.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=Path(__file__).parent)
    parser.add_argument('--pdftoppm', default='pdftoppm')
    args = parser.parse_args()
    generate(args.output, args.pdftoppm)
