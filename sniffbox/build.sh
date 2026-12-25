#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

TARGET="${TARGET:-x86_64-unknown-linux-musl}"
PROFILE="${PROFILE:-release}"

echo ">>> cargo test --workspace --locked (gate: build aborts on failure)"
cargo test --workspace --locked

if [[ "$TARGET" == x86_64-unknown-linux-musl && -n "${MUSL_TOOLCHAIN:-}" ]]; then
    export PATH="$MUSL_TOOLCHAIN/bin:$PATH"
    export CC_x86_64_unknown_linux_musl=x86_64-linux-gcc
    export CXX_x86_64_unknown_linux_musl=x86_64-linux-g++
    export AR_x86_64_unknown_linux_musl=x86_64-linux-ar
    export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=x86_64-linux-gcc
fi
cargo build -p sniffbox --locked --profile "$PROFILE" --target "$TARGET"

BIN="${CARGO_TARGET_DIR:-target}/$TARGET/$PROFILE/sniffbox"
strip "$BIN" 2>/dev/null || true
if [[ "$TARGET" == x86_64-unknown-linux-musl ]]; then
    headers=$(LC_ALL=C readelf -l -d "$BIN")
    if grep -Eq 'INTERP|NEEDED' <<<"$headers"; then
        echo "Expected a static musl executable: $BIN" >&2
        exit 1
    fi
fi
echo ">>> produced $BIN ($(( $(stat -c %s "$BIN") / 1024 )) KB)"
