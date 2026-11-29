import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Midi } = require('@tonejs/midi')

const sourceMidi = path.resolve('public/songs/beethoven-virus.mid')
const destMidi = path.resolve('public/songs/beethoven-virus.mid')

if (!fs.existsSync(sourceMidi)) {
  throw new Error(`Beethoven Virus MIDI not found at ${sourceMidi}`)
}

const midi = new Midi(fs.readFileSync(sourceMidi))
const ppq = midi.header.ppq || 384
const bpm = Math.round(midi.header.tempos[0]?.bpm || 140)
const secPerQuarter = 60 / bpm
const secPerTick = secPerQuarter / ppq
const TICKS_PER_BAR = ppq * 4

function spellAMinor(midiNote) {
  const pc = ((midiNote % 12) + 12) % 12
  const oct = Math.floor(midiNote / 12) - 1
  switch (pc) {
    case 0: return `C${oct}`
    case 1: return `C#${oct}`
    case 2: return `D${oct}`
    case 3: return `D#${oct}`
    case 4: return `E${oct}`
    case 5: return `F${oct}`
    case 6: return `F#${oct}`
    case 7: return `G${oct}`
    case 8: return `G#${oct}`
    case 9: return `A${oct}`
    case 10: return `Bb${oct}`
    case 11: return `B${oct}`
    default: return `A${oct}`
  }
}

// Snap raw ticks onto exact 1/24-beat grid (resolves 16ths AND triplets AND tiny rubato offset drift!)
function ticksToMeasureAndBeat(ticks) {
  const stepTicks = ppq / 24 // 16 ticks = 1/24 quarter beat (captures 1/4, 1/3, 1/2, 2/3, 3/4 cleanly)
  const snappedTicks = Math.round(ticks / stepTicks) * stepTicks
  const measure = Math.floor(snappedTicks / TICKS_PER_BAR) + 1
  const tickInBar = snappedTicks % TICKS_PER_BAR
  const quarterOff = tickInBar / ppq

  // Prioritize clean duple subdivisions (0, 0.25, 0.5, 0.75) ahead of triplets on exact ties
  const anchors = [
    0, 0.25, 0.5, 0.75, 1 / 3, 2 / 3,
    1, 1.25, 1.5, 1.75, 4 / 3, 5 / 3,
    2, 2.25, 2.5, 2.75, 7 / 3, 8 / 3,
    3, 3.25, 3.5, 3.75, 10 / 3, 11 / 3,
  ]
  let bestAnchor = quarterOff
  let minErr = Infinity
  for (const a of anchors) {
    const err = Math.abs(quarterOff - a)
    if (err < minErr - 1e-5) {
      minErr = err
      bestAnchor = a
    }
  }
  const cleanOff = minErr <= 0.095 ? bestAnchor : quarterOff
  const beat = Math.round((1 + cleanOff) * 1000) / 1000
  return { measure, beat, absQuarter: (measure - 1) * 4 + cleanOff }
}

function quantizeBeats(rawBeats) {
  const candidates = [0.25, 0.3333, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0]
  let best = 0.5
  let bestErr = Infinity
  for (const c of candidates) {
    const err = Math.abs(rawBeats - c)
    if (err < bestErr) {
      bestErr = err
      best = c
    }
  }
  return best
}

// 1. Deduplicate identical-pitch notes occurring simultaneously (within 24 ticks)
const dedupedRaw = []
const sortedInput = [...midi.tracks[0].notes].sort((a, b) => a.ticks - b.ticks || a.midi - b.midi)
const seenPitchSlot = new Map()
for (const n of sortedInput) {
  const slot = Math.round(n.ticks / (ppq / 12))
  const key = `${slot}:${n.midi}`
  if (!seenPitchSlot.has(key)) {
    seenPitchSlot.set(key, n)
    dedupedRaw.push(n)
  }
}

// 2. Assign hands per time slice
const preNotes = []
const timeGroups = new Map()
for (const n of dedupedRaw) {
  const tKey = Math.round(n.ticks / (ppq / 12)) * (ppq / 12)
  if (!timeGroups.has(tKey)) timeGroups.set(tKey, [])
  timeGroups.get(tKey).push(n)
}

let noteIndex = 0
timeGroups.forEach((notesAtTime, tKey) => {
  const mb = ticksToMeasureAndBeat(tKey)
  notesAtTime.sort((a, b) => a.midi - b.midi)

  notesAtTime.forEach((n) => {
    let hand = 'right'
    if (mb.measure <= 4) {
      hand = 'left'
    } else if (mb.measure <= 8) {
      hand = n.midi < 57 ? 'left' : 'right'
    } else if (notesAtTime.length >= 2) {
      if (n.midi < 57) hand = 'left'
      else if (n === notesAtTime[0] && n.midi < 64) hand = 'left'
      else hand = 'right'
    } else {
      hand = n.midi < 58 ? 'left' : 'right'
    }

    const rawBeats = Math.max(0.15, n.durationTicks / ppq)
    const startTime = Math.round(n.ticks * secPerTick * 1000) / 1000
    const duration = Math.max(0.08, Math.round(Math.max(n.durationTicks, ppq * 0.12) * secPerTick * 1000) / 1000)

    preNotes.push({
      id: `beethoven-virus-${hand}-${mb.measure}-${noteIndex++}`,
      midi: n.midi,
      noteName: spellAMinor(n.midi),
      startTime,
      duration,
      rawBeats,
      hand,
      measure: mb.measure,
      beat: mb.beat,
      absQuarter: mb.absQuarter,
      velocity: Math.max(50, Math.min(127, Math.round(n.velocity * 127) || 85)),
      isAccent: (mb.measure >= 9 && mb.beat === 1 && hand === 'right') || undefined,
    })
  })
})

// 3. Reconstruct true rhythmic durationBeats + staccato / triplet flags from per-hand IOI!
// Eliminates "short MIDI gate = 16th note everywhere" clutter on 8th-note ostinatos & triplet arpeggios.
for (const hand of ['left', 'right']) {
  const hNotes = preNotes.filter((n) => n.hand === hand).sort((a, b) => a.absQuarter - b.absQuarter)
  const colTimes = []
  for (const n of hNotes) {
    if (!colTimes.length || Math.abs(n.absQuarter - colTimes[colTimes.length - 1]) > 0.03) {
      colTimes.push(n.absQuarter)
    }
  }
  const colDuration = new Map()
  for (let i = 0; i < colTimes.length; i++) {
    const t = colTimes[i]
    const nextT = i + 1 < colTimes.length ? colTimes[i + 1] : t + 1.0
    const ioi = nextT - t
    const notesHere = hNotes.filter((n) => Math.abs(n.absQuarter - t) <= 0.03)
    for (const n of notesHere) {
      const frac = n.beat - Math.floor(n.beat)
      const isOnTripletBeat = Math.abs(frac - 1 / 3) < 0.04 || Math.abs(frac - 2 / 3) < 0.04
      let qBeats = quantizeBeats(n.rawBeats)
      let isTriplet = false
      let isStaccato = false

      if (isOnTripletBeat || (n.rawBeats <= 0.38 && Math.abs(ioi - 1 / 3) < 0.05)) {
        qBeats = 0.3333
        isTriplet = true
      } else if (n.rawBeats <= 0.32 && Math.abs(ioi - 0.5) < 0.08 && !isOnTripletBeat) {
        // Classic staccato eighth note (performed at 0.25s gate on a 0.50-beat 8th grid!)
        qBeats = 0.5
        isStaccato = true
      }
      n.durationBeats = qBeats
      if (isTriplet) n.isTriplet = true
      if (isStaccato) n.isStaccato = true
    }
  }
}

const rawNotes = preNotes.map(({ rawBeats, absQuarter, ...clean }) => clean)
rawNotes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)

const maxMeasure = Math.max(...rawNotes.map((n) => n.measure))
const totalDuration = Math.round(maxMeasure * 4 * secPerQuarter * 100) / 100

const pedalEvents = []
for (let m = 5; m <= maxMeasure; m++) {
  const mStartTime = (m - 1) * 4 * secPerQuarter
  const mDuration = 4 * secPerQuarter - 0.08
  pedalEvents.push({
    startTime: Math.round(mStartTime * 1000) / 1000,
    duration: Math.round(mDuration * 1000) / 1000,
    depth: 120,
    type: 'sustain',
    measure: m,
  })
}

const scoreData = {
  id: 'beethoven-virus',
  title: 'Beethoven Virus',
  composer: 'BanYa & Diana Boncheva (arr. Beethoven Op. 13)',
  opus: 'Pump It Up • Pathétique Rondo',
  difficulty: 8,
  key: 'A minor',
  tempoBpm: bpm,
  timeSignature: [4, 4],
  duration: totalDuration,
  notes: rawNotes,
  pedalEvents,
  sections: [
    { id: 'sec-1', name: 'Ostinato Bassline', startMeasure: 1, endMeasure: 8, startTime: 0, endTime: 8 * 4 * secPerQuarter },
    { id: 'sec-2', name: 'Explosive Dance Beat', startMeasure: 9, endMeasure: 24, startTime: 8 * 4 * secPerQuarter, endTime: 24 * 4 * secPerQuarter },
    { id: 'sec-3', name: 'Pathétique Rondo Theme', startMeasure: 25, endMeasure: 56, startTime: 24 * 4 * secPerQuarter, endTime: 56 * 4 * secPerQuarter },
    { id: 'sec-4', name: 'Virtuoso Cadenza & Runs', startMeasure: 57, endMeasure: 88, startTime: 56 * 4 * secPerQuarter, endTime: 88 * 4 * secPerQuarter },
    { id: 'sec-5', name: 'Grand Finale & Coda', startMeasure: 89, endMeasure: maxMeasure, startTime: 88 * 4 * secPerQuarter, endTime: totalDuration },
  ],
  measureMarkings: {
    1: { tempo: 'Allegro con fuoco', dynamic: 'mp', expression: 'martellato ostinato' },
    5: { dynamic: 'mf', expression: 'crescendo sempre' },
    9: { dynamic: 'ff', expression: 'energico' },
    25: { dynamic: 'f', expression: 'cantabile brillante' },
    57: { dynamic: 'ff', expression: 'virtuoso precipitato' },
    89: { dynamic: 'fff', expression: 'grandioso' },
  },
}

fs.writeFileSync('src/data/scores/beethoven-virus.json', JSON.stringify(scoreData, null, 2))
fs.writeFileSync('public/scores/beethoven-virus.json', JSON.stringify(scoreData, null, 2))

console.log(`Built Beethoven Virus: ${rawNotes.length} notes (deduped from 3062), ${maxMeasure} measures, M.25=${rawNotes.filter(n=>n.measure===25).slice(0,8).map(n=>n.hand[0]+':'+n.noteName+'@'+n.beat+'(d='+n.durationBeats+(n.isTriplet?',3':'')+')').join(' ')}`)
