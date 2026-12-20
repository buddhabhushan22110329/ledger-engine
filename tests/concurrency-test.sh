#!/bin/bash
# Ledger concurrency test. Chalane se pehle backend (port 8081) up hona chahiye.
# Usage: bash concurrency-test.sh
BASE=http://localhost:8081/api/v1
EMAIL=${EMAIL:-test@test.com}
PASS=${PASS:-Test@1234}
RUN=$(date +%s)
J='import sys,json;d=json.load(sys.stdin);print(d["data"]%s)'

jget() { python3 -c "$(printf "$J" "$1")"; }

TOKEN=$(curl -s -X POST $BASE/auth/login -H "Content-Type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}" | jget '["token"]')
[ -z "$TOKEN" ] && { echo "Login fail. EMAIL/PASS check kar (default: test@test.com)."; exit 1; }

mk() { curl -s -X POST $BASE/accounts -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d "{\"name\":\"$1\",\"type\":\"ASSET\"}" | jget '["id"]'; }
bal() { curl -s $BASE/accounts/$1/balance -H "Authorization: Bearer $TOKEN" | jget '["balance"]'; }

# Worker functions: har request ek chhota function call hai (macOS xargs ki 255-byte limit se bachne ke liye)
t1() { curl -s -o /dev/null -w "%{http_code}\n" -X POST $BASE/transactions \
  -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: par-$RUN-$1" -H "Content-Type: application/json" \
  -d "{\"description\":\"par $1\",\"entries\":[{\"accountId\":\"$A\",\"amount\":10.00,\"type\":\"DEBIT\"},{\"accountId\":\"$B\",\"amount\":10.00,\"type\":\"CREDIT\"}]}"; }
t2() { curl -s -o /dev/null -w "%{http_code}\n" -X POST $BASE/transactions \
  -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: race-$RUN" -H "Content-Type: application/json" \
  -d "{\"description\":\"race\",\"entries\":[{\"accountId\":\"$B\",\"amount\":10.00,\"type\":\"DEBIT\"},{\"accountId\":\"$A\",\"amount\":10.00,\"type\":\"CREDIT\"}]}"; }

A=$(mk "Conc A $RUN"); B=$(mk "Conc B $RUN")
[ -z "$A" ] || [ -z "$B" ] && { echo "Account create fail."; exit 1; }
echo "Fresh accounts: A=$A"; echo "                B=$B"

curl -s -o /dev/null -X POST $BASE/transactions/deposit -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: dep-$RUN" -H "Content-Type: application/json" \
  -d "{\"accountId\":\"$A\",\"amount\":500.00,\"description\":\"seed\"}"
echo "Start balance A = $(bal $A) (500 hona chahiye)"
export TOKEN A B BASE RUN
export -f t1 t2

echo; echo "=== TEST 1: 100 parallel transfers of 10 (A -> B), A ke paas sirf 500 ==="
seq 1 100 | xargs -P 40 -I{} bash -c 't1 {}' | sort | uniq -c
BA=$(bal $A); BB=$(bal $B)
echo "A = $BA   B = $BB   (expected A=0.00, B=500.00)"
python3 - "$BA" "$BB" <<'PY'
import sys
a,b=float(sys.argv[1]),float(sys.argv[2])
if a<0: print("RESULT 1: FAIL - A negative gaya, locking toot rahi hai")
elif abs(a+b-500)>0.001: print("RESULT 1: FAIL - total 500 nahi bacha, paisa gayab/duplicate")
elif a==0 and b==500: print("RESULT 1: PASS")
else: print("RESULT 1: OK (negative nahi gaya, total sahi), par kuch requests error se fail hui - upar ke status codes dekh")
PY

B0=$(bal $B)
if python3 -c "import sys;sys.exit(0 if float('$B0')>=10 else 1)"; then
  echo; echo "=== TEST 2: same Idempotency-Key se 20 parallel requests (B -> A, 10) ==="
  seq 1 20 | xargs -P 20 -I{} bash -c 't2 {}' | sort | uniq -c
  B1=$(bal $B)
  echo "B pehle = $B0, ab = $B1   (sirf ek baar 10 katna chahiye)"
  python3 - "$B0" "$B1" <<'PY'
import sys
d=float(sys.argv[1])-float(sys.argv[2])
if abs(d-10)<0.001: print("RESULT 2: PASS - exactly once debit hua")
elif d>10: print("RESULT 2: FAIL - duplicate debit, idempotency race hai")
else: print("RESULT 2: FAIL - kuch debit nahi hua, status codes dekh")
PY
else
  echo; echo "TEST 2 skip: B ke paas 10 se kam balance hai (Test 1 mein transfers nahi hue). Pehle upar ka status dekh."
fi
