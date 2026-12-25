#!/bin/sh
set -eu
command -v python3 >/dev/null 2>&1 || { echo '请先安装 Python 3.9 或更高版本（python3）。[PYTHON_REQUIRED]' >&2; exit 1; }
PPGW_PACKAGE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec python3 -B -X utf8 "$PPGW_PACKAGE_DIR/deploy.py" "$@"
