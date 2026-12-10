#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$(realpath "$0")")/mesh-common.sh"
if [[ ${1:-} = --help || ${1:-} = -h ]]; then echo 'Usage: install-mesh.sh VERSION (requires active saved manifests; creates new snapshot)'; exit 0; fi
(($#==1)) || mesh_die 'Usage: install-mesh.sh VERSION'
version=$1; mesh_version "$version"; mesh_init
base=$(mesh_saved_active) || mesh_die 'Active manifests do not match a saved configuration. Inspect changes or run save-mesh.sh for a new baseline.'
config=configurations/mesh-$version
[[ ! -e $config && ! -L $config ]] || mesh_die 'Configuration already exists; use use-mesh.sh instead.'
# Preserve the project's dependency layout: only upgrade existing direct Mesh packages.
# Provider has a separate release history; do not assume it shares core's version.
# npm install will resolve the transitives; inspect the resulting tree.
mapfile -t packages < <(node -e '
 const p=require("./package.json");
 const allowed=["@meshsdk/core","@meshsdk/common","@meshsdk/core-cst","@meshsdk/wallet","@meshsdk/transaction"];
 for(const k of allowed) if(Object.hasOwn(p.dependencies||{},k)) console.log(k);
')
((${#packages[@]})) || mesh_die 'No supported direct Mesh runtime dependencies'
[[ " ${packages[*]} " == *' @meshsdk/core '* ]] || mesh_die 'Expected a direct @meshsdk/core dependency'
for i in "${!packages[@]}"; do packages[$i]+="@$version"; done
printf 'Baseline: %s\nInstalling: %s\n' "$base" "${packages[*]}"
trap 'printf "Installation stopped. Restore with scripts/use-mesh.sh %s --force if needed; inspect manifests first.\n" "${base##*/mesh-}" >&2' ERR
npm install --save-exact "${packages[@]}"
[[ $(mesh_core) = "$version" ]] || mesh_die 'Installed lockfile core version differs'
mesh_tree
mesh_save "$version"
