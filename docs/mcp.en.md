# MCP Guide

[Back to README](../README.en.md) · [Deployment Guide](deployment.en.md) · [Usage Guide](usage.en.md) | [简体中文](mcp.md)

MinTODO includes a built-in Streamable HTTP MCP endpoint that lets AI agents safely read and update the same to-do workspace using scoped, expiring Bearer application tokens.

## Table of Contents

- [Endpoint and Authentication](#endpoint-and-authentication)
- [Permission Levels and Capabilities](#permission-levels-and-capabilities)
- [Codex Setup and Diagnostics](#codex-setup-and-diagnostics)
- [Common Tool Parameters](#common-tool-parameters)
- [Batch Write Example](#batch-write-example)

---

## Endpoint and Authentication

Create an application token under **Settings → App Connections** in MinTODO (the plaintext token is shown only once), then configure your Streamable HTTP MCP client with:

| Setting | Value |
| --- | --- |
| URL | `https://todo.example.com/mcp` |
| Transport | Streamable HTTP |
| Header | `Authorization: Bearer <application-token>` |

App connections track their last-used timestamp and can be revoked individually at any time in settings.

> [!TIP]
> When retrying a write operation, reuse the same `operationId` (when `id` is omitted, the server derives it deterministically from `operationId` to prevent duplicates).

## Permission Levels and Capabilities

| Permission Level | Available Tools, Resources, and Prompts |
| --- | --- |
| **Read-only** | Tools: `lists`, `search_tasks`, `get_subtree`, `read_task_image`, `agenda`, `changes_since`, `list_tags`, `list_templates`, `list_trash`<br>Resources: `mintodo://today`, `mintodo://lists`<br>Prompts: `daily_plan`, `weekly_review`, `breakdown_tasks` |
| **Read/write (no delete)** | Everything in Read-only, plus `change_item` (excluding deletes), `batch_items`, `create_from_template`, `save_template`, `restore_trash`, and non-delete `undo_operation` |
| **Full read/write** | Everything above, plus delete actions, `delete_template`, and full `undo_operation` |

## Codex Setup and Diagnostics

### Codex Setup

Add the following block to `~/.codex/config.toml`, replacing the URL with your actual MCP endpoint:

```toml
[mcp_servers.mintodo]
url = "https://todo.example.com/mcp"
bearer_token_env_var = "MINTODO_TOKEN"
```

Set `MINTODO_TOKEN` to the environment variable name above and export the application token value in the environment where Codex starts. After changing environment variables, restart Codex and open a new session. See the [Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

### Connection Diagnostics

From the repository root with dependencies installed, set `MINTODO_MCP_URL` (the MCP endpoint URL) and `MINTODO_TOKEN` (your application token), then run the read-only diagnostic script:

```bash
MINTODO_MCP_URL="https://todo.example.com/mcp" MINTODO_TOKEN="<application-token>" pnpm mcp:check
```

Windows PowerShell example:

```powershell
$env:MINTODO_MCP_URL = "https://todo.example.com/mcp"
$env:MINTODO_TOKEN = "<application-token>"
pnpm mcp:check
```

The check verifies network reachability, token authentication, MCP initialization, tool discovery, and a read-only call. Output lists tool names and effective permission scope without printing the token or task contents.

## Common Tool Parameters

- **Summarizing tasks**: Call `search_tasks` with `{"view":"open","detail":"compact"}`. This includes undated tasks, and parent completion is computed from leaf progress. Paginate using `nextOffset` until it returns `null`; if `cursor` changes mid-pagination, restart from page one. `agenda` and `get_subtree` also support `detail: "compact"`.
- **Reading image attachments**: Tasks with images return `imageCount`. Call `read_task_image` with `taskId` and a 1-based `index` to fetch a single image.
- **Lists and relative ordering**: `lists` with `{"format":"grouped"}` nests sections under their parent list; counts include both parent tasks and subtasks across sections, and `order` is the sort weight. Move a task before a sibling with `{"action":"edit","id":"<task UUID>","beforeId":"<sibling UUID>"}`, or after it with `afterId`.
- **Include and exclude filters**: Both `search_tasks` and `agenda` accept inclusion filters (`listId`, `sectionId`, `tag`) and exclusion filters (`excludeListIds`, `excludeSectionIds`, `excludeTags`). Matching any exclusion rule omits the task; agenda counts apply the same filters.
- **Completion state and recurrence**: Task creation accepts top-level `completed: true`. Parent completion derives from leaf subtasks, and completing a full repeating subtree generates the next occurrence. `toggle` requires `completed` and updates the entire subtree.
- **Dates, times, and reminders**: `due`, `time`, and `zone` represent the task's local calendar time. `remindAt` accepts UTC or an ISO 8601 timestamp with an explicit offset (e.g., `2026-12-19T13:30:00+08:00`). Full responses return `remindAt` in UTC and `remindAtLocal` in the task's time zone.
- **Updating tags**: On edit, `tags` replaces the entire tag set, whereas `addTags` and `removeTags` update tags incrementally without removing others. Replacement and incremental fields cannot be combined in the same command.

## Batch Write Example

`batch_items` executes 1–500 commands in order inside a single transaction. Replace `operationId` with a fresh UUID per operation. Temporary `ref` names may only reference earlier create commands in the same batch; explicit UUIDs are accepted in the same fields:

```json
{
  "operationId": "c238b480-2d7e-4b1a-8991-e1a9c06bf36a",
  "resultDetail": "summary",
  "commands": [
    { "action": "create", "kind": "list", "ref": "research", "values": { "title": "Research Plan" } },
    { "action": "create", "kind": "section", "ref": "tests", "values": { "listRef": "research", "title": "Experiments" } },
    { "action": "create", "ref": "parent", "values": { "listRef": "research", "sectionRef": "tests", "title": "Run benchmark suite" } },
    { "action": "create", "completed": true, "values": { "parentRef": "parent", "title": "Prepare electrolyte" } }
  ]
}
```

- The receipt's `refs` map resolves temporary names to permanent UUIDs. `resultDetail: "summary"` returns per-command summaries, while `"full"` includes the complete target entities.
- Repeating the same `operationId` and payload returns the original receipt while revisions remain within the retention window.
- If you supply `baseCursor` and the workspace has moved ahead, re-read the latest state before submitting.
