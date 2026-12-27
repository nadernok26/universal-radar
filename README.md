# Universal Radar

A free, **AI-free** media monitor. You give it a topic and keywords; a scheduled
job fetches real RSS feeds (and Google News searches) on GitHub's servers, keeps
the items that match, and shows them on a simple dashboard. No external API keys,
no AI, no paid host.

## How it works

- **`config.json`** — what to watch: `topic`, `keywords`, `exclude`, `mustAlso`,
  `languages`, and optional `customFeeds`. Edit this file to change what's tracked.
- **`collector/fetch.js`** — the collector. Builds Google News RSS searches from
  your keywords (plus any custom feeds), fetches them, filters by keyword
  (Arabic-aware), de-duplicates, and writes `data/mentions.json`.
- **`.github/workflows/collect.yml`** — runs the collector every ~30 minutes
  (and on demand from the **Actions** tab), then commits the results.
- **`index.html`** — the dashboard (served by GitHub Pages). Shows mentions with
  search + source filter, a simple contact book (CSV import / manual, stored in
  your browser), and a Settings view.

## Setup

1. Push this repo to GitHub (public, so Pages + Actions are free).
2. **Settings → Pages →** Source: `Deploy from a branch`, Branch: `main` / `/ (root)`.
3. **Actions tab →** enable workflows, then run **Collect feeds** once to populate.
4. Open your Pages URL. Set `repoUrl` in `config.json` to your repo
   (e.g. `https://github.com/you/universal-radar`) so the dashboard's Settings
   links work.

## Change what it tracks

Edit `config.json` (directly on GitHub is easiest), commit, then run the workflow.
Example:

```json
{
  "topic": "Climate policy",
  "keywords": ["carbon tax", "net zero", "ضريبة الكربون"],
  "exclude": ["football"],
  "useGoogleNews": true
}
```

No AI is used anywhere — matching is plain keyword search on publisher feeds.
