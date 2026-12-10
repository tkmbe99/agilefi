#!/usr/bin/env bash
# Shared helpers; source from the Mesh management commands.
mesh_die(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }
mesh_version(){ [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || mesh_die "Invalid stable Mesh version: $1"; }
mesh_init(){
 cd "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/.."
 for f in package.json package-lock.json; do [[ -f $f ]] || mesh_die "Missing $f"; done
 for cmd in node npm; do command -v "$cmd" >/dev/null || mesh_die "Missing $cmd"; done
}
mesh_tree(){ npm ls --all @meshsdk/core @meshsdk/common @meshsdk/core-cst @meshsdk/wallet @meshsdk/provider @meshsdk/transaction; }
mesh_core(){
 node -e 'const l=require("./package-lock.json"); const v=l.packages?.["node_modules/@meshsdk/core"]?.version || l.dependencies?.["@meshsdk/core"]?.version; if(!v) process.exit(1); console.log(v)'
}
mesh_matches(){
 [[ -f $1/package.json && -f $1/package-lock.json ]] &&
 cmp -s package.json "$1/package.json" && cmp -s package-lock.json "$1/package-lock.json"
}
mesh_saved_active(){
 local cfg
 for cfg in configurations/mesh-*; do
  if mesh_matches "$cfg"; then printf '%s\n' "$cfg"; return 0; fi
 done
 return 1
}
mesh_save(){
 local version=$1 config=configurations/mesh-$1
 [[ ! -e $config && ! -L $config ]] || mesh_die "Configuration already exists: $config"
 mkdir -p configurations
 mkdir "$config"
 if ! cp package.json package-lock.json "$config/"; then
  mesh_die "Snapshot incomplete: $config; inspect manually"
 fi
 printf 'Saved Mesh %s configuration.\n' "$version"
}
