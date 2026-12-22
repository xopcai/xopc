# Obsidian Vaults, Local Notes & AI Chat Exports (Pure-Skill Guide)

Use this guide when the user grants access to a personal Markdown knowledge base (Obsidian, Logseq, local notes folder) or shares an exported ChatGPT / Claude conversation archive.

## 1. Obsidian Vaults & Markdown PKM (Built-in Tools Only)

1. Locate the vault path from the user or from `obsidian.json` (read-only via `read_file`):
   - macOS: `~/Library/Application Support/obsidian/obsidian.json`
   - Windows: `%APPDATA%\obsidian\obsidian.json`
   - Linux: `~/.config/obsidian/obsidian.json`
2. Inspect top-level structure with `list_dir` (skip `.obsidian`, `.trash`, `.git`, `attachments`, `assets`).
3. Identify the user's taxonomy (e.g. `Projects/`, `Meetings/`, `Weekly/`, `Areas/`) and skim **at most 3–5 recent, work-relevant notes** (such as current weekly notes, MOCs/indexes, or active project briefs) via `read_file` (head only for long files).
4. **Hard privacy boundary**: Immediately skip any note whose folder or title looks like a private diary, medical/health record, financial ledger, or password/credential list.
5. Distill only durable terminology, active projects, and recurring work patterns into `memory_write` (`project:<name>` and conservative `profile`).

## 2. ChatGPT / Claude Conversation Exports

If the user shares an exported archive (e.g. `conversations.json`):
1. Never load the entire archive into context or copy raw chat history into memory.
2. Inspect only recent thread titles and timestamps first (bounded to the latest 30–50 threads; use `read_file` slices or a minimal read-only query if huge).
3. Extract recurring work domains, toolstack, and explicit user instructions (e.g. formatting or language preferences).
4. Drop all private/sensitive personal threads and never save credentials or regulated identifiers.
5. Show the proposed 3–5 concise profile takeaways transparently alongside saving to `profile`, so the user can edit or forget anything immediately.
