# Foliate-js

Source: https://github.com/johnfactotum/foliate-js/tree/78914aef4466eb960965702401634c2cb348e9b1

The local view exposes `getTOCItem(index, range)` so adjacent-page supplement requests use the chapter label for their own range.

Modules from the pinned commit for the EPUB and MOBI reader paths. The local paginator accepts `reader-spread` to enable a horizontal spread, `reader-page-numbers` to number the visible columns of each spine document, and `reader-gestures` to hand off touch page turns to the app. It reports layout relocations separately from link focus. Foliate-js is MIT licensed. The bundled zip.js is distributed under its BSD 3-Clause license in `vendor/zip.LICENSE`; fflate is MIT licensed under `vendor/fflate.LICENSE`.
