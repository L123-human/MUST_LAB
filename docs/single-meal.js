/* 一句话配餐：条件解析、忌口检查和打分已移到 meal-query.js（CR-01）。 */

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
  if (parsed.sorts.includes("low_fat") && picked.every(d=>Number.isFinite(d.fat))) {
    parts.push("合计脂肪约 " + Math.round(picked.reduce((n, d) => n + d.fat, 0)) + "g，偏向低脂");
  }
  if (parsed.sorts.includes("high_protein") && picked.every(d=>Number.isFinite(d.protein))) {
    parts.push("合计蛋白质约 " + Math.round(picked.reduce((n, d) => n + d.protein, 0)) + "g，偏向增肌/高蛋白");
  }
  const tasteHits = parsed.tastes.filter((t) => picked.some((d) => d.tastes.includes(t)));
  if (tasteHits.length) parts.push("口味匹配：" + tasteHits.join("、"));
  return parts.join("。") + "。本结果由本地规则配餐生成，非大模型。";
}

function recommendMealPlan(dishes, text, preferences) {
  const parsed = mealConditions(text, preferences);
  if (!String(text || "").trim()) {
    return { ok: false, parsed, error: "请先输入需求，例如「预算15、低脂、增肌、不要香菜」。", cause: "empty" };
  }

  if (parsed.budgetError) return { ok: false, parsed, error: parsed.budgetError, cause: "budget" };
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
