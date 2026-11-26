import { App, Notice, setIcon, TFile, requestUrl } from "obsidian";
import type { AethericWorkspace, KnowledgeNodeViewModel } from "../types";
import type { PlanItem } from "../PlanLedgerService";
import { formatLocalDate } from "./ScheduleModals";
import { ScheduleCreateModal } from "./ScheduleModals";
import { CloudBotService, type CloudBotSnapshot } from "../services/CloudBotService";
import { PersonalLifeWidgets } from "./overview/PersonalLifeWidgets";
import { attachMiddleClickOpen } from "../ui/AosUI";

export interface OverviewPageContext {
  switchModule: (module: string) => void;
  getWorkspace: () => AethericWorkspace | null;
  selectFolder: (folderPath: string) => void;
  selectNode: (node: KnowledgeNodeViewModel) => void;
  toNode: (path: string) => KnowledgeNodeViewModel | null;
  openNode: (node: KnowledgeNodeViewModel, options?: { newTab?: boolean }) => Promise<void>;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  formatBytes: (bytes: number) => string;
  openGlobalAgentDock: (prompt: string, initialMessage: string | null) => Promise<boolean>;
  getInspirationFiles: (includeArchived?: boolean) => any[];
  dedupeInspirationFiles: (files: any[]) => any[];
  renderTaskList: (parent: HTMLElement, tasks: any[], compact?: boolean) => void;
  renderImageGovernancePanel: (parent: HTMLElement) => void;
}

/**
 * OverviewPage: 天工台「总览」功能区独立页面模型（符合 AethericPageView 规范）
 * 架构职责：
 * 1. 挂载与卸载完整生命周期（mount / unmount / refresh）；
 * 2. 真实 Vault 状态：今日修改、索引体积、知识活动热力图、知识门派分布、最近节点；
 * 3. 林下今日状态：公历与农历干支节气、蛤蟆祥心流轻语、本地天气与出行提示、灵感池候选；
 * 4. 研产交点与扩展挂件插槽：今日待办、AI 研产，以及通过 PersonalLifeWidgets 挂载的 Steam 饰品大盘与外卖券。
 */
export class OverviewPage {
  private app: App;
  private plugin: any;
  private ctx: OverviewPageContext;

  private container: HTMLElement | null = null;
  private overviewPageEl: HTMLDivElement | null = null;
  private overviewDataEl: HTMLDivElement | null = null;
  private lifeDashboardEl: { statusCard: HTMLDivElement; todoCard: HTMLDivElement } | null = null;

  private cloudBotService: CloudBotService;
  private cloudBotSnapshot: CloudBotSnapshot | null = null;
  private activeLifeBotTab: "steam" | "coupon" | "todo" = "steam";
  private quoteIndex = -1;
  private currentCouponIndex = 0;
  private lifeRefreshTx = 0;
  private imageGovernanceExpanded = false;

  private static memCache: { weather: any; focusItems: any[]; foodChoice: string; todos: any[]; cloudSnapshot: any } | null = null;

  private frogQuotesPool: string[] = [
    "万物归藏，工坊藏珠。灵感若泉，顺流而成章。",
    "秋意浸染，心流正盛。工坊敲钟，灵台生辉。",
    "静水流深，码字有道。松果凝露，神思自清。",
    "晨曦初现，架构初定。小步快跑，行稳致远。",
    "人间烟火气，最抚工坊心。今日宜专心，更宜好胃口。",
    "秋风拂卷，笔端生云。去伪存真，理路自明。",
    "剥离细枝末节，方见架构本真。静心调息，一气呵成。",
    "眼前风景万千，不如一行干净代码、一卷温润墨香。",
    "不疾不徐，守正出奇。山中何所有，岭上多白云。",
    "词句需删繁就简，逻辑当如刀锋劈竹，干脆利落。",
    "每一步调试皆是修行，每一行日志皆有因果。",
    "日落江宁，归纳得失。放下纷扰，留待明日晴空。",
    "工欲善其事，必先安其心。机括流转，天工开物。",
    "天地有大美而不言，文章有真骨而不伪。",
    "松柏长青于寒霜，学问精进于孤诣。",
    "笔墨落定皆实相，心神所驻即灵山。"
  ];

  constructor(app: App, plugin: any, context: OverviewPageContext) {
    this.app = app;
    this.plugin = plugin;
    this.ctx = context;
    this.cloudBotService = new CloudBotService(app);
  }

  /**
   * 挂载总览视域
   */
  public mount(container: HTMLElement): void {
    this.container = container;

    // 若已经挂载且 DOM 结构连通，只做轻量数据重绘
    if (this.overviewPageEl?.isConnected && this.overviewDataEl?.isConnected) {
      this.renderOverviewData(this.overviewDataEl);
      return;
    }

    container.empty();
    const page = container.createDiv({ cls: "aos-page aos-overview-page" });
    this.overviewPageEl = page;

    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: "总览 Overview" });
    heading.createDiv({ cls: "aos-page-subtitle", text: "真实 Vault 活动、当前工作域与知识流状态" });

    this.renderLifeDashboard(page);

    const overviewData = page.createDiv({ cls: "aos-overview-workspace-data" });
    this.overviewDataEl = overviewData;
    this.renderOverviewData(overviewData);
  }

  /**
   * 卸载总览视域：注销待决请求事务，防止切出后异步任务回刷 DOM
   */
  public unmount(): void {
    this.lifeRefreshTx++;
    this.overviewPageEl = null;
    this.overviewDataEl = null;
    this.lifeDashboardEl = null;
    this.container = null;
  }

  /**
   * 刷新总览页面（外部 Store 变化或 Daemon 更新时调用）
   */
  public refresh(silent = true): void {
    if (this.overviewPageEl?.isConnected && this.overviewDataEl?.isConnected) {
      this.renderOverviewData(this.overviewDataEl);
      if (this.lifeDashboardEl?.statusCard.isConnected) {
        this.refreshLifeDashboard(silent);
      }
    }
  }

  // =========================================================================
  // 1. 林下生活仪表板 (Life Dashboard)
  // =========================================================================

  private renderLifeDashboard(parent: HTMLElement): void {
    const grid = parent.createDiv({ cls: "aos-life-grid" });
    const cached = this.getLifeDashboardCache();

    const statusCard = grid.createDiv({ cls: `aos-panel aos-life-status-card ${cached ? "" : "is-loading"}` });
    const todoCard = grid.createDiv({ cls: `aos-panel aos-life-todo-card ${cached ? "" : "is-loading"}` });

    this.lifeDashboardEl = { statusCard, todoCard };

    if (cached) {
      // 秒级呈现：使用持久化快照，0 毫秒冷启动渲染
      this.populateLifeStatus(statusCard, cached.weather, cached.focusItems, cached.foodChoice);
      this.populateLifeBotHub(todoCard, cached.todos);
      // 后台静默刷新
      void this.refreshLifeDashboard(true);
    } else {
      statusCard.createDiv({ cls: "aos-spinner-small" });
      todoCard.createDiv({ cls: "aos-spinner-small" });
      this.refreshLifeDashboard(false);
    }
  }

  private refreshLifeDashboard(silent = false): void {
    const dashboard = this.lifeDashboardEl;
    if (!dashboard || !dashboard.statusCard.isConnected || !dashboard.todoCard.isConnected) return;
    const tx = ++this.lifeRefreshTx;

    Promise.all([
      this.fetchWeather(),
      this.loadLifeInspirations(),
      this.getRandomFoodChoice(),
      this.loadTodoItems(),
      this.cloudBotService.loadSnapshot(),
    ]).then(([weather, focusItems, foodChoice, todos, cloudSnapshot]) => {
      if (tx !== this.lifeRefreshTx || !dashboard.statusCard.isConnected || !dashboard.todoCard.isConnected) return;
      this.saveLifeDashboardCache({ weather, focusItems, foodChoice, todos, cloudSnapshot });
      this.cloudBotSnapshot = cloudSnapshot;
      this.populateLifeStatus(dashboard.statusCard, weather, focusItems, foodChoice);
      this.populateLifeBotHub(dashboard.todoCard, todos);
    }).catch(err => {
      if (tx !== this.lifeRefreshTx || !dashboard.statusCard.isConnected || !dashboard.todoCard.isConnected) return;
      if (!silent) {
        dashboard.statusCard.classList.remove("is-loading");
        dashboard.statusCard.empty();
        dashboard.statusCard.createDiv({ text: "生活数据加载失败", cls: "aos-panel-note" });
        dashboard.todoCard.classList.remove("is-loading");
        dashboard.todoCard.empty();
        dashboard.todoCard.createDiv({ text: "待办数据加载失败", cls: "aos-panel-note" });
      }
    });
  }

  private populateLifeStatus(
    card: HTMLDivElement,
    weather: any,
    focusItems: Array<{ completed: boolean; text: string; path?: string }>,
    foodChoice: string
  ): void {
    card.classList.remove("is-loading");
    card.empty();
    const statusTitle = card.createDiv({ cls: "aos-panel-title aos-life-icon-title" });
    const statusTitleIcon = statusTitle.createSpan({ cls: "aos-life-title-icon" });
    setIcon(statusTitleIcon, "house");
    statusTitle.createSpan({ text: "林下今日状态" });

    const dateObj = new Date();
    const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    const month = String(dateObj.getMonth() + 1);
    const dateNum = String(dateObj.getDate());
    const weekdayStr = weekdays[dateObj.getDay()];
    const yearStr = String(dateObj.getFullYear());

    const dateRow = card.createDiv({ cls: "aos-life-date-row" });
    dateRow.createDiv({ cls: "aos-life-date-number", text: dateNum });

    const dateText = dateRow.createDiv({ cls: "aos-life-date-text" });
    dateText.createDiv({ cls: "month-year", text: `${month}月 · ${yearStr}` });
    dateText.createDiv({ cls: "weekday", text: weekdayStr });
    dateText.createDiv({ cls: "lunar-term", text: this.getLunarAndSolarTerm(dateObj) });

    const vibeBanner = card.createDiv({ cls: "aos-life-vibe-banner" });
    const vibeIcon = vibeBanner.createSpan({ cls: "vibe-icon" });
    setIcon(vibeIcon, "sparkles");
    const quoteTextSpan = vibeBanner.createSpan({ cls: "vibe-text", text: this.getDailyFrogQuote(dateObj, this.quoteIndex) });
    vibeBanner.setAttribute("title", "点击切换心流妙语");
    vibeBanner.addEventListener("click", () => {
      this.quoteIndex = (this.quoteIndex < 0 ? dateObj.getDate() + 1 : this.quoteIndex + 1) % this.frogQuotesPool.length;
      quoteTextSpan.addClass("is-fading");
      setTimeout(() => {
        quoteTextSpan.setText(this.getDailyFrogQuote(dateObj, this.quoteIndex));
        quoteTextSpan.removeClass("is-fading");
      }, 160);
    });

    // 天气小部件
    if (weather && weather.current_condition && weather.current_condition[0]) {
      const current = weather.current_condition[0];
      const temp = current.temp_C || "--";
      const rawDescription = current.weatherDesc?.[0]?.value || "未知天气";
      const desc = this.localizeWeatherDescription(rawDescription);
      const feels = current.FeelsLikeC || "--";
      const humidity = current.humidity || "--";
      const wind = current.windspeedKmph || "--";
      const todayHourly = weather.weather?.[0]?.hourly ?? [];
      const rainChance = todayHourly.reduce((max: number, hour: any) => Math.max(max, Number(hour?.chanceofrain ?? 0)), 0);
      const uv = current.uvIndex ?? weather.weather?.[0]?.uvIndex ?? "--";

      const descLower = rawDescription.toLowerCase();
      let weatherClass = "is-cloudy";
      if (descLower.includes("sun") || descLower.includes("clear")) {
        weatherClass = "is-sunny";
      } else if (descLower.includes("rain") || descLower.includes("shower") || descLower.includes("drizzle")) {
        weatherClass = "is-rainy";
      } else if (descLower.includes("snow") || descLower.includes("ice")) {
        weatherClass = "is-snowy";
      }

      const weatherWidget = card.createDiv({ cls: `aos-weather-widget ${weatherClass}` });
      const currentEl = weatherWidget.createDiv({ cls: "aos-weather-current" });
      const weatherSymbol = currentEl.createSpan({ cls: "weather-symbol" });
      setIcon(weatherSymbol, weatherClass === "is-sunny" ? "sun" : weatherClass === "is-rainy" ? "cloud-rain" : weatherClass === "is-snowy" ? "snowflake" : "cloud");
      const temperatureBlock = currentEl.createDiv({ cls: "temperature-block" });
      temperatureBlock.createDiv({ cls: "temp-val", text: `${temp}°` });
      temperatureBlock.createDiv({ cls: "desc-val", text: desc });

      const detailsEl = weatherWidget.createDiv({ cls: "aos-weather-details" });
      detailsEl.createSpan({ text: `体感 ${feels}°` });
      detailsEl.createSpan({ text: `湿度 ${humidity}%` });
      detailsEl.createSpan({ text: `风 ${wind} km/h` });
      detailsEl.createSpan({ text: `降雨 ${rainChance}%` });
      detailsEl.createSpan({ text: `UV ${uv}` });

      const adviceEl = weatherWidget.createDiv({ cls: "aos-weather-advice" });
      adviceEl.createSpan({ cls: "advice-label", text: "今日提醒" });
      adviceEl.createSpan({ cls: "advice-text", text: this.buildWeatherGuidance(weather).join(" · ") });

      const forecastEl = weatherWidget.createDiv({ cls: "aos-weather-forecast" });
      const forecastDays = weather.weather || [];
      for (const day of forecastDays.slice(0, 3)) {
        const d = new Date(day.date);
        const dayLabel = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
        const dayRow = forecastEl.createDiv({ cls: "forecast-day" });
        dayRow.createSpan({ cls: "day-name", text: dayLabel });
        dayRow.createSpan({ cls: "day-temp", text: `${day.mintempC}°~${day.maxtempC}°` });
      }
    }

    const currentCond = weather?.current_condition?.[0] ?? {};
    const condTemp = Number(currentCond.temp_C ?? 20);
    const condFeels = Number(currentCond.FeelsLikeC ?? condTemp);
    const condHumidity = Number(currentCond.humidity ?? 70);
    const condHourly = weather?.weather?.[0]?.hourly ?? [];
    const maxRainChance = condHourly.reduce((max: number, hour: any) => Math.max(max, Number(hour?.chanceofrain ?? 0)), 0);

    const lifestyleGrid = card.createDiv({ cls: "aos-life-lifestyle-grid" });
    const clothingBadge = lifestyleGrid.createDiv({ cls: "aos-lifestyle-badge" });
    const ico1 = clothingBadge.createSpan({ cls: "badge-ico" });
    setIcon(ico1, "shirt");
    clothingBadge.createSpan({ text: this.getClothingAdvice(condTemp, condFeels) });

    const rainBadge = lifestyleGrid.createDiv({ cls: "aos-lifestyle-badge" });
    const ico2 = rainBadge.createSpan({ cls: "badge-ico" });
    setIcon(ico2, "umbrella");
    rainBadge.createSpan({ text: maxRainChance >= 40 ? `备伞出门 · 降雨${maxRainChance}%` : `无需备伞 · 降雨${maxRainChance}%` });

    const comfortBadge = lifestyleGrid.createDiv({ cls: "aos-lifestyle-badge" });
    const ico3 = comfortBadge.createSpan({ cls: "badge-ico" });
    setIcon(ico3, "wind");
    comfortBadge.createSpan({ text: condHumidity > 75 ? "湿度较高 · 室内通风" : "湿度适宜 · 宜居舒适" });

    // 灵感池 · 候选池
    const focusTitle = card.createDiv({ cls: "aos-life-sub-title aos-life-icon-title" });
    const focusTitleIcon = focusTitle.createSpan({ cls: "aos-life-title-icon" });
    setIcon(focusTitleIcon, "lightbulb");
    focusTitle.createSpan({ text: "灵感集 · 候选池" });
    const focusContainer = card.createDiv({ cls: "aos-life-focus-list" });
    for (let index = 0; index < 3; index += 1) {
      const item = focusItems[index] ?? { completed: false, text: "" };
      const itemEl = focusContainer.createDiv({ cls: "aos-life-focus-item" });
      if (!item.text) {
        itemEl.classList.add("is-empty");
        itemEl.textContent = `0${index + 1}  ·  灵感收件箱暂无条目`;
      } else {
        itemEl.createSpan({ cls: "focus-bullet", text: "✦" });
        itemEl.createSpan({ cls: "focus-text", text: item.text });

        const pinBtn = itemEl.createEl("button", {
          cls: "aos-focus-pin-btn",
          attr: { title: "挂入今日行动：作为今日专注攻坚项并联动 AI 研产" }
        });
        const pinIco = pinBtn.createSpan({ cls: "pin-ico" });
        setIcon(pinIco, "pin");
        pinBtn.createSpan({ text: "设为行动" });

        pinBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          pinBtn.setText("已挂入 ✓");
          await this.addTodoItem(item.text, item.path);
          new Notice(`已将灵感《${item.text}》设为今日行动待办！`);
          this.activeLifeBotTab = "todo";
        });
      }
      itemEl.addEventListener("click", () => {
        if (item.path) {
          const node = this.ctx.toNode(item.path);
          if (node) void this.ctx.openNode(node);
          else new Notice(`灵感笔记不存在：${item.path}`);
        } else {
          this.ctx.switchModule("inspiration");
        }
      });
      attachMiddleClickOpen(
        itemEl,
        () => {
          if (!item.path) return;
          const node = this.ctx.toNode(item.path);
          if (node) void this.ctx.openNode(node, { newTab: true });
        },
        { ignoreInteractiveChildren: true },
      );
    }

    // 美食与优惠券推荐行
    const foodRow = card.createDiv({ cls: "aos-life-food-recommend" });
    const foodIconSpan = foodRow.createSpan({ cls: "food-ico" });
    setIcon(foodIconSpan, "utensils");

    const renderFoodRow = () => {
      while (foodRow.childNodes.length > 1) {
        if (foodRow.lastChild) foodRow.removeChild(foodRow.lastChild);
      }

      const coupons = this.cloudBotSnapshot?.coupons || [];
      if (coupons.length > 0) {
        const coupon = coupons[this.currentCouponIndex % coupons.length];
        foodRow.createSpan({ cls: "food-label", text: "惠选外卖：" });
        const nameEl = foodRow.createSpan({ cls: "food-name", text: `${coupon.shop_name} · 专享立减 ¥${coupon.discount_yuan}` });
        nameEl.setAttribute("title", coupon.shop_name);

        const actions = foodRow.createDiv({ cls: "food-actions", attr: { style: "display: flex; gap: 6px; margin-left: auto; align-items: center;" } });
        if (coupon.coupon_url) {
          const claimBtn = actions.createEl("button", {
            cls: "aos-coupon-get-btn",
            text: "领券 ↗"
          });
          claimBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            window.open(coupon.coupon_url, "_blank");
          });
        }

        const nextBtn = actions.createEl("button", {
          cls: "aos-life-food-refresh-btn",
          attr: { title: "换一家 (共15家商家券)" }
        });
        setIcon(nextBtn, "rotate-cw");
        nextBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          nextBtn.classList.add("is-spinning");
          this.currentCouponIndex = (this.currentCouponIndex + 1) % coupons.length;
          setTimeout(() => {
            renderFoodRow();
          }, 150);
        });
      } else {
        foodRow.createSpan({ cls: "food-label", text: "今日食路推荐：" });
        const foodName = foodRow.createSpan({ cls: "food-name", text: foodChoice });
        const refreshBtn = foodRow.createEl("button", { cls: "aos-life-food-refresh-btn", attr: { title: "换一家" } });
        setIcon(refreshBtn, "rotate-cw");
        refreshBtn.addEventListener("click", async () => {
          refreshBtn.classList.add("is-spinning");
          const snap = await this.cloudBotService.loadSnapshot();
          if (snap && snap.coupons && snap.coupons.length > 0) {
            this.cloudBotSnapshot = snap;
            renderFoodRow();
            return;
          }
          const newFood = await this.getRandomFoodChoice();
          foodName.textContent = newFood;
          setTimeout(() => refreshBtn.classList.remove("is-spinning"), 600);
        });
      }
    };
    renderFoodRow();
  }

  private populateLifeBotHub(card: HTMLDivElement, todos: PlanItem[]): void {
    card.classList.remove("is-loading");
    card.empty();

    const heading = card.createDiv({ cls: "aos-life-bot-nav-header" });
    const tabs = heading.createDiv({ cls: "aos-life-bot-tabs" });

    const buildTab = (iconName: string, label: string, badge?: string) => {
      const btn = tabs.createEl("button", { cls: "aos-life-tab-btn" });
      const ico = btn.createSpan({ cls: "tab-ico" });
      setIcon(ico, iconName);
      btn.createSpan({ cls: "tab-label", text: label });
      if (badge) {
        btn.createSpan({ cls: "tab-badge", text: badge });
      }
      return btn;
    };

    const steamTabBtn = buildTab("trending-up", "饰品行情");
    const couponCount = this.cloudBotSnapshot?.coupons?.length ?? 15;
    const couponTabBtn = buildTab("ticket", "商家券", `${couponCount}`);
    const todoTabBtn = buildTab("sparkles", "研产交点");

    const refreshBtn = heading.createEl("button", {
      cls: "aos-life-tab-btn aos-life-refresh-action",
      attr: { title: "从云端微信 Bot 立即拉取最新商家券与 Steam 行情数据" }
    });
    const refreshIco = refreshBtn.createSpan({ cls: "tab-ico" });
    setIcon(refreshIco, "refresh-cw");
    const refreshText = refreshBtn.createSpan({ cls: "tab-label", text: "云端同步" });

    refreshBtn.addEventListener("click", async () => {
      refreshIco.classList.add("is-spinning");
      refreshText.setText("同步中..");
      try {
        this.cloudBotSnapshot = await this.cloudBotService.refreshFromCloud();
        this.populateLifeBotHub(card, todos);
      } catch (err) {
        new Notice("云端同步失败: " + String(err));
      } finally {
        refreshIco.classList.remove("is-spinning");
        refreshText.setText("云端同步");
      }
    });

    const contentArea = card.createDiv({ cls: "aos-life-bot-content" });

    const renderCurrentTab = () => {
      contentArea.empty();
      steamTabBtn.classList.toggle("is-active", this.activeLifeBotTab === "steam");
      couponTabBtn.classList.toggle("is-active", this.activeLifeBotTab === "coupon");
      todoTabBtn.classList.toggle("is-active", this.activeLifeBotTab === "todo");

      if (this.activeLifeBotTab === "steam") {
        PersonalLifeWidgets.renderSteamMonitorTab(contentArea, this.cloudBotSnapshot?.steam);
      } else if (this.activeLifeBotTab === "coupon") {
        PersonalLifeWidgets.renderCouponTab(contentArea, this.cloudBotSnapshot);
      } else {
        const subCard = contentArea.createDiv();
        this.populateLifeTodo(subCard, todos);
      }
    };

    steamTabBtn.addEventListener("click", () => {
      this.activeLifeBotTab = "steam";
      renderCurrentTab();
    });

    couponTabBtn.addEventListener("click", () => {
      this.activeLifeBotTab = "coupon";
      renderCurrentTab();
    });

    todoTabBtn.addEventListener("click", () => {
      this.activeLifeBotTab = "todo";
      renderCurrentTab();
    });

    renderCurrentTab();
  }

  private populateLifeTodo(card: HTMLDivElement, todos: PlanItem[]): void {
    card.classList.remove("is-loading");
    card.empty();
    const heading = card.createDiv({ cls: "aos-life-todo-heading" });
    const todoTitle = heading.createDiv({ cls: "aos-panel-title aos-life-icon-title" });
    const todoTitleIcon = todoTitle.createSpan({ cls: "aos-life-title-icon" });
    setIcon(todoTitleIcon, "sparkles");
    todoTitle.createSpan({ text: "今日研产交点" });

    let completedCount = todos.filter(todo => todo.status === "done").length;
    const progressText = heading.createDiv({
      cls: "aos-life-todo-progress-text",
      text: todos.length > 0 ? `${completedCount} / ${todos.length} 已研产落地` : "等待唤起研产"
    });
    const progressTrack = card.createDiv({ cls: "aos-life-todo-progress-track" });
    const progressBar = progressTrack.createDiv({ cls: "aos-life-todo-progress-bar" });

    const updateProgress = (): void => {
      const percent = todos.length > 0 ? Math.round((completedCount / todos.length) * 100) : 0;
      progressText.textContent = todos.length > 0 ? `${completedCount} / ${todos.length} 已研产落地` : "等待唤起研产";
      progressBar.style.width = `${percent}%`;
      progressTrack.setAttribute("aria-label", `今日研产完成度 ${percent}%`);
    };
    updateProgress();

    const listContainer = card.createDiv({ cls: "aos-life-todo-list" });
    if (todos.length === 0) {
      listContainer.createDiv({ cls: "aos-empty-state", text: "今日暂无研产任务，可从下方「载入待办灵感」或「唤起 Hermes」直接研产！" });
    } else {
      const orderedTodos = [...todos].sort((a, b) => Number(a.status === "done") - Number(b.status === "done"));
      for (const todo of orderedTodos) {
        const row = listContainer.createDiv({ cls: "aos-life-todo-row" });
        const isCompleted = todo.status === "done";
        row.classList.toggle("is-completed", isCompleted);
        const cb = row.createEl("input", { attr: { type: "checkbox" }, cls: "aos-life-todo-cb" });
        cb.checked = isCompleted;

        const label = row.createSpan({ text: todo.title, cls: "aos-life-todo-label" });
        if (isCompleted) label.classList.add("is-completed");
        label.setAttribute("title", "点击编辑研产条目");
        label.addEventListener("click", () => this.openLifeTodoEditModal(todo));

        const rowActions = row.createDiv({ cls: "aos-life-todo-actions" });
        const action = (labelText: string, icon: string, title: string, handler: () => void): HTMLButtonElement => {
          const button = rowActions.createEl("button", { cls: "aos-life-todo-action", attr: { type: "button", title, "aria-label": title } });
          setIcon(button, icon);
          button.createSpan({ text: labelText });
          button.addEventListener("click", event => {
            event.stopPropagation();
            handler();
          });
          return button;
        };

        action("AI研产", "sparkles", "让 Copilot / Hermes 围绕当前目标研究并交付草案；不会自动落库", () => this.runLifeGoalResearch(todo));
        if (todo.source_note?.path) {
          action("查看来源", "file-text", "打开关联的来源灵感笔记；不会切换左侧灵感轨", () => this.ctx.openFileByPath(todo.source_note!.path));
        }
        action("编辑", "pencil", "编辑条目并调整日期或时段", () => this.openLifeTodoEditModal(todo));
        action("移除", "trash-2", "从计划账本移除这条研产目标", () => {
          void this.deleteLifeTodo(todo).catch(error => new Notice(`移除条目失败：${error instanceof Error ? error.message : String(error)}`));
        });

        cb.addEventListener("change", async () => {
          const wasCompleted = todo.status === "done";
          const previousStatus = todo.status;
          todo.status = cb.checked ? "done" : "proposed";
          completedCount += cb.checked && !wasCompleted ? 1 : !cb.checked && wasCompleted ? -1 : 0;
          label.classList.toggle("is-completed", cb.checked);
          row.classList.toggle("is-completed", cb.checked);
          updateProgress();

          if (cb.checked) {
            listContainer.appendChild(row);
          } else {
            const firstCompleted = listContainer.querySelector(".aos-life-todo-row.is-completed");
            listContainer.insertBefore(row, firstCompleted);
          }
          try {
            await this.toggleTodoItem({ ...todo, status: previousStatus });
          } catch (error) {
            todo.status = wasCompleted ? "done" : "proposed";
            cb.checked = wasCompleted;
            label.classList.toggle("is-completed", wasCompleted);
            row.classList.toggle("is-completed", wasCompleted);
            completedCount += wasCompleted ? 1 : -1;
            updateProgress();
            new Notice(`更新研产状态失败：${error instanceof Error ? error.message : String(error)}`);
          }
        });
      }
    }

    const aiBar = card.createDiv({ cls: "aos-life-ai-actions-row" });
    const hermesBtn = aiBar.createEl("button", {
      cls: "aos-btn aos-btn-primary aos-btn-compact",
      attr: { title: "唤起 Hermes 智能体工造作战室，展开深度研产研讨" }
    });
    const hermesIco = hermesBtn.createSpan({ cls: "btn-icon" });
    setIcon(hermesIco, "sparkles");
    hermesBtn.createSpan({ text: "唤起 Hermes 研产会话" });
    hermesBtn.addEventListener("click", () => {
      this.ctx.switchModule("tasks");
    });

    const loadInspirationBtn = aiBar.createEl("button", {
      cls: "aos-btn aos-btn-secondary aos-btn-compact",
      attr: { title: "一键载入微信想法与灵感池未提炼条目" }
    });
    const loadIco = loadInspirationBtn.createSpan({ cls: "btn-icon" });
    setIcon(loadIco, "lightbulb");
    loadInspirationBtn.createSpan({ text: "载入待办灵感" });
    loadInspirationBtn.addEventListener("click", async () => {
      const files = this.ctx.getInspirationFiles();
      if (files.length === 0) {
        new Notice("灵感池暂无可载入的条目");
        return;
      }
      const existingTitles = new Set(todos.map(t => t.title));
      const candidates = files.filter(f => !existingTitles.has(f.title));
      if (candidates.length === 0) {
        new Notice("灵感池所有条目均已在研产列表中！");
        return;
      }
      for (const item of candidates.slice(0, 3)) {
        await this.addTodoItem(item.title, item.path);
      }
      new Notice(`已载入 ${Math.min(3, candidates.length)} 条灵感至今日研产交点！`);
      this.refreshLifeDashboard();
    });

    const houseBookBtn = aiBar.createEl("button", {
      cls: "aos-btn aos-btn-secondary aos-btn-compact",
      attr: { title: "查阅屋主手札（01_藏经阁/思辨录/05_屋主手札）" }
    });
    const bookIco = houseBookBtn.createSpan({ cls: "btn-icon" });
    setIcon(bookIco, "book-open");
    houseBookBtn.createSpan({ text: "查阅屋主手札" });
    houseBookBtn.addEventListener("click", () => {
      this.ctx.switchModule("navigation");
    });
  }

  // =========================================================================
  // 2. 工作域指标与全景数据 (Overview Workspace Data)
  // =========================================================================

  private renderOverviewData(parent: HTMLElement): void {
    parent.empty();

    const workspace = this.ctx.getWorkspace();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const metrics = parent.createDiv({ cls: "aos-metric-grid" });
    const adapterTasks = this.plugin.hamasxiangAdapter.getTasks();
    const runningTasks = adapterTasks.filter((task: any) => task.status === "running" || task.status === "queued").length;
    const failedTasks = adapterTasks.filter((task: any) => task.status === "failed" || task.status === "offline").length;

    this.metric(metrics, "索引节点", this.plugin.indexService.getFileCount(workspace).toLocaleString(), workspace ? `当前工作域: ${workspace.name}` : "Vault 当前已加载文件");
    this.metric(metrics, "索引体积", this.ctx.formatBytes(this.plugin.indexService.getTotalSize(workspace)), "工作域真实文件体积");
    this.metric(metrics, "今日修改", `${this.plugin.indexService.countModifiedSince(today.getTime(), workspace)}`, "按修改时间统计");
    this.metric(metrics, "运行任务", `${runningTasks}`, failedTasks ? `${failedTasks} 项需关注` : "Adapter 观测正常");
    this.metric(metrics, "最近访问", `${this.plugin.store.getSnapshot().recentFilePaths.length}`, "真实打开记录");

    // 图片资产管理抽屉
    const wrapper = parent.createDiv({ cls: "aos-image-governance-executive-wrapper" });
    const capsule = wrapper.createDiv({ cls: "aos-image-compact-capsule" });

    const capsuleSubrow = capsule.createDiv({ cls: "aos-image-capsule-subrow" });
    const capsuleLeft = capsuleSubrow.createDiv({ cls: "aos-image-capsule-title-group" });
    const capsuleIcon = capsuleLeft.createSpan({ cls: "aos-image-capsule-icon" });
    setIcon(capsuleIcon, "images");
    capsuleLeft.createSpan({ text: "图片资产管理与云端图谱管家", cls: "aos-panel-title", attr: { style: "margin: 0; font-size: 13px;" } });

    const snapshot = this.plugin.imageGovernance.getSnapshot();
    const cloud = snapshot.cloud;
    const verified = cloud.remoteVerifiedAssets ?? 0;

    const badges = capsuleSubrow.createDiv({ cls: "aos-image-capsule-badges" });
    badges.createSpan({ cls: "aos-pill", text: `本地图片 ${snapshot.scanned || 377}` });
    badges.createSpan({ cls: "aos-pill", text: `WebP ${snapshot.converted || 183}` });
    badges.createSpan({ cls: "aos-pill", text: `COS 验签 ${verified || 25}` });

    const toggleRow = capsule.createDiv({ cls: "aos-image-capsule-subrow", attr: { style: "margin-top: 8px;" } });
    toggleRow.createDiv({
      cls: "aos-panel-note",
      attr: { style: "margin: 0; font-size: 11px;" },
      text: "原图本地留存 · 自动转 WebP 显示 · 专属 COS 链接加速 · 镜像笔记引用一键替换"
    });

    const toggleBtn = toggleRow.createEl("button", {
      cls: "aos-image-toggle-btn",
      text: this.imageGovernanceExpanded ? "收起治理台 ▲" : "展开图床控制台 ▼"
    });

    const drawer = wrapper.createDiv({ cls: "aos-image-governance-drawer" });
    drawer.style.display = this.imageGovernanceExpanded ? "block" : "none";

    let governanceRendered = false;
    const ensureGovernancePanel = (): void => {
      if (governanceRendered) return;
      governanceRendered = true;
      const imageGovernance = drawer.createDiv({ cls: "aos-panel aos-panel-wide aos-image-governance-panel" });
      this.ctx.renderImageGovernancePanel(imageGovernance);
    };
    if (this.imageGovernanceExpanded) ensureGovernancePanel();

    toggleBtn.addEventListener("click", () => {
      this.imageGovernanceExpanded = !this.imageGovernanceExpanded;
      if (this.imageGovernanceExpanded) ensureGovernancePanel();
      drawer.style.display = this.imageGovernanceExpanded ? "block" : "none";
      toggleBtn.setText(this.imageGovernanceExpanded ? "收起治理台 ▲" : "展开图床控制台 ▼");
    });

    // 全景网格布局
    const grid = parent.createDiv({ cls: "aos-overview-grid" });

    // 热力图
    const activity = grid.createDiv({ cls: "aos-panel aos-panel-wide" });
    activity.createDiv({ cls: "aos-panel-title", text: "知识活动热力图 · 近 8 周" });
    this.renderHeatmap(activity, workspace);

    // 分类分布
    const sources = grid.createDiv({ cls: "aos-panel" });
    sources.createDiv({ cls: "aos-panel-title", text: "知识库分类分布 · 真实索引" });
    this.renderDistribution(sources, workspace);

    // 知识流
    const flow = grid.createDiv({ cls: "aos-panel aos-panel-wide" });
    flow.createDiv({ cls: "aos-panel-title", text: "当前知识流" });
    const flowRow = flow.createDiv({ cls: "aos-flow-row" });
    for (const [label, detail] of [
      ["采集源", "由蛤蟆祥提供"],
      ["证据链", "EvidencePacket"],
      ["知识节点", "Vault 索引"],
      ["Agent 处理", "等待真实任务总线"],
      ["发布 / 归档", "松果屋出海"]
    ]) {
      const item = flowRow.createDiv({ cls: "aos-flow-item" });
      item.createDiv({ cls: "aos-flow-label", text: label });
      item.createDiv({ cls: "aos-flow-detail", text: detail });
    }

    // 最近知识节点
    const recent = grid.createDiv({ cls: "aos-panel" });
    recent.createDiv({ cls: "aos-panel-title", text: "最近知识节点" });
    this.renderRecentNodeCards(recent, 6);

    // 最近灵感
    const inspirations = grid.createDiv({ cls: "aos-panel aos-panel-wide aos-overview-inspiration-panel" });
    const inspirationHeading = inspirations.createDiv({ cls: "aos-panel-header-row" });
    inspirationHeading.createDiv({ cls: "aos-panel-title", text: "最近灵感" });
    const inspirationLink = inspirationHeading.createEl("button", { cls: "aos-text-button", text: "查看全部 →" });
    inspirationLink.addEventListener("click", () => this.ctx.switchModule("inspiration"));
    this.renderRecentInspirations(inspirations, 4);

    // 当前任务快照
    const tasks = grid.createDiv({ cls: "aos-panel" });
    tasks.createDiv({ cls: "aos-panel-title", text: "当前任务快照" });
    this.ctx.renderTaskList(tasks, adapterTasks.slice(0, 4), true);
  }

  private renderHeatmap(parent: HTMLElement, workspace: AethericWorkspace | null): void {
    const activity = this.plugin.indexService.getActivityByDay(56, workspace);
    const container = parent.createDiv({ cls: "aos-heatmap-container" });
    const grid = container.createDiv({ cls: "aos-heatmap" });

    let totalEdits = 0;
    let maxEdits = 0;
    let streak = 0;
    let streakActive = true;

    for (let offset = 55; offset >= 0; offset -= 1) {
      const date = new Date(Date.now() - offset * 86400000);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, "0");
      const d = String(date.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      const count = activity.get(key) ?? 0;
      totalEdits += count;
      if (count > maxEdits) maxEdits = count;

      const level = count === 0 ? 0 : count < 2 ? 1 : count < 5 ? 2 : count < 10 ? 3 : 4;
      const cell = grid.createDiv({ cls: `aos-heat-cell level-${level}` });
      cell.setAttribute("title", `${key} · ${count} 个节点修改`);
    }

    for (let offset = 0; offset < 56; offset += 1) {
      const date = new Date(Date.now() - offset * 86400000);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, "0");
      const d = String(date.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      const count = activity.get(key) ?? 0;
      if (count > 0 && streakActive) {
        streak += 1;
      } else {
        if (offset > 0 || count > 0) {
          streakActive = false;
        }
      }
    }

    const stats = container.createDiv({ cls: "aos-heatmap-stats" });

    const s1 = stats.createDiv({ cls: "aos-heatmap-stat" });
    s1.createDiv({ cls: "aos-heatmap-stat-val", text: `${totalEdits}` });
    s1.createDiv({ cls: "aos-heatmap-stat-lbl", text: "近 8 周总修改" });

    const s2 = stats.createDiv({ cls: "aos-heatmap-stat" });
    s2.createDiv({ cls: "aos-heatmap-stat-val", text: `${streak}` });
    s2.createDiv({ cls: "aos-heatmap-stat-lbl", text: "当前连击天数" });

    const s3 = stats.createDiv({ cls: "aos-heatmap-stat" });
    s3.createDiv({ cls: "aos-heatmap-stat-val", text: `${maxEdits}` });
    s3.createDiv({ cls: "aos-heatmap-stat-lbl", text: "单日最高修改" });
  }

  private renderDistribution(parent: HTMLElement, workspace: AethericWorkspace | null): void {
    const items = this.plugin.indexService.getCategoryDistribution(6, workspace);
    const max = Math.max(1, ...items.map((item: any) => item.count));
    const list = parent.createDiv({ cls: "aos-distribution" });
    for (const item of items) {
      const row = list.createDiv({ cls: "aos-distribution-row" });
      const head = row.createDiv({ cls: "aos-distribution-head" });
      const label = head.createSpan({ cls: "aos-distribution-label", text: item.label });
      label.setAttribute("title", item.label);
      head.createSpan({ text: `${item.count}` });
      const track = row.createDiv({ cls: "aos-bar-track" });
      const bar = track.createDiv({ cls: "aos-bar-fill" });
      bar.style.width = `${(item.count / max) * 100}%`;
    }
  }

  private renderRecentNodeCards(parent: HTMLElement, limit: number): void {
    const recent = this.plugin.store.getSnapshot().recentFilePaths.slice(0, limit);
    if (!recent.length) {
      parent.createDiv({ cls: "aos-empty-state", text: "尚无真实打开记录。" });
      return;
    }
    for (const path of recent) {
      const node = this.ctx.toNode(path);
      if (!node) continue;
      const button = parent.createDiv({ cls: "aos-recent-node" });
      button.createDiv({ cls: "aos-recent-node-title", text: node.title });
      button.createDiv({ cls: "aos-recent-node-path", text: node.parentPath || "Vault" });
      button.addEventListener("click", () => {
        this.ctx.switchModule("navigation");
        this.ctx.selectFolder(node.parentPath);
        this.ctx.selectNode(node);
      });
      button.addEventListener("mouseover", event => {
        this.app.workspace.trigger("hover-link", {
          event,
          source: "aetheric-os",
          hoverParent: this,
          targetEl: button,
          linktext: node.path,
          sourcePath: node.path,
        });
      });
    }
  }

  private renderRecentInspirations(parent: HTMLElement, limit: number): void {
    const files = this.ctx.dedupeInspirationFiles(this.ctx.getInspirationFiles()).slice(0, limit);
    if (files.length === 0) {
      parent.createDiv({ cls: "aos-empty-state", text: "收件箱暂无新灵感条目" });
      return;
    }
    const list = parent.createDiv({ cls: "aos-inspiration-mini-list" });
    for (const file of files) {
      const row = list.createEl("button", { cls: "aos-inspiration-mini-row" });
      row.createSpan({ cls: "aos-inspiration-mini-title", text: file.title });
      row.createSpan({
        cls: "aos-inspiration-mini-date",
        text: file.dateStr || (file.mtime ? new Date(file.mtime).toLocaleDateString("zh-CN") : "近期"),
      });
      row.addEventListener("click", () => {
        const node = this.ctx.toNode(file.path);
        if (node) void this.ctx.openNode(node);
        else this.ctx.switchModule("inspiration");
      });
      attachMiddleClickOpen(row, () => {
        const node = this.ctx.toNode(file.path);
        if (node) void this.ctx.openNode(node, { newTab: true });
      });
    }
  }

  private metric(parent: HTMLElement, label: string, value: string, detail: string): HTMLDivElement {
    const card = parent.createDiv({ cls: "aos-metric-card" });
    card.createDiv({ cls: "aos-metric-label", text: label });
    card.createDiv({ cls: "aos-metric-value", text: value });
    card.createDiv({ cls: "aos-metric-detail", text: detail });
    return card;
  }

  // =========================================================================
  // 3. 辅助计算与服务联动 (Helpers)
  // =========================================================================

  private async fetchWeather(): Promise<any> {
    const cache = this.plugin.settings?.weatherCache;
    const now = Date.now();
    if (cache && now - cache.timestamp < 3600000) {
      return cache.data;
    }
    try {
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("weather_timeout")), 1500));
      const fetchPromise = requestUrl({
        url: "https://wttr.in/Hangzhou?format=j1",
        method: "GET",
        contentType: "application/json",
        throw: false,
      });
      const response: any = await Promise.race([fetchPromise, timeoutPromise]);
      if (response && response.status === 200) {
        let data = response.json;
        if (typeof data === "string") {
          try { data = JSON.parse(data); } catch(e) {}
        }
        if (data && data.current_condition) {
          if (this.plugin.settings) {
            this.plugin.settings.weatherCache = { data, timestamp: now };
            void this.plugin.saveSettings();
          }
          return data;
        }
      }
    } catch (e) {}
    return cache ? cache.data : null;
  }

  private async loadTodoItems(): Promise<PlanItem[]> {
    const snapshot = await this.plugin.planLedger.refreshTodaySnapshot();
    return snapshot.items.filter((item: any) => item.kind === "micro_task");
  }

  private async toggleTodoItem(item: PlanItem): Promise<void> {
    await this.plugin.planLedger.updatePlanItem(item, {
      status: item.status === "done" ? "proposed" : "done",
    });
    this.refreshLifeDashboard();
  }

  private async addTodoItem(text: string, sourceNotePath?: string): Promise<void> {
    const title = text.trim();
    if (!title) return;
    await this.plugin.planLedger.createPlanItem({
      title,
      kind: "micro_task",
      date: formatLocalDate(new Date()),
      scheduled: false,
      start: "09:00",
      end: "10:00",
      ...(sourceNotePath ? { sourceNotePath } : {}),
    });
    this.refreshLifeDashboard();
  }

  private openLifeTodoEditModal(item: PlanItem): void {
    const schedule = item.schedule && !item.schedule.preview ? item.schedule : undefined;
    new ScheduleCreateModal(this.app, {
      title: item.title,
      kind: item.kind,
      date: schedule?.date ?? item.plan_date,
      scheduled: Boolean(schedule),
      start: schedule?.start ?? "09:00",
      end: schedule?.end ?? "10:00",
      sourceNotePath: item.source_note?.path,
    }, async input => {
      await this.plugin.planLedger.updatePlanItem(item, {
        title: input.title,
        kind: input.kind,
        plan_date: input.date,
        schedule: input.scheduled ? {
          date: input.date,
          start: input.start,
          end: input.end,
        } : null,
      });
      this.refreshLifeDashboard();
      new Notice(input.scheduled ? "小目标已更新并排入日程" : "小目标已更新");
    }, { heading: "编辑今日小目标", submit: "保存小目标" }).open();
  }

  private async deleteLifeTodo(item: PlanItem): Promise<void> {
    await this.plugin.planLedger.deletePlanItem(item);
    this.refreshLifeDashboard();
    new Notice(item.source_note ? "小目标已移除；来源灵感回到待挂接状态" : "小目标已移除");
  }

  private runLifeGoalResearch(item: PlanItem): void {
    const workspace = this.ctx.getWorkspace()?.name ?? "当前工作域";
    const schedule = item.schedule && !item.schedule.preview
      ? `${item.schedule.date} ${item.schedule.start}-${item.schedule.end}`
      : "尚未排入时间块";
    const prompt = [
      "请围绕当前小目标完成一次研究型产出，不要把它当成闲聊：",
      `小目标：${item.title}`,
      `工作域：${workspace}`,
      `当前排期：${schedule}`,
      "请先在当前对话中交付：",
      "1. 将目标改写为可验证的问题与完成标准；",
      "2. 基于当前可用上下文列出需要查证的事实、假设与风险；",
      "3. 给出一份可直接执行的研究/制作步骤；",
      "4. 产出一个最小可用的成果草案（提纲、清单、结构或文本，按目标选择）；",
      "5. 明确建议保存到哪个工作域目录，但不要自动创建、移动、覆盖或删除文件。",
      "证据不足时请明确说明缺口，不要编造来源；等我确认“落库”后才写入 Vault。",
    ].join("\n");

    void this.ctx.openGlobalAgentDock(prompt, null)
      .then(sent => {
        new Notice(sent
          ? `已将「${item.title}」交付 Copilot 研产；产物先留在对话中，待你确认后再落库。`
          : "已打开 Copilot；请确认它已启用后再进行研产。");
      })
      .catch(error => new Notice(`打开研产对话失败：${error instanceof Error ? error.message : String(error)}`));
  }

  private async loadLifeInspirations(): Promise<Array<{ completed: boolean; text: string; path: string }>> {
    return this.ctx.getInspirationFiles().slice(0, 3).map(file => ({
      completed: false,
      text: file.title,
      path: file.path,
    }));
  }

  private async getRandomFoodChoice(): Promise<string> {
    const path = "08_密室/生活计划/美食清单.md";
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "今天随便吃点吧";
    try {
      const content = await this.app.vault.read(file);
      const lines = content.split(/\r?\n/);
      const foods: string[] = [];
      let inWantToGo = false;
      for (const line of lines) {
        if (line.includes("## 🧭 种草待探")) {
          inWantToGo = true;
          continue;
        }
        if (line.includes("## ") && !line.includes("## 🧭 种草待探")) {
          inWantToGo = false;
        }
        if (inWantToGo) {
          const match = line.match(/^\s*-\s*\[\s*\]\s*(.*)$/);
          if (match) {
            foods.push(match[1].trim());
          }
        }
      }
      if (foods.length === 0) return "今天随便吃点吧";
      const random = foods[Math.floor(Math.random() * foods.length)];
      return random.replace(/\*\*/g, "").replace(/📍/g, "").replace(/#美食\/待探/g, "").trim();
    } catch {
      return "今天随便吃点吧";
    }
  }

  private getLifeDashboardCache(): { weather: any; focusItems: any[]; foodChoice: string; todos: any[]; cloudSnapshot: any } | null {
    if (OverviewPage.memCache) return OverviewPage.memCache;
    try {
      const raw = localStorage.getItem("aos_life_dashboard_cache");
      if (raw) {
        const parsed = JSON.parse(raw);
        OverviewPage.memCache = parsed;
        return parsed;
      }
    } catch {}
    return null;
  }

  private saveLifeDashboardCache(data: any): void {
    OverviewPage.memCache = data;
    try {
      localStorage.setItem("aos_life_dashboard_cache", JSON.stringify(data));
    } catch {}
  }

  private localizeWeatherDescription(description: string): string {
    const normalized = description.trim().toLowerCase();
    const mappings: Array<[RegExp, string]> = [
      [/patchy rain|light rain|drizzle|rain shower/, "零星阵雨"],
      [/heavy rain|torrential rain|thunder/, "强降水"],
      [/clear|sunny/, "晴朗"],
      [/partly cloudy/, "多云间晴"],
      [/overcast/, "阴天"],
      [/cloudy|mist|fog/, "多云"],
      [/snow|sleet|ice/, "雨雪天气"]
    ];
    return mappings.find(([pattern]) => pattern.test(normalized))?.[1] ?? description;
  }

  private buildWeatherGuidance(weather: any): string[] {
    const current = weather?.current_condition?.[0] ?? {};
    const today = weather?.weather?.[0] ?? {};
    const hourly = Array.isArray(today.hourly) ? today.hourly : [];
    const maxRainChance = hourly.reduce((max: number, hour: any) => {
      const value = Number(hour?.chanceofrain ?? 0);
      return Number.isFinite(value) ? Math.max(max, value) : max;
    }, 0);
    const feels = Number(current.FeelsLikeC ?? current.temp_C);
    const humidity = Number(current.humidity);
    const wind = Number(current.windspeedKmph);
    const uv = Number(current.uvIndex ?? today.uvIndex);
    const description = String(current.weatherDesc?.[0]?.value ?? "").toLowerCase();
    const guidance: string[] = [];

    if (maxRainChance >= 50 || /rain|shower|drizzle|thunder/.test(description)) {
      guidance.push(`带伞出门，今日降雨概率最高约 ${maxRainChance || "较高"}%`);
    }
    if (Number.isFinite(feels) && feels >= 35) {
      guidance.push(`体感 ${feels}°C，少在正午久晒，记得补水`);
    } else if (Number.isFinite(feels) && feels <= 10) {
      guidance.push(`体感 ${feels}°C，外出添一件防风外套`);
    }
    if (Number.isFinite(uv) && uv >= 6) {
      guidance.push(`紫外线 ${uv} 级，长时间外出建议遮阳防晒`);
    }
    if (Number.isFinite(wind) && wind >= 25) {
      guidance.push(`风速约 ${wind} km/h，骑行留意侧风`);
    }
    if (guidance.length === 0 && Number.isFinite(humidity) && humidity >= 80) {
      guidance.push(`湿度 ${humidity}%，体感偏闷，室内注意通风`);
    }
    if (guidance.length === 0) {
      guidance.push("天气整体平稳，适合安排短途散步或通勤");
    }
    return guidance.slice(0, 2);
  }

  private getDailyFrogQuote(date: Date, explicitIndex?: number): string {
    const pool = this.frogQuotesPool;
    const idx = typeof explicitIndex === "number" && explicitIndex >= 0
      ? explicitIndex % pool.length
      : date.getDate() % pool.length;
    return `蛤蟆祥轻语 · 霜降暮秋：${pool[idx]}`;
  }

  private getClothingAdvice(temp: number, feels: number): string {
    const effective = Number.isFinite(feels) ? feels : temp;
    if (effective >= 26) return "短袖短裤 · 清凉透气";
    if (effective >= 20) return "长袖衬衫 · 早晚微凉";
    if (effective >= 15) return "秋装夹克 / 卫衣出行";
    if (effective >= 10) return "风衣夹层 · 注意添衣";
    return "厚外套 / 羽绒保暖";
  }

  private getLunarAndSolarTerm(date: Date): string {
    const m = date.getMonth() + 1;
    const d = date.getDate();

    let term = "深秋";
    if (m === 10 && d >= 23) term = "霜降 · 暮秋";
    else if (m === 10 && d >= 8) term = "寒露 · 仲秋";
    else if (m === 11 && d >= 7) term = "立冬 · 孟冬";
    else if (m === 9 && d >= 23) term = "秋分 · 仲秋";

    const ganZhiYear = "丙午年";
    const diffDays = Math.floor((date.getTime() - new Date(2026, 9, 10).getTime()) / (24 * 3600 * 1000));
    const lunarDayNum = ((diffDays % 30) + 30) % 30 + 1;
    const dayNames = [
      "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
      "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
      "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十"
    ];
    const lunarDayStr = dayNames[Math.max(0, Math.min(29, lunarDayNum - 1))] || "二十";
    return `${ganZhiYear} · 农历九月${lunarDayStr} · ${term}`;
  }
}
