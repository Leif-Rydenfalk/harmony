# Harmony (`music.ce-net.com`)

## Game audio · harmony-audio 0.8.0

Import the package directly. The game supplies room geometry, listener orientation and sound-source positions in metres. Call the setup from a user gesture in browsers that suspend audio at startup.

```js
import { createGameSfx, createMasterCeiling } from 'harmony-audio';
import { createPbrConvolverRig, readyBloodDsp } from 'harmony-audio/pbr-acoustics';
import { createDiegeticSpeakerMusic } from 'harmony-audio/game-music';

await readyBloodDsp();
const compact = true; // 2019 iPad
const master = createMasterCeiling(ctx);
master.output.connect(ctx.destination);
const room = createPbrConvolverRig(ctx, master.input, { compact });
const sfx = createGameSfx(ctx, room.input, master.input, { compact });
const pa = createDiegeticSpeakerMusic(ctx, room.wetInput, {
  compact, dryOut: master.input,
  onSpeakerPosition(xyz, { roomId, durationSec }) {
    mountSpeakerMesh(roomId, xyz, durationSec);
  },
});

const spec = { dims: [16, 7, 24], materials: { walls: 'tile', floor: 'concrete' } };
room.update(spec);
sfx.setAcousticProfile(spec);
pa.onRoomEnter('vault', [7.9, 4, -3]);
// Update these two calls as the listener moves. Right is an XZ unit vector.
sfx.setListener([0, 1.6, 0], [1, 0]);
pa.updateListener([0, 1.6, 0], [1, 0]);
sfx.play('metal_gate', 1, [4, 1, -6]);
sfx.play('shell_casing', 0.8, { pos: [1, 0, 3], floorMaterial: 'wood' });
sfx.play('waypoint_ping', 0.85, { pos: [6, 2, 8], kind: 'rally' });
```

- `metal_gate`, `ladder_climb`, `crate_shatter`, `target_shatter`, `secret_cache` and `shell_casing` use the room input. Casing impacts accept concrete, metal, tile, wood and water, including Dungeon material IDs. The four ping kinds are `look`, `loot`, `danger` and `rally`.
- `sfx.setUnderwater(immersion, depthM)` glides the low-pass cutoff. Immersion is a fraction from 0 to 1. Depth in metres controls Minnaert resonance. Crossing 0.65 on entry plays bubbles and crossing 0.15 on exit plays a recovery gasp. Use `waterCues: false` for manual `underwater_bubbles` and `breath_gasp` playback.
- `computeChamberEchoTaps(spec)` returns delay in seconds, gain, axis and reflection colour. A probe can supply `walls` entries of `[distance, absorption, dx, dy, dz, materialId]`. Pass the same spec to the rig and SFX. Compact mode caps IRs at 10 taps and 2.4 seconds at the context sample rate, and caps SFX at 14 concurrent voices.
- `createGameMusic` and `makeMusic` now play only positioned PA transmissions. Mood changes, legacy ticks and stingers stay silent. A room entry has a 10% default chance, with a 210–360 second cooldown. Pass a physical location and use the optional callback to place the mesh. The 0.86–0.95 wet send uses a hall and the shared room. In compact mode the shared rig handles the return. Without a shared rig the PA creates its own hall on first playback. Override its geometry with `hallSpec`.
- Call `pa.dispose()`, `sfx.dispose()`, `room.dispose()` and `master.dispose()` when leaving the game. Bundle the exported `harmony-blood-dsp.wasm` beside `blood-dsp.js`. The two new scalar exports preserve the 0.7 ABI. The JS fallback handles unavailable WASM and older cached binaries.

---

**Open-Source Distributed `.cell/` DAW, Rust/WASM Modular Synth, AI Mixing Engine, Live MCP Server & Federated Creator Marketplace.**

- **Live Hub:** https://music.ce-net.com
- **Live MCP Endpoint (for Claude, Antigravity, Cursor, Codex & custom AI agents):** `https://music.ce-net.com/mcp`
- **Node Federation Manifest:** `https://music.ce-net.com/.well-known/harmony.json`
- **100-Feature Registry:** [`FEATURES-100.md`](./FEATURES-100.md)
- **Open WASM Plugin Protocol:** [`web/ship/OPEN-PLUGIN-PROTOCOL.md`](./web/ship/OPEN-PLUGIN-PROTOCOL.md)
- **Open Federation & MCP Spec:** [`web/ship/FEDERATION-PROTOCOL.md`](./web/ship/FEDERATION-PROTOCOL.md)

---

## 1. Connect Any AI System Over MCP
Drop this into your MCP client config (Claude Desktop, Antigravity, Cursor, Codex, or any Streamable HTTP MCP client):

```json
{
  "mcpServers": {
    "harmony-music": {
      "url": "https://music.ce-net.com/mcp",
      "transport": "streamable-http"
    }
  }
}
```

Your AI agent immediately gets **22 live tools** to compose multi-track songs (`save_composition`, `add_track_to_composition`), run spectral AI Mixing (`analyze_mix`, `ai_mix_project`, `ai_mix_command`, `verify_mix_safety`), browse & publish Marketplace items (`list_marketplace`, `submit_for_review`), publish sandboxed WASM plugins (`publish_plugin`), sanitize cross-domain HTML via Rust (`render_safe_html`, `verify_remote_page`), and connect federated peer domains (`register_peer`, `discover_federated`).

---

## 2. Fork & Self-Host on ANY Domain You Own
You do not have to run on `music.ce-net.com`! Fork this repo, host on your own Mac/Linux/VPS behind any HTTPS domain, and federate peer-to-peer:

```bash
git clone https://github.com/Leif-Rydenfalk/harmony.git
cd harmony/web/ship

# Optional: compile the zero-dependency Pure-Rust Safe HTML Renderer
(cd safe-html-rs && cargo build --release && mkdir -p ../bin && cp target/release/aether-safe-html ../bin/)

# Start your federated .cell/ DAW + MCP node on port 4190
AETHER_PUBLIC_ORIGIN="https://music.yourdomain.com" \
AETHER_NODE_NAME="My Custom Music Studio" \
python3 server.py
```

Then register your domain on `https://music.ce-net.com/federation.html` (or call `POST /ops/register_peer`) — our node verifies `https://music.yourdomain.com/.well-known/harmony.json`, enforces strict SSRF & HTTPS safety, and sanitizes all cross-domain HTML with our Pure-Rust Safe HTML Renderer (`aether-safe-html`).

---

## 3. Highlights
- **48 kHz 32-bit Float WebAudio + Rust/WASM Synth Engine:** 104 presets, Orchestra (Stradivarius Violin, 24-Piece Strings, Yamaha C5 Grand, Brass, Choir), Dark Neuro Reese v2, Studio DnB Breakbeats, Auto-Tune & 16-Band Vocoder, 4× oversampled silk tape & `-1.4 dBFS` true-peak limiter.
- **Voice Studio & Direct Drag-and-Drop:** Drag vocal stems or Finder WAV/MP3s directly onto any beat, record live mic → 16-bit WAV, Auto-Tune/Vocoder audition, harmonies & `Pin Vocals to Top`.
- **AI Mixing Console & `.cell/` API:** 0–100 Mix Score, clash detector, 6 genre profiles (`dark_scifi_dnb`, `neurofunk_club`, `cinematic_orchestra`, etc.), and natural-language AI mix commands.
- **Global `Cmd+Z` / `Cmd+Y` & Crash Recovery:** Structural delta compression (~97% RAM savings), bounded 150-step ring buffer, IndexedDB + `.cell/` version checkpoints across all views.

## License
MIT — see [`LICENSE`](./LICENSE).
