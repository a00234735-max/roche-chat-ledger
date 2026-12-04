(() => {
  const PLUGIN_ID = "chat-ledger";
  const APP_ID = "chat-ledger-home";

  const STORAGE_KEYS = {
    CONFIG: "config",
    RECORDS: "records",
    IGNORED: "ignoredSyncKeys"
  };

  const LOCAL_MIRROR_KEY = "roche_plugin_chat_ledger_snapshot_v1";

  const DEFAULT_CONFIG = {
    initialBalance: 0,
    monthlyBudget: 0,
    currency: "¥",
    autoSyncOnOpen: true,
    injectContext: true
  };

  const CATEGORIES = ["餐饮", "交通", "购物", "娱乐", "日用", "房租水电", "医疗", "工资", "红包转账", "兼职副业", "其他"];

  /* ======================== 基础与金额工具 ======================== */

  function roundMoney(num) {
    const n = Number(num);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
  }

  function formatMoney(num, currency = "¥") {
    const n = roundMoney(num);
    const sign = n < 0 ? "-" : "";
    const abs = Math.abs(n).toFixed(2);
    return `${sign}${currency}${abs}`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function getCurrentMonthKey(ts = Date.now()) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function formatDateTime(ts) {
    const d = new Date(ts || Date.now());
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function parseDateTimeToTs(str, fallbackTs) {
    const s = String(str || "").trim();
    if (!s) return fallbackTs || Date.now();

    const base = new Date(fallbackTs || Date.now());
    // 匹配 YYYY-MM-DD HH:mm 或 YYYY/MM/DD HH:mm 或 YYYY-MM-DD
    const full = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{1,2}))?/);
    if (full) {
      const d = new Date(
        Number(full[1]),
        Number(full[2]) - 1,
        Number(full[3]),
        full[4] !== undefined ? Number(full[4]) : base.getHours(),
        full[5] !== undefined ? Number(full[5]) : base.getMinutes()
      );
      if (!Number.isNaN(d.getTime())) return d.getTime();
    }

    // 匹配 MM-DD HH:mm 或 MM月DD日
    const short = s.match(/(\d{1,2})[-/.月](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{1,2}))?/);
    if (short) {
      const d = new Date(
        base.getFullYear(),
        Number(short[1]) - 1,
        Number(short[2]),
        short[3] !== undefined ? Number(short[3]) : base.getHours(),
        short[4] !== undefined ? Number(short[4]) : base.getMinutes()
      );
      if (!Number.isNaN(d.getTime())) return d.getTime();
    }

    return fallbackTs || Date.now();
  }

  function simpleHash(str) {
    let h = 0;
    const s = String(str || "");
    for (let i = 0; i < s.length; i += 1) {
      h = (h * 31 + s.charCodeAt(i)) | 0;
    }
    return Math.abs(h).toString(36);
  }

  /* ======================== 存储与镜像 ======================== */

  function readMirror() {
    try {
      const raw = window.localStorage.getItem(LOCAL_MIRROR_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeMirror(snapshot) {
    try {
      window.localStorage.setItem(LOCAL_MIRROR_KEY, JSON.stringify(snapshot));
    } catch {
      // 忽略异常
    }
  }

  function removeMirror() {
    try {
      window.localStorage.removeItem(LOCAL_MIRROR_KEY);
    } catch {
      // 忽略异常
    }
  }

  async function loadAllData(roche) {
    let config = null;
    let records = null;
    let ignored = null;

    if (roche?.storage?.get) {
      config = await roche.storage.get(STORAGE_KEYS.CONFIG);
      records = await roche.storage.get(STORAGE_KEYS.RECORDS);
      ignored = await roche.storage.get(STORAGE_KEYS.IGNORED);
    } else {
      const snap = readMirror();
      if (snap) {
        config = snap.config;
        records = snap.records;
        ignored = snap.ignored;
      }
    }

    return {
      config: { ...DEFAULT_CONFIG, ...(config || {}) },
      records: Array.isArray(records) ? records : [],
      ignored: Array.isArray(ignored) ? ignored : []
    };
  }

  async function saveAllData(roche, data) {
    const cleanConfig = {
      ...DEFAULT_CONFIG,
      ...(data.config || {}),
      initialBalance: roundMoney(data.config?.initialBalance || 0),
      monthlyBudget: Math.max(0, roundMoney(data.config?.monthlyBudget || 0))
    };
    const cleanRecords = Array.isArray(data.records) ? data.records : [];
    const cleanIgnored = Array.isArray(data.ignored) ? data.ignored.slice(-500) : [];

    if (roche?.storage?.set) {
      await roche.storage.set(STORAGE_KEYS.CONFIG, cleanConfig);
      await roche.storage.set(STORAGE_KEYS.RECORDS, cleanRecords);
      await roche.storage.set(STORAGE_KEYS.IGNORED, cleanIgnored);
    }

    writeMirror({
      config: cleanConfig,
      records: cleanRecords,
      ignored: cleanIgnored,
      updatedAt: Date.now()
    });

    return { config: cleanConfig, records: cleanRecords, ignored: cleanIgnored };
  }

  /* ======================== 账单解析与精确核算 ======================== */

  /**
   * 从角色消息中提取所有固定格式记账行：
   * 支持：【记账｜支出｜38.5｜餐饮｜2026-12-04 12:30｜午饭吃拉面】
   * 也兼容半角 []、|、带 ¥/+/- 的金额
   */
  function parseLedgerLinesFromText(text, meta = {}) {
    const raw = String(text || "");
    const regex = /[\[【]\s*记账\s*[|｜]\s*(收入|支出)\s*[|｜]\s*[¥￥+-]?\s*(\d+(?:\.\d{1,2})?)\s*[|｜]\s*([^|｜\]】]+?)\s*[|｜]\s*([^|｜\]】]+?)\s*[|｜]\s*([^\]】]+?)\s*[\]】]/g;

    const results = [];
    let match;
    let idx = 0;

    while ((match = regex.exec(raw)) !== null) {
      const type = match[1] === "收入" ? "income" : "expense";
      const amount = roundMoney(match[2]);
      const category = String(match[3] || "其他").trim();
      const dateStr = String(match[4] || "").trim();
      const note = String(match[5] || "").trim();

      if (amount <= 0) continue;

      const ts = parseDateTimeToTs(dateStr, meta.timestamp || Date.now());
      const syncKey = `${meta.conversationId || "unknown"}::${meta.msgKey || "msg"}::${idx}`;

      results.push({
        id: crypto.randomUUID ? crypto.randomUUID() : `rec-${Date.now()}-${idx}`,
        syncKey,
        type,
        amount,
        category,
        timestamp: ts,
        dateText: formatDateTime(ts),
        monthKey: getCurrentMonthKey(ts),
        note,
        recordedBy: meta.recordedBy || "角色",
        conversationName: meta.conversationName || "",
        source: "chat"
      });
      idx += 1;
    }

    return results;
  }

  /**
   * 按时间正序计算每笔后的结余，并统计指定月份和总账本概况
   */
  function computeLedger(records, config, targetMonthKey) {
    const initial = roundMoney(config.initialBalance || 0);
    const sortedAsc = [...records].sort((a, b) => {
      const diff = (a.timestamp || 0) - (b.timestamp || 0);
      if (diff !== 0) return diff;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });

    let running = initial;
    const enrichedAsc = sortedAsc.map((r) => {
      const delta = r.type === "income" ? roundMoney(r.amount) : -roundMoney(r.amount);
      running = roundMoney(running + delta);
      return {
        ...r,
        monthKey: r.monthKey || getCurrentMonthKey(r.timestamp),
        balanceAfter: running
      };
    });

    const currentBalance = running;
    const monthKey = targetMonthKey || getCurrentMonthKey();

    let monthIncome = 0;
    let monthExpense = 0;
    const categoryExpenseMap = new Map();
    const recorderCountMap = new Map();
    const monthSet = new Set([getCurrentMonthKey()]);

    for (const r of enrichedAsc) {
      monthSet.add(r.monthKey);
      if (r.monthKey === monthKey) {
        if (r.type === "income") {
          monthIncome = roundMoney(monthIncome + r.amount);
        } else {
          monthExpense = roundMoney(monthExpense + r.amount);
          const cat = r.category || "其他";
          categoryExpenseMap.set(cat, roundMoney((categoryExpenseMap.get(cat) || 0) + r.amount));
        }
        const who = r.recordedBy || "手动记账";
        recorderCountMap.set(who, (recorderCountMap.get(who) || 0) + 1);
      }
    }

    const monthNet = roundMoney(monthIncome - monthExpense);
    const budget = Math.max(0, roundMoney(config.monthlyBudget || 0));
    const budgetRemaining = budget > 0 ? roundMoney(budget - monthExpense) : null;
    const budgetPercent = budget > 0 ? Math.round((monthExpense / budget) * 100) : 0;

    const categoryStats = [...categoryExpenseMap.entries()]
      .map(([category, amount]) => ({
        category,
        amount,
        percent: monthExpense > 0 ? Math.round((amount / monthExpense) * 100) : 0
      }))
      .sort((a, b) => b.amount - a.amount);

    const recorderStats = [...recorderCountMap.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    const availableMonths = [...monthSet].sort((a, b) => b.localeCompare(a));

    return {
      currentBalance,
      initialBalance: initial,
      monthKey,
      monthIncome,
      monthExpense,
      monthNet,
      budget,
      budgetRemaining,
      budgetPercent,
      categoryStats,
      recorderStats,
      availableMonths,
      recordsDesc: [...enrichedAsc].reverse()
    };
  }

  /**
   * 扫描所有单聊与群聊的最近消息，自动把新记账行同步进总账本
   */
  async function syncFromAllChats(roche, state) {
    if (!roche?.conversation?.list || !roche?.memory?.getShortTerm) {
      return { added: 0, scannedChats: 0 };
    }

    const conversations = (await roche.conversation.list()) || [];
    const existingKeys = new Set(state.records.map((r) => r.syncKey).filter(Boolean));
    const ignoredKeys = new Set(state.ignored || []);
    let added = 0;

    for (const conv of conversations) {
      const conversationId = conv.conversationId || conv.id;
      if (!conversationId) continue;

      const convName = conv.handle || conv.name || conv.title || "会话";
      let messages = [];
      try {
        messages = (await roche.memory.getShortTerm({ conversationId, limit: 80 })) || [];
      } catch {
        continue;
      }

      for (const msg of messages) {
        const text = msg?.text || "";
        if (!text.includes("记账")) continue;

        const msgKey = msg.id || `${msg.timestamp || 0}_${simpleHash(text)}`;
        const recordedBy = msg.senderHandle || msg.senderName || convName || "角色";
        const parsedList = parseLedgerLinesFromText(text, {
          conversationId,
          msgKey,
          timestamp: msg.timestamp || Date.now(),
          recordedBy,
          conversationName: convName
        });

        for (const item of parsedList) {
          if (existingKeys.has(item.syncKey) || ignoredKeys.has(item.syncKey)) continue;
          state.records.push(item);
          existingKeys.add(item.syncKey);
          added += 1;
        }
      }
    }

    if (added > 0) {
      await saveAllData(roche, state);
    }

    return { added, scannedChats: conversations.length };
  }

  /* ======================== 注入给所有角色的共享总账本上下文 ======================== */

  const LEDGER_PROMPT_RULE = [
    "[共享总账本记账规则]",
    "1. 你与其他角色共同维护用户的同一份「总账本」。只有当用户明确提到花钱、支出、收入、发工资、收红包、报销，或主动让你帮忙记账时，才需要记账；平时闲聊不要乱记。",
    "2. 记账时，请在自然回复的末尾另起一行，严格输出以下单行格式（不要使用代码块，如有多笔则每笔占一行）：",
    "【记账｜支出或收入｜金额数字｜分类｜YYYY-MM-DD HH:mm｜简短事由】",
    "示例：【记账｜支出｜38.5｜餐饮｜2026-12-04 12:30｜午饭吃拉面】",
    "常用分类：餐饮、交通、购物、娱乐、日用、房租水电、医疗、工资、红包转账、兼职副业、其他。",
    "3. 请结合下方「当前共享总账本状态」，在自然对话中顺带告诉用户这笔之后大概剩多少钱，或本月已收/已支与预算剩余情况（无需调用任何外部工具）。"
  ].join("\n");

  function buildSharedLedgerContext(data) {
    if (!data?.config?.injectContext) return null;
    const c = data.config.currency || "¥";
    const thisMonth = getCurrentMonthKey();
    const summary = computeLedger(data.records, data.config, thisMonth);

    const lines = [
      `[用户当前共享总账本状态（${thisMonth}）]`,
      `- 初始余额：${formatMoney(summary.initialBalance, c)}`,
      `- 当前总余额（已同步）：${formatMoney(summary.currentBalance, c)}`,
      `- 本月总收入：${formatMoney(summary.monthIncome, c)}`,
      `- 本月总支出：${formatMoney(summary.monthExpense, c)}`,
      `- 本月净结余：${formatMoney(summary.monthNet, c)}`
    ];

    if (summary.budget > 0) {
      const budgetNote =
        summary.budgetRemaining < 0
          ? `已超支 ${formatMoney(Math.abs(summary.budgetRemaining), c)}`
          : `剩余 ${formatMoney(summary.budgetRemaining, c)}（已用 ${summary.budgetPercent}%）`;
      lines.push(`- 本月预算：${formatMoney(summary.budget, c)}（${budgetNote}）`);
    } else {
      lines.push("- 本月预算：未设置");
    }

    const recent = summary.recordsDesc.slice(0, 5);
    if (recent.length) {
      lines.push("- 最近 5 笔流水：");
      for (const r of recent) {
        const sign = r.type === "income" ? "+" : "-";
        lines.push(
          `  * ${r.dateText} | ${r.category} | ${sign}${formatMoney(r.amount, c)} | ${r.note} | 笔后余额 ${formatMoney(r.balanceAfter, c)}（记录者：${r.recordedBy}）`
        );
      }
    } else {
      lines.push("- 最近流水：暂无已同步记录");
    }

    return lines.join("\n");
  }

  /* ======================== 插件 App 界面 ======================== */

  const APP_CSS = `
    .roche-plugin-chat-ledger {
      display: flex; flex-direction: column; width: 100%; height: 100%;
      min-width: 0; min-height: 0; overflow: hidden; background: transparent;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      color: inherit; font-size: 14px;
    }
    .roche-plugin-chat-ledger * { box-sizing: border-box; }
    .roche-plugin-chat-ledger .page-header {
      flex: 0 0 auto; padding: 14px 20px 10px; border-bottom: 1px solid rgba(128, 128, 128, 0.18);
    }
    .roche-plugin-chat-ledger .header-top {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px;
    }
    .roche-plugin-chat-ledger .header-title { font-size: 17px; font-weight: 600; margin: 0; }
    .roche-plugin-chat-ledger .back-btn,
    .roche-plugin-chat-ledger .sync-btn {
      border: none; background: transparent; color: inherit; font-size: 13px; cursor: pointer; padding: 4px 6px;
    }
    .roche-plugin-chat-ledger .sync-btn {
      border: 1px solid rgba(128, 128, 128, 0.28); border-radius: 999px; padding: 4px 10px; font-size: 12px;
    }
    .roche-plugin-chat-ledger .tabs { display: flex; gap: 8px; flex-wrap: wrap; }
    .roche-plugin-chat-ledger .tab-btn {
      border: 1px solid rgba(128, 128, 128, 0.26); background: transparent; color: inherit;
      border-radius: 999px; padding: 5px 14px; font-size: 13px; cursor: pointer;
    }
    .roche-plugin-chat-ledger .tab-btn.active { background: #10b981; border-color: #10b981; color: #ffffff; }
    .roche-plugin-chat-ledger .page-content { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 16px 20px 28px; }
    .roche-plugin-chat-ledger .summary-grid {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px;
    }
    .roche-plugin-chat-ledger .metric-box {
      padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(128, 128, 128, 0.2);
      background: rgba(128, 128, 128, 0.04);
    }
    .roche-plugin-chat-ledger .metric-label { font-size: 11px; opacity: 0.72; margin-bottom: 4px; }
    .roche-plugin-chat-ledger .metric-value { font-size: 15px; font-weight: 700; word-break: break-all; }
    .roche-plugin-chat-ledger .income-text { color: #059669; }
    .roche-plugin-chat-ledger .expense-text { color: #e11d48; }
    .roche-plugin-chat-ledger .budget-bar-wrap {
      margin-bottom: 14px; padding: 10px 12px; border-radius: 10px;
      border: 1px solid rgba(128, 128, 128, 0.18); background: rgba(128, 128, 128, 0.04);
    }
    .roche-plugin-chat-ledger .budget-head {
      display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px;
    }
    .roche-plugin-chat-ledger .progress-track {
      width: 100%; height: 7px; border-radius: 999px; background: rgba(128, 128, 128, 0.18); overflow: hidden;
    }
    .roche-plugin-chat-ledger .progress-fill { height: 100%; border-radius: 999px; background: #10b981; }
    .roche-plugin-chat-ledger .progress-fill.warn { background: #f59e0b; }
    .roche-plugin-chat-ledger .progress-fill.over { background: #e11d48; }
    .roche-plugin-chat-ledger .filter-bar {
      display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px;
    }
    .roche-plugin-chat-ledger .filter-bar select {
      padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(128, 128, 128, 0.28);
      background: rgba(128, 128, 128, 0.05); color: inherit; font-size: 12px;
    }
    .roche-plugin-chat-ledger .tx-row {
      padding: 11px 0; border-bottom: 1px solid rgba(128, 128, 128, 0.16);
      display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
    }
    .roche-plugin-chat-ledger .tx-left { min-width: 0; flex: 1; }
    .roche-plugin-chat-ledger .tx-title { font-weight: 600; font-size: 14px; margin-bottom: 3px; word-break: break-word; }
    .roche-plugin-chat-ledger .tx-cat {
      display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 6px;
      background: rgba(128, 128, 128, 0.14); margin-right: 6px; font-weight: 500;
    }
    .roche-plugin-chat-ledger .tx-meta { font-size: 12px; opacity: 0.72; }
    .roche-plugin-chat-ledger .tx-right { text-align: right; flex-shrink: 0; }
    .roche-plugin-chat-ledger .tx-amt { font-size: 15px; font-weight: 700; }
    .roche-plugin-chat-ledger .tx-bal { font-size: 11px; opacity: 0.75; margin-top: 2px; }
    .roche-plugin-chat-ledger .tx-del {
      border: none; background: transparent; color: #e11d48; font-size: 11px; cursor: pointer; padding: 2px 0 0; opacity: 0.8;
    }
    .roche-plugin-chat-ledger .cat-row { margin-bottom: 10px; }
    .roche-plugin-chat-ledger .cat-head { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px; }
    .roche-plugin-chat-ledger .field { margin-bottom: 14px; }
    .roche-plugin-chat-ledger .field label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
    .roche-plugin-chat-ledger .field input,
    .roche-plugin-chat-ledger .field select {
      width: 100%; padding: 9px 11px; border: 1px solid rgba(128, 128, 128, 0.3);
      border-radius: 8px; background: rgba(128, 128, 128, 0.05); color: inherit; font-size: 13px;
    }
    .roche-plugin-chat-ledger .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .roche-plugin-chat-ledger .check-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 13px; }
    .roche-plugin-chat-ledger .btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .roche-plugin-chat-ledger .btn {
      border: 1px solid rgba(128, 128, 128, 0.3); background: transparent; color: inherit;
      border-radius: 8px; padding: 8px 14px; font-size: 13px; cursor: pointer;
    }
    .roche-plugin-chat-ledger .btn.primary { background: #10b981; border-color: #10b981; color: #ffffff; }
    .roche-plugin-chat-ledger .btn.danger { border-color: #e11d48; color: #e11d48; }
    .roche-plugin-chat-ledger .hint { font-size: 12px; opacity: 0.72; margin-top: 4px; line-height: 1.45; }
    .roche-plugin-chat-ledger .manual-box {
      padding: 12px; border-radius: 10px; border: 1px solid rgba(128, 128, 128, 0.22);
      margin-bottom: 14px; background: rgba(128, 128, 128, 0.04);
    }
  `;

  function createAppDefinition() {
    let styleEl = null;

    return {
      id: APP_ID,
      name: "聊天记账本",
      icon: "extension",
      iconImage: "",

      async mount(container, roche) {
        styleEl = document.createElement("style");
        styleEl.id = "roche-plugin-chat-ledger-style";
        styleEl.textContent = APP_CSS;
        document.head.appendChild(styleEl);

        let state = await loadAllData(roche);
        let currentTab = "flow"; // "flow" (单笔流水) | "month" (月度账单) | "settings" (余额与预算)
        let selectedMonth = getCurrentMonthKey();
        let filterType = "all"; // "all" | "expense" | "income"
        let showManualAdd = false;
        let syncing = false;

        const root = document.createElement("div");
        root.className = "roche-plugin-chat-ledger";
        container.replaceChildren(root);

        async function doSync(silent = false) {
          syncing = true;
          render();
          try {
            const res = await syncFromAllChats(roche, state);
            if (!silent || res.added > 0) {
              roche.ui.toast(
                res.added > 0
                  ? `已从 ${res.scannedChats} 个会话同步 ${res.added} 笔新账单`
                  : `已扫描 ${res.scannedChats} 个会话，暂无新账单`
              );
            }
          } catch (err) {
            if (!silent) roche.ui.toast(`同步失败：${err?.message || String(err)}`);
          } finally {
            syncing = false;
            render();
          }
        }

        function renderTopSummary(summary) {
          const c = state.config.currency || "¥";
          const fillClass =
            summary.budgetPercent >= 100 ? "over" : summary.budgetPercent >= 80 ? "warn" : "";

          return `
            <div class="summary-grid">
              <div class="metric-box">
                <div class="metric-label">当前总余额</div>
                <div class="metric-value">${escapeHtml(formatMoney(summary.currentBalance, c))}</div>
              </div>
              <div class="metric-box">
                <div class="metric-label">${escapeHtml(summary.monthKey)} 支出</div>
                <div class="metric-value expense-text">${escapeHtml(formatMoney(summary.monthExpense, c))}</div>
              </div>
              <div class="metric-box">
                <div class="metric-label">${escapeHtml(summary.monthKey)} 收入</div>
                <div class="metric-value income-text">${escapeHtml(formatMoney(summary.monthIncome, c))}</div>
              </div>
            </div>
            ${
              summary.budget > 0
                ? `<div class="budget-bar-wrap">
                    <div class="budget-head">
                      <span>本月预算：${escapeHtml(formatMoney(summary.budget, c))}</span>
                      <span class="${summary.budgetRemaining < 0 ? "expense-text" : ""}">
                        ${
                          summary.budgetRemaining < 0
                            ? `已超支 ${escapeHtml(formatMoney(Math.abs(summary.budgetRemaining), c))}`
                            : `剩余 ${escapeHtml(formatMoney(summary.budgetRemaining, c))}（${summary.budgetPercent}%）`
                        }
                      </span>
                    </div>
                    <div class="progress-track">
                      <div class="progress-fill ${fillClass}" style="width:${Math.min(100, summary.budgetPercent)}%;"></div>
                    </div>
                  </div>`
                : ""
            }
          `;
        }

        function renderFlowTab(el, summary) {
          const c = state.config.currency || "¥";
          const filtered = summary.recordsDesc.filter((r) => {
            if (selectedMonth !== "ALL" && r.monthKey !== selectedMonth) return false;
            if (filterType !== "all" && r.type !== filterType) return false;
            return true;
          });

          el.innerHTML = `
            ${renderTopSummary(summary)}
            <div class="filter-bar">
              <select id="f-month">
                <option value="ALL" ${selectedMonth === "ALL" ? "selected" : ""}>全部月份</option>
                ${summary.availableMonths
                  .map((m) => `<option value="${escapeHtml(m)}" ${selectedMonth === m ? "selected" : ""}>${escapeHtml(m)}</option>`)
                  .join("")}
              </select>
              <select id="f-type">
                <option value="all" ${filterType === "all" ? "selected" : ""}>全部收支</option>
                <option value="expense" ${filterType === "expense" ? "selected" : ""}>仅看支出</option>
                <option value="income" ${filterType === "income" ? "selected" : ""}>仅看收入</option>
              </select>
              <button type="button" class="btn primary" id="toggle-manual" style="padding:5px 12px;font-size:12px;">
                ${showManualAdd ? "收起补记" : "+ 手动记一笔"}
              </button>
            </div>

            ${
              showManualAdd
                ? `<div class="manual-box">
                    <div class="two-col">
                      <div class="field" style="margin-bottom:10px;">
                        <label>类型</label>
                        <select id="m-type">
                          <option value="expense">支出</option>
                          <option value="income">收入</option>
                        </select>
                      </div>
                      <div class="field" style="margin-bottom:10px;">
                        <label>金额</label>
                        <input id="m-amount" type="number" step="0.01" placeholder="例如 38.5" />
                      </div>
                    </div>
                    <div class="two-col">
                      <div class="field" style="margin-bottom:10px;">
                        <label>分类</label>
                        <select id="m-cat">
                          ${CATEGORIES.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join("")}
                        </select>
                      </div>
                      <div class="field" style="margin-bottom:10px;">
                        <label>事由</label>
                        <input id="m-note" type="text" placeholder="买了什么 / 什么事" />
                      </div>
                    </div>
                    <button type="button" class="btn primary" id="m-submit">保存到总账本</button>
                  </div>`
                : ""
            }

            ${
              filtered.length
                ? filtered
                    .map(
                      (r) => `
                    <div class="tx-row">
                      <div class="tx-left">
                        <div class="tx-title">
                          <span class="tx-cat">${escapeHtml(r.category || "其他")}</span>${escapeHtml(r.note || "（无事由）")}
                        </div>
                        <div class="tx-meta">
                          ${escapeHtml(r.dateText)} · 记录者：${escapeHtml(r.recordedBy || "手动")}
                        </div>
                      </div>
                      <div class="tx-right">
                        <div class="tx-amt ${r.type === "income" ? "income-text" : "expense-text"}">
                          ${r.type === "income" ? "+" : "-"}${escapeHtml(formatMoney(r.amount, c))}
                        </div>
                        <div class="tx-bal">笔后剩 ${escapeHtml(formatMoney(r.balanceAfter, c))}</div>
                        <button type="button" class="tx-del" data-del-id="${escapeHtml(r.id)}">删除</button>
                      </div>
                    </div>
                  `
                    )
                    .join("")
                : `<div class="hint">当前筛选下暂无账单记录。在任意单聊或群聊里告诉角色你花了多少钱，再点右上角「同步聊天」即可自动入账。</div>`
            }
          `;

          el.querySelector("#f-month").onchange = (e) => {
            selectedMonth = e.target.value;
            render();
          };
          el.querySelector("#f-type").onchange = (e) => {
            filterType = e.target.value;
            render();
          };
          el.querySelector("#toggle-manual").onclick = () => {
            showManualAdd = !showManualAdd;
            render();
          };

          const mSubmit = el.querySelector("#m-submit");
          if (mSubmit) {
            mSubmit.onclick = async () => {
              const amount = roundMoney(el.querySelector("#m-amount").value);
              if (amount <= 0) {
                roche.ui.toast("请输入大于 0 的金额");
                return;
              }
              const now = Date.now();
              state.records.push({
                id: crypto.randomUUID ? crypto.randomUUID() : `manual-${now}`,
                syncKey: "",
                type: el.querySelector("#m-type").value,
                amount,
                category: el.querySelector("#m-cat").value,
                timestamp: now,
                dateText: formatDateTime(now),
                monthKey: getCurrentMonthKey(now),
                note: el.querySelector("#m-note").value.trim() || "手动补记",
                recordedBy: "我自己",
                source: "manual"
              });
              state = await saveAllData(roche, state);
              showManualAdd = false;
              roche.ui.toast("已记入总账本");
              render();
            };
          }

          el.querySelectorAll("[data-del-id]").forEach((btn) => {
            btn.onclick = async () => {
              const target = state.records.find((r) => r.id === btn.dataset.delId);
              if (!target) return;
              const ok = await roche.ui.confirm({
                title: "删除这笔记录",
                message: `确定删除「${target.category} ${formatMoney(target.amount, c)} - ${target.note}」吗？`
              });
              if (!ok) return;
              if (target.syncKey) state.ignored.push(target.syncKey);
              state.records = state.records.filter((r) => r.id !== target.id);
              state = await saveAllData(roche, state);
              roche.ui.toast("已删除并重算余额");
              render();
            };
          });
        }

        function renderMonthTab(el, summary) {
          const c = state.config.currency || "¥";
          const monthForView = selectedMonth === "ALL" ? getCurrentMonthKey() : selectedMonth;
          const mSum = computeLedger(state.records, state.config, monthForView);

          el.innerHTML = `
            <div class="filter-bar">
              <span style="font-weight:600;">查看月份：</span>
              <select id="m-select">
                ${mSum.availableMonths
                  .map((m) => `<option value="${escapeHtml(m)}" ${monthForView === m ? "selected" : ""}>${escapeHtml(m)}</option>`)
                  .join("")}
              </select>
            </div>

            ${renderTopSummary(mSum)}

            <div class="metric-box" style="margin-bottom:14px;">
              <div class="metric-label">${escapeHtml(monthForView)} 月度净结余（本月收入 - 本月支出）</div>
              <div class="metric-value ${mSum.monthNet >= 0 ? "income-text" : "expense-text"}">
                ${mSum.monthNet >= 0 ? "+" : ""}${escapeHtml(formatMoney(mSum.monthNet, c))}
              </div>
            </div>

            <div style="font-weight:600;margin-bottom:8px;">支出分类占比</div>
            ${
              mSum.categoryStats.length
                ? mSum.categoryStats
                    .map(
                      (item) => `
                    <div class="cat-row">
                      <div class="cat-head">
                        <span>${escapeHtml(item.category)}</span>
                        <span>${escapeHtml(formatMoney(item.amount, c))}（${item.percent}%）</span>
                      </div>
                      <div class="progress-track">
                        <div class="progress-fill" style="width:${item.percent}%;background:#e11d48;"></div>
                      </div>
                    </div>
                  `
                    )
                    .join("")
                : `<div class="hint" style="margin-bottom:14px;">本月暂无支出记录。</div>`
            }

            <div style="font-weight:600;margin:16px 0 8px;">谁帮你记的账</div>
            ${
              mSum.recorderStats.length
                ? mSum.recorderStats
                    .map(
                      (r) =>
                        `<div class="tx-row" style="padding:8px 0;">
                          <span>${escapeHtml(r.name)}</span>
                          <span style="opacity:0.75;">记了 ${r.count} 笔</span>
                        </div>`
                    )
                    .join("")
                : `<div class="hint">本月暂无记录。</div>`
            }
          `;

          el.querySelector("#m-select").onchange = (e) => {
            selectedMonth = e.target.value;
            render();
          };
        }

        function renderSettingsTab(el) {
          el.innerHTML = `
            <div class="field">
              <label for="s-init">初始余额（你填好后，所有笔后结余会自动重算）</label>
              <input id="s-init" type="number" step="0.01" value="${escapeHtml(state.config.initialBalance)}" placeholder="例如 5000" />
            </div>
            <div class="field">
              <label for="s-budget">每月预算（填 0 表示不设上限）</label>
              <input id="s-budget" type="number" step="0.01" value="${escapeHtml(state.config.monthlyBudget)}" placeholder="例如 3000" />
            </div>
            <div class="field">
              <label for="s-currency">货币符号</label>
              <input id="s-currency" type="text" value="${escapeHtml(state.config.currency)}" placeholder="¥" />
            </div>
            <label class="check-row">
              <input type="checkbox" id="s-auto-sync" ${state.config.autoSyncOnOpen ? "checked" : ""} />
              <span>每次打开记账本 App 时自动扫描所有聊天的新账单</span>
            </label>
            <label class="check-row">
              <input type="checkbox" id="s-inject" ${state.config.injectContext ? "checked" : ""} />
              <span>向所有单聊/群聊角色注入共享总账本状态（大家都能看到并记账）</span>
            </label>

            <div class="btn-row">
              <button type="button" class="btn primary" id="s-save">保存设置</button>
              <button type="button" class="btn danger" id="s-clear">清空全部账本数据</button>
            </div>

            <div class="hint" style="margin-top:16px;">
              角色记账格式（已通过 Prompt 自动教给所有角色，无需手动再写进人设）：<br/>
              <code>【记账｜支出｜38.5｜餐饮｜2026-12-04 12:30｜午饭吃拉面】</code>
            </div>
          `;

          el.querySelector("#s-save").onclick = async () => {
            state.config = {
              ...state.config,
              initialBalance: roundMoney(el.querySelector("#s-init").value || 0),
              monthlyBudget: Math.max(0, roundMoney(el.querySelector("#s-budget").value || 0)),
              currency: el.querySelector("#s-currency").value.trim() || "¥",
              autoSyncOnOpen: el.querySelector("#s-auto-sync").checked,
              injectContext: el.querySelector("#s-inject").checked
            };
            state = await saveAllData(roche, state);
            roche.ui.toast("设置已保存，余额已重新核算");
            render();
          };

          el.querySelector("#s-clear").onclick = async () => {
            const ok = await roche.ui.confirm({
              title: "清空全部账本数据",
              message: "将删除所有流水、初始余额、预算和同步记录，确定继续吗？"
            });
            if (!ok) return;
            await roche.storage.delete(STORAGE_KEYS.CONFIG);
            await roche.storage.delete(STORAGE_KEYS.RECORDS);
            await roche.storage.delete(STORAGE_KEYS.IGNORED);
            removeMirror();
            state = { config: { ...DEFAULT_CONFIG }, records: [], ignored: [] };
            roche.ui.toast("已清空全部账本数据");
            render();
          };
        }

        function render() {
          const monthForTop = selectedMonth === "ALL" ? getCurrentMonthKey() : selectedMonth;
          const summary = computeLedger(state.records, state.config, monthForTop);

          root.innerHTML = `
            <div class="page-header">
              <div class="header-top">
                <button type="button" class="back-btn" data-back>← 返回</button>
                <h1 class="header-title">聊天记账本</h1>
                <button type="button" class="sync-btn" data-sync ${syncing ? "disabled" : ""}>
                  ${syncing ? "同步中..." : "同步聊天"}
                </button>
              </div>
              <div class="tabs">
                <button type="button" class="tab-btn ${currentTab === "flow" ? "active" : ""}" data-tab="flow">单笔流水 (${state.records.length})</button>
                <button type="button" class="tab-btn ${currentTab === "month" ? "active" : ""}" data-tab="month">月度账单</button>
                <button type="button" class="tab-btn ${currentTab === "settings" ? "active" : ""}" data-tab="settings">余额与预算</button>
              </div>
            </div>
            <div class="page-content" id="ledger-content"></div>
          `;

          root.querySelector("[data-back]").onclick = () => roche.ui.closeApp();
          root.querySelector("[data-sync]").onclick = () => doSync(false);
          root.querySelectorAll("[data-tab]").forEach((btn) => {
            btn.onclick = () => {
              currentTab = btn.dataset.tab;
              render();
            };
          });

          const contentEl = root.querySelector("#ledger-content");
          if (currentTab === "flow") renderFlowTab(contentEl, summary);
          else if (currentTab === "month") renderMonthTab(contentEl, summary);
          else renderSettingsTab(contentEl);
        }

        render();
        if (state.config.autoSyncOnOpen) {
          doSync(true);
        }
      },

      async unmount(container) {
        if (styleEl) {
          styleEl.remove();
          styleEl = null;
        }
        container.replaceChildren();
      }
    };
  }

  /* ======================== 注册 Roche 插件（纯 Prompt，无 Tool） ======================== */

  window.RochePlugin.register({
    id: PLUGIN_ID,
    name: "聊天记账本",
    version: "1.0.0",
    apps: [createAppDefinition()],

    chat: {
      // 不设 scope = 对所有单聊和群聊生效，实现所有角色共享总账本
      promptOnly: LEDGER_PROMPT_RULE,

      async contextProvider() {
        const data = await loadAllData(null);
        return buildSharedLedgerContext(data);
      }
    }
  });
})();