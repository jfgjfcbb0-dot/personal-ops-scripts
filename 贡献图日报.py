#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
GitHub 贡献日报·统计摘要
- 凭证从环境变量读取：GITHUB_TOKEN（不写死、不入库）
- 归属账号由环境变量 GITHUB_LOGIN 指定
- 统计今日提交、改动量、近一年总数；摘要打印到 stdout

环境变量:
  GITHUB_TOKEN   GitHub personal access token (read: public/repo)
  GITHUB_LOGIN   要统计的 GitHub 登录名
  REPORT_DIR     可选，贡献墙截图存放目录（仅用于提示，脚本不生成图片）
"""
import json, os, sys, datetime, urllib.request
from collections import defaultdict

REPORT_DIR = os.environ.get("REPORT_DIR", ".")
TZ = datetime.timezone(datetime.timedelta(hours=8))
USER = os.environ.get("GITHUB_LOGIN", "")
TOKEN = os.environ.get("GITHUB_TOKEN", "")

if not TOKEN:
    raise SystemExit("未设置环境变量 GITHUB_TOKEN")
if not USER:
    raise SystemExit("未设置环境变量 GITHUB_LOGIN")


def level_of(n: int) -> int:
    if n <= 0:
        return 0
    if n <= 2:
        return 1
    if n <= 5:
        return 2
    if n <= 9:
        return 3
    return 4


def api(url: str):
    req = urllib.request.Request(url, headers={
        "Authorization": f"token {TOKEN}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "contrib-report",
    })
    return json.load(urllib.request.urlopen(req, timeout=20))


def list_repos():
    repos, page = [], 1
    while True:
        d = api(f"https://api.github.com/user/repos?per_page=100&page={page}&type=all")
        if not d:
            break
        repos += [x["name"] for x in d]
        page += 1
    return repos


def local_date(iso: str) -> datetime.date:
    return datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(TZ).date()


def main():
    today = datetime.datetime.now(TZ).date()
    since = datetime.datetime.combine(today - datetime.timedelta(days=364), datetime.time.min, TZ)

    repos = list_repos()
    by_day = defaultdict(int)
    today_commits = []
    repos_today = defaultdict(int)

    for repo in repos:
        page = 1
        while True:
            url = (f"https://api.github.com/repos/{USER}/{repo}/commits"
                   f"?since={since.isoformat()}&per_page=100&page={page}")
            try:
                d = api(url)
            except Exception as e:
                print(f"[warn] {repo} 提交列表读取失败：{e}", file=sys.stderr)
                break
            if not d:
                break
            for c in d:
                author = (c.get("author") or {}).get("login")
                if author != USER:
                    continue
                dt = local_date(c["commit"]["committer"]["date"])
                by_day[dt] += 1
                if dt == today:
                    today_commits.append((repo, c))
                    repos_today[repo] += 1
            if len(d) < 100:
                break
            page += 1

    add = rem = files = 0
    for repo, c in today_commits:
        sha = c["sha"]
        try:
            detail = api(f"https://api.github.com/repos/{USER}/{repo}/commits/{sha}")
            st = detail.get("stats") or {}
            add += st.get("additions", 0)
            rem += st.get("deletions", 0)
            files += len(detail.get("files", []))
        except Exception as e:
            print(f"[warn] {repo}@{sha[:8]} stats 读取失败：{e}", file=sys.stderr)

    total = sum(by_day.values())
    today_n = len(today_commits)
    repos_str = "、".join(f"{r}×{n}" for r, n in sorted(repos_today.items())) or "无"

    print(f"截图目录: {REPORT_DIR}/贡献图日报-{today.isoformat()}.png（浏览器截取真实贡献墙）")
    print(f"今日提交: {today_n} 次")
    print(f"涉及仓库: {repos_str}")
    print(f"改动量: +{add} / -{rem}，共 {files} 个文件")
    print(f"今日等级: Lv.{level_of(today_n)}/4")
    print(f"近一年总计(API): {total} 次")


if __name__ == "__main__":
    main()
