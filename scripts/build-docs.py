#!/usr/bin/env python3
"""Create the HTML documentation in docs/html from the Markdown files.

Supports the Markdown used in those files: headings, paragraphs, lists, tables, quotes,
code blocks, images, links, bold, italic and inline code.
"""

from __future__ import annotations

import html
import re
import sys
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent / "docs"
OUT = DOCS / "html"
PAGES = (
    ("DOCUMENTATION.md", "user-guide.html", "User guide"),
    ("TECHNICAL.md", "technical.html", "Technical documentation"),
)
LINKS = {source: target for source, target, _ in PAGES}
BLOCK_START = re.compile(r"#{1,6} |```|\||> |[-*] |\d+\. |!\[")

CSS = """
:root{color-scheme:light dark;--bg:#fbfcfe;--side:#f1f4f9;--card:#fff;--text:#1a2233;--soft:#53607a;--line:#d9dfea;--accent:#2f5bd0;--tint:#eaf0ff;--code:#eef1f7}
@media(prefers-color-scheme:dark){:root{--bg:#0f131b;--side:#141923;--card:#171d28;--text:#e8ecf4;--soft:#a5afc3;--line:#2b3445;--accent:#8fb0ff;--tint:#1b2540;--code:#1c2331}}
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:24px}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}
a{color:var(--accent);text-underline-offset:3px}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:3px}
.skip{position:absolute;left:-999px}.skip:focus{left:12px;top:12px;background:var(--card);padding:8px 12px;z-index:2}
.layout{display:grid;grid-template-columns:290px minmax(0,1fr);min-height:100vh}
.side{background:var(--side);border-right:1px solid var(--line);padding:28px 20px;position:sticky;top:0;height:100vh;overflow-y:auto}
.brand{display:block;margin-bottom:18px;font-size:20px;font-weight:700;color:var(--text);text-decoration:none}
.side ul{list-style:none;margin:0;padding:0}
.side li a{display:block;padding:5px 10px;border-radius:6px;color:var(--soft);text-decoration:none;font-size:14px;line-height:1.4}
.side li a:hover{color:var(--text);background:var(--tint)}
.side li a[aria-current]{color:var(--accent);background:var(--tint);font-weight:600}
.pages{padding-bottom:16px!important;margin-bottom:16px!important;border-bottom:1px solid var(--line)}
.toc ul a{padding-left:24px;font-size:13px}
main{padding:52px clamp(20px,5vw,72px) 96px;max-width:1020px;width:100%}
h1,h2,h3{line-height:1.25;text-wrap:balance}
h1{font-size:38px;letter-spacing:-.02em;margin:0 0 20px}
h2{font-size:26px;margin:60px 0 16px;padding-top:26px;border-top:1px solid var(--line)}
h3{font-size:19px;margin:36px 0 10px}
p,ul,ol,blockquote{max-width:74ch}
li{margin:5px 0}
code{font:.88em/1.5 "Cascadia Code",Consolas,monospace;background:var(--code);padding:2px 5px;border-radius:4px;overflow-wrap:anywhere}
pre{background:var(--code);border:1px solid var(--line);border-radius:8px;padding:16px;overflow-x:auto}
pre code{background:none;padding:0;overflow-wrap:normal}
.table{overflow-x:auto;margin:20px 0;border:1px solid var(--line);border-radius:8px;background:var(--card)}
table{border-collapse:collapse;width:100%;font-size:14.5px;line-height:1.5}
th,td{text-align:left;vertical-align:top;padding:10px 14px;border-bottom:1px solid var(--line)}
th{background:var(--side);font-weight:600}
tr:last-child td{border-bottom:0}
td{min-width:120px}
blockquote{margin:22px 0;padding:12px 18px;background:var(--tint);border-radius:8px}
blockquote p{margin:0}
figure{margin:28px 0}
figure img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:10px}
figcaption{color:var(--soft);font-size:14px;margin-top:8px}
@media(max-width:860px){.layout{display:block}.side{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line)}.toc ul{display:none}main{padding-top:32px}h1{font-size:30px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
@media print{.side,.skip{display:none}.layout{display:block}main{max-width:none;padding:0}h2{break-after:avoid}figure,tr{break-inside:avoid}}
"""

SCRIPT = """
const links=new Map([...document.querySelectorAll('.toc a')].map(a=>[a.hash.slice(1),a]));
const seen=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){links.forEach(a=>a.removeAttribute('aria-current'));links.get(e.target.id)?.setAttribute('aria-current','true')}},{rootMargin:'0px 0px -75% 0px'});
document.querySelectorAll('h2[id],h3[id]').forEach(h=>seen.observe(h));
"""


def slug(text: str) -> str:
    """Return the same anchor that GitHub creates for a heading."""
    return re.sub(r"[^\w\- ]", "", text.replace("`", "").lower()).replace(" ", "-")


def link(target: str) -> str:
    if re.match(r"(https?:|#)", target):
        return target
    name, _, anchor = target.partition("#")
    return LINKS.get(name, "../" + name) + (f"#{anchor}" if anchor else "")


def inline(text: str) -> str:
    codes: list[str] = []

    def keep(match: re.Match[str]) -> str:
        codes.append(f"<code>{html.escape(match[1], quote=False)}</code>")
        return f"\0{len(codes) - 1}\0"

    text = html.escape(re.sub(r"`([^`]+)`", keep, text), quote=False)
    text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", lambda m: f'<a href="{html.escape(link(m[2]))}">{m[1]}</a>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"\*([^*\s](?:[^*]*[^*\s])?)\*", r"<em>\1</em>", text)
    return re.sub(r"\0(\d+)\0", lambda m: codes[int(m[1])], text)


def cells(row: str) -> list[str]:
    parts = re.split(r"(?<!\\)\|(?=(?:[^`]*`[^`]*`)*[^`]*$)", row.strip().strip("|"))
    return [inline(part.strip().replace("\\|", "|")) for part in parts]


def convert(source: str) -> tuple[str, list[tuple[int, str, str]]]:
    lines = source.splitlines()
    out: list[str] = []
    headings: list[tuple[int, str, str]] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip() or line.strip() == "---":
            i += 1
        elif line.startswith("```"):
            end = lines.index("```", i + 1)
            out.append(f"<pre tabindex=\"0\"><code>{html.escape(chr(10).join(lines[i + 1:end]), quote=False)}</code></pre>")
            i = end + 1
        elif match := re.match(r"(#{1,6}) (.+)", line):
            level, anchor = len(match[1]), slug(match[2])
            headings.append((level, anchor, inline(match[2])))
            out.append(f'<h{level} id="{anchor}">{inline(match[2])}</h{level}>')
            i += 1
        elif match := re.fullmatch(r"!\[([^\]]*)\]\(([^)]+)\)", line.strip()):
            alt = html.escape(match[1])
            out.append(f'<figure><img src="{link(match[2])}" alt="{alt}" loading="lazy"><figcaption>{alt}</figcaption></figure>')
            i += 1
        elif line.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append(cells(lines[i]))
                i += 1
            head = "".join(f'<th scope="col">{cell}</th>' for cell in rows[0])
            body = "".join("<tr>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>" for row in rows[2:])
            out.append(f'<div class="table" tabindex="0"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>')
        elif line.startswith("> "):
            quote = []
            while i < len(lines) and lines[i].startswith(">"):
                quote.append(lines[i].lstrip("> "))
                i += 1
            out.append(f"<blockquote><p>{inline(' '.join(quote))}</p></blockquote>")
        elif match := re.match(r"([-*]|\d+\.) ", line):
            tag = "ul" if match[1] in "-*" else "ol"
            items = []
            while i < len(lines) and (item := re.match(r"(?:[-*]|\d+\.) (.+)", lines[i])):
                items.append(f"<li>{inline(item[1])}</li>")
                i += 1
            out.append(f"<{tag}>{''.join(items)}</{tag}>")
        else:
            text = [line]
            i += 1
            while i < len(lines) and lines[i].strip() and not BLOCK_START.match(lines[i]):
                text.append(lines[i])
                i += 1
            out.append(f"<p>{inline(' '.join(text))}</p>")
    return "\n".join(out), headings


def contents(headings: list[tuple[int, str, str]]) -> str:
    sections: list[tuple[str, list[str]]] = []
    for level, anchor, text in headings:
        entry = f'<a href="#{anchor}">{text}</a>'
        if level == 2:
            sections.append((entry, []))
        elif level == 3 and sections:
            sections[-1][1].append(f"<li>{entry}</li>")
    return "\n".join(f"<li>{entry}{'<ul>' + ''.join(sub) + '</ul>' if sub else ''}</li>" for entry, sub in sections)


def page(target: str, title: str, body: str, headings: list[tuple[int, str, str]]) -> str:
    pages = "".join(
        f'<li><a href="{name}"{" aria-current=" + chr(34) + "page" + chr(34) if name == target else ""}>{label}</a></li>'
        for _, name, label in PAGES
    )
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · Agentorium</title>
<link rel="icon" href="../../static/icon.ico">
<style>{CSS}</style>
</head>
<body>
<a class="skip" href="#content">Skip to content</a>
<div class="layout">
<nav class="side" aria-label="Documentation">
<a class="brand" href="user-guide.html">Agentorium</a>
<ul class="pages">{pages}</ul>
<ul class="toc">{contents(headings)}</ul>
</nav>
<main id="content">
{body}
</main>
</div>
<script>{SCRIPT}</script>
</body>
</html>
"""


def main() -> int:
    check = "--check" in sys.argv[1:]
    stale = []
    OUT.mkdir(exist_ok=True)
    for source, target, title in PAGES:
        body, headings = convert((DOCS / source).read_text(encoding="utf-8"))
        text = page(target, title, body, headings)
        path = OUT / target
        if path.is_file() and path.read_text(encoding="utf-8") == text:
            continue
        stale.append(target)
        if not check:
            path.write_text(text, encoding="utf-8", newline="\n")
    print(("Out of date: " if check else "Written: ") + ", ".join(stale) if stale else "The HTML pages are up to date.")
    return 1 if check and stale else 0


if __name__ == "__main__":
    raise SystemExit(main())
