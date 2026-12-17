"""Bounded OOXML text views. Read only saved values, never evaluate formulas."""

import io
import posixpath
import re
import zipfile
from xml.etree import ElementTree as ET

from .store import check

FORMATS = {".docx", ".pptx", ".xlsx"}
LIMIT = 150_000


def strings(node):
    return "".join(t.text or "" for t in node.iterfind(".//{*}t"))


def worksheet(root, shared):
    for row in root.iterfind(".//{*}sheetData/{*}row"):
        for cell in row.findall("{*}c"):
            kind = cell.get("t")
            value = cell.findtext("{*}v", "")
            if kind == "s":
                value = (
                    shared[int(value)]
                    if value.isdecimal() and len(value) < 9 and int(value) < len(shared)
                    else "（字符串缺失）"
                )
            elif kind == "inlineStr":
                value = strings(cell)
            elif kind == "b":
                value = {"1": "是", "0": "否"}.get(value, value)
            if cell.find("{*}f") is not None:
                value = (value + "（缓存值）") if value else "（公式无缓存值）"
            if value:
                yield f"{cell.get('r', '')} {value}\t"
        yield "\n"


def word(root):
    for paragraph in root.iterfind(".//{*}p"):
        for elem in paragraph.iter():
            tag = elem.tag.split("}")[-1]
            if tag == "t":
                yield elem.text or ""
            elif tag == "br":
                yield "\f" if "page" in elem.attrib.values() else "\n"
            elif tag == "tab":
                yield "\t"
        yield "\n"


def inspect(raw, ext):
    sections = []
    room = LIMIT
    limited = False

    def add(label, chunks):
        nonlocal room, limited
        if room <= 0 or len(sections) >= 500:
            limited = True
            return
        parts = []
        for text in chunks:
            parts.append(text[:room])
            if len(text) > room:
                room = 0
                limited = True
                break
            room -= len(text)
        sections.append({"label": label[:140], "text": "".join(parts).strip()})

    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names = set(z.namelist())
        size = 0

        def xml(path):
            nonlocal size
            size += z.getinfo(path).file_size
            check(size <= 8 * 1024 * 1024, "文档展开后过大")
            content = z.read(path)
            check(
                b"<!DOCTYPE" not in content and b"\0" not in content, "无法处理该文档"
            )
            return ET.fromstring(content)

        def ordered(index, node, pattern):
            # Presentation order and sheet names come from package relationships.
            paths = {name for name in names if re.fullmatch(pattern, name)}
            folder, base = posixpath.split(index)
            rels = f"{folder}/_rels/{base}.rels"
            if index in names and rels in names:
                targets = {
                    r.get("Id"): posixpath.normpath(
                        posixpath.join(folder, r.get("Target", ""))
                    ).lstrip("/")
                    for r in xml(rels)
                    if r.get("TargetMode") != "External"
                }
                for entry in xml(index).iterfind(".//{*}" + node):
                    rid = next(
                        (v for k, v in entry.attrib.items() if k.endswith("}id")), None
                    )
                    path = targets.get(rid)
                    if path in paths:
                        paths.remove(path)
                        yield path, entry.get("name", "")
            for path in sorted(
                paths, key=lambda p: int(re.search(r"(\d+)\.xml$", p)[1])
            ):
                yield path, ""

        if ext == ".docx" and "word/document.xml" in names:
            for n, chunk in enumerate(
                "".join(word(xml("word/document.xml"))).split("\f"), 1
            ):
                add(f"正文 {n}", [chunk])
                if limited:
                    break
        elif ext == ".xlsx":
            key = "xl/sharedStrings.xml"
            shared = (
                [strings(si) for si in xml(key).findall("{*}si")]
                if key in names
                else []
            )
            for n, (path, label) in enumerate(
                ordered("xl/workbook.xml", "sheet", r"xl/worksheets/sheet\d+\.xml"), 1
            ):
                add(label or f"工作表 {n}", worksheet(xml(path), shared))
                if limited:
                    break
        elif ext == ".pptx":
            for n, (path, _) in enumerate(
                ordered("ppt/presentation.xml", "sldId", r"ppt/slides/slide\d+\.xml"), 1
            ):
                add(
                    f"幻灯片 {n}",
                    (strings(p) + "\n" for p in xml(path).iterfind(".//{*}p")),
                )
                if limited:
                    break
    check(sections, "未找到可读的文档内容，请下载原件", 422)
    text = "\n".join(s["text"] for s in sections)
    return {
        "text": text[:LIMIT],
        "pages": len(sections),
        "sections": sections,
        "limited": limited or len(text) > LIMIT,
    }
