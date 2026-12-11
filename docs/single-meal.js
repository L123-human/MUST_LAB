const MEAL_PREF_ALIASES = [
  { keys: ["低脂", "少油", "低脂肪"], sort: "low_fat", label: "低脂", taste: "少油" },
  { keys: ["增肌", "高蛋白", "蛋白质"], sort: "high_protein", label: "高蛋白", taste: "高蛋白" },
  { keys: ["清淡"], sort: "taste", label: "清淡", taste: "清淡" },
  { keys: ["素食", "素菜", "吃素"], sort: "taste", label: "素食", taste: "素食" },
  { keys: ["汤水", "喝汤"], sort: "taste", label: "汤水", taste: "汤水" },
  { keys: ["下饭"], sort: "taste", label: "下饭", taste: "下饭" },
  { keys: ["微辣", "少辣"], sort: "taste", label: "微辣", taste: "微辣" }
];

function ingredientsComplete(dish) {
  return dish.verified === true && Array.isArray(dish.ingredients) && dish.ingredients.length > 0 && dish.ingredients.every(i => typeof i === "string" && i.trim());
}

function parseMealQuery(text) {
  const raw = String(text || "").trim();
  const parsed = { budget: null, excluded: [], sorts: [], tastes: [], labels: [], raw };
  if (!raw) return parsed;

  const budgetPatterns = [
    /MOP\s*(\d+(?:\.\d+)?)/i,
    /预算\s*[：:为空]?\s*(\d+(?:\.\d+)?)/,
    /(\d+(?:\.\d+)?)\s*(?:澳门元|澳门币|MOP|元|块)\s*(?:以内|以下|内)?/i,
    /(?:不超过|低于|少于)\s*(\d+(?:\.\d+)?)/
  ];
  for (const re of budgetPatterns) {
    const m = raw.match(re);
    if (m) { parsed.budget = Number(m[1]); break; }
  }

  const excludeList = typeof EXCLUDES !== "undefined" ? EXCLUDES : ["香菜", "葱", "蒜", "花生", "鸡蛋", "牛肉", "猪肉", "虾"];
  excludeList.forEach((ing) => {
    if (raw.includes("不要" + ing) || raw.includes("别放" + ing) || raw.includes("不含" + ing) ||
        raw.includes("不吃" + ing) || raw.includes("忌口" + ing)) {
      if (!parsed.excluded.includes(ing)) parsed.excluded.push(ing);
    }
  });

  const exclusions = raw.matchAll(/(?:不要|别放|不含|不吃|忌口)\s*([^，。；;！!\n]+)/g);
  for (const match of exclusions) {
    for (const item of match[1].split(/[、,和及与]/)) {
      const name = item.trim();
      if (!name) continue;
      if (!excludeList.includes(name)) {
        if (name.length <= 16 && !MEAL_PREF_ALIASES.some(p => p.keys.includes(name))) parsed.unknownExclusion = name;
        break;
      }
      if (!parsed.excluded.includes(name)) parsed.excluded.push(name);
    }
  }
  if (/少碳水|低碳水|低碳/.test(raw)) {
    parsed.sorts.push("low_carb");
    parsed.labels.push("低碳水");
  }
  MEAL_PREF_ALIASES.forEach((p) => {
    if (!p.keys.some((k) => raw.includes(k))) return;
    const key = p.sort === "taste" ? "taste:" + p.taste : p.sort;
    if (!parsed.sorts.includes(key)) parsed.sorts.push(key);
    if (p.taste && !parsed.tastes.includes(p.taste)) parsed.tastes.push(p.taste);
    if (!parsed.labels.includes(p.label)) parsed.labels.push(p.label);
  });
  return parsed;
}

function dishHasExcluded(dish, excluded) {
  if (!excluded.length) return false;
  if (!ingredientsComplete(dish)) return true;
  return excluded.some((ing) => dish.ingredients.some((x) => x === ing || x.includes(ing) || ing.includes(x)));
}

function mealDishScore(dish, parsed) {
  let score = 0;
  if (parsed.sorts.includes("low_carb")) score -= dish.carb || 0;
  if (parsed.sorts.includes("low_fat")) score += Math.max(0, 30 - (dish.fat || 0)) * 2;
  if (parsed.sorts.includes("high_protein")) score += (dish.protein || 0) * 3;
  parsed.tastes.forEach((t) => { if (dish.tastes.includes(t)) score += 20; });
  return score;
}

function formatMopAmount(n) {
  return "MOP " + Number(n).toFixed(2);
}

function buildMealPlanReason(picked, parsed, total) {
  const parts = [];
  if (parsed.budget != null) parts.push("整餐 " + formatMopAmount(total) + "，未超预算 " + formatMopAmount(parsed.budget));
  else parts.push("整餐合计 " + formatMopAmount(total));
  if (parsed.excluded.length) {
    parts.push("已避开忌口「" + parsed.excluded.join("、") + "」（食材未核验菜品未纳入声称符合忌口的推荐）");
  }
  if (parsed.sorts.includes("low_fat")) {
    parts.push("合计脂肪约 " + Math.round(picked.reduce((n, d) => n + d.fat, 0)) + "g，偏向低脂");
  }
  if (parsed.sorts.includes("high_protein")) {
    parts.push("合计蛋白质约 " + Math.round(picked.reduce((n, d) => n + d.protein, 0)) + "g，偏向增肌/高蛋白");
  }
  const tasteHits = parsed.tastes.filter((t) => picked.some((d) => d.tastes.includes(t)));
  if (tasteHits.length) parts.push("口味匹配：" + tasteHits.join("、"));
  return parts.join("。") + "。本结果由本地规则配餐生成，非大模型。";
}

function mealConditions(text, preferences = {}) {
  const parsed = parseMealQuery(text);
  parsed.excluded = [...new Set([...parsed.excluded, ...(preferences.excluded || [])])];
  parsed.tastes = [...new Set([...parsed.tastes, ...(preferences.tastes || [])])];
  if (preferences.budget !== "" && preferences.budget != null && Number.isFinite(Number(preferences.budget))) {
    parsed.budget = Math.min(parsed.budget ?? Infinity, Number(preferences.budget));
  }
  return parsed;
}

function recommendMealPlan(dishes, text, preferences) {
  const parsed = mealConditions(text, preferences);
  if (!String(text || "").trim()) {
    return { ok: false, parsed, error: "请先输入需求，例如「预算15、低脂、增肌、不要香菜」。", cause: "empty" };
  }

  if (parsed.unknownExclusion) return {ok:false, parsed, cause:"exclude", error:"无法核对忌口「"+parsed.unknownExclusion+"」，请调整输入或向窗口核实食材。"};
  let pool = dishes.filter((d) => d.available === true);
  const incompleteSkipped = [];
  const excludedHits = [];

  if (parsed.excluded.length) {
    const next = [];
    pool.forEach((d) => {
      if (!ingredientsComplete(d)) { incompleteSkipped.push(d); return; }
      if (dishHasExcluded(d, parsed.excluded)) { excludedHits.push(d); return; }
      next.push(d);
    });
    pool = next;
  }

  const beforeBudget = pool.length;
  if (parsed.budget != null) {
    pool = pool.filter((d) => Number.isFinite(d.price) && d.price >= 0 && d.price <= parsed.budget);
  }

  if (!pool.length) {
    let cause = "available";
    let error = "当前没有可售菜品可搭配。";
    if (parsed.budget != null && beforeBudget > 0) {
      cause = "budget";
      error = "预算 " + formatMopAmount(parsed.budget) + " 内没有可售菜品，请提高预算或放宽偏好。";
    } else if (parsed.excluded.length && (incompleteSkipped.length || excludedHits.length)) {
      cause = "exclude";
      error = "按忌口「" + parsed.excluded.join("、") + "」筛选后没有可推荐菜品。";
      if (incompleteSkipped.length) {
        error += " 另有 " + incompleteSkipped.length + " 道因「食材待确认」未纳入声称符合忌口的推荐。";
      }
    }
    return { ok: false, parsed, error, cause, incompleteSkipped };
  }

  const ranked = pool.slice().sort((a, b) =>
    mealDishScore(b, parsed) - mealDishScore(a, parsed) || a.price - b.price || a.id - b.id);

  let best = [ranked[0]];
  let bestScore = mealDishScore(ranked[0], parsed);
  const budget = parsed.budget;

  if (budget != null) {
    for (let i = 0; i < Math.min(ranked.length, 12); i++) {
      for (let j = i + 1; j < Math.min(ranked.length, 12); j++) {
        const a = ranked[i];
        const b = ranked[j];
        if (isCompleteMeal(a) && isCompleteMeal(b)) continue;
        const sum = a.price + b.price;
        if (sum > budget) continue;
        const score = mealDishScore(a, parsed) + mealDishScore(b, parsed) + 8;
        if (score > bestScore || (score === bestScore && sum < best.reduce((n, d) => n + d.price, 0))) {
          best = [a, b];
          bestScore = score;
        }
      }
    }
  } else if (ranked.length > 1 && ranked[0].price + ranked[1].price <= 40) {
    const side = ranked.slice(1).find(d => (!isCompleteMeal(d) || !isCompleteMeal(ranked[0])) && ranked[0].price + d.price <= 40);
    if (side) best = [ranked[0], side];
  }

  const total = best.reduce((n, d) => n + d.price, 0);
  return {
    ok: true,
    parsed,
    dishes: best,
    total,
    nutrition: {
      kcal: best.reduce((n, d) => n + d.kcal, 0),
      protein: best.reduce((n, d) => n + d.protein, 0),
      fat: best.reduce((n, d) => n + d.fat, 0),
      carb: best.reduce((n, d) => n + d.carb, 0)
    },
    reason: buildMealPlanReason(best, parsed, total),
    incompleteSkipped
  };
}


function isCompleteMeal(d) { return /饭|面|粉|沙拉|蔬菜碗/.test(d.name); }
