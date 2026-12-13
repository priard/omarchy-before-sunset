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
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (var key in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    var v = normalize(raw[key])
    if (v !== null) out[key] = v
  }
  return out
}

function decodeBarConfig(barConfig, capability) {
  if (!barConfig || typeof barConfig !== "object") {
    return { known: false, live: "opaque", hasBackgroundKey: false }
  }
  var bg = normalize(barConfig.background)
  var hasTransparent = barConfig.transparent !== undefined
  var live
  if (capability === "legacy" && hasTransparent) {
    live = barConfig.transparent === false ? "opaque" : "none"
  } else if (bg !== null) {
    live = bg
  } else {
    live = barConfig.transparent === false ? "opaque" : "none"
  }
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
    delete next.background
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

function sameMemory(a, b) {
  var ka = Object.keys(a || ({}))
  var kb = Object.keys(b || ({}))
  if (ka.length !== kb.length) return false
  for (var i = 0; i < ka.length; i++) {
    var k = ka[i]
    if (a[k] !== b[k]) return false
  }
  return true
}

function initial() {
  return {
    theme: "",
    themeGen: 0,
    live: "opaque",
    barKnown: false,
    baselineKnown: false,
    capability: "unknown",
    capabilitySource: "none",
    wallpaper: { ready: false, renderable: true, gen: 0, fileId: "", prevFileId: "" },
    memoryState: "loading",
    memory: ({}),
    dirtyMemory: ({}),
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
    capabilitySource: old.capabilitySource,
    wallpaper: {
      ready: old.wallpaper.ready,
      renderable: old.wallpaper.renderable,
      gen: old.wallpaper.gen,
      fileId: old.wallpaper.fileId,
      prevFileId: old.wallpaper.prevFileId
    },
    memoryState: old.memoryState,
    memory: Object.assign({}, old.memory),
    dirtyMemory: Object.assign({}, old.dirtyMemory),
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

function recordPreference(s, slug, val) {
  var changed = remembered(s.memory, slug) !== val
  if (changed) s.memory[slug] = val
  if (changed && !canPersist(s)) s.dirtyMemory[slug] = val
  return changed
}

function effectiveTarget(s) {
  if (!s.wallpaper.renderable) return "opaque"
  var mem = remembered(s.memory, s.theme)
  return clampForCapability(mem !== null ? mem : s.live, s.capability)
}

function result(s, writeEffect, persistMemory, extras) {
  var out = {
    state: s,
    writeEffect: writeEffect || null,
    persistMemory: persistMemory === true,
    verifyAuthoritative: !!(extras && extras.verifyAuthoritative),
    wallpaperAccepted: !!(extras && extras.wallpaperAccepted),
    scheduleWallpaperSettle: !!(extras && extras.scheduleWallpaperSettle)
  }
  return out
}

function reconcile(old, memoryChanged, extras) {
  var s = cloneState(old)
  var persist = memoryChanged && canPersist(s)

  if (!s.barKnown || s.theme === "" || !s.wallpaper.ready
      || s.memoryState === "loading" || s.capability === "unknown") {
    return result(s, null, persist, extras)
  }

  // Capture what the bar was set to before an undecodable wallpaper holds it
  // opaque, only once this theme's own wallpaper observation has settled.
  if (!s.wallpaper.renderable && remembered(s.memory, s.theme) === null) {
    s.memory[s.theme] = s.live
    if (!canPersist(s)) s.dirtyMemory[s.theme] = s.live
    memoryChanged = true
    persist = canPersist(s)
  }

  var want = effectiveTarget(s)
  s.baselineKnown = true

  if (s.write.inFlight !== null) {
    s.write.queued = want === s.write.inFlight.target ? null : want
    return result(s, null, persist, extras)
  }

  if (want === s.live) {
    s.write.queued = null
    return result(s, null, persist, extras)
  }

  if (s.write.failedTarget === want) {
    return result(s, null, persist, extras)
  }

  var id = s.write.nextId++
  s.write.inFlight = { id: id, target: want, prevLive: s.live }
  s.write.queued = null
  s.write.settlingTarget = null
  s.write.failedTarget = null
  return result(s, { id: id, target: want }, persist, extras)
}

function applyDecodedLive(s, payload) {
  var decoded = payload && payload.barConfig !== undefined
    ? decodeBarConfig(payload.barConfig, s.capability)
    : decodeBarConfig(payload && payload.barKnown ? {
        background: payload.hasBackgroundKey ? payload.live : undefined,
        transparent: payload.hasBackgroundKey ? undefined : (payload.live === "none")
      } : null, s.capability)

  s.live = decoded.live
  s.barKnown = decoded.known
  if (decoded.hasBackgroundKey && s.capabilitySource === "none") {
    s.capability = "modern"
    s.capabilitySource = "inferred"
  }
  return decoded
}

function transition(old, event, payload) {
  var s = cloneState(old)

  if (event === "theme") {
    var nextTheme = payload ? String(payload) : ""
    if (nextTheme !== s.theme) {
      var prevFileId = s.wallpaper.fileId
      s.theme = nextTheme
      s.themeGen++
      s.wallpaper = {
        ready: false,
        renderable: true,
        gen: s.themeGen,
        fileId: "",
        prevFileId: prevFileId
      }
      s.write.failedTarget = null
    }
    return reconcile(s, false)
  }

  if (event === "wallpaper") {
    var hasObj = payload && typeof payload === "object"
    var gen = hasObj && payload.gen !== undefined ? payload.gen : s.themeGen
    if (gen !== s.themeGen) {
      return result(s, null, false)
    }
    var fileId = hasObj && payload.fileId !== undefined ? String(payload.fileId) : ""
    var settled = hasObj && payload.settled === true
    if (s.wallpaper.prevFileId !== "" && fileId !== "" && fileId === s.wallpaper.prevFileId && !settled) {
      // Symlink still points to the previous theme's wallpaper; wait for the
      // theme switcher to finish updating current/background before accepting.
      return result(s, null, false, { scheduleWallpaperSettle: true })
    }

    var renderable = hasObj ? payload.renderable === true : payload === true
    var renderableChanged = !s.wallpaper.ready || s.wallpaper.renderable !== renderable
    s.wallpaper = {
      ready: true,
      renderable: renderable,
      gen: s.themeGen,
      fileId: fileId,
      prevFileId: ""
    }
    if (renderableChanged) s.write.failedTarget = null
    return reconcile(s, false, { wallpaperAccepted: true })
  }

  if (event === "capability") {
    if (payload === "modern" || payload === "legacy") {
      var capChanged = s.capability !== payload
      s.capability = payload
      s.capabilitySource = "probed"
      if (capChanged) s.write.failedTarget = null
    }
    return reconcile(s, false)
  }

  if (event === "memory") {
    var status = payload && typeof payload === "object" && payload.status ? payload.status : "ready"
    var rawData = payload && typeof payload === "object" && payload.data !== undefined ? payload.data : payload
    if (status === "ready" || status === "missing") {
      var base = status === "ready" ? normalizeMemory(rawData) : ({})
      var hadDirty = Object.keys(s.dirtyMemory).length > 0
      var merged = Object.assign({}, base, s.dirtyMemory)
      var changedFromPrior = !sameMemory(merged, s.memory)
      s.memory = merged
      s.dirtyMemory = ({})
      s.memoryState = status
      if (changedFromPrior) s.write.failedTarget = null
      return reconcile(s, hadDirty)
    }
    s.memoryState = "failed"
    return result(s, null, false)
  }

  if (event === "userSlot") {
    var slug = payload && payload.slug ? String(payload.slug) : ""
    var val = normalize(payload ? payload.value : null)
    if (slug === "" || val === null) {
      return result(s, null, false)
    }
    var changed = recordPreference(s, slug, val)
    s.write.failedTarget = null
    if (s.write.settlingTarget && s.write.settlingTarget.kind === "apply") {
      s.write.settlingTarget = null
    }
    if (slug === s.theme) {
      return reconcile(s, changed)
    }
    return result(s, null, changed && canPersist(s))
  }

  if (event === "live") {
    var prevLive = s.live
    var decoded = applyDecodedLive(s, payload)

    if (!decoded.known) {
      s.baselineKnown = false
      return result(s, null, false)
    }

    if (s.write.inFlight !== null) {
      return result(s, null, false)
    }

    if (s.write.settlingTarget !== null) {
      var expected = s.write.settlingTarget.target
      var kind = s.write.settlingTarget.kind
      if (s.live === expected) {
        s.write.settlingTarget = null
        return reconcile(s, false)
      }
      if (kind === "rollback" || (kind === "apply" && s.live === s.write.settlingTarget.prevLive)) {
        // Delayed or stale notifications matching pre-settlement state are ignored
        // until expected state or authoritative confirmation arrives.
        return result(s, null, false)
      }
      // For an unconfirmed apply, a new distinct external value clears apply
      // settlement and falls through to record the external choice.
      s.write.settlingTarget = null
    }

    if (!s.baselineKnown) {
      s.baselineKnown = true
      return reconcile(s, false)
    }

    if (s.live !== prevLive && s.theme !== "" && s.wallpaper.ready && s.wallpaper.renderable) {
      var recorded = recordPreference(s, s.theme, s.live)
      s.write.failedTarget = null
      return result(s, null, recorded && canPersist(s))
    }

    return reconcile(s, false)
  }

  if (event === "writeFinished") {
    var p = payload || ({})
    if (!s.write.inFlight || s.write.inFlight.id !== p.id) {
      return result(s, null, false)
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
      if (s.live !== finished.prevLive) {
        s.write.settlingTarget = { target: finished.prevLive, kind: "rollback" }
        return result(s, null, false, { verifyAuthoritative: true })
      }
      s.write.settlingTarget = null
      return result(s, null, false)
    }

    // Command succeeded on disk even if QML's cached snapshot has not caught up.
    var snapshotStale = s.live !== finished.target
    s.live = finished.target

    if (s.write.queued !== null) {
      s.write.queued = null
      s.write.settlingTarget = null
      return reconcile(s, false)
    }

    if (snapshotStale) {
      s.write.settlingTarget = { target: finished.target, prevLive: finished.prevLive, kind: "apply" }
      return result(s, null, false, { verifyAuthoritative: true })
    }

    s.write.settlingTarget = null
    return reconcile(s, false)
  }

  if (event === "writeConfirmed") {
    var cp = payload || ({})
    var prevConfirmedLive = s.live
    var confDecoded = applyDecodedLive(s, cp)
    if (!confDecoded.known) {
      return result(s, null, false)
    }

    var hadRollback = s.write.settlingTarget && s.write.settlingTarget.kind === "rollback"
    var applyExpected = s.write.settlingTarget && s.write.settlingTarget.kind === "apply"
      ? s.write.settlingTarget.target : null
    s.write.settlingTarget = null

    if (hadRollback) {
      // Authoritative read settled after a failed write; do not re-trigger failedTarget.
      return result(s, null, false)
    }

    if (applyExpected !== null && s.live !== applyExpected) {
      // Command exited 0, yet disk disagrees: suppress unbounded retry until inputs change.
      s.write.failedTarget = applyExpected
      return result(s, null, false)
    }

    if (s.write.inFlight === null && s.live !== prevConfirmedLive) {
      return reconcile(s, false)
    }
    return reconcile(s, false)
  }

  if (event === "sync") {
    return reconcile(s, false)
  }

  return result(s, null, false)
}
