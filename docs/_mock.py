# Rewrites the built mock's root-relative links so it opens from disk (file://).
import re, pathlib
root = pathlib.Path("_mock")
for f in root.rglob("*.html"):
    depth = len(f.relative_to(root).parts) - 1
    up = "../" * depth or "./"
    def fix(m):
        attr, path, frag = m.group(1), m.group(2), m.group(3) or ""
        if path.endswith("/") or path == "":
            path += "index.html"
        return f'{attr}="{up}{path}{frag}"'
    s = re.sub(r'(href|src)="/(?!/)([^"#]*)(#[^"]*)?"', fix, f.read_text())
    f.write_text(s)
