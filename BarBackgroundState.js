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

function clampForCapability(value, capability) {
  var v = normalize(value) || "opaque"
  if (capability === "legacy" && v === "glassy") return "opaque"
  return v
}

function decodeBarConfig(barConfig, capability) {
  if (!barConfig || typeof barConfig !== "object") {
    return { known: false, live: "opaque", hasBackgroundKey: false }
  }
  var bg = normalize(barConfig.background)
  var hasTransparent = barConfig.transparent !== undefined
  var rawLive
  if (capability === "legacy" && hasTransparent) {
    rawLive = barConfig.transparent === false ? "opaque" : "none"
  } else if (bg !== null) {
    rawLive = bg
  } else {
    rawLive = barConfig.transparent === false ? "opaque" : "none"
  }
  return {
    known: true,
    live: clampForCapability(rawLive, capability),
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

function addUnique(list, item) {
  if (!item) return list
  if (list.indexOf(item) >= 0) return list
  return list.concat([item])
}

function cloneRawConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  var copy = ({})
  if (raw.background !== undefined) copy.background = raw.background
  if (raw.transparent !== undefined) copy.transparent = raw.transparent
  return copy
}

function parseShellBarConfig(rawText) {
  var trimmed = String(rawText || "").replace(/^\s+|\s+$/g, "")
  if (trimmed === "") return null
  var data
  try {
    data = JSON.parse(trimmed)
  } catch (e) {
    return null
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  if (data.bar !== undefined && (!data.bar || typeof data.bar !== "object" || Array.isArray(data.bar))) {
    return null
  }
  return data.bar ? cloneRawConfig(data.bar) : ({})
}

function initial() {
  return {
    theme: "",
    themeGen: 0,
    live: "opaque",
    qmlLive: "opaque",
    rawBarConfig: null,
    barKnown: false,
    baselineKnown: false,
    capability: "unknown",
    capabilitySource: "none",
    wallpaper: { ready: false, renderable: true, gen: 0, fileId: "" },
    memoryState: "loading",
    memory: ({}),
    dirtyMemory: ({}),
    write: {
      nextId: 1,
      inFlight: null,
      queued: null,
      pendingConfirmId: 0,
      confirmKind: null,
      confirmExpected: null,
      confirmThemeGen: 0,
      confirmDirty: false,
      drain: null,
      failedTarget: null
    }
  }
}

function cloneState(old) {
  return {
    theme: old.theme,
    themeGen: old.themeGen,
    live: old.live,
    qmlLive: old.qmlLive,
    rawBarConfig: cloneRawConfig(old.rawBarConfig),
    barKnown: old.barKnown,
    baselineKnown: old.baselineKnown,
    capability: old.capability,
    capabilitySource: old.capabilitySource,
    wallpaper: {
      ready: old.wallpaper.ready,
      renderable: old.wallpaper.renderable,
      gen: old.wallpaper.gen,
      fileId: old.wallpaper.fileId
    },
    memoryState: old.memoryState,
    memory: Object.assign({}, old.memory),
    dirtyMemory: Object.assign({}, old.dirtyMemory),
    write: {
      nextId: old.write.nextId,
      inFlight: old.write.inFlight
        ? {
            id: old.write.inFlight.id,
            target: old.write.inFlight.target,
            prevLive: old.write.inFlight.prevLive,
            saw: old.write.inFlight.saw.slice()
          }
        : null,
      queued: old.write.queued,
      pendingConfirmId: old.write.pendingConfirmId,
      confirmKind: old.write.confirmKind,
      confirmExpected: old.write.confirmExpected,
      confirmThemeGen: old.write.confirmThemeGen,
      confirmDirty: old.write.confirmDirty,
      drain: old.write.drain
        ? {
            expected: old.write.drain.expected,
            ignore: old.write.drain.ignore.slice(),
            awaitingTransient: old.write.drain.awaitingTransient || null,
            kind: old.write.drain.kind
          }
        : null,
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
  return {
    state: s,
    writeEffect: writeEffect || null,
    persistMemory: persistMemory === true,
    confirmId: extras && extras.confirmId ? extras.confirmId : 0,
    wallpaperAccepted: !!(extras && extras.wallpaperAccepted),
    retryWallpaperProbe: !!(extras && extras.retryWallpaperProbe)
  }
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
  s.write.inFlight = { id: id, target: want, prevLive: s.live, saw: [s.qmlLive] }
  s.write.queued = null
  s.write.pendingConfirmId = 0
  s.write.confirmKind = null
  s.write.confirmExpected = null
  s.write.confirmThemeGen = 0
  s.write.confirmDirty = false
  s.write.drain = null
  s.write.failedTarget = null
  return result(s, { id: id, target: want }, persist, extras)
}

function extractRawConfig(payload) {
  if (payload && payload.barConfig !== undefined) {
    return cloneRawConfig(payload.barConfig)
  }
  if (payload && payload.barKnown) {
    return payload.hasBackgroundKey
      ? { background: payload.live }
      : { transparent: payload.live === "none" }
  }
  return null
}

function maybeInferCapability(s, decoded) {
  if (decoded.hasBackgroundKey && s.capabilitySource === "none") {
    s.capability = "modern"
    s.capabilitySource = "inferred"
  }
}

function armDrain(s, expected, ignoreList, kind, awaitingTransient) {
  var filtered = []
  for (var i = 0; i < ignoreList.length; i++) {
    if (ignoreList[i] && ignoreList[i] !== expected && filtered.indexOf(ignoreList[i]) < 0) {
      filtered.push(ignoreList[i])
    }
  }
  if (s.qmlLive === expected && !awaitingTransient) {
    s.write.drain = null
    return
  }
  s.write.drain = {
    expected: expected,
    ignore: filtered,
    awaitingTransient: awaitingTransient || null,
    kind: kind
  }
}

function transition(old, event, payload) {
  var s = cloneState(old)

  if (event === "theme") {
    var nextTheme = payload ? String(payload) : ""
    if (nextTheme !== s.theme) {
      s.theme = nextTheme
      s.themeGen++
      s.wallpaper = { ready: false, renderable: true, gen: s.themeGen, fileId: "" }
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
    if (hasObj && payload.switching === true) {
      return result(s, null, false, { retryWallpaperProbe: true })
    }
    if (hasObj && payload.theme && String(payload.theme) !== s.theme) {
      return result(s, null, false, { retryWallpaperProbe: true })
    }

    var fileId = hasObj && payload.fileId !== undefined ? String(payload.fileId) : ""
    var renderable = hasObj ? payload.renderable === true : payload === true
    var renderableChanged = !s.wallpaper.ready || s.wallpaper.renderable !== renderable
    s.wallpaper = {
      ready: true,
      renderable: renderable,
      gen: s.themeGen,
      fileId: fileId
    }
    if (renderableChanged) s.write.failedTarget = null
    return reconcile(s, false, { wallpaperAccepted: true })
  }

  if (event === "capability") {
    var capVal = payload && typeof payload === "object" ? payload.value : payload
    var capProbed = !(payload && typeof payload === "object" && payload.probed === false)
    if (capVal === "modern" || capVal === "legacy") {
      if (!capProbed && s.capabilitySource !== "none") {
        return reconcile(s, false)
      }
      var capChanged = s.capability !== capVal
      s.capability = capVal
      s.capabilitySource = capProbed ? "probed" : "inferred"
      if (capChanged) {
        if (s.rawBarConfig !== null) {
          var redecoded = decodeBarConfig(s.rawBarConfig, capVal)
          if (s.write.inFlight === null && s.write.pendingConfirmId === 0) {
            s.live = redecoded.live
          }
          s.qmlLive = redecoded.live
        } else {
          s.live = clampForCapability(s.live, capVal)
          s.qmlLive = clampForCapability(s.qmlLive, capVal)
        }
        s.write.failedTarget = null
      }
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
    if (slug === s.theme) {
      return reconcile(s, changed)
    }
    return result(s, null, changed && canPersist(s))
  }

  if (event === "live") {
    var rawCfg = extractRawConfig(payload)
    s.rawBarConfig = rawCfg
    var decoded = decodeBarConfig(rawCfg, s.capability)
    maybeInferCapability(s, decoded)
    s.barKnown = decoded.known

    if (!decoded.known) {
      s.baselineKnown = false
      return result(s, null, false)
    }

    s.qmlLive = decoded.live

    if (s.write.inFlight !== null) {
      s.write.inFlight.saw = addUnique(s.write.inFlight.saw, decoded.live)
      return result(s, null, false)
    }

    if (s.write.drain !== null) {
      if (s.write.drain.awaitingTransient && decoded.live === s.write.drain.awaitingTransient) {
        s.write.drain.awaitingTransient = null
        if (s.write.pendingConfirmId === 0) {
          var cidEcho = s.write.nextId++
          s.write.pendingConfirmId = cidEcho
          s.write.confirmKind = "echoOrManual"
          s.write.confirmExpected = s.live
          s.write.confirmThemeGen = s.themeGen
          s.write.confirmDirty = false
          return result(s, null, false, { confirmId: cidEcho })
        }
        s.write.confirmDirty = true
        return result(s, null, false)
      }
      if (s.write.drain.ignore.indexOf(decoded.live) >= 0) {
        if (s.write.pendingConfirmId === 0) {
          var cidEcho2 = s.write.nextId++
          s.write.pendingConfirmId = cidEcho2
          s.write.confirmKind = "echoOrManual"
          s.write.confirmExpected = s.live
          s.write.confirmThemeGen = s.themeGen
          s.write.confirmDirty = false
          return result(s, null, false, { confirmId: cidEcho2 })
        }
        s.write.confirmDirty = true
        return result(s, null, false)
      }
      if (decoded.live === s.write.drain.expected) {
        if (s.write.drain.awaitingTransient) {
          // Pre-transient duplicate snapshot; wait for the buffered transient + rollback.
          return result(s, null, false)
        }
        s.write.drain = null
        s.write.pendingConfirmId = 0
        s.write.confirmKind = null
        s.write.confirmExpected = null
        s.write.confirmThemeGen = 0
        s.write.confirmDirty = false
        s.live = decoded.live
        return reconcile(s, false)
      }
      // A distinct value that could not come from the previous write is a new manual change.
      s.write.drain = null
      s.write.pendingConfirmId = 0
      s.write.confirmKind = null
      s.write.confirmExpected = null
      s.write.confirmThemeGen = 0
      s.write.confirmDirty = false
    }

    var prevLive = s.live
    s.live = decoded.live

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
    var finRaw = extractRawConfig(p)
    if (finRaw !== null) s.rawBarConfig = finRaw
    var finDecoded = decodeBarConfig(finRaw, s.capability)
    maybeInferCapability(s, finDecoded)
    s.barKnown = finDecoded.known
    if (finDecoded.known) s.qmlLive = finDecoded.live

    var ignoreSet = [finished.prevLive].concat(finished.saw)

    if (!p.ok) {
      var hadQueued = s.write.queued !== null
      s.write.queued = null
      s.write.failedTarget = finished.target
      if (hadQueued) {
        s.live = finDecoded.known ? finDecoded.live : finished.prevLive
        s.write.drain = null
        return reconcile(s, false)
      }
      s.live = finDecoded.known ? finDecoded.live : finished.prevLive
      // Even when snapshot equals prevLive, omarchy-bar may have committed and rolled
      // back before QML delivered the transient [target, prevLive] notifications.
      var transientUnseen = finished.target !== finished.prevLive
        && finished.saw.indexOf(finished.target) < 0
      if (s.live !== finished.prevLive || s.qmlLive !== finished.prevLive || transientUnseen) {
        var cidFail = s.write.nextId++
        s.write.pendingConfirmId = cidFail
        s.write.confirmKind = "rollback"
        s.write.confirmExpected = finished.prevLive
        s.write.confirmThemeGen = s.themeGen
        armDrain(s, finished.prevLive, ignoreSet.concat([finished.target]), "rollback", transientUnseen ? finished.target : null)
        return result(s, null, false, { confirmId: cidFail })
      }
      s.write.pendingConfirmId = 0
      s.write.confirmKind = null
      s.write.confirmExpected = null
      s.write.confirmThemeGen = 0
      s.write.drain = null
      return result(s, null, false)
    }

    // Command exited 0, so disk holds finished.target even if QML snapshot lags.
    s.live = finished.target

    if (s.write.queued !== null) {
      s.write.queued = null
      s.write.pendingConfirmId = 0
      s.write.confirmKind = null
      s.write.confirmExpected = null
      s.write.confirmThemeGen = 0
      s.write.drain = null
      return reconcile(s, false)
    }

    if (!finDecoded.known || finDecoded.live !== finished.target) {
      var cidApply = s.write.nextId++
      s.write.pendingConfirmId = cidApply
      s.write.confirmKind = "apply"
      s.write.confirmExpected = finished.target
      s.write.confirmThemeGen = s.themeGen
      armDrain(s, finished.target, ignoreSet, "apply", null)
      return result(s, null, false, { confirmId: cidApply })
    }

    s.write.pendingConfirmId = 0
    s.write.confirmKind = null
    s.write.confirmExpected = null
    s.write.confirmThemeGen = 0
    s.write.drain = null
    return reconcile(s, false)
  }

  if (event === "writeConfirmed") {
    var cp = payload || ({})
    if (s.write.pendingConfirmId === 0 || cp.confirmId !== s.write.pendingConfirmId) {
      return result(s, null, false)
    }

    var confKind = s.write.confirmKind
    var confExpected = s.write.confirmExpected
    var confThemeGen = s.write.confirmThemeGen
    var wasDirty = s.write.confirmDirty
    s.write.pendingConfirmId = 0
    s.write.confirmKind = null
    s.write.confirmExpected = null
    s.write.confirmThemeGen = 0
    s.write.confirmDirty = false

    if (cp.ok === false) {
      return result(s, null, false)
    }

    var confRaw = extractRawConfig(cp)
    var confDecoded = decodeBarConfig(confRaw, s.capability)
    if (!confDecoded.known) {
      return result(s, null, false)
    }

    s.rawBarConfig = confRaw
    s.barKnown = true
    s.live = confDecoded.live

    if (confKind === "rollback") {
      if (s.write.drain !== null) {
        var idx = s.write.drain.ignore.indexOf(s.live)
        if (idx >= 0) s.write.drain.ignore.splice(idx, 1)
        if (s.qmlLive === s.live && !s.write.drain.awaitingTransient) {
          s.write.drain = null
        } else {
          s.write.drain.expected = s.live
        }
      }
      if (wasDirty && s.write.drain !== null) {
        var cidNextR = s.write.nextId++
        s.write.pendingConfirmId = cidNextR
        s.write.confirmKind = "echoOrManual"
        s.write.confirmExpected = s.live
        s.write.confirmThemeGen = s.themeGen
        return result(s, null, false, { confirmId: cidNextR })
      }
      return result(s, null, false)
    }

    if (confKind === "echoOrManual") {
      if (confThemeGen !== s.themeGen) {
        // Theme changed while confirmation read was in flight; never attribute to the new theme.
        s.write.drain = null
        return reconcile(s, false)
      }
      if (s.live !== confExpected) {
        s.write.drain = null
        if (s.theme !== "" && s.wallpaper.ready && s.wallpaper.renderable) {
          var rec = recordPreference(s, s.theme, s.live)
          s.write.failedTarget = null
          return result(s, null, rec && canPersist(s))
        }
        return reconcile(s, false)
      }
      if (wasDirty && s.write.drain !== null) {
        var cidNextE = s.write.nextId++
        s.write.pendingConfirmId = cidNextE
        s.write.confirmKind = "echoOrManual"
        s.write.confirmExpected = s.live
        s.write.confirmThemeGen = s.themeGen
        return result(s, null, false, { confirmId: cidNextE })
      }
      return result(s, null, false)
    }

    if (confKind === "apply") {
      if (s.live !== confExpected) {
        s.write.failedTarget = confExpected
        s.write.drain = null
        return result(s, null, false)
      }
      if (s.qmlLive === s.live) {
        s.write.drain = null
      } else if (wasDirty && s.write.drain !== null) {
        var cidNextA = s.write.nextId++
        s.write.pendingConfirmId = cidNextA
        s.write.confirmKind = "echoOrManual"
        s.write.confirmExpected = s.live
        s.write.confirmThemeGen = s.themeGen
        return result(s, null, false, { confirmId: cidNextA })
      }
      return reconcile(s, false)
    }

    return result(s, null, false)
  }

  if (event === "sync") {
    return reconcile(s, false)
  }

  return result(s, null, false)
}
