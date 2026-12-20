#!/usr/bin/env bash
# Validates every samples/xrechnung/*.xml with the official KoSIT validator + XRechnung 3.0.2 configuration.
# Downloads the validator and configuration into vendor/ if missing (Apache-2.0, from GitHub releases).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
V="$ROOT/vendor"
VALIDATOR_VERSION="1.6.3"
CONFIG_TAG="v2026-08-31"
CONFIG_ZIP="xrechnung-3.0.2-validator-configuration-2026-08-31.zip"
mkdir -p "$V"
if [ ! -f "$V/validator-$VALIDATOR_VERSION-standalone.jar" ]; then
  curl -fsSL -o "$V/validator-$VALIDATOR_VERSION-standalone.jar" \
    "https://github.com/itplr-kosit/validator/releases/download/v$VALIDATOR_VERSION/validator-$VALIDATOR_VERSION-standalone.jar"
fi
if [ ! -f "$V/config/scenarios.xml" ]; then
  curl -fsSL -o "$V/$CONFIG_ZIP" \
    "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/$CONFIG_TAG/$CONFIG_ZIP"
  mkdir -p "$V/config" && unzip -o -q "$V/$CONFIG_ZIP" -d "$V/config"
fi
REPORTS="$ROOT/reports"
rm -rf "$REPORTS" && mkdir -p "$REPORTS"
java -jar "$V/validator-$VALIDATOR_VERSION-standalone.jar" \
  -r "$V/config/" -s "$V/config/scenarios.xml" -o "$REPORTS" -h "$@" "$ROOT"/samples/xrechnung/*.xml
node "$ROOT/scripts/summarize-reports.mjs" "$REPORTS"/*-report.xml
