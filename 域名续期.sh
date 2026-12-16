#!/usr/bin/env bash
# 域名续期.sh —— DNSHE 免费域名到期检查与自动续期
#
# 用法：
#   bash 域名续期.sh          检查 + 到期前 180 天内自动续期（续期免费）
#   bash 域名续期.sh 只看     只报告剩余天数，不动任何东西
#
# 规则（来自官方文档 V2.0 与续期说明）：
#   - 续期窗口在到期前 180 天开启，窗口外调用会被拒（renewal_not_yet_available），不会扣费
#   - 免费域名续期完全免费，成功后到期日 +1 年，所以重复执行不会重复扣费/重复续
#   - 接口限速 30 次/分钟
#
# 凭证：环境变量 DNSHE_KEY / DNSHE_SECRET（不要写进脚本或提交入库）
# 日志：同目录 续期日志.txt
#
# 用法：
#   export DNSHE_KEY=your-key DNSHE_SECRET=your-secret
#   bash 域名续期.sh          检查 + 到期前 180 天内自动续期
#   bash 域名续期.sh 只看     只报告剩余天数，不动任何东西

set -uo pipefail

BASE="${DNSHE_BASE:-https://api005.dnshe.com/index.php?m=domain_hub}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG="$DIR/续期日志.txt"
MODE="${1:-续期}"

: "${DNSHE_KEY:?请先设置环境变量 DNSHE_KEY}"
: "${DNSHE_SECRET:?请先设置环境变量 DNSHE_SECRET}"

api() { # api <query-string> [POST-JSON]
  local q="$1" body="${2:-}"
  if [ -n "$body" ]; then
    curl -sS -m 25 -X POST "$BASE&$q" \
      -H "X-API-Key: $DNSHE_KEY" -H "X-API-Secret: $DNSHE_SECRET" \
      -H "Content-Type: application/json" -d "$body"
  else
    curl -sS -m 25 "$BASE&$q" \
      -H "X-API-Key: $DNSHE_KEY" -H "X-API-Secret: $DNSHE_SECRET"
  fi
}

echo "== DNSHE 域名状态 $(date '+%Y-%m-%d %H:%M:%S') =="
LIST="$(api 'endpoint=subdomains&action=list&per_page=200&fields=id,subdomain,rootdomain,full_domain,status,expires_at,never_expires')"
if ! printf '%s' "$LIST" | grep -q '"success":true'; then
  echo "查询失败：$(printf '%s' "$LIST" | head -c 300)"
  echo "$(date '+%F %T') 查询失败 $(printf '%s' "$LIST" | head -c 200)" >> "$LOG"
  exit 2
fi

TMP="$(mktemp)"
printf '%s' "$LIST" > "$TMP"
MODE="$MODE" BASE="$BASE" DNSHE_KEY="$DNSHE_KEY" DNSHE_SECRET="$DNSHE_SECRET" LOG="$LOG" JSON_FILE="$TMP" python3 - <<'PY'
RC=0
import json, os, sys, urllib.request, urllib.parse, datetime

mode = os.environ["MODE"]
base = os.environ["BASE"]
key  = os.environ["DNSHE_KEY"]
sec  = os.environ["DNSHE_SECRET"]
log  = os.environ["LOG"]
data = json.load(open(os.environ["JSON_FILE"], encoding="utf-8"))

WINDOW = 180  # 续期窗口：到期前 180 天

def call(qs, body=None):
    url = f"{base}&{qs}"
    req = urllib.request.Request(url, method="POST" if body else "GET")
    req.add_header("X-API-Key", key)
    req.add_header("X-API-Secret", sec)
    if body:
        req.add_header("Content-Type", "application/json")
        req.data = json.dumps(body).encode()
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode())

today = datetime.date.today()
rows, done, failed, waiting = [], [], [], []

for s in data.get("subdomains", []):
    name = s.get("full_domain") or s.get("subdomain")
    exp = s.get("expires_at") or ""
    if s.get("never_expires") in (1, "1", True):
        rows.append((name, "永久", "-", "跳过"))
        continue
    try:
        d = datetime.date.fromisoformat(exp[:10])
        days = (d - today).days
    except Exception:
        rows.append((name, exp or "?", "?", "日期解析失败"))
        continue

    if mode == "只看" or days > WINDOW:
        rows.append((name, exp[:10], str(days), "窗口未开"))
        if 0 < days <= 30:
            waiting.append(f"{name} 剩 {days} 天")
        continue

    # 进入续期窗口：执行续期
    try:
        r = call("endpoint=subdomains&action=renew", {"subdomain_id": s["id"]})
    except Exception as e:
        rows.append((name, exp[:10], str(days), f"请求异常 {e}"))
        failed.append(f"{name}: {e}")
        continue
    if r.get("success"):
        new = (r.get("new_expires_at") or "")[:10]
        rows.append((name, exp[:10], str(days), f"已续期 → {new}"))
        done.append(f"{name}: {exp[:10]} → {new} (扣费 {r.get('charged_amount', 0)})")
    else:
        code = r.get("error_code", "?")
        rows.append((name, exp[:10], str(days), f"未续期 {code}"))
        failed.append(f"{name}: {code} {r.get('message','')}")

w = [max(len(str(r[i])) for r in rows + [("域名", "到期日", "剩余天", "状态")]) for i in range(4)]
for r in [("域名", "到期日", "剩余天", "状态")] + rows:
    print("  " + "  ".join(str(c).ljust(w[i]) for i, c in enumerate(r)))

if done:
    print("\n已续期：")
    for x in done: print("  ✓ " + x)
if failed:
    print("\n失败/异常：")
    for x in failed: print("  ✗ " + x)
if waiting:
    print("\n30 天内到期（注意）：")
    for x in waiting: print("  ! " + x)
if not done and not failed:
    print("\n无需续期。")
with open(log, "a", encoding="utf-8") as f:
    f.write(f"{datetime.datetime.now():%F %T} mode={mode} 续期{len(done)} 失败{len(failed)}\n")
    for x in done + failed: f.write("    " + x + "\n")
sys.exit(1 if failed else 0)
PY
RC=$?
rm -f "$TMP"
exit $RC
