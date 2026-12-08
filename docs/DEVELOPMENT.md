# Fanout Radar: development notes (v2 → v2.5)

A Chrome extension and website. The extension records the real search queries (fan-outs), sources and citations behind **ChatGPT** and **Gemini** answers, for any niche. One click downloads an Excel report; sending to a Google Sheet is optional.

- Website + download: https://fanout-radar-talha.vercel.app
- Extension source: `extension/`
- Website + Sheets API (Vercel): `web/`
- Team setup page: https://fanout-radar-talha.vercel.app/team (`web/public/team.html`, added 2026-12-07)
- `./build.sh` re-zips the extension into `web/public/` before deploying.

## What each platform gives

| | ChatGPT | Gemini |
|---|---|---|
| Real fan-out queries | ✓ exact text, from `search_model_queries` / `map_search_model_queries` in the live stream | ✕ Gemini's web app never sends the query text, only "Searching the web" |
| Sources read | ✓ `search_result_groups` | ✓ "Searched the web" list (`{favicon, url, title}`) |
| Sources cited | ✓ `content_references` | ✓ grounding chunks (`{3:{url,title,snippet,site}, 4:"spp_…"}`) |
| Model / location | model slug | "Gemini 3.5 Flash-Lite", city, country |

These formats were checked against live traffic on 6–7 Dec 2026:

- **ChatGPT:** SSE on `POST /backend-api/f/conversation`, delta-encoded. Saved chats drop the queries.
- **Gemini:** Google WebChannel on `geminiweb-pa.clients6.google.com/v1/processSession`. The prompt goes up the forward channel as `req0___data__=<base64 protobuf>`. Answer frames come down the `TYPE=xmlhttp` back channel as `<len>\n[[id,["<base64 protobuf>"]]]`. There's no end marker, so a turn ends after 6 quiet seconds.

## v2.5 (2026-12-07): batches are unpersonalized

ChatGPT's Temporary Chat gained a **Personalized / Unpersonalized** switch (header button "Personalization"), default Personalized, so batch answers used the user's memory, plugins and custom instructions. The request field is `temporary_chat_requests_personalization` (true = Personalized).

- During a ChatGPT batch with "Use Temporary Chat" on, the side panel sets `batchUnpersonalized` (local storage, cleared at the end).
- `content.js` picks **Unpersonalized** in the page's menu before typing (so the page shows it).
- `inject.js` also forces `temporary_chat_requests_personalization: false` in the conversation request, so it holds even if the menu changes.
- Normal (non-batch) chats are never changed.

## v2.4 (2026-12-07): free real location

- **`GET /api/proxies?country=XX[&max=N][&fresh=1]`** (web/api/proxies.js) collects free public proxies for a country from proxyscrape, geonode, monosans, vakhov, spys.me, free-proxy-list.net and proxifly. It tests up to 120 at once by tunnelling to `chatgpt.com/cdn-cgi/trace` (HTTP CONNECT / SOCKS5 / SOCKS4) and returns only those whose `loc` equals the country, fastest first. Cached 10 minutes; `fresh=1` bypasses the cache; maxDuration 30s.
- **Extension `activeProxy = 'free:CC:scheme:host:port'`.** `useCountry {free:true, skip, previous}` tries proxies in turn (whereAmI plus a full chatgpt.com page fetch) for up to about 3 minutes.
- **Batch "Real location (exact)" is always available.** It uses free proxies unless you have your own proxy for that country. On a failed run it swaps proxy and retries, up to 3 attempts; if none works the batch stops.
- **Settings → Search location** gains a "Free proxy (auto)" option for every country.
- **Fixes:**
  - the Start button is disabled while a proxy is being found (two batches could run at once)
  - the sslip alias is only used for proxies with a login
- **Measured on 2026-12-07:** US and IN had 12 or more working; SG 3–6; GB 0–4; AU 0–4; MY usually 1. Tested live:
  - US: 3/3 answers, one proxy swap
  - MY: 2/2 answers (Bukku / SQL Account / AutoCount / hasil.gov.my) on the second try
  - SG from Settings

## v2.3 (2026-12-07): real location

- **Proxy account with a `{country}` / `{COUNTRY}` placeholder** (Settings → Search location): one login for every country. `activeProxy = 'acct:XX'`.
- **Batch → Target country → "Real location (exact)"**: the prompt is sent unchanged. `useCountry` switches the proxy and verifies the country with `cdn-cgi/trace`, and that check repeats before every run (the batch stops on a mismatch). Afterwards the previous location is restored. The report shows "Country (real IP)" or "Country (told)".
- **Timezone:** during a real-location batch, `inject.js` rewrites `timezone` / `timezone_offset_min` in ChatGPT requests to the country's main zone (`countries.js` TZ map).
- **Chrome reuses proxy tunnels and logins per host:port**, so country switches through one gateway kept the old country. Fix: each switch uses a fresh alias `<country>-<rand>.<ip-dashed>.sslip.io` (IP resolved via dns.google). Plain HTTP/SOCKS proxies only; HTTPS proxies keep their real host.
- **Tested** with a local auth proxy: placeholder filled (`testuser-bd` / `testuser-us`), new tunnel on every switch, US refused when the IP was BD, real-IP batch labelled correctly.
- **ChatGPT precise location** (`supports_precise_location_deferral` plus the "Use precise location" button with faked `navigator.geolocation`) worked once (NYC "near me"). It was unreliable on retries and only affects local "near me" questions, so it isn't used.

## v2.2 (2026-12-07)

- **Recording switch (off by default).** Content scripts ignore everything unless `settings.recording` is true, or `batchActiveUntil` (local storage, refreshed every run) is in the future. The toolbar badge shows a green ON.
- **Target country** in Batch: appends "I’m based in {Country}." or a worldwide instruction. Stored as `tags.market` and shown in the new **Target Market** column. Live-tested: Singapore → SG queries and .sg sources from a BD IP.

## v2.1 (2026-12-07)

- **Excel report** (`src/xlsx.js`, no libraries): Insights → Download Excel report (all / last batch / today), History → Excel, popup → Excel report. Tabs: Fan-Out Frequency, Fan-Out Queries, Sources, Top Domains.
- **Batch from a Sheet link:** reads any sheet the user's Google login can open (`htmlview` for tab names and gids, `export?format=csv&gid=` for rows). No sharing needed. Category, Topic and Keyword columns are guessed from header names. Filter by category; choose prompt # from/to within the filtered list.
- **Generic columns:** Category / Topic / Keyword replace Pillar / Cluster. Older captures are mapped by `tagsOf()`.
- **Searched From:** ChatGPT country from `chatgpt.com/cdn-cgi/trace` per answer; Gemini location from its response.
- **Search location:** bring-your-own country proxies (Settings). A PAC script routes only ChatGPT/OpenAI/Gemini hosts, with no DIRECT fallback. Proxy auth goes through `webRequest.onAuthRequired`. Proxies are stored in `chrome.storage.local` only.
- The Google Sheet connection is optional (popup Connect / Disconnect).

## Extension

- **Popup:** first run asks for the Sheet link. After that: ChatGPT/Gemini switches, the **Auto-capture** toggle (off = answers wait for **Capture last answer**), and the last answer.
- **On-page widget:** live queries and sources. Has a Save button when Auto-capture is off.
- **Dashboard (side panel):** Live, Batch (ChatGPT or Gemini, N runs per prompt, rows pasted from Sheets with `{Column}` templates), History, Insights (query frequency, top domains, target domain), Settings.
- Settings are in `chrome.storage.sync`, so they follow the Chrome profile to other PCs. Captures are in `chrome.storage.local`.
- Pages must be loaded with the extension installed. Reload open ChatGPT/Gemini tabs after installing.

## Web / API (Vercel project `fanout-radar-talha`)

- `GET /api/info`: the service-account email to share sheets with
- `POST /api/connect {sheetUrl, tabs?, check?}`: checks access and creates the tabs and headers
- `POST /api/append {sheetUrl, action: append|replace, tabs:[{name, headers, rows, idColumn}]}`: maps rows onto the sheet's existing header order and skips Capture IDs already present

Env var `GOOGLE_SERVICE_ACCOUNT` holds the service-account key JSON (raw or base64). The API has no npm dependencies: it signs the JWT with Node `crypto` and calls the Sheets REST API.

## Advanced: no service account

Settings → Advanced: paste `extension/apps-script/Code.gs` into a sheet's Apps Script, deploy it as a Web app, and use its `/exec` URL instead of a Sheet link.
