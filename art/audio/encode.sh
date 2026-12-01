#!/usr/bin/env bash
# Encode art/audio/out/*.wav -> public/assets/audio/*.ogg
cd "$(dirname "$0")/../.."
mkdir -p public/assets/audio
for f in art/audio/out/*.wav; do
  n=$(basename "$f" .wav)
  q=4
  case "$n" in title|campaign|battle|battle_deploy|sting_*) q=5;; esac
  ffmpeg -loglevel error -y -i "$f" -c:a libvorbis -q:a $q "public/assets/audio/$n.ogg"
done
