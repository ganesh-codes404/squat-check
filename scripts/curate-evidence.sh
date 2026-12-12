#!/bin/sh
# Copy the e2e outputs worth committing from evidence/raw/<name>/ (gitignored) to evidence/<name>/,
# as small JPEGs. Usage: sh scripts/curate-evidence.sh common_sample feet_cropped ...
set -e
for name in "$@"; do
  src="evidence/raw/$name"; dst="evidence/$name"
  [ -d "$src" ] || { echo "skip $name (no $src)"; continue; }
  rm -rf "$dst"; mkdir -p "$dst"
  cp "$src/report.json" "$dst/report.json"
  for f in "$src"/*.png; do
    [ -e "$f" ] || continue
    base=$(basename "$f" .png)
    if [ "$base" = results_page ]; then
      sips -s format jpeg -s formatOptions 55 "$f" --out "$dst/$base.jpg" >/dev/null
    else
      sips -s format jpeg -s formatOptions 70 "$f" --out "$dst/$base.jpg" >/dev/null
    fi
  done
  echo "$name: $(ls "$dst" | wc -l | tr -d ' ') files, $(du -sh "$dst" | cut -f1)"
done
