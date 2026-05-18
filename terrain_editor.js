/**
 * =====================================================================
 *  TERRAIN EDITOR MOD for GenTown (r74n.com/gentown)
 *  Load this file via the GenTown mod URL loader.
 *
 *  FEATURES:
 *   - Floating panel to paint land/water tiles
 *   - Biome brush (forest, desert, tundra, plains, jungle, mountains)
 *   - Elevation brush (raise / lower terrain)
 *   - Brush size control
 *   - Eyedropper to sample existing tiles
 *   - Fill bucket (flood-fill a region)
 *   - Undo/redo (up to 32 steps)
 *
 *  COMPATIBILITY NOTE:
 *   GenTown's internal API is not fully public. This mod discovers
 *   the world/map object at runtime by inspecting window globals.
 *   If something doesn't work, open your browser console and run:
 *     Object.keys(window).filter(k => k.includes('world') || k.includes('map') || k.includes('tile'))
 *   …then update WORLD_KEY / TILE_KEY below to match.
 * =====================================================================
 */

(function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /*  CONFIG — tweak these if your game version names things differently  */
  /* ------------------------------------------------------------------ */

  // Common global names GenTown uses. The mod tries each until one works.
  const WORLD_CANDIDATES = ["world", "gameWorld", "sim", "game", "state"];
  const MAP_CANDIDATES   = ["map", "tiles", "grid", "terrain", "worldMap"];

  // Tile type IDs — check via console: world.map[0][0] or similar
  const TILE = {
    WATER:     "water",
    LAND:      "land",
    SAND:      "sand",
    MOUNTAIN:  "mountain",
    SNOW:      "snow",
    FOREST:    "forest",
  };

  // Biome IDs — check via console: world.tiles[n].biome
  const BIOME = {
    PLAINS:    "plains",
    FOREST:    "forest",
    DESERT:    "desert",
    TUNDRA:    "tundra",
    JUNGLE:    "jungle",
    MOUNTAIN:  "mountain",
    OCEAN:     "ocean",
  };

  /* ------------------------------------------------------------------ */
  /*  RUNTIME DISCOVERY                                                   */
  /* ------------------------------------------------------------------ */

  function findGlobal(candidates) {
    for (const k of candidates) {
      if (window[k] && typeof window[k] === "object") return window[k];
    }
    return null;
  }

  /** Try to resolve a nested property via dot-path, e.g. "world.terrain.tiles" */
  function deepGet(obj, path) {
    return path.split(".").reduce((acc, k) => acc && acc[k], obj);
  }

  /**
   * Returns { world, getTile, setTile, getWidth, getHeight }
   * Adapt this block if the auto-detection fails.
   */
  function resolveAPI() {
    const w = findGlobal(WORLD_CANDIDATES);
    if (!w) {
      console.warn("[TerrainEditor] Could not find world global. Edit WORLD_CANDIDATES.");
      return null;
    }

    // Try to find a 2-D tile array or flat tile list
    let tileArray = null;
    let width = 0, height = 0;

    for (const k of MAP_CANDIDATES) {
      const candidate = w[k];
      if (Array.isArray(candidate) && candidate.length > 0) {
        tileArray = candidate;
        // 2-D array?
        if (Array.isArray(candidate[0])) {
          height = candidate.length;
          width  = candidate[0].length;
        } else {
          // Flat array — try to read width/height from world object
          width  = w.width  || w.cols  || w.mapWidth  || Math.sqrt(candidate.length) | 0;
          height = w.height || w.rows  || w.mapHeight || width;
        }
        break;
      }
    }

    if (!tileArray) {
      console.warn("[TerrainEditor] Could not find tile array. Edit MAP_CANDIDATES.");
    }

    const is2D = tileArray && Array.isArray(tileArray[0]);

    function getTile(x, y) {
      if (!tileArray) return null;
      return is2D ? tileArray[y]?.[x] : tileArray[y * width + x];
    }

    function setTile(x, y, props) {
      if (!tileArray) return;
      const tile = getTile(x, y);
      if (!tile) return;
      Object.assign(tile, props);

      // Try to trigger the game's own redraw / dirty-flag hooks
      if (typeof w.renderTile === "function") w.renderTile(x, y);
      if (typeof w.redraw     === "function") w.redraw();
      if (typeof w.render     === "function") w.render();
      if (typeof w.dirty !== "undefined")     w.dirty = true;

      // Try the global render pipeline
      ["render","redraw","draw","update"].forEach(fn => {
        if (typeof window[fn] === "function") {
          try { window[fn](); } catch (_) {}
        }
      });
    }

    function getWidth()  { return width; }
    function getHeight() { return height; }

    return { world: w, getTile, setTile, getWidth, getHeight };
  }

  /* ------------------------------------------------------------------ */
  /*  UNDO / REDO STACK                                                   */
  /* ------------------------------------------------------------------ */

  const MAX_HISTORY = 32;
  const history = [];
  let historyIndex = -1;

  function pushHistory(api, changes) {
    // changes = [{ x, y, before, after }]
    history.splice(historyIndex + 1); // clear redo branch
    history.push(changes);
    if (history.length > MAX_HISTORY) history.shift();
    historyIndex = history.length - 1;
    updateUndoButtons();
  }

  function undo(api) {
    if (historyIndex < 0) return;
    const changes = history[historyIndex--];
    changes.forEach(c => api.setTile(c.x, c.y, c.before));
    updateUndoButtons();
  }

  function redo(api) {
    if (historyIndex >= history.length - 1) return;
    const changes = history[++historyIndex];
    changes.forEach(c => api.setTile(c.x, c.y, c.after));
    updateUndoButtons();
  }

  function updateUndoButtons() {
    const u = document.getElementById("te-btn-undo");
    const r = document.getElementById("te-btn-redo");
    if (u) u.disabled = historyIndex < 0;
    if (r) r.disabled = historyIndex >= history.length - 1;
  }

  /* ------------------------------------------------------------------ */
  /*  PAINTING HELPERS                                                    */
  /* ------------------------------------------------------------------ */

  function buildProps(tool, tileType, biome) {
    // Returns the property patch to apply to a tile.
    // Adjust property names to match the actual tile schema.
    const props = {};
    if (tool === "land" || tool === "water") {
      props.type   = tool === "land" ? TILE.LAND : TILE.WATER;
      props.land   = tool === "land";
      props.water  = tool === "water";
    } else if (tool === "tile") {
      props.type = tileType;
      if (tileType === TILE.WATER) { props.land = false; props.water = true; }
      else                         { props.land = true;  props.water = false; }
    } else if (tool === "biome") {
      props.biome = biome;
    } else if (tool === "raise") {
      return null; // handled separately
    } else if (tool === "lower") {
      return null;
    }
    return props;
  }

  function paintAt(api, x, y, brushSize, tool, tileType, biome, collectChanges) {
    const r = Math.floor(brushSize / 2);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + r) continue; // roughly circular
        const tx = x + dx, ty = y + dy;
        if (tx < 0 || ty < 0 || tx >= api.getWidth() || ty >= api.getHeight()) continue;
        const tile = api.getTile(tx, ty);
        if (!tile) continue;

        let after;
        if (tool === "raise" || tool === "lower") {
          const delta = tool === "raise" ? 1 : -1;
          const currentElev = tile.elevation ?? tile.height ?? tile.elev ?? 0;
          after = { ...tile, elevation: currentElev + delta, height: currentElev + delta, elev: currentElev + delta };
        } else {
          const props = buildProps(tool, tileType, biome);
          if (!props) continue;
          after = { ...tile, ...props };
        }

        collectChanges.push({ x: tx, y: ty, before: { ...tile }, after });
        api.setTile(tx, ty, after);
      }
    }
  }

  function floodFill(api, startX, startY, tool, tileType, biome) {
    const targetType = api.getTile(startX, startY)?.type;
    if (!targetType) return;
    const props = buildProps(tool, tileType, biome);
    if (!props) return;
    const afterType = props.type ?? targetType;
    if (afterType === targetType) return; // nothing to do

    const visited = new Set();
    const queue   = [[startX, startY]];
    const changes = [];

    while (queue.length) {
      const [cx, cy] = queue.shift();
      const key = `${cx},${cy}`;
      if (visited.has(key)) continue;
      visited.add(key);

      const tile = api.getTile(cx, cy);
      if (!tile || tile.type !== targetType) continue;

      changes.push({ x: cx, y: cy, before: { ...tile }, after: { ...tile, ...props } });
      api.setTile(cx, cy, { ...tile, ...props });

      [[1,0],[-1,0],[0,1],[0,-1]].forEach(([ddx, ddy]) => {
        const nx = cx + ddx, ny = cy + ddy;
        if (nx >= 0 && ny >= 0 && nx < api.getWidth() && ny < api.getHeight()) {
          queue.push([nx, ny]);
        }
      });
    }

    pushHistory(api, changes);
  }

  /* ------------------------------------------------------------------ */
  /*  CONVERT SCREEN → TILE COORDS                                        */
  /* ------------------------------------------------------------------ */

  function screenToTile(api, screenX, screenY) {
    // GenTown renders on a canvas. We try several common ways to get the canvas
    // and its tile size. Adjust if needed.
    const canvas = document.querySelector("canvas");
    if (!canvas) return null;

    const w = api.world;
    const tileW = w.tileWidth  || w.tileSize  || w.cellSize  || w.cellW || 16;
    const tileH = w.tileHeight || w.tileSize  || w.cellSize  || w.cellH || tileW;
    const offsetX = w.offsetX  || w.cameraX   || w.scrollX   || 0;
    const offsetY = w.offsetY  || w.cameraY   || w.scrollY   || 0;
    const zoom    = w.zoom     || w.scale     || 1;

    const rect = canvas.getBoundingClientRect();
    const cx = (screenX - rect.left)  / zoom;
    const cy = (screenY - rect.top)   / zoom;

    const tx = Math.floor((cx + offsetX) / tileW);
    const ty = Math.floor((cy + offsetY) / tileH);
    return { x: tx, y: ty };
  }

  /* ------------------------------------------------------------------ */
  /*  UI                                                                  */
  /* ------------------------------------------------------------------ */

  const PANEL_ID = "te-panel";

  const TILE_DEFS = [
    { id: TILE.LAND,     label: "🟫 Land",     color: "#8B6914" },
    { id: TILE.WATER,    label: "🔵 Water",    color: "#1A6BAD" },
    { id: TILE.SAND,     label: "🟡 Sand",     color: "#C8A83E" },
    { id: TILE.FOREST,   label: "🌲 Forest",   color: "#2D6A37" },
    { id: TILE.MOUNTAIN, label: "⛰  Mountain", color: "#7A7A7A" },
    { id: TILE.SNOW,     label: "❄ Snow",     color: "#D4EAF7" },
  ];

  const BIOME_DEFS = [
    { id: BIOME.PLAINS,   label: "Plains",   color: "#A8D878" },
    { id: BIOME.FOREST,   label: "Forest",   color: "#2D6A37" },
    { id: BIOME.DESERT,   label: "Desert",   color: "#E8C870" },
    { id: BIOME.TUNDRA,   label: "Tundra",   color: "#9EC8D8" },
    { id: BIOME.JUNGLE,   label: "Jungle",   color: "#1A8040" },
    { id: BIOME.MOUNTAIN, label: "Mountain", color: "#7A7A7A" },
    { id: BIOME.OCEAN,    label: "Ocean",    color: "#1A4080" },
  ];

  function buildPanel(api) {
    if (document.getElementById(PANEL_ID)) return;

    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <style>
        #te-panel {
          position: fixed; top: 60px; right: 16px; z-index: 99999;
          width: 220px;
          background: #1a1c1f;
          border: 1px solid #3a3d42;
          border-radius: 10px;
          font-family: 'Segoe UI', system-ui, sans-serif;
          font-size: 12px;
          color: #d4d8de;
          box-shadow: 0 8px 32px #0008;
          user-select: none;
          overflow: hidden;
        }
        #te-header {
          background: #23262b;
          padding: 8px 12px;
          font-weight: 700;
          font-size: 13px;
          cursor: move;
          display: flex; align-items: center; justify-content: space-between;
          border-bottom: 1px solid #3a3d42;
        }
        #te-header span { color: #6ec6f5; }
        #te-body { padding: 10px; }
        .te-section { margin-bottom: 10px; }
        .te-label { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: #888; margin-bottom: 4px; }
        .te-row { display: flex; flex-wrap: wrap; gap: 4px; }
        .te-btn {
          flex: 1 1 auto;
          padding: 5px 6px;
          border: 1px solid #3a3d42;
          border-radius: 6px;
          background: #2b2e33;
          color: #d4d8de;
          cursor: pointer;
          font-size: 11px;
          text-align: center;
          transition: background .12s, border-color .12s;
        }
        .te-btn:hover  { background: #35383e; border-color: #6ec6f5; }
        .te-btn.active { background: #1a4060; border-color: #6ec6f5; color: #fff; }
        .te-btn:disabled { opacity: .35; cursor: not-allowed; }
        .te-swatch {
          width: 16px; height: 16px;
          border-radius: 3px;
          display: inline-block;
          vertical-align: middle;
          margin-right: 4px;
          border: 1px solid #3a3d4255;
        }
        #te-brush-size {
          width: 100%; accent-color: #6ec6f5;
        }
        #te-status {
          font-size: 10px; color: #888;
          padding: 4px 0 0;
          min-height: 14px;
        }
        #te-toggle-btn {
          background: none; border: none; color: #aaa; cursor: pointer; font-size: 14px; padding: 0;
        }
      </style>

      <div id="te-header">
        <span>🗺 Terrain Editor</span>
        <button id="te-toggle-btn" title="Collapse">−</button>
      </div>
      <div id="te-body">

        <div class="te-section">
          <div class="te-label">Tool</div>
          <div class="te-row">
            <button class="te-btn active" data-tool="tile"    id="te-tool-tile">Tile</button>
            <button class="te-btn"        data-tool="biome"   id="te-tool-biome">Biome</button>
            <button class="te-btn"        data-tool="raise"   id="te-tool-raise">▲ Raise</button>
            <button class="te-btn"        data-tool="lower"   id="te-tool-lower">▼ Lower</button>
            <button class="te-btn"        data-tool="fill"    id="te-tool-fill">Fill</button>
            <button class="te-btn"        data-tool="pick"    id="te-tool-pick">Pick</button>
          </div>
        </div>

        <div class="te-section" id="te-tile-section">
          <div class="te-label">Tile Type</div>
          <div class="te-row" id="te-tile-row"></div>
        </div>

        <div class="te-section" id="te-biome-section" style="display:none">
          <div class="te-label">Biome</div>
          <div class="te-row" id="te-biome-row"></div>
        </div>

        <div class="te-section">
          <div class="te-label">Brush Size: <span id="te-brush-label">3</span></div>
          <input type="range" id="te-brush-size" min="1" max="15" value="3">
        </div>

        <div class="te-section">
          <div class="te-row">
            <button class="te-btn" id="te-btn-undo" disabled>↩ Undo</button>
            <button class="te-btn" id="te-btn-redo" disabled>↪ Redo</button>
          </div>
        </div>

        <div id="te-status">Click on the world map to paint.</div>
      </div>
    `;
    document.body.appendChild(panel);

    // Populate tile buttons
    const tileRow = panel.querySelector("#te-tile-row");
    let activeTile = TILE_DEFS[0].id;
    TILE_DEFS.forEach(def => {
      const btn = document.createElement("button");
      btn.className = "te-btn" + (def.id === activeTile ? " active" : "");
      btn.dataset.tile = def.id;
      btn.innerHTML = `<span class="te-swatch" style="background:${def.color}"></span>${def.label.replace(/^[^\s]+ /, "")}`;
      btn.title = def.label;
      btn.addEventListener("click", () => {
        tileRow.querySelectorAll(".te-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        activeTile = def.id;
      });
      tileRow.appendChild(btn);
    });

    // Populate biome buttons
    const biomeRow = panel.querySelector("#te-biome-row");
    let activeBiome = BIOME_DEFS[0].id;
    BIOME_DEFS.forEach(def => {
      const btn = document.createElement("button");
      btn.className = "te-btn" + (def.id === activeBiome ? " active" : "");
      btn.dataset.biome = def.id;
      btn.innerHTML = `<span class="te-swatch" style="background:${def.color}"></span>${def.label}`;
      btn.title = def.label;
      btn.addEventListener("click", () => {
        biomeRow.querySelectorAll(".te-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        activeBiome = def.id;
      });
      biomeRow.appendChild(btn);
    });

    // Tool selection
    let activeTool = "tile";
    const toolBtns = panel.querySelectorAll("[data-tool]");
    toolBtns.forEach(btn => {
      btn.addEventListener("click", () => {
        toolBtns.forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        activeTool = btn.dataset.tool;
        panel.querySelector("#te-tile-section").style.display  = activeTool === "tile"  ? "" : "none";
        panel.querySelector("#te-biome-section").style.display = activeTool === "biome" ? "" : "none";
      });
    });

    // Brush size
    const brushSlider = panel.querySelector("#te-brush-size");
    const brushLabel  = panel.querySelector("#te-brush-label");
    brushSlider.addEventListener("input", () => { brushLabel.textContent = brushSlider.value; });

    // Undo / Redo
    panel.querySelector("#te-btn-undo").addEventListener("click", () => undo(api));
    panel.querySelector("#te-btn-redo").addEventListener("click", () => redo(api));

    // Status bar
    const status = panel.querySelector("#te-status");
    function setStatus(msg) { status.textContent = msg; }

    // Collapse toggle
    const body   = panel.querySelector("#te-body");
    const toggle = panel.querySelector("#te-toggle-btn");
    toggle.addEventListener("click", () => {
      const collapsed = body.style.display === "none";
      body.style.display = collapsed ? "" : "none";
      toggle.textContent  = collapsed ? "−" : "+";
    });

    // Drag to move
    makeDraggable(panel, panel.querySelector("#te-header"));

    // ----------------------------------------------------------------
    //  Canvas interaction
    // ----------------------------------------------------------------
    const canvas = document.querySelector("canvas");
    if (!canvas) {
      setStatus("⚠ No canvas found — open browser console for debug info.");
      return;
    }

    let painting = false;
    let pendingChanges = [];

    canvas.addEventListener("mousedown", e => {
      if (e.button !== 0) return;
      painting = true;
      pendingChanges = [];
      handlePaint(e);
    });

    canvas.addEventListener("mousemove", e => {
      if (!painting) return;
      handlePaint(e);
    });

    window.addEventListener("mouseup", () => {
      if (!painting) return;
      painting = false;
      if (pendingChanges.length) pushHistory(api, pendingChanges);
      pendingChanges = [];
    });

    function handlePaint(e) {
      const coords = screenToTile(api, e.clientX, e.clientY);
      if (!coords) return;
      const { x, y } = coords;
      if (x < 0 || y < 0 || x >= api.getWidth() || y >= api.getHeight()) return;

      setStatus(`Tile (${x}, ${y})`);

      const tool   = activeTool;
      const brush  = parseInt(brushSlider.value, 10);

      if (tool === "pick") {
        const tile = api.getTile(x, y);
        if (!tile) return;
        // Activate tile tool and select matching type
        panel.querySelector("#te-tool-tile").click();
        const match = tileRow.querySelector(`[data-tile="${tile.type}"]`);
        if (match) match.click();
        setStatus(`Picked: ${tile.type || "?"} | biome: ${tile.biome || "?"}`);
        return;
      }

      if (tool === "fill") {
        floodFill(api, x, y, "tile", activeTile, activeBiome);
        return;
      }

      paintAt(api, x, y, brush, tool, activeTile, activeBiome, pendingChanges);
    }
  }

  function makeDraggable(el, handle) {
    let ox = 0, oy = 0, mx = 0, my = 0;
    handle.addEventListener("mousedown", e => {
      e.preventDefault();
      ox = el.offsetLeft; oy = el.offsetTop;
      mx = e.clientX;     my = e.clientY;
      const move = ev => {
        el.style.left  = (ox + ev.clientX - mx) + "px";
        el.style.top   = (oy + ev.clientY - my) + "px";
        el.style.right = "auto";
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup",   up);
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup",   up);
    });
  }

  /* ------------------------------------------------------------------ */
  /*  INIT                                                                */
  /* ------------------------------------------------------------------ */

  function init() {
    const api = resolveAPI();
    if (!api) {
      // Retry after the game has had more time to load
      setTimeout(init, 2000);
      return;
    }

    const w = api.world;
    console.log(
      `[TerrainEditor] Initialized!\n` +
      `  World object: window.${Object.keys(window).find(k => window[k] === w) || "?"}\n` +
      `  Map size: ${api.getWidth()} × ${api.getHeight()}\n` +
      `  Sample tile[0,0]:`, api.getTile(0, 0)
    );

    buildPanel(api);
  }

  // Wait for the DOM and likely for GenTown to finish its own init
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(init, 1500));
  } else {
    setTimeout(init, 1500);
  }

})();
