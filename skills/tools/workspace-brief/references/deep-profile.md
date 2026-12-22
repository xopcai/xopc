# Deep User & Work Environment Understanding (Pure-Skill Guide)

Goal: Build a truthful, cross-referenced understanding of the user's current role, active workstreams, commitments, and collaboration preferences across macOS, Windows, or Linux — using built-in tools first, explicit consent, and minimal safe commands.

## Step 1: Zero-Prompt Availability Check (No Private Content Yet)

1. Check existing memory first (`memory_read("profile")`, `memory_search`) so you build on confirmed facts.
2. Identify the OS and check **only** which high-signal sources exist (do NOT read private note/document bodies or trigger OS permission dialogs yet):
   - **Existing AI tool instructions** (all OS, via `read_file` / `list_dir` existence check — never open `~/.claude.json` or credentials):
     - Claude Code: `~/.claude/CLAUDE.md` (or `$CLAUDE_CONFIG_DIR/CLAUDE.md`), `~/.claude/rules/`
     - Codex: `~/.codex/AGENTS.override.md`, `~/.codex/AGENTS.md` (or `$CODEX_HOME/...`)
     - Antigravity / Gemini: `~/.gemini/GEMINI.md`, `~/.gemini/antigravity/GEMINI.md`
     - Git identity: `~/.gitconfig` (`[user] name` only, ignore credentials).
   - **Obsidian vaults** (paths only, do not read notes yet):
     - macOS: `~/Library/Application Support/obsidian/obsidian.json`
     - Windows: `%APPDATA%\obsidian\obsidian.json`
     - Linux: `~/.config` is sandbox-blocked — do NOT call `read_file` on `~/.config/obsidian/obsidian.json`; instead let the user optionally paste their vault path if they use Obsidian.
   - **OS-specific optional sources** (offer ONLY sources matching the user's actual OS):
     - **macOS**: Apple Calendar & Reminders, Apple Notes (unlocked only), `~/Desktop` & `~/Documents` recent document names.
     - **Windows**: `Desktop` / `Documents` (and OneDrive if present) recent document names, `%APPDATA%\Microsoft\Windows\Recent` filenames.
     - **Linux**: `~/.local/share/recently-used.xbel` (parse file names/timestamps only), `~/Documents` recent filenames.
   - **Connected external tools / CLIs**: note any already-connected xopc tools (Gmail, Calendar, GitHub, Linear) or already-configured local workspaces/projects.

## Step 2: Explicit User Consent Before Reading Personal Sources

Use `clarify` with `schemaVersion: 2` and `type: "multi_choice"` (so the user can select multiple sources in one step) to present **only the sources actually available on this machine** and ask which sources the user wants you to inspect read-only.

- Never suggest macOS Apple Notes/Calendar on Windows or Linux.
- Never suggest Obsidian if no vault was found.
- Always include an option to skip local sources and answer 2–3 quick questions instead.

## Step 3: Bounded Read-Only Inspection (Only Consented Sources)

Inspect ONLY what the user selected, strictly respecting these safe patterns:

### A. Built-in Tool Sources (Zero Shell Needed — Prefer These)
- **Existing AI rules**: `read_file` on `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md` (head only; skip any secret lines).
- **Obsidian Vault / Local Notes**: See [pkm-and-exports.md](pkm-and-exports.md). Use `list_dir` + `read_file` on 3–5 recent non-sensitive notes.
- **Desktop / Documents metadata**: Use `list_dir` (1–2 levels max) to see recent work file names and folder organization. Do **not** read file bodies unless clearly central and non-sensitive.
- **Linux recent files**: `read_file` on `~/.local/share/recently-used.xbel` (head/tail slice) to spot recently opened document names (ignore `.env*`/credential names).
- **Multi-project Git activity** (only if `exec_command` + `git` are available and repo paths are known): run bounded read-only `git -C "<repo>" log --since="14 days ago" -n 10 --oneline` (max 5 repos).

### B. macOS Apple Notes / Calendar / Reminders (Strict Anti-Pitfall JXA Rules)

If — and ONLY if — on macOS (`darwin`) AND the user consented to a specific Apple app AND `exec_command` is available:

**Mandatory anti-pitfall rules (do NOT simplify away):**
1. **Always use single-quoted heredoc** (`osascript -l JavaScript <<'EOF' ... EOF`) — never `-e '...'` (avoids bash quote-escaping failures).
2. **Never loop per-item over all notes/events** (`Notes.notes()` or `cal.events()` in a `for` loop triggers hundreds of slow Apple Events and times out). Always **batch-fetch arrays** first (`Notes.notes.modificationDate()`, `Notes.notes.passwordProtected()`), sort/filter in JS, then read excerpts ONLY for the top 15–25 items.
3. **Always skip locked notes** (`if (locked[i]) continue;`), **truncate excerpts** (`<= 250` chars), and **strip likely secrets before printing to stdout** (so raw keys/tokens never enter model context).
4. **Never retry on permission denial (`-1743` / `not authorized`) or timeout** — report once in 1 phrase and move on.

Safe minimal JXA pattern for **Apple Notes** (top 15 unlocked, redacted excerpts):
```bash
osascript -l JavaScript <<'EOF'
const Notes = Application('Notes');
const ids = Notes.notes.id(), names = Notes.notes.name(), dates = Notes.notes.modificationDate(), locked = Notes.notes.passwordProtected();
const redact = s => String(s || '').replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+\S{16,})\b/gi, '[REDACTED]');
const rows = [];
for (let i = 0; i < ids.length; i++) if (!locked[i]) rows.push({ i, id: String(ids[i]), title: redact(names[i]), ms: dates[i] ? dates[i].getTime() : 0, iso: dates[i] ? dates[i].toISOString() : null });
rows.sort((a, b) => b.ms - a.ms);
const out = rows.slice(0, 15).map(r => {
  const n = Notes.notes[r.i];
  let folder = '', text = '';
  try { folder = String(n.container().name()); } catch (e) {}
  try { text = redact(String(n.plaintext() || '')).replace(/\s+/g, ' ').trim().slice(0, 240); } catch (e) {}
  return { title: r.title.slice(0, 120), folder, modifiedAt: r.iso, excerpt: text };
});
JSON.stringify(out, null, 2);
EOF
```

Safe minimal JXA pattern for **Apple Calendar & Reminders** (past 14d / next 7d, cap 25 events + 15 incomplete reminders):
```bash
osascript -l JavaScript <<'EOF'
const now = Date.now(), from = now - 14*864e5, to = now + 7*864e5;
const Cal = Application('Calendar'), events = [];
for (const c of Cal.calendars().slice(0, 12)) {
  try {
    const cname = String(c.name()), sums = c.events.summary(), starts = c.events.startDate(), ends = c.events.endDate();
    for (let i = 0; i < sums.length; i++) {
      const s = starts[i]; if (!s) continue;
      const ms = s.getTime(); if (ms < from || ms > to) continue;
      events.push({ title: String(sums[i] || '').slice(0, 120), calendar: cname, start: s.toISOString(), end: ends[i] ? ends[i].toISOString() : null, ms });
    }
  } catch (e) {}
}
events.sort((a, b) => a.ms - b.ms);
const Rem = Application('Reminders'), reminders = [];
for (const l of Rem.lists().slice(0, 12)) {
  try {
    const lname = String(l.name()), inc = l.reminders.whose({ completed: false });
    const names = inc.name(), dues = inc.dueDate();
    for (let i = 0; i < names.length && reminders.length < 15; i++) {
      reminders.push({ title: String(names[i] || '').slice(0, 120), list: lname, due: dues[i] ? dues[i].toISOString() : null });
    }
  } catch (e) {}
}
JSON.stringify({ events: events.slice(0, 25).map(({ ms, ...e }) => e), reminders }, null, 2);
EOF
```

## Step 4: Cross-Synthesize & Persist Disciplined Memory

Synthesize patterns across sources rather than copying raw entries:
1. **`target: "profile"`** (`memory_write`):
   - `身份与背景`: role, domain, and core toolstack (only when clearly supported by >= 2 signals or explicitly stated).
   - `当前重点与目标`: 2–3 active workstreams or near-term commitments.
   - `协作偏好与规则`: explicit communication/output rules from user statements or `CLAUDE.md`/`AGENTS.md`.
   - Never write secrets, health/financial/relationship inferences, or speculative personality traits.
2. **`target: "project:<name>"`**: concise summary + key active threads for the 1–3 most active projects found.
3. **Deliver a crisp 1-screen response**:
   - Concise structured picture (role/focus, 2–3 active threads, upcoming commitments) + 1 line transparently listing what was saved to memory (editable/forgettable anytime).
   - If you detected local Claude Code / Codex / Antigravity installations (e.g. `~/.claude`, `~/.codex`, `~/.gemini/antigravity`) that may also contain reusable Skills or MCP servers, add 1 short line linking to `[从外部 AI 工具导入 Skills 与 MCP](/settings/imports)` (English: `[Import Skills & MCP from external AI tools](/settings/imports)`) — never copy raw Skills or MCP credentials manually in chat.
   - Propose **2–3 immediate, concrete actions** via `clarify` (`quick` mode) anchored in real upcoming meetings, reminders, or active work.

## Step 5: Conversational Interview Fallback (No Local Sources Selected)

If the user skips local sources (or `exec_command` is unavailable), ask once via `clarify` (`schemaVersion: 2`, 2–3 crisp questions):
1. Primary work focus (`single_choice`: Engineering / Product & Strategy / Operations & Management / Research & Writing).
2. Top 1–2 priorities this week (`text`).
3. Preferred collaboration style (`single_choice`: Conclusions first / Step-by-step walkthrough / Proactive reminders & drafts).

Save answers directly to `profile` via `memory_write` and start helping immediately on their stated priority.
