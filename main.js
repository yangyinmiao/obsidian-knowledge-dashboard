const { ItemView, MarkdownRenderChild, Plugin, PluginSettingTab, Setting } = require("obsidian");

const VIEW_LANGUAGE = "knowledge-dashboard";
const VIEW_TYPE = "knowledge-dashboard-view";
const DEFAULT_SETTINGS = {
  dashboardTitle: "知识库导航",
  dashboardSubtitle: "先看整体健康度，再按领域和状态钻取到具体笔记",
  defaultScope: "vault",
  scopes: [{ id: "vault", name: "整个知识库", path: "", showChildren: true }],
  excludedFolders: [],
  ignoredBasenames: ["index"],
  properties: {
    status: "status",
    domains: "domains",
    type: "type",
    mastery: "mastery",
    updated: "updated",
  },
  completeStatuses: ["complete"],
  draftStatuses: ["draft"],
  catalogPageSize: 4,
  domainLimit: 6,
  colors: {
    complete: "#4d9a72",
    draft: "#d99b3d",
    missing: "#c96565",
  },
};

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

function normalizePath(value) {
  return String(value || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function normalizeList(value) {
  const values = Array.isArray(value) ? value : String(value || "").split(/[\n,]/);
  return [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
}

function normalizeSettings(data) {
  const defaults = cloneDefaults();
  const input = data && typeof data === "object" ? data : {};
  const sourceScopes = Array.isArray(input.scopes) && input.scopes.length ? input.scopes : defaults.scopes;
  const seen = new Set();
  const scopes = sourceScopes.map((scope, index) => {
    let id = String(scope?.id || `scope-${index + 1}`).replace(/[^a-zA-Z0-9_-]/g, "-");
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    return {
      id,
      name: String(scope?.name || scope?.path || `范围 ${index + 1}`).trim(),
      path: normalizePath(scope?.path),
      showChildren: Boolean(scope?.showChildren),
    };
  });
  const defaultScope = scopes.some((scope) => scope.id === input.defaultScope)
    ? input.defaultScope
    : scopes[0].id;
  return {
    dashboardTitle: String(input.dashboardTitle || defaults.dashboardTitle).trim(),
    dashboardSubtitle: String(input.dashboardSubtitle ?? defaults.dashboardSubtitle).trim(),
    defaultScope,
    scopes,
    excludedFolders: normalizeList(input.excludedFolders).map(normalizePath),
    ignoredBasenames: normalizeList(input.ignoredBasenames).map((name) => name.toLowerCase()),
    properties: { ...defaults.properties, ...(input.properties || {}) },
    completeStatuses: normalizeList(input.completeStatuses || defaults.completeStatuses),
    draftStatuses: normalizeList(input.draftStatuses || defaults.draftStatuses),
    catalogPageSize: Math.max(1, Number.parseInt(input.catalogPageSize, 10) || defaults.catalogPageSize),
    domainLimit: Math.max(1, Number.parseInt(input.domainLimit, 10) || defaults.domainLimit),
    colors: { ...defaults.colors, ...(input.colors || {}) },
  };
}

function parseBlockConfig(source) {
  const config = {};
  for (const line of String(source || "").split("\n")) {
    const match = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (match) config[match[1]] = match[2];
  }
  return config;
}

class KnowledgeDashboardPlugin extends Plugin {
  async onload() {
    this.settings = normalizeSettings(await this.loadData());
    this.renderers = new Set();
    this.refreshTimer = null;

    this.registerView(VIEW_TYPE, (leaf) => new KnowledgeDashboardView(leaf, this));

    this.registerMarkdownCodeBlockProcessor(VIEW_LANGUAGE, (source, el, ctx) => {
      const renderer = new KnowledgeDashboardRenderer(this, el, ctx.sourcePath, parseBlockConfig(source));
      ctx.addChild(renderer);
    });

    this.addSettingTab(new KnowledgeDashboardSettingTab(this.app, this));

    this.addRibbonIcon("layout-dashboard", "打开知识库导航", () => {
      void this.openDashboard();
    });

    this.addCommand({
      id: "open-knowledge-dashboard",
      name: "打开知识库导航",
      callback: () => this.openDashboard(),
    });

    const schedule = () => this.scheduleRefresh();
    this.registerEvent(this.app.metadataCache.on("changed", schedule));
    this.registerEvent(this.app.vault.on("create", schedule));
    this.registerEvent(this.app.vault.on("modify", schedule));
    this.registerEvent(this.app.vault.on("delete", schedule));
    this.registerEvent(this.app.vault.on("rename", schedule));
  }

  onunload() {
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
    this.renderers.clear();
  }

  async openDashboard() {
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.scheduleRefresh();
  }

  scheduleRefresh() {
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      for (const renderer of this.renderers) renderer.render();
    }, 250);
  }
}

class KnowledgeDashboardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.renderer = null;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return this.plugin.settings.dashboardTitle || "Knowledge Dashboard";
  }

  getIcon() {
    return "layout-dashboard";
  }

  async onOpen() {
    const container = this.contentEl || this.containerEl.children[1];
    container.empty();
    this.renderer = new KnowledgeDashboardRenderer(this.plugin, container, "");
    this.addChild(this.renderer);
  }

  async onClose() {
    this.renderer = null;
  }
}

class KnowledgeDashboardRenderer extends MarkdownRenderChild {
  constructor(plugin, containerEl, sourcePath, blockConfig = {}) {
    super(containerEl);
    this.plugin = plugin;
    this.sourcePath = sourcePath;
    this.blockConfig = blockConfig;
    this.scope = this.resolveInitialScope(blockConfig.scope);
    this.domain = "all";
    this.status = "all";
    this.type = "all";
    this.search = "";
    this.limit = this.pageSize();
    this.domainsExpanded = false;
  }

  resolveInitialScope(requested) {
    const scopes = this.plugin.settings.scopes;
    if (requested) {
      const match = scopes.find((scope) => scope.id === requested || scope.name === requested || scope.path === normalizePath(requested));
      if (match) return match.id;
    }
    return this.plugin.settings.defaultScope;
  }

  pageSize() {
    return Math.max(1, Number.parseInt(this.blockConfig.limit, 10) || this.plugin.settings.catalogPageSize);
  }

  onload() {
    this.plugin.renderers.add(this);
    this.render();
  }

  onunload() {
    this.plugin.renderers.delete(this);
  }

  render() {
    const configuredScopeExists = this.plugin.settings.scopes.some((scope) => scope.id === this.scope);
    const childScopeExists = this.scope.startsWith("folder:")
      && this.availableChildFolderPaths().includes(this.scopeFolderPath());
    if (!configuredScopeExists && !childScopeExists) {
      this.scope = this.plugin.settings.defaultScope;
    }
    const allNotes = this.collectNotes();
    const scopedNotes = allNotes.filter((note) => this.inScope(note));
    const container = this.containerEl;
    container.empty();

    const root = container.createDiv({ cls: "kd-dashboard" });
    const colors = this.plugin.settings.colors;
    if (root.style?.setProperty) {
      root.style.setProperty("--kd-complete", colors.complete);
      root.style.setProperty("--kd-draft", colors.draft);
      root.style.setProperty("--kd-danger", colors.missing);
    }
    this.renderTopbar(root);
    this.renderHeader(root);
    this.renderMetrics(root, scopedNotes);
    this.renderOverview(root, scopedNotes, allNotes);
    this.renderCatalog(root, scopedNotes);
  }

  collectNotes() {
    const settings = this.plugin.settings;
    const keys = settings.properties;
    return this.plugin.app.vault
      .getMarkdownFiles()
      .filter((file) => !file.path.startsWith("."))
      .filter((file) => !settings.ignoredBasenames.includes(file.basename.toLowerCase()))
      .filter((file) => !settings.excludedFolders.some((folder) => file.path === folder || file.path.startsWith(`${folder}/`)))
      .map((file) => {
        const frontmatter = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter || {};
        return {
          file,
          title: file.basename,
          type: this.asText(frontmatter[keys.type]),
          status: this.asText(frontmatter[keys.status]),
          domains: this.asList(frontmatter[keys.domains]),
          mastery: frontmatter[keys.mastery] ?? "",
          updated: this.asDateText(frontmatter[keys.updated], file.stat.mtime),
        };
      });
  }

  asText(value) {
    if (value === null || value === undefined) return "";
    return String(value).trim();
  }

  asList(value) {
    if (Array.isArray(value)) {
      return [...new Set(value.map((item) => this.asText(item)).filter(Boolean))];
    }
    const text = this.asText(value);
    return text ? [text] : [];
  }

  asDateText(value, fallbackMillis) {
    const text = this.asText(value);
    if (text) return text.slice(0, 10);
    const date = new Date(fallbackMillis);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  inScope(note) {
    const path = note.file.path;
    const folderPath = this.scopeFolderPath();
    return !folderPath || path === folderPath || path.startsWith(`${folderPath}/`);
  }

  childFolders(scope) {
    const root = scope.path
      ? this.plugin.app.vault.getAbstractFileByPath(scope.path)
      : this.plugin.app.vault.getRoot();
    if (!root || !Array.isArray(root.children)) return [];
    return root.children
      .filter((item) => Array.isArray(item.children))
      .filter((item) => !item.path.startsWith("."))
      .filter((item) => !this.plugin.settings.excludedFolders.some((folder) => item.path === folder || item.path.startsWith(`${folder}/`)))
      .sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
  }

  availableChildFolderPaths() {
    return this.plugin.settings.scopes
      .filter((scope) => scope.showChildren)
      .flatMap((scope) => this.childFolders(scope).map((folder) => folder.path));
  }

  scopeFolderPath() {
    if (this.scope.startsWith("folder:")) return this.scope.slice(7);
    return this.plugin.settings.scopes.find((scope) => scope.id === this.scope)?.path || "";
  }

  renderTopbar(root) {
    const bar = root.createDiv({ cls: "kd-topbar" });
    bar.createSpan({ text: `首页 / ${this.plugin.settings.dashboardTitle}`, cls: "kd-breadcrumb" });
    bar.createSpan({ text: `数据范围：${this.scopeLabel()}`, cls: "kd-range-label" });
  }

  renderHeader(root) {
    const header = root.createDiv({ cls: "kd-header" });
    const copy = header.createDiv({ cls: "kd-header-copy" });
    copy.createEl("h1", { text: this.plugin.settings.dashboardTitle });
    copy.createEl("p", { text: this.plugin.settings.dashboardSubtitle });

    const scopeWrap = header.createDiv({ cls: "kd-scope-control" });
    scopeWrap.createSpan({ text: "范围：" });
    const select = scopeWrap.createEl("select", { attr: { "aria-label": "选择统计范围" } });

    const scopeGroup = select.createEl("optgroup", { attr: { label: "已配置范围" } });
    for (const scope of this.plugin.settings.scopes) {
      const option = scopeGroup.createEl("option", { text: scope.name });
      option.value = scope.id;
      option.selected = scope.id === this.scope;
    }

    for (const scope of this.plugin.settings.scopes.filter((item) => item.showChildren)) {
      const folders = this.childFolders(scope);
      if (!folders.length) continue;
      const group = select.createEl("optgroup", { attr: { label: `${scope.name}下的一级目录` } });
      for (const folder of folders) {
        const value = `folder:${folder.path}`;
        const option = group.createEl("option", { text: folder.name });
        option.value = value;
        option.selected = value === this.scope;
      }
    }
    select.addEventListener("change", () => {
      this.scope = select.value;
      this.domain = "all";
      this.status = "all";
      this.type = "all";
      this.search = "";
      this.limit = this.pageSize();
      this.domainsExpanded = false;
      this.render();
    });
  }

  scopeLabel() {
    const configured = this.plugin.settings.scopes.find((scope) => scope.id === this.scope);
    if (configured) return configured.name;
    return this.scopeFolderPath().split("/").pop() || "整个知识库";
  }

  renderMetrics(root, notes) {
    const settings = this.plugin.settings;
    const statusKey = settings.properties.status;
    const domainKey = settings.properties.domains;
    const complete = notes.filter((note) => this.matchesStatus(note.status, settings.completeStatuses)).length;
    const draft = notes.filter((note) => this.matchesStatus(note.status, settings.draftStatuses)).length;
    const missing = notes.filter((note) => !note.status || note.domains.length === 0).length;
    const metrics = [
      ["范围内笔记", notes.length, this.scopeLabel()],
      ["已完成", complete, `${statusKey}：${settings.completeStatuses.join(" / ") || "未配置"}`],
      ["草稿", draft, "需要继续沉淀"],
      ["元数据待补", missing, `缺 ${statusKey} 或 ${domainKey}`],
    ];
    const grid = root.createDiv({ cls: "kd-metrics" });
    for (const [label, value, note] of metrics) {
      const card = grid.createDiv({ cls: "kd-metric-card" });
      card.createDiv({ text: label, cls: "kd-metric-label" });
      card.createDiv({ text: String(value), cls: "kd-metric-value" });
      card.createDiv({ text: note, cls: "kd-metric-note" });
    }
  }

  renderOverview(root, notes, allNotes) {
    const grid = root.createDiv({ cls: "kd-overview" });
    this.renderDomains(grid, notes);
    this.renderStatuses(grid, notes, allNotes);
  }

  renderDomains(parent, notes) {
    const card = parent.createDiv({ cls: "kd-panel" });
    const head = card.createDiv({ cls: "kd-panel-head" });
    head.createEl("h2", { text: "领域分布" });
    const toggle = head.createEl("button", {
      text: this.domainsExpanded ? "收起领域 ↑" : "查看全部领域 →",
      cls: "kd-panel-action kd-link-button kd-domain-toggle",
      attr: { "aria-expanded": String(this.domainsExpanded) },
    });
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      this.domainsExpanded = !this.domainsExpanded;
      this.render();
    });

    const counts = new Map();
    for (const note of notes) {
      const domains = note.domains.length ? note.domains : ["未标注"];
      for (const domain of domains) counts.set(domain, (counts.get(domain) || 0) + 1);
    }
    const allRows = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
    const domainLimit = this.plugin.settings.domainLimit;
    toggle.toggle(allRows.length > domainLimit);
    const total = allRows.reduce((sum, row) => sum + row[1], 0);
    const leading = allRows.slice(0, domainLimit);
    const otherCount = allRows.slice(domainLimit).reduce((sum, row) => sum + row[1], 0);
    const collapsedRows = otherCount > 0 ? [...leading, ["其他", otherCount]] : leading;
    const chartRows = this.domainsExpanded ? allRows : collapsedRows;
    const colors = [
      "var(--kd-chart-1)",
      "var(--kd-chart-2)",
      "var(--kd-chart-3)",
      "var(--kd-chart-4)",
      "var(--kd-chart-5)",
      "var(--kd-chart-6)",
      "var(--kd-chart-other)",
    ];
    const chart = card.createDiv({ cls: "kd-domain-chart" });
    if (!chartRows.length || total === 0) {
      chart.createDiv({ text: "当前范围没有领域数据", cls: "kd-empty" });
      return;
    }

    let cursor = 0;
    const segments = chartRows.map(([, count], index) => {
      const start = cursor;
      cursor += (count / total) * 100;
      const color = colors[index % colors.length];
      return `${color} ${start.toFixed(3)}% ${cursor.toFixed(3)}%`;
    });
    const visual = chart.createDiv({ cls: "kd-pie-wrap" });
    const pie = visual.createDiv({
      cls: "kd-domain-pie",
      attr: {
        role: "img",
        "aria-label": `领域标签分布，共 ${total} 个标签`,
        style: `background:conic-gradient(${segments.join(",")})`,
      },
    });
    const center = pie.createDiv({ cls: "kd-pie-center" });
    center.createEl("strong", { text: String(total) });
    center.createSpan({ text: "领域标签" });

    const legend = chart.createDiv({ cls: "kd-domain-legend" });
    for (const [index, [domain, count]] of chartRows.entries()) {
      const row = legend.createDiv({ cls: "kd-domain-legend-row" });
      row.createSpan({ cls: "kd-domain-swatch", attr: { style: `background:${colors[index % colors.length]}` } });
      const button = row.createEl("button", { text: domain, cls: "kd-domain-button" });
      button.type = "button";
      button.addEventListener("click", () => {
        if (domain === "其他") {
          this.domainsExpanded = true;
          this.render();
          return;
        }
        this.domain = domain === "未标注" ? "missing" : domain;
        this.limit = this.pageSize();
        this.render();
      });
      row.createSpan({ text: String(count), cls: "kd-domain-count" });
      const percentage = ((count / total) * 100).toFixed(count / total >= 0.1 ? 0 : 1);
      row.createSpan({ text: `${percentage}%`, cls: "kd-domain-percent" });
    }
  }

  renderStatuses(parent, notes, allNotes) {
    const card = parent.createDiv({ cls: "kd-panel" });
    const head = card.createDiv({ cls: "kd-panel-head" });
    head.createEl("h2", { text: "状态与质量" });
    const pending = notes.filter((note) => !note.status || note.domains.length === 0).length;
    const action = head.createEl("button", { text: "打开待处理清单 →", cls: "kd-panel-action kd-link-button" });
    action.type = "button";
    action.addEventListener("click", () => {
      this.status = "missing";
      this.domain = "all";
      this.limit = this.pageSize();
      this.render();
    });

    const order = [
      ...this.plugin.settings.completeStatuses,
      ...this.plugin.settings.draftStatuses,
    ].map((status) => status.toLowerCase());
    const counts = new Map();
    for (const note of notes) {
      const status = note.status || "metadata missing";
      counts.set(status, (counts.get(status) || 0) + 1);
    }
    if (pending) counts.set("metadata missing", pending);
    const statuses = [...counts.entries()].sort((a, b) => {
      const ai = order.indexOf(a[0].toLowerCase());
      const bi = order.indexOf(b[0].toLowerCase());
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
    const list = card.createDiv({ cls: "kd-status-list" });
    for (const [status, count] of statuses) {
      const row = list.createDiv({ cls: "kd-status-row" });
      row.createSpan({ cls: `kd-status-dot kd-status-${this.statusColorClass(status)}` });
      row.createSpan({ text: status });
      row.createEl("strong", { text: String(count) });
    }

    const missingStatus = allNotes.filter((note) => !note.status).length;
    const missingDomains = allNotes.filter((note) => note.domains.length === 0).length;
    const alert = card.createDiv({ cls: "kd-quality-alert" });
    const statusKey = this.plugin.settings.properties.status;
    const domainKey = this.plugin.settings.properties.domains;
    alert.createSpan({ text: `全库提醒：当前统计到 ${allNotes.length} 篇 Markdown，${missingStatus} 篇缺少 ${statusKey}，${missingDomains} 篇缺少 ${domainKey}。统计已应用插件中配置的排除规则。` });
  }

  matchesStatus(status, configuredValues) {
    const normalized = String(status || "").trim().toLowerCase();
    return configuredValues.some((value) => value.toLowerCase() === normalized);
  }

  statusClass(status) {
    return String(status).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  }

  statusColorClass(status) {
    if (!status || status === "metadata missing") return "metadata-missing";
    if (this.matchesStatus(status, this.plugin.settings.completeStatuses)) return "complete";
    if (this.matchesStatus(status, this.plugin.settings.draftStatuses)) return "draft";
    return this.statusClass(status);
  }

  renderCatalog(root, notes) {
    const card = root.createDiv({ cls: "kd-catalog" });
    const toolbar = card.createDiv({ cls: "kd-catalog-toolbar" });
    toolbar.createEl("h2", { text: "笔记目录" });
    const controls = toolbar.createDiv({ cls: "kd-catalog-controls" });

    const domains = [...new Set(notes.flatMap((note) => note.domains))].sort((a, b) => a.localeCompare(b, "zh-CN"));
    const statuses = [...new Set(notes.map((note) => note.status).filter(Boolean))].sort();
    const types = [...new Set(notes.map((note) => note.type).filter(Boolean))].sort();
    this.createFilter(controls, "领域", [["all", "全部"], ["missing", "未标注"], ...domains.map((v) => [v, v])], this.domain, (value) => {
      this.domain = value;
      this.limit = this.pageSize();
      refreshRows();
    });
    this.createFilter(controls, "状态", [["all", "全部"], ["missing", "未标注/不完整"], ...statuses.map((v) => [v, v])], this.status, (value) => {
      this.status = value;
      this.limit = this.pageSize();
      refreshRows();
    });
    this.createFilter(controls, "类型", [["all", "全部"], ["missing", "未标注"], ...types.map((v) => [v, v])], this.type, (value) => {
      this.type = value;
      this.limit = this.pageSize();
      refreshRows();
    });
    const search = controls.createEl("input", {
      cls: "kd-search",
      attr: { type: "search", placeholder: "搜索标题…", "aria-label": "搜索笔记标题" },
    });
    search.value = this.search;

    const tableWrap = card.createDiv({ cls: "kd-table-wrap" });
    const table = tableWrap.createEl("table");
    const thead = table.createEl("thead");
    const headerRow = thead.createEl("tr");
    for (const label of ["笔记标题", "领域", "状态", "掌握度", "最近更新"]) headerRow.createEl("th", { text: label });
    const tbody = table.createEl("tbody");
    const footer = card.createDiv({ cls: "kd-catalog-footer" });
    const summary = footer.createSpan();
    const more = footer.createEl("button", { text: "显示更多 ↓", cls: "kd-more-button" });
    more.type = "button";

    const refreshRows = () => {
      tbody.empty();
      const filtered = this.filterNotes(notes);
      const visible = filtered.slice(0, this.limit);
      for (const note of visible) this.renderNoteRow(tbody, note);
      if (!visible.length) {
        const row = tbody.createEl("tr");
        row.createEl("td", { text: "没有符合当前筛选条件的笔记", cls: "kd-empty-cell", attr: { colspan: "5" } });
      }
      summary.setText(`显示 ${visible.length} / ${filtered.length} 篇；点击标题进入笔记。`);
      more.toggle(filtered.length > this.limit);
    };

    search.addEventListener("input", () => {
      this.search = search.value.trim().toLowerCase();
      this.limit = this.pageSize();
      refreshRows();
    });
    more.addEventListener("click", () => {
      this.limit += this.pageSize();
      refreshRows();
    });
    refreshRows();
  }

  createFilter(parent, label, options, value, onChange) {
    const select = parent.createEl("select", { attr: { "aria-label": `${label}筛选` } });
    for (const [optionValue, optionLabel] of options) {
      const option = select.createEl("option", { text: `${label}：${optionLabel}` });
      option.value = optionValue;
      option.selected = optionValue === value;
    }
    select.addEventListener("change", () => onChange(select.value));
  }

  filterNotes(notes) {
    return notes
      .filter((note) => {
        if (this.domain === "missing" && note.domains.length) return false;
        if (this.domain !== "all" && this.domain !== "missing" && !note.domains.includes(this.domain)) return false;
        if (this.status === "missing" && note.status && note.domains.length) return false;
        if (this.status !== "all" && this.status !== "missing" && note.status !== this.status) return false;
        if (this.type === "missing" && note.type) return false;
        if (this.type !== "all" && this.type !== "missing" && note.type !== this.type) return false;
        if (this.search && !note.title.toLowerCase().includes(this.search)) return false;
        return true;
      })
      .sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  }

  renderNoteRow(tbody, note) {
    const row = tbody.createEl("tr");
    const titleCell = row.createEl("td");
    const link = titleCell.createEl("a", {
      text: note.title,
      cls: "internal-link kd-note-link",
      href: note.file.path,
      attr: { "data-href": note.file.path },
    });
    link.addEventListener("click", (event) => {
      event.preventDefault();
      void this.plugin.app.workspace.openLinkText(note.file.path, this.sourcePath, event.metaKey || event.ctrlKey);
    });

    const domainCell = row.createEl("td");
    if (note.domains.length) {
      for (const domain of note.domains) domainCell.createSpan({ text: domain, cls: "kd-domain-tag" });
    } else {
      domainCell.createSpan({ text: "未标注", cls: "kd-muted" });
    }

    const statusCell = row.createEl("td", { cls: "kd-state-cell" });
    statusCell.createSpan({ cls: `kd-status-dot kd-status-${this.statusColorClass(note.status || "metadata missing")}` });
    statusCell.createSpan({ text: note.status || "未标注" });
    row.createEl("td", { text: note.mastery === "" ? "—" : String(note.mastery) });
    row.createEl("td", { text: note.updated });
  }
}

class KnowledgeDashboardSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const settings = this.plugin.settings;
    containerEl.empty();
    containerEl.addClass("knowledge-dashboard-settings");

    containerEl.createEl("h1", { text: "Knowledge Dashboard" });
    containerEl.createEl("p", {
      text: "所有设置仅保存在当前仓库的插件数据中。插件只读取笔记，不会改写正文或属性。",
      cls: "setting-item-description",
    });

    containerEl.createEl("h2", { text: "导航页面" });
    this.addTextSetting("页面标题", "显示在导航页面顶部。", "dashboardTitle");
    this.addTextSetting("页面副标题", "用于说明这个导航页面的用途。", "dashboardSubtitle");

    containerEl.createEl("h2", { text: "统计范围" });
    containerEl.createEl("p", {
      text: "一个范围对应一个目录；目录留空表示整个仓库。可以选择自动列出该目录下的一级子目录。",
      cls: "setting-item-description",
    });
    for (const scope of settings.scopes) this.renderScopeEditor(containerEl, scope);
    new Setting(containerEl)
      .addButton((button) => button
        .setButtonText("添加范围")
        .setCta()
        .onClick(async () => {
          const id = `scope-${Date.now()}`;
          settings.scopes.push({ id, name: "新范围", path: "", showChildren: false });
          await this.plugin.saveSettings();
          this.display();
        }));

    new Setting(containerEl)
      .setName("默认范围")
      .setDesc("打开导航页面时首先展示的范围。")
      .addDropdown((dropdown) => {
        for (const scope of settings.scopes) dropdown.addOption(scope.id, scope.name);
        dropdown.setValue(settings.defaultScope).onChange(async (value) => {
          settings.defaultScope = value;
          await this.plugin.saveSettings();
        });
      });

    containerEl.createEl("h2", { text: "排除规则" });
    this.addListSetting(
      "排除目录",
      "每行一个仓库相对路径；这些目录中的笔记不会参与任何统计。",
      "excludedFolders",
      "例如：Templates\nArchive",
    );
    this.addListSetting(
      "忽略文件名",
      "每行一个不含 .md 的文件名，不区分大小写。",
      "ignoredBasenames",
      "例如：index\nREADME",
    );

    containerEl.createEl("h2", { text: "元数据映射" });
    const propertyLabels = {
      status: ["状态属性", "例如 status、state"],
      domains: ["领域属性", "例如 domains、topics"],
      type: ["类型属性", "例如 type、kind"],
      mastery: ["掌握度属性", "例如 mastery、level"],
      updated: ["更新时间属性", "缺失时使用文件修改时间"],
    };
    for (const [key, [name, description]] of Object.entries(propertyLabels)) {
      new Setting(containerEl)
        .setName(name)
        .setDesc(description)
        .addText((text) => text.setValue(settings.properties[key]).onChange(async (value) => {
          settings.properties[key] = value.trim();
          await this.plugin.saveSettings();
        }));
    }

    containerEl.createEl("h2", { text: "状态与显示" });
    this.addListSetting("完成状态值", "每行一个；这些值计入“已完成”。", "completeStatuses", "complete\ndone");
    this.addListSetting("草稿状态值", "每行一个；这些值计入“草稿”。", "draftStatuses", "draft");
    this.addNumberSetting("目录每次显示数量", "点击“显示更多”时也按此数量增加。", "catalogPageSize", 1, 100);
    this.addNumberSetting("饼图默认领域数量", "超出的领域会折叠到“其他”。", "domainLimit", 1, 30);

    const colorLabels = {
      complete: "完成状态颜色",
      draft: "草稿状态颜色",
      missing: "元数据缺失颜色",
    };
    for (const [key, name] of Object.entries(colorLabels)) {
      new Setting(containerEl)
        .setName(name)
        .addColorPicker((picker) => picker.setValue(settings.colors[key]).onChange(async (value) => {
          settings.colors[key] = value;
          await this.plugin.saveSettings();
        }));
    }

    containerEl.createEl("h2", { text: "代码块覆盖" });
    containerEl.createEl("pre", {
      text: "```knowledge-dashboard\nscope: 范围名称或范围 ID\nlimit: 8\n```",
    });
  }

  renderScopeEditor(container, scope) {
    const card = container.createDiv({ cls: "kd-settings-scope" });
    new Setting(card)
      .setName("范围名称")
      .addText((text) => text.setValue(scope.name).onChange(async (value) => {
        scope.name = value.trim() || "未命名范围";
        await this.plugin.saveSettings();
      }));
    new Setting(card)
      .setName("目录路径")
      .setDesc("仓库相对路径；留空表示整个仓库。")
      .addText((text) => text.setPlaceholder("例如：Knowledge").setValue(scope.path).onChange(async (value) => {
        scope.path = normalizePath(value);
        await this.plugin.saveSettings();
      }));
    new Setting(card)
      .setName("展示一级子目录")
      .setDesc("把这个目录下的文件夹作为可选范围显示。")
      .addToggle((toggle) => toggle.setValue(scope.showChildren).onChange(async (value) => {
        scope.showChildren = value;
        await this.plugin.saveSettings();
      }))
      .addExtraButton((button) => button
        .setIcon("trash-2")
        .setTooltip("删除范围")
        .onClick(async () => {
          if (this.plugin.settings.scopes.length <= 1) return;
          this.plugin.settings.scopes = this.plugin.settings.scopes.filter((item) => item.id !== scope.id);
          if (this.plugin.settings.defaultScope === scope.id) {
            this.plugin.settings.defaultScope = this.plugin.settings.scopes[0].id;
          }
          await this.plugin.saveSettings();
          this.display();
        }));
  }

  addTextSetting(name, description, key) {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(description)
      .addText((text) => text.setValue(this.plugin.settings[key]).onChange(async (value) => {
        this.plugin.settings[key] = value.trim();
        await this.plugin.saveSettings();
      }));
  }

  addListSetting(name, description, key, placeholder) {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(description)
      .addTextArea((text) => text
        .setPlaceholder(placeholder)
        .setValue(this.plugin.settings[key].join("\n"))
        .onChange(async (value) => {
          this.plugin.settings[key] = normalizeList(value);
          await this.plugin.saveSettings();
        }));
  }

  addNumberSetting(name, description, key, min, max) {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(description)
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = String(min);
        text.inputEl.max = String(max);
        text.setValue(String(this.plugin.settings[key])).onChange(async (value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed)) {
            this.plugin.settings[key] = Math.min(max, Math.max(min, parsed));
            await this.plugin.saveSettings();
          }
        });
      });
  }
}

module.exports = KnowledgeDashboardPlugin;
module.exports.__test = {
  DEFAULT_SETTINGS,
  KnowledgeDashboardRenderer,
  KnowledgeDashboardView,
  VIEW_TYPE,
  normalizeList,
  normalizePath,
  normalizeSettings,
  parseBlockConfig,
};
