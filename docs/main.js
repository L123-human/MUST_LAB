/* 食堂好味道：校园食堂菜品推荐 + 卡路里计算（纯前端，可直接打开） */

const TASTES = ["日式", "韩式", "川湘", "粤式", "炸物", "烤肉", "面食", "盖饭", "轻食", "清淡", "微辣", "中辣", "麻辣", "酸甜", "甜口", "浓郁", "高蛋白", "少油", "素食", "汤水", "下饭"];
const MEALS = [
  { id: "breakfast", name: "早餐" },
  { id: "lunch", name: "午餐" },
  { id: "dinner", name: "晚餐" },
  { id: "snack", name: "加餐" }
];
const EXCLUDES = ["香菜", "葱", "蒜", "花生", "鸡蛋", "牛肉", "猪肉", "虾"];
const WEEK_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

const LS = {
  theme: "canteen_theme",
  goal: "canteen_goal",
  prefs: "canteen_prefs",
  logs: "canteen_logs", dishes: "canteen_dishes", role: "canteen_role", reports: "canteen_reports"
};

const $ = (sel) => document.querySelector(sel);
const view = $("#view");
const topBar = $("#topBar");

/* ---------- 本地存储 ---------- */
function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}
function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

/* 偏好、热量目标、饮食记录按账号分开存储（REQ-1.1，见 account.js） */
let goal, prefs, logs;
function loadUserData() {
  goal = load(Account.key(LS.goal), 2000);
  prefs = load(Account.key(LS.prefs), { tastes: [], excluded: [], budget: "" });
  logs = load(Account.key(LS.logs), []);
}
loadUserData();
let ui = { kw: "", taste: "", selectedTastes: [], meal: "lunch", factor: 1, aiText: "", aiHits: null, aiMode: "food", adminFilterStall: "", adminStatus: "all", formTastes: [], feedbackDrafts: {}, day: "" };

const REPORT_STATUS_LABEL = {
  pending: "Pending",
  corrected: "Corrected",
  nochange: "No change required"
};

let role = load(LS.role, { type: "user", stall: 0 });
let reports = load(LS.reports, []);
const dishes = DISHES;
let adminFormDraft = null;
function cloneDish(d) {
  return Object.assign({}, d, {
    tastes: (d.tastes || []).slice(),
    ingredients: (d.ingredients || []).slice()
  });
}

let menuVersion = null;
let savingMenu = false;

async function persistMenu(key, rows) {
  if (savingMenu) { toast("菜单正在保存"); return false; }
  savingMenu = true;
  try {
    if (!window.sharedMenuMode) {
      save(key, rows);
      return true;
    }
    const response = await fetch("/api/menu", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: menuVersion,
        dishes: key === LS.dishes ? rows : dishes,
        stalls: key === "canteen_stalls" ? rows : STALLS
      })
    });
    if (response.status === 409) throw new Error("菜单已被更新，请刷新后重新编辑");
    if (response.status === 403) throw new Error("请在运行服务的电脑上打开管理员地址");
    if (response.status === 413) throw new Error("菜单图片总量过大，请缩小照片后保存");
    if (!response.ok) throw new Error("保存失败，请检查共享菜单服务");
    menuVersion = (await response.json()).version;
    return true;
  } catch (error) {
    toast(error.message || "菜单保存失败");
    return false;
  } finally {
    savingMenu = false;
  }
}

function persistReports() {
  save(LS.reports, reports);
}

function persistRole() {
  save(LS.role, role);
}

function roleLabel() {
  if (role.type === "admin") return "管理员";
  if (role.type === "stallOwner") {
    const s = STALLS[role.stall];
    return "商家 · " + (s ? s.name : "");
  }
  return "同学（已登录）";
}

function servesDish(dish) {
  return activeStall(dish.stall);
}

function activeStalls() {
  return STALLS.map((stall, index) => ({ stall, index })).filter(item => activeStall(item.index));
}

function isStaff() {
  return role.type === "admin" || (role.type === "stallOwner" && activeStall(role.stall));
}

function needsAdminRolePick() {
  return ui.forceRolePick || !isStaff();
}

function isLoggedIn() {
  return role.type === "user" || role.type === "stallOwner" || role.type === "admin";
}

function canEditStall(stallIdx) {
  if (!activeStall(stallIdx)) return false;
  if (role.type === "admin") return true;
  if (role.type === "stallOwner") return Number(stallIdx) === Number(role.stall);
  return false;
}

function nextDishId() {
  return dishes.reduce((m, d) => Math.max(m, d.id), 0) + 1;
}

function nextReportId() {
  return reports.reduce((m, r) => Math.max(m, r.id), 0) + 1;
}

/* 菜品 updatedAt：YYYY-MM-DD HH:mm */
function nowStamp() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0") + " " +
    String(d.getHours()).padStart(2, "0") + ":" +
    String(d.getMinutes()).padStart(2, "0");
}

function formatUpdatedAt(v) {
  if (!v) return "尚未修改";
  return String(v).replace("T", " ").slice(0, 16);
}

function ingredientsEqual(a, b) {
  const norm = (list) => (list || []).map((x) => String(x).trim()).filter(Boolean).join("\0");
  return norm(a) === norm(b);
}

function parseIngredientInput(raw) {
  return String(raw || "").split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
}

function isValidPrice(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return false;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return false;
  const n = Number(s);
  return Number.isFinite(n) && n > 0;
}

function formatPrice(n) {
  return Number(n).toFixed(2);
}

function sortDishes(list) {
  return list.slice().sort((a, b) => {
    const av = a.available === false ? 1 : 0;
    const bv = b.available === false ? 1 : 0;
    if (av !== bv) return av - bv;
    const na = STALLS[a.stall].name;
    const nb = STALLS[b.stall].name;
    return na.localeCompare(nb, "zh") || a.id - b.id;
  });
}

function dishImgSrc(d) {
  if (d.img) return d.img;
  const stall = STALLS[d.stall];
  return stall && stall.img ? stall.img : "meal.png";
}

function renderAdminGate() {
  setTab("settings");
  showTop(true);
  view.innerHTML =
    '<h1 class="h1">菜单管理</h1>' +
    '<p class="desc">请选择角色后继续（纯前端模拟，不做真登录）。</p>' +
    '<div class="setting-block role-pick">' +
      '<strong>选择角色</strong>' +
      '<p class="desc" style="margin-bottom:10px">商家需指定所属摊位；管理员可管理全部摊位。</p>' +
      '<button class="btn btn-block" type="button" data-role="admin">管理员</button>' +
      '<p class="meta" style="margin:14px 0 8px">商家 · 选择所属摊位</p>' +
      '<div class="chips">' +
        activeStalls().map(({ stall: s, index: i }) =>
          '<button class="chip" type="button" data-role="stallOwner" data-rolestall="' + i + '">' + esc(s.name) + "</button>"
        ).join("") +
      "</div>" +
      '<a class="btn btn-ghost btn-block" href="#settings" style="margin-top:12px">返回设置</a>' +
    "</div>";
}

function adminHeader(active) {
  return '<header class="admin-heading"><div><h1 class="h1">菜单管理</h1>' +
    '<p class="desc">' + esc(roleLabel()) + '</p></div>' +
    '<div class="admin-links"><button id="switchRole" type="button">切换角色</button>' +
    '<a href="#settings">返回设置</a></div></header>' +
    '<nav class="admin-tabs" aria-label="菜单管理栏目">' +
    '<a href="#admin"' + (active === "menu" ? ' aria-current="page"' : '') + '>菜品维护</a>' +
    (role.type === "admin" ? '<a href="#admin/stalls"' + (active === "stalls" ? ' aria-current="page"' : '') + '>摊位管理</a>' : '') +
    '<a href="#admin/reports"' + (active === "reports" ? ' aria-current="page"' : '') + '>错误报告</a></nav>';
}

function renderStallManager() {
  if (role.type !== "admin" || needsAdminRolePick()) return renderAdminList();
  setTab("settings");
  showTop(true);
  view.innerHTML = adminHeader("stalls") +
    '<form id="stall-create" class="panel admin-form"><div class="field"><label for="stallName">新摊位名称</label>' +
    '<input id="stallName" required maxlength="40" placeholder="例如：点心工坊"></div>' +
    '<button class="btn" type="submit">新增摊位</button></form>' +
    '<h2>摊位列表</h2><div class="admin-list">' +
    STALLS.map((stall, index) => {
      const active = activeStall(index);
      const count = dishes.filter(dish => Number(dish.stall) === index).length;
      return '<div class="admin-row"><strong>' + esc(stall.name) + '</strong>' +
        '<div class="meta">' + (active ? "营业中" : "已停用") + ' · ' + count + ' 道菜品</div>' +
        '<button class="btn btn-ghost" type="button" data-stall-active="' + index + '">' +
        (active ? "停用" : "恢复营业") + '</button></div>';
    }).join("") + '</div>';
}

async function storeStalls(next) {
  if (!await persistMenu("canteen_stalls", next)) return false;
  STALLS.splice(0, STALLS.length, ...next);
  ui.adminFilterStall = "";
  renderStallManager();
  return true;
}

document.body.addEventListener("submit", async event => {
  if (event.target.id !== "stall-create") return;
  event.preventDefault();
  if (role.type !== "admin" || needsAdminRolePick()) return;
  const name = $("#stallName").value.trim();
  if (!name) return toast("请输入摊位名称");
  if (STALLS.some(stall => stall.name === name)) return toast("已有同名摊位，请检查下方列表");
  if (await storeStalls([...STALLS, {name, img: "", active: true}])) toast("已新增摊位");
});

function adminListFilter(list) {
  return list.filter((dish) => {
    if (!canEditStall(dish.stall)) return false;
    if (role.type === "admin" && ui.adminFilterStall !== "" && String(dish.stall) !== ui.adminFilterStall) return false;
    return ui.adminStatus === "all" || Boolean(dish.available) === (ui.adminStatus === "on");
  });
}

function renderAdminList() {
  if (needsAdminRolePick()) return renderAdminGate();
  setTab("settings");
  showTop(true);
  ui.adminTab = "menu";
  const list = adminListFilter(sortDishes(dishes.slice()));
  view.innerHTML =
    adminHeader("menu") +
    '<div class="admin-list-heading"><h2>菜品列表</h2>' +
    '<button class="btn" id="adminNew" type="button">＋ 新增菜品</button></div>' +
    (role.type === "admin" ? '<div class="chips" role="group" aria-label="摊位筛选">' +
      '<button class="chip' + (ui.adminFilterStall === "" ? " on" : "") + '" type="button" data-admin-stall="">全部摊位</button>' +
      activeStalls().map(({ stall: s, index: i }) =>
        '<button class="chip' + (String(ui.adminFilterStall) === String(i) ? " on" : "") +
          '" type="button" data-admin-stall="' + i + '">' + esc(s.name) + "</button>"
      ).join("") +
    "</div>" : "") +
    '<div class="chips" role="group" aria-label="在售状态">' +
      [["all", "全部"], ["on", "在售"], ["off", "已下架"]].map(([value, label]) =>
        '<button class="chip' + (ui.adminStatus === value ? ' on' : '') + '" type="button" data-admin-status="' +
        value + '" aria-pressed="' + (ui.adminStatus === value) + '">' + label + '</button>'
      ).join("") +
    "</div>" +
    '<div class="admin-list">' +
      (list.length ? list.map((d) => {
        const stallName = STALLS[d.stall] ? STALLS[d.stall].name : "?";
        const can = canEditStall(d.stall);
        return '<div class="admin-row' + (d.available ? "" : " is-off") + '">' +
          '<div class="admin-row-main">' +
            '<div class="dish-name"><span>' + esc(d.name) + '</span><span class="price">MOP ' + formatPrice(d.price) + "</span></div>" +
            '<div class="meta">' + esc(stallName) + "</div>" +
            '<div class="meta">在售：' + (d.available ? "是" : "否") +
              " · 核验：" + (d.verified ? ("是（" + esc(d.verifiedAt || "—") + "）") : "否") +
            "</div>" +
            '<div class="meta">最后修改：' + esc(formatUpdatedAt(d.updatedAt)) + "</div>" +
          "</div>" +
          '<div class="admin-row-actions">' +
            '<button class="btn btn-soft" type="button" data-admin-edit="' + d.id + '"' + (can ? "" : " disabled") + ">编辑</button>" +
            '<button class="btn btn-ghost" type="button" data-toggle-avail="' + d.id + '"' + (can ? "" : " disabled") + ">" +
              (d.available ? "下架" : "上架") + "</button>" +
            '<button class="btn btn-ghost" type="button" data-toggle-verify="' + d.id + '"' + (can ? "" : " disabled") + ">" +
              (d.verified ? "取消核验" : "核验") + "</button>" +
          "</div>" +
        "</div>";
      }).join("") : '<div class="empty"><strong>没有符合条件的菜品</strong>试试调整筛选。</div>') +
    "</div>";
}

// Common ingredients, per 100 g edible portion. Rounded USDA FoodData Central
// reference values; the entry's preparation state must match the weighed food.
const foodReference = {
  "米饭": [130, 2.7, 28.2, 0.3],
  "牛肉":[176,20,0,10], // USDA SR Legacy 174030: raw ground beef, 90% lean.
  "番茄":[18,0.9,3.9,0.2], "生鸡蛋":[143,12.6,0.7,9.5],
  "西红柿":[18,0.9,3.9,0.2], "鸡蛋":[143,12.6,0.7,9.5],
  "干意面":[371,13,74.7,1.5], "熟白米饭":[130,2.7,28.2,0.3],
  "食用油":[884,0,0,100], "生去皮鸡胸肉":[120,22.5,0,2.6]
};
const nutrientNames = {kcal:"热量 (kcal)",protein:"蛋白质 (g)",carb:"碳水 (g)",fat:"脂肪 (g)"};

function nutritionLabel(row) {
  if (!Number.isFinite(row.kcal)) return "营养待补充";
  const labels = {manual:"商家提供",recipe:"按配方估算",ai:"AI 估算",pending:"营养待补充"};
  return labels[row.nutritionSource] || "原菜单估算";
}

function kcalText(row, factor = 1) {
  if (!Number.isFinite(row.kcal)) return "营养待补充";
  const range = row.kcalRange;
  if (row.nutritionSource === "ai" && Array.isArray(range))
    return "AI 估算 " + Math.round(range[0]*factor) + "–" + Math.round(range[1]*factor) + " kcal";
  return Math.round(row.kcal*factor) + " kcal";
}

function ingredientNames(text) {
  return [...new Set(text.split(/[；;，,、\n]+/).map(name => name.trim()).filter(Boolean))];
}

function recipeRows() {
  return Array.from($("#recipeRows").children, row => ({
    name: row.dataset.name,
    grams: row.querySelector("[data-grams]").value
  })).filter(row => row.name || row.grams !== "");
}

function perServingRecipe(rows, servings) {
  const weights = Object.create(null);
  const totals = [0,0,0,0];
  let complete = rows.length > 0;
  const missing = [];
  if (!Number.isSafeInteger(servings) || servings < 1) throw Error("请填写整锅能做的份数（正整数）");
  for (const {name, grams} of rows) {
    if (!name) throw Error("请为已填重量的食材补上名称");
    if (Object.hasOwn(weights,name)) throw Error("「"+name+"」出现两次，请合并为一行");
    const amount = grams === "" ? null : Number(grams);
    if (amount !== null && !(amount > 0 && amount < 1e7)) throw Error("请检查「"+name+"」的克数");
    weights[name] = amount;
    if (!Object.hasOwn(foodReference,name)) missing.push(name);
    if (amount === null || !Object.hasOwn(foodReference,name)) complete = false;
    else foodReference[name].forEach((n,i)=>totals[i]+=n*amount/100);
  }
  const values = Object.fromEntries(Object.keys(nutrientNames).map((k,i)=>[k,complete ? Math.round(totals[i]/servings*10)/10 : null]));
  return {weights, complete, missing, values};
}

function setupNutritionForm(draft) {
  const box = $("#nutritionEditor");
  const keys = Object.keys(nutrientNames);
  const source = draft.nutritionSource || (Number.isFinite(draft.kcal) ? "legacy" : "pending");
  box.innerHTML = '<legend>每份营养（选填）</legend><label>数据来源 <select id="nutMethod"></select></label>' +
    '<div id="nutFields"></div><p class="meta" id="nutNotice" role="status"></p>';
  const method = $("#nutMethod"), fields = $("#nutFields"), notice = $("#nutNotice");
  const methods = {pending:"暂不填写",manual:"商家提供每份数据",recipe:"按整锅用量计算",ai:"AI 估算常见份量"};
  if (source === "legacy") methods.legacy = "沿用原菜单估算";
  Object.entries(methods).forEach(([value,label])=>method.add(new Option(label,value)));
  method.value = source === "pending" ? "recipe" : source;
  const rowsBox = $("#recipeRows");
  const servingsBox = $("#nutServings");
  servingsBox.value = draft.recipeServings || 1;
  const list = $("#recipeNames");
  list.value = (draft.ingredients || []).join("、");
  const weights = new Map(Object.entries(draft.recipeWeights || {}));
  function syncRows() {
    for (const row of recipeRows()) weights.set(row.name, row.grams);
    const names = ingredientNames(list.value);
    rowsBox.replaceChildren(...names.map(name => {
      const label = document.createElement("label");
      label.dataset.name = name;
      label.textContent = name + "（克）";
      const input = document.createElement("input");
      input.type = "number";
      input.min = "0";
      input.step = "any";
      input.inputMode = "decimal";
      input.placeholder = "整锅克数（选填）";
      input.dataset.grams = "";
      input.value = weights.get(name) ?? "";
      label.append(input);
      return label;
    }));
    $("#recipeCount").textContent = names.length ? "共 " + names.length + " 种食材" : "";
  }
  syncRows();
  function updateWeights() {
  syncRows();
  recipeChanged();
}

for (const eventName of ["input", "compositionend", "change", "blur"]) {
  list.addEventListener(eventName, updateWeights);
}
  let ai = null, signature = "";
  const ingredients = () => recipeRows().filter(row=>row.name).map(row=>row.name);
  const inputs = () => JSON.stringify([$("#fName").value.trim(),$("#fPortion").value.trim()+"；整锅分 "+servingsBox.value+" 份",recipeRows().filter(row=>row.name).map(row=>row.name+(row.grams ? "（整锅 "+row.grams+" 克）" : ""))]);
  if (source === "ai") { ai = draft; signature = inputs(); }
  const manualValues = source === "manual" ? {...draft} : {};
  function preview() {
    try {
      const {complete,missing,values} = perServingRecipe(recipeRows(),servingsBox.valueAsNumber);
      if (complete) {
        notice.textContent = "每份约 "+values.kcal+" kcal · 蛋白质 "+values.protein+" g · 碳水 "+values.carb+" g · 脂肪 "+values.fat+" g"+
          (ingredients().includes("牛肉") ? "。牛肉按生牛肉末（约九成瘦）估算。" : "");
      } else {
        notice.textContent = (missing.length ? "参考表暂无「"+missing.join("、")+"」。" : "填齐食材克数后会自动换算。")+
          "可先保存为营养待补充，或选择 AI 估算。";
      }
    } catch (error) { notice.textContent = error.message; }
  }
  function recipeChanged() {
    if (method.value === "recipe") preview();
    if (method.value === "ai") draw();
  }
  function draw() {
    fields.replaceChildren();
    notice.textContent = "";
    if (method.value === "manual") {
      keys.forEach(key=>{
        const label = document.createElement("label");
        label.textContent = nutrientNames[key];
        const input = document.createElement("input");
        input.type = "number"; input.step = "any"; input.min = "0"; input.dataset.key = key;
        input.value = manualValues[key] ?? "";
        label.append(input); fields.append(label);
      });
    } else if (method.value === "recipe") {
      preview();
    } else if (method.value === "ai") {
      fields.innerHTML = '<button type="button" class="btn btn-soft">请求 AI 估算</button>';
      const button = fields.firstChild;
      notice.textContent = ai && signature === inputs() ? kcalText({...ai,nutritionSource:"ai"}) : "将发送菜名、份量和配料。估算范围取决于实际用量。";
      button.onclick = async () => {
        if (window.sharedMenuMode !== "admin") { notice.textContent = "请在服务电脑打开 Admin 地址使用 AI，也可选择暂不填写。"; return; }
        const snapshot = inputs();
        if (!ingredients().length) { notice.textContent = "请先填写配料"; return; }
        button.disabled = true;
        notice.textContent = "正在估算…";
        try {
          const response = await fetch("/api/nutrition-estimate",{method:"POST",headers:{"Content-Type":"application/json"},body:snapshot});
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "估算失败");
          if (button.isConnected && snapshot === inputs()) {
            ai = result; signature = snapshot;
            notice.textContent = kcalText({...result,nutritionSource:"ai"}) + "；蛋白质 "+result.protein+" g，碳水 "+result.carb+" g，脂肪 "+result.fat+" g。确认后点击保存。";
          }
        } catch (e) { notice.textContent = e.message + "。可选择暂不填写并保存。"; }
        finally { button.disabled = false; }
      };
    }
  }
  fields.oninput = event => {
    if (event.target.dataset.key) manualValues[event.target.dataset.key] = event.target.value;
  };
  rowsBox.oninput = servingsBox.oninput = recipeChanged;
  method.onchange = draw;
  for (const id of ["#fPortion","#fName"]) $(id).addEventListener("input",()=>{
    if (method.value === "ai") draw();
  });
  draw();
  box.readNutrition = () => {
    const recipe = perServingRecipe(recipeRows(),servingsBox.valueAsNumber);
    const result = {nutritionSource:method.value,kcalRange:null,recipeWeights:recipe.weights,recipeServings:servingsBox.valueAsNumber};
    keys.forEach(key=>result[key]=null);
    if (method.value === "legacy") { keys.forEach(key=>result[key]=draft[key]); delete result.nutritionSource; return result; }
    if (method.value === "manual") {
      fields.querySelectorAll("input").forEach(i=>{
        if (!i.value || !Number.isFinite(i.valueAsNumber) || i.valueAsNumber < 0 || i.valueAsNumber >= 1e9) throw Error("请填写四项有效的每份营养值，或选择暂不填写");
        result[i.dataset.key] = i.valueAsNumber;
      });
    } else if (method.value === "recipe") {
      Object.assign(result,recipe.values);
      if (!recipe.complete) result.nutritionSource = "pending";
    } else if (method.value === "ai") {
      if (!ai || signature !== inputs()) throw Error("请先请求并查看 AI 估算，或选择暂不填写");
      keys.forEach(key=>result[key]=ai[key]); result.kcalRange=ai.kcalRange;
    }
    return result;
  };
}

function emptyDishDraft(stallIdx) {
  return {
    id: null,
    name: "",
    stall: stallIdx,
    price: "",
    portion: "中份",
    img: "",
    tastes: [],
    ingredients: [],
    available: true,
    verified: false,
    verifiedAt: null,
    kcal: null, protein: null, fat: null, carb: null
  };
}

function renderAdminForm(editId) {
  if (needsAdminRolePick()) return renderAdminGate();
  setTab("settings");
  showTop(true);
  if (!activeStalls().length) {
    toast("请先新增或恢复一个摊位");
    return renderStallManager();
  }
  const isNew = editId == null || editId === "new";
  let draft = adminFormDraft;
  if (!draft) {
    if (isNew) {
      const stall = role.type === "stallOwner" ? Number(role.stall) : activeStalls()[0].index;
      draft = emptyDishDraft(stall);
    } else {
      const found = dishById(editId);
      if (!found) {
        toast("菜品不存在，可能已被删除");
        location.hash = "#admin";
        return;
      }
      if (!canEditStall(found.stall)) {
        toast("无权操作该摊位");
        location.hash = "#admin";
        return;
      }
      draft = cloneDish(found);
    }
    adminFormDraft = draft;
  }
  ui.formTastes = (draft.tastes || []).slice();
  const stallDisabled = role.type === "stallOwner";

  view.innerHTML =
    '<h1 class="h1">' + (isNew ? "新增菜品" : "编辑菜品") + "</h1>" +
    '<p class="desc">' + esc(roleLabel()) + "</p>" +
    '<div class="panel admin-form">' +
      '<div class="field"><label for="fName">菜名 *</label>' +
        '<input id="fName" value="' + esc(draft.name) + '" placeholder="例如：农家小炒肉"></div>' +
      '<div class="field"><label for="fPhoto">菜品照片</label>' +
        '<input id="fPhoto" type="file" accept="image/jpeg,image/png,image/webp">' +
        '<p class="meta" id="photoStatus" role="status">可选 JPG、PNG 或 WebP，最多 8 MB。保存后在本浏览器显示。</p>' +
        '<img id="photoPreview" alt="所选菜品照片" ' + (draft.img ? 'src="' + esc(draft.img) + '"' : 'hidden') + '></div>' +
      '<div class="field"><label for="fStall">摊位 *</label>' +
        '<select id="fStall"' + (stallDisabled ? " disabled" : "") + ">" +
          activeStalls().map(({ stall: s, index: i }) =>
            '<option value="' + i + '"' + (Number(draft.stall) === i ? " selected" : "") + ">" + esc(s.name) + "</option>"
          ).join("") +
        "</select></div>" +
      '<div class="field"><label for="fPrice">价格 *</label>' +
        '<input id="fPrice" type="number" min="0.01" step="0.01" inputmode="decimal" value="' +
          esc(draft.price === "" || draft.price == null ? "" : draft.price) + '" placeholder="例如：18.00"></div>' +
      '<div class="field"><label for="fPortion">份量</label>' +
        '<input id="fPortion" value="' + esc(draft.portion || "") + '" placeholder="中份"></div>' +
      '<div class="field"><label>口味标签</label><div class="chips" id="formTastes">' +
        TASTES.map((t) =>
          '<button class="chip' + (ui.formTastes.includes(t) ? " on" : "") + '" type="button" data-form-taste="' + esc(t) + '">' + esc(t) + "</button>"
        ).join("") +
      "</div></div>" +
      '<fieldset class="field recipe-editor"><legend>整锅配方</legend>' +
        '<label for="recipeNames">整锅食材清单</label><textarea id="recipeNames" rows="2" placeholder="例如：牛肉；西红柿；鸡蛋"></textarea><small>用逗号、分号、顿号或换行分开，下面会自动生成用量框。</small><p id="recipeCount" role="status"></p><div id="recipeRows"></div>' +
        '<label>这锅能做几份？<input type="number" min="1" step="1" id="nutServings"></label></fieldset>' +
      '<fieldset id="nutritionEditor" class="field"></fieldset>' +
      '<div class="switch-row">' +
        '<label class="switch-lab"><input type="checkbox" id="fAvailable"' + (draft.available !== false ? " checked" : "") + "> 可用（在售）</label>" +
        '<label class="switch-lab"><input type="checkbox" id="fVerified"' + (draft.verified ? " checked" : "") + "> 已核验</label>" +
      "</div>" +
      '<label class="field">核验日期（勾选已核验后可改）<input type="date" id="fVerifiedAt" max="' + todayKey() + '" value="' + esc(draft.verifiedAt || todayKey()) + '"' + (draft.verified ? "" : " disabled") + '></label>' +
      '<button class="btn btn-block" id="saveDish" type="button">保存</button>' +
      '<button class="btn btn-ghost btn-block" id="cancelDish" type="button" style="margin-top:8px">取消</button>' +
    "</div>";
    $("#fVerified").onchange = () => {
    $("#fVerifiedAt").disabled = !$("#fVerified").checked;
  };
  setupNutritionForm(draft);
  $("#fPhoto").addEventListener("change", async event => {
    const input = event.currentTarget;
    const file = input.files[0];
    if (!file) return;
    const status = $("#photoStatus");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
      status.textContent = "请选择 8 MB 以内的 JPG、PNG 或 WebP 图片。";
      input.value = "";
      return;
    }
    const controls = [input, $("#saveDish"), ...view.querySelectorAll("[data-form-taste]")];
    controls.forEach(control => control.disabled = true);
    status.textContent = "正在准备图片…";
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!input.isConnected || draft !== adminFormDraft) return;
      const scale = Math.min(1, 720 / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      draft.img = canvas.toDataURL("image/jpeg", 0.78);
      const preview = $("#photoPreview");
      preview.src = draft.img;
      preview.hidden = false;
      status.textContent = "预览已更新，点击保存后生效。";
    } catch {
      status.textContent = "无法读取这张图片，请重新选择。";
      input.value = "";
    } finally {
      URL.revokeObjectURL(url);
      controls.forEach(control => control.disabled = false);
    }
  });
}

function readAdminForm() {
  const stallEl = $("#fStall");
  const stall = role.type === "stallOwner"
    ? Number(role.stall)
    : (stallEl ? Number(stallEl.value) : NaN);
  return {
    name: ($("#fName") && $("#fName").value || "").trim(),
    stall: stall,
    priceRaw: ($("#fPrice") && $("#fPrice").value || "").trim(),
    portion: ($("#fPortion") && $("#fPortion").value || "").trim() || "中份",
    tastes: ui.formTastes.slice(),
    ingredients: recipeRows().map(row=>row.name).filter(Boolean),
    available: !!($("#fAvailable") && $("#fAvailable").checked),
    verified: !!($("#fVerified") && $("#fVerified").checked)
  };
}

async function saveAdminDish(editId) {
  const isNew = editId == null || editId === "new";
  const form = readAdminForm();
  const dateInput = $("#fVerifiedAt");
  if (form.verified && (!dateInput.value || !dateInput.reportValidity())) {
    toast("请填写有效的核验日期，最晚可选今天");
    return false;
  }
  if (!form.name || form.priceRaw === "" || form.stall === "" || form.stall == null || Number.isNaN(Number(form.stall))) {
    toast("请填写菜名、摊位和价格");
    return false;
  }
  if (!isValidPrice(form.priceRaw)) {
    toast("价格无效，请填写大于 0 且最多两位小数的金额");
    return false;
  }
  if (!canEditStall(form.stall)) {
    toast("无权操作该摊位");
    return false;
  }
  const price = Number(form.priceRaw);
  const dup = dishes.some((d) =>
    Number(d.stall) === Number(form.stall) &&
    d.name === form.name &&
    (isNew || d.id !== Number(editId))
  );
  if (dup) {
    toast("该摊位已存在同名菜品");
    return false;
  }

  let nutrition;
  try { nutrition = $("#nutritionEditor").readNutrition(); } catch (error) { toast(error.message); return false; }
  const nextDishes = dishes.slice();
  const stamp = nowStamp();
  let unverifiedByIngredients = false;
  if (isNew) {
    const item = {
      id: nextDishId(),
      name: form.name,
      stall: Number(form.stall),
      price: price,
      portion: form.portion,
      img: adminFormDraft.img || "",
      tastes: form.tastes,
      ingredients: form.ingredients,
      available: form.available,
      verified: form.verified,
      verifiedAt: form.verified ? dateInput.value : null,
      updatedAt: stamp,
      ...nutrition
    };
    nextDishes.push(item);
  } else {
    const idx = dishes.findIndex((d) => d.id === Number(editId));
    if (idx < 0) {
      toast("菜品不存在，可能已被删除");
      return false;
    }
    const prev = dishes[idx];
    if (!canEditStall(prev.stall) || !canEditStall(form.stall)) {
      toast("无权操作该摊位");
      return false;
    }
    const ingredientsChanged = !ingredientsEqual(prev.ingredients, form.ingredients);
    let verified = prev.verified;
    let verifiedAt = prev.verifiedAt || null;

    // 普通字段变更不改核验；主动开关才改；已核验后改配料则作废核验
    if (ingredientsChanged && prev.verified) {
      verified = false;
      verifiedAt = null;
      unverifiedByIngredients = true;
    	} else if (form.verified)  {
      verified = true;
      verifiedAt = dateInput.value;
    } else if (!form.verified && prev.verified) {
      verified = false;
      verifiedAt = null;
    }

    nextDishes[idx] = Object.assign(cloneDish(prev), nutrition, {
      img: adminFormDraft.img || "",
      name: form.name,
      stall: Number(form.stall),
      price: price,
      portion: form.portion,
      tastes: form.tastes,
      ingredients: form.ingredients,
      available: form.available,
      verified: verified,
      verifiedAt: verifiedAt,
      updatedAt: stamp
    });
  }

  if (nextDishes.some(d => d.verified && !ingredientsComplete(d))) {
    toast("请先填写食材清单，再标记核验。");
    return false;
  }
  if (!await persistMenu(LS.dishes, nextDishes)) return false;
  dishes.splice(0, dishes.length, ...nextDishes);
  adminFormDraft = null;
  if (unverifiedByIngredients) {
    toast("配料已变更，需重新核验后方可进入推荐");
    setTimeout(() => toast("已保存，菜单将使用最新数据"), 1900);
  } else {
    toast("已保存，菜单将使用最新数据");
  }
  location.hash = "#admin";
  return true;
}

async function toggleDishAvailable(id) {
  const idx = dishes.findIndex((d) => d.id === Number(id));
  if (idx < 0) {
    toast("菜品不存在，可能已被删除");
    return false;
  }
  const d = dishes[idx];
  if (!canEditStall(d.stall)) {
    toast("无权操作该摊位");
    return false;
  }
  const next = d.available === false;
  const updated = Object.assign(cloneDish(d), {
    available: next,
    updatedAt: nowStamp()
  });
  const nextDishes = dishes.slice();
  nextDishes[idx] = updated;
  if (!await persistMenu(LS.dishes, nextDishes)) return false;
  dishes[idx] = updated;
  toast(next ? "已上架" : "已下架，该菜品不再进入推荐");
  renderAdminList();
  return true;
}

async function toggleDishVerified(id) {
  const idx = dishes.findIndex((d) => d.id === Number(id));
  if (idx < 0) {
    toast("菜品不存在，可能已被删除");
    return false;
  }
  const d = dishes[idx];
  if (!canEditStall(d.stall)) {
    toast("无权操作该摊位");
    return false;
  }
  const turnOn = !d.verified;
  const updated = Object.assign(cloneDish(d), {
    verified: turnOn,
    verifiedAt: turnOn ? todayKey() : null,
    updatedAt: nowStamp()
  });
  if (turnOn && !ingredientsComplete(updated)) {
    toast("请先填写食材清单，再标记核验。");
    return false;
  }
  const nextDishes = dishes.slice();
  nextDishes[idx] = updated;
  if (!await persistMenu(LS.dishes, nextDishes)) return false;
  dishes[idx] = updated;
  toast("已保存，菜单将使用最新数据");
  renderAdminList();
  return true;
}

function renderAdminReports() {
  if (needsAdminRolePick()) return renderAdminGate();
  setTab("settings");
  showTop(true);
  ui.adminTab = "reports";
  const sorted = reports.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  view.innerHTML =
    adminHeader("reports") +
    '<p class="desc">上报不会直接改菜单</p>' +
    (sorted.length ? sorted.map((r) => {
      const d = dishById(r.dishId);
      const name = d ? d.name : ("菜品#" + r.dishId);
      const stall = d && STALLS[d.stall] ? STALLS[d.stall].name : "";
      const status = REPORT_STATUS_LABEL[r.status] || r.status;
      const pending = r.status === "pending";
      return '<div class="panel report-card" data-report-id="' + r.id + '">' +
        '<div class="dish-name"><span>' + esc(name) + '</span><span class="status-pill status-' + esc(r.status) + '">' + esc(status) + "</span></div>" +
        '<div class="meta">' + esc(stall) + " · 上报于 " + esc(r.createdAt) + "</div>" +
        '<p class="report-desc">' + esc(r.description) + "</p>" +
        (r.explanation ? '<p class="meta">处理说明：' + esc(r.explanation) + "</p>" : "") +
        (pending && role.type === "admin"
          ? '<div class="field" style="margin-top:10px"><label for="exp-' + r.id + '">处理说明</label>' +
            '<textarea id="exp-' + r.id + '" rows="2" placeholder="说明处理结果">' + esc(r.explanation || "") + "</textarea></div>" +
            '<div class="admin-toolbar">' +
              '<button class="btn btn-soft" type="button" data-resolve="' + r.id + '" data-status="corrected">标记 Corrected</button>' +
              '<button class="btn btn-ghost" type="button" data-resolve="' + r.id + '" data-status="nochange">No change required</button>' +
            "</div>"
          : (pending && role.type === "stallOwner"
            ? '<p class="meta" style="margin-top:8px">仅管理员可处理报告状态。</p>'
            : (r.resolvedAt ? '<div class="meta">处理于 ' + esc(r.resolvedAt) + "</div>" : ""))) +
      "</div>";
    }).join("") : '<div class="empty"><strong>暂无错误报告</strong>用户可在菜品详情页提交。</div>');
}

function submitDishReport(dishId) {
  if (!isLoggedIn()) {
    toast("请先在设置页模拟登录");
    return false;
  }
  const desc = ($("#reportDesc") && $("#reportDesc").value || "").trim();
  ui.reportDesc = desc;
  if (!desc) {
    toast("请填写错误描述");
    return false;
  }
  if (!dishById(dishId)) {
    toast("找不到这道菜");
    return false;
  }
  reports.push({
    id: nextReportId(),
    dishId: Number(dishId),
    description: desc,
    status: "pending",
    explanation: "",
    createdAt: nowStamp(),
    resolvedAt: null
  });
  persistReports();
  ui.reportDesc = "";
  toast("已提交错误报告");
  renderDetail(dishId);
  return true;
}

function resolveReport(reportId, status) {
  if (role.type !== "admin") {
    toast("仅管理员可处理报告");
    return false;
  }
  const r = reports.find((item) => item.id === Number(reportId));
  if (!r || r.status !== "pending") {
    toast("报告不存在或已处理");
    return false;
  }
  const expEl = $("#exp-" + r.id);
  const explanation = (expEl && expEl.value || "").trim();
  if (status === "corrected") {
    const d = dishById(r.dishId);
    if (!d || !d.updatedAt || String(d.updatedAt) < String(r.createdAt)) {
      toast("请先更新菜品数据再标记已更正");
      return false;
    }
  }
  r.status = status;
  r.explanation = explanation;
  r.resolvedAt = nowStamp();
  persistReports();
  toast(status === "corrected" ? "已标记为 Corrected" : "已标记为 No change required");
  renderAdminReports();
  return true;
}


function todayKey() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function todayLogs() {
  const key = todayKey();
  return logs.filter((item) => item.day === key);
}
/* 当前选中的日期，空字符串表示“今天” */
function activeDay() {
  return ui.day || todayKey();
}
function dayLogs() {
  const key = activeDay();
  return logs.filter((item) => item.day === key);
}
function isTodaySelected() {
  return activeDay() === todayKey();
}
function sumKcal(list) {
  return list.reduce((n, item) => n + (item.kcal || 0), 0);
}
function sumMacro(list, key) {
  return list.reduce((n, item) => n + (item[key] || 0), 0);
}
function mealName(id) {
  const found = MEALS.find((m) => m.id === id);
  return found ? found.name : "加餐";
}
function dishById(id) {
  return DISHES.find((d) => d.id === id);
}

/* 按热量目标估算三大营养素日上限（演示用） */
function macroGoals() {
  return {
    protein: Math.round(goal * 0.2 / 4),
    carb: Math.round(goal * 0.5 / 4),
    fat: Math.round(goal * 0.3 / 9)
  };
}

function greeting() {
  const h = new Date().getHours();
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

/* ---------- 主题 ---------- */
function applyTheme(theme) {
  const next = theme === "health" ? "health" : "warm";
  document.documentElement.dataset.theme = next;
  $("#themeLabel").textContent = next === "health" ? "健康" : "普通";
  $("#themeToggle").setAttribute("aria-checked", next === "health" ? "true" : "false");
  $("#greetHi").textContent = greeting() + (next === "health" ? " · 轻负担" : "");
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "health" ? "warm" : "health";
  save(LS.theme, next);
  applyTheme(next);
  const recommendations = $("#homeRecommendations");
  if (recommendations) recommendations.innerHTML = homeRecommendationHtml();
  toast(next === "health" ? "已切换到健康主题" : "已切换到普通主题");
}

/* ---------- REQ-1.4 收藏与反馈 ---------- */
let personal = PersonalRecords.empty();
let personalError = "";
let demoActive = PersonalApi.active();
let personalRequest = 0;
let personalSession = 0;
let personalSaving = false;

async function readPersonal() {
  const request = ++personalRequest;
  personalError = "";
  personal = PersonalRecords.empty();
  if (!demoActive) return true;
  try {
    const saved = await PersonalApi.read();
    if (request !== personalRequest) return false;
    personal = saved;
  } catch (error) {
    if (request !== personalRequest) return false;
    personalError = error.message;
  }
  return true;
}

function setDemo(active) {
  try {
    if (active) sessionStorage.setItem(PersonalApi.sessionKey, "yes");
    else sessionStorage.removeItem(PersonalApi.sessionKey);
  } catch (_) { toast("无法进入试用模式，请检查浏览器存储设置。"); return; }
  demoActive = PersonalApi.active();
  personalSession++;
  ui.feedbackDrafts = {};
  if (!active) view.innerHTML = '<p class="desc">已退出试用模式。</p>';
  const pending = route();
  toast(active ? "已进入试用模式" : "已退出试用模式");
  return pending;
}

/* ---------- REQ-1.1 账户 ---------- */
function updateGreetName() {
  const el = $(".greet-name");
  if (el) el.textContent = Account.current() || "同学";
}

// 登录、注册、退出后：重新读取该账号的数据，作废进行中的个人记录请求。
function onAccountChange() {
  loadUserData();
  demoActive = PersonalApi.active();
  personalSession++;
  ui.mealDraft = "";
  ui.feedbackDrafts = {};
  ui.selectedTastes = [];
  ui.kw = "";
  ui.mealQuery = "";
  ui.mealRan = false;
  ui.mealResult = null;
  ui.mealError = "";
  ui.recognized = "";
  ui.aiText = "";
  ui.aiHits = null;
  updateGreetName();
}
Account.onChange(onAccountChange);

function renderAccount() {
  setTab("settings");
  showTop(true);
  const name = Account.current();
  if (name) {
    view.innerHTML = '<h1 class="h1">我的账号</h1><div class="setting-block"><p>当前账号：<strong>' + esc(name) + '</strong></p>' +
      '<p class="desc">偏好、饮食记录与收藏按当前账号独立保存。</p>' +
      '<button class="btn btn-ghost btn-block" type="button" id="logoutBtn">退出登录</button></div>';
    return;
  }
  view.innerHTML = '<h1 class="h1">登录 / 注册</h1>' +
    '<form id="account-form" class="setting-block" novalidate>' +
      '<div class="field"><label for="accName">用户名</label><input id="accName" autocomplete="username" maxlength="' + Account.NAME_MAX + '" placeholder="' + Account.NAME_MIN + '–' + Account.NAME_MAX + ' 个字符，中英文、数字或下划线"></div>' +
      '<div class="field"><label for="accPassword">密码</label><input id="accPassword" type="password" autocomplete="current-password" maxlength="' + Account.PASSWORD_MAX + '" placeholder="至少 ' + Account.PASSWORD_MIN + ' 位"></div>' +
      '<p id="accError" class="desc" role="alert"></p>' +
      '<button class="btn btn-block" type="submit" value="login">登录</button>' +
      '<button class="btn btn-soft btn-block" type="submit" value="register">注册新账号</button>' +
    '</form>' +
    '<p class="desc">登录后，偏好与记录将按账号独立保存。</p>';
}

async function changePersonal(action, id, value) {
  if (!demoActive) { toast("请登录后使用收藏与反馈"); return false; }
  if (personalSaving) return false;
  personalSaving = true;
  const session = personalSession;
  document.querySelectorAll("[data-personal]").forEach(button => { button.disabled = true; });
  try {
    const saved = await PersonalApi.change(action, id, value, () => session === personalSession);
    if (session !== personalSession) return false;
    personalRequest++;
    personal = saved;
    personalError = "";
    return true;
  } catch (error) {
    if (session === personalSession) toast(error.message);
    return false;
  } finally {
    personalSaving = false;
    document.querySelectorAll("[data-personal]").forEach(button => { button.disabled = false; });
  }
}

function personalPanel(d) {
  if (!demoActive) return '<section class="panel"><h2>收藏与反馈</h2><p class="desc">登录后可使用收藏与反馈功能。</p><a class="btn" href="#account">登录 / 注册</a> <a class="btn btn-soft" href="#favorites">前往收藏与反馈</a></section>';
  if (personalError) return '<div class="panel" role="alert">' + esc(personalError) + '</div>';
  const favorite = personal.favorites.includes(d.id);
  const item = personal.feedback[d.id] || { mark: "", text: "" };
  const name = Account.current();
  // 保留未保存的文字。
  const draft = ui.feedbackDrafts[d.id] ?? item.text;
  return '<section class="panel personal-panel"><h2>收藏与反馈</h2>' +
    '<p class="desc">' + (name ? '账号 ' + esc(name) : '试用模式 · 记录对本设备的其他使用者可见') + ' · 收藏不代表点赞。</p>' +
    '<div class="personal-actions"><button class="btn btn-soft" type="button" data-personal="' + (favorite ? 'unfavorite' : 'favorite') + '" data-id="' + d.id + '" aria-pressed="' + favorite + '">' + (favorite ? '取消收藏' : '收藏这道菜') + '</button>' +
    ['like', 'not-interested'].map((mark) => '<button class="chip' + (item.mark === mark ? ' on' : '') + '" type="button" data-personal="mark" data-value="' + mark + '" data-id="' + d.id + '" aria-pressed="' + (item.mark === mark) + '">' + (mark === 'like' ? '点赞' : '不感兴趣') + '</button>').join('') + '</div>' +
    '<p class="meta">再次点击所选标记可撤销；标记仅影响口味同分菜品的顺序。</p>' +
    '<div class="field"><label for="feedbackText">文字反馈（可选，最多 200 字符，不参与排序）</label>' +
    '<textarea id="feedbackText" rows="3" data-dish-id="' + d.id + '" aria-describedby="feedbackCount">' + esc(draft) + '</textarea>' +
    '<span id="feedbackCount" class="meta">' + PersonalRecords.textLength(draft) + ' / 200</span></div>' +
    '<div class="personal-actions"><button class="btn" type="button" data-personal="text" data-id="' + d.id + '">保存文字反馈</button>' +
    '<button class="btn btn-ghost" type="button" data-personal="clear-feedback" data-id="' + d.id + '">清除全部反馈</button></div></section>';
}

function renderFavorites() {
  setTab("favorites");
  showTop(true);
  let html = '<h1 class="h1">收藏与反馈</h1>' + menuNotice();
  if (!demoActive) {
    view.innerHTML = html + '<div class="panel"><h2>请登录后使用</h2><p class="desc">登录后可使用收藏与反馈功能，也可先进入试用模式。</p><a class="btn" href="#account">登录 / 注册</a> <button class="btn btn-soft" type="button" id="startPersonalDemo">进入试用模式</button></div>';
    return;
  }
  html += PersonalApi.loggedIn()
    ? '<p class="desc">账号 ' + esc(Account.current()) + ' · ' + personal.favorites.length + ' / 20 项收藏</p>'
    : '<p class="desc">试用模式 · 记录对本设备的其他使用者可见 · 已收藏 ' + personal.favorites.length + ' / 20</p><button class="btn btn-ghost" type="button" id="stopPersonalDemo">退出试用模式</button>';
  if (personalError) { view.innerHTML = html + '<p role="alert">' + esc(personalError) + '</p>'; return; }
  function recordCard(id, isFavorite) {
    const d = dishById(id);
    const item = personal.feedback[id] || { mark: "", text: "" };
    const title = d ? '<a href="#dish/' + id + '"><strong>' + esc(d.name) + '</strong></a>' : '<strong>菜品 #' + id + ' 已不在菜单中</strong>';
    const info = d ? esc(STALLS[d.stall].name) + ' · ' + (Number.isFinite(d.price) ? formatMopAmount(d.price) : '价格待确认') + ' · ' + esc(dishStatus(d)) : '保留原记录，菜品缺失时无法修改。';
    return '<article class="panel personal-record">' + title + '<p class="meta">' + info + '</p>' +
      '<p>' + (item.mark === 'like' ? '已点赞' : item.mark === 'not-interested' ? '不感兴趣' : '未标记') + '</p>' +
      (item.text ? '<p class="feedback-copy">' + esc(item.text) + '</p>' : '') +
      (d ? '<div class="personal-actions"><a class="btn btn-soft" href="#dish/' + id + '">查看与编辑</a>' +
        (isFavorite ? '<button class="btn btn-ghost" type="button" data-personal="unfavorite" data-id="' + id + '">取消收藏</button>' : '') +
        (personal.feedback[id] ? '<button class="btn btn-ghost" type="button" data-personal="clear-feedback" data-id="' + id + '">清除全部反馈</button>' : '') + '</div>' : '') +
      '</article>';
  }
  html += '<div class="section-head"><h2>我的收藏</h2><a href="#menu">浏览菜单</a></div>' +
    (personal.favorites.length ? personal.favorites.map((id) => recordCard(id, true)).join('') : '<div class="empty"><strong>还没有收藏</strong>进入菜品详情，收藏想再次查看的菜。</div>');
  const others = Object.keys(personal.feedback).map(Number).filter((id) => !personal.favorites.includes(id));
  html += '<div class="section-head"><h2>其他菜品反馈</h2></div>' +
    (others.length ? others.map((id) => recordCard(id, false)).join('') : '<p class="desc">暂无其他反馈。取消收藏不会删除反馈。</p>');
  view.innerHTML = html;
}

/* ---------- 推荐逻辑 ---------- */
function visibleDishes(limit = 5) {
  const kw = ui.kw.trim();
  const dishes = DISHES.filter(d => servesDish(d) &&
    (!kw || d.name.includes(kw) || STALLS[d.stall].name.includes(kw)) &&
    (!ui.taste || d.tastes.includes(ui.taste)));
  const tastes = ui.selectedTastes.length ? ui.selectedTastes : prefs.tastes;
  if (limit === Infinity) {
    return rankDishes(dishes.filter(d =>
      (!prefs.budget || (Number.isFinite(d.price) && d.price >= 0 && d.price <= Number(prefs.budget))) &&
      (!prefs.excluded.length || (ingredientsComplete(d) && !dishHasExcluded(d, prefs.excluded)))), tastes, personal);
  }
  return getRecommendation(dishes, {
    maxBudget: prefs.budget, excludeIngredients: prefs.excluded, preferredTastes: tastes
  }, personal).list;
}

let menuMock = false;
let menuError = "";

function menuNotice() {
  const text = menuError || (menuMock ? "演示菜单：菜品、价格、供应及核验状态均为模拟。" : "");
  return '<p class="desc" role="status">' + esc(text) + '</p><button class="btn btn-soft" type="button" id="refreshMenu">刷新菜单</button>';
}

function dishStatus(d) {
  return (!servesDish(d) ? "摊位已停用" : d.available === true ? "可售" : d.available === false ? "暂不可售" : "可售状态待确认") +
    " · " + (ingredientsComplete(d) ? "食材已核验" : "食材待核验");
}

function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 1800);
}

function setTab(name) {
  document.querySelectorAll(".tabbar a").forEach((a) => {
    const on = a.dataset.tab === name;
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

function showTop(show) {
  topBar.classList.toggle("is-hidden", !show);
}

/* 本周 7 天（含今天）热量汇总，用于统计柱状图 */
function weekSeries() {
  const days = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    const kcal = sumKcal(logs.filter((item) => item.day === key));
    days.push({
      key,
      label: WEEK_LABELS[d.getDay()],
      num: d.getDate(),
      kcal,
      today: i === 0
    });
  }
  return days;
}

/* ---------- 页面渲染 ---------- */
function homeRecommendationHtml() {
  const filters = { maxBudget: prefs.budget, excludeIngredients: prefs.excluded, preferredTastes: prefs.tastes };
  // 偏好学习：根据点赞、收藏、不感兴趣和近 14 天饮食记录调整排序；没有任何记录时不影响结果
  const profile = MealQuery.tasteProfile(DISHES, personal, logs, todayKey());
  const options = { strategies: ["taste", "preference"], ctx: { profile } };
  if (document.documentElement.dataset.theme === "health") {
    const today = todayLogs();
    options.strategies = ["taste", "nutrition_gap", "preference"];
    options.ctx = { goal, profile, remaining: {
      kcal: today.some(item=>item.kcal === null) ? null : Math.max(0, goal - sumKcal(today)),
      protein: today.some(item=>item.protein === null) ? null : Math.max(0, macroGoals().protein - sumMacro(today, "protein"))
    } };
  }
  const { list } = getRecommendation(DISHES.filter(servesDish), filters, personal, options);
  return list.map(dish => dishCard(dish, dish.reason)).join("") || '<p>当前偏好下暂无推荐。可在菜单筛选中调整条件。</p>';
}

function renderHome(menu = false) {
  if (menu) return renderMenu();
  setTab("home"); showTop(true);
  view.innerHTML = '<section class="single-card"><h1>今天想吃什么？</h1><form id="single-form">'+
    '<label for="mealQuery">预算、口味或忌口</label><textarea id="mealQuery" placeholder="15 澳门元以内，低脂，不要香菜">'+esc(ui.mealDraft || "")+'</textarea>'+
    '<button class="btn">帮我配一餐</button><small>规则配餐 · 演示菜单</small></form></section>'+
    mealResultHtml()+'<div class="section-head"><h2>今日菜品</h2><a href="#menu">查看全部</a></div>'+
    '<div class="list" id="homeRecommendations">'+homeRecommendationHtml()+'</div>'+
    '<a class="week-entry" href="#weekly"><strong>本周餐单</strong><span>安排一周三餐 ↗</span></a>';
}

function mealResultHtml() {
  if (!ui.mealRan) return "";
  if (ui.mealError) {
    return '<div class="meal-empty"><strong>暂无匹配套餐</strong>' + esc(ui.mealError) + (ui.recognized ? "<p>已识别 · " + esc(ui.recognized) + "</p>" : "") + "</div>";
  }
  const r = ui.mealResult;
  if (!r || !r.ok) return "";
  const tags = [];
  if (r.parsed.budget != null) tags.push("预算 " + formatMopAmount(r.parsed.budget));
  r.parsed.labels.forEach((l) => tags.push(l));
  r.parsed.excluded.forEach((e) => tags.push("忌口 " + e));
  return '<div class="meal-result">' +
    '<h3>为你配好一餐 <small class="meta">规则配餐</small></h3>' +
    (tags.length ? '<div class="meal-parsed">' + tags.map((t) => '<span class="tag">' + esc(t) + "</span>").join("") + "</div>" : "") +
    '<div class="meal-summary">' +
      "<span>套餐总价 <strong>" + formatMopAmount(r.total) + "</strong></span>" +
      (r.dishes.some(d=>!Number.isFinite(d.kcal)) ? "<span>套餐营养待补充</span>" : "<span>约 " + r.nutrition.kcal + " kcal</span>" +
      "<span>P" + Math.round(r.nutrition.protein) + " g · C" + Math.round(r.nutrition.carb) + " g · F" + Math.round(r.nutrition.fat) + " g</span>") +
    "</div>" +
    r.dishes.map((d) =>
      '<a class="meal-result-item" href="#dish/' + d.id + '">' +
        '<img src="' + esc(dishImgSrc(d)) + '" alt="' + esc(d.name) + '">' +
        '<div><div class="name">' + esc(d.name) + "</div>" +
        '<div class="meta">' + esc(STALLS[d.stall].name) + " · " + formatMopAmount(d.price) +
          (ingredientsComplete(d) ? "" : " · 食材待确认") + "</div></div></a>"
    ).join("") +
    '<div class="meal-reason-box"><strong>推荐理由</strong><br>' + esc(r.reason) + "</div>" +
  "</div>";
}

function renderMenu() {
  setTab("menu"); showTop(true);
  const list = visibleDishes(Infinity);
  view.innerHTML = '<h1 class="h1">菜单</h1>' +
    '<div class="search"><input id="kw" placeholder="搜菜名或摊位，例如白切鸡" value="' + esc(ui.kw) + '" aria-label="搜索菜名或摊位">' +
      '<button class="btn" id="doSearch" type="button">搜索</button></div>' +
     '<p class="desc">标签可多选，匹配越多越靠前。预算与忌口始终生效。</p><button class="btn btn-soft" type="button" data-open-onboarding>筛选 · 口味与忌口</button><div class="chips" role="list">' +
      '<button class="chip' + (!(ui.selectedTastes || []).length ? " on" : "") + '" data-taste="" type="button">使用已保存偏好</button>' +
      TASTES.filter(t => DISHES.some(d => d.tastes.includes(t))).map((t) => '<button class="chip' + ((ui.selectedTastes || []).includes(t) ? " on" : "") + '" data-taste="' + esc(t) + '" type="button">' + esc(t) + "</button>").join("") +
    "</div>" +
    '<div class="list">' + (list.map(dish => dishCard(dish)).join("") || '<p>暂无匹配菜品</p>') + '</div>';
}

function macroMini(cls, left, goalVal, label) {
  const used = Math.max(0, goalVal - left);
  const p = goalVal ? Math.min(100, Math.round(used / goalVal * 100)) : 0;
  return '<div class="macro-card ' + cls + '">' +
    '<div class="m-val">' + left + '<span class="m-unit">g</span></div>' +
    '<div class="m-label">' + label + "剩余</div>" +
    '<div class="macro-arc"><i style="--p:' + p + '%"></i></div></div>';
}

// 卡片上的推荐理由：去掉无信息量的“符合当前筛选条件”，分号改为间隔点，便于扫读。
function cardReason(reason) {
  return String(reason || "").replace(/^符合当前筛选条件；?/, "").replace(/；/g, " · ");
}

function dishCard(d, reason = "") {
  const badges =
    (!d.available ? '<span class="badge badge-off">暂不可售</span>' : "") +
    (!ingredientsComplete(d) ? '<span class="badge badge-unverified">食材待确认</span>' : "");
  return '<a class="card dish' + (d.available ? "" : " is-unavailable") + '" href="#dish/' + d.id + '">' +
    '<div class="dish-media">' +
      (badges ? '<div class="dish-badges">' + badges + "</div>" : "") +
      '<img class="dish-thumb" src="' + esc(dishImgSrc(d)) + '" alt="' + esc(d.name) + '">' +
    "</div>" +
    '<div class="dish-body">' +
      '<div class="dish-name"><span>' + esc(d.name) + '</span><span class="price">MOP ' + formatPrice(d.price) + "</span></div>" +
      '<div class="meta">' + esc(STALLS[d.stall].name) + " · " + esc(d.portion) + "</div>" +
      (cardReason(reason) ? '<div class="reason">' + esc(cardReason(reason)) + '</div>' : '') +
    "</div></a>";
}

function renderDetail(id) {
  setTab("home");
  showTop(false);
  const d = dishById(id);
  if (!d) {
    showTop(true);
    view.innerHTML = '<a class="btn btn-ghost" href="#home" style="margin-bottom:12px">返回首页</a><div class="empty"><strong>找不到这道菜</strong>请回到首页重新选择。</div>';
    return;
  }
  const factor = ui.factor;
  const kcal = Math.round(d.kcal * factor);
  const protein = Math.round(d.protein * factor);
  const fat = Math.round(d.fat * factor);
  const carb = Math.round(d.carb * factor);
  // 圆环按「相对一份标准」展示，便于看份量变化
  const ringPct = Math.min(100, Math.round(factor / 2 * 100));
  const maxP = Math.round(d.protein * 2) || 1;
  const maxC = Math.round(d.carb * 2) || 1;
  const maxF = Math.round(d.fat * 2) || 1;

  const verifyText = ingredientsComplete(d) ? (d.verifiedAt || "未记录") : "未核验";
  const availText = !servesDish(d) ? "摊位已停用" : d.available ? "在售" : "暂不可售";

  view.innerHTML =
    '<div class="detail-page">' +
      '<div class="detail-hero">' +
        '<img src="' + esc(dishImgSrc(d)) + '" alt="' + esc(d.name) + '">' +
        '<div class="veil"></div>' +
        '<a class="back-fab" href="#home" aria-label="返回首页">←</a>' +
      "</div>" +
      '<div class="detail-sheet">' +
        '<h1 class="detail-title">' + esc(d.name) + "</h1>" +
        '<p class="detail-sub">' + esc(STALLS[d.stall].name) + " · " + esc(d.portion) + " · MOP " + formatPrice(d.price) + "</p>" +
        '<p class="meta">演示菜单 · 模拟数据</p>' +
        '<div class="tags" style="margin-bottom:14px">' + d.tastes.map((t) => '<span class="tag">' + esc(t) + "</span>").join("") + "</div>" +
        '<div class="panel detail-info">' +
          '<div class="meta">配料：' + (ingredientsComplete(d) ? esc(d.ingredients.join("、")) : "食材待确认") + "</div>" +
          '<div class="meta">是否可用：' + esc(availText) + "</div>" +
          '<div class="meta">核验日期：' + esc(verifyText) + "</div>" +
        "</div>" +
        (Number.isFinite(d.kcal) ? '<div class="nutri-card">' +
          '<div class="ring-light" style="--p:' + ringPct + '"><div class="inner"><b>' + (d.nutritionSource === "ai" ? "≈" : "") + kcal + "</b><small>kcal</small></div></div>" +
          '<div class="nutri-side">' +
            '<div class="unit">当前份量估算</div><div class="big">' + portionLabel(factor) + "</div>" +
            barRow("蛋白质", protein, maxP) +
            barRow("碳水", carb, maxC) +
            barRow("脂肪", fat, maxF) +
          "</div>" +
        "</div>" : "") +
        '<p class="panel">' + nutritionLabel(d) + (d.nutritionSource === "ai" ? " · " + kcalText(d,factor) + "，按常见份量估算，实际用油量会影响结果。" : "") + "</p>" +
        '<div class="stepper">' +
          '<button type="button" id="minus" aria-label="减少份量">−</button>' +
          '<div class="grow">' + portionLabel(factor) + "</div>" +
          '<button type="button" id="plus" aria-label="增加份量">+</button>' +
        "</div>" +
        '<div class="meal-pick">' + MEALS.map((m) =>
          '<button class="chip' + (ui.meal === m.id ? " on" : "") + '" data-meal="' + m.id + '" type="button">' + m.name + "</button>"
        ).join("") + "</div>" +
        '<button class="btn btn-block" id="addLog" type="button">记入今日' + mealName(ui.meal) + "</button>" +
        '<div class="panel report-box">' +
          '<strong>报告菜单错误</strong>' +
          '<p class="meta" style="margin:6px 0 10px">当前菜品：' + esc(d.name) + " · " + esc(STALLS[d.stall].name) + "</p>" +
          (isLoggedIn()
            ? '<div class="field"><label for="reportDesc">错误描述</label>' +
              '<textarea id="reportDesc" rows="3" placeholder="例如：价格已涨到 MOP 22 / 配料少了花生">' + esc(ui.reportDesc) + "</textarea></div>" +
              '<button class="btn btn-ghost btn-block" id="submitReport" type="button">提交错误报告</button>'
            : '<p class="meta">请先在设置页模拟登录后再上报。</p>') +
        "</div>" +
      "</div>" +
    "</div>";
  view.innerHTML += personalPanel(d);
}

function barRow(label, val, max) {
  const p = Math.min(100, Math.round(val / max * 100));
  return '<div class="bar-row"><div class="lbl"><span>' + label + "</span><span>" + val + "g</span></div>" +
    '<div class="track"><i style="--p:' + p + '%"></i></div></div>';
}

function portionLabel(factor) {
  if (factor === 0.5) return "半份";
  if (factor === 1.5) return "一份半";
  if (factor === 2) return "两份";
  return "一份";
}

function renderStats() {
  setTab("stats");
  showTop(true);
  const list = todayLogs();
  const pending = list.filter(row=>!Number.isFinite(row.kcal)).length;
  const eaten = sumKcal(list);
  const pct = goal ? Math.min(100, Math.round(eaten / goal * 100)) : 0;
  const left = goal - eaten;
  const week = weekSeries();
  const maxWeek = Math.max(goal, ...week.map((d) => d.kcal), 1);

  const groups = MEALS.map((m) => {
    const items = list.filter((item) => item.meal === m.id);
    const total = sumKcal(items);
    const body = items.length ? items.map((item) =>
      '<div class="log-item"><div><div>' + esc(item.name) + "</div><div class=\"meta\">" + esc(item.portionText) + "</div></div>" +
      "<div>" + kcalText(item) + (item.nutritionSource && item.nutritionSource !== "ai" && item.kcal != null ? " · "+nutritionLabel(item) : "") + ' <button type="button" data-del="' + item.uid + '">移除</button></div></div>'
    ).join("") : '<div class="meta" style="padding:6px 0">还没有记录</div>';
    return '<section class="meal-card"><h3><span>' + m.name + '</span><span>' + (items.some(i=>i.kcal === null) ? "已知 " : "") + total + " kcal</span></h3>" + body + "</section>";
  }).join("");

  view.innerHTML =
    '<h1 class="h1">营养记录</h1><a class="btn btn-soft" href="#ai">AI 录入</a><p class="desc">' + todayKey() + " · 只统计你记入的菜" + (list.some(i=>i.nutritionSource === "ai") ? "；AI 估算按范围中点计入合计" : "") + "</p>" +
    '<section class="stat-hero">' +
      '<div class="top-line"><b>' + (pending ? "已知 " : "") + eaten + '</b><span>目标 ' + goal + " kcal</span></div>" +
      '<div class="progress"><i style="--p:' + pct + '%"></i></div>' +
      '<div class="meta">' + (pending ? "另有 "+pending+" 条记录营养待补充" : left >= 0 ? "还剩约 " + left + " kcal" : "已超出约 " + (-left) + " kcal") + " · " + pct + "%</div>" +
    "</section>" +
    '<div class="section-head"><h2>近 7 天</h2></div>' +
    '<div class="panel" style="padding-bottom:12px">' +
      '<div class="week-chart">' +
        week.map((d) => {
          const h = Math.max(8, Math.round(d.kcal / maxWeek * 92));
          return '<div class="col"><div class="bar' + (d.today ? " on" : "") + '" style="height:' + h + 'px" title="' + d.kcal + ' kcal"></div><span>' + d.label + "</span></div>";
        }).join("") +
      "</div></div>" +
    '<p class="panel">今日已记入 · 蛋白质 ' + sumMacro(list,'protein') + ' g · 碳水 ' + sumMacro(list,'carb') + ' g · 脂肪 ' + sumMacro(list,'fat') + ' g</p>' + groups +
    (list.length ? '<button class="btn btn-ghost btn-block" id="clearToday" type="button">清空今日记录</button>' : "");
}

function renderAi() {
  setTab("ai");
  showTop(true);
  const hits = ui.aiHits;
  let result = "";
  if (hits) {
    result = hits.length
      ? '<div class="panel"><strong style="display:block;margin-bottom:4px">识别到这些菜</strong>' + hits.map((d) =>
          '<div class="ai-hit"><div><div>' + esc(d.name) + '</div><div class="meta">约 ' + kcalText(d) + " · " + esc(STALLS[d.stall].name) + "</div></div>" +
          '<button class="btn btn-soft" type="button" data-add="' + d.id + '">记入</button></div>'
        ).join("") + "</div>"
      : '<div class="empty"><strong>没有对上菜单</strong>请写出完整菜名，例如「白切鸡饭」。</div>';
  }

  const modes = [
    { id: "food", label: "扫菜品", path: "M4 7h16M4 12h10M4 17h14" },
    { id: "qr", label: "二维码", path: "M5 5h6v6H5zM13 5h6v6h-6zM5 13h6v6H5zM13 13h2v2h-2zM17 17h2v2h-2z" },
    { id: "label", label: "配料表", path: "M6 4h12v16H6zM9 8h6M9 12h6M9 16h4" },
    { id: "nutri", label: "营养素", path: "M12 4v16M6 10l6-4 6 4M6 14l6 4 6-4" }
  ];

  view.innerHTML =
    '<h1 class="h1">AI 录入</h1>' +
    '<p class="desc">浏览器内按菜名匹配菜单，不上传服务器。</p>' +
    '<div class="scan-frame">' +
      '<img src="assets/qingshi.jpg" alt="扫描示意">' +
      '<div class="scan-corners"><span class="tl"></span><span class="tr"></span><span class="bl"></span><span class="br"></span></div>' +
      '<div class="scan-line"></div>' +
    "</div>" +
    '<div class="scan-modes">' +
      modes.map((m) =>
        '<button class="scan-mode' + (ui.aiMode === m.id ? " on" : "") + '" type="button" data-aimode="' + m.id + '">' +
          '<span class="ico"><svg viewBox="0 0 24 24"><path d="' + m.path + '"/></svg></span>' +
          esc(m.label) + "</button>"
      ).join("") +
    "</div>" +
    '<div class="panel"><div class="field"><label for="aiText">说说吃了什么</label>' +
      '<textarea id="aiText" rows="3" placeholder="例如：午餐吃了白切鸡饭和醋溜土豆丝">' + esc(ui.aiText) + "</textarea></div>" +
      '<div class="chips">' +
        ["午餐 白切鸡饭", "晚餐 红烧牛肉面", "加餐 牛油果鸡胸沙拉"].map((s) =>
          '<button class="chip" type="button" data-sample="' + esc(s) + '">' + esc(s) + "</button>"
        ).join("") +
      "</div>" +
      '<div class="meal-pick" style="margin-top:8px">' + MEALS.map((m) =>
        '<button class="chip' + (ui.meal === m.id ? " on" : "") + '" data-meal="' + m.id + '" type="button">' + m.name + "</button>"
      ).join("") + "</div>" +
      '<button class="btn btn-block" id="parseAi" type="button">识别并计算热量</button></div>' +
    result;
}

function renderSettings() {
  setTab("settings");
  showTop(true);
  view.innerHTML =
    '<h1 class="h1">设置</h1>' +
    '<div class="setting-block"><strong>账号</strong><p class="desc">' +
      (Account.current() ? '当前账号：' + esc(Account.current()) : '未登录') + '</p>' +
      '<a class="btn btn-soft btn-block" href="#account">' + (Account.current() ? '管理账号' : '登录 / 注册') + '</a></div>' +
    (window.sharedMenuMode === "student" ? "" : '<a class="btn btn-block" href="#admin">进入菜单管理</a>') +
    '<button class="btn btn-soft" type="button" data-open-onboarding>调整我的偏好</button><p class="desc">口味和忌口点选即保存；热量目标和预算需点击下方按钮保存。</p>' +
    '<div class="setting-block"><div class="field"><label for="goal">每日热量目标（kcal）</label>' +
      '<input id="goal" type="number" min="800" max="4000" value="' + esc(goal) + '"></div>' +
      '<div class="field"><label for="budget">单份预算上限（MOP，可空）</label>' +
      '<input id="budget" type="number" min="1" max="999" placeholder="不限制" value="' + esc(prefs.budget) + '"></div>' +
      '<button class="btn btn-block" id="saveGoal" type="button">保存偏好与目标</button></div>' +
    '<div class="setting-block"><strong>喜欢的口味</strong><div class="chips">' +
      TASTES.map((t) => '<button class="chip' + (prefs.tastes.includes(t) ? " on" : "") + '" data-pref="' + esc(t) + '" type="button">' + esc(t) + "</button>").join("") +
    "</div></div>" +
    '<div class="setting-block"><strong>忌口食材</strong><div class="chips">' +
      EXCLUDES.map((t) => '<button class="chip' + (prefs.excluded.includes(t) ? " on" : "") + '" data-ex="' + esc(t) + '" type="button">' + esc(t) + "</button>").join("") +
    '</div><div class="meta" style="margin-top:8px">含这些食材的菜不会出现在首页。</div></div>' +
    '<div class="setting-block"><strong>主题配色</strong>' +
      '<p class="desc" style="margin-bottom:10px">普通为米白 + 暖橙；健康为浅绿 + 鲜绿。也可点顶部开关。</p>' +
      '<button class="btn btn-block" id="themeFromSettings" type="button">切换到' +
      (document.documentElement.dataset.theme === "health" ? "普通主题" : "健康主题") + "</button></div>";
}

let currentDish = null;
let routeRequest = 0;

async function route() {
  const ticket = mealLoading.start();
  try {
    await renderRoute();
    const images = Array.from(view.querySelectorAll("img[src]")).filter(img => img.getBoundingClientRect().top < innerHeight);
    await Promise.all(images.map(img => img.decode()));
    mealLoading.finish(ticket, !!menuError);
  } catch (error) {
    mealLoading.finish(ticket, true);
    console.error(error);
  }
}

async function renderRoute() {
  const request = ++routeRequest;
  const [menu, records] = await Promise.allSettled([MenuApi.read(), readPersonal()]);
  if (request !== routeRequest || records.value !== true) return;
  menuError = "";
  if (menu.status === "fulfilled") {
    STALLS.splice(0, STALLS.length, ...menu.value.stalls);
    const rows = menu.value.dishes.map(dish => {
      if (dish.verified && !ingredientsComplete(dish)) dish = { ...dish, verified: false, verifiedAt: null };
      // The old add-dish form assigned this exact tuple to every custom dish.
      if (dish.id > 13 && !dish.nutritionSource && dish.kcal === 400 && dish.protein === 20 && dish.fat === 12 && dish.carb === 40)
        return {...dish, nutritionSource:"pending", kcal:null, protein:null, carb:null, fat:null};
      return dish;
    });
    DISHES.splice(0, DISHES.length, ...rows);
    menuVersion = menu.value.version;
    menuMock = menu.value.mock === true;
  } else {
    menuError = "菜单读取失败，请重试。收藏与反馈记录未删除。";
  }
  const hash = (location.hash || "#home").slice(1);
  if (window.sharedMenuMode === "student" && hash.startsWith("admin")) {
    view.innerHTML = '<p class="panel">菜单由服务电脑上的管理员维护。</p><a href="#home">返回首页</a>';
    return;
  }
  if (menuError && (window.sharedMenuMode || hash === "home" || hash === "menu" || hash === "favorites" || hash.startsWith("dish/"))) {
    showTop(true);
    view.innerHTML = menuNotice();
    return;
  }
  // 重新触发进入动画
  view.style.animation = "none";
  void view.offsetWidth;
  view.style.animation = "";

  if (hash.startsWith("dish/")) {
    const id = Number(hash.split("/")[1]);
    if (currentDish !== id) {
      ui.factor = 1;
      currentDish = id;
    }
    renderDetail(id);
    return;
  }
  currentDish = null;
  if (hash === "weekly") {
  setTab("home");
  showTop(false);
  return Weekly.open();
}
  if (hash === "admin" || hash === "admin/") {
    adminFormDraft = null;
    return renderAdminList();
  }
  if (hash === "admin/stalls") return renderStallManager();
  if (hash === "admin/reports") {
    adminFormDraft = null;
    return renderAdminReports();
  }
  if (hash === "admin/new") {
    if (!adminFormDraft || adminFormDraft.id != null) {
      adminFormDraft = null;
    }
    return renderAdminForm("new");
  }
  if (hash.startsWith("admin/edit/")) {
    const id = Number(hash.split("/")[2]);
    if (!adminFormDraft || adminFormDraft.id !== id) {
      adminFormDraft = null;
    }
    return renderAdminForm(id);
  }

  adminFormDraft = null;
  if (hash === "favorites") return renderFavorites();
  if (hash === "menu") return renderHome(true);
  if (hash === "stats") return renderStats();
  if (hash === "ai") return renderAi();
  if (hash === "settings") return renderSettings();
  if (hash === "account") return renderAccount();
  if (ui.mealRan) renderHomeWithMeal();
  else renderHome();
}

function snapshotInputs() {
  const feedback = $("#feedbackText");
  if (feedback) ui.feedbackDrafts[feedback.dataset.dishId] = feedback.value;
}

function addDishLog(dish, factor) {
  const item = {
    uid: Date.now() + Math.floor(Math.random() * 1000),
    day: todayKey(),
    dishId: dish.id,
    name: dish.name,
    meal: ui.meal,
    nutritionSource: dish.nutritionSource,
    kcalRange: dish.kcalRange?.map(n=>Math.round(n*factor)),
    kcal: Number.isFinite(dish.kcal) ? Math.round(dish.kcal * factor) : null,
    protein: Number.isFinite(dish.protein) ? Math.round(dish.protein * factor) : null,
    fat: Number.isFinite(dish.fat) ? Math.round(dish.fat * factor) : null,
    carb: Number.isFinite(dish.carb) ? Math.round(dish.carb * factor) : null,
    portionText: portionLabel(factor)
  };
  logs.push(item);
  save(Account.key(LS.logs), logs);
  toast("已记入" + mealName(ui.meal) + " · " + kcalText(item));
}

/* ---------- 事件委托 ---------- */
document.body.addEventListener("click", async (e) => {
  snapshotInputs();
  if (e.target.closest("#refreshMenu")) { await route(); return; }
  if (e.target.closest("#startPersonalDemo")) { setDemo(true); return; }
  if (e.target.closest("#stopPersonalDemo")) { setDemo(false); return; }
  if (e.target.closest("#logoutBtn")) { Account.logout(); toast("已退出登录"); route(); return; }
  const roleBtn = e.target.closest("[data-role]");
  if (roleBtn) {
    const type = roleBtn.dataset.role;
    if (type === "admin") role = { type: "admin", stall: 0 };
    else if (type === "stallOwner") role = { type: "stallOwner", stall: Number(roleBtn.dataset.rolestall || 0) };
    else role = { type: "user", stall: 0 };
    ui.forceRolePick = false;
    ui.adminFilterStall = "";
    ui.adminStatus = "all";
    persistRole();
    toast("已切换为" + roleLabel());
    if ((location.hash || "").slice(1).startsWith("admin")) {
      location.hash = "#admin";
      renderAdminList();
    } else {
      route();
    }
    return;
  }

  const formTaste = e.target.closest("[data-form-taste]");
  if (formTaste) {
    const t = formTaste.dataset.formTaste;
    if (ui.formTastes.includes(t)) ui.formTastes = ui.formTastes.filter((x) => x !== t);
    else ui.formTastes = ui.formTastes.concat(t);
    formTaste.classList.toggle("on",ui.formTastes.includes(t));
    return;
  }

  const stallToggle = e.target.closest("[data-stall-active]");
  if (stallToggle) {
    if (role.type !== "admin" || needsAdminRolePick()) return;
    const index = Number(stallToggle.dataset.stallActive);
    if (!STALLS[index]) return;
    const active = activeStall(index);
    if (active && !window.confirm("停用「" + STALLS[index].name + "」？该摊位的菜品将退出学生菜单和新配餐，恢复营业后重新显示。")) return;
    storeStalls(STALLS.map((stall, i) => i === index ? {...stall, active: !active} : stall));
    return;
  }
  const adminStall = e.target.closest("[data-admin-stall]");
  if (adminStall) {
    ui.adminFilterStall = adminStall.dataset.adminStall;
    renderAdminList();
    return;
  }

  const adminEdit = e.target.closest("[data-admin-edit]");
  if (adminEdit) {
    if (adminEdit.disabled) return;
    const id = Number(adminEdit.dataset.adminEdit);
    const d = dishById(id);
    if (!d) { toast("菜品不存在，可能已被删除"); return; }
    if (!canEditStall(d.stall)) { toast("无权操作该摊位"); return; }
    adminFormDraft = null;
    location.hash = "#admin/edit/" + id;
    return;
  }

  const toggleAvail = e.target.closest("[data-toggle-avail]");
  if (toggleAvail) {
    if (toggleAvail.disabled) return;
    toggleDishAvailable(toggleAvail.dataset.toggleAvail);
    return;
  }

  const toggleVerify = e.target.closest("[data-toggle-verify]");
  if (toggleVerify) {
    if (toggleVerify.disabled) return;
    toggleDishVerified(toggleVerify.dataset.toggleVerify);
    return;
  }

  const resolveBtn = e.target.closest("[data-resolve]");
  if (resolveBtn) {
    resolveReport(resolveBtn.dataset.resolve, resolveBtn.dataset.status);
    return;
  }

  if (e.target.id === "switchRole") {
    ui.forceRolePick = true;
    adminFormDraft = null;
    renderAdminGate();
    return;
  }
  const statusFilter = e.target.closest("[data-admin-status]");
  if (statusFilter) {
    ui.adminStatus = statusFilter.dataset.adminStatus;
    renderAdminList();
    return;
  }
  if (e.target.id === "adminNew") {
    if (needsAdminRolePick()) { toast("请先选择商家或管理员角色"); return; }
    adminFormDraft = null;
    location.hash = "#admin/new";
    return;
  }
  if (e.target.id === "saveDish") {
    const hash = (location.hash || "").slice(1);
    if (hash === "admin/new") saveAdminDish("new");
    else if (hash.startsWith("admin/edit/")) saveAdminDish(Number(hash.split("/")[2]));
    return;
  }
  if (e.target.id === "cancelDish") {
    adminFormDraft = null;
    location.hash = "#admin";
    return;
  }
  if (e.target.id === "submitReport") {
    const id = Number((location.hash || "").split("/")[1]);
    submitDishReport(id);
    return;
  }
  const actionButton = e.target.closest("[data-personal]");
  if (actionButton) {
    const id = Number(actionButton.dataset.id);
    const action = actionButton.dataset.personal;
    let value = actionButton.dataset.value;
    if (action === "mark" && actionButton.getAttribute("aria-pressed") === "true") value = "";
    if (action === "text") value = $("#feedbackText").value;
    if (await changePersonal(action, id, value)) {
      if ((action === "text" && ui.feedbackDrafts[id] === value) || action === "clear-feedback") delete ui.feedbackDrafts[id];
      await route();
      const messages = { favorite: "已收藏（不影响推荐排序）", unfavorite: "已取消收藏，反馈仍保留", mark: "反馈已更新，推荐将按新标记排序", text: "文字反馈已保存（不参与排序）", "clear-feedback": "全部反馈已清除，排序影响已撤销" };
      toast(messages[action]);
    }
    return;
  }

  // 主题开关（含内部轨道/圆钮）
  if (e.target.closest("#themeToggle")) {
    toggleTheme();
    return;
  }

  const aimode = e.target.closest("[data-aimode]");
  if (aimode) {
    ui.aiMode = aimode.dataset.aimode;
    renderAi();
    return;
  }

  const taste = e.target.closest("[data-taste]");
  if (taste) {
    const tag = taste.dataset.taste; ui.selectedTastes = !tag ? [] : (ui.selectedTastes || []).includes(tag) ? ui.selectedTastes.filter(x => x !== tag) : [...(ui.selectedTastes || []), tag]; ui.taste = "";
    renderHome(location.hash === "#menu");
    return;
  }
  const dayPill = e.target.closest("[data-day]");
  if (dayPill) {
    ui.day = dayPill.dataset.day === todayKey() ? "" : dayPill.dataset.day;
    renderHome(location.hash === "#menu");
    return;
  }
  const meal = e.target.closest("[data-meal]");
  if (meal) {
    ui.meal = meal.dataset.meal;
    route();
    return;
  }
  const sample = e.target.closest("[data-sample]");
  if (sample) {
    ui.aiText = sample.dataset.sample;
    const box = $("#aiText");
    if (box) box.value = ui.aiText;
    return;
  }
  const pref = e.target.closest("[data-pref]");
  if (pref) {
    const name = pref.dataset.pref;
    prefs.tastes = prefs.tastes.includes(name) ? prefs.tastes.filter((t) => t !== name) : prefs.tastes.concat(name);
    save(Account.key(LS.prefs), prefs);
    pref.classList.toggle("on", prefs.tastes.includes(name));
    return;
  }
  const ex = e.target.closest("[data-ex]");
  if (ex) {
    const name = ex.dataset.ex;
    if (prefs.excluded.includes(name)) prefs.excluded = prefs.excluded.filter((t) => t !== name);
    else if (prefs.excluded.length >= 5) { toast("忌口最多 5 项"); return; }
    else prefs.excluded = prefs.excluded.concat(name);
    save(Account.key(LS.prefs), prefs);
   ex.classList.toggle("on", prefs.excluded.includes(name));
    return;
  }
  const del = e.target.closest("[data-del]");
  if (del) {
    logs = logs.filter((item) => String(item.uid) !== del.dataset.del);
    save(Account.key(LS.logs), logs);
    renderStats();
    return;
  }
  const add = e.target.closest("[data-add]");
  if (add) {
    const d = dishById(Number(add.dataset.add));
    if (d) addDishLog(d, 1);
    return;
  }
  if (e.target.id === "doSearch") {
    ui.kw = $("#kw").value;
    renderHome(location.hash === "#menu");
  }
  if (e.target.id === "minus") {
    ui.factor = Math.max(0.5, Math.round((ui.factor - 0.5) * 10) / 10);
    const id = Number((location.hash || "").split("/")[1]);
    const keep = ui.factor;
    renderDetail(id);
    ui.factor = keep;
  }
  if (e.target.id === "plus") {
    ui.factor = Math.min(2, Math.round((ui.factor + 0.5) * 10) / 10);
    const id = Number((location.hash || "").split("/")[1]);
    const keep = ui.factor;
    renderDetail(id);
    ui.factor = keep;
  }
  if (e.target.id === "addLog") {
    const id = Number((location.hash || "").split("/")[1]);
    const d = dishById(id);
    if (d) addDishLog(d, ui.factor);
  }
  if (e.target.id === "parseAi") {
    ui.aiText = $("#aiText").value.trim();
    ui.aiHits = DISHES.filter((d) => ui.aiText.includes(d.name));
    renderAi();
  }
  if (e.target.id === "saveGoal") {
    const n = Number($("#goal").value);
    const b = $("#budget").value.trim();
    if (!n || n < 800 || n > 4000) { toast("目标请填 800 到 4000"); return; }
    if (b && (Number(b) <= 0 || Number(b) > 999)) { toast("预算请填 1 到 999，或留空"); return; }
    goal = Math.round(n);
    prefs.budget = b;
    save(Account.key(LS.goal), goal);
    save(Account.key(LS.prefs), prefs);
    toast("已保存");
  }
  if (e.target.id === "clearToday") {
    const key = todayKey();
    logs = logs.filter((item) => item.day !== key);
    save(Account.key(LS.logs), logs);
    renderStats();
    toast("已清空今日记录");
  }
  if (e.target.id === "themeFromSettings") toggleTheme();
});

document.body.addEventListener("input", (e) => {
  if (e.target.id === "kw") ui.kw = e.target.value;
  if (e.target.id === "aiText") ui.aiText = e.target.value;
  if (e.target.id === "feedbackText") {
    ui.feedbackDrafts[e.target.dataset.dishId] = e.target.value;
    const count = PersonalRecords.textLength(e.target.value);
    $("#feedbackCount").textContent = count + " / 200" + (count > 200 ? " · 超出限制，不能保存" : "");
    e.target.setAttribute("aria-invalid", String(count > 200));
  }
  if (e.target.id === "mealQuery") ui.mealDraft = e.target.value;
});
window.addEventListener("storage", (e) => {
  if (e.key === Account.SESSION_KEY || e.key === Account.USERS_KEY || e.key === null) {
    onAccountChange();
    view.innerHTML = "";
  } else if (e.key === PersonalApi.storageKey) {
    snapshotInputs();
  } else return;
  route();
});
window.addEventListener("storage", ({ key }) => {
  const prefsKey = Account.key(LS.prefs);
  if (key === prefsKey) loadUserData();
  if (location.hash === "#home" && (key === prefsKey || key === LS.dishes || key === "canteen_stalls")) route();
});
window.addEventListener("hashchange", () => {
  route();
  window.scrollTo(0, 0);
});

applyTheme(load(LS.theme, "warm"));
updateGreetName();

document.body.addEventListener("submit", async (e) => {
  if (e.target.id !== "account-form") return;
  e.preventDefault();
  const form = e.target;
  const mode = e.submitter && e.submitter.value === "register" ? "register" : "login";
  const buttons = form.querySelectorAll("button");
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const name = await Account[mode]($("#accName").value, $("#accPassword").value);
    toast((mode === "register" ? "注册成功，已登录：" : "欢迎回来，") + name);
    location.hash = "#home";
  } catch (error) {
    $("#accError").textContent = error.message;
    buttons.forEach((b) => { b.disabled = false; });
  }
});
if (!location.hash) location.hash = "#home";
else route();

document.body.addEventListener("submit", e => {
  if (e.target.id !== "single-form") return;
  e.preventDefault();
  ui.mealDraft = $("#mealQuery").value;
  ui.mealQuery = ui.mealDraft.trim();
  ui.mealRan = true;
  route();
});

function renderHomeWithMeal() {
  const result = recommendMealPlan(dishes.filter(servesDish),ui.mealQuery,prefs);
  ui.mealResult=result; ui.mealError=result.error || "";
  const r=result.parsed;
  ui.recognized=[!r.budgetError && r.budget!=null && "整餐预算 "+formatMopAmount(r.budget),...r.labels,...r.excluded.map(i=>"避开"+i)].filter(Boolean).join(" · ");
  renderHome();
}
