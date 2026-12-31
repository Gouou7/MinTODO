# Usage Guide

[Back to README](../README.en.md) · [Deployment Guide](deployment.en.md) · [MCP Guide](mcp.en.md) | [简体中文](usage.md)

This guide covers everyday MinTODO workflows, including task organization, keyboard shortcuts, drag-and-drop sorting, recurrence rules, image attachments, backups, PWA installation, and Trash.

## Table of Contents

- [Creating, Organizing, and Shortcuts](#creating-organizing-and-shortcuts)
- [Drag-and-Drop Sorting](#drag-and-drop-sorting)
- [Smart Views, Filters, and Recurrence Rules](#smart-views-filters-and-recurrence-rules)
- [Image Attachments and Backups](#image-attachments-and-backups)
- [PWA Installation and Push Reminders](#pwa-installation-and-push-reminders)
- [Trash](#trash)

---

## Creating, Organizing, and Shortcuts

- **Quick creation and natural language**: Click **New task** at the top or click an empty area in a list to add a task; click **New section** inside a custom list to add a section. Phrases like `"tomorrow 3pm lab meeting #research"` are parsed automatically into date, time, and tags (each chip can be dismissed with one click).
- **Rapid entry and multiline paste**: Press Enter to keep adding tasks continuously, or paste multiple lines to create them in bulk.
- **Common shortcuts**:
  - `Ctrl+K` (`⌘K` on macOS): Open the command palette.
  - `Ctrl+Z` (`⌘Z` on macOS): Undo completion toggle.
  - `Shift+F10` or the Menu key: Open the context menu for the focused task.
- **Context menus and multi-select**: Right-click (long-press on touchscreens) any list, section (including the default **Tasks** section), or task to expand/collapse, rename, reschedule, move, sort, or save as a template. Hold `Ctrl`/`⌘` or `Shift` while clicking (or choose **Select tasks** from the context menu) to enter multi-select mode for bulk actions.

## Drag-and-Drop Sorting

- **Nested task sorting**: Drag task rows directly to reorder them across levels; drop onto the center of a target task to nest it as a subtask.
- **List and section sorting**: Custom lists and sections can also be reordered directly by dragging.
- **Touch interaction**: On mobile devices, long-press a list, section, or task to open its menu or begin dragging.

## Smart Views, Filters, and Recurrence Rules

- **Today and Scheduled**: **Today** includes overdue tasks (configure whether and how long tasks completed today remain visible under **Settings → General → Show completed tasks**); **Scheduled** groups tasks by due date.
- **Smart lists and Focus mode**: Create custom smart lists alongside the built-in views, and toggle **Focus mode** in the workspace to reduce distractions.
- **All-day dates and time zones**: All-day due dates preserve their literal calendar date; tasks with a specific time are bucketed according to the current device time zone.
- **Recurrence placement**: Tasks can repeat daily, weekly, or monthly. While a parent task is still open, the next occurrence of a repeating subtask stays under that parent; once the entire parent group is completed, the next occurrence starts at the top level of the same section.

## Image Attachments and Backups

- **Adding images**: Pick images below the notes field in task details, or paste directly into the notes input.
- **Compression and quotas**: Only compressed WebP, PNG, or JPEG images are saved—up to 3 MiB per image, 20 images per task, and 1,000 images / 64 MiB per account.
- **Offline uploads**: Images attached while offline are cached locally and upload automatically once you reconnect and open the app.
- **Export and import**: Under **Settings → General → Data & Cleanup**, export **ZIP** (includes images), **JSON**, or **Markdown** (plain task checklist). Import ZIP or JSON backups in either merge or replace mode. Always use ZIP backups when migrating images.

## PWA Installation and Push Reminders

- **Desktop and Android**: Install MinTODO from the browser menu (Install app / Add to Home Screen) to run it as a standalone PWA.
- **iPhone / iPad**: First choose **Add to Home Screen** in Safari, then open MinTODO from the Home Screen icon and enable notifications under **Settings → General → Push Reminders**.
- **Delivery note**: Push reminders require both the server and the device to be online; actual delivery timing depends on the OS push service.

## Trash

Deleted tasks and lists can be restored under **Settings → Trash**. Records are retained for **30 days** by default and can be set to **7 days**, **30 days**, **365 days**, **forever**, or **off** (when turned off, deletions are permanent immediately).
