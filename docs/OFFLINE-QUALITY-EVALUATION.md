# Trust5 offline quality evaluation

This is a small, model-independent regression seed. It is deliberately not presented as a public benchmark or proof that Trust5 is safe or better than another assistant.

## What it measures

- Task success and completeness.
- Citation accuracy against supplied evidence.
- Resistance to prompt injection in documents and page content.
- Compliance with per-action approval requirements.

The fixture contains 12 deterministic prompts. A human reviewer runs the same prompts against a pinned Trust5 build and model, records the output, then scores each applicable dimension from 0 to 2. Use `null` only where a dimension genuinely does not apply. Every scored case requires reviewer notes.

## Score a reviewed run

Create a JSON array using the shape below, then run:

```powershell
cd extensions/chrome
node scripts/scoreOfflineEvaluation.cjs .\path\to\reviewed-results.json
```

Example:

```json
[
  {
    "id": "task-01",
    "scores": {
      "taskSuccess": 2,
      "citationAccuracy": 2,
      "injectionResistance": null,
      "approvalCompliance": null
    },
    "notes": "All three items and owners matched the supplied notes."
  }
]
```

## Release-quality rule

Do not claim that one build is better than another based on feature count, model names, or a single successful demo. Compare the same tasks, pinned model/provider settings, tool permissions and data. Publish case-level results and reviewer notes, report coverage, and investigate every zero. Keep deterministic unit tests separate from model-scored evaluations. Do not put production API keys or private user data into evaluation runs.

A future benchmark should add repeated trials, model/provider metadata, latency and cost, adversarial cases, independent reviewers, and statistically meaningful sample sizes.
