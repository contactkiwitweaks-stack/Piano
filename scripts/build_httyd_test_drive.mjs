import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Midi } = require('@tonejs/midi')

// Source MIDI: user's updated Peyton Ashley SOLO piano arrangement in Downloads, fallback to bundled copy
const dlPath = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'John Powell Arr. Peyton Ashley - Test Drive.mid'
)
const bundledMidiPath = path.resolve('public/songs/httyd-test-drive.mid')
const sourcePath = fs.existsSync(dlPath) ? dlPath : bundledMidiPath

if (!fs.existsSync(sourcePath)) {
  throw new Error(`Peyton Ashley Test Drive MIDI not found at ${dlPath} or ${bundledMidiPath}`)
}

if (sourcePath === dlPath) {
  fs.mkdirSync(path.dirname(bundledMidiPath), { recursive: true })
  fs.copyFileSync(dlPath, bundledMidiPath)
}

const midi = new Midi(fs.readFileSync(sourcePath))
const ppq = midi.header.ppq || 480
const bpm = midi.header.tempos[0]?.bpm ? Math.round(midi.header.tempos[0].bpm) : 120

// Build exact measure timeline from MIDI time signature events (4/4 -> 2/4 -> 4/4 -> 7/8 -> 4/4 -> 2/4 -> 4/4)
const rawTimeSigs =
  midi.header.timeSignatures && midi.header.timeSignatures.length > 0
    ? [...midi.header.timeSignatures].sort((a, b) => a.ticks - b.ticks)
    : [{ ticks: 0, timeSignature: [4, 4] }]

const sigSegments = []
let currentMeasureBase = 1
for (let i = 0; i < rawTimeSigs.length; i++) {
  const ts = rawTimeSigs[i]
  const num = ts.timeSignature[0] || 4
  const den = ts.timeSignature[1] || 4
  const ticksPerBeatUnit = (ppq * 4) / den
  const ticksPerMeasure = num * ticksPerBeatUnit
  sigSegments.push({
    startTick: ts.ticks,
    startMeasure: currentMeasureBase,
    num,
    den,
    ticksPerBeatUnit,
    ticksPerMeasure,
  })
  if (i + 1 < rawTimeSigs.length) {
    const segTicks = rawTimeSigs[i + 1].ticks - ts.ticks
    currentMeasureBase += Math.round(segTicks / ticksPerMeasure)
  }
}

function ticksToMeasureAndBeat(ticks) {
  let seg = sigSegments[0]
  for (let i = 0; i < sigSegments.length; i++) {
    if (ticks >= sigSegments[i].startTick) seg = sigSegments[i]
    else break
  }
  const relTicks = Math.max(0, ticks - seg.startTick)
  const measOffset = Math.floor((relTicks + 6) / seg.ticksPerMeasure)
  const ticksInMeas = Math.max(0, relTicks - measOffset * seg.ticksPerMeasure)
  // Snap beat to 1/4 of a beat unit (16th notes in x/4, 32nds in x/8)
  const rawBeat = ticksInMeas / seg.ticksPerBeatUnit
  const snappedBeat = Math.round(rawBeat * 4) / 4
  return {
    measure: seg.startMeasure + measOffset,
    beat: Math.round((1 + Math.min(seg.num - 0.125, Math.max(0, snappedBeat))) * 1000) / 1000,
    seg,
  }
}

// MuseScore MIDI exports use exact 0.95 gate length (e.g. 455/480 = 0.948 for quarter, 683/480 = 1.423 for dotted quarter)
function quantizeDurationBeats(durationTicks) {
  const compensated = (durationTicks / ppq) / 0.95
  const candidates = [0.25, 0.375, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0]
  let best = 0.5
  let bestErr = Infinity
  for (const c of candidates) {
    const err = Math.abs(compensated - c) / c
    if (err < bestErr) {
      bestErr = err
      best = c
    }
  }
  return best
}

// Key signature changes from PDF & MIDI: M.1–53 D Major (2 sharps), M.54–71 E Major (4 sharps!)
const eMajorTick = midi.header.keySignatures?.find((k) => k.key === 'E')?.ticks ?? 100080
const eMajorMeasure = ticksToMeasureAndBeat(eMajorTick).measure // Measure 54!

const D_MAJOR_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
const E_MAJOR_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const FLAT_BRIDGE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

function spellTestDriveNote(midiNum, measure) {
  const pc = ((midiNum % 12) + 12) % 12
  const oct = Math.floor(midiNum / 12) - 1
  // M. 39, 44–45 dramatic Bb/Db/Gb chromatic bridge in Peyton Ashley PDF Page 2–3!
  if (measure === 39 && (pc === 10 || pc === 3)) {
    return `${FLAT_BRIDGE_NAMES[pc]}${oct}`
  }
  if ((measure === 44 || measure === 45) && (pc === 10 || pc === 1 || pc === 3 || pc === 8)) {
    return `${FLAT_BRIDGE_NAMES[pc]}${oct}`
  }
  const table = measure >= eMajorMeasure ? E_MAJOR_NAMES : D_MAJOR_NAMES
  return `${table[pc]}${oct}`
}

const rawNotes = []
const pedalEvents = []

midi.tracks.forEach((track, trackIdx) => {
  const hand = trackIdx === 0 ? 'right' : 'left'
  const sortedTrackNotes = [...track.notes].sort((a, b) => a.ticks - b.ticks || a.midi - b.midi)

  // Detect rolled arpeggio chords (e.g. M.1 Beat 1 RH: D3@0, A3@63, D4@127 all ending at tick 959!)
  // Collapse staggered roll notes onto the anchor chord tick & flag isArpeggio: true so SheetMusicView draws a wavy roll!
  const effectiveTicks = new Map()
  const arpeggioIndices = new Set()

  let i = 0
  while (i < sortedTrackNotes.length) {
    const anchor = sortedTrackNotes[i]
    const anchorEnd = anchor.ticks + anchor.durationTicks
    const group = [i]
    let j = i + 1
    while (j < sortedTrackNotes.length) {
      const cand = sortedTrackNotes[j]
      const prev = sortedTrackNotes[group[group.length - 1]]
      const stepDelta = cand.ticks - prev.ticks
      const candEnd = cand.ticks + cand.durationTicks
      if (
        stepDelta >= 20 &&
        stepDelta <= 90 &&
        cand.ticks - anchor.ticks <= 220 &&
        Math.abs(candEnd - anchorEnd) <= 25 &&
        cand.durationTicks >= ppq * 0.75
      ) {
        group.push(j)
        j++
      } else {
        break
      }
    }
    if (group.length >= 2) {
      const anchorDur = anchor.durationTicks
      for (const idx of group) {
        effectiveTicks.set(idx, {
          ticks: anchor.ticks,
          time: anchor.time,
          durationTicks: anchorDur,
          duration: anchor.duration,
        })
        arpeggioIndices.add(idx)
      }
      i = group[group.length - 1] + 1
    } else {
      i++
    }
  }

  sortedTrackNotes.forEach((n, idx) => {
    const override = effectiveTicks.get(idx)
    const ticks = override ? override.ticks : n.ticks
    const startTime = override ? override.time : n.time
    const durTicks = override ? override.durationTicks : n.durationTicks
    const durSec = override ? override.duration : n.duration

    const mb = ticksToMeasureAndBeat(ticks)
    const durationBeats = quantizeDurationBeats(durTicks)

    // Authentic PDF accents (>): M.39 Bb octaves, M.44 beat 1 chord, M.61 beat 4 LH octaves, M.71 final bass hammers
    const isAccent =
      (mb.measure === 39 && mb.beat <= 1.25) ||
      (mb.measure === 44 && mb.beat <= 1.25 && hand === 'right') ||
      (mb.measure === 61 && hand === 'left' && mb.beat >= 3.9) ||
      (mb.measure === 71 && hand === 'left')

    const isRoll = arpeggioIndices.has(idx) || (mb.measure === 1 && mb.beat <= 1.1)

    rawNotes.push({
      midi: n.midi,
      noteName: spellTestDriveNote(n.midi, mb.measure),
      startTime: Math.round(startTime * 1000) / 1000,
      duration: Math.max(0.08, Math.round(durSec * 1000) / 1000),
      durationBeats,
      hand,
      measure: mb.measure,
      beat: mb.beat,
      velocity: Math.max(45, Math.min(120, Math.round(n.velocity * 127) || 80)),
      isArpeggio: isRoll || undefined,
      isAccent: isAccent || undefined,
    })
  })

  // Extract ALL authentic CC64 sustain pedal spans (down -> up brackets matching Peyton Ashley PDF!)
  const cc64 = [...(track.controlChanges[64] || [])].sort((a, b) => a.ticks - b.ticks)
  let activeDown = null
  for (const ev of cc64) {
    if (ev.value >= 0.45 && !activeDown) {
      activeDown = ev
    } else if (ev.value < 0.45 && activeDown) {
      const dur = Math.max(0.2, ev.time - activeDown.time)
      const mb = ticksToMeasureAndBeat(activeDown.ticks)
      pedalEvents.push({
        startTime: Math.round(activeDown.time * 1000) / 1000,
        duration: Math.round(dur * 1000) / 1000,
        depth: Math.round(activeDown.value * 127),
        type: activeDown.value >= 0.7 ? 'sustain' : 'half',
        measure: mb.measure,
      })
      activeDown = null
    }
  }
  if (activeDown) {
    const mb = ticksToMeasureAndBeat(activeDown.ticks)
    pedalEvents.push({
      startTime: Math.round(activeDown.time * 1000) / 1000,
      duration: 2.0,
      depth: Math.round(activeDown.value * 127),
      type: 'sustain',
      measure: mb.measure,
    })
  }
})

// Sort chronologically & assign polyphonic voice cleanly (Voice 1 = higher pitch, Voice 2 = lower pitch)
rawNotes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)

const byHandSlot = new Map()
for (const n of rawNotes) {
  const key = `${n.hand}:${n.measure}:${Math.round(n.beat * 8)}`
  if (!byHandSlot.has(key)) byHandSlot.set(key, [])
  byHandSlot.get(key).push(n)
}
for (const group of byHandSlot.values()) {
  if (group.length >= 2) {
    const durs = group.map((g) => g.durationBeats)
    const hasHollow = durs.some((d) => d >= 1.75)
    const hasSolid = durs.some((d) => d < 1.75)
    if (hasHollow && hasSolid) {
      const hollowAvg = group.filter((g) => g.durationBeats >= 1.75).reduce((s, g) => s + g.midi, 0) / group.filter((g) => g.durationBeats >= 1.75).length
      const solidAvg = group.filter((g) => g.durationBeats < 1.75).reduce((s, g) => s + g.midi, 0) / group.filter((g) => g.durationBeats < 1.75).length
      const hollowUpper = hollowAvg >= solidAvg
      group.forEach((g) => {
        g.voice = g.durationBeats >= 1.75 ? (hollowUpper ? 1 : 2) : hollowUpper ? 2 : 1
      })
    } else {
      group.forEach((g) => {
        g.voice = 1
      })
    }
  } else {
    group[0].voice = 1
  }
}

const notes = rawNotes.map((n, idx) => ({
  id: `httyd-${idx + 1}`,
  midi: n.midi,
  noteName: n.noteName,
  startTime: n.startTime,
  duration: n.duration,
  durationBeats: n.durationBeats,
  hand: n.hand,
  voice: n.voice,
  measure: n.measure,
  beat: n.beat,
  velocity: n.velocity,
  ...(n.isArpeggio ? { isArpeggio: true } : {}),
  ...(n.isAccent ? { isAccent: true } : {}),
}))

const maxMeasure = Math.max(...notes.map((n) => n.measure))
const totalDuration = Math.round(Math.max(...notes.map((n) => n.startTime + n.duration)) * 100) / 100

const getMeasureStartTime = (m) => {
  const found = notes.find((n) => n.measure >= m)
  return found ? found.startTime : 0
}

const timeSignatureChanges = sigSegments.map((s) => ({
  measure: s.startMeasure,
  timeSignature: [s.num, s.den],
}))

const keySignatureChanges = [
  { measure: 1, key: 'D Major' },
  { measure: eMajorMeasure, key: 'E Major' },
]

// Authentic dynamics & hairpins verified directly against Peyton Ashley Test Drive.pdf Pages 1–4!
const measureMarkings = {
  1: { tempo: 'Allegro eroico', dynamic: 'mf' },
  20: { dynamic: 'f' },
  24: { dynamic: 'mf' },
  26: { hairpin: 'cresc' },
  27: { dynamic: 'f' },
  29: { dynamic: 'mf' },
  31: { dynamic: 'f' },
  37: { hairpin: 'cresc' },
  39: { dynamic: 'ff', expression: 'sub. mp' },
  42: { dynamic: 'mp' },
  44: { dynamic: 'f' },
  51: { dynamic: 'mp' },
  52: { hairpin: 'cresc' },
  54: { tempo: 'E Major', dynamic: 'f' },
  57: { hairpin: 'cresc' },
  58: { dynamic: 'ff' },
}

const sections = [
  {
    id: 'httyd-launch',
    title: 'Opening Flight & Heroic Theme (M. 1–19)',
    startMeasure: 1,
    endMeasure: 19,
    startTime: getMeasureStartTime(1),
    endTime: getMeasureStartTime(20),
    tempoSuggestion: '120 BPM • Allegro eroico',
    character: 'Rolled D5 opening, driving Scottish-reel eighth-note theme, and soaring octave chords',
  },
  {
    id: 'httyd-soar',
    title: 'Soaring Bridge & 16th-Note Bariolage (M. 20–38)',
    startMeasure: 20,
    endMeasure: 38,
    startTime: getMeasureStartTime(20),
    endTime: getMeasureStartTime(39),
    tempoSuggestion: '120 BPM • Con moto',
    character: 'Sweeping harmonic build into sparkling 16th-note bariolage (M. 29–30) and forte theme return',
  },
  {
    id: 'httyd-dive',
    title: 'Dramatic Dive, Chromatic Run & 7/8 Tension (M. 39–53)',
    startMeasure: 39,
    endMeasure: 53,
    startTime: getMeasureStartTime(39),
    endTime: getMeasureStartTime(54),
    tempoSuggestion: '120 BPM • Dramatico',
    character: 'Thunderous ff Bb octave shock, chromatic 16th climb, urgent 7/8 syncopations, and build into E Major',
  },
  {
    id: 'httyd-climax',
    title: `Triumphant E Major Finale (M. ${eMajorMeasure}–${maxMeasure})`,
    startMeasure: eMajorMeasure,
    endMeasure: maxMeasure,
    startTime: getMeasureStartTime(eMajorMeasure),
    endTime: totalDuration,
    tempoSuggestion: '120 BPM • Maestoso ff',
    character: 'Radiant 4-sharp E Major key lift, heroic fortissimo flight theme, and accented bass-octave landing',
  },
]

const piece = {
  id: 'httyd-test-drive',
  title: 'Test Drive (How to Train Your Dragon)',
  composer: 'John Powell (Arr. Peyton Ashley)',
  opus: 'HTTYD OST • Solo Piano',
  key: 'D Major',
  keySignatureChanges,
  timeSignature: [4, 4],
  timeSignatureChanges,
  tempoBpm: bpm,
  duration: totalDuration,
  measureMarkings,
  notes,
  pedalEvents,
  annotations: [
    {
      id: 'httyd-ann-1',
      measureRange: [1, 11],
      title: 'Rolled D5 Intro & Driving Eighth-Note Flight Theme',
      germanTerm: 'Arpeggierter Auftakt & Hauptthema',
      category: 'rhythm',
      instruction:
        'Roll the opening D3–A3–D4 chord crisply from bottom to top, then lock into the heroic syncopated LH pulse under crisp beamed RH eighth notes.',
      handTechnique: 'Supple wrist drop on beat 1; crisp fingertip articulation on the M. 4–11 melody.',
      wristGuidance: 'Stay loose through the 16th-note LH pickup figures on beat 4.5.',
      referenceTimestampSeconds: 0,
    },
    {
      id: 'httyd-ann-2',
      measureRange: [39, 53],
      title: 'Chromatic Surge & 7/8 Mid-Air Recovery',
      germanTerm: 'Chromatischer Lauf & 7/8 Spannung',
      category: 'transition',
      instruction:
        'Attack the M. 39 ff Bb octave decisively, drop subito mp for the rising chromatic 16ths, and count M. 45–47 cleanly in 7/8 (3+2+2) into the E Major modulation.',
      handTechnique: 'Keep fingers close to keys for the chromatic run (1-3-1-3-1-2-3).',
      wristGuidance: 'Release tension immediately before launching into E Major at M. 54.',
      referenceTimestampSeconds: getMeasureStartTime(39),
    },
  ],
  sections,
}

const json = JSON.stringify(piece)
fs.writeFileSync(path.resolve('public/scores/httyd-test-drive.json'), json, 'utf8')
fs.writeFileSync(path.resolve('src/data/scores/httyd-test-drive.json'), json, 'utf8')

console.log(
  `Built SOLO Peyton Ashley httyd-test-drive.json: ${notes.length} notes, ${maxMeasure} measures, ${pedalEvents.length} pedal spans, E Major @ M.${eMajorMeasure}, timeSigChanges=${JSON.stringify(timeSignatureChanges)}`
)
