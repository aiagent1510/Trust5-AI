# Trust5 GitHub Self-Improvement Builder

This opt-in GitHub Actions workflow gives Trust5 a bounded way to inspect its repository, propose source changes, validate them, and open a pull request for a human to review. It does not merge, publish, or deploy changes. It runs only when an authorized repository user manually dispatches the workflow; it is not a permanent 24/7 process.

## Configure it

After `.github/workflows/trust5-builder.yml` is present on the branch you want to use, open **Settings → Secrets and variables → Actions** in the GitHub repository.

Create this repository secret:

- `TRUST5_AGENT_API_KEY`: API key for an OpenAI-compatible model endpoint.

Create these repository variables:

- `TRUST5_AGENT_BASE_URL`: HTTPS API root, for example `https://openrouter.ai/api/v1` or a provider's documented OpenAI-compatible API root. Do not include the key in the URL.
- `TRUST5_AGENT_MODEL`: exact model identifier enabled for that key.

The model must accept ordinary chat-completion requests and return a unified git diff inside a JSON object. Provider free quotas, pricing and retention policies apply. Never place the key in task text, source files or logs. The builder transmits the requested task and a bounded selection of repository file paths and source/document text (up to approximately 52,000 characters) to that model provider. Do not submit confidential source unless you have permission to send it to that provider.

## Run a build task

1. Open **Actions → Trust5 Self-Improvement Builder → Run workflow**.
2. Choose the development branch that should receive the change; do not select `main` if you want the development branch to remain the base.
3. Enter one concrete task. Do not include credentials or private user data.
4. The model proposes a patch for at most 20 allowlisted files. GitHub Actions validates it, runs the extension tests/build and Companion tests in a job that has no model key, then asks the model for at most one replacement patch if validation fails.
5. Only a passing patch is pushed to a new `trust5/agent-*` branch and opened as a pull request against the selected branch. Review the code and CI results yourself. Nothing is merged automatically.

The workflow requires GitHub Actions to be enabled and repository settings that permit the workflow's `GITHUB_TOKEN` to create branches and pull requests. No long-lived GitHub personal access token is required. GitHub may suppress subsequent workflow events created by `GITHUB_TOKEN`; the builder itself has already run its extension tests, build and Companion tests before creating its PR.

## Safety boundaries

The model-proposal job has read-only repository permission and does not execute repository tests or build scripts. Test and build jobs do not receive the model API key or write permission. The publishing job runs only after validation, receives scoped contents/pull-request write permissions, and does not run project scripts. Changes to `.github` workflows, the builder itself, package manifests/lockfiles, extension permissions, browser-agent policy files, and security modules are rejected. Changes are capped at 100 KB and 20 files. A single repair attempt is allowed; a second failure does not produce a PR.

These controls reduce risk but do not make model-generated code trustworthy. Review every diff before merging. The workflow intentionally cannot bypass branch protection or approve its own PR. It does not alter model weights, modify its own protected safety policy, or deploy itself.

## Runtime limits

GitHub Actions is an on-demand hosted job, not a continuously awake agent. The separate Windows Companion can process queued tasks only while its Windows host and configured model endpoint are available. A shut-down PC stops that worker. GitHub Actions minutes, model quota, provider cost, network access and repository permissions remain applicable. Do not describe either mode as unlimited or guaranteed 24/7 availability.
