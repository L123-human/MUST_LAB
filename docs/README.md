# 食堂好味道 · 前端开发说明

学生首页入口为 `index.html`。单机预览和手机访问步骤见[仓库首页](../README.md)。

## 修改功能时去哪里找

| 想修改的部分 | 主要文件 |
| --- | --- |
| 页面入口、导航和主题 | `index.html`、`main.js`、`app.css` |
| 首次使用引导 | `onboarding.js`、`onboarding.css` |
| 菜单读取和维护 | `menu.js`，共享菜单服务位于 `../server/shared_menu.py` |
| 中文需求解析、首页推荐和单餐配餐 | `meal-query.js`、`recommendation.js`、`single-meal.js` |
| 周排餐、换餐和周计划样式 | `weekly.js`、`weekly.css` |
| 浏览器内的账号、收藏和反馈 | `account.js`、`personal.js`、`personal-api.js` |

## 菜单数据从哪里来

`MenuApi.read()` 为页面提供菜单。静态模式读取演示菜单和当前浏览器保存的修改；共享模式通过 `/api/menu` 读取服务电脑上的菜单。个人偏好、饮食记录和周计划仍保存在各自的浏览器中。

首页如何结合菜单、个人偏好和当天营养记录生成推荐，见[架构说明](ARCHITECTURE.md)。`MealQuery.filter` 的判定表、判定树，以及 Account / MealQuery / 五种打分策略的类图见[硬性筛选判定与类结构](DESIGN.md)。独立推荐页可在 [GitHub Pages](https://l123-human.github.io/MUST_LAB/recommend/) 打开，本地副本在 [`../recommend/`](../recommend/)，可勾选策略并查看每道菜的 `parts` 得分。

## 运行规则测试

安装 Node.js 后，在仓库根目录运行：

```sh
node --test docs/account.test.cjs docs/meal-query.test.cjs docs/personal.test.cjs
```

## 运行浏览器测试

准备好 Playwright 和 Chrome。在仓库根目录启动静态测试服务器：

```sh
python -m http.server 8765 --bind 127.0.0.1
```

保持窗口打开，在另一个终端从仓库根目录运行：

```sh
node docs/browser.cjs
```

浏览器测试使用静态站点路径。如果共享菜单服务已经占用 8765 端口，请先关闭该服务。需要验证「电脑修改、手机可见」时，按[共享菜单服务说明](../server/README.md)操作。

相关需求与交付记录见 [REQ-1.4](REQ-1.4-delivery.md)。
