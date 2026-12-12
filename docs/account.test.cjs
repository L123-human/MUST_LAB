/* REQ-1.1 账户测试：边界值、等价类和账号数据隔离。运行：node --test docs/*.test.cjs
 *
 * 等价类与边界值：
 *   用户名长度：1（无效）| 2、20（有效边界）| 21（无效）；中文按 1 个字符计
 *   用户名字符：中英文、数字、下划线（有效）| 空格、连字符、符号（无效）
 *   密码长度：  5（无效）| 6、64（有效边界）| 65（无效）
 *   登录：      正确密码 | 错误密码 | 不存在的用户（后两者提示相同）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const stored = new Map();
  const session = new Map();
  const storage = (map) => ({ getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) });
  const context = vm.createContext({ console, crypto: globalThis.crypto, TextEncoder, localStorage: storage(stored), sessionStorage: storage(session) });
  for (const file of ['menu.js', 'account.js', 'personal.js', 'personal-api.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context);
  }
  const run = (code) => vm.runInContext(code, context);
  const act = (code) => vm.runInContext('(async () => {' + code + '})()', context);
  return { run, act, stored, session };
}

test('用户名长度边界：1 和 21 无效，2 和 20 有效，中文按字符计', () => {
  const { run } = setup();
  const v = (name, pw = '123456') => run('Account.validate(' + JSON.stringify(name) + ',' + JSON.stringify(pw) + ')');
  assert.match(v('a'), /2–20/);
  assert.equal(v('ab'), '');
  assert.equal(v('a'.repeat(20)), '');
  assert.match(v('a'.repeat(21)), /2–20/);
  assert.equal(v('张三'), '');
  assert.equal(v('凯'.repeat(20)), '');
  assert.match(v('凯'.repeat(21)), /2–20/);
});

test('用户名字符等价类：只允许中英文、数字、下划线', () => {
  const { run } = setup();
  const v = (name) => run('Account.validate(' + JSON.stringify(name) + ', "123456")');
  for (const ok of ['kaixi_01', 'Liu77', '刘凯熙']) assert.equal(v(ok), '', ok);
  for (const bad of ['kai xi', 'kai-xi', 'kaixi!', '<b>']) assert.match(v(bad), /只能包含/, bad);
});

test('密码长度边界：5 和 65 无效，6 和 64 有效', () => {
  const { run } = setup();
  const v = (pw) => run('Account.validate("kaixi", ' + JSON.stringify(pw) + ')');
  assert.match(v('12345'), /至少 6 位/);
  assert.equal(v('123456'), '');
  assert.equal(v('x'.repeat(64)), '');
  assert.match(v('x'.repeat(65)), /最多 64 位/);
});

test('注册：只保存加盐摘要，不保存明文；相同密码摘要不同；注册后自动登录', async () => {
  const { act, run, stored } = setup();
  await act('await Account.register("alice", "secret123"); await Account.register("bob", "secret123");');
  const raw = stored.get('canteen_users_v1');
  assert.ok(!raw.includes('secret123'));
  const users = JSON.parse(raw);
  assert.match(users.alice.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(users.alice.salt, users.bob.salt);
  assert.notEqual(users.alice.hash, users.bob.hash);
  assert.equal(run('Account.current()'), 'bob');
});

test('重复用户名被拒绝，用户名首尾空格会被去掉', async () => {
  const { act } = setup();
  await act('await Account.register(" alice ", "secret123")');
  await assert.rejects(act('await Account.register("alice", "another1")'), /已被注册/);
});

test('登录：密码正确才能登录；错误密码和不存在的用户提示相同', async () => {
  const { act, run } = setup();
  await act('await Account.register("alice", "secret123"); Account.logout();');
  assert.equal(run('Account.current()'), null);
  await assert.rejects(act('await Account.login("alice", "wrong-pass")'), /用户名或密码错误/);
  await assert.rejects(act('await Account.login("nobody", "secret123")'), /用户名或密码错误/);
  assert.equal(run('Account.current()'), null);
  await act('await Account.login("alice", "secret123")');
  assert.equal(run('Account.current()'), 'alice');
});

test('存储键：游客用原键，登录后加 @用户名；会话指向已删除账号时视为游客', async () => {
  const { act, run, stored } = setup();
  assert.equal(run('Account.key("canteen_prefs")'), 'canteen_prefs');
  await act('await Account.register("alice", "secret123")');
  assert.equal(run('Account.key("canteen_prefs")'), 'canteen_prefs@alice');
  stored.set('canteen_users_v1', '{}');
  assert.equal(run('Account.current()'), null);
  assert.equal(run('Account.key("canteen_prefs")'), 'canteen_prefs');
});

test('数据隔离：A 的收藏 B 看不到，游客演示也看不到；A 重新登录后仍在', async () => {
  const { act, run } = setup();
  await act('await Account.register("alice", "secret123"); await PersonalApi.change("favorite", 1);');
  assert.deepEqual(JSON.parse(await act('return JSON.stringify((await PersonalApi.read()).favorites)')), [1]);

  await act('Account.logout(); await Account.register("bob", "secret456");');
  assert.deepEqual(JSON.parse(await act('return JSON.stringify((await PersonalApi.read()).favorites)')), []);

  await act('Account.logout(); sessionStorage.setItem(PersonalApi.sessionKey, "yes");');
  assert.deepEqual(JSON.parse(await act('return JSON.stringify((await PersonalApi.read()).favorites)')), []);

  await act('sessionStorage.removeItem(PersonalApi.sessionKey); await Account.login("alice", "secret123");');
  assert.deepEqual(JSON.parse(await act('return JSON.stringify((await PersonalApi.read()).favorites)')), [1]);
});

test('未登录且未开启演示时不能读写个人记录', async () => {
  const { act, run } = setup();
  assert.equal(run('PersonalApi.active()'), false);
  await assert.rejects(act('await PersonalApi.read()'), /请先开启本地演示/);
  await assert.rejects(act('await PersonalApi.change("favorite", 1)'), /请先开启本地演示/);
});

test('保存期间切换账号：记录不会写进另一个账号', async () => {
  const { act, run, stored } = setup();
  await act('await Account.register("alice", "secret123"); await Account.register("bob", "secret456"); await Account.login("alice", "secret123");');
  run('const slowRead = MenuApi.read; MenuApi.read = async () => { await Account.login("bob", "secret456"); return slowRead(); };');
  await assert.rejects(act('await PersonalApi.change("favorite", 1)'), /账号已切换/);
  assert.equal(stored.get('canteen_personal_demo_v1@alice'), undefined);
  assert.equal(stored.get('canteen_personal_demo_v1@bob'), undefined);
});
