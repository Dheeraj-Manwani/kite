# Phase 0 spikes: Tauri 2 + native core

Throwaway experiments for the Kite revamp plan (Phase 0). Each one answers a go/no-go question with a number;
none of this code ships. Results are appended to `docs/performance/revamp/bench.jsonl`.

| Spike | Question | Run |
| --- | --- | --- |
| `tauri-idle` | What does a Tauri 2 app cost at idle, with and without a web view? | `powershell -File scripts/bench/process-bench.ps1 -Name tauri-idle -Exe spikes/target/release/spike-tauri-idle.exe` (add `-Arguments --window` or `--open-close`) |
| `overlay` | Can a DirectComposition overlay follow the cursor on the compositor clock, at display rate, at near-zero idle cost? | `spikes/target/release/spike-overlay.exe --demo 20` / `--follow 30` |
| `capture` | Can a warm Desktop Duplication session deliver an encoded frame in 30 ms or less? | `spikes/target/release/spike-capture.exe --runs 50` |
| `brain` | How fast does Kite's TypeScript brain start as one compiled Bun executable, and what does it cost at rest? | `bun build --compile --minify spikes/brain/main.ts --outfile spikes/brain/dist/kite-brain.exe` then `node spikes/brain/run.cjs` |
| `overlay --script` | Can the model's drawing code run inside the overlay (QuickJS) and reach the screen in 50 ms or less? | `spikes/target/release/spike-overlay.exe --script spikes/overlay/draw.js` |

Build the Rust spikes with `cargo build --release` in this folder (MSVC toolchain).
The overlay is click-through and hidden from screen capture; pass `--capturable` to screenshot it.

Baseline numbers for today's Electron Kite come from the same harness:
`scripts/bench/process-bench.ps1 -Name electron-kite -Exe out/Kite-win32-x64/Kite.exe` and `node scripts/bench/voice-timings.cjs`.
