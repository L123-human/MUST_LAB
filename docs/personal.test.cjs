const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('./personal.js');
// 20/21 项边界测试数据。
const dishes = Array.from({ length: 21 }, (_, i) => ({ id: i + 1 }));
function change(s, a, id, v) { return P.change(s, a, id, v, dishes); }

test('favorites are distinct, capped at 20; removal frees a slot without deleting feedback', () => {
  let s = P.empty();
  for (let id = 1; id <= 20; id++) s = change(s, 'favorite', id).state;
  assert.equal(s.favorites.length, 20);
  assert.match(change(s, 'favorite', 1).error, /重复/);
  assert.match(change(s, 'favorite', 21).error, /20/);
  s = change(s, 'mark', 1, 'like').state;
  s = change(s, 'unfavorite', 1).state;
  assert.equal(s.feedback[1].mark, 'like');
  assert.equal(change(s, 'favorite', 21).state.favorites.length, 20);
});
test('invalid dish and action are rejected without mutation', () => {
  const s = P.empty();
  for (const action of ['favorite', 'unfavorite', 'mark', 'text', 'clear-feedback']) {
    assert.ok(change(s, action, 999, 'like').error);
  }
  assert.ok(change(s, 'invalid', 1).error);
  assert.ok(change(s, 'mark', 1, 'invalid').error);
  assert.deepEqual(s, P.empty());
});
test('latest mark is exclusive; mark undo preserves text; clear feedback preserves favorite', () => {
  let s = change(P.empty(), 'favorite', 1).state;
  assert.equal(P.tier(s, 1), 0);
  s = change(s, 'text', 1, 'good').state;
  s = change(s, 'mark', 1, 'like').state;
  assert.equal(P.tier(s, 1), 1);
  s = change(s, 'mark', 1, 'not-interested').state;
  assert.equal(P.tier(s, 1), -1);
  s = change(s, 'mark', 1, '').state;
  assert.deepEqual(s.feedback[1], { mark: '', text: 'good' });
  s = change(s, 'clear-feedback', 1).state;
  assert.deepEqual(s.feedback, {});
  assert.deepEqual(s.favorites, [1]);
});
test('200 Unicode characters accepted, 201 rejected; blank text removes text only', () => {
  for (const char of ['a', '中', '😀']) {
    const s = change(P.empty(), 'text', 1, char.repeat(200)).state;
    assert.equal(P.textLength(s.feedback[1].text), 200);
    assert.ok(change(s, 'text', 1, char.repeat(201)).error);
    assert.equal(P.textLength(s.feedback[1].text), 200);
  }
  let s = change(P.empty(), 'mark', 1, 'like').state;
  s = change(s, 'text', 1, '   ').state;
  assert.deepEqual(s.feedback[1], { mark: 'like', text: '' });
});
test('stored data validation rejects malformed shapes and limits', () => {
  assert.ok(P.valid(P.empty()));
  for (const s of [null, {}, { favorites: [1, 1], feedback: {} }, { favorites: [], feedback: [] },
    { favorites: [], feedback: { 1: { mark: 'both', text: '' } } },
    { favorites: [], feedback: { 1: { mark: '', text: 'x'.repeat(201) } } }]) assert.ok(!P.valid(s));
});

async function app() {
  const stored = new Map();
  const session = new Map();
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { querySelectorAll: () => [], textContent: '', innerHTML: '', style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {} });
    return elements.get(id);
  };
  const context = vm.createContext({ mealLoading: { start() {}, finish() {} }, console, setTimeout: () => 0, clearTimeout() {},
    location: { hash: '' }, window: { addEventListener() {} }, crypto: globalThis.crypto, TextEncoder,
    document: { querySelector: element, querySelectorAll: () => [], documentElement: { dataset: {} }, body: { addEventListener() {} } },
    localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: (k) => stored.delete(k) },
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: (k) => session.delete(k) }
  });
  for (const file of ['menu.js', 'account.js', 'personal.js', 'personal-api.js', 'meal-query.js', 'recommendation.js', 'single-meal.js', 'main.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context);
  context.fixtureMenu = await vm.runInContext('MenuApi.read()', context);
  vm.runInContext('MenuApi.read = async () => JSON.parse(JSON.stringify(fixtureMenu))', context);
  await vm.runInContext('route()', context);
  return { run: (s) => vm.runInContext(s, context), act: (s) => vm.runInContext('(async () => {' + s + '})()', context), stored, element };
}
test('guest cannot read/write demo records or affect recommendations', async () => {
  const a = await app();
  assert.equal(await a.run('changePersonal("favorite", 1)'), false);
  assert.equal(a.stored.size, 0);
  a.stored.set('canteen_personal_demo_v1', JSON.stringify({ favorites: [1], feedback: { 13: { mark: 'like', text: '' } } }));
  await a.act('await readPersonal()');
  assert.equal(a.run('personal.favorites.length'), 0);
  assert.equal(a.run('PersonalRecords.tier(personal, 13)'), 0);
});
test('ranking: taste count > feedback > ID, cap 5, full menu uncapped', async () => {
  const a = await app();
  await a.act('fixtureMenu.dishes.forEach(d => { d.available = true; d.verified = true; }); await route()');
  await a.act('prefs = { tastes: [], budget: "", excluded: [] }; await setDemo(true)');
  assert.equal(a.run('visibleDishes().length'), 5);
  assert.equal(a.run('visibleDishes(Infinity).length'), 13);
  assert.equal(a.run('visibleDishes()[0].id'), 1);
  await a.act('await changePersonal("mark", 13, "like"); await changePersonal("mark", 1, "not-interested")');
  assert.equal(a.run('visibleDishes()[0].id'), 13);
  assert.equal(a.run('visibleDishes(Infinity).at(-1).id'), 1);
  const home = a.run('homeRecommendationHtml()');
  // 首页启用偏好学习：点赞 13（清淡、汤水、高蛋白）后，具备这些口味的 5、8、10 上升；不感兴趣的 1 及同口味的 2 下降。
  assert.deepEqual(Array.from(home.matchAll(/href="#dish\/(\d+)"/g), match => Number(match[1])), [13, 5, 8, 10, 3]);
  assert.match(home, /class="reason">符合近期偏好：清淡、汤水 · 你已点赞，同分时优先</); // 卡片不显示“符合当前筛选条件”前缀
  a.run('prefs.tastes = ["下饭"]');
  assert.equal(a.run('visibleDishes()[0].id'), 2); // 口味匹配优先于点赞。
  assert.match(a.run('homeRecommendationHtml()'), /class="reason">口味相符：下饭/);
  a.run('renderMenu()');
  assert.doesNotMatch(a.element('#view').innerHTML, /class="reason"/);
  await a.act('prefs.tastes = []; await changePersonal("clear-feedback", 13); await changePersonal("clear-feedback", 1)');
  assert.equal(a.run('visibleDishes()[0].id'), 1);
  assert.doesNotMatch(a.run('homeRecommendationHtml()'), /你已点赞|你标记了不感兴趣/);
});
test('liked dishes cannot bypass budget, ingredient exclusion, keyword or taste filters', async () => {
  const a = await app();
  await a.act('fixtureMenu.dishes.forEach(d => { d.available = true; d.verified = true; }); await route()');
  await a.act('await setDemo(true); await changePersonal("mark", 13, "like"); prefs.budget = "10"');
  assert.equal(a.run('visibleDishes().some(d => d.id === 13)'), false);
  a.run('prefs.budget = ""; prefs.excluded = ["牛肉"]');
  assert.equal(a.run('visibleDishes().some(d => d.id === 13)'), false);
  a.run('prefs.excluded = []; ui.kw = "豆腐"');
  assert.equal(a.run('visibleDishes()[0].id'), 2);
  a.run('ui.kw = ""; ui.taste = "素食"');
  assert.equal(a.run('visibleDishes().some(d => d.id === 13)'), false);
  a.run('prefs.budget = "1"');
  assert.equal(a.run('visibleDishes().length'), 0);
  assert.equal(a.run('prefs.budget'), '1');
});
test('favorites, text and diet logs do not change ranking; log/calorie behavior retained', async () => {
  const a = await app();
  await a.act('fixtureMenu.dishes.forEach(d => { d.available = true; d.verified = true; }); await route()');
  const before = a.run('visibleDishes(Infinity).map(d => d.id).join()');
  await a.act('await setDemo(true); await changePersonal("favorite", 13); await changePersonal("text", 13, "best"); addDishLog(dishById(13), 1.5)');
  assert.equal(a.run('visibleDishes(Infinity).map(d => d.id).join()'), before);
  assert.equal(a.run('todayLogs()[0].kcal'), 735);
  assert.equal(a.run('todayLogs()[0].protein'), 42);
  assert.equal(a.run('weekSeries().at(-1).kcal'), 735);
});
test('failed persistence retains memory and stored data; corrupt data is not overwritten', async () => {
  const a = await app();
  await a.act('await setDemo(true); await changePersonal("favorite", 1)');
  const saved = a.stored.get('canteen_personal_demo_v1');
  a.run('localStorage.setItem = () => { throw new Error("quota"); }');
  assert.equal(await a.run('changePersonal("favorite", 2)'), false);
  assert.equal(a.run('personal.favorites.join()'), '1');
  assert.equal(a.stored.get('canteen_personal_demo_v1'), saved);
  a.stored.set('canteen_personal_demo_v1', '{broken');
  assert.equal(await a.run('changePersonal("favorite", 3)'), false);
  assert.equal(a.stored.get('canteen_personal_demo_v1'), '{broken');
  assert.match(a.element('#toast').textContent, /无法读取/);
});
test('new saved actions retain other tabs records and text is escaped in both views', async () => {
  const a = await app();
  await a.act('await setDemo(true); await changePersonal("favorite", 1)');
  a.stored.set('canteen_personal_demo_v1', JSON.stringify({ favorites: [1, 2], feedback: {} }));
  await a.act('await changePersonal("favorite", 3); await changePersonal("text", 1, "<img src=x onerror=alert(1)>")');
  assert.equal(a.run('personal.favorites.join()'), '1,2,3');
  const panel = a.run('personalPanel(dishById(1))');
  assert.ok(panel.includes('&lt;img'));
  a.run('renderFavorites()');
  assert.ok(a.element('#view').innerHTML.includes('&lt;img'));
});

test('missing menu status is visible but excluded; status updates override likes', async () => {
  const a = await app();
  await a.act('fixtureMenu.dishes.forEach(d => { delete d.available; delete d.verified; }); await route()');
  assert.equal(a.run('visibleDishes().length'), 0);
  assert.equal(a.run('visibleDishes(Infinity).length'), 13);
  await a.act('await setDemo(true); await changePersonal("favorite", 1); await changePersonal("mark", 1, "like"); renderFavorites()');
  assert.match(a.element('#view').innerHTML, /可售状态待确认.*食材待核验/);
  await a.act('fixtureMenu.dishes[0].available = true; await route()');
  assert.equal(a.run('visibleDishes().length'), 0);
  await a.act('fixtureMenu.dishes[0].verified = true; await route()');
  assert.equal(a.run('visibleDishes()[0].id'), 1);
  await a.act('fixtureMenu.dishes[0].available = false; await route(); renderFavorites()');
  assert.equal(a.run('visibleDishes().length'), 0);
  assert.match(a.element('#view').innerHTML, /暂不可售/);
  await a.act('fixtureMenu.dishes[0].available = true; fixtureMenu.dishes[0].verified = false; await route()');
  assert.equal(a.run('visibleDishes().length'), 0);
});

test('shared recommendation rejects unavailable, unverified, excluded and unknown prices before ranking', async () => {
  const a = await app();
  await a.act(`fixtureMenu.dishes.forEach(d => { d.available = true; d.verified = true; });
    fixtureMenu.dishes[0].available = false; fixtureMenu.dishes[1].verified = false;
    fixtureMenu.dishes[2].price = null; fixtureMenu.dishes[3].price = undefined;
    fixtureMenu.dishes[4].price = NaN; fixtureMenu.dishes[5].price = "19";
    prefs = { tastes: [], excluded: ["牛肉"], budget: "20" };
    await setDemo(true); for (const d of DISHES) await changePersonal("mark", d.id, "like");`);
  assert.equal(a.run('visibleDishes().map(d => d.id).join()'), '8,9');
  a.run('prefs.budget = "invalid"');
  assert.equal(a.run('visibleDishes().length'), 0);
  a.run('prefs.budget = "-1"');
  assert.equal(a.run('visibleDishes().length'), 0);
});

test('single meal requires verified ingredients even without exclusions', async () => {
  const a = await app();
  assert.equal(a.run(`recommendMealPlan([{ ...dishById(5), ingredients: [] }, dishById(11)], "素食").ok`), false);
  assert.equal(a.run(`recommendMealPlan(DISHES.filter(d => [9, 11].includes(d.id)), "预算25，素食").dishes.map(d => d.id).join()`), '9');
});

test('selected taste priority and feedback removal use the shared recommendation result', async () => {
  const a = await app();
  await a.act(`fixtureMenu.dishes.forEach(d => { d.available = true; d.verified = true; });
    await setDemo(true); prefs.tastes = ["下饭"]; ui.selectedTastes = ["清淡"];
    await changePersonal("mark", 1, "like"); await changePersonal("mark", 13, "like");`);
  assert.equal(a.run('visibleDishes()[0].id'), 13);
  await a.run('changePersonal("clear-feedback", 13)');
  assert.equal(a.run('visibleDishes()[0].id'), 3);
  assert.equal(a.run('visibleDishes().map(d => d.id).join()'), a.run('getRecommendation(DISHES, { preferredTastes: ["清淡"] }, personal).list.map(d => d.id).join()'));
  assert.equal(a.run('visibleDishes()[0].score'), 1);
});

test('getRecommendation accepts strategies and returns parts for each selected strategy', async () => {
  const a = await app();
  const result = a.run(`getRecommendation(DISHES.filter(d => d.available && d.verified), { preferredTastes: ["清淡"] }, personal, { strategies: ["taste", "high_protein"] })`);
  assert.ok(result.list.length > 0);
  for (const dish of result.list) {
    assert.ok(Object.prototype.hasOwnProperty.call(dish.parts, 'taste'));
    assert.ok(Object.prototype.hasOwnProperty.call(dish.parts, 'high_protein'));
    assert.equal(Object.keys(dish.parts).join(), 'taste,high_protein');
    assert.equal(dish.score, dish.parts.taste + dish.parts.high_protein);
  }
});

test('removed dishes keep all records and reject every write even if the page still shows the dish', async () => {
  const a = await app();
  await a.act('await setDemo(true); await changePersonal("favorite", 1); await changePersonal("mark", 1, "like"); await changePersonal("text", 1, "keep")');
  const saved = a.stored.get('canteen_personal_demo_v1');
  a.run('const [removed] = fixtureMenu.dishes.splice(0, 1)');
  assert.ok(a.run('dishById(1)'));
  for (const [action, value] of [['favorite'], ['unfavorite'], ['mark', ''], ['mark', 'not-interested'], ['text', 'new'], ['clear-feedback']]) {
    await assert.rejects(a.run(`PersonalApi.change(${JSON.stringify(action)}, 1, ${JSON.stringify(value)})`), /找不到/);
    assert.equal(a.stored.get('canteen_personal_demo_v1'), saved);
  }
  await a.act('location.hash = "#favorites"; await route()');
  const html = a.element('#view').innerHTML;
  assert.match(html, /菜品 #1 已不在菜单中/);
  assert.match(html, /保留原记录.*无法修改/);
  assert.match(html, /keep/);
  assert.doesNotMatch(html, /data-personal="(?:unfavorite|clear-feedback)"/);
  await a.act('fixtureMenu.dishes.push({ ...removed, available: false }); await route()');
  assert.match(a.element('#view').innerHTML, /暂不可售/);
  assert.equal(await a.run('changePersonal("unfavorite", 1)'), true);
  assert.equal(a.run('personal.favorites.length'), 0);
  assert.equal(a.run('personal.feedback[1].text'), 'keep');
  assert.equal(await a.run('changePersonal("clear-feedback", 1)'), true);
  assert.equal(a.run('Object.keys(personal.feedback).length'), 0);
});

test('mock API requires demo opt-in and validates direct writes without changing rejected records', async () => {
  const a = await app();
  await assert.rejects(a.run('PersonalApi.read()'), /开启本地演示/);
  await assert.rejects(a.run('PersonalApi.change("favorite", 1)'), /开启本地演示/);
  await a.run('setDemo(true)');
  const full = JSON.stringify({ favorites: Array.from({ length: 20 }, (_, i) => 101 + i), feedback: {} });
  a.stored.set('canteen_personal_demo_v1', full);
  await assert.rejects(a.run('PersonalApi.change("favorite", 1)'), /最多收藏 20/);
  await assert.rejects(a.run('PersonalApi.change("text", 1, "字".repeat(201))'), /最多 200/);
  await assert.rejects(a.run('PersonalApi.change("mark", 999, "like")'), /找不到/);
  assert.equal(a.stored.get('canteen_personal_demo_v1'), full);
  a.stored.set('canteen_personal_demo_v1', JSON.stringify({ favorites: [1], feedback: {} }));
  const saved = await a.run('PersonalApi.change("favorite", 2)');
  saved.favorites.length = 0;
  assert.equal((await a.run('PersonalApi.read()')).favorites.length, 2);
  await a.run('setDemo(false)');
  await assert.rejects(a.run('PersonalApi.read()'), /开启本地演示/);
});

test('two pending saves at 19 favorites add only one dish and preserve feedback', async () => {
  const a = await app();
  await a.run('setDemo(true)');
  const favorites = Array.from({ length: 19 }, (_, i) => i + 1);
  const feedback = { 1: { mark: 'like', text: 'keep' } };
  a.stored.set('canteen_personal_demo_v1', JSON.stringify({ favorites, feedback }));
  a.run(`
    for (let id = 14; id <= 21; id++) fixtureMenu.dishes.push({ ...fixtureMenu.dishes[0], id });
    const reads = [];
    MenuApi.read = () => new Promise(resolve => reads.push(resolve));
  `);
  const requests = Promise.allSettled([
    a.run('PersonalApi.change("favorite", 20)'),
    a.run('PersonalApi.change("favorite", 21)')
  ]);
  a.run('reads[1](fixtureMenu); reads[0](fixtureMenu)');
  const [older, newer] = await requests;
  assert.equal(newer.status, 'fulfilled');
  assert.equal(older.status, 'rejected');
  assert.match(older.reason.message, /最多收藏 20/);
  assert.deepEqual(JSON.parse(a.stored.get('canteen_personal_demo_v1')), { favorites: [...favorites, 21], feedback });
});

test('late reads cannot overwrite newer records or restore data after demo exit', async () => {
  const a = await app();
  await a.run('setDemo(true)');
  a.run('const reads = []; PersonalApi.read = () => new Promise(resolve => reads.push(resolve))');
  const older = a.run('readPersonal()');
  const newer = a.run('readPersonal()');
  a.run('reads[1]({ favorites: [2], feedback: {} })');
  assert.equal(await newer, true);
  a.run('reads[0]({ favorites: [1], feedback: {} })');
  assert.equal(await older, false);
  assert.equal(a.run('personal.favorites.join()'), '2');
  const pending = a.run('readPersonal()');
  await a.run('setDemo(false)');
  a.run('reads[2]({ favorites: [3], feedback: {} })');
  assert.equal(await pending, false);
  assert.equal(a.run('personal.favorites.length'), 0);
});

test('pending saves reject duplicate clicks, recover from failure and ignore an exited session', async () => {
  const a = await app();
  await a.run('setDemo(true)');
  a.run('let resolveSave, rejectSave; PersonalApi.change = () => new Promise((resolve, reject) => { resolveSave = resolve; rejectSave = reject; })');
  const failed = a.run('changePersonal("favorite", 1)');
  assert.equal(await a.run('changePersonal("favorite", 2)'), false);
  a.run('rejectSave(new Error("mock 保存失败"))');
  assert.equal(await failed, false);
  assert.equal(a.run('personal.favorites.length'), 0);
  assert.equal(a.stored.size, 0);
  assert.equal(a.run('personalSaving'), false);
  assert.match(a.element('#toast').textContent, /mock 保存失败/);
  const pending = a.run('changePersonal("favorite", 1)');
  await a.run('setDemo(false)');
  await a.run('setDemo(true)');
  a.run('resolveSave({ favorites: [1], feedback: {} })');
  assert.equal(await pending, false);
  assert.equal(a.run('personal.favorites.length'), 0);
  assert.equal(a.run('personalSaving'), false);
});

test('logging out and back into the same account discards a pending write and permits a new one', async () => {
  const a = await app();
  await a.run('Account.register("student", "test1234")');
  a.run(`
    const read = MenuApi.read;
    let finishRead;
    MenuApi.read = () => {
      MenuApi.read = read;
      return new Promise(resolve => { finishRead = () => resolve(fixtureMenu); });
    };
  `);
  const pending = a.run('changePersonal("favorite", 1)');
  assert.equal(await a.run('changePersonal("favorite", 1)'), false);
  await a.act('Account.logout(); await Account.login("student", "test1234"); finishRead()');
  assert.equal(await pending, false);
  const key = a.run('PersonalApi.storageKey');
  assert.equal(a.stored.get(key), undefined);
  assert.equal(await a.run('changePersonal("favorite", 1)'), true);
  assert.deepEqual(JSON.parse(a.stored.get(key)).favorites, [1]);
});

test('menu mock returns independent samples with explicit demo availability and verification', async () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'menu.js'), 'utf8'), context);
  const first = await vm.runInContext('MenuApi.read()', context);
  assert.equal(first.mock, true);
  assert.equal(first.dishes.length, 13);
  assert.equal(first.dishes.find(d => d.id === 12).available, false);
  assert.equal(first.dishes.find(d => d.id === 11).verified, false);
  first.dishes[0].price = 99;
  first.stalls[0].name = 'changed';
  const next = await vm.runInContext('MenuApi.read()', context);
  assert.equal(next.dishes[0].price, 18);
  assert.equal(next.stalls[0].name, '川湘小炒');
  context.localStorage = { getItem: key => key === 'canteen_dishes' ? '[]' : null };
  assert.equal((await vm.runInContext('MenuApi.read()', context)).dishes.length, 0);
});

test('menu refresh updates favorite prices and ranking; writes check current menu IDs', async () => {
  const a = await app();
  await a.act('await setDemo(true); await changePersonal("favorite", 13); await changePersonal("mark", 13, "like"); prefs.budget = "20"');
  assert.equal(a.run('visibleDishes()[0].id'), 13);
  await a.act('fixtureMenu.dishes[12].price = 30; await route(); renderFavorites()');
  assert.match(a.element('#view').innerHTML, /MOP 30\.00/);
  assert.match(a.element('#view').innerHTML, /演示菜单/);
  assert.equal(a.run('visibleDishes().some(d => d.id === 13)'), false);
  assert.equal(a.run('personal.feedback[13].mark'), 'like');
  a.run('fixtureMenu.dishes.splice(1, 1)');
  assert.ok(a.run('dishById(2)'));
  assert.equal(await a.run('changePersonal("favorite", 2)'), false);
});

test('menu read failure keeps personal records and supports retry without false deletions', async () => {
  const a = await app();
  await a.act('await setDemo(true); await changePersonal("favorite", 13); await changePersonal("text", 13, "keep"); location.hash = "#favorites"');
  const saved = a.stored.get('canteen_personal_demo_v1');
  a.run('MenuApi.read = async () => { throw new Error("offline"); }');
  for (const action of ['unfavorite', 'clear-feedback']) {
    await assert.rejects(a.run(`PersonalApi.change("${action}", 13)`), /菜单读取失败.*重试/);
  }
  await a.run('route()');
  assert.match(a.element('#view').innerHTML, /菜单读取失败/);
  assert.doesNotMatch(a.element('#view').innerHTML, /已不在菜单中/);
  assert.equal(await a.run('changePersonal("favorite", 1)'), false);
  assert.equal(a.stored.get('canteen_personal_demo_v1'), saved);
  await a.act('MenuApi.read = async () => JSON.parse(JSON.stringify(fixtureMenu)); await route()');
  assert.match(a.element('#view').innerHTML, /清汤牛腩粉/);
  assert.equal(a.run('personal.favorites.join()'), '13');
  assert.equal(await a.run('changePersonal("unfavorite", 13)'), true);
});

test('late menu responses cannot overwrite a newer refresh', async () => {
  const a = await app();
  a.run('const menuReads = []; MenuApi.read = () => new Promise(resolve => menuReads.push(resolve))');
  const older = a.run('route()');
  const newer = a.run('route()');
  a.run('menuReads[1]({ ...fixtureMenu, dishes: fixtureMenu.dishes.map(d => ({ ...d, price: 99 })) })');
  await newer;
  assert.equal(a.run('dishById(1).price'), 99);
  a.run('menuReads[0](fixtureMenu)');
  await older;
  assert.equal(a.run('dishById(1).price'), 99);
});

test('pending menu reads do not keep personal records visible or allow writes after exit', async () => {
  const a = await app();
  await a.act('location.hash = "#favorites"; await setDemo(true); await changePersonal("favorite", 13); await route()');
  assert.match(a.element('#view').innerHTML, /personal-record/);
  a.run('const menuReads = []; MenuApi.read = () => new Promise(resolve => menuReads.push(resolve))');
  const write = a.run('PersonalApi.change("favorite", 1)');
  const logout = a.run('setDemo(false)');
  assert.doesNotMatch(a.element('#view').innerHTML, /personal-record/);
  a.run('menuReads[0](fixtureMenu); menuReads[1](fixtureMenu)');
  await assert.rejects(write, /开启本地演示/);
  await logout;
  assert.deepEqual(JSON.parse(a.stored.get('canteen_personal_demo_v1')).favorites, [13]);
  assert.match(a.element('#view').innerHTML, /请登录后使用/);
});

test('home uses only today’s logged intake for health ranking and restores default ranking in warm mode', async () => {
  const a = await app();
  a.run(`goal = 2000;
    logs = [{day: todayKey(), kcal: 1400, protein: 75}, {day: "2000-01-01", kcal: 800, protein: 30}];
    ui.day = "2000-01-01";
    let lastOptions;
    const originalGetRecommendation = getRecommendation;
    getRecommendation = (...args) => { lastOptions = args[3]; return originalGetRecommendation(...args); };
    applyTheme("warm"); renderHome();`);
  // 普通模式只用口味和偏好学习；这些记录没有 dishId，偏好为空
  const warm = { strategies: ['taste', 'preference'], ctx: { profile: { tastes: {}, disliked: [] } } };
  assert.deepEqual(JSON.parse(a.run('JSON.stringify(lastOptions)')), warm);
  a.run('toggleTheme()');
  assert.deepEqual(JSON.parse(a.run('JSON.stringify(lastOptions)')), {
    strategies: ['taste', 'nutrition_gap', 'preference'],
    ctx: { goal: 2000, profile: { tastes: {}, disliked: [] }, remaining: { kcal: 600, protein: 25 } }
  });
  a.run('logs.push({day: todayKey(), kcal: 700, protein: 35}); renderHome()');
  assert.deepEqual(JSON.parse(a.run('JSON.stringify(lastOptions.ctx.remaining)')), { kcal: 0, protein: 0 });
  a.run('toggleTheme()');
  assert.deepEqual(JSON.parse(a.run('JSON.stringify(lastOptions)')), warm);
});

test('new dishes and old custom placeholders stay pending in dietary records', async () => {
  const a = await app();
  await a.act('fixtureMenu.dishes.push({...fixtureMenu.dishes[0],id:20,kcal:400,protein:20,fat:12,carb:40}); await route()');
  assert.equal(a.run('emptyDishDraft(0).kcal'), null);
  assert.equal(a.run('dishById(20).kcal'), null);
  a.run('addDishLog(dishById(20),1); renderStats()');
  assert.match(a.element('#view').innerHTML, /1 条记录营养待补充/);
  assert.equal(a.run('logs.at(-1).kcal'), null);
});

test('AI range and source survive portion scaling and later menu edits', async () => {
  const a = await app();
  a.run('addDishLog({...DISHES[0],nutritionSource:"ai",kcal:300,kcalRange:[200,400]},0.5); renderStats()');
  assert.equal(a.run('logs.at(-1).kcal'), 150);
  assert.match(a.element('#view').innerHTML, /AI 估算 100–200 kcal/);
});

test('whole-pot rows preserve optional grams and calculate per-serving values', async () => {
  const a = await app();
  const calc = rows => a.run('perServingRecipe('+JSON.stringify(rows)+',5)');
  const beef = {name:'牛肉', grams:'500'};
  const result = calc([beef,{name:'番茄',grams:'300'},{name:'食用油',grams:'20'}]);
  assert.equal(result.values.kcal,222.2);
  assert.equal(result.weights['牛肉'],500);
  for (const row of [{name:'番茄',grams:''},{name:'自制酱',grams:'10'}]) {
    const partial = calc([beef,row]);
    assert.equal(partial.values.kcal,null);
    assert.equal(partial.weights['牛肉'],500);
  }
  assert.throws(()=>calc([beef,beef]),/出现两次/);
  assert.throws(()=>calc([{name:'',grams:'20'}]),/名称/);
});

test('ingredient list splits Chinese separators and newlines and collapses duplicate names', async () => {
  const a = await app();
  a.run('globalThis.text = "牛肉； 西红柿，鸡蛋、牛肉"');
  assert.equal(a.run('ingredientNames(text + String.fromCharCode(10) + "盐;").join("/")'), "牛肉/西红柿/鸡蛋/盐");
});
