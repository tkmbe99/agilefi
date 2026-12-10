#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$(realpath "$0")")/mesh-common.sh"
if [[ ${1:-} = --help || ${1:-} = -h ]]; then echo 'Usage: use-mesh.sh VERSION [--force] (restore saved manifests and run npm ci)'; exit 0; fi
(($#>=1 && $#<=2)) || mesh_die 'Usage: use-mesh.sh VERSION [--force]'
version=$1; mesh_version "$version"; force=${2:-}
[[ -z $force || $force = --force ]] || mesh_die 'Unknown option'
mesh_init
config=configurations/mesh-$version
for f in package.json package-lock.json; do [[ -f $config/$f ]] || mesh_die "Missing $config/$f"; done
if ! mesh_saved_active >/dev/null && [[ $force != --force ]]; then
 mesh_die 'Active manifests differ from all saved configurations. Review or back them up; use --force only for intentional restoration.'
fi
cp "$config/package.json" "$config/package-lock.json" .
npm ci
mesh_tree
printf 'Mesh %s ready.\n' "$version"
