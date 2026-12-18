#!/usr/bin/env bash
# Dry-run checks for the tvc switch CLI.
set -euo pipefail
cd "$(dirname "$0")"
export TVC_DRY_RUN=1 TVC_COMPANY_FILE=$(mktemp) TVC_USAGE_STATE=/nonexistent TVC_USAGE_OVERRIDE=$(mktemp -u)
echo c-123 > "$TVC_COMPANY_FILE"
fail=0
check() { # name, output, expected substring, [forbidden substring]
  if [[ "$2" != *"$3"* ]]; then echo "FAIL $1: missing '$3'"; echo "$2"; fail=1; fi
  if [ -n "${4:-}" ] && [[ "$2" == *"$4"* ]]; then echo "FAIL $1: has '$4'"; fail=1; fi
}
out=$(./tvc company off 2>&1); check "company off" "$out" 'API: PATCH /companies/c-123 {"status":"paused"}'
out=$(./tvc company on 2>&1);  check "company on"  "$out" 'API: PATCH /companies/c-123 {"status":"active"}'
[ -f "$TVC_USAGE_OVERRIDE" ] || { echo "FAIL company on: no override file"; fail=1; }
rm -f "$TVC_USAGE_OVERRIDE"; out=$(./tvc account team 2>&1); [ -f "$TVC_USAGE_OVERRIDE" ] || { echo "FAIL account team: no override file"; fail=1; }
out=$(./tvc company off 2>&1); [ ! -e "$TVC_USAGE_OVERRIDE" ] || { echo "FAIL company off: override file left"; fail=1; }
out=$(./tvc company status 2>&1); check "company status" "$out" "company: on"
out=$(./tvc content off 2>&1)
check "content off engine" "$out" "RUN: sudo -n /usr/bin/systemctl stop reelfarm-engine.service" reelfarm-cron-publish
check "content off ubuntu units" "$out" "disable --now brightwater-driver.timer brightwater-driver-stop.timer reelfarm-kaggle-bridge.service"
check "content off sd" "$out" "RUN: docker stop reelfarm-sd" render-gateway
out=$(./tvc content on 2>&1)
check "content on" "$out" "enable --now brightwater-driver.timer" reelfarm-cron-publish
check "content on sd" "$out" "RUN: docker start reelfarm-sd"
if ./tvc content bogus 2>/dev/null; then echo "FAIL bad subcommand accepted"; fail=1; fi
tok=$(mktemp)
cat > "$tok" <<'JSON'
{"at":"t","budgets":{"defaults":{"agent":100000000,"issue":50000000},"agents":{},"issues":{}},"companies":{"c":{"report":{"weekStart":"2026-12-14T00:00:00Z","accounts":{"team":{"total":30000000,"usd":12.5}},"agents":{"a1":{"name":"Engineer","total":25000000,"usd":10,"byAccount":{"team":{"total":25000000,"usd":10}}}},"issues":{"i1":{"identifier":"TVC-60","total":5000000,"usd":2,"byAccount":{"team":{"total":5000000,"usd":2}}}}}}}}
JSON
out=$(TVC_TOKEN_USAGE=$tok ./tvc tokens 2>&1)
check "tokens account" "$out" "team: 30.0M tokens, \$12.50"
check "tokens agent" "$out" "Engineer: 25.0M (25% of 100.0M), \$10.00 [team 25.0M]"
check "tokens ticket" "$out" "TVC-60: 5.0M (10% of 50.0M)"
rm -f "$tok" "$TVC_COMPANY_FILE"
[ $fail = 0 ] && echo "tvc.test.sh: all passed"
exit $fail
