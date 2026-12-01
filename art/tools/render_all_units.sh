#!/usr/bin/env bash
# Renders all troop sprite frames into art/render/<unit>/
B="${BLENDER:-/c/Users/seabo/Documents/blender-5.3.0-beta+v53.72a9c18070f2-windows.amd64-release/blender.exe}"
cd "$(dirname "$0")/../.."
for u in ${@:-inf_light inf_heavy spear archer cav_light cav_heavy horse_archer lord}; do
  rm -rf "art/render/$u"
  "$B" -b --factory-startup --python-exit-code 1 -P art/blender/render_units.py -- "$u" "art/render/$u" 2>&1 | grep -E "^(Trace|  File|\w+Error|DONE)"
done
