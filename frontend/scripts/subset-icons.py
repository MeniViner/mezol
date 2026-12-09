"""Regenerate the bundled Material Symbols subset (fonttools + brotli)."""

from pathlib import Path
import re
from string import ascii_lowercase, digits

from fontTools import subset
from fontTools.ttLib import TTFont

frontend = Path(__file__).resolve().parent.parent
source = frontend / 'node_modules/material-symbols/material-symbols-outlined.woff2'
words = {
    word
    for path in (frontend / 'src').rglob('*.tsx')
    for word in re.findall(r'\b[a-z][a-z_0-9]*\b', path.read_text(encoding='utf-8'))
}
font = TTFont(source)
characters = ascii_lowercase + digits + '_'
glyph_to_character = {
    glyph: chr(code)
    for code, glyph in font.getBestCmap().items()
    if chr(code) in characters
}

matches = {}
for lookup in font['GSUB'].table.LookupList.Lookup:
    for table in lookup.SubTable:
        table = getattr(table, 'ExtSubTable', table)
        for start, ligatures in getattr(table, 'ligatures', {}).items():
            for ligature in ligatures:
                word = ''.join(glyph_to_character.get(part, '?') for part in [start, *ligature.Component])
                if word in words:
                    matches[word] = ligature.LigGlyph

options = subset.Options()
options.layout_closure = False
options.flavor = 'woff2'
subsetter = subset.Subsetter(options=options)
subsetter.populate(glyphs=matches.values(), text=characters)
subsetter.subset(font)
output = frontend / 'src/assets/material-symbols-mezol.woff2'
font.save(output)
print(f'{len(matches)} ligatures in {output.stat().st_size:,} bytes')
