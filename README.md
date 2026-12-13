# 游戏管理工作台（Game Ops Workbench）

面向独立开发者与小型游戏团队的**本地多游戏、多平台、多版本运营与研发管理工作台**（开源结构模板版，已移除个人真实运营数据与私有脚本，内置完整示例数据开箱即用）。

---

## 核心解决的三个问题

1. **看数据（双维度透视 + 平台考核）**
   - **按平台看游戏**：横向对比同一平台（如 TapTap、微信小游戏、小红书、Steam 等）下多款游戏的表现排行与趋势。
   - **按游戏看平台**：查看单款游戏在多个平台的数据对比，并在折线图上叠加**版本发布打点（Release Markers）**，直观验证每次发版效果。
   - **通用指标 + 考核标准**：统一沉淀 7 项通用指标（曝光、日活、当日未完结时的**预计日活**、次日留存、收益、评分、平均游戏时长），并为每个平台配置专属考核指标与达标线（绿/黄/红状态）。
2. **看版本（规划与多平台矩阵）**
   - 维护每款游戏的版本规划（Roadmap）与 Markdown 迭代日志（Changelog），通过**版本-平台矩阵**一眼看清各平台当前线上版本与审核状态。
3. **看计划（待办与目标管理）**
   - 跨游戏全局待办中心（支持列表/看板双视图、关联具体版本与平台）+ 周期目标管理 + 首页今日聚焦与智能提醒（考核预警、数据异动、版本落后）。

---

## 系统架构

```mermaid
flowchart LR
    Cron["定时调度 / AI Agent"] -->|"调用采集器"| Collector["平台采集脚本 (SYNC_COMMAND)"]
    UI["工作台前端 (React + Vite)"] -->|"一键更新 /api/sync/trigger"| Backend["Express API (Node 24)"]
    Backend -->|"按平台隔离拉起"| Collector
    Collector -->|"标准幂等入库 /api/metrics/ingest"| Backend
    Backend --> DB[("SQLite (node:sqlite)")]
    Backend -->|"双维度聚合 / 考核判定 / DAU 预测"| UI
```

### 技术栈（KISS 原则）
- **运行时**：Node.js v24+（直接使用内置 `node:sqlite`，零原生编译依赖）
- **后端**：Express + TypeScript (`tsx`)
- **前端**：React 19 + TypeScript + Vite + Tailwind CSS + Lucide Icons
- **存储**：单文件本地 SQLite（首次启动自动在 `data/workbench.db` 建表并写入 4 款虚构示例游戏与近 30 天演示数据）

---

## 快速启动

环境要求：Node.js 24+、pnpm 9+（或 npm）。

```bash
# 1. 安装依赖
pnpm install

# 2. 开发模式启动（前端 http://127.0.0.1:5173，后端 API http://127.0.0.1:3001）
pnpm dev
```

生产构建与运行：

```bash
pnpm build
pnpm start
# 构建后访问 http://127.0.0.1:3001（Express 同时托管前端与 API）
```

运行类型检查与自动化测试：

```bash
pnpm typecheck
pnpm test
```

---

## 目录结构

```text
├── client/src/           # 前端页面与组件
│   ├── dashboard.tsx     # 总览仪表盘（汇总卡片、智能提醒、今日聚焦）
│   ├── analytics.tsx     # 双维度数据中心（按平台看游戏 / 按游戏看平台）
│   ├── trend.tsx         # 每日/分时趋势图与版本发布打点组件
│   ├── games.tsx         # 游戏列表、版本时间轴与版本-平台矩阵
│   ├── tasks.tsx         # 待办中心（列表 & 三列看板）
│   ├── goals.tsx         # 周/阶段目标管理
│   ├── platforms.tsx     # 平台与考核标准规则配置
│   ├── metrics-editor.tsx# 手动补录与 CSV 批量导入弹窗
│   └── operations.tsx    # 一键同步触发与同步日志抽屉
├── server/               # 后端服务与核心逻辑
│   ├── schema.ts         # SQLite 完整表结构与平滑迁移
│   ├── db.ts             # 数据库初始化与虚构示例种子数据
│   ├── app.ts            # Express REST API 路由
│   ├── analytics.ts      # 双维度聚合、考核红黄绿判定、异动与落后提醒
│   ├── dau-forecast.ts   # 当日未完结全天 DAU 预测算法
│   ├── metrics.ts        # 标准批量入库（幂等覆盖、汇率折算、预计日活兜底）
│   ├── sync.ts           # 一键同步引擎与单平台失败隔离
│   ├── csv.ts            # CSV 解析预览与行级错误校验
│   └── *.test.ts         # Node Test 自动化集成测试
├── shared/               # 前后端共用类型与状态枚举
└── scripts/              # 采集器接入示例与辅助脚本
    ├── example-collector.mjs # 通用平台采集器接入参考脚本
    └── tapdb-account-dau.mjs # 账号日活快照写入参考逻辑
```

---

## 对接定时取数与「一键更新」

工作台采用**采集与展示解耦**的设计，无论用 AI Agent、官方 API 还是定时脚本取数，均通过同一套标准接口入库：

### 1. 标准数据入库接口（`POST /api/metrics/ingest`）

支持按 `(game_id, platform_id, stat_date)` 幂等覆盖写入，单批最多 500 条，单条校验失败不阻断其他记录入库。

```bash
curl -X POST http://127.0.0.1:3001/api/metrics/ingest \
  -H 'Content-Type: application/json' \
  -d '{
    "records": [{
      "game_slug": "fog-diner",
      "platform_id": "taptap",
      "stat_date": "2026-12-01",
      "is_final": true,
      "impressions": 45200,
      "dau": 6400,
      "d1_retention": 36.8,
      "revenue": 420.5,
      "currency": "CNY",
      "rating": 8.4,
      "avg_playtime_sec": 980,
      "extra_metrics": { "click_rate": 10.2 },
      "source": "ai_sync"
    }]
  }'
```

- **汇率折算**：支持通过环境变量 `METRICS_FX_RATES='{"USD":7.2,"EUR":7.8}'` 配置外币折算人民币汇率。
- **预计日活兜底**：当日未完结（`is_final: false`）若未提供 `estimated_dau`，后端按当前已过时长自动估算；次日传入 `is_final: true` 定稿时自动清空预计值。

### 2. 接入前端「一键更新」按钮

启动后端时通过 `SYNC_COMMAND` 指定你自己的采集脚本（可参考 `scripts/example-collector.mjs`）：

```bash
SYNC_COMMAND='node scripts/example-collector.mjs' pnpm start
```

点击工作台「一键更新全部数据」或定时调用 `POST /api/sync/trigger` 时，后端会为每个启用平台独立执行一次命令并注入 `SYNC_JOB_ID`、`SYNC_PLATFORM_ID`、`SYNC_GAME_ID`、`INGEST_URL`。单个平台失败（如登录态过期）会被隔离记录，不影响其他平台入库。

### 3. 手动补录与 CSV 兜底

在「数据中心」或「同步日志」中可直接打开**手动补录 / CSV 导入**弹窗，支持粘贴 CSV 文本预览有效行与行级错误，一键补齐任意日期数据。
