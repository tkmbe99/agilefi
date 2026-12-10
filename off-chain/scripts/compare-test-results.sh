#!/bin/bash

set -euo pipefail

if [[ $# -ne 2 ]]; then
    echo "Usage: $0 <log1> <log2>"
    exit 1
fi

normalize() {
    sed -E \
        -e '/^(Started|Finished):/d' \
        -e '/^(real|user|sys)[[:space:]]/d' \
        -e '/^Request: /d' \
        -e '/^[[:space:]]+at /d' \
        -e 's/:[0-9]+:[0-9]+/:LINE:COL/g' \
        -e 's/:[0-9]+$/:LINE/g' \
        "$1"
}

diff -u \
    --label "$1" \
    --label "$2" \
    <(normalize "$1") \
    <(normalize "$2")
