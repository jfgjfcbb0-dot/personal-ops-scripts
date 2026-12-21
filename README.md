# 个人运维小脚本

一组可复用的日常运维脚本：DSH 用量费用统计、DNSHE 免费域名续期、GitHub 贡献统计。**凭证全部从环境变量读取，不写进脚本。**

## 包含哪些脚本

| 文件 | 用途 | 运行环境 | 配置位置 |
|---|---|---|---|
| `dsh-cost.mjs` | 读取 `~/.dsh/sessions` 的会话记录，按天汇总 token 用量并折算费用 | Node.js（18+） | `~/.dsh/cost-config.json` |
| `dsh-cost-daemon.sh` | 没有 systemd/cron 时，每 5 分钟把用量快照存入历史文件 | POSIX sh | `DSH_COST_INTERVAL` 环境变量 |
| `域名续期.sh` | 查询并自动续期 DNSHE 账号下的免费子域名 | bash + curl + python3 | `DNSHE_KEY`、`DNSHE_SECRET` |
| `贡献图日报.py` | 用 GitHub API 统计今日提交、改动量和近一年提交数 | Python 3 | `GITHUB_TOKEN`、`GITHUB_LOGIN` |

## dsh-cost：用量费用统计

脚本默认读 `~/.dsh/sessions/`，首次运行会自动生成 `~/.dsh/cost-config.json`。**模型单价是手动配置的，不是从站点自动拉取的**；换模型或换站点后记得改。

常用命令：

```bash
node dsh-cost.mjs              # 今日 + 最近 7 天
node dsh-cost.mjs --today      # 只看今日
node dsh-cost.mjs --days 30    # 最近 30 天
node dsh-cost.mjs --json       # 机器可读
node dsh-cost.mjs --models     # 列出当前配置的价格表
```

### `cost-config.json` 字段说明

```json
{
  "currency": "CNY",
  "symbol": "¥",
  "exchangeRate": 7.2,
  "decimals": 4,
  "prices": {
    "default": { "input": 0.22, "cacheRead": 0.007, "cacheWrite": 0.22, "output": 0.66 },
    "models": {
      "deepseek-chat": { "input": 0.28, "cacheRead": 0.028, "cacheWrite": 0.28, "output": 0.42 },
      "gpt-4o-mini": { "input": 0.15, "cacheRead": 0.075, "cacheWrite": 0.15, "output": 0.6 }
    }
  }
}
```

| 字段 | 含义 / 怎么填 |
|---|---|
| `currency` / `symbol` | 显示货币代码和符号（例如 `CNY` / `¥`） |
| `exchangeRate` | 1 美元折合多少显示货币；例如 `7.2` 表示 1 USD = 7.2 CNY |
| `decimals` | 显示金额保留几位小数 |
| `prices.default` | 没有匹配到模型时使用的兜底单价 |
| `prices.models.<模型ID>` | 某个模型的单价；**键名填 DSH 会话里的模型 ID**，可以是完整 `provider:model`，也可以只写冒号后的 `model`（两种都会匹配） |
| `input` / `cacheRead` / `cacheWrite` / `output` | 单价单位统一为 **美元 / 每百万 token**，按站点价目表换算后填写 |
| `offPeak` | 预留字段，当前版本不参与计费，可留 `null` |

> 例：如果 DSH 日志里模型名是 `openai:deepseek-chat`，在 `prices.models` 里写 `"deepseek-chat"` 即可匹配；如果站点有多个渠道同名但价格不同，就写完整 `"openai:deepseek-chat"`。
>
> 这只是**估算**：站点如果有按次计费、阶梯价、赠送额度或缓存规则不同，请以站点账单为准。

### 守护进程

```bash
sh dsh-cost-daemon.sh start    # 后台每 INTERVAL 秒执行一次 --snapshot
sh dsh-cost-daemon.sh status
sh dsh-cost-daemon.sh stop
sh dsh-cost-daemon.sh ensure   # 幂等拉起（没运行才启动）
```

脚本使用 `~/bin/dsh-cost.mjs` 和 `~/.dsh/` 作为固定路径；如需改路径，编辑脚本顶部的 `SH`、`DSH_COST_INTERVAL`（默认 300 秒）。请先把 `dsh-cost.mjs` 放到该路径。

## 域名续期.sh

```bash
export DNSHE_KEY='你的 Key'
export DNSHE_SECRET='你的 Secret'
bash 域名续期.sh 只看   # 只检查，不续期、不改任何东西
bash 域名续期.sh        # 在到期前 180 天窗口内自动续期
```

- `DNSHE_BASE` 可选，默认是 DNSHE 官方 API 地址。
- 日志写到脚本同目录的 `续期日志.txt`。
- 只对 DNSHE 账号下你自己的域名操作；不要把 Key/Secret 写进脚本。

## 贡献图日报.py

```bash
export GITHUB_TOKEN='ghp_xxx'      # GitHub 个人访问令牌（只读权限即可，不要用账号密码）
export GITHUB_LOGIN='your-login'  # 要统计的 GitHub 用户名
python3 贡献图日报.py              # 摘要打印到 stdout
```

`REPORT_DIR` 可选，默认当前目录；脚本只调用 GitHub API，不访问网页。

## 注意

- 默认路径基于 `~/.dsh`、`~/bin`，按环境调整。
- 域名续期接口和 DSH 日志目录是业务示例，复用前先核对接口/字段。
- 不要把任何真实 Key、令牌、日志或导出的个人数据提交到仓库。
