#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$(realpath "$0")")/mesh-common.sh"
if [[ ${1:-} = --help || ${1:-} = -h ]]; then echo 'Usage: save-mesh.sh (save current manifests under the lockfile core version)'; exit 0; fi
(($#==0)) || mesh_die 'Usage: save-mesh.sh'
mesh_init
version=$(mesh_core) || mesh_die 'No Mesh core version in lockfile'
mesh_version "$version"
mesh_tree
if mesh_matches "configurations/mesh-$version"; then echo "Mesh $version snapshot already matches."; exit 0; fi
mesh_save "$version"
