#!/usr/bin/env bash
# usage: render_test.sh <unit> <outdir> [--test]
B="/c/Users/seabo/Documents/blender-5.3.0-beta+v53.72a9c18070f2-windows.amd64-release/blender.exe"
rm -rf "$2"
"$B" -b --factory-startup --python-exit-code 1 -P art/blender/render_units.py -- "$1" "$2" $3 2>&1 | grep -E "^(W |bone|Trace|  File|\w+Error|DONE)"
