import fs from 'node:fs'
import path from 'node:path'

// Key-aware diatonic + leading-tone enharmonic spelling tables
// Every pitch class 0..11 mapped to the authentic musical spelling for that key!
const FLAT_PC_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
const SHARP_PC_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

function getSpellingTableForKey(keyStr = '') {
  const k = keyStr.toLowerCase()
  // Minor keys with flat signatures still use raised leading tones (F# in G minor, C# in D minor, B nat in C minor, E nat in F minor)
  if (k.includes('g min')) {
    return ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
  }
  if (k.includes('d min')) {
    return ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
  }
  if (k.includes('c min')) {
    return ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
  }
  if (k.includes('f min')) {
    return ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
  }
  if (k.includes('bb min') || k.includes('eb min')) {
    return FLAT_PC_NAMES
  }
  if (
    k.includes('gb maj') ||
    k.includes('db maj') ||
    k.includes('ab maj') ||
    k.includes('eb maj') ||
    k.includes('bb maj') ||
    k.includes('f maj')
  ) {
    return FLAT_PC_NAMES
  }
  if (k.includes('a min')) {
    return ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
  }
  if (k.includes('c maj')) {
    return ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
  }
  return SHARP_PC_NAMES
}

function spellMidi(midi, keyStr) {
  const table = getSpellingTableForKey(keyStr)
  const pc = ((midi % 12) + 12) % 12
  const octave = Math.floor(midi / 12) - 1
  return `${table[pc]}${octave}`
}

function quantizeBeats(rawBeats, preferTriplet = false) {
  const baseCandidates = [
    0.125, // 32nd
    0.25, // 16th
    0.375, // dotted 16th
    0.5, // 8th
    0.75, // dotted 8th
    1.0, // quarter
    1.5, // dotted quarter
    2.0, // half
    3.0, // dotted half
    4.0, // whole
    6.0, // dotted whole (6/4)
  ]
  const candidates = preferTriplet
    ? [0.1667, 0.3333, 0.6667, ...baseCandidates]
    : [0.1667, 0.3333, ...baseCandidates]

  let best = 0.5
  let bestErr = Infinity
  for (const c of candidates) {
    const err = Math.abs(rawBeats - c) / Math.max(0.125, c)
    if (err < bestErr) {
      bestErr = err
      best = c
    }
  }
  return best
}

// Explicit metadata corrections verified by full pitch-class histogram analysis
const KEY_CORRECTIONS = {
  'hikaru-nara.json': 'A Major', // Verified: C:0, G:0, A#:0; C#:154, F#:174, G#:102, A:195
  'kensuke-ushio-in-the-sea.json': 'F minor', // Verified: D:0, F#:0, A:0, B:0; C:95, Db:54, Eb:14, F:43, Ab:46, Bb:42
  'abba-the-winner-takes-it-all.json': 'Gb Major', // Verified: 6 flats (E:0, A:0)
  'sia-snowman.json': 'Db Major', // Verified: 5 flats (E:0, B:0)
  'tony-ann-icarus.json': 'C minor', // Verified: 3 flats
  'monti-czardas.json': 'D minor', // Primary key D minor (1 flat)
}

const SKIP_KEY_RESPELL = new Set(['franz-behr-french-childs-song.json'])

const pubDir = path.resolve('public/scores')
const srcDir = path.resolve('src/data/scores')

const allFiles = new Set([
  ...fs.readdirSync(pubDir).filter((f) => f.endsWith('.json')),
  ...fs.readdirSync(srcDir).filter((f) => f.endsWith('.json')),
])

let repairedCount = 0

for (const fname of [...allFiles].sort()) {
  const pubPath = path.join(pubDir, fname)
  const srcPath = path.join(srcDir, fname)
  const primaryPath = fs.existsSync(pubPath) ? pubPath : srcPath
  const piece = JSON.parse(fs.readFileSync(primaryPath, 'utf8'))

  // 1. Key correction if verified mismatched
  if (KEY_CORRECTIONS[fname]) {
    piece.key = KEY_CORRECTIONS[fname]
  }

  const notes = piece.notes || []
  if (notes.length === 0) continue

  // 2. Shift measures if piece mistakenly starts at measure > 1 (e.g. kensuke-ushio-in-the-sea starts at M.2)
  const minMeasure = Math.min(...notes.map((n) => n.measure || 1))
  if (minMeasure > 1) {
    const shift = minMeasure - 1
    notes.forEach((n) => {
      n.measure = Math.max(1, (n.measure || 1) - shift)
    })
    if (Array.isArray(piece.pedalEvents)) {
      piece.pedalEvents.forEach((p) => {
        if (typeof p.measure === 'number') p.measure = Math.max(1, p.measure - shift)
      })
    }
    if (Array.isArray(piece.sections)) {
      piece.sections.forEach((s) => {
        if (typeof s.startMeasure === 'number') s.startMeasure = Math.max(1, s.startMeasure - shift)
        if (typeof s.endMeasure === 'number') s.endMeasure = Math.max(1, s.endMeasure - shift)
      })
    }
  }

  // Helper for time signature of measure
  const getTs = (mNum) => {
    let ts = piece.timeSignature || [4, 4]
    if (Array.isArray(piece.timeSignatureChanges)) {
      for (const chg of piece.timeSignatureChanges) {
        if (chg.measure <= mNum) ts = chg.timeSignature
      }
    }
    return ts
  }

  // Group notes by measure
  const byMeasure = new Map()
  for (const n of notes) {
    const m = Math.max(1, n.measure || 1)
    n.measure = m
    if (!byMeasure.has(m)) byMeasure.set(m, [])
    byMeasure.get(m).push(n)
  }

  const maxM = Math.max(...byMeasure.keys())
  const needsBeats = notes.some((n) => typeof n.beat !== 'number' || n.beat < 1 || n.beat > 9)
  const needsDurBeats = notes.some((n) => typeof n.durationBeats !== 'number' || n.durationBeats <= 0)
  const isMoonlight = fname === 'beethoven-moonlight-1.json'

  // Precompute measure start times from earliest note per measure (monotonic smoothing)
  const measFirstTime = new Map()
  for (let m = 1; m <= maxM; m++) {
    const mNotes = byMeasure.get(m)
    if (mNotes && mNotes.length > 0) {
      measFirstTime.set(m, Math.min(...mNotes.map((n) => n.startTime)))
    }
  }

  const fallbackSecPerQuarter = piece.tempoBpm > 0 ? 60 / piece.tempoBpm : 0.6

  for (let m = 1; m <= maxM; m++) {
    const mNotes = byMeasure.get(m)
    if (!mNotes || mNotes.length === 0) continue

    const [tsNum, tsDen] = getTs(m)
    const beatScale = 4 / (tsDen || 4) // quarter-beats per denominator beat unit (1 for x/4, 0.5 for x/8)
    const quarterBeatsInBar = tsNum * beatScale

    const mStart = measFirstTime.get(m)
    let nextStart = null
    for (let k = m + 1; k <= Math.min(maxM, m + 4); k++) {
      if (measFirstTime.has(k)) {
        nextStart = measFirstTime.get(k)
        break
      }
    }
    const maxNoteEnd = Math.max(...mNotes.map((n) => n.startTime + (n.duration || 0.25)))
    const rawSpan = nextStart !== null && nextStart > mStart + 0.12 ? nextStart - mStart : maxNoteEnd - mStart
    const expectedSpan = quarterBeatsInBar * fallbackSecPerQuarter
    // Blend local bar span with tempo expectation (handles rubato smoothly while avoiding skewed final bars)
    const barDuration =
      rawSpan > expectedSpan * 0.45 && rawSpan < expectedSpan * 2.2 ? rawSpan : expectedSpan
    const localSecPerQuarter = Math.max(0.12, barDuration / Math.max(0.5, quarterBeatsInBar))
    const localSecPerBeatUnit = localSecPerQuarter * beatScale

    for (const n of mNotes) {
      // 3. Recompute / clamp beats cleanly within [1, tsNum + 0.99]
      if (needsBeats || typeof n.beat !== 'number' || n.beat < 1 || n.beat >= tsNum + 1) {
        const rawBeatOffset = Math.max(0, (n.startTime - mStart) / localSecPerBeatUnit)
        // Quantize to 1/12th beat grid (handles 16ths AND 8th-note triplets cleanly!)
        const gridStep = isMoonlight ? 1 / 3 : 1 / 12
        const snapped = Math.round(rawBeatOffset / gridStep) * gridStep
        const clamped = Math.min(tsNum - 0.08, Math.max(0, snapped))
        n.beat = Math.round((1 + clamped) * 1000) / 1000
      }

      // 4. Recompute durationBeats where missing
      if (needsDurBeats || typeof n.durationBeats !== 'number' || n.durationBeats <= 0) {
        const rawQuarterBeats = (n.duration || localSecPerQuarter * 0.5) / localSecPerQuarter
        const q = quantizeBeats(rawQuarterBeats * 1.05, isMoonlight)
        // Moonlight Sonata RH repeating eighth-note triplets
        if (isMoonlight && n.hand === 'right' && q <= 0.42) {
          n.durationBeats = 0.3333
          n.isTriplet = true
        } else {
          n.durationBeats = q
        }
      }

      // 5. Key-aware enharmonic spelling (fixes hundreds of bogus A#/D# notes in flat keys!)
      if (!SKIP_KEY_RESPELL.has(fname)) {
        n.noteName = spellMidi(n.midi, piece.key || 'C Major')
      }
    }
  }

  // Sort notes chronologically so playhead & Wait Mode never jump backwards
  notes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)

  const outJson = JSON.stringify(piece)
  fs.writeFileSync(pubPath, outJson, 'utf8')
  if (fs.existsSync(srcPath) || fname === 'queen-bohemian-rhapsody.json') {
    fs.writeFileSync(srcPath, outJson, 'utf8')
  }
  repairedCount++
}

console.log(`Repaired and synchronized ${repairedCount} score JSON files across public/scores/ and src/data/scores/.`)
