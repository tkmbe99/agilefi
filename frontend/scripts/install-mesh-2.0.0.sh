#!/bin/bash
exec "$(dirname "$(realpath "$0")")/install-mesh.sh" 2.0.0 "$@"
