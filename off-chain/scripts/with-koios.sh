#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --help || ${1:-} == -h || $# == 0 ]]; then
  printf '%s\n' 'Usage: with-koios.sh COMMAND [ARGS...]' 'Loads only KOIOS_API_TOKEN from the shared credentials file; then runs COMMAND.'
  exit 0
fi
if [[ -z ${KOIOS_API_TOKEN:-} ]]; then
  KOIOS_API_TOKEN=$(node --input-type=module -e '
    import {readFileSync} from "node:fs";
    import {parseEnv} from "node:util";
    import {homedir} from "node:os";
    import {join} from "node:path";
    try { process.stdout.write(parseEnv(readFileSync(process.env.KOIOS_ENV_FILE || join(homedir(), "cardano/secrets/koios.env"), "utf8")).KOIOS_API_TOKEN?.trim() || ""); }
    catch (e) { if (e.code !== "ENOENT") { console.error("Cannot read Koios credentials file"); process.exit(1); } }
  ')
fi
if [[ -n ${KOIOS_API_TOKEN:-} && ! $KOIOS_API_TOKEN =~ ^[A-Za-z0-9._~+/-]+=*$ ]]; then
  echo 'Invalid KOIOS_API_TOKEN format' >&2; exit 1
fi
export KOIOS_API_TOKEN
exec "$@"
