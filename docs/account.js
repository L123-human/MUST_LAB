/* REQ-1.1 账户与偏好：本地注册、登录、退出，以及按账号隔离个人数据。
 *
 * 说明：本项目是纯前端原型，没有服务器，账号保存在当前浏览器。
 * - 密码不保存明文：每个账号生成随机盐值，用 PBKDF2-SHA256 迭代 600,000 次后保存摘要。
 *   迭代让每次尝试都变慢，即使存储被读走也难以暴力破解（次数参考 OWASP 建议）。
 *   早期用单次 SHA-256 注册的账号仍可登录，登录成功后自动升级。
 * - 用户名不区分英文大小写（Alice 与 alice 视为同一账号）。
 * - 数据隔离：偏好、热量目标、饮食记录、收藏与反馈、本周餐单的存储键
 *   在登录后会加上 "@用户名" 后缀，不同账号互相看不到；未登录（游客）沿用原来的键。
 * - 局限：数据仍在本机浏览器，换设备不会同步；真正的账号安全需要服务端，列入后续计划。
 */
const Account = (() => {
  const USERS_KEY = "canteen_users_v1";
  const SESSION_KEY = "canteen_session_v1";
  const NAME_MIN = 2;
  const NAME_MAX = 20;
  const PASSWORD_MIN = 6;
  const PASSWORD_MAX = 64;
  const NAME_CHARS = /^[A-Za-z0-9_一-龥]+$/;
  const ALGO = "pbkdf2-sha256";
  const ITERATIONS = 600000;
  const listeners = [];

  function readUsers() {
    try {
      const raw = localStorage.getItem(USERS_KEY);
      const users = raw ? JSON.parse(raw) : {};
      return users && typeof users === "object" && !Array.isArray(users) ? users : {};
    } catch (_) {
      return {};
    }
  }

  // 按用户名查找账号，英文不区分大小写；返回已保存的用户名（旧账号可能带大写）。
  function findName(users, name) {
    const lower = name.toLowerCase();
    return Object.keys(users).find((key) => key.toLowerCase() === lower) || null;
  }

  // 当前登录的用户名；未登录或账号已不存在时返回 null（游客）。
  function current() {
    try {
      const name = localStorage.getItem(SESSION_KEY);
      return name && Object.prototype.hasOwnProperty.call(readUsers(), name) ? name : null;
    } catch (_) {
      return null;
    }
  }

  // 个人数据的存储键：游客用原键，登录后加 "@用户名"。
  function key(base) {
    const name = current();
    return name ? base + "@" + name : base;
  }

  // 返回错误提示；合法时返回空字符串。
  function validate(name, password) {
    const length = Array.from(name).length;
    if (length < NAME_MIN || length > NAME_MAX) return "用户名需为 " + NAME_MIN + "–" + NAME_MAX + " 个字符。";
    if (!NAME_CHARS.test(name)) return "用户名只能包含中文、英文字母、数字和下划线。";
    if (typeof password !== "string" || password.length < PASSWORD_MIN) return "密码至少 " + PASSWORD_MIN + " 位。";
    if (password.length > PASSWORD_MAX) return "密码最多 " + PASSWORD_MAX + " 位。";
    return "";
  }

  const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

  function subtle() {
    if (typeof crypto === "undefined" || !crypto.subtle) {
      throw new Error("当前打开方式不支持安全保存密码，请通过 http://localhost 或线上网址访问。");
    }
    return crypto.subtle;
  }

  // 新账号：PBKDF2 迭代 ITERATIONS 次，得到 256 位摘要。
  async function pbkdf2(salt, password, iterations) {
    const encoder = new TextEncoder();
    const key = await subtle().importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations }, key, 256);
    return toHex(new Uint8Array(bits));
  }

  // 旧账号（没有 algo 字段）：单次 SHA-256，仅用于兼容登录。
  async function legacySha256(salt, password) {
    const digest = await subtle().digest("SHA-256", new TextEncoder().encode(salt + ":" + password));
    return toHex(new Uint8Array(digest));
  }

  async function digestFor(user, password) {
    return user.algo === ALGO ? pbkdf2(user.salt, password, user.iterations) : legacySha256(user.salt, password);
  }

  async function makeRecord(password, created) {
    const salt = newSalt();
    return { salt, algo: ALGO, iterations: ITERATIONS, hash: await pbkdf2(salt, password, ITERATIONS), created };
  }

  function writeUsers(users, failMessage) {
    try {
      localStorage.setItem(USERS_KEY, JSON.stringify(users));
    } catch (_) {
      throw new Error(failMessage);
    }
  }

  function newSalt() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return toHex(bytes);
  }

  function setSession(name) {
    try {
      if (name) localStorage.setItem(SESSION_KEY, name);
      else localStorage.removeItem(SESSION_KEY);
    } catch (_) {
      throw new Error("浏览器无法保存登录状态，请检查存储权限。");
    }
    listeners.forEach((fn) => fn(current()));
  }

  async function register(name, password) {
    name = String(name ?? "").trim();
    const error = validate(name, password);
    if (error) throw new Error(error);
    name = name.toLowerCase();
    const users = readUsers();
    if (findName(users, name)) throw new Error("该用户名已被注册。");
    users[name] = await makeRecord(password, new Date().toISOString());
    writeUsers(users, "注册失败：浏览器无法保存账号，请检查存储空间或权限。");
    setSession(name);
    return name;
  }

  async function login(name, password) {
    const users = readUsers();
    const saved = findName(users, String(name ?? "").trim());
    const user = saved && users[saved];
    // 用户不存在和密码错误给出同样的提示，避免暴露哪些用户名已注册。
    if (!user || typeof password !== "string" || (await digestFor(user, password)) !== user.hash) {
      throw new Error("用户名或密码错误。");
    }
    // 旧账号登录成功后升级为 PBKDF2；升级失败不影响本次登录。
    if (user.algo !== ALGO) {
      try {
        users[saved] = await makeRecord(password, user.created);
        writeUsers(users, "");
      } catch (_) { /* 保持旧记录 */ }
    }
    setSession(saved);
    return saved;
  }

  function logout() {
    setSession(null);
  }

  // 登录状态变化时通知页面刷新数据。
  function onChange(fn) {
    listeners.push(fn);
  }

  return { ALGO, ITERATIONS, current, key, validate, register, login, logout, onChange, USERS_KEY, SESSION_KEY, NAME_MIN, NAME_MAX, PASSWORD_MIN, PASSWORD_MAX };
})();

if (typeof module !== "undefined") module.exports = Account;
