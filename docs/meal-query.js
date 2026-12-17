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
    { keys: ["下饭", "下饭菜"], sort: "taste", label: "下饭", taste: "下饭" },
    { keys: ["微辣", "少辣"], sort: "taste", label: "微辣", taste: "微辣" }
  ];
  const DEFAULT_EXCLUDES = ["香菜", "葱", "蒜", "花生", "鸡蛋", "牛肉", "猪肉", "虾"];

  // 打分规则里用到的数值，集中放在这里，方便说明和调整（均为项目演示规则，非医学标准）。
  const RULES = {
    FAT_CAP: 30,              // 低脂：脂肪达到 30g 及以上不再加分
    FAT_WEIGHT: 2,            // 低脂：每少 1g 脂肪加 2 分
    PROTEIN_WEIGHT: 3,        // 高蛋白：每 1g 蛋白质加 3 分
    PROTEIN_GAP_MIN: 20,      // 营养缺口：今日蛋白质还差 20g 及以上才算有缺口
    HIGH_PROTEIN_DISH: 25,    // 营养缺口：蛋白质 25g 及以上算高蛋白菜
    MEAL_TASTE_WEIGHT: 20,    // 配餐：每命中一个偏好口味加 20 分
    MEALS_PER_DAY: 3,         // 营养缺口：一餐的热量建议为每日目标的 1/3
    // 偏好学习：从点赞、收藏、不感兴趣和近期饮食记录中统计口味标签的权重
    LIKE_WEIGHT: 2,           // 点赞：该菜每个口味标签 +2
    FAVORITE_WEIGHT: 1,       // 收藏：每个口味标签 +1
    NOT_INTERESTED_WEIGHT: -2, // 不感兴趣：每个口味标签 -2
    LOG_WEIGHT: 1,            // 饮食记录：每记录一次，该菜每个口味标签 +1
    LOG_DAYS: 14,             // 只统计最近 14 天的饮食记录
    PREFERENCE_MAX: 0.9,      // 偏好分在 ±0.9 之间，始终小于命中一个当前口味（1 分），当前明确选择优先
    PREFERENCE_SOFTNESS: 4,   // 偏好分 = 权重和 / (|权重和| + 4) × 0.9，权重越大越接近上限
    NOT_INTERESTED_PENALTY: 1 // 标记不感兴趣的菜再扣 1 分，相当于少命中一个口味
  };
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
  const BUDGET_ERROR = "预算须为大于 0 且不超过 999 的数字。";
  const budgetAmount = "([+＋−－-]?\\s*(?:\\d[\\d.]*|\\.\\d+)(?:,\\d+)*(?:e[+-]?\\d+)?)";
  const budgetUnit = "(?:澳门元|澳门币|MOP|元|块)";
  const budgetEnd = "\\s*(?:以内|以下|内)?(?![\\d.a-z])";
  const BUDGET_PATTERNS = [
    new RegExp("(?:预算\\s*[：:为]?|每餐\\s*[：:为]?|不超过|低于|少于|MOP)\\s*(?:不超过\\s*|低于\\s*|少于\\s*|MOP\\s*)?" +
      budgetAmount + "\\s*" + budgetUnit + "?" + budgetEnd, "gi"),
    new RegExp(budgetAmount + "\\s*" + budgetUnit + budgetEnd, "gi")
  ];

  // 热量、营养素的数量（如“热量不超过600”“少于30克脂肪”）不是预算，识别预算前先去掉。
  const NUTRIENT_AMOUNT = /(?:热量|卡路里|能量|蛋白质?|脂肪|碳水(?:化合物)?|糖)\s*(?:不超过|低于|少于|小于|以内|最多)?\s*\d+(?:\.\d+)?\s*(?:千卡|大卡|卡路里|卡|kcal|毫克|mg|克|g)?/gi;
  const UNIT_AMOUNT = /\d+(?:\.\d+)?\s*(?:千卡|大卡|卡路里|卡|kcal|毫克|mg|克|g)(?![a-z])/gi;

  function validBudget(value) {
    return Number.isFinite(value) && value > 0 && value <= 999;
  }

  function parseBudget(raw, parsed) {
    let text = raw.replace(NUTRIENT_AMOUNT, "，").replace(UNIT_AMOUNT, "，")
      .replace(/不限预算|预算\s*[：:为]?\s*不限/g, "，");
    for (const re of BUDGET_PATTERNS) {
      text = text.replace(re, (_, amount) => {
        const number = amount.normalize("NFKC").replace("−", "-").replace(/\s/g, "");
        if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(number)) {
          const value = Number(number);
          parsed.budget = Math.min(parsed.budget ?? Infinity, value);
          if (!validBudget(value)) parsed.budgetError = BUDGET_ERROR;
        } else parsed.budgetError = BUDGET_ERROR;
        return "，";
      });
    }
    if (/预算|\bMOP/i.test(text)) parsed.budgetError = BUDGET_ERROR;
    return text;
  }

  // 把“不要”后面的一段拆成多个忌口。“和”只在两边都是清单内食材时才当分隔符，
  // 避免把“和牛”拆成“和”“牛”。清单外的词如果包含清单内食材（如“葱花”含“葱”），按该食材处理。
  function splitExclusions(phrase, list) {
    const known = [], unknown = [];
    for (const part of phrase.split(/[、,，及与\/\s]+/)) {
      if (!part) continue;
      const pieces = part.split("和");
      const tokens = pieces.length > 1 && pieces.every((x) => x) && pieces.some((x) => list.includes(x)) ? pieces : [part];
      for (const token of tokens) {
        if (list.includes(token)) { known.push(token); continue; }
        const inside = list.filter((ing) => token.includes(ing));
        if (inside.length) known.push(...inside);
        else if (token.length <= 16 && !PREF_ALIASES.some((p) => p.keys.includes(token))) unknown.push(token);
      }
    }
    return { known, unknown };
  }

  function parse(text) {
    const raw = String(text || "").trim();
    const parsed = { budget: null, excluded: [], sorts: [], tastes: [], labels: [], raw };
    if (!raw) return parsed;

    const exclusionText = parseBudget(raw, parsed);

    const list = excludeList();
    list.forEach((ing) => {
      if (["不要", "别放", "不含", "不吃", "忌口"].some((w) => raw.includes(w + ing)) && !parsed.excluded.includes(ing)) {
        parsed.excluded.push(ing);
      }
    });
    const unknown = [];
    for (const match of exclusionText.matchAll(/(?:不要|别放|不含|不吃|忌口)\s*([^，。；;！!\n]+)/g)) {
      const found = splitExclusions(match[1].trim(), list);
      found.known.forEach((name) => { if (!parsed.excluded.includes(name)) parsed.excluded.push(name); });
      found.unknown.forEach((name) => { if (!unknown.includes(name)) unknown.push(name); });
    }
    // 清单外的食材无法核对，全部交给调用方提示用户；unknownExclusion 保留第一个，兼容旧代码。
    if (unknown.length) {
      parsed.unknownExclusions = unknown;
      parsed.unknownExclusion = unknown[0];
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
  // 返回新对象，不修改传入的 parsed。
  function withPreferences(parsed, preferences = {}) {
    const merged = {
      ...parsed,
      excluded: [...new Set([...parsed.excluded, ...(preferences.excluded || [])])],
      tastes: [...new Set([...parsed.tastes, ...(preferences.tastes || [])])]
    };
    if (preferences.budget !== "" && preferences.budget != null) {
      const budget = Number(preferences.budget);
      if (validBudget(budget)) merged.budget = Math.min(parsed.budget ?? Infinity, budget);
      else merged.budgetError = BUDGET_ERROR;
    }
    return merged;
  }

  /* ---------- 硬性筛选（不满足就一定不推荐，打分无法突破） ----------
   * 忌口与配餐共用 hasExcluded：食材名互相包含即视为含有（如「花生油」含「花生」）。 */
  // prefs: { maxBudget, excludeIngredients }
  function filter(dishes, prefs = {}) {
    const { maxBudget, excludeIngredients = [] } = prefs;
    const rejectReasons = [];
    const hasBudget = maxBudget !== "" && maxBudget != null;
    const budget = Number(maxBudget);
    if (hasBudget && !validBudget(budget)) {
      return { list: [], rejectReasons: [], error: BUDGET_ERROR };
    }
    const list = dishes.filter((dish) => {
      let reason = "";
      if (dish.available !== true) reason = dish.available === false ? "暂不可供应" : "可售状态待确认";
      else if (!ingredientsComplete(dish)) reason = "食材待核验";
      else if (hasExcluded(dish, excludeIngredients)) reason = "包含被排除食材";
      else if (hasBudget && (!Number.isFinite(dish.price) || dish.price < 0)) reason = "价格待确认";
      else if (hasBudget && dish.price > budget) reason = "超出预算";
      if (reason) rejectReasons.push("【" + dish.name + "】" + reason);
      return !reason;
    });
    return { list, rejectReasons };
  }

  /* ---------- 打分策略 ---------- */
  // 本餐热量上限：取“今日剩余热量”与“每日目标的 1/3”（ctx.goal，可选）中较小者。
  // 当天还没进食时剩余热量很大，只看剩余会让高热量菜也算“在额度内”；
  // 今日记录里有营养未知的菜时剩余热量未知，仍可按每餐建议判断。
  function mealKcalCap(ctx) {
    const r = ctx.remaining || {};
    const remaining = Number.isFinite(r.kcal) ? r.kcal : Infinity;
    const perMeal = Number.isFinite(ctx.goal) && ctx.goal > 0 ? ctx.goal / RULES.MEALS_PER_DAY : Infinity;
    const cap = Math.min(remaining, perMeal);
    return Number.isFinite(cap) ? cap : null;
  }
  const hasPerMealGoal = (ctx) => Number.isFinite(ctx.goal) && ctx.goal > 0;
  // 每千卡含多少克蛋白质，用于营养分相同时的排序。
  const proteinDensity = (dish) => (Number.isFinite(dish.protein) && dish.kcal > 0 ? dish.protein / dish.kcal : 0);

  const fillsProteinGap = (dish, remaining) =>
    Number.isFinite(remaining.protein) && remaining.protein >= RULES.PROTEIN_GAP_MIN && dish.protein >= RULES.HIGH_PROTEIN_DISH;

  // 偏好学习（基于内容的推荐）：根据用户对具体菜品的行为，统计各口味标签的权重。
  // records：收藏与反馈；logs：饮食记录 [{ day: "YYYY-MM-DD", dishId }]；today：今天的日期字符串，用于只取近期记录。
  // 返回 { tastes: { 口味: 权重 }, disliked: [不感兴趣的菜品 ID] }，没有任何行为时 tastes 为空（冷启动，不影响排序）。
  function tasteProfile(dishes, records, logs = [], today = null) {
    const byId = new Map(dishes.map((d) => [d.id, d]));
    const tastes = {};
    const disliked = [];
    const add = (id, weight) => {
      const dish = byId.get(Number(id));
      if (!dish) return; // 已删除的菜不参与统计
      for (const t of dish.tastes || []) tastes[t] = (tastes[t] || 0) + weight;
    };
    const feedback = (records && records.feedback) || {};
    for (const [id, item] of Object.entries(feedback)) {
      if (item.mark === "like") add(id, RULES.LIKE_WEIGHT);
      if (item.mark === "not-interested") { add(id, RULES.NOT_INTERESTED_WEIGHT); disliked.push(Number(id)); }
    }
    for (const id of (records && records.favorites) || []) add(id, RULES.FAVORITE_WEIGHT);
    const since = today ? daysBefore(today, RULES.LOG_DAYS - 1) : null;
    for (const log of logs || []) {
      if (since && !(typeof log.day === "string" && log.day >= since && log.day <= today)) continue;
      add(log.dishId, RULES.LOG_WEIGHT);
    }
    for (const t of Object.keys(tastes)) if (tastes[t] === 0) delete tastes[t];
    return { tastes, disliked };
  }
  function daysBefore(day, n) {
    const [y, m, d] = day.split("-").map(Number);
    const date = new Date(y, m - 1, d - n);
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }
  const profileSum = (dish, profile) => (dish.tastes || []).reduce((n, t) => n + (profile.tastes[t] || 0), 0);
  // 近期偏好中权重为正、且这道菜具备的口味，按权重从高到低取前两个，用于推荐理由
  const likedTastes = (dish, profile) => (dish.tastes || [])
    .filter((t) => (profile.tastes[t] || 0) > 0)
    .sort((a, b) => profile.tastes[b] - profile.tastes[a])
    .slice(0, 2);

  // 把 PREF_ALIASES 中的别名换成对应菜品标签。mapTastes 把表外的词放入 unknown，不参与匹配。
  function resolveTasteWord(word) {
    const alias = PREF_ALIASES.find((p) => p.keys.includes(word));
    return alias && alias.taste ? alias.taste : null;
  }
  function mapTastes(words) {
    const tastes = [];
    const unknown = [];
    for (const word of words || []) {
      const tag = resolveTasteWord(word);
      if (tag) {
        if (!tastes.includes(tag)) tastes.push(tag);
      } else unknown.push(word);
    }
    return { tastes, unknown };
  }
  function applyTasteAliases(ctx) {
    if (!ctx || !Array.isArray(ctx.tastes)) return ctx || {};
    const tastes = [];
    let changed = false;
    for (const word of ctx.tastes) {
      const tag = resolveTasteWord(word);
      const resolved = tag == null ? word : tag;
      if (resolved !== word || tastes.includes(resolved)) changed = true;
      if (!tastes.includes(resolved)) tastes.push(resolved);
    }
    return changed ? { ...ctx, tastes } : ctx;
  }

  // ctx: { tastes: [偏好口味], remaining: { kcal, protein } 今日剩余额度, goal: 每日热量目标（可选）, profile: tasteProfile 的结果（可选） }
  const strategies = {
    // 口味匹配：命中几个偏好口味就得几分
    taste: (dish, ctx) => (ctx.tastes || []).filter((t) => dish.tastes.includes(t)).length,
    // 低脂：脂肪越少分越高，达到上限不加分
    low_fat: (dish) => Number.isFinite(dish.fat) ? Math.max(0, RULES.FAT_CAP - dish.fat) * RULES.FAT_WEIGHT : 0,
    // 高蛋白：按蛋白质克数加分
    high_protein: (dish) => (dish.protein || 0) * RULES.PROTEIN_WEIGHT,
    // 低碳水：碳水越多扣分越多
    low_carb: (dish) => Number.isFinite(dish.carb) ? -dish.carb : -1000,
    // 营养缺口：吃了不超今日剩余热量 +1，超了 -1；蛋白质有缺口时，高蛋白菜再 +1
    nutrition_gap: (dish, ctx) => {
      const r = ctx.remaining;
      if (!r) return 0;
      let s = 0;
      const cap = mealKcalCap(ctx);
      if (cap !== null && Number.isFinite(dish.kcal)) s += dish.kcal <= cap ? 1 : -1;
      if (fillsProteinGap(dish, r)) s += 1;
      return s;
    },
    // 近期偏好：按学习到的口味权重加减分，范围限制在 ±0.9；标记不感兴趣的菜再扣 1 分
    preference: (dish, ctx) => {
      const p = ctx.profile;
      if (!p || !p.tastes) return 0;
      const sum = profileSum(dish, p);
      let s = sum === 0 ? 0 : sum / (Math.abs(sum) + RULES.PREFERENCE_SOFTNESS) * RULES.PREFERENCE_MAX;
      if ((p.disliked || []).includes(dish.id)) s -= RULES.NOT_INTERESTED_PENALTY;
      return s;
    }
  };

  // 按选定策略算出每项得分和总分。weights 可放大某个策略，默认 1。
  function score(dish, names, ctx = {}, weights = {}) {
    ctx = applyTasteAliases(ctx);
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
    if (names.includes("low_fat") && Number.isFinite(dish.fat)) reason += "；脂肪约 " + dish.fat + "g";
    if (names.includes("high_protein") && Number.isFinite(dish.protein)) reason += "；蛋白质约 " + dish.protein + "g";
    if (names.includes("low_carb") && Number.isFinite(dish.carb)) reason += "；碳水约 " + dish.carb + "g";
    if (names.includes("nutrition_gap") && ctx.remaining) {
      // 热量和蛋白质分别判断，不能用合计分数推断（合计为 0 时可能是“超热量 -1、补蛋白 +1”）。
      const cap = mealKcalCap(ctx);
      if (cap !== null && Number.isFinite(dish.kcal)) {
        const perMeal = hasPerMealGoal(ctx);
        reason += dish.kcal <= cap
          ? (perMeal ? "；热量在本餐建议范围内" : "；热量在今日剩余额度内")
          : (perMeal ? "；热量超出本餐建议" : "；会超出今日剩余热量");
      }
      if (fillsProteinGap(dish, ctx.remaining)) reason += "；可补蛋白质";
    }
    const learned = names.includes("preference") && ctx.profile && ctx.profile.tastes;
    if (learned && (ctx.profile.disliked || []).includes(dish.id)) return reason + "；已标记不感兴趣，排序靠后";
    if (learned) {
      const liked = likedTastes(dish, ctx.profile);
      if (liked.length && parts.preference > 0) reason += "；符合近期偏好：" + liked.join("、");
    }
    if (feedbackRank === 1) reason += "；你已点赞，同分时优先";
    if (feedbackRank === -1) reason += "；你标记了不感兴趣，同分时靠后";
    return reason;
  }

  // 排序：总分高的在前；同分时按点赞 > 无标记 > 不感兴趣；使用营养缺口策略时再按蛋白质密度；最后按 ID。
  // records 为收藏与反馈记录，可省略。
  function rank(dishes, names = ["taste"], ctx = {}, records = null, weights = {}) {
    ctx = applyTasteAliases(ctx);
    return dishes.map((dish) => {
      const { total, parts } = score(dish, names, ctx, weights);
      const feedbackRank = records && typeof PersonalRecords !== "undefined" ? PersonalRecords.tier(records, dish.id) : 0;
      return { ...dish, score: total, parts, feedbackRank, reason: reasonFor(dish, names, ctx, parts, feedbackRank) };
    }).sort((a, b) =>
      b.score - a.score ||
      b.feedbackRank - a.feedbackRank ||
      // 使用营养缺口策略时，同分按蛋白质密度排序，避免由菜品编号决定先后。
      (names.includes("nutrition_gap") ? proteinDensity(b) - proteinDensity(a) : 0) ||
      a.id - b.id);
  }

  // 配餐用：根据解析结果决定用哪些策略，口味命中加权（与原配餐规则一致）。
  function strategiesFor(parsed) {
    const names = parsed.sorts.filter((s) => s in strategies);
    if (parsed.tastes.length) names.push("taste");
    return names;
  }
  function mealScore(dish, parsed) {
    return score(dish, strategiesFor(parsed), { tastes: parsed.tastes }, { taste: RULES.MEAL_TASTE_WEIGHT }).total;
  }

  return { RULES, PREF_ALIASES, parse, withPreferences, filter, strategies, score, rank, strategiesFor, mealScore, ingredientsComplete, hasExcluded, tasteProfile, mapTastes };
})();

/* 兼容旧函数名：已有页面和测试继续可用 */
function parseMealQuery(text) { return MealQuery.parse(text); }
function mealConditions(text, preferences) { return MealQuery.withPreferences(MealQuery.parse(text), preferences); }
function ingredientsComplete(dish) { return MealQuery.ingredientsComplete(dish); }
function dishHasExcluded(dish, excluded) { return MealQuery.hasExcluded(dish, excluded); }
function mealDishScore(dish, parsed) { return MealQuery.mealScore(dish, parsed); }

if (typeof module !== "undefined") module.exports = MealQuery;
