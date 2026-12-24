#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Automated Active Security Verification Suite (10 Automated Security Verification Tests)
# Usage: ./tests/security-tests.sh [https://localhost]
# Requires: curl, jq, running Docker Compose stack with default seeded accounts
# ==============================================================================

BASE_URL="${1:-https://localhost}"
ADMIN_EMAIL="${SEED_ADMIN_EMAIL:-admin@secureinv.local}"
ADMIN_PASS="${SEED_ADMIN_PASSWORD:-Admin@SecureInv2026!}"
STAFF_EMAIL="staff@secureinv.local"
STAFF_PASS="${SEED_STAFF_PASSWORD:-Staff@SecureInv2026!}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PASS_COUNT=0
FAIL_COUNT=0

pass() {
  echo "  [PASS] $1"
  PASS_COUNT=$((PASS_COUNT + 1))
}

fail() {
  echo "  [FAIL] $1"
  FAIL_COUNT=$((FAIL_COUNT + 1))
}

echo "================================================================="
echo " SecureInv Active Security Verification Suite"
echo " Target: $BASE_URL"
echo "================================================================="

# Helper: Login as Staff and capture cookie + CSRF token
STAFF_JAR="$TMP_DIR/staff.cookies"
STAFF_LOGIN=$(curl -sk -c "$STAFF_JAR" -D "$TMP_DIR/login.headers" \
  -X POST "$BASE_URL/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$STAFF_EMAIL\",\"password\":\"$STAFF_PASS\"}")
STAFF_CSRF=$(echo "$STAFF_LOGIN" | jq -r '.csrfToken // empty')

if [[ -z "$STAFF_CSRF" ]]; then
  echo "[ERROR] Could not log in as seeded Staff account ($STAFF_EMAIL). Is the stack healthy?"
  echo "Response: $STAFF_LOGIN"
  exit 1
fi

# Login as Admin
ADMIN_JAR="$TMP_DIR/admin.cookies"
ADMIN_LOGIN=$(curl -sk -c "$ADMIN_JAR" \
  -X POST "$BASE_URL/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASS\"}")
ADMIN_CSRF=$(echo "$ADMIN_LOGIN" | jq -r '.csrfToken // empty')
ADMIN_ID=$(echo "$ADMIN_LOGIN" | jq -r '.user.id // empty')

# Test 1: SQL Injection Prevention
echo "[Test 1] SQL Injection Prevention (Prisma ORM + Zod)"
SQLI_CODE=$(curl -sk -o "$TMP_DIR/sqli.json" -w "%{http_code}" \
  -b "$STAFF_JAR" \
  --get "$BASE_URL/api/inventory/products" \
  --data-urlencode "q=' OR '1'='1; DROP TABLE products; --")
if [[ "$SQLI_CODE" == "200" ]] && jq -e '.products | type == "array"' "$TMP_DIR/sqli.json" >/dev/null; then
  pass "SQLi payload treated strictly as literal search text (HTTP 200, intact schema)"
else
  fail "Unexpected SQLi response (HTTP $SQLI_CODE)"
fi

# Test 2: XSS & Security Headers (CSP, HSTS, X-Frame-Options, nosniff)
echo "[Test 2] XSS Prevention & Security Headers"
HEADERS=$(curl -skI "$BASE_URL/")
if echo "$HEADERS" | grep -qi "Content-Security-Policy:" \
  && echo "$HEADERS" | grep -qi "Strict-Transport-Security:" \
  && echo "$HEADERS" | grep -qi "X-Frame-Options: DENY" \
  && echo "$HEADERS" | grep -qi "X-Content-Type-Options: nosniff"; then
  pass "All mandatory security headers present (CSP, HSTS, X-Frame-Options, nosniff)"
else
  fail "One or more security headers missing"
fi

# Test 3: IDOR Prevention (Staff attempting to view Admin profile by UUID)
echo "[Test 3] IDOR Prevention (Horizontal/Vertical Object Access)"
IDOR_CODE=$(curl -sk -o /dev/null -w "%{http_code}" \
  -b "$STAFF_JAR" \
  "$BASE_URL/api/users/$ADMIN_ID")
if [[ "$IDOR_CODE" == "403" ]]; then
  pass "Staff blocked from reading Admin profile by ID (HTTP 403)"
else
  fail "Expected HTTP 403 for IDOR attempt, got $IDOR_CODE"
fi

# Test 4: Authentication Bypass & Header Spoofing
echo "[Test 4] Authentication Bypass & Identity Header Spoofing"
UNAUTH_CODE=$(curl -sk -o /dev/null -w "%{http_code}" \
  -H "X-User-Id: $ADMIN_ID" \
  -H "X-User-Role: ADMIN" \
  "$BASE_URL/api/audit/events")
if [[ "$UNAUTH_CODE" == "401" ]]; then
  pass "Unauthenticated request with spoofed X-User-Role: ADMIN rejected (HTTP 401)"
else
  fail "Expected HTTP 401 for unauthenticated spoofed request, got $UNAUTH_CODE"
fi

# Test 5: RBAC Bypass Prevention (Staff attempting Admin & Manager endpoints)
echo "[Test 5] RBAC Bypass Prevention"
RBAC_AUDIT=$(curl -sk -o /dev/null -w "%{http_code}" -b "$STAFF_JAR" "$BASE_URL/api/audit/events")
RBAC_USERS=$(curl -sk -o /dev/null -w "%{http_code}" -b "$STAFF_JAR" "$BASE_URL/api/users")
RBAC_PROD=$(curl -sk -o /dev/null -w "%{http_code}" -b "$STAFF_JAR" \
  -X POST "$BASE_URL/api/inventory/products" \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: $STAFF_CSRF" \
  -d '{"sku":"TEST-RBAC","name":"Blocked","category":"Test","unit":"pcs","unitPrice":1,"minStockLevel":1}')
if [[ "$RBAC_AUDIT" == "403" && "$RBAC_USERS" == "403" && "$RBAC_PROD" == "403" ]]; then
  pass "Staff blocked from /api/audit/events, /api/users, and POST /api/inventory/products (all HTTP 403)"
else
  fail "RBAC check failed (audit=$RBAC_AUDIT, users=$RBAC_USERS, product=$RBAC_PROD)"
fi

# Test 6: Session Cookie Attributes (HttpOnly, Secure, SameSite=Strict)
echo "[Test 6] Session Cookie Security Attributes"
COOKIE_LINE=$(grep -i "^set-cookie: sid=" "$TMP_DIR/login.headers" || true)
if echo "$COOKIE_LINE" | grep -qi "HttpOnly" \
  && echo "$COOKIE_LINE" | grep -qi "Secure" \
  && echo "$COOKIE_LINE" | grep -qi "SameSite=Strict"; then
  pass "Session cookie enforces HttpOnly, Secure, and SameSite=Strict"
else
  fail "Session cookie missing security attributes: $COOKIE_LINE"
fi

# Test 7: CSRF Protection (State-changing request without X-CSRF-Token)
echo "[Test 7] CSRF Token Enforcement"
CSRF_CODE=$(curl -sk -o /dev/null -w "%{http_code}" \
  -b "$STAFF_JAR" \
  -X PATCH "$BASE_URL/api/users/me" \
  -H "Content-Type: application/json" \
  -d '{"department":"Forged"}')
if [[ "$CSRF_CODE" == "403" ]]; then
  pass "State-changing PATCH without X-CSRF-Token rejected by Gateway/Auth (HTTP 403)"
else
  fail "Expected HTTP 403 for missing CSRF token, got $CSRF_CODE"
fi

# Test 8: File Upload Validation (Fake PDF with mismatched magic bytes)
echo "[Test 8] File Upload Magic-Byte & Type Validation"
printf '<?php echo "malicious"; ?>' > "$TMP_DIR/fake.pdf"
WH_ID=$(curl -sk -b "$STAFF_JAR" "$BASE_URL/api/inventory/warehouses" | jq -r '.warehouses[0].id // empty')
UPLOAD_CODE=$(curl -sk -o "$TMP_DIR/upload.json" -w "%{http_code}" \
  -b "$STAFF_JAR" \
  -X POST "$BASE_URL/api/files" \
  -H "X-CSRF-Token: $STAFF_CSRF" \
  -F "warehouseId=$WH_ID" \
  -F "documentType=INVOICE" \
  -F "file=@$TMP_DIR/fake.pdf;type=application/pdf")
if [[ "$UPLOAD_CODE" == "400" ]]; then
  pass "Spoofed PHP file disguised as PDF rejected by magic-byte inspection (HTTP 400)"
else
  fail "Expected HTTP 400 for spoofed PDF, got $UPLOAD_CODE ($(cat "$TMP_DIR/upload.json"))"
fi

# Test 9: Secure Error Handling (No stack traces exposed)
echo "[Test 9] Secure Error Handling (No Stack Traces)"
ERR_BODY=$(curl -sk -b "$ADMIN_JAR" \
  -X POST "$BASE_URL/api/inventory/products" \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: $ADMIN_CSRF" \
  -d '{invalid-json')
if echo "$ERR_BODY" | grep -qi "error" && ! echo "$ERR_BODY" | grep -qiE "(stack|node_modules|at Object\.|/app/src)"; then
  pass "Malformed JSON returns clean JSON error without stack traces"
else
  fail "Error response leaked details or unexpected format: $ERR_BODY"
fi

# Test 10: Rate Limiting on /api/auth/login
echo "[Test 10] Rate Limiting on Login Endpoint"
GOT_429=0
for _ in $(seq 1 12); do
  RL_CODE=$(curl -sk -o /dev/null -w "%{http_code}" \
    -X POST "$BASE_URL/api/auth/login" \
    -H "Content-Type: application/json" \
    -d '{"email":"ratelimit-test@secureinv.local","password":"WrongPassword123!"}')
  if [[ "$RL_CODE" == "429" ]]; then
    GOT_429=1
    break
  fi
done
if [[ "$GOT_429" == "1" ]]; then
  pass "Excessive login requests throttled with HTTP 429"
else
  fail "Rate limiter did not return HTTP 429 during burst test"
fi

echo "================================================================="
echo " Summary: $PASS_COUNT PASSED, $FAIL_COUNT FAILED"
echo "================================================================="
[[ "$FAIL_COUNT" -eq 0 ]]
