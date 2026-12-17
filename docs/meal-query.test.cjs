/* MealQuery 测试（REQ-1.3 / CR-01）。运行：node --test docs/*.test.cjs
 * 覆盖率：node --test --experimental-test-coverage docs/*.test.cjs
 *
 * 用 require 直接加载 meal-query.js，覆盖率工具才能统计到它。
 * 按 filter() 的判定顺序逐个分支设计用例（分支覆盖），预算用边界值。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const MealQuery = require('./meal-query.js');

const dish = (over = {}) => ({
  id: 1, name: '测试菜', price: 20, available: true, verified: true,
  ingredients: ['鸡肉', '米饭'], tastes: ['清淡'], kcal: 500, protein: 30, fat: 10, carb: 60, ...over
});

/* ---------- filter：每个判定分支一个用例 ---------- */
test('filter 分支：暂不可供应 / 可售状态待确认 / 食材待核验', () => {
  const { list, rejectReasons } = MealQuery.filter([
    dish({ id: 1, name: 'A', available: false }),
    dish({ id: 2, name: 'B', available: undefined }),
    dish({ id: 3, name: 'C', verified: false }),
    dish({ id: 4, name: 'D', ingredients: [] }),
    dish({ id: 5, name: 'E', ingredients: ['鸡肉', '  '] })
  ]);
  assert.equal(list.length, 0);
  assert.deepEqual(rejectReasons, ['【A】暂不可供应', '【B】可售状态待确认', '【C】食材待核验', '【D】食材待核验', '【E】食材待核验']);
});

test('filter 分支：忌口按“互相包含”判断（花生 排除 花生油），与配餐一致', () => {
  const peanutOil = dish({ name: '凉拌菜', ingredients: ['黄瓜', '花生油'] });
  assert.deepEqual(MealQuery.filter([peanutOil], { excludeIngredients: ['花生'] }).rejectReasons, ['【凉拌菜】包含被排除食材']);
  assert.equal(MealQuery.hasExcluded(peanutOil, ['花生']), true);
  assert.equal(MealQuery.filter([peanutOil], { excludeIngredients: ['香菜'] }).list.length, 1);
});

test('filter 分支：有预算时价格无效记为“价格待确认”，没有预算时不检查价格', () => {
  const noPrice = dish({ name: 'D', price: NaN });
  assert.deepEqual(MealQuery.filter([noPrice], { maxBudget: 30 }).rejectReasons, ['【D】价格待确认']);
  assert.equal(MealQuery.filter([noPrice], { maxBudget: '' }).list.length, 1);
  assert.equal(MealQuery.filter([noPrice], {}).list.length, 1);
});

test('filter 预算边界值：菜价 = 预算通过，菜价 = 预算 + 0.01 被筛掉', () => {
  assert.equal(MealQuery.filter([dish({ price: 20 })], { maxBudget: 20 }).list.length, 1);
  assert.deepEqual(MealQuery.filter([dish({ name: 'E', price: 20.01 })], { maxBudget: 20 }).rejectReasons, ['【E】超出预算']);
});

test('filter 预算无效值：0、负数、超上限和非数字都返回错误', () => {
  for (const bad of [0, '0', -1, 'abc', 1000]) {
    assert.match(MealQuery.filter([dish()], { maxBudget: bad }).error, /大于 0/, String(bad));
  }
  assert.equal(MealQuery.filter([dish({ price: 0.01 })], { maxBudget: 0.01 }).list.length, 1);
  assert.equal(MealQuery.filter([dish()], { maxBudget: 999 }).list.length, 1);
});

/* ---------- 策略：每个策略的计算分支 ---------- */
test('taste：命中几个偏好口味得几分；没有偏好得 0 分', () => {
  const d = dish({ tastes: ['清淡', '高蛋白', '汤水'] });
  assert.equal(MealQuery.strategies.taste(d, { tastes: ['清淡', '高蛋白', '麻辣'] }), 2);
  assert.equal(MealQuery.strategies.taste(d, {}), 0);
});

test('口味别名在打分前映射到已有标签：下饭菜命中下饭，已有同义词命中，未知词不命中', () => {
  const taste = (words, tags) => MealQuery.score(dish({ tastes: tags }), ['taste'], { tastes: words }).parts.taste;
  assert.equal(taste(['下饭菜'], ['下饭']), 1);
  assert.equal(taste(['喝汤'], ['汤水']), 1);
  assert.equal(taste(['火星口味'], ['清淡', '下饭', '汤水', '高蛋白']), 0);
  assert.deepEqual(MealQuery.mapTastes(['下饭菜', '喝汤', '火星口味']), {
    tastes: ['下饭', '汤水'], unknown: ['火星口味']
  });
});

test('推荐页：下饭菜经 mapTastes 作为 preferredTastes，带下饭的菜排在前面', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const context = vm.createContext({ MealQuery });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'menu.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'recommendation.js'), 'utf8'), context);
  const menu = await vm.runInContext('MenuApi.read()', context);
  // 醋溜土豆丝编号更小且不含下饭；烧鸭饭含下饭。口味未命中时前者会排前。
  const dishes = menu.dishes.filter((d) => context.activeStall(d.stall, menu.stalls) && (d.id === 3 || d.id === 4));
  const preferredTastes = MealQuery.mapTastes(['下饭菜']).tastes;
  const { list } = context.getRecommendation(dishes, { preferredTastes }, null, { strategies: ['taste'] });
  assert.ok(list[0].tastes.includes('下饭'));
  assert.ok(list.findIndex((d) => !d.tastes.includes('下饭')) > 0);
});

test('low_fat / high_protein / low_carb：按公式计分，脂肪 ≥ 30g 不加分', () => {
  const s = MealQuery.strategies;
  assert.equal(s.low_fat(dish({ fat: 10 })), 40);
  assert.equal(s.low_fat(dish({ fat: 30 })), 0);
  assert.equal(s.low_fat(dish({ fat: 45 })), 0);
  assert.equal(s.high_protein(dish({ protein: 30 })), 90);
  assert.equal(s.low_carb(dish({ carb: 60 })), -60);
});

test('nutrition_gap 分支：没有剩余额度 / 热量在额度内 / 超额 / 蛋白质缺口边界', () => {
  const g = MealQuery.strategies.nutrition_gap;
  assert.equal(g(dish(), {}), 0);
  assert.equal(g(dish({ kcal: 500, protein: 10 }), { remaining: { kcal: 500 } }), 1);   // 等于额度算在内
  assert.equal(g(dish({ kcal: 501, protein: 10 }), { remaining: { kcal: 500 } }), -1);
  assert.equal(g(dish({ kcal: 400, protein: 25 }), { remaining: { kcal: 500, protein: 20 } }), 2);  // 缺口 20、蛋白 25 都在边界上
  assert.equal(g(dish({ kcal: 400, protein: 24 }), { remaining: { kcal: 500, protein: 20 } }), 1);
  assert.equal(g(dish({ kcal: 400, protein: 30 }), { remaining: { kcal: 500, protein: 19 } }), 1);
});

test('score：按名字选择策略并乘以权重；未知策略名报错', () => {
  const d = dish({ tastes: ['清淡'], protein: 30 });
  const r = MealQuery.score(d, ['taste', 'high_protein'], { tastes: ['清淡'] }, { taste: 20 });
  assert.deepEqual(r.parts, { taste: 20, high_protein: 90 });
  assert.equal(r.total, 110);
  assert.throws(() => MealQuery.score(d, ['spicy']), /未知的推荐策略/);
});

/* ---------- rank：排序规则与推荐理由 ---------- */
test('rank：总分高在前，同分按 ID；记录理由', () => {
  const list = MealQuery.rank([
    dish({ id: 3, tastes: ['清淡'] }), dish({ id: 1, tastes: [] }), dish({ id: 2, tastes: ['清淡'] })
  ], ['taste'], { tastes: ['清淡'] });
  assert.deepEqual(list.map((d) => d.id), [2, 3, 1]);
  assert.equal(list[0].reason, '口味相符：清淡');
  assert.equal(list[2].reason, '符合当前筛选条件');
});

test('推荐理由：超出剩余热量但能补蛋白质时，两句分别如实说明（回归：曾误写为“在额度内”）', () => {
  const [d] = MealQuery.rank([dish({ kcal: 560, protein: 34 })], ['nutrition_gap'], { remaining: { kcal: 500, protein: 30 } });
  assert.equal(d.parts.nutrition_gap, 0);
  assert.match(d.reason, /会超出今日剩余热量/);
  assert.match(d.reason, /可补蛋白质/);
  assert.doesNotMatch(d.reason, /在今日剩余额度内/);
});

/* ---------- parseMealQuery 黑盒测试：等价类划分 ---------- */
for (const [id, text, budget] of [
  ['B1', 'MOP 20.5', 20.5],
  ['B2', '预算：18', 18],
  ['B3', '每餐25', 25],
  ['B4', '18块', 18],
  ['B5', '预算abc', null],
  ['B6', '预算0', 0]
]) {
  test(`parse 预算 ${id}：${text}`, () => assert.equal(MealQuery.parse(text).budget, budget));
}

test('parse B7/E1/P1：澳门元、单项忌口和低脂偏好可同时识别', () => {
  const raw = '15 澳门元以内、低脂、不要香菜';
  assert.deepEqual(MealQuery.parse(raw), {
    budget: 15, excluded: ['香菜'], sorts: ['low_fat'], tastes: ['少油'], labels: ['低脂'], raw
  });
});

test('parse 忌口 E2：合并多种表达并去重', () => {
  const result = MealQuery.parse('不吃花生、鸡蛋，忌口鸡蛋和蒜');
  assert.deepEqual(result.excluded, ['花生', '鸡蛋', '蒜']);
  assert.equal(result.unknownExclusions, undefined);
});

test('parse 忌口 E3：未知食材单独报告', () => {
  const result = MealQuery.parse('不含榴莲');
  assert.deepEqual(result.excluded, []);
  assert.deepEqual(result.unknownExclusions, ['榴莲']);
});

test('parse 偏好 P2：同义词去重，保留不同偏好', () => {
  const result = MealQuery.parse('少油，低脂，增肌，清淡');
  assert.deepEqual(result.sorts, ['low_fat', 'high_protein', 'taste:清淡']);
  assert.deepEqual(result.tastes, ['少油', '高蛋白', '清淡']);
  assert.deepEqual(result.labels, ['低脂', '高蛋白', '清淡']);
});

test('parse 偏好 P3：无关文本不产生配餐条件', () => {
  const raw = '随便看看';
  assert.deepEqual(MealQuery.parse(raw), { budget: null, excluded: [], sorts: [], tastes: [], labels: [], raw });
});

/* ---------- parse：输入解析 ---------- */
test('parse：清单外的忌口记为 unknownExclusion；空输入返回空条件', () => {
  assert.equal(MealQuery.parse('不要榴莲，预算25').unknownExclusion, '榴莲');
  assert.equal(MealQuery.parse('不要榴莲，预算25').budget, 25);
  assert.equal(MealQuery.parse('不要香菜').unknownExclusion, undefined);
  assert.deepEqual(MealQuery.parse('   '), { budget: null, excluded: [], sorts: [], tastes: [], labels: [], raw: '' });
});

test('strategiesFor / mealScore：配餐按解析结果选策略，口味每项 20 分', () => {
  const parsed = MealQuery.parse('低脂 清淡');
  assert.deepEqual(MealQuery.strategiesFor(parsed), ['low_fat', 'taste']);
  assert.equal(MealQuery.mealScore(dish({ fat: 10, tastes: ['清淡'] }), parsed), 40 + 20);
});

test('parse：识别低碳水；withPreferences 合并已保存偏好（忌口、口味取并集，预算取较小值）', () => {
  assert.deepEqual(MealQuery.parse('少碳水').sorts, ['low_carb']);
  const merged = MealQuery.withPreferences(MealQuery.parse('预算30 不要葱 清淡'), { excluded: ['蒜', '葱'], tastes: ['下饭'], budget: '25' });
  assert.deepEqual(merged.excluded, ['葱', '蒜']);
  assert.deepEqual(merged.tastes, ['清淡', '下饭']);
  assert.equal(merged.budget, 25);
  assert.equal(MealQuery.withPreferences(MealQuery.parse('预算30'), { budget: '' }).budget, 30);
  assert.equal(MealQuery.withPreferences(MealQuery.parse('清淡'), { budget: '40' }).budget, 40);
});

test('预算识别：热量、营养素的数量不会被当成预算', () => {
  const cases = [
    ['热量不超过600', null],
    ['低于500卡', null],
    ['少于30克脂肪 预算20', 20],
    ['蛋白质30g，20元以内', 20],
    ['热量低于600，不超过20元', 20],
    ['不超过15', 15],
    ['MOP 25 低于500kcal', 25]
  ];
  for (const [text, budget] of cases) assert.equal(MealQuery.parse(text).budget, budget, text);
});

test('预算识别：无效金额拒绝配餐，不能用已保存预算或后面的金额替代', () => {
  for (const text of ['预算 -20元', '−20元以内', 'MOP - 20', '预算abc，20元', '预算20abc', '预算20.1.2元', '预算1,000', '预算0', '预算1000']) {
    const parsed = MealQuery.parse(text);
    assert.match(parsed.budgetError, /大于 0 .*999/, text);
    assert.equal(MealQuery.withPreferences(parsed, { budget: '25' }).budgetError, parsed.budgetError);
  }
  assert.equal(MealQuery.parse('预算999').budget, 999);
  assert.equal(MealQuery.parse('预算.5元').budget, 0.5);
  assert.equal(MealQuery.parse('预算30，每餐25元').budget, 25);
  assert.equal(MealQuery.parse('预算不限，不要葱').budgetError, undefined);
});

test('预算和忌口可以改变顺序，清单外的食材仍需提示', () => {
  for (const text of ['不要葱 预算20', '预算20 不要葱', '不要葱 20元以内', '不要葱 每餐 MOP 20 以内']) {
    const parsed = MealQuery.parse(text);
    assert.equal(parsed.budget, 20, text);
    assert.deepEqual(parsed.excluded, ['葱'], text);
    assert.equal(parsed.unknownExclusion, undefined, text);
  }
  assert.deepEqual(MealQuery.parse('不要榴莲 预算20').unknownExclusions, ['榴莲']);
  assert.deepEqual(MealQuery.parse('不要葱 预算20 不吃鸡蛋').excluded, ['葱', '鸡蛋']);
});

test('忌口拆分：“和”只在两边都是清单食材时才拆开；清单外的全部报告', () => {
  const p1 = MealQuery.parse('不要和牛');
  assert.deepEqual(p1.excluded, []);
  assert.deepEqual(p1.unknownExclusions, ['和牛']);

  const p2 = MealQuery.parse('不要榴莲和香菜');
  assert.deepEqual(p2.excluded, ['香菜']);
  assert.deepEqual(p2.unknownExclusions, ['榴莲']);
  assert.equal(p2.unknownExclusion, '榴莲');   // 兼容旧字段

  assert.deepEqual(MealQuery.parse('不要香菜和葱').excluded, ['香菜', '葱']);
  assert.deepEqual(MealQuery.parse('不要榴莲、芒果').unknownExclusions, ['榴莲', '芒果']);
});

test('忌口拆分：包含清单食材的词（葱花）按该食材处理，不会被拒绝', () => {
  const p = MealQuery.parse('别放葱花');
  assert.deepEqual(p.excluded, ['葱']);
  assert.equal(p.unknownExclusions, undefined);
});

test('withPreferences 返回新对象，不修改传入的解析结果', () => {
  const parsed = MealQuery.parse('清淡 预算30');
  const merged = MealQuery.withPreferences(parsed, { tastes: ['下饭'], budget: '20' });
  assert.notEqual(merged, parsed);
  assert.deepEqual(parsed.tastes, ['清淡']);
  assert.equal(parsed.budget, 30);
  assert.equal(merged.budget, 20);
});

test('打分规则的数值集中在 RULES，策略按它计算', () => {
  const { RULES, strategies } = MealQuery;
  assert.equal(strategies.low_fat(dish({ fat: 0 })), RULES.FAT_CAP * RULES.FAT_WEIGHT);
  assert.equal(strategies.high_protein(dish({ protein: 10 })), 10 * RULES.PROTEIN_WEIGHT);
  const atGap = { remaining: { protein: RULES.PROTEIN_GAP_MIN } };
  assert.equal(strategies.nutrition_gap(dish({ protein: RULES.HIGH_PROTEIN_DISH }), atGap), 1);
  assert.equal(strategies.nutrition_gap(dish({ protein: RULES.HIGH_PROTEIN_DISH - 1 }), atGap), 0);
});

test('营养缺口：提供每日目标时，本餐热量上限为“剩余热量”与“目标的 1/3”中较小者', () => {
  const g = MealQuery.strategies.nutrition_gap;
  const fresh = { goal: 2100, remaining: { kcal: 2100, protein: 0 } };   // 当天还没进食，本餐上限 700
  assert.equal(g(dish({ kcal: 700 }), fresh), 1);
  assert.equal(g(dish({ kcal: 701 }), fresh), -1);
  const late = { goal: 2100, remaining: { kcal: 300, protein: 0 } };    // 剩余更少时以剩余为准
  assert.equal(g(dish({ kcal: 301 }), late), -1);
  const unknown = { goal: 2100, remaining: { kcal: null, protein: null } }; // 剩余未知时按每餐建议判断
  assert.equal(g(dish({ kcal: 701 }), unknown), -1);
  assert.equal(g(dish({ kcal: 701 }), { remaining: { kcal: 2100 } }), 1);  // 未提供目标时沿用原规则
});

test('营养缺口同分时按蛋白质密度排序，并给出本餐建议的理由', () => {
  const ctx = { goal: 2100, remaining: { kcal: 2100, protein: 60 } };
  const list = MealQuery.rank([
    dish({ id: 1, name: '叉烧饭', kcal: 720, protein: 30 }),
    dish({ id: 2, name: '鸡胸沙拉', kcal: 390, protein: 32 }),
    dish({ id: 3, name: '小炒肉', kcal: 420, protein: 28 })
  ], ['nutrition_gap'], ctx);
  assert.deepEqual(list.map((d) => d.name), ['鸡胸沙拉', '小炒肉', '叉烧饭']);
  assert.match(list[0].reason, /热量在本餐建议范围内；可补蛋白质/);
  assert.match(list[2].reason, /热量超出本餐建议/);
});

/* ---------- 偏好学习（tasteProfile + preference 策略） ---------- */
const menu = [
  dish({ id: 1, name: '小炒肉', tastes: ['微辣', '下饭'] }),
  dish({ id: 2, name: '牛腩粉', tastes: ['清淡', '汤水'] }),
  dish({ id: 3, name: '鸡胸沙拉', tastes: ['清淡', '少油'] }),
  dish({ id: 4, name: '麻婆豆腐', tastes: ['中辣', '下饭'] })
];

test('tasteProfile：点赞 +2、收藏 +1、不感兴趣 -2、近 14 天饮食记录每次 +1', () => {
  const records = { favorites: [3], feedback: { 2: { mark: 'like', text: '' }, 1: { mark: 'not-interested', text: '' }, 4: { mark: '', text: '好吃' } } };
  const logs = [
    { day: '2026-12-14', dishId: 2 },   // 今天
    { day: '2026-12-01', dishId: 3 },   // 第 14 天（含今天），仍统计
    { day: '2026-11-30', dishId: 1 },   // 第 15 天，不统计
    { day: '2026-12-14', dishId: 99 },  // 已删除的菜，不统计
    { day: '2026-12-14' }               // 手动记录，没有菜品 ID
  ];
  const p = MealQuery.tasteProfile(menu, records, logs, '2026-12-14');
  // 清淡 = 点赞 2 + 收藏 1 + 记录 1 + 记录 1；汤水 = 点赞 2 + 记录 1；少油 = 收藏 1 + 记录 1；下饭、微辣 = 不感兴趣 -2
  assert.deepEqual(p.tastes, { 清淡: 5, 汤水: 3, 少油: 2, 微辣: -2, 下饭: -2 });
  assert.deepEqual(p.disliked, [1]);
  assert.deepEqual(MealQuery.tasteProfile(menu, { favorites: [], feedback: {} }), { tastes: {}, disliked: [] }); // 冷启动
  assert.deepEqual(MealQuery.tasteProfile(menu, null, [{ day: '2020-01-01', dishId: 2 }]).tastes, { 清淡: 1, 汤水: 1 }); // 不传日期时统计全部记录
  // 正负相抵为 0 的口味不保留
  assert.deepEqual(MealQuery.tasteProfile(menu, { favorites: [], feedback: { 1: { mark: 'like' }, 4: { mark: 'not-interested' } } }).tastes, { 微辣: 2, 中辣: -2 });
});

test('preference 策略：冷启动为 0，分数在 ±0.9 之间，不感兴趣再扣 1 分', () => {
  const s = MealQuery.strategies.preference;
  const { RULES } = MealQuery;
  assert.equal(s(menu[1], {}), 0);
  assert.equal(s(menu[1], { profile: { tastes: {}, disliked: [] } }), 0);
  const profile = { tastes: { 清淡: 4 }, disliked: [] };
  assert.equal(s(menu[1], { profile }), 4 / (4 + RULES.PREFERENCE_SOFTNESS) * RULES.PREFERENCE_MAX); // 0.45
  const strong = { tastes: { 清淡: 1000, 汤水: 1000 }, disliked: [] };
  assert.ok(s(menu[1], { profile: strong }) < RULES.PREFERENCE_MAX);
  assert.ok(s(menu[1], { profile: { tastes: { 清淡: -1000 }, disliked: [] } }) > -RULES.PREFERENCE_MAX);
  assert.equal(s(menu[0], { profile: { tastes: {}, disliked: [1] } }), -RULES.NOT_INTERESTED_PENALTY);
});

test('偏好学习不会压过当前明确选择的口味，不感兴趣的菜排到最后', () => {
  const records = { favorites: [], feedback: { 2: { mark: 'like', text: '' }, 3: { mark: 'like', text: '' }, 1: { mark: 'not-interested', text: '' } } };
  const profile = MealQuery.tasteProfile(menu, records);
  // 没有选择口味时，按近期偏好：清淡的 2、3 在前，不感兴趣的 1 最后
  let list = MealQuery.rank(menu, ['taste', 'preference'], { tastes: [], profile });
  assert.deepEqual(list.map((d) => d.id), [2, 3, 4, 1]);
  assert.match(list[0].reason, /符合近期偏好：清淡、汤水/);
  assert.match(list[3].reason, /已标记不感兴趣，排序靠后$/);
  // 当前选择「下饭」时，命中口味的 4 排第一，偏好再强也不超过一个口味命中
  list = MealQuery.rank(menu, ['taste', 'preference'], { tastes: ['下饭'], profile });
  assert.equal(list[0].id, 4);
  assert.doesNotMatch(list[0].reason, /近期偏好/); // 下饭的权重为负，不显示偏好理由
});
