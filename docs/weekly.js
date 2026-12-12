/* Weekly drafts are independent of the food diary. */
const Weekly = (() => {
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
    return dish.verified === true && Array.isArray(dish.ingredients) && dish.ingredients.length > 0;
  }

  function parseMealQuery(text) {
    const raw = String(text || "").trim();
    const parsed = { budget: null, excluded: [], sorts: [], tastes: [], labels: [], raw };
    if (!raw) return parsed;

    const budgetPatterns = [
      /MOP\s*(\d+(?:\.\d+)?)/i,
      /(?:预算|每餐)\s*[:：]?\s*(\d+(?:\.\d+)?)/,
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
        if (!excludeList.includes(name)) break;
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

  function mealConditions(text, preferences = {}) {
    const parsed = parseMealQuery(text);
    parsed.excluded = [...new Set([...parsed.excluded, ...(preferences.excluded || [])])];
    parsed.tastes = [...new Set([...parsed.tastes, ...(preferences.tastes || [])])];
    if (preferences.budget !== "" && preferences.budget != null && Number.isFinite(Number(preferences.budget))) {
      parsed.budget = Math.min(parsed.budget ?? Infinity, Number(preferences.budget));
    }
    return parsed;
  }

  const periods = { breakfast: "早餐", lunch: "午餐", dinner: "晚餐" };
  const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
  let offset = 0, dates, key, draft, undo, focusSlot;
  const dateKey = d => [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
  function open() {
    const monday = new Date();
    monday.setHours(12, 0, 0, 0);
    monday.setDate(monday.getDate() - (monday.getDay()+6)%7 + offset*7);
    dates = weekdays.map((_, i) => {
      const date = new Date(monday);
      date.setDate(date.getDate()+i);
      return dateKey(date);
    });
    key = "canteen_week_v1_" + dates[0];
    draft = load(key, null) || { days: [], input: "", applied: null, slots: {} };
    undo = focusSlot = null;
    draw();
  }
  function persist() {
    try { save(key, draft); } catch { toast("设备未能保存，当前餐单仍可使用"); }
  }
  function conditions() {
    const preferences = { ...prefs };
    if (draft.useSavedTastes === false) preferences.tastes = [];
    return mealConditions(draft.applied ?? "", preferences);
  }
  // Older menu records have no meal-period metadata. Recognize complete meals
  // by their menu names and use the demo breakfast selection for those slots.
  function isMealForPeriod(dish, period) {
    const complete = dish.mealType ? dish.mealType === "complete" : /饭|面|粉|沙拉|蔬菜碗/.test(dish.name);
    const served = dish.periods || (/番茄鸡蛋面|阳春面|清汤牛腩粉|葱油拌面/.test(dish.name)
      ? ["breakfast","lunch","dinner"] : ["lunch","dinner"]);
    return complete && served.includes(period);
  }
  function options(period, rules = conditions()) {
    return DISHES.filter(d => servesDish(d) && d.available === true && ingredientsComplete(d) &&
      isMealForPeriod(d, period) &&
      !dishHasExcluded(d, rules.excluded) && Number.isFinite(d.price) &&
      (rules.budget == null || d.price <= rules.budget) &&
      (!rules.tastes.includes("素食") || d.tastes.includes("素食")))
      .sort((a,b) => mealDishScore(b,rules)-mealDishScore(a,rules) || a.price-b.price);
  }
  function generate() {
    if (!draft.days.length || !draft.input.trim()) return;
    draft.applied = draft.input.trim();
    const count = new Map();
    for (const day of dates.filter(d => draft.days.includes(d))) {
      for (const period of Object.keys(periods)) {
        const slot = day + "/" + period;
        if (draft.slots[slot] === "skip") continue;
        const list = options(period);
        list.sort((a,b) => (count.get(a.id)||0)-(count.get(b.id)||0));
        const dish = list[0];
        draft.slots[slot] = dish?.id ?? null;
        if (dish) count.set(dish.id, (count.get(dish.id)||0)+1);
      }
    }
    undo = null;
    persist();
    draw();
  }
  function setSlot(slot, value) {
    const [day, period] = slot.split("/");
    if (!draft.days.includes(day) || !(period in periods)) return;
    if (typeof value === "number" && !options(period).some(d => d.id === value)) {
      toast("这道菜不适合该餐次或当前条件"); return;
    }
    undo = { slot, value: draft.slots[slot] ?? null };
    draft.slots[slot] = value;
    persist();
    draw();
    toast("已更新周" + weekdays[dates.indexOf(day)] + periods[period]);
  }
  function recognized() {
    const r = conditions();
    return [r.budget != null && "每餐 ≤ MOP "+r.budget, ...r.labels, ...r.tastes.filter(t=>!r.labels.includes(t)), ...r.excluded.map(s=>"避开"+s)].filter(Boolean).join(" · ") || "通用搭配（未识别额外条件）";
  }
  function dayCard(day) {
    const total = { price:0, kcal:0, protein:0, carb:0, fat:0 };
    const rows = Object.entries(periods).map(([period,name]) => {
      const slot = day+"/"+period, id = draft.slots[slot];
      const dish = options(period).find(d=>d.id===id);
      if (dish) for (const k of Object.keys(total)) total[k] += dish[k];
      const label = dish?.name || (id==="skip" ? "不在校吃" : id ? "供应或条件已变，请换餐" : draft.applied!==null && !options(period).length ? "暂无符合条件的餐品" : "待安排");
      return '<button class="wk-slot" data-slot="'+slot+'"><small>'+name+'</small><strong>'+esc(label)+'</strong><span aria-hidden="true">›</span></button>';
    }).join("");
    const limits = { kcal: Number(goal), ...macroGoals() };
    const warnings = [["kcal","热量"," kcal"],["carb","碳水"," g"],["fat","脂肪"," g"]].filter(([k])=>total[k]>limits[k])
      .map(([k,n,u])=>n+"超过当日目标 "+(total[k]-limits[k])+u);
    return '<section class="wk-day"><header><h3>周'+ weekdays[dates.indexOf(day)]+'</h3><small>'+day.slice(5).replace("-"," / ")+'</small></header>'+rows+
      '<details><summary>计划合计 · MOP '+total.price+' · '+total.kcal+' kcal</summary><p>蛋白质 '+total.protein+' g　碳水 '+total.carb+' g　脂肪 '+total.fat+' g</p></details>'+
      (warnings.length ? '<p class="wk-warn">'+warnings.join(" · ")+'</p>' : "")+'</section>';
  }
  function draw() {
    const selected = dates.filter(d => draft.days.includes(d));
    const pool = [...new Set(Object.keys(periods).flatMap(p => options(p).map(d=>d.id)))];
    view.innerHTML = '<article class="wk"><header class="wk-hero"><a href="#home">‹ 首页</a><h1>本周餐单</h1><div class="wk-range"><strong>'+dates[0].slice(5)+' — '+dates[6].slice(5)+'</strong><div><button data-week="-1" aria-label="上一周">‹</button><button data-week="1" aria-label="下一周">›</button></div></div></header>'+
      '<section><h2>哪几天在食堂吃？</h2><div class="wk-dates">'+dates.map((d,i)=>'<button data-wk-day="'+d+'" aria-pressed="'+selected.includes(d)+'"><small>周'+weekdays[i]+'</small><b>'+Number(d.slice(8))+'</b></button>').join("")+'</div></section>'+
      '<section><label for="wk-input">本周想怎么吃？</label>'+(prefs.tastes?.length ? '<label><input type="checkbox" data-saved-tastes '+(draft.useSavedTastes === false ? '' : 'checked')+'> 沿用已保存的口味（'+esc(prefs.tastes.join('、'))+'）</label>' : '')+'<textarea id="wk-input" rows="2" placeholder="每餐 MOP 20 以内，高蛋白，不要鸡蛋和葱">'+esc(draft.input)+'</textarea><button id="wk-generate" '+(!selected.length||!draft.input.trim()?"disabled":"")+'>'+ (draft.applied===null?"生成":"重新生成")+selected.length+' 天餐单</button><small>本地规则配餐 · 演示菜单</small></section>'+
      (draft.applied!==null?'<p class="wk-rules">已采用 · '+esc(recognized())+'</p>':'')+
      selected.map(dayCard).join("")+
      (undo?'<button class="wk-undo" data-undo>撤销上次换餐</button>':'')+
      (draft.applied!==null && selected.length?'<section><h2>备选菜</h2><p>按住手柄拖入餐格，或轻点餐格选菜。</p><div class="wk-pool">'+pool.map(id=>{const d=dishById(id);return '<div><span>'+esc(d.name)+' <small>MOP '+d.price+'</small></span><button data-drag="'+id+'" aria-label="拖动'+esc(d.name)+'">⠿</button></div>';}).join("")+(pool.length?'':'当前条件下暂无备选菜。')+'</div></section>':'')+
      '<dialog class="wk-sheet"><form method="dialog"><button aria-label="关闭">×</button></form><h2></h2><div class="wk-options"></div></dialog></article>';
    const root = view.querySelector(".wk");
    root.querySelector("textarea").oninput = e => {
      draft.input = e.target.value;
      root.querySelector("#wk-generate").disabled = !draft.days.length || !draft.input.trim(); persist();
    };
    const savedTastes = root.querySelector("[data-saved-tastes]");
    if (savedTastes) savedTastes.onchange = () => {
      draft.useSavedTastes = savedTastes.checked;
      undo = null;
      persist();
      draw();
    };
    root.onclick = e => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.week) { offset += Number(b.dataset.week); open(); }
      else if (b.dataset.wkDay) {
        const day = b.dataset.wkDay;
        draft.days = draft.days.includes(day) ? draft.days.filter(d=>d!==day) : [...draft.days,day];
        undo = null; persist(); draw();
      } else if (b.id==="wk-generate") generate();
      else if (b.dataset.slot) sheet(b.dataset.slot);
      else if (b.hasAttribute("data-choice")) setSlot(focusSlot, b.dataset.choice==="skip"?"skip":Number(b.dataset.choice));
      else if (b.hasAttribute("data-undo") && undo) {
        draft.slots[undo.slot] = undo.value; undo = null; persist(); draw();
      }
    };
    root.querySelectorAll("[data-drag]").forEach(handle => bindDrag(handle));
  }
  function sheet(slot) {
    focusSlot = slot;
    const [day,period] = slot.split("/");
    const dialog = view.querySelector("dialog");
    dialog.querySelector("h2").textContent = "周"+weekdays[dates.indexOf(day)]+periods[period];
    let list = draft.applied === null ? [] : options(period);
    const current = dishById(draft.slots[slot]);
    const totals = Object.keys(periods).map(p => options(p).find(d=>d.id===draft.slots[day+"/"+p])).filter(Boolean);
    const limits = { kcal:Number(goal), carb:macroGoals().carb, fat:macroGoals().fat };
    function excess(candidate) {
      return Object.entries(limits).reduce((score,[metric,limit])=>{
        const planned = totals.reduce((sum,d)=>sum+d[metric],0) - (current?.[metric]||0) + candidate[metric];
        return score + Math.max(0, planned/limit-1);
      },0);
    }
    list.sort((a,b)=>excess(a)-excess(b));
    dialog.querySelector(".wk-options").innerHTML = list.map(d=>'<button data-choice="'+d.id+'"><strong>'+esc(d.name)+'</strong><small>MOP '+d.price+' · '+d.kcal+' kcal</small></button>').join("")+
      (!list.length?(draft.applied===null?'<p>生成初稿后可选择备选菜。</p>':'<p>暂无符合条件的菜品。</p>'):'')+'<button data-choice="skip">这餐不在校吃</button>';
    dialog.showModal();
  }
  function bindDrag(handle) {
    handle.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const id = Number(handle.dataset.drag);
      let x=e.clientX, y=e.clientY, target, frame, ghost;
      function track() {
        if (!handle.isConnected) { finish(false); return; }
        ghost.style.left=x+"px"; ghost.style.top=y+"px";
        const edge=85;
        if (y<edge || y>innerHeight-edge) window.scrollBy(0,y<edge?-10:10);
        target?.classList.remove("wk-over");
        target=document.elementFromPoint(x,y)?.closest("[data-slot]");
        if (target && !options(target.dataset.slot.split("/")[1]).some(d=>d.id===id)) target=null;
        target?.classList.add("wk-over");
        frame=requestAnimationFrame(track);
      }
      const timer=setTimeout(()=>{
        ghost=document.createElement("div"); ghost.className="wk-ghost";
        ghost.textContent=dishById(id).name; document.body.append(ghost); track();
      },180);
      function finish(drop) {
        clearTimeout(timer); cancelAnimationFrame(frame); ghost?.remove(); target?.classList.remove("wk-over");
        handle.onlostpointercapture=handle.onpointerup=handle.onpointercancel=handle.onpointermove=null;
        if(drop && ghost && target) setSlot(target.dataset.slot,id);
      }
      handle.onpointermove = ev=>{x=ev.clientX; y=ev.clientY;};
      handle.onpointerup = ev=>{
        target=document.elementFromPoint(ev.clientX,ev.clientY)?.closest("[data-slot]");
        finish(true);
      };
      handle.onpointercancel=handle.onlostpointercapture=()=>finish(false);
    };
  }
  return { open };
})();