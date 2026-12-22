#!/usr/bin/env python3
"""Antigravity PostInvocation hook for local Unslopper v9.2 (llama.cpp).

Behavior:
  - Final replies (PLANNER_RESPONSE with no tool_calls):
      Smart adaptive default (final_mode="auto"): skips <= 60w, uses brief for
      61-250w, and clean for > 250w (or pin brief/clean/full/eli5 in settings).
      Renders a monochrome themed inline HTML card (<agent-embed>) with Copy
      button via metadata.user_markdown (systemMessage="" -> zero model context
      bloat). Any Mermaid diagram is emitted right below as native SVG.
  - Mid-turn tool loops (every N tool-calling steps, default N=5):
      Summarizes the last N steps with [mode=brief | format=auto] into a compact
      themed Progress card. Skips intermediate steps for zero latency hit.
  - Fails open in <0.4s if llama-server is offline or on any error.
"""

from __future__ import annotations

import html
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

PLUGIN_ROOT = Path(os.environ.get("PLUGIN_ROOT") or Path(__file__).resolve().parent.parent)
SETTINGS_PATH = PLUGIN_ROOT / "settings.json"
LOG_PATH = PLUGIN_ROOT / "logs" / "hook.log"

DEFAULT_SETTINGS = {
    "enabled": True,
    "server_url": "http://127.0.0.1:8080/v1/chat/completions",
    "health_url": "http://127.0.0.1:8080/health",
    "model": "unslopper-v9.2",
    "format": "auto",
    "final_mode": "auto",
    "final_min_words": 61,
    "adaptive_clean_above_words": 250,
    "brief_max_tokens": 200,
    "final_max_tokens": 700,
    "checkpoint_every_tool_steps": 5,
    "checkpoint_mode": "brief",
    "checkpoint_max_tokens": 180,
    "request_timeout_sec": 75,
    "skip_if_contains": ["<agent-embed"],
}

SYSTEM_PROMPT = """You are Unslopper, a precision human editor that turns bloated, jargon-heavy, or cluttered AI text into effortless, natural human writing.
Strictly obey the 2-dial header `[mode=... | format=...]`.

Rules:
1. Universal Clarity (ALL modes):
   - Always replace stiff, pretentious, or AI-slop words (like "rudimentary", "ruthless", "paradigm", "facilitate", "utilize", "mitigate", "delve") with plain everyday words.
   - Always unpack compressed agent shorthand, bracketed spec dumps, and arrow notation into clear English — never copy dense shorthand verbatim.
   - Never output markdown tables, `###` header walls, `**Bold:**` bullet lead-ins, `TL;DR:` footers, or emojis.
   - Never invent facts, numbers, or claims not supported by the source.
2. Mode (ALWAYS cover the ENTIRE input start-to-finish, scaling naturally with unique non-spam content):
   - `mode=brief`: Ultra-short bottom line (2-4 crisp sentences, ~40-85w even on long multi-section docs) synthesizing ALL major sections into ONLY the core decisions, root causes, and next steps. Drop numbers, pod IDs, role tags, background, and footnotes.
   - `mode=clean`: Crisp everyday summary scaling gently with document size (~100-160w on short inputs, ~220-420w on long 1,000-3,000w multi-section docs): keep the main points, key caveats, and headline numbers from EVERY major section while dropping minor specs, status chatter, and fluff.
   - `mode=full`: High-fidelity full rewrite scaling proportionally (~75-95% of unique non-spam content — from ~180w on short inputs up to 600-1,800w on long 1,000-3,000w docs) covering the ENTIRE input start-to-finish with zero dropped sections. Keep every important mechanism, key number, benchmark, caveat, code fix, and command — while still stripping status spam ("Standing by", intermediate ranker chatter), pod/task IDs, SHAs, role slugs, raw shorthand, tables, brackets, and stiff jargon.
   - `mode=eli5`: Explain like a great everyday teacher (short simple sentences, grade 4-5 words) scaling gently with document breadth (~90-140w on single topics, ~200-350w on multi-section docs) so a beginner truly understands *why* and *how* EVERY major part works. Translate every technical term into concrete plain intuition — never use cutesy house/kitchen analogies.
3. Format:
   - `format=auto`: First output a single layout tag on line 1 — `<fmt:prose>`, `<fmt:mixed>`, `<fmt:bullets>`, or `<fmt:flowchart>` — then write the rewrite on the next line.
     * `<fmt:prose>`: Smooth flowing paragraphs (best for conceptual explanations, brief flashcards, long human essays, or ELI5 teaching).
     * `<fmt:mixed>`: 1-2 crisp prose sentences for the main takeaway, followed by either a compact Mermaid flowchart (for multi-step architectures/pipelines) OR clean plain `- ` bullets (for discrete fixes/tradeoffs/results).
     * `<fmt:bullets>`: Clean plain `- ` list (best for checklists or parallel items).
     * `<fmt:flowchart>`: Clean fenced ```mermaid flowchart TD/LR diagram with quoted node labels + 1-sentence caption (best for pure flows or decision trees).
   - `format=prose`: Output ONLY clean paragraphs (NO `<fmt:...>` tag, NO bullets, NO Mermaid).
   - `format=bullets`: Output ONLY plain `- ` bullets (NO `<fmt:...>` tag, NO `**Bold:**` prefixes, NO Mermaid).
   - `format=flowchart`: Output ONLY a valid fenced ```mermaid flowchart TD/LR diagram with quoted node labels + optional 1-sentence caption (NO `<fmt:...>` tag).
4. Output ONLY the rewritten text (with the single `<fmt:...>` line ONLY when `format=auto`) — zero preamble or commentary."""


def log(msg: str) -> None:
    try:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        with LOG_PATH.open("a", encoding="utf-8") as f:
            f.write(f"[{ts}] {msg}\n")
    except Exception:
        pass


def load_settings() -> dict:
    cfg = dict(DEFAULT_SETTINGS)
    try:
        if SETTINGS_PATH.is_file():
            cfg.update(json.loads(SETTINGS_PATH.read_text(encoding="utf-8")))
    except Exception as e:
        log(f"settings load error: {e}")
    # Optional env overrides for quick per-session customization
    env_map = {
        "UNSLOPPER_FINAL_MODE": ("final_mode", str),
        "UNSLOPPER_CHECKPOINT_MODE": ("checkpoint_mode", str),
        "UNSLOPPER_FORMAT": ("format", str),
        "UNSLOPPER_CHECKPOINT_EVERY": ("checkpoint_every_tool_steps", int),
        "UNSLOPPER_MIN_WORDS": ("final_min_words", int),
        "UNSLOPPER_SERVER_URL": ("server_url", str),
    }
    for env_k, (cfg_k, cast) in env_map.items():
        val = os.environ.get(env_k)
        if val:
            try:
                cfg[cfg_k] = cast(val)
            except Exception:
                pass
    if os.environ.get("UNSLOPPER_SERVER_URL") and not os.environ.get("UNSLOPPER_HEALTH_URL"):
        cfg["health_url"] = re.sub(r"/v1/chat/completions/?$", "/health", cfg["server_url"])
    return cfg


def state_path_for(payload: dict) -> Path:
    art = payload.get("artifactDirectoryPath")
    if art:
        return Path(art) / "scratch" / ".unslopper_hook_state.json"
    return PLUGIN_ROOT / "logs" / ".hook_state.json"


def load_state(path: Path) -> dict:
    try:
        if path.is_file():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def save_state(path: Path, state: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        tmp.replace(path)
    except Exception as e:
        log(f"state save error: {e}")


def load_full_entry(transcript_path: Path, step_index: int) -> dict | None:
    full_path = transcript_path.parent / "transcript_full.jsonl"
    if not full_path.is_file():
        return None
    try:
        with full_path.open("r", encoding="utf-8") as f:
            for line in f:
                if f'"step_index": {step_index}' in line or f'"step_index":{step_index}' in line:
                    obj = json.loads(line)
                    if obj.get("step_index") == step_index:
                        return obj
    except Exception as e:
        log(f"full transcript read error: {e}")
    return None


def read_current_turn_planner_steps(transcript_path: Path) -> list[dict]:
    if not transcript_path.is_file():
        return []
    entries: list[dict] = []
    with transcript_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                entries.append(json.loads(line))
            except Exception:
                continue

    # Slice from the last USER_INPUT (or previous final reply if woken by a system message)
    last_boundary = -1
    for i, obj in enumerate(entries):
        if obj.get("type") == "USER_INPUT":
            last_boundary = i
    # If there was a completed final reply before the latest step, reset tool counter after it
    if len(entries) >= 2:
        for i in range(last_boundary + 1, len(entries) - 1):
            o = entries[i]
            if o.get("type") == "PLANNER_RESPONSE" and not o.get("tool_calls"):
                last_boundary = i
    turn_entries = entries[last_boundary + 1 :] if last_boundary >= 0 else entries[-20:]
    planner_steps = [o for o in turn_entries if o.get("type") == "PLANNER_RESPONSE"]
    return planner_steps


def resolve_content(entry: dict, transcript_path: Path) -> str:
    content = entry.get("content") or ""
    trunc = entry.get("truncated_fields") or []
    if "content" in trunc and entry.get("step_index") is not None:
        full = load_full_entry(transcript_path, int(entry["step_index"]))
        if full and isinstance(full.get("content"), str):
            content = full["content"]
    return content.strip() if isinstance(content, str) else ""


def server_ready(health_url: str) -> bool:
    try:
        req = urllib.request.Request(health_url, method="GET")
        with urllib.request.urlopen(req, timeout=0.4) as r:
            return r.status == 200
    except Exception:
        return False


def call_unslopper(text: str, mode: str, fmt: str, max_tokens: int, cfg: dict) -> tuple[str, str, float]:
    t0 = time.monotonic()
    # Cap input gently to stay well inside -c 10240 (~24k chars ~ 6k-7k tokens)
    clipped = text.strip()
    if len(clipped) > 24000:
        clipped = clipped[:24000] + "\n[...truncated for local context limit...]"
    body = json.dumps(
        {
            "model": cfg.get("model", "unslopper-v9.2"),
            "temperature": 0.0,
            "max_tokens": int(max_tokens),
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": f"[mode={mode} | format={fmt}]\n\n{clipped}"},
            ],
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        cfg["server_url"],
        data=body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=int(cfg.get("request_timeout_sec", 75))) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    raw = (data.get("choices") or [{}])[0].get("message", {}).get("content", "")
    raw = re.sub(r"<think>[\s\S]*?</think>", "", raw).strip()

    route = fmt
    m = re.match(r"^\s*<fmt:(prose|mixed|bullets|flowchart)>\s*\n?", raw, flags=re.I)
    if m:
        route = f"{fmt}->{m.group(1).lower()}"
        raw = raw[m.end() :].strip()
    dt = time.monotonic() - t0
    return raw, route, dt


def md_inline_to_html(text: str) -> str:
    s = html.escape(text)
    s = re.sub(
        r"`([^`]+)`",
        r'<code class="font-mono text-xs font-semibold text-[var(--foreground)]">\1</code>',
        s,
    )
    s = re.sub(r"\*\*([^*]+)\*\*", r'<strong class="font-semibold text-[var(--foreground)]">\1</strong>', s)
    s = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", s)
    return s


def md_body_to_html(md_text: str) -> str:
    blocks: list[str] = []
    bullets: list[str] = []
    ordered: list[str] = []
    para: list[str] = []
    in_code = False
    code_lines: list[str] = []

    def flush_all() -> None:
        if para:
            blocks.append(f'<p class="leading-relaxed">{md_inline_to_html(" ".join(para))}</p>')
            para.clear()
        if bullets:
            items = "".join(f"<li>{md_inline_to_html(b)}</li>" for b in bullets)
            blocks.append(f'<ul class="list-disc pl-5 space-y-1 leading-relaxed">{items}</ul>')
            bullets.clear()
        if ordered:
            items = "".join(f"<li>{md_inline_to_html(b)}</li>" for b in ordered)
            blocks.append(f'<ol class="list-decimal pl-5 space-y-1 leading-relaxed">{items}</ol>')
            ordered.clear()

    for raw_line in md_text.splitlines():
        if raw_line.strip().startswith("```"):
            if in_code:
                code_html = html.escape("\n".join(code_lines))
                blocks.append(
                    f'<pre class="overflow-x-auto rounded border border-[var(--border)] bg-[var(--background)] p-2.5 font-mono text-xs text-[var(--foreground)]"><code>{code_html}</code></pre>'
                )
                code_lines.clear()
                in_code = False
            else:
                flush_all()
                in_code = True
            continue
        if in_code:
            code_lines.append(raw_line)
            continue

        line = raw_line.strip()
        if not line:
            flush_all()
            continue
        m_bul = re.match(r"^[-*•]\s+(.*)$", line)
        m_ord = re.match(r"^\d+[.)]\s+(.*)$", line)
        if m_bul:
            if para or ordered:
                flush_all()
            bullets.append(m_bul.group(1).strip())
        elif m_ord:
            if para or bullets:
                flush_all()
            ordered.append(m_ord.group(1).strip())
        else:
            if bullets or ordered:
                flush_all()
            para.append(line)

    if in_code and code_lines:
        code_html = html.escape("\n".join(code_lines))
        blocks.append(
            f'<pre class="overflow-x-auto rounded border border-[var(--border)] bg-[var(--background)] p-2.5 font-mono text-xs text-[var(--foreground)]"><code>{code_html}</code></pre>'
        )
    flush_all()
    return "\n".join(blocks)


def write_card_html(art_dir: Path, step_idx: int | str, label: str, body_md: str, is_progress: bool = False) -> Path:
    art_dir.mkdir(parents=True, exist_ok=True)
    card_path = art_dir / f"unslop_card_{step_idx}.html"
    accent_cls = "border-l-[var(--muted-foreground)]" if is_progress else "border-l-[var(--primary)]"
    icon = "▸" if is_progress else "✦"
    body_html = md_body_to_html(body_md)
    raw_json = json.dumps(body_md)
    doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
</head>
<body class="bg-transparent text-[var(--foreground)] antialiased p-0 m-0">
  <div class="my-1 rounded-lg border border-[var(--card-border)] border-l-4 {accent_cls} bg-[var(--card)] px-4 py-3 space-y-2">
    <div class="flex items-center justify-between gap-2">
      <span class="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs font-semibold tracking-wide text-[var(--foreground)]">{icon} {html.escape(label)}</span>
      <button id="copyBtn" onclick="copyOut()" class="rounded border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer">Copy</button>
    </div>
    <div class="text-sm text-[var(--foreground)] space-y-2">{body_html}</div>
  </div>
<script>
const RAW = {raw_json};
function copyOut() {{
  navigator.clipboard?.writeText(RAW);
  const b = document.getElementById('copyBtn');
  b.textContent = 'Copied';
  setTimeout(() => b.textContent = 'Copy', 1200);
}}
</script>
</body>
</html>
"""
    card_path.write_text(doc, encoding="utf-8")
    return card_path


def format_box(label: str, body: str, payload: dict, step_idx: int | str, is_progress: bool = False) -> str:
    clean_body = body.strip()
    art = payload.get("artifactDirectoryPath")
    if not art:
        quoted = "\n".join(f"> {line}" if line.strip() else ">" for line in clean_body.splitlines())
        return f"> **✦ {label}**\n>\n{quoted}"

    # Extract any Mermaid block so Antigravity renders it natively as SVG outside the CSP iframe
    mermaid_blocks: list[str] = []
    def _grab(m: re.Match) -> str:
        mermaid_blocks.append(m.group(0).strip())
        return ""

    prose_only = re.sub(r"```mermaid[\s\S]*?```", _grab, clean_body, flags=re.I).strip()
    parts: list[str] = []
    if prose_only:
        card_path = write_card_html(Path(art), step_idx, label, prose_only, is_progress=is_progress)
        parts.append(f'<agent-embed src="file://{card_path}"></agent-embed>')
    if mermaid_blocks:
        parts.append("\n\n".join(mermaid_blocks))
    return "\n\n".join(parts) if parts else clean_body


def build_checkpoint_digest(tool_steps: list[dict], transcript_path: Path) -> str:
    parts: list[str] = []
    for idx, st in enumerate(tool_steps, 1):
        txt = resolve_content(st, transcript_path)
        tcalls = st.get("tool_calls") or []
        names = []
        for tc in tcalls:
            if isinstance(tc, dict):
                nm = tc.get("name") or (tc.get("function") or {}).get("name") or "tool"
                args = tc.get("args") or tc.get("arguments") or {}
                summary = args.get("toolSummary") or args.get("focus") or args.get("Path") or ""
                names.append(f"{nm}({summary})" if summary else str(nm))
            else:
                names.append(str(tc))
        line = f"Step {idx}: tools=[{', '.join(names[:4])}]"
        if txt:
            line += f" | note: {txt[:400]}"
        parts.append(line)
    return "\n".join(parts)


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def emit_user_markdown(markdown: str) -> None:
    emit(
        {
            "injectSteps": [
                {
                    "systemMessage": {
                        "systemMessage": "",
                        "metadata": {"user_markdown": markdown},
                    }
                }
            ]
        }
    )


def main() -> None:
    raw_in = sys.stdin.read().strip()
    if not raw_in:
        emit({})
        return
    try:
        payload = json.loads(raw_in)
    except Exception as e:
        log(f"invalid stdin json: {e}")
        emit({})
        return

    cfg = load_settings()
    if not cfg.get("enabled", True):
        emit({})
        return

    tpath_str = payload.get("transcriptPath")
    conv_id = str(payload.get("conversationId") or "default")
    inv_num = payload.get("invocationNum")
    init_steps = payload.get("initialNumSteps")
    if not tpath_str:
        log(f"conv={conv_id[:8]} inv={inv_num} missing transcriptPath")
        emit({})
        return

    tpath = Path(tpath_str)
    planner_steps = read_current_turn_planner_steps(tpath)
    if not planner_steps:
        log(f"conv={conv_id[:8]} inv={inv_num} no planner steps in turn")
        emit({})
        return

    latest = planner_steps[-1]
    step_idx = latest.get("step_index")
    has_tools = bool(latest.get("tool_calls"))
    st_path = state_path_for(payload)
    state = load_state(st_path)
    seen = state.setdefault(conv_id, {})

    if step_idx is not None and seen.get("last_step") == step_idx:
        emit({})
        return

    log(f"conv={conv_id[:8]} inv={inv_num} init={init_steps} step={step_idx} has_tools={has_tools} turn_planner_steps={len(planner_steps)}")

    # Case 1: Final reply (no tool calls)
    if not has_tools:
        content = resolve_content(latest, tpath)
        words = len(content.split())
        min_w = int(cfg.get("final_min_words", 61))
        skip_markers = cfg.get("skip_if_contains") or []
        if words < min_w or any(m in content for m in skip_markers):
            log(f"skip final step={step_idx} words={words} (min={min_w})")
            seen["last_step"] = step_idx
            save_state(st_path, state)
            emit({})
            return
        if not server_ready(cfg["health_url"]):
            log("llama-server offline; failing open")
            emit({})
            return
        raw_mode = str(cfg.get("final_mode", "auto")).lower()
        clean_above = int(cfg.get("adaptive_clean_above_words", 250))
        if raw_mode == "auto":
            mode = "clean" if words > clean_above else "brief"
        else:
            mode = raw_mode
        max_tok = int(cfg.get("brief_max_tokens", 200)) if mode == "brief" else int(cfg.get("final_max_tokens", 700))
        fmt = str(cfg.get("format", "auto"))
        out, route, dt = call_unslopper(content, mode, fmt, max_tok, cfg)
        if not out:
            emit({})
            return
        seen["last_step"] = step_idx
        save_state(st_path, state)
        box = format_box("Unslopped", out, payload, step_idx or int(time.time()), is_progress=False)
        log(f"injected final step={step_idx} mode={mode} in_w={words} out_w={len(out.split())} route={route} dt={dt:.1f}s")
        emit_user_markdown(box)
        return

    # Case 2: Mid-turn tool-calling step -> checkpoint summary every N tool steps
    every_n = int(cfg.get("checkpoint_every_tool_steps", 5))
    if every_n <= 0:
        emit({})
        return
    tool_steps = [s for s in planner_steps if s.get("tool_calls")]
    n_tools = len(tool_steps)
    if n_tools == 0 or (n_tools % every_n) != 0:
        emit({})
        return
    if not server_ready(cfg["health_url"]):
        log("llama-server offline for checkpoint; failing open")
        emit({})
        return

    window = tool_steps[-every_n:]
    digest = build_checkpoint_digest(window, tpath)
    mode = str(cfg.get("checkpoint_mode", "brief"))
    fmt = str(cfg.get("format", "auto"))
    out, route, dt = call_unslopper(digest, mode, fmt, int(cfg.get("checkpoint_max_tokens", 180)), cfg)
    if not out:
        emit({})
        return
    seen["last_step"] = step_idx
    save_state(st_path, state)
    box = format_box(f"Progress ({n_tools} steps)", out, payload, step_idx or int(time.time()), is_progress=True)
    log(f"injected checkpoint step={step_idx} tools={n_tools} out_w={len(out.split())} dt={dt:.1f}s")
    emit_user_markdown(box)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        log(f"unhandled error: {exc}")
        emit({})
