// Browser-control tools exposed to the model, plus their execution against the
// active tab. Tool schemas are provider-agnostic (plain JSON Schema); the
// provider layer converts them to the right wire format.

import { normalizeTarget } from "./permissions.js";
import { MSG } from "../common/constants.js";
import { readConsole, readNetwork } from "./cdp.js";
import { runWebSearch } from "./websearch.js";
import { clampMaxResults, clampQuery, formatResultsForModel } from "../common/websearch.js";
import { generateImage, clampPrompt } from "./imagegen.js";
import { saveMemory, searchMemories, bumpHits, forgetMemory } from "../common/memory.js";
import { loadMemories, storeMemories } from "./memory.js";
import { sanitizeFilename, isDownloadableUrl } from "../common/downloads.js";
import { executeEmailTool } from "./email-tools.js";
import { executeGithubTool } from "./github-tools.js";
import { executeNotifyTool } from "./notify.js";
import { executeSmsTool } from "./sms-tools.js";
import { executeDesktopTool } from "./desktop-tools.js";

// The page list is the product's claim about the engine, so it has one owner here.
export const RESTRICTED_PAGE_HINT =
  "Could not reach the page. It may be a restricted page (chrome://, about: " +
  "pages, the browser's own extensions or add-ons store, or a PDF), or it " +
  "navigated away.";

const UPLOAD_MAX = 500_000;

export const TOOL_DEFS = [
  {
    name: "read_page",
    description:
      "Read the current page. Returns the page title, URL, a text summary, and a " +
      "list of interactive elements each with a numeric 'ref' id you can use with " +
      "click_element, type_text, and select_option — including controls inside " +
      "embedded components and same-origin frames. Call this before acting so you " +
      "know what is on the page. On big pages pass query (e.g. 'search box', " +
      "'checkout button') to get only the matching elements.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Optional: words describing the element(s) you want." } },
      additionalProperties: false,
    },
  },
  {
    name: "get_page_text",
    description:
      "Get the full readable text content of the current page (article/main text). " +
      "Use for reading, summarizing, or extracting information.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "click_element",
    description: "Click an interactive element by its ref id from read_page.",
    parameters: {
      type: "object",
      properties: { ref: { type: "integer", description: "The element ref id." } },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "type_text",
    description:
      "Type text into an input, textarea, or editable element by its ref id. " +
      "Set submit=true to press Enter afterwards (e.g. to run a search).",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "integer", description: "The element ref id." },
        text: { type: "string", description: "The text to type." },
        submit: { type: "boolean", description: "Press Enter after typing." },
      },
      required: ["ref", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "select_option",
    description: "Choose an option in a <select> dropdown by its ref id.",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "integer", description: "The <select> element ref id." },
        value: { type: "string", description: "Option value or visible label to select." },
      },
      required: ["ref", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "navigate",
    description:
      "Navigate the current tab. Provide a full URL, or 'back' / 'forward' to use " +
      "history. https:// is added automatically if the scheme is missing.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "URL, or 'back' / 'forward'." } },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "scroll",
    description: "Scroll the page or a specific element into view.",
    parameters: {
      type: "object",
      properties: {
        direction: {
          type: "string",
          enum: ["up", "down", "top", "bottom"],
          description: "Scroll direction.",
        },
        ref: { type: "integer", description: "Optional element ref to scroll into view." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "take_screenshot",
    description:
      "Capture a screenshot of the visible part of the current page and attach it " +
      "as an image so you can SEE the page — layout, canvas/image content, or " +
      "anything not captured by read_page's text. Requires a vision-capable model. " +
      "Use when the text map isn't enough to understand or locate something.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    visionOnly: true,
  },
  {
    name: "hover_element",
    description: "Hover the pointer over an element by ref (reveals menus/tooltips).",
    parameters: {
      type: "object",
      properties: { ref: { type: "integer", description: "The element ref id." } },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "double_click",
    description: "Double-click an element by ref.",
    parameters: {
      type: "object",
      properties: { ref: { type: "integer", description: "The element ref id." } },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "right_click",
    description: "Right-click (open the context menu on) an element by ref.",
    parameters: {
      type: "object",
      properties: { ref: { type: "integer", description: "The element ref id." } },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "drag_element",
    description:
      "Drag one element onto another (pointer-based drag-and-drop). Best-effort; " +
      "works on most modern drag interfaces.",
    parameters: {
      type: "object",
      properties: {
        from_ref: { type: "integer", description: "Ref of the element to drag." },
        to_ref: { type: "integer", description: "Ref of the drop target element." },
      },
      required: ["from_ref", "to_ref"],
      additionalProperties: false,
    },
  },
  {
    name: "press_keys",
    description:
      "Press a key or keyboard shortcut, e.g. ['Enter'] or ['Control','k']. " +
      "Sent to the focused element, or the element with the given ref.",
    parameters: {
      type: "object",
      properties: {
        keys: { type: "array", items: { type: "string" }, description: "Keys; last is the main key, earlier ones are modifiers (Control, Shift, Alt, Meta)." },
        ref: { type: "integer", description: "Optional element to focus first." },
      },
      required: ["keys"],
      additionalProperties: false,
    },
  },
  {
    name: "upload_file",
    description:
      "Attach a file you write to an <input type=file> by ref. You supply the " +
      "file's name and text content; files on the user's disk are not accessible.",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "integer", description: "The file input's ref id." },
        name: { type: "string", description: "File name, e.g. cover-letter.txt." },
        content: { type: "string", description: "The file's text content." },
        mime: { type: "string", description: "MIME type (default text/plain)." },
      },
      required: ["ref", "name", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "run_javascript",
    description:
      "Run JavaScript in the current page and get the result. Use `return` to " +
      "return a value, e.g. `return document.title` or " +
      "`return [...document.querySelectorAll('a')].map(a => a.href)`. Powerful " +
      "escape hatch for reading or manipulating the page when the other tools " +
      "aren't enough.",
    parameters: {
      type: "object",
      properties: { code: { type: "string", description: "JavaScript to run in the page. Use return to return a value." } },
      required: ["code"],
      additionalProperties: false,
    },
    jsOnly: true,
  },
  {
    name: "read_console",
    description:
      "Read recent browser console messages for the page (logs, warnings, errors, " +
      "uncaught exceptions). Monitoring starts when first called; reload the page " +
      "and read again to catch load-time errors. Useful for debugging.",
    parameters: {
      type: "object",
      properties: {
        only_errors: { type: "boolean", description: "Return only warnings and errors." },
        limit: { type: "integer", description: "Max messages to return (default 50)." },
      },
      additionalProperties: false,
    },
    cdpOnly: true,
  },
  {
    name: "read_network",
    description:
      "Read recent network requests the page made (method, URL, status). Monitoring " +
      "starts when first called; reload to capture load-time requests. Useful for " +
      "debugging failed API calls.",
    parameters: {
      type: "object",
      properties: {
        url_pattern: { type: "string", description: "Optional regex to filter request URLs." },
        limit: { type: "integer", description: "Max requests to return (default 50)." },
      },
      additionalProperties: false,
    },
    cdpOnly: true,
  },
  {
    name: "wait",
    description: "Wait a number of seconds for the page to update or content to load.",
    parameters: {
      type: "object",
      properties: { seconds: { type: "number", description: "Seconds to wait (max 10)." } },
      required: ["seconds"],
      additionalProperties: false,
    },
  },
  {
    name: "list_tabs",
    description: "List the tabs you can work with: your Trust5 tab group plus your current tab (id, title, url, active).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "open_tab",
    description: "Open a new tab with the given URL and switch the agent's focus to it.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "URL to open." } },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "switch_tab",
    description: "Switch the agent's focus to a tab from list_tabs, by its id.",
    parameters: {
      type: "object",
      properties: { tab_id: { type: "integer", description: "The tab id." } },
      required: ["tab_id"],
      additionalProperties: false,
    },
  },
  {
    name: "download_file",
    description:
      "Download a file to the user's Downloads folder. Give the file's direct " +
      "http(s) address and a simple filename (no folders). Use it when the user " +
      "asks to save, download or keep a file, PDF, image or archive from the " +
      "current page or its links.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Direct http(s) address of the file to download." },
        filename: { type: "string", description: "Name to save it as, e.g. 'report.pdf'. Folders are not allowed." },
      },
      required: ["url", "filename"],
      additionalProperties: false,
    },
  },
  {
    name: "web_search",
    webSearchOnly: true,
    description:
      "Search the web for fresh information the current page can't answer — news, " +
      "prices, docs, anything current or outside this page. Returns numbered results, " +
      "each with a title, URL and snippet. When you state facts from these results " +
      "in your reply, cite them inline as [1], [2] and so on, matching the result " +
      "numbers; the user sees them as links. Prefer a few targeted searches over many.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for, as you'd type it into a search engine." },
        max_results: { type: "integer", description: "Optional: how many results (1-8, default 5)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "generate_image",
    imageOnly: true,
    description:
      "Generate an image from a text prompt and show it to the user in the chat. " +
      "Use when they ask for a picture, illustration, mockup or diagram. Write a " +
      "detailed prompt: subject, style, setting, colours, mood. The image appears " +
      "above the transcript for the user; you don't see it, so describe nothing " +
      "you didn't put in the prompt.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "What to draw, in detail." },
        size: { type: "string", description: "Optional: '1024x1024' (default), '1536x1024' wide, '1024x1536' tall.", enum: ["1024x1024", "1536x1024", "1024x1536"] },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "email_inbox",
    emailOnly: true,
    description:
      "Get the agent's own email address (creates the inbox on first use). Use " +
      "this address when a website or sign-up form asks for an email. Then use " +
      "email_wait or email_list to find the message the site sends.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "email_list",
    emailOnly: true,
    description:
      "List recent emails in the agent's own inbox, newest first. Each entry " +
      "has a message id, sender, subject, date and a preview. Call email_read " +
      "with the id to read the full message and get its links and codes.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Optional: how many messages (1-20, default 10)." },
        subject: { type: "string", description: "Optional: only messages whose subject contains these words." },
        from: { type: "string", description: "Optional: only messages whose sender contains this text." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "email_read",
    emailOnly: true,
    description:
      "Read one email from the agent's inbox in full. Returns the sender, " +
      "subject, date, the body text, and the web links and number codes found " +
      "in it, such as sign-up verification links and codes.",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "The message id from email_list or email_wait." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "email_wait",
    emailOnly: true,
    description:
      "Wait for a new email to arrive in the agent's inbox. Polls until a " +
      "matching message arrives or the timeout ends. Use it right after a site " +
      "says it sent a verification email, then call email_read with the id.",
    parameters: {
      type: "object",
      properties: {
        subject: { type: "string", description: "Optional: only messages whose subject contains these words." },
        from: { type: "string", description: "Optional: only messages whose sender contains this text." },
        timeout_seconds: { type: "integer", description: "Optional: how long to wait (1-60 seconds, default 25)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "email_send",
    emailOnly: true,
    description:
      "Send an email from the agent's own inbox. Use only when the user asked " +
      "you to send email, and only to people the user named.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address (separate several with commas)." },
        subject: { type: "string", description: "Subject line." },
        text: { type: "string", description: "Plain text body." },
      },
      required: ["to", "subject", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "github_read_file",
    githubOnly: true,
    description:
      "Read a file from the GitHub repo set in Settings (or another repo with " +
      "repo \"owner/name\"). Give a file path to get its text, or a folder path " +
      "(empty for the repo root) to list its files. Reads the base branch by " +
      "default; pass ref for another branch or commit.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File or folder path in the repo; empty lists the root." },
        ref: { type: "string", description: "Optional: branch name or commit sha to read from." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "github_search_code",
    githubOnly: true,
    description:
      "Search the code in the GitHub repo for words (a function name, an error " +
      "message, a label). Returns matching file paths you can read with " +
      "github_read_file.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find in the repo's code." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "github_write_file",
    githubOnly: true,
    description:
      "Create or update one file in the GitHub repo and commit it. Put fixes " +
      "on a NEW branch: pass branch such as \"fix/signup-check\"; it is created " +
      "from the base branch if needed. Do not commit straight to the base " +
      "branch unless the user asked you to. Then call github_create_pr.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path in the repo." },
        content: { type: "string", description: "The full new file content as text." },
        message: { type: "string", description: "Commit message that says what changed and why." },
        branch: { type: "string", description: "Optional: branch to commit to (a new branch name for fixes)." },
        sha: { type: "string", description: "Optional: current blob sha when updating a file." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      required: ["path", "content", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "github_create_pr",
    githubOnly: true,
    description:
      "Open a pull request on GitHub from a branch with your committed fixes " +
      "(head) into the base branch. The user reviews and merges it. Give a " +
      "clear title and a short body that lists what was wrong and what changed.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Pull request title." },
        head: { type: "string", description: "Branch with the changes." },
        base: { type: "string", description: "Optional: base branch to merge into (defaults to Settings)." },
        body: { type: "string", description: "Optional: short description of the problem and the fix." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      required: ["title", "head"],
      additionalProperties: false,
    },
  },
  {
    name: "github_create_issue",
    githubOnly: true,
    description:
      "Open a GitHub issue in the repo to record a bug or an improvement " +
      "found during testing. Use it when a problem is real but you are not " +
      "fixing it this run. Give a clear title and a body with the steps, what " +
      "you expected and what happened.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Issue title." },
        body: { type: "string", description: "Problem details: steps, expected and actual result." },
        labels: { type: "string", description: "Optional: comma-separated label names, e.g. \"bug,qa\"." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "github_list_issues",
    githubOnly: true,
    description:
      "List issues in the GitHub repo (open by default), newest updated " +
      "first, so you can avoid filing the same bug twice and see what is " +
      "already known.",
    parameters: {
      type: "object",
      properties: {
        state: { type: "string", enum: ["open", "closed", "all"], description: "Optional: which issues to list (default open)." },
        limit: { type: "integer", description: "Optional: how many issues (1-20, default 10)." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "github_ci_status",
    githubOnly: true,
    description:
      "Check the latest GitHub Actions workflow runs for a branch. Use it " +
      "after pushing a fix or opening a pull request, to see if the repo's " +
      "tests and checks passed, failed or are still running. If a run is still " +
      "in progress, call wait and check again (a run can take a few minutes).",
    parameters: {
      type: "object",
      properties: {
        branch: { type: "string", description: "Optional: branch to check (defaults to the base branch in Settings)." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "github_comment",
    githubOnly: true,
    description:
      "Add a comment to a pull request or issue on GitHub (for example, the " +
      "results of a re-test). Give the number and the comment text.",
    parameters: {
      type: "object",
      properties: {
        number: { type: "integer", description: "Pull request or issue number." },
        body: { type: "string", description: "Comment text (plain text or Markdown)." },
        repo: { type: "string", description: "Optional: another repo as \"owner/name\"." },
      },
      required: ["number", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "notify_user",
    notifyOnly: true,
    description:
      "Send a short message to the user through their Slack or Discord " +
      "webhook. Use it when a long task or loop finishes, or needs the user: " +
      "say what was done, what is broken and any pull request or issue link. " +
      "Do not send more than one message per task.",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string", description: "Short message for the user (under 1500 characters)." },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    name: "sms_list",
    smsOnly: true,
    description:
      "List the latest text messages sent to the agent's Twilio phone number, " +
      "newest first, so you can read an SMS verification code. Give from to " +
      "show only texts from one sender number. Wait a few seconds and call " +
      "again if the code has not arrived yet.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Optional: how many messages (1-20, default 10)." },
        from: { type: "string", description: "Optional: only texts from this sender, e.g. +15551234567." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sms_send",
    smsOnly: true,
    description:
      "Send a text message from the agent's Twilio number to a phone number. " +
      "Each text costs money. Use only when the user asked you to text " +
      "someone, and only to numbers they named.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient phone number in full international form, e.g. +15551234567." },
        text: { type: "string", description: "Message text (under 1000 characters)." },
      },
      required: ["to", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "highlight_elements",
    description:
      "Draw numbered badges on the page over the interactive elements from your " +
      "most recent read_page, so the user can see which ref is which before you " +
      "act. Use it when the user asks \"show me\" or \"which button\", or to point " +
      "out the element you are about to click. The badges do not reach you — " +
      "they are for the user's eyes. Any new read_page or page change clears them.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "clear_highlights",
    description: "Remove the numbered element badges drawn by highlight_elements.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "delegate_task",
    description:
      "Hand sub-tasks to specialist sub-agents that search the web in parallel with " +
      "their own fresh context, and report back condensed findings. Use it for " +
      "deep research: split the question into 2-5 independent lookups (a single " +
      "task also works). Optional role picks a specialist (roles are listed in " +
      "your instructions). Each sub-agent can only use the tools of its role. " +
      "The notes come back to you only — you still write the user's answer yourself.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "A single sub-task, as an instruction." },
        role: { type: "string", description: "Optional specialist id for this task, e.g. researcher, writer. Defaults to researcher." },
        tasks: {
          type: "array",
          description: "Optional: 2-5 sub-tasks to run in parallel instead of one. Each is a string or { task, role }.",
          maxItems: 5,
          items: {
            anyOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  task: { type: "string", description: "The sub-task instruction." },
                  role: { type: "string", description: "Optional specialist id." },
                },
                required: ["task"],
              },
            ],
          },
        },
        context: { type: "string", description: "Optional: up to a few sentences of context the sub-agents need." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "memory_save",
    description:
      "Save a durable fact about the user to long-term memory (survives across " +
      "chats): preferences, details, how they like things done. Save only things " +
      "that stay true — never task details, secrets, page contents or anything " +
      "they asked you to forget. Keep it one short sentence.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "The fact, one short sentence, e.g. \"Lives in Leeds and prefers train travel.\"" },
        tags: { type: "string", description: "Optional: comma-separated topics, e.g. \"location, travel\"." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_search",
    description:
      "Search long-term memory for facts about the user. Use it before asking " +
      "the user something you may already know about them.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "What to look up, e.g. \"home city\"." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_forget",
    description:
      "Forget a saved memory, when the user asks. Give the id from memory_search, " +
      "or a query to drop every matching memory.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "The memory id to forget." },
        query: { type: "string", description: "Optional: forget every memory matching this instead." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "scan_api_keys",
    description:
      "Scan this computer (laptop or PC) and the local network for API keys, test " +
      "them, and add the working keys to the Key Vault and the right provider " +
      "cards. Use this when the user asks to scan their laptop, PC or network " +
      "for API keys. The scan runs through the Trust5 helper on this computer; " +
      "the result says if the helper is not available.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "desktop_list_windows",
    description:
      "List the visible windows on this computer (outside the browser), with app name and " +
      "which window is active. Use desktop_focus with part of a title to switch to one. " +
      "On this PC only; needs Settings → Extras → Desktop control switched on.",
    desktopOnly: true,
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "desktop_screenshot",
    description:
      "Take a screenshot of this computer's whole screen (outside the browser) and look at " +
      "it. Returns the image for you to see and its width and height. Click coordinates you " +
      "read from this image are accepted directly by desktop_click and desktop_scroll. " +
      "On this PC only; needs Desktop control on.",
    desktopOnly: true,
    visionOnly: true,
    parameters: {
      type: "object",
      properties: {
        max_width: { type: "integer", description: "Image width in pixels, 640 to 2560 (default 1280)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "desktop_click",
    description:
      "Click the mouse at x, y on this computer's screen (outside the browser). Use the same " +
      "coordinates you read from the last desktop_screenshot. Asks the user first unless " +
      "Auto mode is on.",
    desktopOnly: true,
    parameters: {
      type: "object",
      properties: {
        x: { type: "integer", description: "Horizontal position in screenshot pixels." },
        y: { type: "integer", description: "Vertical position in screenshot pixels." },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)." },
        clicks: { type: "integer", description: "1 for a single click, 2 for a double click." },
      },
      required: ["x", "y"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_scroll",
    description:
      "Scroll the mouse wheel on this computer's screen, optionally at x, y. Asks the user " +
      "first unless Auto mode is on.",
    desktopOnly: true,
    parameters: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Scroll direction (default down)." },
        amount: { type: "integer", description: "Number of wheel steps, 1 to 10 (default 3)." },
        x: { type: "integer", description: "Optional horizontal position in screenshot pixels." },
        y: { type: "integer", description: "Optional vertical position in screenshot pixels." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "desktop_type",
    description:
      "Type text on this computer (into whatever window has focus). Typed text is never " +
      "shown in logs or notes. Asks the user first unless Auto mode is on.",
    desktopOnly: true,
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to type, at most 2000 characters." },
        submit: { type: "boolean", description: "Press Enter after typing." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_key",
    description:
      "Press one key or key combination on this computer (outside the browser), for example " +
      "enter, esc, ctrl+c, alt+tab or page down. Asks the user first unless Auto mode is on.",
    desktopOnly: true,
    parameters: {
      type: "object",
      properties: {
        keys: { type: "string", description: "Key or chord like ctrl+shift+t, enter or page down." },
      },
      required: ["keys"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_open",
    description:
      "Open an app (notepad, calculator, paint, explorer), a folder (downloads, documents, " +
      "pictures, music, videos, desktop, home) or an http(s) web address on this computer. " +
      "Asks the user first unless Auto mode is on.",
    desktopOnly: true,
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "App name, folder name or http(s) address." },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    name: "desktop_focus",
    description:
      "Bring a window on this computer to the front. Give part of its title, as seen in " +
      "desktop_list_windows. Asks the user first unless Auto mode is on.",
    desktopOnly: true,
    parameters: {
      type: "object",
      properties: {
        window: { type: "string", description: "Part of the window title, at most 120 characters." },
      },
      required: ["window"],
      additionalProperties: false,
    },
  },
  {
    name: "web_data",
    description:
      "Read public data from a supported website as JSON (api-anything). Use one of two ways: " +
      "(1) give the page address and optional comma-separated fields; or (2) give a bundled site " +
      "and operation plus optional arguments. Works on 200 bundled sites such as Google Maps, " +
      "Hacker News, arXiv, IMDb, Steam and Reddit. It uses plain HTTP (tier 1) with no account, " +
      "API key or browser through the Trust5 helper, and reads only. Use it when the user asks " +
      "to turn a site into an API or to get structured data from a page.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Page address on a supported site, for example https://www.google.com/maps/search/ramen+in+vancouver" },
        fields: { type: "string", description: "Optional comma-separated fields to keep, for example name,rating,reviews." },
        site: { type: "string", description: "Bundled site name for the second way, for example hacker-news. Use with op instead of url." },
        op: { type: "string", description: "Operation name on that site, for example search. Use with site instead of url." },
        args: {
          type: "object",
          description: "Optional operation arguments for site and op, for example {\"query\":\"sqlite\"}.",
          additionalProperties: true,
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "finish",
    description:
      "Call this when the task is complete or cannot proceed. Provide a short " +
      "summary of the result for the user.",
    parameters: {
      type: "object",
      properties: { summary: { type: "string", description: "Summary of the outcome. Empty if your last message already told the user." } },
      required: ["summary"],
      additionalProperties: false,
    },
  },
  {
    name: "ask_user",
    description:
      "Ask the user a question and end this turn; their reply arrives as the next message. " +
      "Use it only when you need something only the user can give: a choice between options, " +
      "missing details, or a login or CAPTCHA they must handle — and before sending, posting, publishing, " +
      "submitting, deleting or paying for anything the user didn't explicitly ask for. " +
      "Don't use it just to ask whether to keep working.",
    parameters: {
      type: "object",
      properties: { question: { type: "string", description: "The question, short and specific." } },
      required: ["question"],
      additionalProperties: false,
    },
  },
];

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

// ctx: { getTabId, setTabId }  — the agent owns the "focused" tab id and can
// change it (open_tab / switch_tab), so tools read/write it through ctx.
// Optional: ctx.expect (the label the caller saw: an element action is refused
// if the ref now names something else) and ctx.newTab(url) (where a new tab opens).
export async function executeTool(name, args, ctx) {
  switch (name) {
    case "web_search": {
      const ws = ctx.webSearch || {};
      if (!ws.enabled || !ws.apiKey || !ws.provider) {
        return { ok: false, error: "Web search is not configured — add a search API key in Settings." };
      }
      const out = await runWebSearch({
        provider: ws.provider,
        apiKey: ws.apiKey,
        query: clampQuery(args.query),
        maxResults: clampMaxResults(args.max_results ?? ws.maxResults),
      });
      if (!out.ok) return { ok: false, error: out.error };
      return { ok: true, text: formatResultsForModel(out.results), results: out.results };
    }
    case "web_data": {
      if (typeof ctx.webData !== "function") {
        return { ok: false, error: "The web data helper is not available here. Start the Trust5 helper on this PC, then try again." };
      }
      const url = String(args.url || "").trim();
      const site = String(args.site || "").trim();
      const op = String(args.op || "").trim();
      const fields = typeof args.fields === "string" ? args.fields : Array.isArray(args.fields) ? args.fields.join(",") : "";
      if (url && (site || op)) return { ok: false, error: "Give either a website address or a site and operation, not both." };
      let request;
      if (site || op) {
        if (!site || !op) return { ok: false, error: "Give both a site name and an operation name. For example site hacker-news, op search. Run npx -y api-anything sites to list sites." };
        let opArgs = args.args;
        if (typeof opArgs === "string") {
          try { opArgs = JSON.parse(opArgs); } catch { return { ok: false, error: "Operation arguments must be a JSON object, for example {\"query\":\"sqlite\"}." }; }
        }
        if (opArgs != null && (typeof opArgs !== "object" || Array.isArray(opArgs))) return { ok: false, error: "Operation arguments must be a JSON object, for example {\"query\":\"sqlite\"}." };
        request = { site, op, args: opArgs || {}, fields };
      } else {
        if (!url) return { ok: false, error: "Give a website address, or a site and operation. For example url https://www.google.com/maps/search/ramen+in+vancouver, or site hacker-news with op search." };
        request = { url, fields };
      }
      const out = await ctx.webData(request);
      if (!out || out.ok !== true) {
        const why = (out && (out.error || out.reason)) || "The web data call did not return data.";
        const next = out && out.next ? ` ${out.next}` : "";
        return { ok: false, error: `${why}${next}`.slice(0, 700) };
      }
      const where = out.resolved && out.resolved.site ? `${out.resolved.site}/${out.resolved.op || ""}` : "website";
      const rows = typeof out.rows === "number" ? `, ${out.rows} rows` : "";
      const note = out.truncated ? "\nNote: the answer was cut to fit the size limit." : "";
      const next = out.next ? `\nNext: ${String(out.next).slice(0, 200)}` : "";
      const text = `Web data from ${where} (tier ${Number(out.tier) || 0}${rows}).\n${JSON.stringify(out.data === undefined ? null : out.data)}${note}${next}`;
      return { ok: true, text: text.slice(0, 14000), tier: Number(out.tier) || 0, site: (out.resolved && out.resolved.site) || "", op: (out.resolved && out.resolved.op) || "", rows: out.rows };
    }
    case "generate_image": {
      const ig = ctx.imageGen || {};
      if (!ig.baseUrl || !ig.model) {
        return { ok: false, error: "Image generation is not configured — switch it on in Settings with an OpenAI-compatible provider active." };
      }
      const out = await generateImage({
        baseUrl: ig.baseUrl,
        apiKey: ig.apiKey,
        model: ig.model,
        prompt: args.prompt,
        size: args.size,
      });
      if (!out.ok) return { ok: false, error: out.error };
      // The image rides on the result for the agent to emit to the side panel;
      // the model's copy is replaced with a text confirmation (agent.js).
      return { ok: true, image: out.dataUrl || out.url, isUrl: !!out.url, alt: clampPrompt(args.prompt), note: "Image generated and shown to the user." };
    }
    case "email_inbox":
    case "email_list":
    case "email_read":
    case "email_wait":
    case "email_send":
      return await executeEmailTool(name, args, ctx.email || {}, { onInbox: ctx.saveEmailInbox || null });
    case "github_read_file":
    case "github_search_code":
    case "github_write_file":
    case "github_create_pr":
    case "github_create_issue":
    case "github_list_issues":
    case "github_ci_status":
    case "github_comment":
      return await executeGithubTool(name, args, ctx.github || {});
    case "notify_user":
      return await executeNotifyTool(name, args, ctx.notify || {});
    case "sms_list":
    case "sms_send":
      return await executeSmsTool(name, args, ctx.sms || {});
    case "highlight_elements":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_HIGHLIGHT });
    case "clear_highlights":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_CLEAR_HIGHLIGHTS });
    case "delegate_task": {
      if (!ctx.subAgent || !ctx.subAgent.provider) {
        return { ok: false, error: "Delegation is unavailable: no active provider." };
      }
      const { runSubAgents } = await import("./subagent.js");
      const { delegatePlan, normalizeSpecialists } = await import("../common/specialists.js");
      const specialists = normalizeSpecialists(ctx.specialists);
      const defaultRole = typeof args.role === "string" && args.role.trim() ? args.role.trim() : "researcher";
      const rawList = Array.isArray(args.tasks) && args.tasks.length ? args.tasks : args.task != null ? [args.task] : [];
      if (!rawList.length) return { ok: false, error: "Give a task or up to 5 tasks." };
      const subtasks = rawList.map((item) => {
        if (item && typeof item === "object") return { task: item.task, role: item.role || defaultRole };
        return { task: item, role: defaultRole };
      });
      // Reject unknown roles or bad task text before any sub-agent starts.
      const planned = delegatePlan(null, subtasks, specialists);
      if (!planned.ok) return { ok: false, error: planned.error || "Invalid delegation plan." };
      const tracker = ctx.childTracker || null;
      const ids = [];
      for (const entry of planned.plan) {
        ids.push(tracker ? await tracker.start(entry).catch(() => null) : null);
      }
      const tasks = planned.plan.map((entry, i) => ({ index: i, task: entry.task, role: entry }));
      const out = await runSubAgents(ctx.subAgent.provider, {
        model: ctx.subAgent.model,
        context: args.context,
        webSearch: ctx.webSearch || null,
        tasks,
        runTool: ctx.subAgent.runTool,
        onCheckpoint: (i, note) => {
          const id = ids[i];
          if (id && tracker) tracker.checkpoint(id, note).catch(() => {});
        },
      });
      // Finish each child task with its honest result.
      if (tracker) {
        const items = Array.isArray(out.items) ? out.items : [];
        for (let i = 0; i < ids.length; i++) {
          if (!ids[i]) continue;
          const it = items[i];
          if (it && it.ok) await tracker.finish(ids[i], { ok: true, result: it.report || "" }).catch(() => {});
          else await tracker.finish(ids[i], { ok: false, error: (it && it.error) || out.error || "The sub-agent returned no answer." }).catch(() => {});
        }
      }
      if (!out.ok && !out.results) return { ok: false, error: out.error || "Delegation failed." };
      return { ok: out.ok, text: out.results.join("\n\n").slice(0, 8000) };
    }
    case "memory_save": {
      const entries = await loadMemories();
      const out = saveMemory(entries, { text: args.text, tags: args.tags });
      if (out.error) return { ok: false, error: out.error };
      await storeMemories(out.entries);
      return { ok: true, note: "Saved. It will be remembered in later chats." };
    }
    case "memory_search": {
      const entries = await loadMemories();
      const found = searchMemories(entries, args.query || "");
      await storeMemories(bumpHits(entries, found));
      return found.length
        ? { ok: true, memories: found.map(({ id, text, tags }) => ({ id, text, tags })) }
        : { ok: true, memories: [], note: "Nothing in memory about that." };
    }
    case "memory_forget": {
      const entries = await loadMemories();
      const out = forgetMemory(entries, { id: args.id, query: args.query });
      if (out.error) return { ok: false, error: out.error };
      await storeMemories(out.entries);
      return { ok: true, note: `Forgot ${out.forgot || 0} item(s).` };
    }
    case "scan_api_keys": {
      if (typeof ctx.scanApiKeys !== "function") return { ok: false, error: "The key scan is not available here." };
      const state = await ctx.scanApiKeys();
      if (!state) return { ok: false, error: "The key scan did not return a result." };
      if (state.ok) return { ok: true, text: state.text || "API key scan finished." };
      if (state.running) return { ok: false, error: "An API key scan is already running. Wait for it to finish." };
      return { ok: false, error: state.error || "The API key scan did not run. The Trust5 helper must be running on this computer." };
    }
    case "desktop_list_windows":
    case "desktop_screenshot":
    case "desktop_click":
    case "desktop_scroll":
    case "desktop_type":
    case "desktop_key":
    case "desktop_open":
    case "desktop_focus":
      return await executeDesktopTool(name, args, ctx.desktop || {});
    case "read_page":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_READ_PAGE, query: args.query || undefined });
    case "get_page_text":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_GET_TEXT });
    case "click_element":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard, action: "click", ref: args.ref });
    case "type_text":
      return await csSend(await ctx.getTabId(), {
        type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard,
        action: "type",
        ref: args.ref,
        text: args.text,
        submit: !!args.submit,
        secretOk: typeof ctx.secretOk === "function" && ctx.secretOk(args.text) === true,
        secretConfirmed: ctx.secretConfirmed === true,
      });
    case "select_option":
      return await csSend(await ctx.getTabId(), {
        type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard,
        action: "select",
        ref: args.ref,
        value: args.value,
      });
    case "hover_element":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard, action: "hover", ref: args.ref });
    case "double_click":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard, action: "dblclick", ref: args.ref });
    case "right_click":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard, action: "contextmenu", ref: args.ref });
    case "drag_element":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard, action: "drag", ref: args.from_ref, toRef: args.to_ref });
    case "press_keys":
      return await csSend(await ctx.getTabId(), { type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard, action: "keys", keys: args.keys, ref: args.ref });
    case "upload_file":
      if (String(args.content ?? "").length > UPLOAD_MAX) return { ok: false, error: `The file is too big (max ${UPLOAD_MAX / 1000} KB of text).` };
      return await csSend(await ctx.getTabId(), {
        type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard,
        action: "upload",
        ref: args.ref,
        name: args.name,
        content: args.content,
        mime: args.mime,
      });
    case "take_screenshot":
      return await screenshot(ctx);
    case "run_javascript":
      return await runJavascript(ctx, args.code);
    case "read_console":
      return await readConsole(await ctx.getTabId(), { onlyErrors: !!args.only_errors, limit: args.limit });
    case "read_network":
      return await readNetwork(await ctx.getTabId(), { urlPattern: args.url_pattern, limit: args.limit });
    case "scroll":
      return await csSend(await ctx.getTabId(), {
        type: MSG.CS_ACT, expect: ctx.expect, expectSubmits: ctx.expectSubmits, expectPaymentStep: ctx.expectPaymentStep, guard: ctx.guard,
        action: "scroll",
        direction: args.direction || "down",
        ref: args.ref,
      });
    case "navigate":
      return await navigate(ctx, args.url);
    case "wait":
      return await waitSeconds(args.seconds);
    case "list_tabs":
      return await listTabs(ctx);
    case "open_tab":
      return await openTab(ctx, args.url);
    case "switch_tab":
      return await switchTab(ctx, args.tab_id);
    case "download_file": {
      const url = String(args.url || "").trim();
      if (!isDownloadableUrl(url)) {
        return { ok: false, error: "Only http(s) web addresses can be downloaded." };
      }
      const filename = sanitizeFilename(args.filename);
      try {
        const downloadId = await chrome.downloads.download({ url, filename, saveAs: false });
        return { ok: true, text: `Download started as ${filename} (id ${downloadId}).` };
      } catch (err) {
        return { ok: false, error: `Download failed: ${err && err.message ? err.message : String(err)}` };
      }
    }
    default:
      return { ok: false, error: `Unknown tool: ${name}` };
  }
}

// Show/update or hide the on-page activity overlay for a tab. Best-effort:
// silently no-ops on restricted pages where the content script can't run.
// Cosmetic, so it never waits long: a hung page must not hold up the caller.
export async function setOverlay(tabId, state, label) {
  let timer;
  try {
    await Promise.race([
      (async () => {
        await ensureContentScript(tabId);
        await chrome.tabs.sendMessage(tabId, { type: MSG.CS_OVERLAY, state, label });
      })(),
      new Promise((r) => (timer = setTimeout(r, 3000))),
    ]);
  } catch {
    /* restricted page or tab gone */
  } finally {
    clearTimeout(timer);
  }
}

// Ensure the content script is present in a tab; inject it if the page loaded
// before the extension (or for tabs the manifest match missed).
export async function ensureContentScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: MSG.CS_PING });
    if (pong && pong.ok) return true;
  } catch {
    /* not injected yet */
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["src/content/content-script.js"],
    });
    return true;
  } catch (e) {
    return false;
  }
}

const CS_TIMEOUT_MS = 30_000;

async function csSend(tabId, { guard, ...msg }) {
  await ensureContentScript(tabId);
  // A caller that gave up meanwhile (its deadline passed) sends nothing late.
  if (guard && !guard()) return { ok: false, error: "Cancelled: the call ran out of time." };
  let timer;
  try {
    // A page whose main thread hangs must not stall the caller forever.
    const res = await Promise.race([
      chrome.tabs.sendMessage(tabId, msg),
      new Promise((resolve) => (timer = setTimeout(() => resolve({ ok: false, error: "The page didn't answer in time." }), CS_TIMEOUT_MS))),
    ]).finally(() => clearTimeout(timer));
    return res ?? { ok: false, error: "No response from page." };
  } catch (e) {
    return { ok: false, error: RESTRICTED_PAGE_HINT };
  }
}

async function navigate(ctx, target) {
  const tabId = await ctx.getTabId();
  if (target === "back") {
    await chrome.tabs.goBack(tabId).catch(() => {});
  } else if (target === "forward") {
    await chrome.tabs.goForward(tabId).catch(() => {});
  } else {
    const url = normalizeTarget(target);
    if (!url) return { ok: false, error: "Trust5 navigates to http(s) addresses only." };
    await chrome.tabs.update(tabId, { url });
  }
  await waitForLoad(tabId);
  const tab = await chrome.tabs.get(tabId);
  return { ok: true, url: tab.url, title: tab.title };
}

async function openTab(ctx, url) {
  const full = normalizeTarget(url);
  if (!full) return { ok: false, error: "Trust5 opens tabs to http(s) addresses only." };
  const tab = ctx.newTab ? await ctx.newTab(full) : await chrome.tabs.create({ url: full, active: true });
  ctx.setTabId(tab.id);
  ctx.known?.add(tab.id);
  await ctx.groupTab?.(tab.id);
  await waitForLoad(tab.id);
  const updated = await chrome.tabs.get(tab.id);
  return { ok: true, tab_id: tab.id, url: updated.url, title: updated.title };
}

// Put a tab in the chat's tab group, or a new "Trust5" one when the old
// group is gone (closed or ungrouped by the user). Returns the group id, or
// null on failure: grouping is cosmetic and must never fail a run.
export async function groupTab(tabId, groupId, title = "Trust5") {
  if (typeof chrome.tabs.group !== "function") return null; // no tab groups (Firefox before 139)
  // Grouping into a group in another window would drag the tab across windows.
  if (groupId != null) {
    try {
      const [tab, group] = await Promise.all([chrome.tabs.get(tabId), chrome.tabGroups.get(groupId)]);
      if (tab.windowId !== group.windowId) groupId = null;
    } catch {
      groupId = null; // tab or group gone
    }
  }
  if (groupId != null) {
    try {
      return await chrome.tabs.group({ tabIds: [tabId], groupId });
    } catch {
      /* group gone — make a new one */
    }
  }
  try {
    const id = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(id, { title }).catch(() => {});
    return id;
  } catch {
    return null;
  }
}

async function switchTab(ctx, tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    ctx.setTabId(tabId);
    return { ok: true, tab_id: tabId, url: tab.url, title: tab.title };
  } catch {
    return { ok: false, error: `No tab with id ${tabId}.` };
  }
}

async function runJavascript(ctx, code) {
  const tabId = await ctx.getTabId();
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [String(code || "")],
      func: (src) => {
        try {
          // Function body so `return` works; runs in the page's global scope.
          const out = new Function(src)();
          let serialized;
          try {
            serialized = out === undefined ? "undefined" : JSON.stringify(out);
          } catch {
            serialized = String(out);
          }
          return { ok: true, result: serialized === undefined ? String(out) : serialized };
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e) };
        }
      },
    });
    const r = results && results[0] && results[0].result;
    if (!r) return { ok: false, error: "No result (restricted page, or the script couldn't run)." };
    if (r.ok === false) return { ok: false, error: "JavaScript error: " + r.error };
    // The URL lets chat history spot a sensitive page read this way.
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    return { ok: true, url: tab ? tab.url : undefined, result: String(r.result).slice(0, 4000) };
  } catch (e) {
    return { ok: false, error: "Could not run JavaScript here: " + (e.message || e) };
  }
}

async function screenshot(ctx) {
  const tabId = await ctx.getTabId();
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: "No active tab to capture." };
  }

  // If the tab is itself a direct image (e.g. someone opened a .jpg/.png URL),
  // send the actual full-resolution image instead of a viewport screenshot.
  // A viewport shot of an image document is the picture shrunk onto the
  // browser's gray backdrop, which reads poorly for the model.
  const direct = await fetchDirectImage(tab.url || "");
  if (direct) {
    return { ok: true, url: tab.url, image: direct, note: "Loaded the full-resolution image from this tab." };
  }

  // captureVisibleTab grabs whatever tab is in front in that window, so it must
  // be the agent's tab before and after the capture: else it could be the
  // user's mail or bank tab.
  const inFront = async () => {
    const [front] = await chrome.tabs.query({ active: true, windowId: tab.windowId }).catch(() => []);
    return front?.id === tabId;
  };
  const notInFront = {
    ok: false,
    error: "The tab isn't in front in its window, so it can't be captured. Call switch_tab with its tab_id first.",
  };
  try {
    if (!(await inFront())) return notInFront;
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    if (!(await inFront())) return notInFront;
    const data = dataUrl.split(",")[1];
    return { ok: true, url: tab.url, image: { mediaType: "image/png", data }, note: "Screenshot captured." };
  } catch (e) {
    return {
      ok: false,
      error:
        "Could not capture a screenshot (restricted page, or the tab isn't visible): " +
        (e.message || e),
    };
  }
}

const IMAGE_URL_RE = /^https?:\/\/[^?#]+\.(jpe?g|png|gif|webp|bmp|avif)(\?[^#]*)?(#.*)?$/i;
// Model-accepted image media types; other formats fall back to a screenshot.
const MODEL_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

// When a tab points straight at an image, fetch its bytes and return
// { mediaType, data } for direct attachment. Returns null (→ fall back to a
// screenshot) if it isn't a fetchable, model-supported image.
async function fetchDirectImage(url) {
  if (!IMAGE_URL_RE.test(url)) return null;
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return null;
    const blob = await res.blob();
    const mediaType = (blob.type || "").toLowerCase();
    if (!MODEL_IMAGE_TYPES.has(mediaType)) return null;
    // Guard against very large payloads (data URI base64 ≈ 1.37× bytes).
    if (blob.size > 12 * 1024 * 1024) return null;
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < buf.length; i += chunk) {
      binary += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
    }
    return { mediaType, data: btoa(binary) };
  } catch {
    return null;
  }
}

// The agent sees only its own tab group and the tab it's on, like Claude in
// Chrome: the user's other tabs (mail, bank, …) stay out of reach.
// `known` holds the tabs the run started on or opened itself, so reach still
// works where tab groups don't (Firefox before 139, a failed group call).
export function inReach(tab, groupId, focusedTabId, known) {
  return tab.id === focusedTabId || !!known?.has(tab.id) || (groupId != null && groupId !== -1 && tab.groupId === groupId);
}

async function listTabs(ctx) {
  const focused = await ctx.getTabId();
  const groupId = ctx.getGroupId?.();
  const tabs = (await chrome.tabs.query({})).filter((t) => inReach(t, groupId, focused, ctx.known));
  return {
    ok: true,
    tabs: tabs.map((t) => ({ tab_id: t.id, title: t.title, url: t.url, active: t.active })),
  };
}

async function waitSeconds(seconds) {
  const ms = Math.min(Math.max(Number(seconds) || 1, 0), 10) * 1000;
  await new Promise((r) => setTimeout(r, ms));
  return { ok: true, waited_seconds: ms / 1000 };
}

function waitForLoad(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      // Small settle delay so client-side rendering can start.
      setTimeout(resolve, 400);
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);
    // In case it's already complete.
    chrome.tabs.get(tabId).then((t) => {
      if (t && t.status === "complete") finish();
    });
  });
}
