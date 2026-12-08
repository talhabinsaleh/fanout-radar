# Fanout Radar: see the searches ChatGPT and Gemini really run

Fanout Radar is a Chrome extension (with a small website and API) that captures the **real search queries** ChatGPT runs behind an answer, called *fan-out queries*. It also captures every source the AI read and cited, for both **ChatGPT** and **Gemini**. You can ask one question or run a batch of hundreds from a Google Sheet, then download a ready Excel report in one click.

- **Live website and download:** https://fanout-radar-talha.vercel.app
- **Team setup guide:** https://fanout-radar-talha.vercel.app/team
- **Repository:** https://github.com/talhabinsaleh/fanout-radar

## Why I built it

When someone asks ChatGPT a question that needs fresh information, ChatGPT doesn't answer from memory alone. It quietly runs its own Google-style searches (the "fan-outs"), reads the pages that come back and cites some of them. For SEO and content work these queries are gold. They show exactly what the AI looks for, so you can plan topics, write pages that answer those searches, and check whether your site is one of the sources it trusts.

At work our SEO team was building topical maps for client websites. AI-generated "guesses" of what ChatGPT might search weren't good enough: we needed the **real** queries. The tools I found only covered ChatGPT, one prompt at a time, with no batch runs, no Gemini and no spreadsheet export. Results also changed with the country you search from. So I built Fanout Radar to:

1. capture the exact queries, sources and citations straight from the AI's own response, never guessed
2. run whole keyword lists from a Google Sheet automatically, several times per prompt, to see which queries come up again and again
3. research a client's country from anywhere, so a team in Bangladesh can see what ChatGPT searches for a user in Malaysia or the USA
4. hand over a clean Excel report that anyone on the team can use, with no setup

It works for any niche (e-commerce, SaaS, travel, health, local services), not only SEO.

## How it works

```
ChatGPT / Gemini tab                     Extension                              Output
────────────────────                     ─────────                              ──────
You (or a Batch) send a prompt  ──►  inject.js hooks fetch/XHR in the page  ──►  On-page widget (live)
AI streams its answer (SSE /         extractor.js decodes the stream:            Side panel: History, Insights
WebChannel frames)                   queries · sources read · citations ·       ⬇ Excel report (4 tabs)
                                     model · searched-from country              Google Sheet (optional, via API)
```

1. **Hooking the live stream.** A script runs in the page's own JavaScript world when the page starts loading and wraps `fetch` and `XMLHttpRequest`. When ChatGPT streams its answer (server-sent events on `/backend-api/f/conversation`), the extension reads a copy of that stream and leaves the original untouched.
2. **Decoding the answer.** ChatGPT sends its searches inside the stream as `search_model_queries` (web) and `map_search_model_queries` (maps), its reading list as `search_result_groups` and its citations as `content_references`. The extractor rebuilds these from the delta-encoded events. Gemini streams protobuf frames over Google's WebChannel, which the Gemini extractor decodes for sources, citations, model and location. Gemini never sends the query text to the browser, so for Gemini you get sources and citations only.
3. **Capturing at the right moment.** ChatGPT deletes the queries when it saves the chat, so they only exist while the answer is being written. That's why capture happens live and can't be done from chat history.
4. **Batch runs.** Paste a Google Sheet link and the extension reads your rows with your own Google login, with no sharing needed. It finds Category, Topic and Keyword columns by their names and fills a prompt template such as `Best {Keyword} for small businesses`. Then it types each prompt into ChatGPT or Gemini 1 to 10 times. Batches use Temporary Chat with personalization switched off, so memory and custom instructions don't change the results.
5. **Real location, for free.** AI answers depend on the country of your internet address. In "Real location" mode the website's `/api/proxies` endpoint collects free public proxies for the chosen country from several lists. It tests them against ChatGPT and returns only the ones ChatGPT really sees in that country. The extension then routes **only** ChatGPT and Gemini through that proxy with a PAC script, rewrites the timezone to match, checks the country before every run, and switches to another proxy if one dies. If no proxy works, the batch stops, so data from the wrong country is never mixed in.
6. **Reports.** The Excel file is built in the browser with no libraries. It has four tabs: Fan-Out Frequency, Fan-Out Queries, Sources and Top Domains. You can also connect a Google Sheet: the Vercel API signs a service-account JWT with Node's `crypto` (no npm packages) and appends rows, skipping duplicates.

## Features

- Live capture of ChatGPT fan-out queries (web and maps), sources read and sources cited
- Gemini capture of sources, citations, model and search location
- On-page widget that shows the queries while the answer is still being written
- Side panel dashboard with Live, Batch, History, Insights and Settings
- Batch runs from any Google Sheet link: filter by category, choose a prompt range, run each prompt N times
- Insights: how often each query appears, the domains the AI trusts most, and a target-domain check ("is my site cited?")
- Target country by real location (free proxies, auto-verified and auto-swapped) or by telling the AI the country
- "Searched From" on every row, so you always know which country the answer came from
- One-click Excel report, plus optional automatic sync to Google Sheets
- Privacy first: recording is **off by default**, so your daily chats are never collected. Captures stay in your browser.
- Team page explaining how several people can split one project and merge their reports

## Technology stack

**Extension:** Chrome Manifest V3 · vanilla JavaScript (no frameworks or build step) · fetch/XHR stream hooks in the page's main world · Chrome storage, side panel, proxy (PAC) and webRequest APIs · a hand-written XLSX writer

**Website and API:** static HTML/CSS · Vercel serverless functions (Node 20, zero dependencies) · Google Sheets REST API with a service-account JWT · free proxy discovery and testing (HTTP CONNECT / SOCKS4 / SOCKS5)

## Project structure

```
extension/            Chrome extension (load this folder unpacked)
  manifest.json
  src/inject.js         fetch/XHR hooks in ChatGPT's page
  src/extractor.js      ChatGPT stream decoder
  src/gemini-*.js       Gemini hooks and WebChannel/protobuf decoder
  src/content.js        on-page widget, batch typing, Temporary Chat control
  src/background.js     storage, batch runner, proxy routing, Sheets sync
  src/xlsx.js           Excel report writer
  sidepanel/  popup/    dashboard and toolbar popup
  apps-script/Code.gs   optional Google Apps Script receiver
web/                  Website + API (Vercel)
  public/               landing page, team guide, extension .zip
  api/                  /info, /connect, /append (Sheets), /proxies
build.sh              zips the extension into web/public/
docs/DEVELOPMENT.md   version notes and verified stream formats
```

## Install the extension

1. Download the zip from https://fanout-radar-talha.vercel.app and unzip it, or clone this repo and use the `extension/` folder.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and select the folder.
4. Pin Fanout Radar, then reload any open ChatGPT or Gemini tab.
5. Switch **Recording** on (or start a Batch), ask something, and click **⬇ Excel report**.

## Run the website and API locally

```bash
git clone https://github.com/talhabinsaleh/fanout-radar.git
cd fanout-radar/web
npx vercel dev          # http://localhost:3000
```

Environment variable (only needed for the optional Google Sheets sync). The name is listed here; never commit the real value:

```
GOOGLE_SERVICE_ACCOUNT   # service-account key JSON (raw or base64)
```

After changing the extension, run `./build.sh` to refresh the downloadable zip.

## Challenges

- **Finding where the real queries live.** Saved ChatGPT chats remove the queries, so I had to read the live, delta-encoded event stream while the answer is generated, and handle web, maps and image searches separately.
- **Gemini's format.** Gemini streams base64 protobuf frames over Google's WebChannel with no end marker. I decode the frames and treat 6 quiet seconds as the end of an answer.
- **Running in the page's own world.** The hooks must load at `document_start` in the main world, before ChatGPT's own code, without breaking the page.
- **Free real-country location.** Free proxies die often and Chrome reuses connections per host. The fix was server-side testing against ChatGPT, a fresh host alias for every country switch, country checks before every run, and automatic retry.
- **Clean, comparable data.** Batches force Temporary Chat with personalization off, and record only their own prompts.

## Future improvements

- Publish on the Chrome Web Store
- Perplexity, Copilot and Google AI Mode support
- Scheduled batches to track how fan-outs change over time
- Charts in the Insights tab and a shared team dashboard

Not affiliated with OpenAI or Google.
