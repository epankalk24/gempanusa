#!/usr/bin/env bash
# Rakit situs statis ke folder _site: isi web/ + salinan data/.
# Dipakai oleh workflow Pages dan untuk pratinjau lokal:
#   bash scripts/build_site.sh && python -m http.server -d _site 8000
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf _site
mkdir -p _site/data
cp -R web/. _site/
if [ -d data ]; then cp -R data/. _site/data/; fi
rm -rf _site/tests
touch _site/.nojekyll
echo "Situs dirakit di _site/ ($(find _site -type f | wc -l) file)"
