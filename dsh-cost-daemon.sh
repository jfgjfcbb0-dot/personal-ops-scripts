#!/bin/sh
# dsh-cost 守护：每 5 分钟把日志里能看到的用量存底到 ~/.dsh/cost-history.jsonl
# 这台设备没有 cron/systemd，所以用这个轻量循环；用 `dsh-cost-daemon.sh ensure` 可幂等拉起。
PIDFILE=${HOME}/.dsh/cost-daemon.pid
LOG=${HOME}/.dsh/cost-daemon.log
SH=${HOME}/bin/dsh-cost.mjs
INTERVAL=${DSH_COST_INTERVAL:-300}

running() {
  [ -f "$PIDFILE" ] || return 1
  pid=$(cat "$PIDFILE" 2>/dev/null)
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

case "$1" in
  start)
    if running; then echo "already running (pid $(cat "$PIDFILE"))"; exit 0; fi
    setsid nohup sh "$0" run >>"$LOG" 2>&1 &
    echo $! >"$PIDFILE"
    sleep 1
    if running; then echo "started (pid $(cat "$PIDFILE"))"; else echo "start failed, see $LOG"; exit 1; fi
    ;;
  stop)
    if running; then kill "$(cat "$PIDFILE")" 2>/dev/null; echo "stopped"; else echo "not running"; fi
    rm -f "$PIDFILE"
    ;;
  status)
    if running; then echo "running (pid $(cat "$PIDFILE"))"; else echo "not running"; fi
    echo "history: $(wc -l <${HOME}/.dsh/cost-history.jsonl 2>/dev/null || echo 0) 天存档"
    ;;
  ensure)
    running || sh "$0" start >/dev/null 2>&1
    ;;
  run)
    echo "[$(date '+%F %T')] daemon up, interval=${INTERVAL}s"
    while :; do
      node "$SH" --snapshot --quiet || echo "[$(date '+%F %T')] snapshot failed"
      sleep "$INTERVAL"
    done
    ;;
  *)
    echo "usage: $0 {start|stop|status|ensure|run}"; exit 2 ;;
esac
