/* REQ-1.3 / CR-01：推荐与配餐共用的条件解析、硬性筛选和打分策略。
 *
 * 首页推荐（recommendation.js）、一句话配餐（single-meal.js）、本周排餐（weekly.js）
 * 原来各写了一份解析和打分，这里合并成一份。
 *
 * 打分采用策略模式：每个策略是一个 (dish, ctx) => 分数 的函数，
 * 调用方用名字选择要用哪些策略，总分 = 各策略分数 × 权重 之和。
 * 新增策略只需往 strategies 里加一项，不用改调用方（开闭原则）。
 */
const MealQuery = (() => {
  const PREF_ALIASES = [
    { keys: ["低脂", "少油", "低脂肪"], sort: "low_fat", label: "低脂", taste: "少油" },
    { keys: ["增肌", "高蛋白", "蛋白质"], sort: "high_protein", label: "高蛋白", taste: "高蛋白" },
    { keys: ["清淡"], sort: "taste", label: "清淡", taste: "清淡" },
    { keys: ["素食", "素菜", "吃素"], sort: "taste", label: "素食", taste: "素食" },
    { keys: ["汤水", "喝汤"], sort: "taste", label: "汤水", taste: "汤水" },
    { keys: ["下饭"], sort: "taste", label: "下饭", taste: "下饭" },
    { keys: ["微辣", "少辣"], sort: "taste", label: "微辣", taste: "微辣" }
  ];
  const DEFAULT_EXCLUDES = ["香菜", "葱", "蒜", "花生", "鸡蛋", "牛肉", "猪肉", "虾"];
  const excludeList = () => (typeof EXCLUDES !== "undefined" ? EXCLUDES : DEFAULT_EXCLUDES);

  /* ---------- 菜品数据检查 ---------- */
  function ingredientsComplete(dish) {
    return dish.verified === true && Array.isArray(dish.ingredients) && dish.ingredients.length > 0 &&
      dish.ingredients.every((i) => typeof i === "string" && i.trim());
  }

  // 食材未核验时无法保证不含忌口，按“含有”处理。
  function hasExcluded(dish, excluded) {
    if (!excluded.length) return false;
    if (!ingredientsComplete(dish)) return true;
    return excluded.some((ing) => dish.ingredients.some((x) => x === ing || x.includes(ing) || ing.includes(x)));
  }

  /* ---------- 解析“一句话需求” ---------- */
  const BUDGET_PATTERNS = [
    /MOP\s*(\d+(?:\.\d+)?)/i,
    /(?:预算|每餐)\s*[：:为]?\s*(\d+(?:\.\d+)?)/,
    /(\d+(?:\.\d+)?)\s*(?:澳门元|澳门币|MOP|元|块)\s*(?:以内|以下|内)?/i,
    /(?:不超过|低于|少于)\s*(\d+(?:\.\d+)?)/
  ];

  function parse(text) {
    const raw = String(text || "").trim();
    const parsed = { budget: null, excluded: [], sorts: [], tastes: [], labels: [], raw };
    if (!raw) return parsed;

    for (const re of BUDGET_PATTERNS) {
      const m = raw.match(re);
      if (m) { parsed.budget = Number(m[1]); break; }
    }

    const list = excludeList();
    list.forEach((ing) => {
      if (["不要", "别放", "不含", "不吃", "忌口"].some((w) => raw.includes(w + ing)) && !parsed.excluded.includes(ing)) {
        parsed.excluded.push(ing);
      }
    });
    for (const match of raw.matchAll(/(?:不要|别放|不含|不吃|忌口)\s*([^，。；;！!\n]+)/g)) {
      for (const item of match[1].split(/[、,和及与]/)) {
        const name = item.trim();
        if (!name) continue;
        if (!list.includes(name)) {
          // 不在忌口清单里的食材无法核对，交给调用方提示用户。
          if (name.length <= 16 && !PREF_ALIASES.some((p) => p.keys.includes(name))) parsed.unknownExclusion = name;
          break;
        }
        if (!parsed.excluded.includes(name)) parsed.excluded.push(name);
      }
    }

    if (/少碳水|低碳水|低碳/.test(raw)) {
      parsed.sorts.push("low_carb");
      parsed.labels.push("低碳水");
    }
    PREF_ALIASES.forEach((p) => {
      if (!p.keys.some((k) => raw.includes(k))) return;
      const key = p.sort === "taste" ? "taste:" + p.taste : p.sort;
      if (!parsed.sorts.includes(key)) parsed.sorts.push(key);
      if (p.taste && !parsed.tastes.includes(p.taste)) parsed.tastes.push(p.taste);
      if (!parsed.labels.includes(p.label)) parsed.labels.push(p.label);
    });
    return parsed;
  }

  // 把输入的需求和已保存的偏好合并：忌口、口味取并集，预算取较小值。
  function withPreferences(parsed, preferences = {}) {
    parsed.excluded = [...new Set([...parsed.excluded, ...(preferences.excluded || [])])];
    parsed.tastes = [...new Set([...parsed.tastes, ...(preferences.tastes || [])])];
    if (preferences.budget !== "" && preferences.budget != null && Number.isFinite(Number(preferences.budget))) {
      parsed.budget = Math.min(parsed.budget ?? Infinity, Number(preferences.budget));
    }
    return parsed;
  }

  /* ---------- 硬性筛选（不满足就一定不推荐，打分无法突破） ----------
   * 忌口与配餐共用 hasExcluded：食材名互相包含即视为含有（如「花生油」含「花生」）。 */
  // prefs: { maxBudget, excludeIngredients }
  function filter(dishes, prefs = {}) {
    const { maxBudget, excludeIngredients = [] } = prefs;
    const rejectReasons = [];
    const hasBudget = maxBudget !== "" && maxBudget != null;
    const budget = Number(maxBudget);
    if (hasBudget && (!Number.isFinite(budget) || budget <= 0)) {
      return { list: [], rejectReasons: [], error: "预算须为大于 0 的数字。" };
    }
    const list = dishes.filter((dish) => {
      let reason = "";
      if (dish.available !== true) reason = dish.available === false ? "暂不可供应" : "可售状态待确认";
      else if (dish.verified !== true) reason = "食材待核验";
      else if (hasExcluded(dish, excludeIngredients)) reason = "包含被排除食材";
      else if (hasBudget && (!Number.isFinite(dish.price) || dish.price < 0)) reason = "价格待确认";
      else if (hasBudget && dish.price > budget) reason = "超出预算";
      if (reason) rejectReasons.push("【" + dish.name + "】" + reason);
      return !reason;
    });
    return { list, rejectReasons };
  }

  /* ---------- 打分策略 ---------- */
  // ctx: { tastes: [偏好口味], remaining: { kcal, protein } 今日剩余额度 }
  const strategies = {
    // 口味匹配：命中几个偏好口味就得几分
    taste: (dish, ctx) => (ctx.tastes || []).filter((t) => dish.tastes.includes(t)).length,
    // 低脂：脂肪越少分越高，30g 以上不加分
    low_fat: (dish) => Math.max(0, 30 - (dish.fat || 0)) * 2,
    // 高蛋白：每克蛋白质 3 分
    high_protein: (dish) => (dish.protein || 0) * 3,
    // 低碳水：碳水越多扣分越多
    low_carb: (dish) => -(dish.carb || 0),
    // 营养缺口：吃了不超今日剩余热量 +1，超了 -1；蛋白质缺口 ≥20g 时高蛋白菜（≥25g）再 +1
    nutrition_gap: (dish, ctx) => {
      const r = ctx.remaining;
      if (!r) return 0;
      let s = 0;
      if (Number.isFinite(r.kcal)) s += dish.kcal <= r.kcal ? 1 : -1;
      if (Number.isFinite(r.protein) && r.protein >= 20 && dish.protein >= 25) s += 1;
      return s;
    }
  };

  // 按选定策略算出每项得分和总分。weights 可放大某个策略，默认 1。
  function score(dish, names, ctx = {}, weights = {}) {
    const parts = {};
    let total = 0;
    for (const name of names) {
      const strategy = strategies[name];
      if (!strategy) throw new Error("未知的推荐策略：" + name);
      parts[name] = strategy(dish, ctx) * (weights[name] ?? 1);
      total += parts[name];
    }
    return { total, parts };
  }

  function reasonFor(dish, names, ctx, parts, feedbackRank) {
    const matches = (ctx.tastes || []).filter((t) => dish.tastes.includes(t));
    let reason = names.includes("taste") && matches.length ? "口味相符：" + matches.join("、") : "符合当前筛选条件";
    if (names.includes("low_fat")) reason += "；脂肪约 " + dish.fat + "g";
    if (names.includes("high_protein")) reason += "；蛋白质约 " + dish.protein + "g";
    if (names.includes("low_carb")) reason += "；碳水约 " + dish.carb + "g";
    if (names.includes("nutrition_gap") && ctx.remaining) {
      // 热量和蛋白质分别判断，不能用合计分数推断（合计为 0 时可能是“超热量 -1、补蛋白 +1”）。
      const r = ctx.remaining;
      if (Number.isFinite(r.kcal)) reason += dish.kcal <= r.kcal ? "；热量在今日剩余额度内" : "；会超出今日剩余热量";
      if (Number.isFinite(r.protein) && r.protein >= 20 && dish.protein >= 25) reason += "；可补蛋白质";
    }
    if (feedbackRank === 1) reason += "；你已点赞，同分时优先";
    if (feedbackRank === -1) reason += "；你标记了不感兴趣，同分时靠后";
    return reason;
  }

  // 排序：总分高的在前；同分时按点赞 > 无标记 > 不感兴趣；再按 ID。
  // records 为收藏与反馈记录，可省略。
  function rank(dishes, names = ["taste"], ctx = {}, records = null, weights = {}) {
    return dishes.map((dish) => {
      const { total, parts } = score(dish, names, ctx, weights);
      const feedbackRank = records && typeof PersonalRecords !== "undefined" ? PersonalRecords.tier(records, dish.id) : 0;
      return { ...dish, score: total, parts, feedbackRank, reason: reasonFor(dish, names, ctx, parts, feedbackRank) };
    }).sort((a, b) => b.score - a.score || b.feedbackRank - a.feedbackRank || a.id - b.id);
  }

  // 配餐用：根据解析结果决定用哪些策略，口味每命中一个记 20 分（与原配餐规则一致）。
  function strategiesFor(parsed) {
    const names = parsed.sorts.filter((s) => s in strategies);
    if (parsed.tastes.length) names.push("taste");
    return names;
  }
  function mealScore(dish, parsed) {
    return score(dish, strategiesFor(parsed), { tastes: parsed.tastes }, { taste: 20 }).total;
  }

  return { parse, withPreferences, filter, strategies, score, rank, strategiesFor, mealScore, ingredientsComplete, hasExcluded };
})();

/* 兼容旧函数名：已有页面和测试继续可用 */
function parseMealQuery(text) { return MealQuery.parse(text); }
function mealConditions(text, preferences) { return MealQuery.withPreferences(MealQuery.parse(text), preferences); }
function ingredientsComplete(dish) { return MealQuery.ingredientsComplete(dish); }
function dishHasExcluded(dish, excluded) { return MealQuery.hasExcluded(dish, excluded); }
function mealDishScore(dish, parsed) { return MealQuery.mealScore(dish, parsed); }

if (typeof module !== "undefined") module.exports = MealQuery;
