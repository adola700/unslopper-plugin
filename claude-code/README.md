# Unslopper for Claude Code

Adds a clean **✦ Unslopped** card right below Claude replies using local Unslopper v9.2 (`llama-server` on `http://127.0.0.1:8080`). Built for Claude Code terminal, VS Code, and Desktop — **Brief** and **Clean** modes only (no `full` mode).

## Install

```text
/plugin install unslopper --marketplace adola700/unslopper-plugin
```

## Features

- **Smart adaptive default (`auto`):** skips replies `<= 60` words, uses `brief` for `61–450` words, and `clean` for `> 450` words.
- **Instant mode switching:** Click **Brief** or **Clean** on the card (Desktop / VS Code), or run `/unslop brief`, `/unslop clean`, `/unslop auto`, `/unslop off`, `/unslop status`.
- **Visual style:** Blue left accent rail only; pure monochrome white bold text (zero blue text highlights).
- **Progress checkpoints:** Shows a brief progress card above the prompt every 5 tool-using steps during long turns (configurable via `checkpointEvery`).
- **Zero context bloat & fail-open:** Never injects rewritten text into Claude's context, and renders nothing if `llama-server` is stopped.
