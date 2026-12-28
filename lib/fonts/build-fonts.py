#!/usr/bin/env python3
"""Regenerate the committed font files in lib/fonts/files/, the licence texts in
lib/fonts/licenses/ and lib/fonts/README.md.

Why this exists. `next/font/local` emits one @font-face per file and cannot attach
a unicode-range to it, so the per-script files that npm packages such as
`@fontsource-variable/inter` ship (latin, cyrillic, ...) cannot sit side by side in
one family. This script builds ONE file per family that holds the glyphs of the
fontsource `latin` + `cyrillic` subsets:

  1. take the variable TTF from the google/fonts repository, pinned to a commit;
  2. take the glyph coverage from the fontsource-variable `latin` and `cyrillic`
     `wght` files of the pinned package version (read from the files, never typed);
  3. subset the TTF to that coverage, pin every axis except `wght` to its default
     (this is what the Google Fonts CSS API serves when only a weight is asked for),
     write woff2;
  4. verify the result against the fontsource files: same `wght` axis, same glyph
     coverage, same advance widths and glyph bounding boxes (within two font units of rounding)
     at three weights.

Run (needs `pip install fonttools brotli`, and `npm` + network):
    python3 lib/fonts/build-fonts.py --check      # verify the committed files only
    python3 lib/fonts/build-fonts.py --write      # rebuild files, licences, README

The @fontsource-variable packages are a download source for this script only; they
are not dependencies of the project.
"""

import argparse
import hashlib
import subprocess
import sys
import tarfile
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

HERE = Path(__file__).resolve().parent
GF_SHA = "d50d12f162efc7bde4ce60f64b03949c56c9f317"  # google/fonts commit
GF_RAW = f"https://raw.githubusercontent.com/google/fonts/{GF_SHA}"

# slug, google/fonts directory, TTF file name, licence file, fontsource package, version
FAMILIES = [
    ("geist", "ofl/geist", "Geist[wght].ttf", "OFL.txt", "geist", "6.0.1"),
    ("geist-mono", "ofl/geistmono", "GeistMono[wght].ttf", "OFL.txt", "geist-mono", "6.0.1"),
    ("inter", "ofl/inter", "Inter[opsz,wght].ttf", "OFL.txt", "inter", "6.0.1"),
    ("noto-sans", "ofl/notosans", "NotoSans[wdth,wght].ttf", "OFL.txt", "noto-sans", "6.0.1"),
    ("nunito-sans", "ofl/nunitosans", "NunitoSans[YTLC,opsz,wdth,wght].ttf", "OFL.txt", "nunito-sans", "6.0.1"),
    ("figtree", "ofl/figtree", "Figtree[wght].ttf", "OFL.txt", "figtree", "6.0.0"),
    ("roboto", "ofl/roboto", "Roboto[wdth,wght].ttf", "OFL.txt", "roboto", "6.0.1"),
    ("raleway", "ofl/raleway", "Raleway[wght].ttf", "OFL.txt", "raleway", "6.0.1"),
    ("dm-sans", "ofl/dmsans", "DMSans[opsz,wght].ttf", "OFL.txt", "dm-sans", "6.0.1"),
    ("public-sans", "ofl/publicsans", "PublicSans[wght].ttf", "OFL.txt", "public-sans", "6.0.1"),
    ("outfit", "ofl/outfit", "Outfit[wght].ttf", "OFL.txt", "outfit", "6.0.0"),
    ("manrope", "ofl/manrope", "Manrope[wght].ttf", "OFL.txt", "manrope", "6.0.0"),
    ("space-grotesk", "ofl/spacegrotesk", "SpaceGrotesk[wght].ttf", "OFL.txt", "space-grotesk", "6.0.1"),
    ("montserrat", "ofl/montserrat", "Montserrat[wght].ttf", "OFL.txt", "montserrat", "6.0.1"),
    ("ibm-plex-sans", "ofl/ibmplexsans", "IBMPlexSans[wdth,wght].ttf", "OFL.txt", "ibm-plex-sans", "6.0.1"),
    ("source-sans-3", "ofl/sourcesans3", "SourceSans3[wght].ttf", "OFL.txt", "source-sans-3", "6.0.1"),
    ("instrument-sans", "ofl/instrumentsans", "InstrumentSans[wdth,wght].ttf", "OFL.txt", "instrument-sans", "6.0.0"),
    ("jetbrains-mono", "ofl/jetbrainsmono", "JetBrainsMono[wght].ttf", "OFL.txt", "jetbrains-mono", "6.0.1"),
    ("lora", "ofl/lora", "Lora[wght].ttf", "OFL.txt", "lora", "6.0.1"),
    ("merriweather", "ofl/merriweather", "Merriweather[opsz,wdth,wght].ttf", "OFL.txt", "merriweather", "6.0.1"),
    ("roboto-slab", "apache/robotoslab", "RobotoSlab[wght].ttf", "LICENSE.txt", "roboto-slab", "6.0.1"),
    ("playfair-display", "ofl/playfairdisplay", "PlayfairDisplay[wght].ttf", "OFL.txt", "playfair-display", "6.0.1"),
]
# Axes pinned to a value other than the font default, to match what the Google Fonts
# CSS API serves (found by comparing advance widths with the fontsource file).
PIN_OVERRIDES = {"dm-sans": {"opsz": 14}}
SUBSETS = ("latin", "cyrillic")  # fontsource subset names that are merged into one file


def fetch(url: str, dest: Path) -> Path:
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url, timeout=120) as r:
            dest.write_bytes(r.read())
    return dest


def fontsource_dir(work: Path, pkg: str, version: str) -> Path:
    out = work / f"fs-{pkg}-{version}"
    if not (out / "package").exists():
        out.mkdir(parents=True)
        subprocess.run(
            ["npm", "pack", f"@fontsource-variable/{pkg}@{version}", "--silent"],
            cwd=out, check=True, capture_output=True,
        )
        with tarfile.open(next(out.glob("*.tgz"))) as t:
            t.extractall(out, filter="data")
    return out / "package"


def cmap_of(path: Path) -> dict:
    return TTFont(path).getBestCmap()


def wght_axis(font: TTFont):
    for a in font["fvar"].axes:
        if a.axisTag == "wght":
            return (a.minValue, a.defaultValue, a.maxValue)
    raise SystemExit(f"no wght axis in {font}")


def build(slug, gf_dir, ttf, work, fs_pkg_dir, pkg) -> bytes:
    src = fetch(f"{GF_RAW}/{gf_dir}/{urllib.parse.quote(ttf)}", work / "gf" / slug / ttf)
    unicodes = set()
    for sub in SUBSETS:
        f = fs_pkg_dir / "files" / f"{pkg}-{sub}-wght-normal.woff2"
        if f.exists():
            unicodes |= set(cmap_of(f))
    font = TTFont(src)
    opts = subset.Options()
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.name_languages = ["*"]
    opts.name_legacy = True
    opts.notdef_outline = True
    opts.glyph_names = False
    opts.drop_tables += ["DSIG"]
    s = subset.Subsetter(opts)
    s.populate(unicodes=sorted(unicodes))
    s.subset(font)
    pins = {a.axisTag: PIN_OVERRIDES.get(slug, {}).get(a.axisTag) for a in font["fvar"].axes if a.axisTag != "wght"}
    if pins:
        font = instancer.instantiateVariableFont(font, pins, inplace=True)
    font.flavor = "woff2"
    tmp = work / "out" / f"{slug}.woff2"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    font.save(tmp)
    return tmp.read_bytes()


def static_metrics(path_or_font, wght: float, cps) -> dict:
    font = TTFont(path_or_font) if not isinstance(path_or_font, TTFont) else path_or_font
    inst = instancer.instantiateVariableFont(font, {"wght": wght}, inplace=False)
    cmap = inst.getBestCmap()
    glyf = inst["glyf"]
    out = {}
    for cp in cps:
        gn = cmap.get(cp)
        if gn is None:
            out[cp] = None
            continue
        g = glyf[gn]
        g.recalcBounds(glyf)
        bb = (getattr(g, "xMin", 0), getattr(g, "yMin", 0), getattr(g, "xMax", 0), getattr(g, "yMax", 0)) if g.numberOfContours else (0, 0, 0, 0)
        out[cp] = (inst["hmtx"][gn][0], bb)
    return out


def same_glyph(a, b, tol: int = 2) -> bool:
    """Equal advance and bounding box, within `tol` font units (rounding of the
    interpolated outlines differs by up to two units between instancer runs at the
    extremes of the weight axis)."""
    if a is None or b is None:
        return a is b
    return abs(a[0] - b[0]) <= tol and all(abs(x - y) <= tol for x, y in zip(a[1], b[1]))


def verify(committed: Path, fs_pkg_dir: Path, pkg: str) -> list:
    """Return a list of problems (empty = verified)."""
    problems = []
    mine = TTFont(committed)
    fs_files = {s: fs_pkg_dir / "files" / f"{pkg}-{s}-wght-normal.woff2" for s in SUBSETS}
    fs_files = {s: p for s, p in fs_files.items() if p.exists()}
    axes = [a.axisTag for a in mine["fvar"].axes]
    if axes != ["wght"]:
        problems.append(f"axes {axes} != ['wght']")
    expect_cps = set()
    for s, p in fs_files.items():
        ref = TTFont(p)
        if wght_axis(ref) != wght_axis(mine):
            problems.append(f"wght axis {wght_axis(mine)} != fontsource {s} {wght_axis(ref)}")
        expect_cps |= set(ref.getBestCmap())
    if set(mine.getBestCmap()) != expect_cps:
        problems.append(
            f"coverage differs: only-mine={len(set(mine.getBestCmap()) - expect_cps)} "
            f"only-fontsource={len(expect_cps - set(mine.getBestCmap()))}"
        )
    lo, df, hi = wght_axis(mine)
    for s, p in fs_files.items():
        ref = TTFont(p)
        cps = sorted(set(ref.getBestCmap()) - {0, 0x20, 0xA0})
        for w in sorted({lo, df, hi}):
            a, b = static_metrics(mine, w, cps), static_metrics(ref, w, cps)
            bad = [hex(cp) for cp in cps if not same_glyph(a[cp], b[cp])]
            if bad:
                problems.append(f"{s} @wght={w}: {len(bad)} glyph(s) differ (advance/bbox), first {bad[:5]}")
    return problems


def readme(rows, total) -> str:
    lines = [
        "# Local fonts",
        "",
        "Font files loaded through `next/font/local` (`lib/fonts/local-fonts.ts`, `lib/create/fonts.ts`,",
        "`lib/design-system/fonts.ts`, `app/[locale]/layout.tsx`). They are committed so that a build never",
        "needs Google (or any CDN) to answer.",
        "",
        "Each file is one variable `wght` font per family holding the glyphs of the fontsource `latin` and",
        "`cyrillic` subsets (every locale in `messages/` is covered; `ru` needs the Cyrillic part).",
        "Not included: latin-ext, cyrillic-ext, greek, vietnamese, devanagari and symbol blocks. To add a",
        "script, add its name to `SUBSETS` in `build-fonts.py` and run it with `--write`.",
        "",
        "Why one merged file: `next/font/local` writes one `@font-face` per file and cannot set a",
        "`unicode-range` on it, so the per-script files of the npm packages cannot sit side by side in a family.",
        "`build-fonts.py` merges them from the upstream TTF and then checks the result against those packages",
        "(`python3 lib/fonts/build-fonts.py --check`).",
        "",
        "Family names: every call sets `declarations: [{ prop: \"font-family\", value: \"<Name>\" }]` so the CSS",
        "family is the real name (\"Space Grotesk\", \"Geist Mono\"), as with next/font/google. Without it",
        "next/font/local names the family after the JS variable (\"spaceGrotesk\") and literal references in CSS",
        "or code no longer match.",
        "",
        "`app/[locale]/layout.tsx` imports `local-fonts.ts` for its side effect so the `@font-face` rules of all",
        "families are on every page (as with next/font/google); otherwise they only load on the routes that import them.",
        "",
        f"Upstream: [google/fonts](https://github.com/google/fonts) at commit `{GF_SHA}`.",
        "Coverage reference and check: `@fontsource-variable/<package>` at the version below (OFL-1.1 /",
        "Apache-2.0 as published; a download source only, not a dependency of this project).",
        "",
        "| File | Upstream source | Reference package | Licence | wght | Bytes |",
        "|---|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(
            f"| `files/{r['slug']}.woff2` | `{r['gf']}` | `@fontsource-variable/{r['pkg']}@{r['ver']}` "
            f"| [{r['lic']}](licenses/{r['slug']}-{r['licfile']}) | {r['wght']} | {r['bytes']} |"
        )
    lines += ["", f"Total: {len(rows)} files, {total} bytes.", ""]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--check", action="store_true", help="verify the committed files against fontsource")
    g.add_argument("--write", action="store_true", help="rebuild files, licences and README")
    g.add_argument("--readme", action="store_true", help="only regenerate README.md from the committed files")
    ap.add_argument("--only", help="restrict --check/--write to one family slug (README is not rewritten)")
    ap.add_argument("--work", help="download/work directory (default: a temporary one)")
    a = ap.parse_args()
    work = Path(a.work) if a.work else Path(tempfile.mkdtemp(prefix="fonts-"))
    rows, failed = [], False
    for slug, gf_dir, ttf, licfile, pkg, ver in FAMILIES:
        if a.only and slug != a.only:
            continue
        fsd = fontsource_dir(work, pkg, ver)
        committed = HERE / "files" / f"{slug}.woff2"
        if a.write:
            data = build(slug, gf_dir, ttf, work, fsd, pkg)
            committed.parent.mkdir(parents=True, exist_ok=True)
            committed.write_bytes(data)
            lic = fetch(f"{GF_RAW}/{gf_dir}/{licfile}", work / "gf" / slug / licfile)
            (HERE / "licenses").mkdir(exist_ok=True)
            (HERE / "licenses" / f"{slug}-{licfile}").write_bytes(lic.read_bytes())
        problems = [] if a.readme else verify(committed, fsd, pkg)
        failed |= bool(problems)
        lo, df, hi = wght_axis(TTFont(committed))
        print(f"{'FAIL' if problems else 'ok  '} {slug:18s} {committed.stat().st_size:7d} B  wght {lo:g}-{hi:g}", *problems, sep="\n     " if problems else "")
        rows.append(dict(slug=slug, gf=f"{gf_dir}/{ttf}", pkg=pkg, ver=ver,
                         lic="Apache-2.0" if licfile == "LICENSE.txt" else "OFL-1.1", licfile=licfile,
                         wght=f"{lo:g} {hi:g}", bytes=committed.stat().st_size))
    total = sum(r["bytes"] for r in rows)
    print(f"total {len(rows)} files {total} bytes ({total / 1024:.1f} KB)")
    if (a.write or a.readme) and not a.only:
        (HERE / "README.md").write_text(readme(rows, total))
        sums = hashlib.sha256()
        for r in rows:
            sums.update((HERE / "files" / f"{r['slug']}.woff2").read_bytes())
        print("sha256 of all files concatenated:", sums.hexdigest())
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
