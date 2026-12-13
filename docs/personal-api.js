// 本地读写收藏与反馈。登录后按账号隔离存储（REQ-1.1）；未登录时可开启本地演示试用。
const PersonalApi = (() => {
  const baseKey = "canteen_personal_demo_v1";
  const sessionKey = "canteen_personal_demo_active";
  const userKey = () => (typeof Account !== "undefined" ? Account.key(baseKey) : baseKey);
  function loggedIn() {
    return typeof Account !== "undefined" && Account.current() !== null;
  }
  function demo() {
    try { return sessionStorage.getItem(sessionKey) === "yes"; }
    catch (_) { return false; }
  }
  // 已登录，或游客开启了本地演示，才能读写个人记录。
  function active() {
    return loggedIn() || demo();
  }
  function readPersonalState(isCurrentSession) {
    if (isCurrentSession && !isCurrentSession()) throw new Error("会话已结束，本次操作未保存。");
    if (!active()) throw new Error("请先开启本地演示。");
    try {
      const raw = localStorage.getItem(userKey());
      const state = raw === null ? PersonalRecords.empty() : JSON.parse(raw);
      if (!PersonalRecords.valid(state)) throw new Error("invalid records");
      return state;
    } catch (_) {
      throw new Error("无法读取本地收藏与反馈。原记录未覆盖，请检查浏览器存储。");
    }
  }
  return {
    get storageKey() { return userKey(); },
    sessionKey, active, loggedIn, demo,
    async read() { return readPersonalState(); },
    async change(action, dishId, value, isCurrentSession) {
      const readState = () => readPersonalState(isCurrentSession);
      if (!active()) throw new Error("请先开启本地演示。");
      const key = userKey();
      const dishes = action === "unfavorite" || action === "clear-feedback" ? DISHES : (await MenuApi.read()).dishes;
      const result = PersonalRecords.change(readState(), action, dishId, value, dishes);
      if (result.error) throw new Error(result.error);
      // 读菜单期间如果切换了账号，不把记录写进另一个账号。
      if (key !== userKey()) throw new Error("账号已切换，本次操作未保存。");
      try { localStorage.setItem(key, JSON.stringify(result.state)); }
      catch (_) { throw new Error("保存失败，原记录未改变。请检查浏览器存储空间或权限。"); }
      return result.state;
    }
  };
})();
