"""Rebuild the original, two-chapter EPUB used to demonstrate 鱼悦读."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile
from xml.sax.saxutils import escape

app = Path(__file__).resolve().parents[1] / "app"
chapters = [
    ("热闹如何变成利润", [
        "一条街上的咖啡店越来越热闹。来买咖啡的人多了，新店也陆续开张。街道看起来比从前繁荣，每一家店的账本却可能讲着不同的故事。",
        "市场扩大了，却未必提高企业的利润。",
        "要理解其中的变化，还需要看看店铺增加了多少。顾客会比较价格，也会在意距离、口味和服务，最后走进其中一家店。",
        "对于经营者来说，接待更多顾客只是其中一步。他还需要支付租金、原料和人工，才能知道一天结束时真正留下了多少。",
    ]),
    ("选择的另一面", [
        "一天只有二十四小时。即使两件想做的事都不需要花钱，我们也常常只能选其中一件。",
        "机会成本是做出一个选择时，放弃的最佳替代方案所能带来的价值。",
        "用这个概念看待时间，会让一些表面上免费的安排显出它们的代价。理解代价后，我们仍然可以选择自己更看重的事情。",
    ]),
]

def xhtml(title, body):
    return f'''<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">
<head><title>{escape(title)}</title></head><body>{body}</body></html>'''

with ZipFile(app / "sample.epub", "w", ZIP_DEFLATED) as book:
    book.writestr("mimetype", "application/epub+zip", ZIP_STORED)
    book.writestr("META-INF/container.xml", '''<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>''')
    book.writestr("book.opf", '''<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="zh-CN">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:easy2read:sample</dc:identifier>
<dc:title>读懂一句话</dc:title><dc:creator>鱼悦读 · Joyfin</dc:creator><dc:language>zh-CN</dc:language>
<meta property="dcterms:modified">2026-11-12T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="first" href="first.xhtml" media-type="application/xhtml+xml"/>
<item id="second" href="second.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="first"/><itemref idref="second"/></spine></package>''')
    nav = "".join(f'<li><a href="{name}.xhtml">{escape(title)}</a></li>'
                  for name, (title, _) in zip(("first", "second"), chapters))
    book.writestr("nav.xhtml", xhtml("目录", f'<nav epub:type="toc"><ol>{nav}</ol></nav>'))
    for name, (title, paragraphs) in zip(("first", "second"), chapters):
        prose = "".join(f"<p>{escape(paragraph)}</p>" for paragraph in paragraphs)
        book.writestr(f"{name}.xhtml", xhtml(title, f"<h1>{escape(title)}</h1>{prose}"))
