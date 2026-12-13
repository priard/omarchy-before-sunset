// Pure state machine for per-theme bar background syncing ("none", "glassy", "opaque").
// Legacy boolean preferences (true -> "none", false -> "opaque") are accepted on read.

function normalize(value) {
  if (value === true || value === "none") return "none"
  if (value === false || value === "opaque") return "opaque"
  if (value === "glassy") return "glassy"
  return null
}

function normalizeMemory(raw) {
  var out = ({})
  if (!raw || typeof raw !== "object") return out
  for (var key in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    var v = normalize(raw[key])
    if (v !== null) out[key] = v
  }
  return out
}

function clampForShell(value, supportsBackground) {
  var v = normalize(value) || "opaque"
  if (!supportsBackground && v === "glassy") return "opaque"
  return v
}

function remembered(memory, slug) {
  if (!memory || !slug) return null
  return normalize(memory[slug])
}

function initial() {
  return {
    theme: "",
    live: "opaque",
    barKnown: false,
    baselineKnown: false,
    supportsBackground: false,
    wallpaperRenderable: true,
    pendingTarget: null,
    memory: ({})
  }
}

function cloneState(old) {
  return {
    theme: old.theme,
    live: old.live,
    barKnown: old.barKnown,
    baselineKnown: old.baselineKnown,
    supportsBackground: old.supportsBackground,
    wallpaperRenderable: old.wallpaperRenderable,
    pendingTarget: old.pendingTarget,
    memory: Object.assign({}, old.memory)
  }
}

function effectiveTarget(s) {
  if (!s.wallpaperRenderable) return "opaque"
  var mem = remembered(s.memory, s.theme)
  return clampForShell(mem !== null ? mem : s.live, s.supportsBackground)
}

function sync(old) {
  var s = cloneState(old)
  if (!s.barKnown || s.theme === "") {
    return { state: s, writeTarget: null, memoryChanged: false }
  }

  var memoryChanged = false
  if (!s.wallpaperRenderable && remembered(s.memory, s.theme) === null) {
    s.memory[s.theme] = s.live
    memoryChanged = true
  }

  var want = effectiveTarget(s)
  s.baselineKnown = true

  // Write if the live bar differs, or to supersede a stale in-flight write
  // whose target no longer matches what we want now.
  if (want !== s.live || (s.pendingTarget !== null && s.pendingTarget !== want)) {
    s.pendingTarget = want
    return { state: s, writeTarget: want, memoryChanged: memoryChanged }
  }

  return { state: s, writeTarget: null, memoryChanged: memoryChanged }
}

function transition(old, event, payload) {
  var s = cloneState(old)

  if (event === "theme") {
    s.theme = payload ? String(payload) : ""
    return sync(s)
  }

  if (event === "wallpaper") {
    s.wallpaperRenderable = payload === true
    return sync(s)
  }

  if (event === "memory") {
    s.memory = normalizeMemory(payload)
    return sync(s)
  }

  if (event === "userSlot") {
    var slug = payload && payload.slug ? String(payload.slug) : ""
    var val = normalize(payload ? payload.value : null)
    if (slug === "" || val === null) {
      return { state: s, writeTarget: null, memoryChanged: false }
    }
    var changed = remembered(s.memory, slug) !== val
    if (changed) s.memory[slug] = val
    if (slug === s.theme) {
      var res = sync(s)
      return {
        state: res.state,
        writeTarget: res.writeTarget,
        memoryChanged: changed || res.memoryChanged
      }
    }
    return { state: s, writeTarget: null, memoryChanged: changed }
  }

  if (event === "live") {
    var p = payload || ({})
    var newLive = normalize(p.live) || "opaque"
    var newKnown = p.barKnown === true
    var newSupports = p.supportsBackground === true
    var applyRunning = p.applyRunning === true

    s.live = newLive
    s.barKnown = newKnown
    s.supportsBackground = newSupports

    if (!newKnown) {
      s.baselineKnown = false
      s.pendingTarget = null
      return { state: s, writeTarget: null, memoryChanged: false }
    }

    if (s.pendingTarget !== null) {
      if (newLive === s.pendingTarget) {
        s.pendingTarget = null
        return sync(s)
      }
      if (applyRunning) {
        return { state: s, writeTarget: null, memoryChanged: false }
      }
      s.pendingTarget = null
      return sync(s)
    }

    if (!s.baselineKnown) {
      s.baselineKnown = true
      return sync(s)
    }

    if (newLive !== old.live && s.theme !== "" && s.wallpaperRenderable) {
      var prev = remembered(s.memory, s.theme)
      if (prev !== newLive) {
        s.memory[s.theme] = newLive
        return { state: s, writeTarget: null, memoryChanged: true }
      }
    }

    return sync(s)
  }

  if (event === "applyFailed") {
    s.pendingTarget = null
    return { state: s, writeTarget: null, memoryChanged: false }
  }

  if (event === "sync") {
    return sync(s)
  }

  return { state: s, writeTarget: null, memoryChanged: false }
}
