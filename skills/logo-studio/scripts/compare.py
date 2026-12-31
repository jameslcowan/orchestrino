#!/usr/bin/env python3
"""Build an offline, source-blind comparison of trusted local logo artwork."""
import argparse
from base64 import b64encode
from html import escape
from pathlib import Path
from xml.etree import ElementTree


def embed(path, font=False):
    formats = {".woff2": "font/woff2"} if font else {".png": "image/png", ".svg": "image/svg+xml"}
    mime = formats.get(path.suffix.lower())
    if not mime or not path.is_file():
        raise ValueError(f"Expected a local {' or '.join(formats)} file, got {str(path)!r}")
    data = path.read_bytes()
    if mime == "image/svg+xml":
        if ElementTree.fromstring(data).tag not in ("svg", "{http://www.w3.org/2000/svg}svg"):
            raise ValueError(f"Expected SVG root in {str(path)!r}")
    elif not data.startswith(b"wOF2" if font else b"\x89PNG\r\n\x1a\n"):
        raise ValueError(f"Invalid {mime} header in {str(path)!r}")
    return f"url(data:{mime};base64,{b64encode(data).decode('ascii')})"


HEAD = """<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mark comparison</title>
<style>
* {box-sizing:border-box}
body {margin:3vw auto; width:min(94%,1080px); background:#efeeea; color:#191a1e; font:14px system-ui}
h1 {font-size:22px; margin-bottom:12px}
input {accent-color:#202021}
label {display:inline-block; padding:6px 14px 6px 3px; cursor:pointer}
article {margin:1.25rem auto; break-inside:avoid}
h2 {font-size:14px; font-weight:600; margin:0 0 8px}
.pair {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,390px),1fr))}
section {background:#fff; padding:28px 14px; text-align:center; --art:var(--light)}
section + section {color:#fff; background:#15161a; --art:var(--dark,var(--light))}
i {display:block; flex:none; width:var(--size); height:var(--size); background:var(--art) center/contain no-repeat}
.sizes,.lock {display:flex; align-items:center; justify-content:center}
.sizes {gap:24px; align-items:flex-end}
figure {margin:0; font:12px system-ui}
figure i {margin:0 auto 8px}
.lock {margin-top:28px; gap:12px; --size:1.1em; font:var(--weight) clamp(24px,8vw,36px)/1.15 var(--face); overflow-wrap:anywhere}
.hero {margin:0 auto 25px; --size:136px}
@media print {body {print-color-adjust:exact}}
"""


def page(args):
    styles, radios, rows = [HEAD], [], []
    styles.append(f':root{{--weight:{args.weight}}}')
    faces = [("System", "system-ui"), ("Serif", "serif"), ("Mono", "monospace")]
    if args.family:
        # Hex escapes keep arbitrary family names inside a CSS string.
        name = "".join(f"\\{ord(char):x} " for char in args.family)
        faces.insert(0, (args.family, f'"{name}",system-ui'))
    if args.woff2:
        styles.append(f'@font-face{{font-family:Proof;font-weight:1 1000;src:{embed(args.woff2, True)}}}')
        faces.insert(0, ("Embedded font", "Proof,system-ui"))
    for index, (label, face) in enumerate(faces):
        key = f"face{index}"
        styles.append(f'#{key}:checked ~ main{{--face:{face}}}')
        checked = "" if index else " checked"
        radios.append(f'<input type="radio" name="font" id="{key}"{checked}>'
                      f'<label for="{key}">{escape(label)}</label>')

    sizes = "".join(f'<figure><i style="--size:{px}px"></i>{px}</figure>' for px in (16, 24, 32))
    proof = (f'<section><i class="hero"></i><div class="sizes">{sizes}</div>'
             f'<div class="lock"><i></i><span dir="auto">{escape(args.name)}</span></div></section>')
    for index, path in enumerate(args.marks):
        art = f"--light:{embed(path)}"
        if args.dark and args.dark[index] != path:
            art += f";--dark:{embed(args.dark[index])}"
        rows.append(f'<article style="{art}"><h2>Option {index + 1:02}</h2>'
                    f'<div class="pair">{proof}{proof}</div></article>')
    return "\n".join([*styles, "</style><body><h1>Mark comparison</h1>", *radios,
                      "<main>", *rows, "</main></body></html>"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("marks", type=Path, nargs="+", help="SVG or PNG files, in display order")
    parser.add_argument("--dark", type=Path, nargs="+", help="Matching reverse versions in the same order")
    parser.add_argument("--name", required=True, help="Wordmark text")
    parser.add_argument("--weight", type=int, default=400, help="Trial font weight, 1 to 1000")
    parser.add_argument("--family", help="Installed font family")
    parser.add_argument("--woff2", type=Path, help="Single font file to embed")
    parser.add_argument("-o", "--output", type=Path, default=Path("comparison.html"))
    args = parser.parse_args()
    if not 1 <= args.weight <= 1000:
        parser.error("Font weight must be between 1 and 1000.")
    if args.dark and len(args.dark) != len(args.marks):
        parser.error("Provide one --dark file per mark, in matching order.")
    if args.output.suffix.lower() != ".html":
        parser.error("Use an .html output path.")
    try:
        html = page(args)
        with args.output.open("x", encoding="utf-8") as handle:
            handle.write(html)
    except (OSError, ValueError, ElementTree.ParseError, LookupError) as exc:
        parser.error(str(exc))
    for index, path in enumerate(args.marks, 1):
        print(f"Option {index:02}  {str(path)!r}")


if __name__ == "__main__":
    main()
