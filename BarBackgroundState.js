// Pure functional core for per-theme bar background syncing ("none", "glassy", "opaque").
// Legacy boolean preferences (true -> "none", false -> "opaque") are accepted on read.

// At the service's 100 ms retry interval, about a second for theme.name to catch
// up with the wallpaper. After that, only a fresh theme or file event probes again.
var MAX_MISMATCH_RETRIES = 10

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

function isValidRawBarFields(barConfig) {
  if (!barConfig || typeof barConfig !== "object" || Array.isArray(barConfig)) return false
  if (barConfig.background !== undefined) {
    var bg = barConfig.background
    if (bg !== "none" && bg !== "glassy" && bg !== "opaque") return false
  }
  if (barConfig.transparent !== undefined && typeof barConfig.transparent !== "boolean") {
    return false
  }
  return true
}

function decodeBarConfig(barConfig, capability) {
  if (!isValidRawBarFields(barConfig)) {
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
  if (data.bar !== undefined && !isValidRawBarFields(data.bar)) return null
  return data.bar ? cloneRawConfig(data.bar) : ({})
}

function includes(list, item) {
  return list.indexOf(item) >= 0
}

// Values this service wrote whose notification QML had not delivered when the
// next write replaced them. Nothing else ties a late notification to its write,
// so a live value found here is checked against disk before it counts as manual.
function rememberUnseen(s, values) {
  for (var i = 0; i < values.length; i++) s.write.unseen = addUnique(s.write.unseen, values[i])
}

// Notifications arrive in write order, so once a value that no earlier write
// also used is seen, nothing older is still on its way.
function settleUnseen(s, value) {
  if (!includes(s.write.unseen, value)) s.write.unseen = []
}

function clearConfirm(s) {
  s.write.pendingConfirmId = 0
  s.write.confirmKind = null
  s.write.confirmExpected = null
  s.write.confirmThemeGen = 0
  s.write.confirmDirty = false
}

function startConfirm(s, kind, expected, themeGen) {
  var cid = s.write.nextId++
  s.write.pendingConfirmId = cid
  s.write.confirmKind = kind
  s.write.confirmExpected = expected
  s.write.confirmThemeGen = themeGen
  s.write.confirmDirty = false
  return cid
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
    introBusy: false,
    manualUrgent: false,
    mismatchRetries: 0,
    memoryState: "loading",
    memory: ({}),
    // Choices made while the file could not be saved; they win over what a later read finds.
    dirtyMemory: ({}),
    // Fallback captures made meanwhile; what a later read finds wins over them.
    provisionalMemory: ({}),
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
      unseen: [],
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
    introBusy: old.introBusy,
    manualUrgent: old.manualUrgent,
    mismatchRetries: old.mismatchRetries,
    memoryState: old.memoryState,
    memory: Object.assign({}, old.memory),
    dirtyMemory: Object.assign({}, old.dirtyMemory),
    provisionalMemory: Object.assign({}, old.provisionalMemory),
    write: {
      nextId: old.write.nextId,
      inFlight: old.write.inFlight
        ? {
            id: old.write.inFlight.id,
            target: old.write.inFlight.target,
            prevLive: old.write.inFlight.prevLive,
            saw: old.write.inFlight.saw.slice(),
            themeGen: old.write.inFlight.themeGen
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
      unseen: old.write.unseen.slice(),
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
  // Even a choice equal to the in-memory value counts: that value may be a
  // provisional capture, or differ from what the unreadable file holds.
  if (!canPersist(s)) s.dirtyMemory[slug] = val
  return changed
}

function effectiveTarget(s) {
  if (!s.wallpaper.renderable) return "opaque"
  var mem = remembered(s.memory, s.theme)
  return clampForCapability(mem !== null ? mem : s.live, s.capability)
}

function crossesGlassy(fromVal, toVal) {
  return fromVal === "glassy" || toVal === "glassy"
}

function needsIntroPoll(s) {
  if (!s.introBusy || s.manualUrgent) return false
  if (!s.barKnown || s.theme === "" || !s.wallpaper.ready
      || s.memoryState === "loading" || s.capability === "unknown") return false
  if (s.write.inFlight !== null) return false
  var want = effectiveTarget(s)
  if (want === s.live || s.write.failedTarget === want) return false
  return crossesGlassy(s.live, want)
}

function result(s, writeEffect, persistMemory, extras) {
  return {
    state: s,
    writeEffect: writeEffect || null,
    persistMemory: persistMemory === true,
    confirmId: extras && extras.confirmId ? extras.confirmId : 0,
    wallpaperAccepted: !!(extras && extras.wallpaperAccepted),
    retryWallpaperProbe: !!(extras && extras.retryWallpaperProbe),
    pollIntro: needsIntroPoll(s)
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
    if (!canPersist(s)) s.provisionalMemory[s.theme] = s.live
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
    s.manualUrgent = false
    return result(s, null, persist, extras)
  }

  if (s.write.failedTarget === want) {
    s.manualUrgent = false
    return result(s, null, persist, extras)
  }

  // Entering or leaving glassy triggers omarchy-bar's sync_glass() Hyprland
  // reload, which pauses video presentation. Defer automatic theme-switch
  // glassy transitions until an active background intro finishes; manual panel
  // clicks and none<->opaque switches remain immediate.
  if (s.introBusy && !s.manualUrgent && crossesGlassy(s.live, want)) {
    return result(s, null, persist, extras)
  }

  s.manualUrgent = false

  var id = s.write.nextId++
  if (s.write.drain !== null) {
    rememberUnseen(s, s.write.drain.ignore)
    if (s.qmlLive !== s.write.drain.expected || s.write.drain.awaitingTransient) {
      rememberUnseen(s, [s.write.drain.expected])
    }
  }
  s.write.inFlight = { id: id, target: want, prevLive: s.live, saw: [s.qmlLive], themeGen: s.themeGen }
  s.write.queued = null
  clearConfirm(s)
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
  if (decoded.hasBackgroundKey
      && (s.capabilitySource === "none" || s.capabilitySource === "fallback")) {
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
      s.introBusy = false
      s.manualUrgent = false
      s.mismatchRetries = 0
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
    // A probe that did not come from the retry timer answers a fresh event.
    if (hasObj && payload.retried !== true) s.mismatchRetries = 0
    if (hasObj && payload.switching === true) {
      s.mismatchRetries = 0
      return result(s, null, false, { retryWallpaperProbe: true })
    }
    // The service can never adopt this name, so asking again cannot help.
    if (hasObj && payload.themeRejected === true) {
      return result(s, null, false)
    }
    if (hasObj && payload.theme && String(payload.theme) !== s.theme) {
      if (s.mismatchRetries >= MAX_MISMATCH_RETRIES) return result(s, null, false)
      s.mismatchRetries++
      return result(s, null, false, { retryWallpaperProbe: true })
    }
    s.mismatchRetries = 0
    s.introBusy = hasObj && payload.introActive === true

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

  if (event === "intro") {
    var hasIntroObj = payload && typeof payload === "object"
    if (hasIntroObj && payload.gen !== undefined && payload.gen !== s.themeGen) {
      return result(s, null, false)
    }
    s.introBusy = !!(hasIntroObj ? payload.active : payload)
    return reconcile(s, false)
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
      s.capabilitySource = capProbed ? "probed" : "fallback"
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
      var recovered = Object.assign({}, s.provisionalMemory, base, s.dirtyMemory)
      var unsaved = Object.keys(s.dirtyMemory).length > 0
        || Object.keys(s.provisionalMemory).some(function(slug) { return !(slug in base) })
      var changedFromPrior = !sameMemory(recovered, s.memory)
      s.memory = recovered
      s.dirtyMemory = ({})
      s.provisionalMemory = ({})
      s.memoryState = status
      if (changedFromPrior) s.write.failedTarget = null
      return reconcile(s, unsaved)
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
      s.manualUrgent = true
      return reconcile(s, changed)
    }
    return result(s, null, changed && canPersist(s))
  }

  if (event === "live") {
    var rawCfg = extractRawConfig(payload)
    s.rawBarConfig = rawCfg
    var prevCap = s.capability
    var decoded = decodeBarConfig(rawCfg, s.capability)
    maybeInferCapability(s, decoded)
    if (s.capability !== prevCap) decoded = decodeBarConfig(rawCfg, s.capability)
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
          var cidEcho = startConfirm(s, "echoOrManual", s.write.drain.expected, s.themeGen)
          return result(s, null, false, { confirmId: cidEcho })
        }
        s.write.confirmDirty = true
        return result(s, null, false)
      }
      if (includes(s.write.drain.ignore, decoded.live)
          || (decoded.live !== s.write.drain.expected && includes(s.write.unseen, decoded.live))) {
        if (s.write.pendingConfirmId === 0) {
          var cidEcho2 = startConfirm(s, "echoOrManual", s.write.drain.expected, s.themeGen)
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
        clearConfirm(s)
        settleUnseen(s, decoded.live)
        s.live = decoded.live
        return reconcile(s, false)
      }
      if (s.write.pendingConfirmId !== 0 && s.write.confirmThemeGen !== s.themeGen
          && s.write.confirmKind === "rollback") {
        s.write.confirmDirty = true
        return result(s, null, false)
      }
      // A distinct value that could not come from the previous write is a new manual change.
      s.write.drain = null
      clearConfirm(s)
    } else if (s.baselineKnown && decoded.live !== s.live && includes(s.write.unseen, decoded.live)) {
      if (s.write.pendingConfirmId === 0) {
        var cidUnseen = startConfirm(s, "echoOrManual", s.live, s.themeGen)
        return result(s, null, false, { confirmId: cidUnseen })
      }
      s.write.confirmDirty = true
      return result(s, null, false)
    }

    var prevLive = s.live
    s.live = decoded.live

    if (!s.baselineKnown) {
      s.baselineKnown = true
      return reconcile(s, false)
    }

    if (s.live !== prevLive) {
      // Neither an echo nor a value we wrote: someone else's change, made after our writes.
      s.write.unseen = []
      clearConfirm(s)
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
    var prevFinCap = s.capability
    var finDecoded = decodeBarConfig(finRaw, s.capability)
    maybeInferCapability(s, finDecoded)
    if (s.capability !== prevFinCap) finDecoded = decodeBarConfig(finRaw, s.capability)
    s.barKnown = finDecoded.known
    if (finDecoded.known) s.qmlLive = finDecoded.live

    var ignoreSet = [finished.prevLive].concat(finished.saw)
    // If QML showed this value when the write began, or an earlier unseen write
    // also set it, seeing it now does not prove this write's notification came.
    var targetSeen = finished.saw[0] !== finished.target
      && !includes(s.write.unseen, finished.target)
      && (includes(finished.saw, finished.target)
        || (finDecoded.known && finDecoded.live === finished.target))

    if (!p.ok) {
      var hadQueued = s.write.queued !== null
      s.write.queued = null
      if (finished.themeGen === s.themeGen) {
        s.write.failedTarget = finished.target
      }
      s.live = finished.prevLive
      var persistAfterFail = false
      if (hadQueued) {
        if (!targetSeen) rememberUnseen(s, [finished.target])
        if (finished.target !== finished.prevLive
            && (!targetSeen || s.qmlLive !== finished.prevLive)) {
          rememberUnseen(s, [finished.prevLive])
        }
        var queuedRes = reconcile(s, false)
        if (queuedRes.writeEffect !== null) {
          return queuedRes
        }
        s = queuedRes.state
        persistAfterFail = queuedRes.persistMemory
      }
      // Even when snapshot equals prevLive, omarchy-bar may have committed and rolled
      // back before QML delivered the transient [target, prevLive] notifications.
      var transientUnseen = finished.target !== finished.prevLive && !targetSeen
      if (s.live !== finished.prevLive || s.qmlLive !== finished.prevLive || transientUnseen) {
        var cidFail = startConfirm(s, "rollback", finished.prevLive, finished.themeGen)
        armDrain(s, finished.prevLive, ignoreSet.concat([finished.target]), "rollback", transientUnseen ? finished.target : null)
        return result(s, null, persistAfterFail, { confirmId: cidFail })
      }
      clearConfirm(s)
      s.write.drain = null
      if (finished.themeGen !== s.themeGen) {
        var staleRes = reconcile(s, false)
        return result(staleRes.state, staleRes.writeEffect, staleRes.persistMemory || persistAfterFail, { confirmId: staleRes.confirmId })
      }
      return result(s, null, persistAfterFail)
    }

    // Command exited 0, so disk holds finished.target even if QML snapshot lags.
    s.live = finished.target

    if (s.write.queued !== null) {
      s.write.queued = null
      if (!targetSeen) rememberUnseen(s, [finished.target])
      clearConfirm(s)
      s.write.drain = null
      var nextRes = reconcile(s, false)
      if (nextRes.writeEffect !== null) {
        return nextRes
      }
      s = nextRes.state
      if (!finDecoded.known || finDecoded.live !== finished.target) {
        var cidDeferred = startConfirm(s, "apply", finished.target, finished.themeGen)
        armDrain(s, finished.target, ignoreSet, "apply", null)
        return result(s, null, nextRes.persistMemory, { confirmId: cidDeferred })
      }
      return nextRes
    }

    if (!finDecoded.known || finDecoded.live !== finished.target) {
      var cidApply = startConfirm(s, "apply", finished.target, finished.themeGen)
      armDrain(s, finished.target, ignoreSet, "apply", null)
      return result(s, null, false, { confirmId: cidApply })
    }

    clearConfirm(s)
    s.write.drain = null
    if (targetSeen) s.write.unseen = []
    else rememberUnseen(s, [finished.target])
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
    clearConfirm(s)

    if (cp.ok === false) {
      if (wasDirty && (s.write.drain !== null || s.write.unseen.length > 0)) {
        var cidRetry = startConfirm(s, confKind, confExpected, confThemeGen)
        return result(s, null, false, { confirmId: cidRetry })
      }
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
        var cidNextR = startConfirm(s, "echoOrManual", s.live, confThemeGen)
        return result(s, null, false, { confirmId: cidNextR })
      }
      return reconcile(s, false)
    }

    if (confKind === "echoOrManual") {
      if (confThemeGen !== s.themeGen) {
        // Theme changed while confirmation read was in flight; never attribute to the new theme.
        s.write.drain = null
        return reconcile(s, false)
      }
      if (s.live !== confExpected) {
        s.write.drain = null
        // The notification for the value this replaced may still follow.
        if (includes(s.write.unseen, s.live)) rememberUnseen(s, [confExpected])
        if (s.theme !== "" && s.wallpaper.ready && s.wallpaper.renderable) {
          var rec = recordPreference(s, s.theme, s.live)
          s.write.failedTarget = null
          return result(s, null, rec && canPersist(s))
        }
        return reconcile(s, false)
      }
      if (wasDirty && (s.write.drain !== null || s.write.unseen.length > 0)) {
        var cidNextE = startConfirm(s, "echoOrManual", s.live, confThemeGen)
        return result(s, null, false, { confirmId: cidNextE })
      }
      return result(s, null, false)
    }

    if (confKind === "apply") {
      if (s.live !== confExpected) {
        if (confThemeGen === s.themeGen) s.write.failedTarget = confExpected
        s.write.drain = null
        return confThemeGen !== s.themeGen ? reconcile(s, false) : result(s, null, false)
      }
      if (s.qmlLive === s.live) {
        s.write.drain = null
      } else if (wasDirty && s.write.drain !== null) {
        var cidNextA = startConfirm(s, "echoOrManual", s.live, confThemeGen)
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
