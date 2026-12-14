# 硬性筛选判定与类结构

本文说明 `MealQuery.filter` 的硬性筛选，以及账号、查询和五种打分策略的类结构。首页推荐、一句话配餐和本周排餐都先经过同一套筛选，再按策略打分。

## 判定表：`MealQuery.filter`

`filter(dishes, prefs)` 按下面的顺序检查。前一条成立后不再看后面的条件（表中用 `—` 表示）。`prefs` 含 `maxBudget` 和 `excludeIngredients`。

预算只在「已填写」时参与判定：空字符串和 `null` / `undefined` 视为未设预算。已填写但不是大于 0 的数字时，整次调用返回 `error`，不筛单道菜。

| 条件 | R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 预算已填写且无效（非数字或 ≤ 0） | Y | N | N | N | N | N | N | N |
| C2 `available === true` | — | N | N | Y | Y | Y | Y | Y |
| C3 `available === false` | — | Y | N | — | — | — | — | — |
| C4 `verified === true` | — | — | — | N | Y | Y | Y | Y |
| C5 含被排除食材（`hasExcluded`） | — | — | — | — | Y | N | N | N |
| C6 已设有效预算，且价格无效（非有限数字或 &lt; 0） | — | — | — | — | — | Y | N | N |
| C7 已设有效预算，且价格 &gt; 预算 | — | — | — | — | — | — | Y | N |
| **动作** |  |  |  |  |  |  |  |  |
| A1 返回 `error`：预算须为大于 0 的数字 | X |  |  |  |  |  |  |  |
| A2 筛除：暂不可供应 |  | X |  |  |  |  |  |  |
| A3 筛除：可售状态待确认 |  |  | X |  |  |  |  |  |
| A4 筛除：食材待核验 |  |  |  | X |  |  |  |  |
| A5 筛除：包含被排除食材 |  |  |  |  | X |  |  |  |
| A6 筛除：价格待确认 |  |  |  |  |  | X |  |  |
| A7 筛除：超出预算 |  |  |  |  |  |  | X |  |
| A8 通过，进入打分 |  |  |  |  |  |  |  | X |

R8 包含两种通过情况：未设预算（C6、C7 均为 N，因为没有预算就不检查价格）；或已设有效预算且价格在额度内。菜价等于预算时通过。

对应测试见 `meal-query.test.cjs`：每个规则至少有一条分支用例，预算用边界值（等于预算通过，预算 + 0.01 筛除）。

### 子判定：`hasExcluded`（C5）

忌口与配餐共用。食材未核验时无法保证不含忌口，按「含有」处理。食材名互相包含即视为含有（例如忌口「花生」会排除「花生油」）。

| 条件 | S1 | S2 | S3 | S4 |
| --- | --- | --- | --- | --- |
| 忌口列表为空 | Y | N | N | N |
| 食材已核验且非空 | — | N | Y | Y |
| 食材名与忌口相等或互相包含 | — | — | Y | N |
| 视为含忌口 | N | Y | Y | N |

## 判定树

![MealQuery.filter 判定树](assets/decision-tree.svg)

## 类图

`account.js` 负责本地账号和按用户名隔离存储键。`personal-api.js` 用 `Account.key()` 读写当前账号的收藏与反馈。`meal-query.js` 负责解析、硬性筛选和打分。五种打分规则在代码中是 `strategies` 对象上的函数，类图按策略模式画出：`MealQuery` 聚合 `ScoreStrategy`，新增策略只需实现 `score(dish, ctx)`。

`recommendation.js` 的 `getRecommendation(dishes, prefs, records, { strategies, ctx })` 先调用 `filter`，再按勾选的策略名调用 `rank`。每道菜的 `parts` 是各策略得分，`score` 是加权合计。

![Account、MealQuery 与五种打分策略类图](assets/class-diagram.svg)

| 策略名 | 类 | 计分 |
| --- | --- | --- |
| `taste` | TasteStrategy | 命中几个偏好口味得几分 |
| `low_fat` | LowFatStrategy | `max(0, 30 − fat) × 2`；脂肪 ≥ 30g 不加分 |
| `high_protein` | HighProteinStrategy | `protein × 3` |
| `low_carb` | LowCarbStrategy | `−carb`；碳水无效时记 −1000 |
| `nutrition_gap` | NutritionGapStrategy | 热量不超过本餐建议（每日目标 ÷ 3 与今日剩余额度取较小值）+1，否则 −1；蛋白缺口 ≥ 20g 且菜品蛋白 ≥ 25g 再 +1；同分时按蛋白质密度排序 |
| `preference` | PreferenceStrategy | 近期偏好：口味权重和 `s` 换算为 `s ÷ (|s| + 4) × 0.9`，范围 ±0.9；标记不感兴趣的菜再 −1 |

以上数值来自 `MealQuery.RULES`，是项目演示规则。类图绘制于前五种策略；`preference` 为后续按同一接口新增的第六种策略，调用方和已有策略均未修改，体现开闭原则。

### 偏好学习（preference）

变更原因、备选方案与对原需求的影响见 [CR-02](CR-02.md)。

`MealQuery.tasteProfile(dishes, records, logs, today)` 根据用户对具体菜品的行为统计口味标签权重：点赞 +2、收藏 +1、不感兴趣 −2，近 14 天饮食记录每次 +1。这是基于内容的推荐：只使用当前账号自己的数据，不需要其他用户的记录。没有任何行为时权重为空，排序与原来一致（冷启动）。

偏好分上限 0.9，小于命中一个当前口味的 1 分，因此学生当前明确选择的口味始终优先于历史偏好；偏好只影响候选菜的先后，不能让被硬性筛选排除的菜进入推荐。

## 登录后收藏一道菜

![登录与收藏顺序图](assets/favorite-sequence.svg)
