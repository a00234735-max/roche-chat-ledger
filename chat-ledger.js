(() => {
  const PLUGIN_ID = "chat-ledger";
  const APP_ID = "chat-ledger-home";
  const CARD_TYPE_ID = "ledger-summary-card";
  const PLUS_ACTION_ID = "send-ledger-card";

  const STORAGE_KEYS = {
    CONFIG: "config",
    RECORDS: "records",
    IGNORED: "ignoredSyncKeys",
    REVIEWS: "monthlyReviews"
  };

  const LOCAL_MIRROR_KEY = "roche_plugin_chat_ledger_snapshot_v1";

  const DEFAULT_CATEGORIES = [
    "餐饮",
    "交通",
    "住宿旅行",
    "购物",
    "娱乐",
    "日用",
    "房租水电",
    "医疗",
    "工资",
    "红包转账",
    "兼职副业",
    "其他"
  ];

  const DEFAULT_CONFIG = {
    initialBalance: 0,
    monthlyBudget: 0,
    budgetWarnPercent: 80,
    currency: "¥",
    autoSyncOnOpen: true,
    injectContext: true,
    categories: [...DEFAULT_CATEGORIES],
    goalName: "",
    goalTarget: 0,
    goalSaved: 0
  };

  let activeCardStyleCount = 0;

  /* ======================== 基础与金额工具 ======================== */

  function roundMoney(num) {
    const n = Number(num);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
  }

  function formatMoney(num, currency = "¥") {
    const n = roundMoney(num);
    const sign = n < 0 ? "-" : "";
    return `${sign}${currency}${Math.abs(n).toFixed(2)}`;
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

  function getDateKey(ts = Date.now()) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatDateTime(ts) {
    const d = new Date(ts || Date.now());
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function parseDateTimeToTs(str, fallbackTs) {
    const s = String(str || "").trim();
    if (!s) return fallbackTs || Date.now();
    const base = new Date(fallbackTs || Date.now());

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
    let reviews = null;

    if (roche?.storage?.get) {
      config = await roche.storage.get(STORAGE_KEYS.CONFIG);
      records = await roche.storage.get(STORAGE_KEYS.RECORDS);
      ignored = await roche.storage.get(STORAGE_KEYS.IGNORED);
      reviews = await roche.storage.get(STORAGE_KEYS.REVIEWS);
    } else {
      const snap = readMirror();
      if (snap) {
        config = snap.config;
        records = snap.records;
        ignored = snap.ignored;
        reviews = snap.reviews;
      }
    }

    const mergedConfig = { ...DEFAULT_CONFIG, ...(config || {}) };
    if (!Array.isArray(mergedConfig.categories) || !mergedConfig.categories.length) {
      mergedConfig.categories = [...DEFAULT_CATEGORIES];
    }

    return {
      config: mergedConfig,
      records: Array.isArray(records) ? records : [],
      ignored: Array.isArray(ignored) ? ignored : [],
      reviews: reviews && typeof reviews === "object" ? reviews : {}
    };
  }

  async function saveAllData(roche, data) {
    const cats = Array.isArray(data.config?.categories)
      ? [...new Set(data.config.categories.map((c) => String(c || "").trim()).filter(Boolean))]
      : [...DEFAULT_CATEGORIES];

    const cleanConfig = {
      ...DEFAULT_CONFIG,
      ...(data.config || {}),
      initialBalance: roundMoney(data.config?.initialBalance || 0),
      monthlyBudget: Math.max(0, roundMoney(data.config?.monthlyBudget || 0)),
      budgetWarnPercent: Math.max(10, Math.min(100, Number(data.config?.budgetWarnPercent) || 80)),
      goalTarget: Math.max(0, roundMoney(data.config?.goalTarget || 0)),
      goalSaved: Math.max(0, roundMoney(data.config?.goalSaved || 0)),
      categories: cats.length ? cats : [...DEFAULT_CATEGORIES]
    };

    const cleanRecords = Array.isArray(data.records) ? data.records : [];
    const cleanIgnored = Array.isArray(data.ignored) ? data.ignored.slice(-600) : [];
    const cleanReviews = data.reviews && typeof data.reviews === "object" ? data.reviews : {};

    if (roche?.storage?.set) {
      await roche.storage.set(STORAGE_KEYS.CONFIG, cleanConfig);
      await roche.storage.set(STORAGE_KEYS.RECORDS, cleanRecords);
      await roche.storage.set(STORAGE_KEYS.IGNORED, cleanIgnored);
      await roche.storage.set(STORAGE_KEYS.REVIEWS, cleanReviews);
    }

    writeMirror({
      config: cleanConfig,
      records: cleanRecords,
      ignored: cleanIgnored,
      reviews: cleanReviews,
      updatedAt: Date.now()
    });

    return {
      config: cleanConfig,
      records: cleanRecords,
      ignored: cleanIgnored,
      reviews: cleanReviews
    };
  }

  /* ======================== 账单解析（记账 + 删账） ======================== */

  function parseLedgerLinesFromText(text, meta = {}) {
    const raw = String(text || "");
    const addRegex =
      /[\[【]\s*记账\s*[|｜]\s*(收入|支出)\s*[|｜]\s*[¥￥+-]?\s*(\d+(?:\.\d{1,2})?)\s*[|｜]\s*([^|｜\]】]+?)\s*[|｜]\s*([^|｜\]】]+?)\s*[|｜]\s*([^\]】]+?)\s*[\]】]/g;

    const delRegex =
      /[\[【]\s*删账\s*[|｜]\s*([^|｜\]】]+?)\s*[|｜]\s*[¥￥+-]?\s*(\d+(?:\.\d{1,2})?)\s*[\]】]/g;

    const added = [];
    const deleted = [];
    let match;
    let idx = 0;

    while ((match = addRegex.exec(raw)) !== null) {
      const type = match[1] === "收入" ? "income" : "expense";
      const amount = roundMoney(match[2]);
      const category = String(match[3] || "其他").trim();
      const dateStr = String(match[4] || "").trim();
      const note = String(match[5] || "").trim();
      if (amount <= 0) continue;

      const ts = parseDateTimeToTs(dateStr, meta.timestamp || Date.now());
      const syncKey = `${meta.conversationId || "unknown"}::${meta.msgKey || "msg"}::${idx}`;
      added.push({
        id: crypto.randomUUID ? crypto.randomUUID() : `rec-${Date.now()}-${idx}`,
        syncKey,
        type,
        amount,
        category,
        timestamp: ts,
        dateText: formatDateTime(ts),
        monthKey: getCurrentMonthKey(ts),
        dateKey: getDateKey(ts),
        note,
        recordedBy: meta.recordedBy || "角色",
        conversationName: meta.conversationName || "",
        source: "chat"
      });
      idx += 1;
    }

    let dIdx = 0;
    while ((match = delRegex.exec(raw)) !== null) {
      const note = String(match[1] || "").trim();
      const amount = roundMoney(match[2]);
      if (amount <= 0) continue;
      deleted.push({
        delKey: `del::${meta.conversationId || "unknown"}::${meta.msgKey || "msg"}::${dIdx}`,
        note,
        amount,
        timestamp: meta.timestamp || Date.now()
      });
      dIdx += 1;
    }

    return { added, deleted };
  }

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
        dateKey: r.dateKey || getDateKey(r.timestamp),
        balanceAfter: running
      };
    });

    const currentBalance = running;
    const monthKey = targetMonthKey || getCurrentMonthKey();
    const todayKey = getDateKey();

    let monthIncome = 0;
    let monthExpense = 0;
    let todayIncome = 0;
    let todayExpense = 0;

    const categoryExpenseMap = new Map();
    const recorderCountMap = new Map();
    const dailyExpenseMap = new Map();
    const dailyIncomeMap = new Map();
    const monthSet = new Set([getCurrentMonthKey()]);

    for (const r of enrichedAsc) {
      monthSet.add(r.monthKey);
      if (r.dateKey === todayKey) {
        if (r.type === "income") todayIncome = roundMoney(todayIncome + r.amount);
        else todayExpense = roundMoney(todayExpense + r.amount);
      }
      if (r.monthKey === monthKey) {
        if (r.type === "income") {
          monthIncome = roundMoney(monthIncome + r.amount);
          dailyIncomeMap.set(r.dateKey, roundMoney((dailyIncomeMap.get(r.dateKey) || 0) + r.amount));
        } else {
          monthExpense = roundMoney(monthExpense + r.amount);
          const cat = r.category || "其他";
          categoryExpenseMap.set(cat, roundMoney((categoryExpenseMap.get(cat) || 0) + r.amount));
          dailyExpenseMap.set(r.dateKey, roundMoney((dailyExpenseMap.get(r.dateKey) || 0) + r.amount));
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

    return {
      currentBalance,
      initialBalance: initial,
      monthKey,
      todayKey,
      todayIncome,
      todayExpense,
      monthIncome,
      monthExpense,
      monthNet,
      budget,
      budgetRemaining,
      budgetPercent,
      categoryStats,
      recorderStats,
      dailyExpenseMap,
      dailyIncomeMap,
      availableMonths: [...monthSet].sort((a, b) => b.localeCompare(a)),
      recordsDesc: [...enrichedAsc].reverse()
    };
  }

  async function syncFromAllChats(roche, state) {
    if (!roche?.conversation?.list || !roche?.memory?.getShortTerm) {
      return { added: 0, removed: 0, scannedChats: 0 };
    }

    const conversations = (await roche.conversation.list()) || [];
    const existingKeys = new Set(state.records.map((r) => r.syncKey).filter(Boolean));
    const ignoredKeys = new Set(state.ignored || []);
    let added = 0;
    let removed = 0;
    const deleteOrders = [];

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
        if (!text.includes("记账") && !text.includes("删账")) continue;

        const msgKey = msg.id || `${msg.timestamp || 0}_${simpleHash(text)}`;
        const recordedBy = msg.senderHandle || msg.senderName || convName || "角色";
        const { added: parsedAdded, deleted: parsedDeleted } = parseLedgerLinesFromText(text, {
          conversationId,
          msgKey,
          timestamp: msg.timestamp || Date.now(),
          recordedBy,
          conversationName: convName
        });

        for (const item of parsedAdded) {
          if (existingKeys.has(item.syncKey) || ignoredKeys.has(item.syncKey)) continue;
          state.records.push(item);
          existingKeys.add(item.syncKey);
          added += 1;
        }

        for (const del of parsedDeleted) {
          if (!ignoredKeys.has(del.delKey)) {
            deleteOrders.push(del);
          }
        }
      }
    }

    // 处理聊天中的【删账｜事由｜金额】指令（匹配最近一笔吻合的记录）
    for (const del of deleteOrders) {
      const idx = [...state.records]
        .reverse()
        .findIndex(
          (r) =>
            roundMoney(r.amount) === del.amount &&
            (r.note === del.note || r.note.includes(del.note) || del.note.includes(r.note))
        );
      if (idx !== -1) {
        const realIdx = state.records.length - 1 - idx;
        const target = state.records[realIdx];
        if (target?.syncKey) state.ignored.push(target.syncKey);
        state.records.splice(realIdx, 1);
        removed += 1;
      }
      state.ignored.push(del.delKey);
      ignoredKeys.add(del.delKey);
    }

    if (added > 0 || removed > 0 || deleteOrders.length > 0) {
      await saveAllData(roche, state);
    }

    return { added, removed, scannedChats: conversations.length };
  }

  /* ======================== 共享 Prompt 与上下文 ======================== */

  function buildPromptRule(categories) {
    const catList = (categories && categories.length ? categories : DEFAULT_CATEGORIES).join("、");
    return [
      "[共享总账本记账规则]",
      "1. 你与其他角色共同维护用户的同一份「总账本」。只有当用户明确提到花钱、支出、收入、发工资、收红包、报销，或要求记账/删账时才执行；平时闲聊不要乱记。",
      "2. 记账时，在回复末尾另起一行严格输出单行格式（不要放代码块，多笔则每笔一行）：",
      "【记账｜支出或收入｜金额数字｜分类｜YYYY-MM-DD HH:mm｜简短事由】",
      `可用分类：${catList}。`,
      "3. 若用户明确说刚才某笔记错了要撤销或删除，可输出删账指令（同步时自动删除对应账单）：",
      "【删账｜原事由｜原金额数字】",
      "4. 回复时结合下方「当前共享总账本状态」，自然播报这笔之后大约剩多少、本月花销与预算进度；若接近/超出预算或有存钱心愿单，可顺带关心提醒（无需调用任何外部工具）。"
    ].join("\n");
  }

  function buildSharedLedgerContext(data) {
    if (!data?.config?.injectContext) return null;
    const c = data.config.currency || "¥";
    const thisMonth = getCurrentMonthKey();
    const summary = computeLedger(data.records, data.config, thisMonth);

    const lines = [
      `[用户当前共享总账本状态（${thisMonth}）]`,
      `- 初始余额：${formatMoney(summary.initialBalance, c)}`,
      `- 当前总余额（已同步）：${formatMoney(summary.currentBalance, c)}`,
      `- 今日支出：${formatMoney(summary.todayExpense, c)} / 今日收入：${formatMoney(summary.todayIncome, c)}`,
      `- 本月总收入：${formatMoney(summary.monthIncome, c)}`,
      `- 本月总支出：${formatMoney(summary.monthExpense, c)}`,
      `- 本月净结余：${formatMoney(summary.monthNet, c)}`
    ];

    if (summary.budget > 0) {
      const warnPct = data.config.budgetWarnPercent || 80;
      const budgetNote =
        summary.budgetRemaining < 0
          ? `【已超预算 ${formatMoney(Math.abs(summary.budgetRemaining), c)}，可温和提醒省钱】`
          : summary.budgetPercent >= warnPct
            ? `【预警：已用 ${summary.budgetPercent}%，剩余 ${formatMoney(summary.budgetRemaining, c)}】`
            : `剩余 ${formatMoney(summary.budgetRemaining, c)}（已用 ${summary.budgetPercent}%）`;
      lines.push(`- 本月预算：${formatMoney(summary.budget, c)}（${budgetNote}）`);
    } else {
      lines.push("- 本月预算：未设置");
    }

    if (data.config.goalName && data.config.goalTarget > 0) {
      const pct = Math.min(100, Math.round((data.config.goalSaved / data.config.goalTarget) * 100));
      lines.push(
        `- 存钱心愿单：「${data.config.goalName}」已存 ${formatMoney(data.config.goalSaved, c)} / 目标 ${formatMoney(data.config.goalTarget, c)}（${pct}%）`
      );
    }

    const recent = summary.recordsDesc.slice(0, 5);
    if (recent.length) {
      lines.push("- 最近 5 笔流水：");
      for (const r of recent) {
        const sign = r.type === "income" ? "+" : "-";
        lines.push(
          `  * ${r.dateText} | ${r.category} | ${sign}${formatMoney(r.amount, c)} | ${r.note} | 笔后剩 ${formatMoney(r.balanceAfter, c)}（${r.recordedBy}）`
        );
      }
    }

    return lines.join("\n");
  }

  /* ======================== 聊天内「账单汇总卡片」 ======================== */

  const CARD_CSS = `
    .roche-plugin-ledger-card {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
      color: #1f2329; background: #ffffff; border: 1px solid rgba(15, 23, 42, 0.1);
      border-radius: 12px; width: 100%; max-width: 285px; overflow: hidden;
      font-size: 13px; line-height: 1.5; box-sizing: border-box;
    }
    .roche-plugin-ledger-card * { box-sizing: border-box; }
    .roche-plugin-ledger-card .lc-head {
      padding: 10px 12px; background: linear-gradient(135deg, #10b981, #059669); color: #fff;
      display: flex; justify-content: space-between; align-items: center;
    }
    .roche-plugin-ledger-card .lc-body { padding: 10px 12px; }
    .roche-plugin-ledger-card .lc-row {
      display: flex; justify-content: space-between; margin-bottom: 5px; font-size: 12px;
    }
    .roche-plugin-ledger-card .lc-divider {
      border-top: 1px dashed rgba(15, 23, 42, 0.16); margin: 8px 0;
    }
    .roche-plugin-ledger-card .lc-item {
      display: flex; justify-content: space-between; gap: 8px; font-size: 12px; margin-bottom: 4px;
    }
    .roche-plugin-ledger-card .lc-exp { color: #e11d48; font-weight: 600; }
    .roche-plugin-ledger-card .lc-inc { color: #059669; font-weight: 600; }
    .roche-plugin-ledger-modal-mask {
      position: fixed; inset: 0; z-index: 99999; background: rgba(15, 23, 42, 0.45);
      display: flex; align-items: center; justify-content: center; padding: 16px;
    }
    .roche-plugin-ledger-modal {
      width: 100%; max-width: 360px; background: #fff; color: #1f2329; border-radius: 14px; padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
      font-size: 14px;
    }
    .roche-plugin-ledger-modal h3 { margin: 0 0 12px; font-size: 16px; }
    .roche-plugin-ledger-modal .lm-btns { display: flex; flex-direction: column; gap: 8px; }
    .roche-plugin-ledger-modal button {
      border: 1px solid #d1d5db; background: #fff; color: #1f2329;
      border-radius: 10px; padding: 10px 12px; font-size: 13px; cursor: pointer; font-weight: 600;
    }
    .roche-plugin-ledger-modal button.primary { background: #10b981; border-color: #10b981; color: #fff; }
  `;

  function ensureCardStyle() {
    activeCardStyleCount += 1;
    if (!document.getElementById("roche-plugin-chat-ledger-card-style")) {
      const style = document.createElement("style");
      style.id = "roche-plugin-chat-ledger-card-style";
      style.textContent = CARD_CSS;
      document.head.appendChild(style);
    }
  }

  function releaseCardStyle() {
    activeCardStyleCount = Math.max(0, activeCardStyleCount - 1);
    if (activeCardStyleCount === 0) {
      const style = document.getElementById("roche-plugin-chat-ledger-card-style");
      if (style) style.remove();
    }
  }

  function renderSummaryCardHtml(d) {
    const c = d.currency || "¥";
    const items = Array.isArray(d.items) ? d.items : [];
    return `
      <div class="roche-plugin-ledger-card">
        <div class="lc-head">
          <strong>${escapeHtml(d.title || "账单小票")}</strong>
          <span style="font-size:11px;opacity:0.9;">${escapeHtml(d.periodLabel || "")}</span>
        </div>
        <div class="lc-body">
          <div class="lc-row">
            <span>当前总余额</span>
            <strong>${escapeHtml(formatMoney(d.currentBalance, c))}</strong>
          </div>
          <div class="lc-row">
            <span>期间支出</span>
            <span class="lc-exp">-${escapeHtml(formatMoney(d.expense, c))}</span>
          </div>
          <div class="lc-row">
            <span>期间收入</span>
            <span class="lc-inc">+${escapeHtml(formatMoney(d.income, c))}</span>
          </div>
          ${
            d.budget > 0
              ? `<div class="lc-row">
                  <span>本月预算进度</span>
                  <span>${d.budgetPercent}%（${d.budgetRemaining < 0 ? "超支 " + escapeHtml(formatMoney(Math.abs(d.budgetRemaining), c)) : "剩 " + escapeHtml(formatMoney(d.budgetRemaining, c))}）</span>
                </div>`
              : ""
          }
          ${
            items.length
              ? `<div class="lc-divider"></div>
                 ${items
                   .slice(0, 5)
                   .map(
                     (it) => `<div class="lc-item">
                       <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">[${escapeHtml(it.category)}] ${escapeHtml(it.note)}</span>
                       <span class="${it.type === "income" ? "lc-inc" : "lc-exp"}">${it.type === "income" ? "+" : "-"}${escapeHtml(formatMoney(it.amount, c))}</span>
                     </div>`
                   )
                   .join("")}`
              : `<div class="lc-divider"></div><div style="font-size:12px;color:#6b7280;">期间暂无明细记录</div>`
          }
        </div>
      </div>
    `;
  }

  function openSendCardModal(ctx, roche) {
    ensureCardStyle();
    const mask = document.createElement("div");
    mask.className = "roche-plugin-ledger-modal-mask";
    mask.innerHTML = `
      <div class="roche-plugin-ledger-modal">
        <h3>发送账单小票到聊天</h3>
        <div class="lm-btns">
          <button type="button" class="primary" data-send="today">发送「今日账单」小票</button>
          <button type="button" data-send="month">发送「本月汇总」小票</button>
          <button type="button" data-cancel style="font-weight:400;color:#6b7280;">取消</button>
        </div>
      </div>
    `;

    const close = () => {
      mask.remove();
      releaseCardStyle();
    };

    mask.addEventListener("click", async (e) => {
      if (e.target === mask || e.target.closest("[data-cancel]")) {
        close();
        return;
      }
      const btn = e.target.closest("[data-send]");
      if (!btn) return;
      const mode = btn.dataset.send;

      const state = await loadAllData(roche);
      await syncFromAllChats(roche, state);
      const monthKey = getCurrentMonthKey();
      const summary = computeLedger(state.records, state.config, monthKey);
      const c = state.config.currency || "¥";

      let cardData;
      let modelText;

      if (mode === "today") {
        const items = summary.recordsDesc.filter((r) => r.dateKey === summary.todayKey);
        cardData = {
          title: "今日账单小票",
          periodLabel: summary.todayKey,
          currency: c,
          currentBalance: summary.currentBalance,
          expense: summary.todayExpense,
          income: summary.todayIncome,
          budget: summary.budget,
          budgetRemaining: summary.budgetRemaining,
          budgetPercent: summary.budgetPercent,
          items
        };
        modelText = `我发来一张今日账单（${summary.todayKey}）：今日支出 ${formatMoney(summary.todayExpense, c)}，收入 ${formatMoney(summary.todayIncome, c)}，当前总余额 ${formatMoney(summary.currentBalance, c)}。`;
      } else {
        const items = summary.recordsDesc.filter((r) => r.monthKey === monthKey);
        cardData = {
          title: "本月账单汇总",
          periodLabel: monthKey,
          currency: c,
          currentBalance: summary.currentBalance,
          expense: summary.monthExpense,
          income: summary.monthIncome,
          budget: summary.budget,
          budgetRemaining: summary.budgetRemaining,
          budgetPercent: summary.budgetPercent,
          items
        };
        modelText = `我发来一张本月账单汇总（${monthKey}）：本月支出 ${formatMoney(summary.monthExpense, c)}，收入 ${formatMoney(summary.monthIncome, c)}，净结余 ${formatMoney(summary.monthNet, c)}，当前总余额 ${formatMoney(summary.currentBalance, c)}。`;
      }

      await roche.chat.createCard({
        conversationId: ctx.conversationId,
        messageType: CARD_TYPE_ID,
        isMe: true,
        cardData,
        modelText
      });
      roche.ui.toast("账单小票已发送");
      close();
    });

    document.body.appendChild(mask);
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
    .roche-plugin-chat-ledger .tabs { display: flex; gap: 6px; flex-wrap: wrap; }
    .roche-plugin-chat-ledger .tab-btn {
      border: 1px solid rgba(128, 128, 128, 0.26); background: transparent; color: inherit;
      border-radius: 999px; padding: 5px 12px; font-size: 12px; cursor: pointer;
    }
    .roche-plugin-chat-ledger .tab-btn.active { background: #10b981; border-color: #10b981; color: #ffffff; }
    .roche-plugin-chat-ledger .page-content { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 16px 20px 28px; }
    .roche-plugin-chat-ledger .summary-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px; }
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
    .roche-plugin-chat-ledger .budget-head { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px; }
    .roche-plugin-chat-ledger .progress-track { width: 100%; height: 7px; border-radius: 999px; background: rgba(128, 128, 128, 0.18); overflow: hidden; }
    .roche-plugin-chat-ledger .progress-fill { height: 100%; border-radius: 999px; background: #10b981; }
    .roche-plugin-chat-ledger .progress-fill.warn { background: #f59e0b; }
    .roche-plugin-chat-ledger .progress-fill.over { background: #e11d48; }
    .roche-plugin-chat-ledger .filter-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
    .roche-plugin-chat-ledger .filter-bar select {
      padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(128, 128, 128, 0.28);
      background: rgba(128, 128, 128, 0.05); color: inherit; font-size: 12px;
    }
    .roche-plugin-chat-ledger .tx-row {
      padding: 11px 0; border-bottom: 1px solid rgba(128, 128, 128, 0.16);
      display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
    }
    .roche-plugin-chat-ledger .tx-left { min-width: 0; flex: 1; cursor: pointer; }
    .roche-plugin-chat-ledger .tx-title { font-weight: 600; font-size: 14px; margin-bottom: 3px; word-break: break-word; }
    .roche-plugin-chat-ledger .tx-cat {
      display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 6px;
      background: rgba(128, 128, 128, 0.14); margin-right: 6px; font-weight: 500;
    }
    .roche-plugin-chat-ledger .tx-meta { font-size: 12px; opacity: 0.72; }
    .roche-plugin-chat-ledger .tx-right { text-align: right; flex-shrink: 0; }
    .roche-plugin-chat-ledger .tx-amt { font-size: 15px; font-weight: 700; }
    .roche-plugin-chat-ledger .tx-bal { font-size: 11px; opacity: 0.75; margin-top: 2px; }
    .roche-plugin-chat-ledger .tx-op-row { display: flex; justify-content: flex-end; gap: 8px; margin-top: 2px; }
    .roche-plugin-chat-ledger .tx-op {
      border: none; background: transparent; font-size: 11px; cursor: pointer; padding: 0; opacity: 0.85; color: inherit;
    }
    .roche-plugin-chat-ledger .tx-op.del { color: #e11d48; }
    .roche-plugin-chat-ledger .cal-grid {
      display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; margin-bottom: 14px;
    }
    .roche-plugin-chat-ledger .cal-wk { text-align: center; font-size: 11px; opacity: 0.6; padding: 4px 0; }
    .roche-plugin-chat-ledger .cal-cell {
      border: 1px solid rgba(128, 128, 128, 0.16); border-radius: 8px; padding: 5px 2px; text-align: center;
      min-height: 46px; cursor: pointer; font-size: 11px; display: flex; flex-direction: column; justify-content: space-between;
    }
    .roche-plugin-chat-ledger .cal-cell.active { border-color: #10b981; background: rgba(16, 185, 129, 0.12); }
    .roche-plugin-chat-ledger .cal-cell.empty { border-color: transparent; cursor: default; }
    .roche-plugin-chat-ledger .cal-amt { font-size: 10px; color: #e11d48; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .roche-plugin-chat-ledger .cat-row { margin-bottom: 10px; }
    .roche-plugin-chat-ledger .cat-head { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px; }
    .roche-plugin-chat-ledger .review-box {
      margin-top: 10px; padding: 12px; border-radius: 10px; background: rgba(16, 185, 129, 0.07);
      border: 1px solid rgba(16, 185, 129, 0.24); font-size: 13px; white-space: pre-wrap; line-height: 1.6;
    }
    .roche-plugin-chat-ledger .field { margin-bottom: 14px; }
    .roche-plugin-chat-ledger .field label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
    .roche-plugin-chat-ledger .field input,
    .roche-plugin-chat-ledger .field select,
    .roche-plugin-chat-ledger .field textarea {
      width: 100%; padding: 9px 11px; border: 1px solid rgba(128, 128, 128, 0.3);
      border-radius: 8px; background: rgba(128, 128, 128, 0.05); color: inherit; font-size: 13px;
    }
    .roche-plugin-chat-ledger .field textarea { min-height: 76px; resize: vertical; font-family: ui-monospace, monospace; }
    .roche-plugin-chat-ledger .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .roche-plugin-chat-ledger .check-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 13px; }
    .roche-plugin-chat-ledger .btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .roche-plugin-chat-ledger .btn {
      border: 1px solid rgba(128, 128, 128, 0.3); background: transparent; color: inherit;
      border-radius: 8px; padding: 7px 13px; font-size: 12px; cursor: pointer;
    }
    .roche-plugin-chat-ledger .btn.primary { background: #10b981; border-color: #10b981; color: #ffffff; }
    .roche-plugin-chat-ledger .btn.danger { border-color: #e11d48; color: #e11d48; }
    .roche-plugin-chat-ledger .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .roche-plugin-chat-ledger .hint { font-size: 12px; opacity: 0.72; margin-top: 4px; line-height: 1.45; }
    .roche-plugin-chat-ledger .panel-box {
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
        let characters = [];
        try {
          characters = (await roche.character.list()) || [];
        } catch {
          characters = [];
        }

        let currentTab = "flow"; // "flow" | "month" | "goal" | "settings"
        let selectedMonth = getCurrentMonthKey();
        let selectedDayKey = "";
        let filterType = "all";
        let showManualAdd = false;
        let editingRecordId = null;
        let syncing = false;
        let reviewingCharId = characters[0]?.id || "";
        let isGeneratingReview = false;
        let showImportBox = false;

        const root = document.createElement("div");
        root.className = "roche-plugin-chat-ledger";
        container.replaceChildren(root);

        async function doSync(silent = false) {
          syncing = true;
          render();
          try {
            const res = await syncFromAllChats(roche, state);
            if (!silent || res.added > 0 || res.removed > 0) {
              const parts = [];
              if (res.added > 0) parts.push(`新增 ${res.added} 笔`);
              if (res.removed > 0) parts.push(`撤销 ${res.removed} 笔`);
              roche.ui.toast(parts.length ? `已同步：${parts.join("，")}` : `已扫描 ${res.scannedChats} 个会话，暂无新账单`);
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
          const warnPct = state.config.budgetWarnPercent || 80;
          const fillClass =
            summary.budgetPercent >= 100 ? "over" : summary.budgetPercent >= warnPct ? "warn" : "";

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

        function renderEditForm(rec) {
          const cats = state.config.categories || DEFAULT_CATEGORIES;
          const allCats = cats.includes(rec.category) ? cats : [rec.category, ...cats];
          return `
            <div class="panel-box">
              <div style="font-weight:600;margin-bottom:8px;">编辑记录</div>
              <div class="two-col">
                <div class="field" style="margin-bottom:10px;">
                  <label>类型</label>
                  <select id="e-type">
                    <option value="expense" ${rec.type === "expense" ? "selected" : ""}>支出</option>
                    <option value="income" ${rec.type === "income" ? "selected" : ""}>收入</option>
                  </select>
                </div>
                <div class="field" style="margin-bottom:10px;">
                  <label>金额</label>
                  <input id="e-amount" type="number" step="0.01" value="${escapeHtml(rec.amount)}" />
                </div>
              </div>
              <div class="two-col">
                <div class="field" style="margin-bottom:10px;">
                  <label>分类</label>
                  <select id="e-cat">
                    ${allCats.map((cat) => `<option value="${escapeHtml(cat)}" ${rec.category === cat ? "selected" : ""}>${escapeHtml(cat)}</option>`).join("")}
                  </select>
                </div>
                <div class="field" style="margin-bottom:10px;">
                  <label>时间</label>
                  <input id="e-date" type="text" value="${escapeHtml(rec.dateText)}" />
                </div>
              </div>
              <div class="field" style="margin-bottom:10px;">
                <label>事由</label>
                <input id="e-note" type="text" value="${escapeHtml(rec.note)}" />
              </div>
              <div class="btn-row">
                <button type="button" class="btn primary" id="e-save">保存修改</button>
                <button type="button" class="btn" id="e-cancel">取消</button>
              </div>
            </div>
          `;
        }

        function renderFlowTab(el, summary) {
          const c = state.config.currency || "¥";
          const cats = state.config.categories || DEFAULT_CATEGORIES;
          const editingRec = editingRecordId ? state.records.find((r) => r.id === editingRecordId) : null;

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
              <button type="button" class="btn primary" id="toggle-manual">
                ${showManualAdd ? "收起补记" : "+ 手动记一笔"}
              </button>
            </div>

            ${editingRec ? renderEditForm(editingRec) : ""}

            ${
              showManualAdd
                ? `<div class="panel-box">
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
                          ${cats.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join("")}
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
                      <div class="tx-left" data-edit-id="${escapeHtml(r.id)}">
                        <div class="tx-title">
                          <span class="tx-cat">${escapeHtml(r.category || "其他")}</span>${escapeHtml(r.note || "（无事由）")}
                        </div>
                        <div class="tx-meta">${escapeHtml(r.dateText)} · 记录者：${escapeHtml(r.recordedBy || "手动")}</div>
                      </div>
                      <div class="tx-right">
                        <div class="tx-amt ${r.type === "income" ? "income-text" : "expense-text"}">
                          ${r.type === "income" ? "+" : "-"}${escapeHtml(formatMoney(r.amount, c))}
                        </div>
                        <div class="tx-bal">笔后剩 ${escapeHtml(formatMoney(r.balanceAfter, c))}</div>
                        <div class="tx-op-row">
                          <button type="button" class="tx-op" data-edit-id="${escapeHtml(r.id)}">编辑</button>
                          <button type="button" class="tx-op del" data-del-id="${escapeHtml(r.id)}">删除</button>
                        </div>
                      </div>
                    </div>
                  `
                    )
                    .join("")
                : `<div class="hint">暂无账单记录。在聊天中提到花钱或收入，点右上角「同步聊天」即可入账。</div>`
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
            editingRecordId = null;
            render();
          };

          if (editingRec) {
            el.querySelector("#e-cancel").onclick = () => {
              editingRecordId = null;
              render();
            };
            el.querySelector("#e-save").onclick = async () => {
              const amount = roundMoney(el.querySelector("#e-amount").value);
              if (amount <= 0) {
                roche.ui.toast("金额必须大于 0");
                return;
              }
              const ts = parseDateTimeToTs(el.querySelector("#e-date").value, editingRec.timestamp);
              editingRec.type = el.querySelector("#e-type").value;
              editingRec.amount = amount;
              editingRec.category = el.querySelector("#e-cat").value;
              editingRec.timestamp = ts;
              editingRec.dateText = formatDateTime(ts);
              editingRec.monthKey = getCurrentMonthKey(ts);
              editingRec.dateKey = getDateKey(ts);
              editingRec.note = el.querySelector("#e-note").value.trim() || "（无事由）";
              state = await saveAllData(roche, state);
              editingRecordId = null;
              roche.ui.toast("已更新并重算余额");
              render();
            };
          }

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
                dateKey: getDateKey(now),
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

          el.querySelectorAll("[data-edit-id]").forEach((node) => {
            node.onclick = () => {
              editingRecordId = node.dataset.editId;
              showManualAdd = false;
              render();
            };
          });

          el.querySelectorAll("[data-del-id]").forEach((btn) => {
            btn.onclick = async () => {
              const target = state.records.find((r) => r.id === btn.dataset.delId);
              if (!target) return;
              const ok = await roche.ui.confirm({
                title: "删除记录",
                message: `确定删除「${target.category} ${formatMoney(target.amount, c)} - ${target.note}」吗？`
              });
              if (!ok) return;
              if (target.syncKey) state.ignored.push(target.syncKey);
              state.records = state.records.filter((r) => r.id !== target.id);
              if (editingRecordId === target.id) editingRecordId = null;
              state = await saveAllData(roche, state);
              roche.ui.toast("已删除并重算余额");
              render();
            };
          });
        }

        function renderCalendarHtml(monthKey, dailyExpenseMap) {
          const [yStr, mStr] = monthKey.split("-");
          const y = Number(yStr);
          const m = Number(mStr);
          const firstDay = new Date(y, m - 1, 1).getDay();
          const daysInMonth = new Date(y, m, 0).getDate();

          const weeks = ["日", "一", "二", "三", "四", "五", "六"]
            .map((w) => `<div class="cal-wk">${w}</div>`)
            .join("");

          let cells = "";
          for (let i = 0; i < firstDay; i += 1) {
            cells += `<div class="cal-cell empty"></div>`;
          }
          for (let day = 1; day <= daysInMonth; day += 1) {
            const dk = `${monthKey}-${pad2(day)}`;
            const exp = dailyExpenseMap.get(dk) || 0;
            cells += `
              <div class="cal-cell ${selectedDayKey === dk ? "active" : ""}" data-day="${dk}">
                <span>${day}</span>
                ${exp > 0 ? `<span class="cal-amt">-${exp >= 1000 ? Math.round(exp) : exp}</span>` : `<span></span>`}
              </div>
            `;
          }
          return `<div class="cal-grid">${weeks}${cells}</div>`;
        }

        function renderMonthTab(el) {
          const c = state.config.currency || "¥";
          const monthForView = selectedMonth === "ALL" ? getCurrentMonthKey() : selectedMonth;
          const mSum = computeLedger(state.records, state.config, monthForView);
          const dayRecords = selectedDayKey
            ? mSum.recordsDesc.filter((r) => r.dateKey === selectedDayKey)
            : [];
          const cachedReview = state.reviews[monthForView] || null;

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
              <div class="metric-label">${escapeHtml(monthForView)} 月度净结余（收入 - 支出）</div>
              <div class="metric-value ${mSum.monthNet >= 0 ? "income-text" : "expense-text"}">
                ${mSum.monthNet >= 0 ? "+" : ""}${escapeHtml(formatMoney(mSum.monthNet, c))}
              </div>
            </div>

            <div style="font-weight:600;margin-bottom:8px;">消费日历（点击日期看当日明细）</div>
            ${renderCalendarHtml(monthForView, mSum.dailyExpenseMap)}

            ${
              selectedDayKey
                ? `<div class="panel-box">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                      <strong>${escapeHtml(selectedDayKey)} 明细 (${dayRecords.length})</strong>
                      <button type="button" class="btn" id="clear-day" style="padding:2px 8px;">关闭</button>
                    </div>
                    ${
                      dayRecords.length
                        ? dayRecords
                            .map(
                              (r) => `<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;">
                                <span>[${escapeHtml(r.category)}] ${escapeHtml(r.note)}</span>
                                <span class="${r.type === "income" ? "income-text" : "expense-text"}">${r.type === "income" ? "+" : "-"}${escapeHtml(formatMoney(r.amount, c))}</span>
                              </div>`
                            )
                            .join("")
                        : `<div class="hint">当天无消费记录</div>`
                    }
                  </div>`
                : ""
            }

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

            <div class="panel-box" style="margin-top:16px;">
              <div style="font-weight:600;margin-bottom:8px;">让角色点评本月账单</div>
              <div class="filter-bar" style="margin-bottom:6px;">
                <select id="rev-char" style="flex:1;">
                  ${
                    characters.length
                      ? characters
                          .map(
                            (ch) =>
                              `<option value="${escapeHtml(ch.id)}" ${reviewingCharId === ch.id ? "selected" : ""}>${escapeHtml(ch.handle || ch.name)}</option>`
                          )
                          .join("")
                      : `<option value="">未读取到角色列表</option>`
                  }
                </select>
                <button type="button" class="btn primary" id="rev-gen" ${isGeneratingReview || !characters.length ? "disabled" : ""}>
                  ${isGeneratingReview ? "点评生成中..." : "生成角色点评"}
                </button>
              </div>
              ${
                cachedReview
                  ? `<div class="review-box"><strong>${escapeHtml(cachedReview.charName)} 的 ${escapeHtml(monthForView)} 查账点评：</strong>\n${escapeHtml(cachedReview.text)}</div>`
                  : `<div class="hint">选一个角色，TA 会按自己的人设语气帮你复盘这个月的花销和预算情况。</div>`
              }
            </div>
          `;

          el.querySelector("#m-select").onchange = (e) => {
            selectedMonth = e.target.value;
            selectedDayKey = "";
            render();
          };
          el.querySelectorAll("[data-day]").forEach((cell) => {
            cell.onclick = () => {
              selectedDayKey = selectedDayKey === cell.dataset.day ? "" : cell.dataset.day;
              render();
            };
          });
          const clearDay = el.querySelector("#clear-day");
          if (clearDay) {
            clearDay.onclick = () => {
              selectedDayKey = "";
              render();
            };
          }

          const revChar = el.querySelector("#rev-char");
          if (revChar) {
            revChar.onchange = (e) => {
              reviewingCharId = e.target.value;
            };
          }

          const revGen = el.querySelector("#rev-gen");
          if (revGen && characters.length) {
            revGen.onclick = async () => {
              const char = characters.find((ch) => ch.id === reviewingCharId) || characters[0];
              if (!char) return;
              isGeneratingReview = true;
              render();

              const catLines = mSum.categoryStats
                .map((x) => `${x.category} ${formatMoney(x.amount, c)} (${x.percent}%)`)
                .join("、");
              const topItems = mSum.recordsDesc
                .filter((r) => r.monthKey === monthForView)
                .slice(0, 12)
                .map((r) => `${r.dateText} ${r.type === "income" ? "收入" : "支出"}${formatMoney(r.amount, c)} [${r.category}] ${r.note}`)
                .join("\n");

              try {
                const res = await roche.ai.chat({
                  messages: [
                    {
                      role: "system",
                      content: `请你完全代入以下角色人设，用自然口吻给用户写一份简短有趣的月度查账点评（150~260字，不要用死板的报告格式）：\n角色名：${char.name || char.handle}\n人设：${char.persona || char.bio || "温柔细心的好朋友"}`
                    },
                    {
                      role: "user",
                      content: `这是我 ${monthForView} 的账单数据：\n- 当前总余额：${formatMoney(mSum.currentBalance, c)}\n- 本月总支出：${formatMoney(mSum.monthExpense, c)}\n- 本月总收入：${formatMoney(mSum.monthIncome, c)}\n- 本月预算：${mSum.budget > 0 ? formatMoney(mSum.budget, c) + "（已用 " + mSum.budgetPercent + "%）" : "未设置"}\n- 支出分类：${catLines || "无"}\n- 主要明细：\n${topItems || "暂无"}\n\n请以你的性格帮我点评一下这个月的花销，并给下个月提个小建议吧！`
                    }
                  ],
                  temperature: 0.8
                });
                state.reviews[monthForView] = {
                  charName: char.handle || char.name,
                  text: String(res?.text || "").trim(),
                  createdAt: Date.now()
                };
                state = await saveAllData(roche, state);
                roche.ui.toast("角色点评已生成");
              } catch (err) {
                roche.ui.toast(`点评生成失败：${err?.message || String(err)}`);
              } finally {
                isGeneratingReview = false;
                render();
              }
            };
          }
        }

        function renderGoalTab(el) {
          const c = state.config.currency || "¥";
          const target = state.config.goalTarget || 0;
          const saved = state.config.goalSaved || 0;
          const pct = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;

          el.innerHTML = `
            ${
              state.config.goalName && target > 0
                ? `<div class="budget-bar-wrap">
                    <div class="budget-head">
                      <strong>心愿目标：${escapeHtml(state.config.goalName)}</strong>
                      <span>${pct}%</span>
                    </div>
                    <div style="font-size:13px;margin-bottom:6px;">
                      已攒 <strong>${escapeHtml(formatMoney(saved, c))}</strong> / 目标 ${escapeHtml(formatMoney(target, c))}
                      （还差 ${escapeHtml(formatMoney(Math.max(0, target - saved), c))}）
                    </div>
                    <div class="progress-track">
                      <div class="progress-fill" style="width:${pct}%;"></div>
                    </div>
                    <div class="btn-row">
                      <input id="g-add-amt" type="number" step="0.01" placeholder="输入这次存入金额" style="flex:1;padding:7px 10px;border:1px solid rgba(128,128,128,0.3);border-radius:8px;background:transparent;color:inherit;" />
                      <button type="button" class="btn primary" id="g-add-btn">+ 存一笔</button>
                    </div>
                  </div>`
                : `<div class="hint" style="margin-bottom:14px;">设置一个存钱心愿单，所有角色都能在聊天里看到你的进度，帮你监督省钱！</div>`
            }

            <div class="field">
              <label for="g-name">心愿名称</label>
              <input id="g-name" type="text" value="${escapeHtml(state.config.goalName)}" placeholder="例如：去日本旅行 / 换新手机" />
            </div>
            <div class="two-col">
              <div class="field">
                <label for="g-target">目标金额</label>
                <input id="g-target" type="number" step="0.01" value="${escapeHtml(target)}" placeholder="5000" />
              </div>
              <div class="field">
                <label for="g-saved">目前已攒金额</label>
                <input id="g-saved" type="number" step="0.01" value="${escapeHtml(saved)}" placeholder="0" />
              </div>
            </div>
            <button type="button" class="btn primary" id="g-save">保存心愿单</button>
          `;

          const addBtn = el.querySelector("#g-add-btn");
          if (addBtn) {
            addBtn.onclick = async () => {
              const delta = roundMoney(el.querySelector("#g-add-amt").value);
              if (delta <= 0) {
                roche.ui.toast("请输入大于 0 的存入金额");
                return;
              }
              state.config.goalSaved = roundMoney((state.config.goalSaved || 0) + delta);
              state = await saveAllData(roche, state);
              roche.ui.toast(`已向「${state.config.goalName}」存入 ${formatMoney(delta, c)}`);
              render();
            };
          }

          el.querySelector("#g-save").onclick = async () => {
            state.config.goalName = el.querySelector("#g-name").value.trim();
            state.config.goalTarget = Math.max(0, roundMoney(el.querySelector("#g-target").value));
            state.config.goalSaved = Math.max(0, roundMoney(el.querySelector("#g-saved").value));
            state = await saveAllData(roche, state);
            roche.ui.toast("心愿单已保存并同步给所有角色");
            render();
          };
        }

        function renderSettingsTab(el) {
          el.innerHTML = `
            <div class="two-col">
              <div class="field">
                <label for="s-init">初始余额</label>
                <input id="s-init" type="number" step="0.01" value="${escapeHtml(state.config.initialBalance)}" />
              </div>
              <div class="field">
                <label for="s-budget">每月预算（0=不限）</label>
                <input id="s-budget" type="number" step="0.01" value="${escapeHtml(state.config.monthlyBudget)}" />
              </div>
            </div>
            <div class="two-col">
              <div class="field">
                <label for="s-warn">预算预警线（%）</label>
                <input id="s-warn" type="number" min="10" max="100" value="${escapeHtml(state.config.budgetWarnPercent)}" />
              </div>
              <div class="field">
                <label for="s-currency">货币符号</label>
                <input id="s-currency" type="text" value="${escapeHtml(state.config.currency)}" />
              </div>
            </div>
            <div class="field">
              <label for="s-cats">自定义分类（用中文逗号或英文逗号分隔）</label>
              <input id="s-cats" type="text" value="${escapeHtml((state.config.categories || DEFAULT_CATEGORIES).join("，"))}" />
            </div>
            <label class="check-row">
              <input type="checkbox" id="s-auto-sync" ${state.config.autoSyncOnOpen ? "checked" : ""} />
              <span>打开记账本时自动同步所有聊天的新账单与删账指令</span>
            </label>
            <label class="check-row">
              <input type="checkbox" id="s-inject" ${state.config.injectContext ? "checked" : ""} />
              <span>向所有角色注入共享总账本状态与心愿单进度</span>
            </label>

            <div class="btn-row">
              <button type="button" class="btn primary" id="s-save">保存设置</button>
              <button type="button" class="btn" id="s-exp-json">复制 JSON 备份</button>
              <button type="button" class="btn" id="s-exp-csv">复制 CSV 表格</button>
              <button type="button" class="btn" id="s-imp-toggle">${showImportBox ? "收起导入" : "导入 JSON 备份"}</button>
              <button type="button" class="btn danger" id="s-clear">清空全部数据</button>
            </div>

            ${
              showImportBox
                ? `<div class="panel-box" style="margin-top:12px;">
                    <div class="field" style="margin-bottom:8px;">
                      <label>粘贴之前导出的 JSON 备份</label>
                      <textarea id="s-imp-text" placeholder='{"config":...,"records":[...]}'></textarea>
                    </div>
                    <button type="button" class="btn primary" id="s-imp-run">确认恢复覆盖</button>
                  </div>`
                : ""
            }
          `;

          el.querySelector("#s-save").onclick = async () => {
            const rawCats = el.querySelector("#s-cats").value.split(/[,，、\s]+/).filter(Boolean);
            state.config = {
              ...state.config,
              initialBalance: roundMoney(el.querySelector("#s-init").value || 0),
              monthlyBudget: Math.max(0, roundMoney(el.querySelector("#s-budget").value || 0)),
              budgetWarnPercent: Number(el.querySelector("#s-warn").value) || 80,
              currency: el.querySelector("#s-currency").value.trim() || "¥",
              categories: rawCats.length ? rawCats : [...DEFAULT_CATEGORIES],
              autoSyncOnOpen: el.querySelector("#s-auto-sync").checked,
              injectContext: el.querySelector("#s-inject").checked
            };
            state = await saveAllData(roche, state);
            roche.ui.toast("设置已保存");
            render();
          };

          el.querySelector("#s-exp-json").onclick = async () => {
            try {
              await navigator.clipboard.writeText(JSON.stringify(state, null, 2));
              roche.ui.toast("JSON 备份已复制到剪贴板");
            } catch {
              roche.ui.toast("复制失败，请检查浏览器剪贴板权限");
            }
          };

          el.querySelector("#s-exp-csv").onclick = async () => {
            const sum = computeLedger(state.records, state.config, getCurrentMonthKey());
            const header = "时间,类型,分类,金额,事由,记录者,笔后结余";
            const rows = sum.recordsDesc.map((r) =>
              [
                r.dateText,
                r.type === "income" ? "收入" : "支出",
                r.category,
                r.amount,
                `"${String(r.note || "").replace(/"/g, '""')}"`,
                r.recordedBy,
                r.balanceAfter
              ].join(",")
            );
            try {
              await navigator.clipboard.writeText([header, ...rows].join("\n"));
              roche.ui.toast("CSV 表格已复制到剪贴板");
            } catch {
              roche.ui.toast("复制失败");
            }
          };

          el.querySelector("#s-imp-toggle").onclick = () => {
            showImportBox = !showImportBox;
            render();
          };

          const impRun = el.querySelector("#s-imp-run");
          if (impRun) {
            impRun.onclick = async () => {
              try {
                const parsed = JSON.parse(el.querySelector("#s-imp-text").value);
                if (!parsed || !Array.isArray(parsed.records)) {
                  throw new Error("格式缺少 records 数组");
                }
                state = await saveAllData(roche, parsed);
                showImportBox = false;
                roche.ui.toast(`已恢复 ${state.records.length} 笔账单`);
                render();
              } catch (err) {
                roche.ui.toast(`导入失败：${err?.message || String(err)}`);
              }
            };
          }

          el.querySelector("#s-clear").onclick = async () => {
            const ok = await roche.ui.confirm({
              title: "清空全部账本数据",
              message: "将删除所有流水、心愿单、点评、预算与设置，确定继续吗？"
            });
            if (!ok) return;
            await roche.storage.delete(STORAGE_KEYS.CONFIG);
            await roche.storage.delete(STORAGE_KEYS.RECORDS);
            await roche.storage.delete(STORAGE_KEYS.IGNORED);
            await roche.storage.delete(STORAGE_KEYS.REVIEWS);
            removeMirror();
            state = { config: { ...DEFAULT_CONFIG }, records: [], ignored: [], reviews: {} };
            roche.ui.toast("已清空全部数据");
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
                <button type="button" class="tab-btn ${currentTab === "flow" ? "active" : ""}" data-tab="flow">流水 (${state.records.length})</button>
                <button type="button" class="tab-btn ${currentTab === "month" ? "active" : ""}" data-tab="month">月度与点评</button>
                <button type="button" class="tab-btn ${currentTab === "goal" ? "active" : ""}" data-tab="goal">心愿单</button>
                <button type="button" class="tab-btn ${currentTab === "settings" ? "active" : ""}" data-tab="settings">设置</button>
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
          else if (currentTab === "month") renderMonthTab(contentEl);
          else if (currentTab === "goal") renderGoalTab(contentEl);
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

  /* ======================== 注册 Roche 插件（纯 Prompt 记账 + 账单卡片） ======================== */

  window.RochePlugin.register({
    id: PLUGIN_ID,
    name: "聊天记账本",
    version: "1.1.0",
    apps: [createAppDefinition()],

    chat: {
      promptOnly: buildPromptRule(DEFAULT_CATEGORIES),

      async contextProvider() {
        const data = await loadAllData(null);
        const ctxText = buildSharedLedgerContext(data);
        if (!ctxText) return null;
        const customCats = data.config.categories?.join("、");
        return `${ctxText}\n- 当前自定义分类：${customCats}`;
      },

      messageTypes: [
        {
          id: CARD_TYPE_ID,
          name: "账单汇总小票",
          scope: { conversationTypes: ["direct", "group"] },
          mount(container, message) {
            ensureCardStyle();
            container.innerHTML = renderSummaryCardHtml(message.cardData || {});
          },
          update(container, message) {
            container.innerHTML = renderSummaryCardHtml(message.cardData || {});
          },
          unmount(container) {
            releaseCardStyle();
            container.replaceChildren();
          }
        }
      ],

      plusActions: [
        {
          id: PLUS_ACTION_ID,
          label: "账单小票",
          iconSvg:
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="16" x2="13" y2="16"/></svg>',
          scope: { conversationTypes: ["direct", "group"] },
          async open(ctx, roche) {
            openSendCardModal(ctx, roche);
          }
        }
      ]
    }
  });
})();