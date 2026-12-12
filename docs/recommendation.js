/* REQ-1.3 首页推荐：硬性筛选和打分都交给 meal-query.js 的 MealQuery。
 * options.strategies 选择打分策略（默认只看口味），options.ctx 传入额外条件，
 * 例如 { remaining: { kcal, protein } } 供 nutrition_gap 使用。 */
function rankDishes(dishes, preferredTastes, records, options = {}) {
  const names = options.strategies || ["taste"];
  return MealQuery.rank(dishes, names, { ...(options.ctx || {}), tastes: preferredTastes }, records);
}

function getRecommendation(dishes, prefs, records, options = {}) {
  const { preferredTastes = [] } = prefs;
  const result = MealQuery.filter(dishes, prefs);
  if (result.error) return { list: [], rejectReasons: [result.error] };
  return { list: rankDishes(result.list, preferredTastes, records, options).slice(0, 5), rejectReasons: result.rejectReasons };
}
