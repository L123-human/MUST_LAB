// 需启动本地服务器。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const base = process.env.BASE_URL || 'http://127.0.0.1:8765/docs';
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // 不依赖外部字体服务。
    await context.route('https://fonts.**/*', route => route.abort());
    const visit = async hash => { await page.goto(base + '/#' + hash, { waitUntil: 'domcontentloaded' }); await page.locator('#view').waitFor(); };
    await visit('menu');
    await page.locator('[data-open-onboarding]').click();
    await page.locator('.welcome-dialog[open]').waitFor();
    await page.locator('[data-welcome-skip]').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('canteen_prefs')), null);
    assert.equal(await page.locator('.dish').count(), 13);
    const second = await context.newPage();
    second.on('pageerror', e => errors.push(e.message));
    await second.goto(base + '/#ai', { waitUntil: 'domcontentloaded' });
    await visit('favorites');
    await page.getByRole('heading', { name: '请登录后使用' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('canteen_personal_demo_v1')), null);

    // 另一标签页保持在试用详情页，切换账号时不能带入上个账号的反馈。
    const detail = await context.newPage();
    detail.on('pageerror', e => errors.push(e.message));
    await detail.goto(base + '/#favorites', { waitUntil: 'domcontentloaded' });
    await detail.locator('#startPersonalDemo').click();
    await detail.goto(base + '/#dish/1', { waitUntil: 'domcontentloaded' });
    const feedback = detail.locator('#feedbackText');
    await visit('account');
    for (const action of ['注册新账号', '登录']) {
      for (const [name, id, dish] of [['student_a', 1, '农家小炒肉'], ['student_b', 2, '麻婆豆腐']]) {
        await page.locator('#accName').fill(name);
        await page.locator('#accPassword').fill('test1234');
        await page.getByRole('button', { name: action, exact: true }).click();
        await page.waitForURL('**/#home');
        // 切换账号后检查本页配餐、菜单搜索和另一页的 AI 录入。
        await second.getByRole('heading', { name, exact: true }).waitFor();
        assert.equal(await page.locator('#mealQuery').inputValue(), '');
        assert.equal(await page.locator('.meal-result, .meal-empty').count(), 0);
        assert.equal(await second.locator('#aiText').inputValue(), '');
        assert.equal(await second.locator('.ai-hit').count(), 0);
        if (name === 'student_a') {
          const hasMatch = action === '注册新账号';
          await page.locator('#mealQuery').fill(hasMatch ? '预算20，不要香菜' : '预算1');
          await page.locator('#single-form button').click();
          await page.locator(hasMatch ? '.meal-result' : '.meal-empty').waitFor();
          await second.locator('#aiText').fill('午餐 白切鸡饭');
          await second.locator('#parseAi').click();
          await second.locator('.ai-hit').waitFor();
        }
        await visit('menu');
        assert.equal(await page.locator('#kw').inputValue(), '');
        if (name === 'student_a') {
          await page.locator('#kw').fill('白切鸡');
          await page.locator('#doSearch').click();
        }
        await visit('favorites');
        if (action === '注册新账号') {
          await page.getByText('还没有收藏', { exact: true }).waitFor();
          await visit('dish/' + id);
          await page.locator('[data-personal="favorite"]').click();
          await visit('favorites');
        }
        await page.getByText('账号 ' + name + ' ·').waitFor();
        assert.deepEqual(await page.locator('.personal-record strong').allTextContents(), [dish]);
        await detail.getByText('账号 ' + name + ' ·').waitFor();
        assert.equal(await feedback.inputValue(), action === '登录' && name === 'student_a' ? 'A 的反馈' : '');
        if (action === '注册新账号') {
          await feedback.fill(name === 'student_a' ? 'A 的反馈' : 'B 的草稿');
          if (name === 'student_a') await detail.locator('[data-personal="text"]').click();
        }
        await visit('account');
        await page.locator('#logoutBtn').click();
        await detail.getByText('试用模式 ·').waitFor();
        assert.equal(await feedback.inputValue(), '');
      }
    }
    await detail.close();
    await visit('favorites');
    await page.locator('#startPersonalDemo').click();
    await page.getByText('还没有收藏', { exact: true }).waitFor();
    await page.getByText('演示菜单：菜品、价格、供应及核验状态均为模拟。', { exact: true }).waitFor();
    await visit('home');
    assert.equal(await page.locator('.dish').count(), 5);
    await page.locator('#mealQuery').fill('预算-20元');
    await page.locator('#single-form button').click();
    assert.match(await page.locator('.meal-empty').textContent(), /大于 0 .*999/);
    await page.locator('#mealQuery').fill('不要葱 预算20');
    await page.locator('#single-form button').click();
    assert.match(await page.locator('.meal-result').textContent(), /忌口 葱/);

    // 本周排餐：只换午餐，刷新后保留。
    await page.locator('.week-entry').click();
    const generate = page.locator('#wk-generate');
    assert.ok(await generate.isDisabled());
    await page.locator('[data-wk-day]').first().click();
    await page.locator('#wk-input').fill('预算20，高蛋白');
    await generate.click();
    assert.match(await page.locator('.wk-rules').textContent(), /MOP 20.*高蛋白/);
    const slots = page.locator('.wk-slot strong');
    const meals = await slots.allTextContents();
    assert.equal(meals.length, 3);
    await page.locator('#wk-input').fill('预算abc');
    await generate.click();
    assert.match(await page.locator('#toast').textContent(), /大于 0 .*999/);
    assert.deepEqual(await slots.allTextContents(), meals);
    const candidates = await page.locator('.wk-pool span').allTextContents();
    for (const meal of meals) assert.ok(candidates.some(d => d.startsWith(meal + ' ')), meal);
    await page.locator('[data-slot$="/lunch"]').click();
    const choice = page.locator('[data-choice] strong').filter({ hasNotText: meals[1] }).first();
    const updated = [meals[0], await choice.textContent(), meals[2]];
    await choice.click();
    assert.deepEqual(await slots.allTextContents(), updated);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.deepEqual(await slots.allTextContents(), updated);

    await visit('dish/13');
    await page.evaluate(() => {
      const change = PersonalApi.change;
      PersonalApi.change = async () => { PersonalApi.change = change; throw new Error('mock 保存失败'); };
    });
    await page.getByRole('button', { name: '收藏这道菜', exact: true }).click();
    assert.match(await page.locator('#toast').textContent(), /mock 保存失败/);
    assert.equal(await page.evaluate(() => localStorage.getItem('canteen_personal_demo_v1')), null);
    await page.getByRole('button', { name: '收藏这道菜', exact: true }).click();
    await page.locator('#feedbackText').fill('这是一份尚未保存的反馈');
    await page.getByRole('button', { name: '点赞', exact: true }).click();
    assert.equal(await page.locator('#feedbackText').inputValue(), '这是一份尚未保存的反馈');
    await page.evaluate(() => {
      const read = PersonalApi.read;
      PersonalApi.read = () => {
        PersonalApi.read = read;
        return new Promise(resolve => { window.finishDelayedRead = async () => resolve(await read()); });
      };
      route();
    });
    await page.getByRole('button', { name: '点赞', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '点赞', exact: true }).getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem(PersonalApi.storageKey)).feedback[13]?.mark || ''), '');
    await page.evaluate(() => window.finishDelayedRead());
    assert.equal(await page.getByRole('button', { name: '点赞', exact: true }).getAttribute('aria-pressed'), 'false');
    await page.getByRole('button', { name: '点赞', exact: true }).click();
    await page.getByRole('button', { name: '不感兴趣', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '点赞', exact: true }).getAttribute('aria-pressed'), 'false');
    assert.equal(await page.getByRole('button', { name: '不感兴趣', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: '不感兴趣', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '不感兴趣', exact: true }).getAttribute('aria-pressed'), 'false');
    const unicodeLimit = '😀'.repeat(200);
    await page.locator('#feedbackText').fill(unicodeLimit);
    await page.getByRole('button', { name: '保存文字反馈', exact: true }).click();
    await page.getByText('文字反馈已保存（不参与排序）', { exact: true }).waitFor();
    await page.locator('#feedbackText').fill('字'.repeat(201));
    await page.getByRole('button', { name: '保存文字反馈', exact: true }).click();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem(PersonalApi.storageKey)).feedback[13].text), unicodeLimit);
    assert.match(await page.locator('#toast').textContent(), /最多 200/);
    assert.equal(await page.locator('#feedbackText').inputValue(), '字'.repeat(201));
    await page.locator('#feedbackText').fill('<img src=x onerror=alert(1)> ' + '😀'.repeat(170));
    await page.getByRole('button', { name: '保存文字反馈', exact: true }).click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('.welcome-dialog[open]').count(), 0);
    assert.ok((await page.locator('#feedbackText').inputValue()).startsWith('<img'));
    assert.equal(await page.locator('.personal-panel img').count(), 0);
    await page.getByRole('button', { name: '点赞', exact: true }).click();
    await visit('favorites');
    assert.equal(await page.locator('.personal-record').count(), 1);
    assert.equal(await page.locator('.feedback-copy img').count(), 0);
    assert.ok((await page.locator('.feedback-copy').textContent()).startsWith('<img'));
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow at ' + width);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/favorites.png', fullPage: true, animations: 'disabled' });
    // 跨标签页同步。
    await second.goto(base + '/#favorites', { waitUntil: 'domcontentloaded' });
    await second.locator('#startPersonalDemo').click();
    await second.getByRole('button', { name: '取消收藏', exact: true }).click();
    await page.getByText('还没有收藏', { exact: true }).waitFor();
    assert.equal(await page.locator('.personal-record').count(), 1); // 反馈保留。
    await page.getByRole('button', { name: '清除全部反馈', exact: true }).click();
    assert.equal(await page.locator('.personal-record').count(), 0);
    await visit('dish/13');
    await page.locator('#plus').click();
    await page.locator('#addLog').click();
    await visit('stats');
    assert.ok((await page.locator('.log-item').textContent()).includes('735 kcal'));
    await page.locator('[data-del]').click();
    assert.equal(await page.locator('.log-item').count(), 0);

    // 在另一标签页停用摊位，学生首页刷新后仍有其他摊位的推荐。
    await visit('home');
    const cards = page.locator('#homeRecommendations .dish');
    const fromStall = cards.filter({ hasText: '川湘小炒' });
    await fromStall.first().waitFor();
    const mealQuery = page.locator('#mealQuery');
    await mealQuery.fill('预算20，微辣');
    await page.locator('#single-form button').click();
    const meal = page.locator('.meal-result');
    await meal.getByText('农家小炒肉', { exact: true }).waitFor();
    await mealQuery.fill('尚未提交的新条件');
    await second.goto(base + '/#settings', { waitUntil: 'domcontentloaded' });
    const pork = second.locator('[data-ex="猪肉"]');
    await pork.click();
    await meal.getByText('红烧牛肉面', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await mealQuery.inputValue(), '尚未提交的新条件');
    await pork.click();
    await meal.getByText('农家小炒肉', { exact: true }).waitFor();
    await second.goto(base + '/#admin', { waitUntil: 'domcontentloaded' });
    await second.locator('[data-role="admin"]').click();
    const availability = second.locator('[data-toggle-avail="1"]');
    await availability.click();
    await meal.getByText('红烧牛肉面', { exact: true }).waitFor({ timeout: 5000 });
    await availability.click();
    await meal.getByText('农家小炒肉', { exact: true }).waitFor();
    await second.getByRole('link', { name: '摊位管理' }).click();
    const toggle = second.locator('.admin-row').filter({ hasText: '川湘小炒' }).locator('[data-stall-active]');
    second.once('dialog', dialog => dialog.accept());
    await toggle.click();
    assert.equal(await toggle.textContent(), '恢复营业');
    await meal.getByText('红烧牛肉面', { exact: true }).waitFor({ timeout: 5000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await cards.first().waitFor();
    assert.equal(await fromStall.count(), 0);
    const stallPreview = await context.newPage();
    await stallPreview.goto(new URL('../recommend/', base + '/').href, { waitUntil: 'domcontentloaded' });
    const recommendations = stallPreview.locator('.item');
    await recommendations.first().waitFor();
    assert.ok((await recommendations.allTextContents()).every(text => !/ID:[123]｜/.test(text)));
    await toggle.click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await fromStall.first().waitFor();
    await stallPreview.reload({ waitUntil: 'domcontentloaded' });
    assert.match(await recommendations.first().textContent(), /ID:1｜/);
    await stallPreview.close();

    await second.getByRole('link', { name: '菜品维护' }).click();
    await second.locator('[data-admin-edit="11"]').click();
    await second.locator('#recipeNames').fill('');
    const verified = second.locator('#fVerified');
    await verified.check();
    await second.locator('#saveDish').click();
    await second.getByText('请先填写食材清单，再标记核验。', { exact: true }).waitFor();
    await verified.uncheck();
    await second.locator('#saveDish').click();
    const verify = second.locator('[data-toggle-verify="11"]');
    await verify.click();
    assert.equal(await verify.textContent(), '核验');
    assert.equal(await second.locator('#toast').textContent(), '请先填写食材清单，再标记核验。');

    await visit('dish/13');
    await page.getByRole('button', { name: '收藏这道菜', exact: true }).click();
    await visit('favorites');
    await page.evaluate(() => {
      const read = MenuApi.read;
      MenuApi.read = () => { MenuApi.read = read; return new Promise(resolve => { window.finishMenuRead = async () => resolve(await read()); }); };
    });
    await page.locator('#stopPersonalDemo').click();
    assert.equal(await page.locator('.personal-record').count(), 0);
    await page.evaluate(() => window.finishMenuRead());
    await page.getByRole('heading', { name: '请登录后使用' }).waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('.personal-record').count(), 0);
    assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('canteen_personal_demo_v1'))).favorites, [13]);
    await page.locator('#startPersonalDemo').click();
    assert.equal(await page.locator('.personal-record').count(), 1);
    const oldTheme = await page.locator('html').getAttribute('data-theme');
    await page.locator('#themeToggle').click();
    assert.notEqual(await page.locator('html').getAttribute('data-theme'), oldTheme);
    await visit('dish/13');
    await page.evaluate(() => window.scrollTo(0, 0));
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/detail.png', fullPage: true, animations: 'disabled' });

    await page.getByRole('button', { name: '点赞', exact: true }).click();
    await page.evaluate(async () => {
      await Account.login('student_a', 'test1234');
      await PersonalApi.change('mark', 13, 'like');
      Account.logout();
    });
    const recommendationPage = await context.newPage();
    recommendationPage.on('pageerror', e => errors.push(e.message));
    const recommendationUrl = new URL('../recommend/', base + '/').href;
    await recommendationPage.goto(recommendationUrl, { waitUntil: 'domcontentloaded' });
    assert.match(await recommendationPage.locator('#feedback-status').textContent(), /游客模式/);
    assert.equal(await recommendationPage.locator('.item').count(), 5);
    assert.match(await recommendationPage.locator('#menu-status').textContent(), /演示菜单/);
    assert.match(await recommendationPage.locator('.item').first().textContent(), /农家小炒肉.*ID:1｜/);
    // 勾选高蛋白后出现分项得分；取消勾选后不再含高蛋白。
    const firstParts = recommendationPage.locator('.item').first().locator('.parts-text');
    assert.match(await firstParts.textContent(), /分项得分：口味 /);
    assert.ok(!(await firstParts.textContent()).includes('高蛋白'));
    await recommendationPage.locator('input[value="high_protein"]').check();
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    await firstParts.filter({ hasText: '高蛋白' }).waitFor();
    assert.match(await firstParts.textContent(), /分项得分：.*口味 .*高蛋白 /);
    await recommendationPage.locator('input[value="high_protein"]').uncheck();
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    await firstParts.filter({ hasNotText: '高蛋白' }).waitFor();
    assert.match(await firstParts.textContent(), /分项得分：口味 /);
    assert.match(await recommendationPage.locator('.item').first().textContent(), /农家小炒肉.*ID:1｜/);
    await page.evaluate(() => Account.login('student_a', 'test1234'));
    await recommendationPage.locator('.item').first().filter({ hasText: 'ID:13｜' }).waitFor({ timeout: 5000 });
    assert.match(await recommendationPage.locator('#feedback-status').textContent(), /账号 student_a/);
    await recommendationPage.locator('#inpBudget').fill('90');
    await recommendationPage.locator('#inpExclude').fill('香菜');
    await recommendationPage.locator('input[value="low_fat"]').check();
    await recommendationPage.evaluate(() => {
      const read = PersonalApi.read;
      PersonalApi.read = async () => {
        PersonalApi.read = read;
        const records = await read();
        await new Promise(resolve => { window.finishFeedbackRead = resolve; });
        return records;
      };
      window.pendingRecommendation = runRecommend();
    });
    await recommendationPage.waitForFunction(() => window.finishFeedbackRead);
    await page.evaluate(() => Account.logout());
    await recommendationPage.getByText('游客模式：不读取个人反馈。', { exact: true }).waitFor({ timeout: 5000 });
    await page.evaluate(() => Account.login('student_b', 'test1234'));
    await recommendationPage.getByText(/账号 student_b/).waitFor({ timeout: 5000 });
    await recommendationPage.evaluate(async () => { window.finishFeedbackRead(); await window.pendingRecommendation; });
    assert.match(await recommendationPage.locator('.item').first().textContent(), /ID:1｜/);
    assert.match(await recommendationPage.locator('#feedback-status').textContent(), /账号 student_b/);
    assert.equal(await recommendationPage.locator('#inpBudget').inputValue(), '');
    assert.equal(await recommendationPage.locator('#inpExclude').inputValue(), '');
    assert.equal(await recommendationPage.locator('input[value="low_fat"]').isChecked(), false);
    await page.evaluate(() => Account.logout());

    await recommendationPage.goto(base + '/#favorites', { waitUntil: 'domcontentloaded' });
    await recommendationPage.locator('#startPersonalDemo').click();
    await recommendationPage.goto(recommendationUrl, { waitUntil: 'domcontentloaded' });
    assert.match(await recommendationPage.locator('#feedback-status').textContent(), /本地演示/);
    assert.match(await recommendationPage.locator('.item').first().textContent(), /清汤牛腩粉.*ID:13｜/);
    await visit('home');
    const firstRecommendation = page.locator('#homeRecommendations .dish').first();
    assert.equal(await firstRecommendation.getAttribute('href'), '#dish/13');
    await firstRecommendation.getByText(/你已点赞，同分时优先/).waitFor({ timeout: 5000 });
    await visit('dish/13');
    await recommendationPage.locator('#inpTaste').fill('下饭');
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    assert.match(await recommendationPage.locator('.item').first().textContent(), /ID:1｜/);
    await recommendationPage.locator('#inpTaste').fill('');
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    await page.getByRole('button', { name: '点赞', exact: true }).click();
    await recommendationPage.waitForFunction(() => document.querySelector('.item')?.textContent.includes('ID:1｜'));
    await visit('home');
    // 首页启用偏好学习后，已点赞的清汤牛腩粉（ID 13，清淡、汤水、高蛋白）凭近期偏好排在第一；
    // 营养分相同的牛油果鸡胸沙拉（ID 10）与农家小炒肉（ID 1）偏好分较低。
    assert.equal(await firstRecommendation.getAttribute('href'), '#dish/13');
    assert.match(await firstRecommendation.locator('.reason').textContent(), /符合近期偏好：清淡、汤水/);
    await visit('dish/13');
    await recommendationPage.evaluate(async () => { const menu = await MenuApi.read(); menu.dishes[0].available = false; menu.dishes[1].verified = false; MenuApi.read = async () => menu; return runRecommend(); });
    assert.match(await recommendationPage.locator('.item').first().textContent(), /ID:3｜/);
    assert.match(await recommendationPage.locator('.reject-log').textContent(), /暂不可供应/);
    assert.match(await recommendationPage.locator('.reject-log').textContent(), /食材待核验/);

    await page.locator('#feedbackText').fill('保留的反馈');
    await page.getByRole('button', { name: '保存文字反馈', exact: true }).click();
    await visit('favorites');
    const updatedMenu = await page.evaluate(() => MenuApi.read());
    const applyMenu = async () => {
      for (const target of [page, recommendationPage]) {
        await target.evaluate(menu => { MenuApi.read = async () => JSON.parse(JSON.stringify(menu)); }, updatedMenu);
      }
    };
    updatedMenu.dishes.find(d => d.id === 13).price = 25;
    await applyMenu();
    await page.locator('#refreshMenu').click();
    assert.match(await page.locator('.personal-record').textContent(), /MOP 25\.00/);
    await recommendationPage.locator('#inpTaste').fill('清淡,汤水,高蛋白');
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    assert.match(await recommendationPage.locator('.item').first().textContent(), /ID:13｜价格：25\.00元/);
    updatedMenu.dishes.find(d => d.id === 13).available = false;
    await applyMenu();
    await page.locator('#refreshMenu').click();
    assert.match(await page.locator('.personal-record').textContent(), /暂不可售/);
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    assert.ok(!(await recommendationPage.locator('.item').allTextContents()).some(text => text.includes('ID:13｜')));
    await recommendationPage.evaluate(() => {
      const read = MenuApi.read;
      MenuApi.read = async () => { MenuApi.read = read; throw new Error('offline'); };
    });
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    assert.match(await recommendationPage.locator('#menu-status').textContent(), /菜单读取失败/);
    assert.equal(await recommendationPage.locator('.item').count(), 0);
    await recommendationPage.getByRole('button', { name: '生成推荐' }).click();
    assert.equal(await recommendationPage.locator('.item').count(), 5);
    await page.evaluate(() => { MenuApi.read = async () => { throw new Error('offline'); }; });
    await page.locator('#refreshMenu').click();
    await page.getByText('菜单读取失败，请重试。收藏与反馈记录未删除。', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem(PersonalApi.storageKey)).favorites), [13]);
    await applyMenu();
    await page.locator('#refreshMenu').click();
    assert.match(await page.locator('.personal-record').textContent(), /保留的反馈/);
    const savedRecords = await page.evaluate(() => localStorage.getItem(PersonalApi.storageKey));
    updatedMenu.dishes = updatedMenu.dishes.filter(d => d.id !== 13);
    await applyMenu();
    await page.getByRole('button', { name: '取消收藏', exact: true }).click();
    await page.getByText('找不到这道菜，未保存操作。', { exact: true }).waitFor();
    await page.locator('#refreshMenu').click();
    const missingDish = page.locator('.personal-record');
    assert.match(await missingDish.textContent(), /已不在菜单中.*保留的反馈/);
    assert.equal(await missingDish.locator('[data-personal]').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem(PersonalApi.storageKey)), savedRecords);
    assert.deepEqual(errors, []);
    console.log('PASS: onboarding, weekly plan/swap, guest/demo boundaries, favorites, marks/undo, drafts, text limits/escaping, reload, cross-tab sync, responsive widths, diet logs, shared C/D ranking, mock save failure, B menu refresh/failure/retry, price/status updates, missing dish record preservation, recommend strategy checkboxes/parts, no page errors.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
