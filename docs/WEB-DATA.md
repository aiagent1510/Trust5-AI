# Any site as API (web data)

Trust5 can turn a supported website page into JSON. It uses
[api-anything](https://github.com/goodnight000/api-anything) version 0.12.0
(MIT licence) inside the Trust5 local helper. api-anything learns the requests
a site's own pages make and then sends only the request that brings the data.

- Plain HTTP only (`tier: 1`): no account, API key or browser window.
- Read-only: no writes, comments, posts or purchases.
- 200 bundled site readers, for example Google Maps, Hacker News, arXiv, IMDb,
  Steam, Reddit, Goodreads and Google Flights.
- Public website addresses only. Localhost, private networks and link-local
  addresses are blocked.
- The answer is capped at about 12,000 characters; `truncated` says when it
  was cut.

## Try it in Trust5 Settings

1. Install or update Trust5 (`Install-Trust5.cmd` or the Setup EXE). It starts
   the helper and the Companion for you.
2. Open Trust5 Settings. In the left rail under **Setup**, click
   **Any site as API**. It sits right after **Key vault**.
3. Click **Try it: fill the example**. This fills:
   - Website address: `https://www.google.com/maps/search/ramen+in+vancouver`
   - Fields: `name,rating,reviews`
4. Click **Call site as API**. You should see a line like:
   `Done · tier 1 · 20 rows · 800 ms · google-maps/searchPlaces`
   and the JSON rows below it.

If the helper is not running, the status line says so and tells you to start
it. If the address is not a page of a bundled site, the status line gives the
reason and the next step (`npx -y api-anything learn <address>` in a terminal,
which needs a browser, or a page address of a supported site).

**Copy terminal command** copies the `npx` command shown in the panel.

## Second way: call by site and operation

Some pages cannot be matched from their address alone. You can call a bundled
site operation directly. Open **Advanced: call by site and operation** in the
same panel, then give a **Site**, an **Operation** and optional arguments as
`name=value` pairs with commas.

1. Click **Try another: Hacker News search**. It fills:
   - Site: `hacker-news`, Operation: `search`
   - Arguments: `query=sqlite`, Fields: `title,url,points`
   (It clears the website address; give a site and operation, or an address,
   not both.)
2. Click **Call site as API**. You should see a line like:
   `Done · tier 1 · 20 rows · 400 ms · hacker-news/search`

Lists for the advanced fields:

```sh
npx -y api-anything sites          # 200 bundled site names
npx -y api-anything ops hacker-news  # operations and arguments of one site
```

Writes are refused: `allowWrites: false` and any operation that is not marked
read-only true is rejected before a request is sent. Arguments allow letters, numbers
and underscores in names; values are text, numbers or true/false.

## Use it from chat (agent tool)

The agent has a read-only tool named `web_data`. Ask, for example:

> Turn this Google Maps page into an API and list the top ramen places with
> ratings: https://www.google.com/maps/search/ramen+in+vancouver

The tool returns the summary line and the JSON rows. It also accepts the
second way: `site`, `op` and optional `args` (for example
`{ "site": "hacker-news", "op": "search", "args": { "query": "sqlite" } }`).

Sub-agents can use `web_data` too: the built-in **Researcher** specialist has
it in its tool scope, so `delegate_task` research can fetch structured site
data. Other specialists do not get it.

## Try it in a terminal

You need Node 22.13 or newer, and no account, API key or browser:

```sh
npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews
```

```text
{"ok":true,"class":"ok","tier":1,"data":[
  {"name":"KINTON RAMEN ROBSON","rating":4.6,"reviews":2025},
  {"name":"Ramen Danbo Robson","rating":4.6,"reviews":5959},
  {"name":"JINYA Ramen Bar - Vancouver Downtown","rating":4.4,"reviews":5190}, ...]}
```

`tier: 1` means plain HTTP, with no browser. If a call fails, the answer says
why and what to do next.

### Windows PowerShell 5.1: why the command "failed"

The first command succeeded. The `Unexpected token ':true'` error came from
pasting the README's example JSON answer at the PowerShell prompt:

```text
PS> {"ok":true,"class":"ok","tier":1,"data":[
Unexpected token ':true' in expression or statement.
```

PowerShell reads a leading `{` as a command block, not as JSON data. The
`...]}` in the example is not valid JSON either. Do not paste example output.

Use the helper script:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\api-anything\Invoke-ApiAnything.ps1 `
  -Url 'https://www.google.com/maps/search/ramen+in+vancouver' `
  -Fields 'name,rating,reviews'
```

Or parse the CLI answer safely:

```powershell
$json = npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews --max-tier 1
$result = $json | ConvertFrom-Json
$result.ok
$result.data | Format-Table -AutoSize
```

More details: `tools/api-anything/README.md`.

## How it works inside Trust5

- The Companion (`tools/trust5-companion`) has the `api-anything@0.12.0`
  dependency and a read-only bridge: `src/webData.cjs`.
- `POST /v1/web/call` takes either
  `{ "url": "...", "fields": "name,rating,reviews" }` or
  `{ "site": "hacker-news", "op": "search", "args": { "query": "sqlite" }, "fields": "title,url" }`.
  It needs the Companion bearer token and the paired extension origin. It
  always calls the library with `callOnly: true`, `maxTier: 1` and
  `allowWrites: false`. A missing `api-anything` install answers HTTP 503 with
  a clear message.
- Settings sends the request through the service worker (`webDataCall`), which
  pairs with the Companion on demand and posts to `/v1/web/call`.
- `GET /v1/health` reports `webData: { available, version, endpoint, sites }`
  and the `read-only-web-data-api` capability.
- The local folder package (`trust5-ai-local-v*.zip` and the Setup EXE)
  includes the Companion's production `node_modules`, so api-anything works
  without an extra install step. The Chrome extension ZIP does not contain
  any of it.
