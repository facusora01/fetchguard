#!/bin/sh
# Builds the reader and places PDFium, the PDF engine of Chrome, next to it.
set -eu
cd "$(dirname "$0")"
RELEASE=8230
SHA256=c6574db9540041abed514ec5ab51a764a281b9c36bee764b81397ac39ead63a8
if ! echo "$SHA256  target/pdfium-$RELEASE.tgz" | sha256sum -c --status 2>/dev/null; then
  mkdir -p target
  curl -sfL -o "target/pdfium-$RELEASE.tgz" "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F$RELEASE/pdfium-linux-x64.tgz"
  echo "$SHA256  target/pdfium-$RELEASE.tgz" | sha256sum -c --quiet
fi
cargo build --release --locked
tar -xzf "target/pdfium-$RELEASE.tgz" -C target/release --strip-components=1 lib/libpdfium.so
