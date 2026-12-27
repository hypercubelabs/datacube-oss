#!/bin/sh
# armazenamento.yml job memory sampler: Each second saves "name;use/limit" of each container (docker stats) until the break
# file appears. Use: sample-memory.sh <saida.csv> <arquivo-de-parada> The
# report (memory-report.mjs) takes the PICO out of each container, including during cold ascent and the test.
set -eu
out=${1:?saída}
stop=${2:?arquivo de parada}
: > "$out"
while [ ! -e "$stop" ]; do
  docker stats --no-stream --format '{{.Name}};{{.MemUsage}}' >> "$out" 2>/dev/null || true
  sleep 1
done
