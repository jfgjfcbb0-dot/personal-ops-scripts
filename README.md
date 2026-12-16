# 个人运维小脚本

一组日常运维脚本，模板化后可复用；**凭证全部从环境变量读取，不写进脚本**。

## 脚本

- `dsh-cost.mjs`：从 DSH 会话日志按天汇总 token 用量并折算费用（Node 脚本，配置在 `~/.dsh/cost-config.json`）
- `dsh-cost-daemon.sh`：`dsh-cost.mjs` 的轻量守护循环（无 cron/systemd 环境使用），支持 `start|stop|status|ensure|run`
- `域名续期.sh`：DNSHE 免费域名到期检查与自动续期（到期前 180 天窗口内续期，免费）
- `贡献图日报.py`：GitHub 提交统计摘要（今日提交、改动量、等级、近一年总数）

## 环境变量

```bash
# 域名续期
export DNSHE_KEY=your-key DNSHE_SECRET=your-secret

# 贡献图日报
export GITHUB_TOKEN=ghp_xxx GITHUB_LOGIN=your-login
```

## 注意

- 路径默认基于 `~/.dsh`、`~/bin`，可按环境调整。
- 域名续期接口、DSH 日志目录属个人业务，脚本仅作参考模板。
