# Knowledge Dashboard for Obsidian

A configurable, read-only dashboard for understanding the structure and health of an Obsidian vault.

Knowledge Dashboard 是一个可配置、只读的 Obsidian 知识库导航插件。它根据目录和 Frontmatter 元数据展示笔记数量、领域分布、状态质量以及可搜索、可筛选的笔记目录。

## Features

- Native Obsidian dashboard view; no fixed Markdown file is required
- Multiple configurable folder scopes
- Optional discovery of first-level subfolders
- Domain distribution donut chart
- Status and metadata-quality overview
- Searchable and filterable note catalog
- Configurable Frontmatter property names and status values
- Configurable excluded folders and ignored filenames
- Optional `knowledge-dashboard` code block for embedding the dashboard in a note
- Automatic refresh when notes or metadata change
- Read-only operation: the plugin never rewrites note content or Frontmatter

## Requirements

- Obsidian 1.9.0 or later
- Desktop is tested. The manifest allows mobile installation, but mobile behavior has not yet been verified.

## Installation

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest release or repository.
2. Create this directory inside your vault:

   ```text
   .obsidian/plugins/knowledge-dashboard/
   ```

3. Copy the three files into that directory.
4. Restart Obsidian or reload community plugins.
5. Enable **Knowledge Dashboard** under **Settings → Community plugins**.

The plugin has not yet been submitted to the official Obsidian community-plugin directory.

## Quick start

1. Open **Settings → Knowledge Dashboard**.
2. Configure one or more folder scopes. An empty folder path means the entire vault.
3. Configure excluded folders, ignored filenames, and Frontmatter property mappings.
4. Click the dashboard icon in the left ribbon, or run **Open Knowledge Dashboard** from the command palette.

The default configuration works with the entire vault and does not assume any particular folder structure.

## Settings

### Scopes

Each scope has:

- A display name
- A vault-relative folder path
- An option to expose its first-level subfolders in the scope selector

You can add and remove knowledge areas without editing plugin code.

### Metadata mapping

The following Frontmatter property names are configurable:

| Dashboard field | Default property |
| --- | --- |
| Status | `status` |
| Domain | `domains` |
| Type | `type` |
| Mastery | `mastery` |
| Updated date | `updated` |

Complete and draft status values are also configurable. Matching is case-insensitive.

### Exclusions

- Excluded folders do not participate in any statistics.
- Ignored basenames, such as `index` or `README`, are skipped case-insensitively.
- All paths are relative to the vault root.

## Embed in a note

The native view is the recommended entry point, but the dashboard can also be embedded in Markdown:

````markdown
```knowledge-dashboard
```
````

A code block can override the default scope and initial catalog size:

````markdown
```knowledge-dashboard
scope: Knowledge
limit: 8
```
````

`scope` accepts a configured scope name, scope ID, or folder path.

## Data and privacy

Knowledge Dashboard reads the vault file list and Obsidian metadata cache through the official plugin API. It does not send data over the network and does not modify note bodies or Frontmatter.

User settings are stored locally in:

```text
.obsidian/plugins/knowledge-dashboard/data.json
```

`data.json` is intentionally excluded from this repository because it may contain personal vault paths and preferences.

## License

[MIT](LICENSE)
