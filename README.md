# Unslopper Plugin (Antigravity + Claude Code)

One repo providing native plugins for both **Google Antigravity** and **Claude Code** that append a clean monochrome **✦ Unslopped** card (blue left accent bar, white bold text, zero context bloat) right below verbose AI replies and 5-step tool progress checkpoints, powered locally by **Unslopper v9.2** (`Qwen3.5-9B Q4_K_M` via `llama.cpp`).

## 1. Start the Local Model Server (`127.0.0.1:8080`)

```bash
bash server/run_server.sh
# Or point at any local GGUF:
bash server/run_server.sh /path/to/unslopper-v9.2-qwen35-9b-Q4_K_M.gguf
```

If `llama-server` is stopped, both plugins fail open silently (`< 0.4s`) with zero errors.

## 2. Install the Plugin

### Google Antigravity
```bash
agy plugin install github:adola700/unslopper-plugin
```
- Uses root `plugin.json`, `hooks.json`, `hooks/post_invocation.py`, `settings.json`, and `skills/unslopper/SKILL.md`.
- Injects a themed inline HTML card (`✦ Unslopped` + Copy button, native Mermaid SVG below) via `metadata.user_markdown` with `systemMessage: ""` (zero tokens added to model context).
- Default smart adaptive mode (`final_mode: "auto"`): skips `<= 60` words, uses `brief` for `61–450` words, and `clean` for `> 450` words, plus a `brief` progress card every 5 tool steps.
- Every card (`> 60` words, configurable via `dual_modes`: `"always"` | `"when_clean"` | `"off"`) automatically generates both **Brief** and **Clean** by reusing the llama.cpp KV cache on the 2nd turn and shows clickable **Brief | Clean** toggle tabs in the card header (`Brief` active for `61–450w`, `Clean` active for `> 450w`).
- Customize in `settings.json` (`final_mode`: `auto` | `brief` | `clean` | `full` | `eli5`, `adaptive_clean_above_words`, `dual_modes`, `format`: `auto` | `prose` | `bullets` | `flowchart`, `checkpoint_every_tool_steps`).

### Claude Code
```text
/plugin install unslopper --marketplace adola700/unslopper-plugin
```
- Uses `.claude-plugin/marketplace.json` pointing cleanly to `./claude-code/`.
- Renders a native card directly below `AssistantMessage` (`Brief` and `Clean` modes only — `full` disabled by design) with clickable **Brief** / **Clean** toggles on Desktop & VS Code and `/unslop brief | clean | auto | on | off | status` in terminal.
- Shows a `▸ Progress (5 steps)` band above the composer during long tool loops and adds zero tokens to Claude's context.

## Hardware Speed Guide

Decode speed on Q4_K_M scales with unified memory bandwidth:
- **MacBook Air / Base M-chip (16 GB, ~10 tok/s):** Keep smart adaptive defaults (`brief` for 61–450w, `clean` + KV-cached `brief` toggle for >450w, checkpoint every 5 steps).
- **MacBook Pro / Max / Ultra or GPU (~25–65+ tok/s):** Antigravity users can comfortably set `final_mode: "full"` (`final_max_tokens: 1800`) and lower `checkpoint_every_tool_steps` to `3` or `1`.
