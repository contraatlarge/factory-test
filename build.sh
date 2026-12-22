#!/bin/sh
set -eu
mkdir -p dist
cp server.mjs run.sh package.json schema.sql dist/
cp -R public dist/public
cd dist
npm install --omit=dev --no-audit --no-fund
chmod 755 run.sh
