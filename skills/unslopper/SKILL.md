---
name: unslopper
description: >-
  Control, customize, or run local Unslopper v9.2 (llama.cpp on 127.0.0.1:8080)
  to rewrite text in brief, clean, full, or eli5 mode, or tune the automatic
  PostInvocation hook settings and hardware speed presets.
---

# Unslopper Plugin

Automatically appends a themed **✦ Unslopped** card (with Copy button) right
beneath dense final replies and a compact **▸ Progress** card every 5 tool
steps using local `llama-server` (`http://127.0.0.1:8080`). Injected via
`metadata.user_markdown` with `systemMessage: ""` so the model never re-reads it
(zero context bloat); any Mermaid diagrams render natively below the card.

## Configuration (`settings.json`)

Edit `~/.gemini/config/plugins/unslopper/settings.json` (changes apply on the
very next turn — no restart required):

| Key | Default | Options / Notes |
| --- | --- | --- |
| `enabled` | `true` | Master on/off toggle for auto-rewriting |
| `final_mode` | `"auto"` | `"auto"` (`brief` for `61–450w`, `clean` for `>450w`) \| `"brief"` \| `"clean"` \| `"full"` \| `"eli5"` |
| `final_min_words` | `61` | Skip replies `<= 60` words (`0` = always) |
| `adaptive_clean_above_words` | `450` | Word cutoff where `"auto"` switches from `brief` to `clean` |
| `dual_modes` | `"always"` | `"always"` (show KV-cached `Brief` + `Clean` toggle on every card `>60w`, defaulting to `Brief` ≤450w / `Clean` >450w) \| `"when_clean"` \| `"off"` |
| `final_max_tokens` | `700` | Bump to `1800` when using `final_mode: "full"` |
| `format` | `"auto"` | `"auto"` (prose/mixed/bullets/flowchart) \| `"prose"` \| `"bullets"` \| `"flowchart"` |
| `checkpoint_every_tool_steps` | `5` | Show a mid-turn progress recap every `N` tool steps (`0` = final only, `1` = every status update) |
| `checkpoint_mode` | `"brief"` | `"brief"` \| `"clean"` |
| `server_url` | `http://127.0.0.1:8080/v1/chat/completions` | Point to any OpenAI-compatible local/remote `llama-server` |

Environment overrides (`UNSLOPPER_FINAL_MODE`, `UNSLOPPER_FORMAT`,
`UNSLOPPER_CHECKPOINT_EVERY`, `UNSLOPPER_MIN_WORDS`) also work per session.

## Recommended Presets by Hardware

Local decode speed scales directly with unified memory bandwidth:

- **MacBook Air / Base M-chip (16 GB, ~10 tok/s on 9B Q4_K_M):**
  Keep defaults — `final_mode: "clean"`, `checkpoint_every_tool_steps: 5`,
  `checkpoint_mode: "brief"`, `format: "auto"`.
- **MacBook Pro / Max / Ultra or discrete GPU (200–800 GB/s, ~25–65+ tok/s):**
  Much faster decode makes heavier modes snappy — consider:
  - `final_mode: "full"`, `final_max_tokens: 1800` (complete lossless rewrite in ~15–30s)
  - `checkpoint_every_tool_steps: 3` (or `1` for every status update) with `checkpoint_mode: "brief"` or `"clean"`.

## Manual Rewrites & Diagnostics

- On-demand rewrite:
  `printf '%s' "your text" | python3 ~/unslopper-v92/app/unslop.py eli5 auto`
- Hook logs: `~/.gemini/config/plugins/unslopper/logs/hook.log`
- Local server health: `curl -sf http://127.0.0.1:8080/health`
- Start local server + UI: `bash ~/unslopper-v92/app/run_mac_v9.sh`
