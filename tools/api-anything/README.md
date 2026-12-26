# api-anything helper for Trust5 (Windows)

`api-anything` turns a supported website page into JSON with a plain HTTP call.
Version 0.12.0 (MIT licence) runs inside the Trust5 Companion. See
`docs/WEB-DATA.md` for the Trust5 panel and the agent tool (`web_data`).

## Try it

You need Node 22.13 or newer, and no account, API key or browser:

```sh
npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews
```

The command prints one JSON line:

```text
{"ok":true,"class":"ok","tier":1,"data":[{"name":"KINTON RAMEN ROBSON","rating":4.6,"reviews":2025}, ...]}
```

`tier: 1` means plain HTTP, with no browser. If a call fails, the answer says
why and what to do next.

## Windows PowerShell 5.1

The `Unexpected token ':true'` error does not come from `api-anything`. The
first command worked. The error came from pasting the README's example JSON
answer at the next prompt:

```text
PS> {"ok":true,"class":"ok","tier":1,"data":[
Unexpected token ':true' in expression or statement.
```

PowerShell reads a leading `{` as a command block, not as JSON data. The
`...]}` in the example is not valid JSON either. Do not paste example output
into PowerShell.

Use the helper script instead. It runs the command, reads the JSON safely and
shows a table or saves a CSV file:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\api-anything\Invoke-ApiAnything.ps1 `
  -Url 'https://www.google.com/maps/search/ramen+in+vancouver' `
  -Fields 'name,rating,reviews'
```

Save rows to a CSV file (no JSON is printed):

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\api-anything\Invoke-ApiAnything.ps1 `
  -Url 'https://www.google.com/maps/search/ramen+in+vancouver' `
  -Fields 'name,rating,reviews' -Out "$env:USERPROFILE\Desktop\ramen.csv"
```

Or use the CLI directly and let PowerShell parse the output:

```powershell
$env:PATH = "C:\Program Files\nodejs;$env:PATH"
$json = npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews --max-tier 1
$result = $json | ConvertFrom-Json
$result.ok      # True
$result.tier    # 1 = plain HTTP, no browser
$result.data | Format-Table -AutoSize
```

## Script options

| Option | What it does |
| --- | --- |
| `-Url` | Website page address to call (required). |
| `-Fields` | Comma-separated fields to keep, for example `name,rating,reviews`. |
| `-Out` | Save rows as `.csv`, `.tsv` or `.jsonl` to this file. |
| `-Raw` | Print the JSON answer line unchanged. |
| `-LocalOnly` | Kept for compatibility. The script always uses `--max-tier 1`. |

The script checks that Node is 22.13 or newer, finds `npx` next to Node when
it is not on PATH, checks `ok`, and shows `class`, the reason and the next step
when a call fails. It always passes `--max-tier 1`, so it never opens a
browser. For sites that need a browser or your sign-in, use the CLI directly.
