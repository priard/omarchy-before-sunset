// Pure functional core for per-theme bar background syncing ("none", "glassy", "opaque").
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

function decodeBarConfig(barConfig) {
  if (!barConfig || typeof barConfig !== "object") {
    return { known: false, live: "opaque", hasBackgroundKey: false }
  }
  var bg = normalize(barConfig.background)
  var live = bg !== null ? bg : (barConfig.transparent === false ? "opaque" : "none")
  return {
    known: true,
    live: live,
    hasBackgroundKey: barConfig.background !== undefined
  }
}

function encodeBarConfig(barConfig, target, supportsBackground) {
  var next = Object.assign({}, barConfig || ({}))
  var v = normalize(target) || "opaque"
  if (supportsBackground) {
    next.background = v
    delete next.transparent
  } else {
    next.transparent = (v === "none")
  }
  return next
}

function cliArgsForTarget(target, supportsBackground) {
  var v = normalize(target) || "opaque"
  return [supportsBackground ? v : (v === "none" ? "true" : "false")]
}

function clampForCapability(value, capability) {
  var v = normalize(value) || "opaque"
  if (capability === "legacy" && v === "glassy") return "opaque"
  return v
}

function remembered(memory, slug) {
  if (!memory || !slug) return null
  return normalize(memory[slug])
}

function initial() {
  return {
    theme: "",
    themeGen: 0,
    live: "opaque",
    barKnown: false,
    baselineKnown: false,
    capability: "unknown",
    wallpaper: { ready: false, renderable: true, gen: 0 },
    memoryState: "loading",
    memory: ({}),
    write: {
      nextId: 1,
      inFlight: null,
      queued: null,
      settlingTarget: null,
      failedTarget: null
    }
  }
}

function cloneState(old) {
  return {
    theme: old.theme,
    themeGen: old.themeGen,
    live: old.live,
    barKnown: old.barKnown,
    baselineKnown: old.baselineKnown,
    capability: old.capability,
    wallpaper: {
      ready: old.wallpaper.ready,
      renderable: old.wallpaper.renderable,
      gen: old.wallpaper.gen
    },
    memoryState: old.memoryState,
    memory: Object.assign({}, old.memory),
    write: {
      nextId: old.write.nextId,
      inFlight: old.write.inFlight ? Object.assign({}, old.write.inFlight) : null,
      queued: old.write.queued,
      settlingTarget: old.write.settlingTarget ? Object.assign({}, old.write.settlingTarget) : null,
      failedTarget: old.write.failedTarget
    }
  }
}

function canPersist(s) {
  return s.memoryState === "ready" || s.memoryState === "missing"
}

function effectiveTarget(s) {
  if (!s.wallpaper.renderable) return "opaque"
  var mem = remembered(s.memory, s.theme)
  return clampForCapability(mem !== null ? mem : s.live, s.capability)
}

function reconcile(old, memoryChanged) {
  var s = cloneState(old)
  var persist = memoryChanged && canPersist(s)

  if (!s.barKnown || s.theme === "" || !s.wallpaper.ready
      || s.memoryState === "loading" || s.capability === "unknown") {
    return { state: s, writeEffect: null, persistMemory: persist }
  }

  // Capture what the bar was set to before an undecodable wallpaper holds it
  // opaque, only once this theme's own wallpaper probe has answered.
  if (!s.wallpaper.renderable && remembered(s.memory, s.theme) === null) {
    s.memory[s.theme] = s.live
    memoryChanged = true
    persist = canPersist(s)
  }

  var want = effectiveTarget(s)
  s.baselineKnown = true

  if (s.write.inFlight !== null) {
    s.write.queued = want === s.write.inFlight.target ? null : want
    return { state: s, writeEffect: null, persistMemory: persist }
  }

  if (want === s.live) {
    s.write.queued = null
    return { state: s, writeEffect: null, persistMemory: persist }
  }

  if (s.write.failedTarget === want) {
    return { state: s, writeEffect: null, persistMemory: persist }
  }

  var id = s.write.nextId++
  s.write.inFlight = { id: id, target: want, prevLive: s.live }
  s.write.queued = null
  s.write.settlingTarget = null
  s.write.failedTarget = null
  return {
    state: s,
    writeEffect: { id: id, target: want },
    persistMemory: persist
  }
}

function applyDecodedLive(s, payload) {
  var decoded = payload && payload.barConfig !== undefined
    ? decodeBarConfig(payload.barConfig)
    : decodeBarConfig(payload && payload.barKnown ? {
        background: payload.hasBackgroundKey ? payload.live : undefined,
        transparent: payload.hasBackgroundKey ? undefined : (payload.live === "none")
      } : null)

  s.live = decoded.live
  s.barKnown = decoded.known
  if (decoded.hasBackgroundKey) s.capability = "modern"
  return decoded
}

function transition(old, event, payload) {
  var s = cloneState(old)

  if (event === "theme") {
    var nextTheme = payload ? String(payload) : ""
    if (nextTheme !== s.theme) {
      s.theme = nextTheme
      s.themeGen++
      s.wallpaper = { ready: false, renderable: true, gen: s.themeGen }
      s.write.failedTarget = null
    }
    return reconcile(s, false)
  }

  if (event === "wallpaper") {
    var hasObj = payload && typeof payload === "object"
    var gen = hasObj && payload.gen !== undefined ? payload.gen : s.themeGen
    if (gen !== s.themeGen) {
      return { state: s, writeEffect: null, persistMemory: false }
    }
    var renderable = hasObj ? payload.renderable === true : payload === true
    s.wallpaper = { ready: true, renderable: renderable, gen: s.themeGen }
    s.write.failedTarget = null
    return reconcile(s, false)
  }

  if (event === "capability") {
    if (payload === "modern" || payload === "legacy") s.capability = payload
    return reconcile(s, false)
  }

  if (event === "memory") {
    var status = payload && typeof payload === "object" && payload.status ? payload.status : "ready"
    var rawData = payload && typeof payload === "object" && payload.data !== undefined ? payload.data : payload
    if (status === "ready") {
      s.memory = normalizeMemory(rawData)
      s.memoryState = "ready"
      s.write.failedTarget = null
      return reconcile(s, false)
    }
    if (status === "missing") {
      s.memory = ({})
      s.memoryState = "missing"
      s.write.failedTarget = null
      return reconcile(s, false)
    }
    s.memoryState = "failed"
    return { state: s, writeEffect: null, persistMemory: false }
  }

  if (event === "userSlot") {
    var slug = payload && payload.slug ? String(payload.slug) : ""
    var val = normalize(payload ? payload.value : null)
    if (slug === "" || val === null) {
      return { state: s, writeEffect: null, persistMemory: false }
    }
    var changed = remembered(s.memory, slug) !== val
    if (changed) s.memory[slug] = val
    s.write.failedTarget = null
    s.write.settlingTarget = null
    if (slug === s.theme) {
      return reconcile(s, changed)
    }
    return { state: s, writeEffect: null, persistMemory: changed && canPersist(s) }
  }

  if (event === "live") {
    var prevLive = s.live
    var decoded = applyDecodedLive(s, payload)

    if (!decoded.known) {
      s.baselineKnown = false
      return { state: s, writeEffect: null, persistMemory: false }
    }

    if (s.write.inFlight !== null) {
      return { state: s, writeEffect: null, persistMemory: false }
    }

    if (s.write.settlingTarget !== null) {
      var expected = s.write.settlingTarget.target
      s.write.settlingTarget = null
      if (s.live === expected) {
        return reconcile(s, false)
      }
      // Different value arrived after our write settled: fall through to record if idle/renderable.
    }

    if (!s.baselineKnown) {
      s.baselineKnown = true
      return reconcile(s, false)
    }

    if (s.live !== prevLive && s.theme !== "" && s.wallpaper.ready && s.wallpaper.renderable) {
      if (remembered(s.memory, s.theme) !== s.live) {
        s.memory[s.theme] = s.live
        s.write.failedTarget = null
        return { state: s, writeEffect: null, persistMemory: canPersist(s) }
      }
    }

    return reconcile(s, false)
  }

  if (event === "writeFinished") {
    var p = payload || ({})
    if (!s.write.inFlight || s.write.inFlight.id !== p.id) {
      return { state: s, writeEffect: null, persistMemory: false }
    }

    var finished = s.write.inFlight
    s.write.inFlight = null
    applyDecodedLive(s, p)

    if (!p.ok) {
      var hadQueued = s.write.queued !== null
      s.write.queued = null
      s.write.failedTarget = finished.target
      if (hadQueued) {
        s.write.settlingTarget = null
        return reconcile(s, false)
      }
      s.write.settlingTarget = s.live !== finished.prevLive
        ? { target: finished.prevLive, kind: "rollback" }
        : null
      return { state: s, writeEffect: null, persistMemory: false }
    }

    if (s.write.queued !== null) {
      s.write.queued = null
      s.write.settlingTarget = null
      return reconcile(s, false)
    }

    if (s.live !== finished.target) {
      s.write.settlingTarget = { target: finished.target, kind: "apply" }
      return { state: s, writeEffect: null, persistMemory: false }
    }

    s.write.settlingTarget = null
    return reconcile(s, false)
  }

  if (event === "writeSettled") {
    s.write.settlingTarget = null
    return reconcile(s, false)
  }

  if (event === "sync") {
    return reconcile(s, false)
  }

  return { state: s, writeEffect: null, persistMemory: false }
}
