import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Midi } = require('@tonejs/midi')

// Source MIDI: user's Matei Panaite arrangement from Downloads
const dlPath = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'Blood Orange _ arr. Matei Panaite - Champagne Coast.mid'
)
const bundledMidiPath = path.resolve('public/songs/blood-orange-champagne-coast.mid')
const sourcePath = fs.existsSync(dlPath) ? dlPath : bundledMidiPath

if (!fs.existsSync(sourcePath)) {
  throw new Error(`Matei Panaite Champagne Coast MIDI not found at ${dlPath} or ${bundledMidiPath}`)
}

if (sourcePath === dlPath) {
  fs.mkdirSync(path.dirname(bundledMidiPath), { recursive: true })
  fs.copyFileSync(dlPath, bundledMidiPath)
}

const midi = new Midi(fs.readFileSync(sourcePath))
const ppq = midi.header.ppq || 480
const bpm = midi.header.tempos[0]?.bpm ? Math.round(midi.header.tempos[0].bpm) : 150
const TICKS_PER_BAR = ppq * 4

// Authentic D Major pitch spelling (2 sharps: F#, C# + chromatic G#/Bb)
const D_MAJOR_SPELLING = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
function spellDMajor(m) {
  const pc = ((m % 12) + 12) % 12
  const oct = Math.floor(m / 12) - 1
  return `${D_MAJOR_SPELLING[pc]}${oct}`
}

function ticksToMeasureAndBeat(ticks) {
  const stepTicks = ppq / 8 // 16th/32nd snap
  const snappedTicks = Math.round(ticks / stepTicks) * stepTicks
  const measure = Math.floor(snappedTicks / TICKS_PER_BAR) + 1
  const tickInBar = snappedTicks % TICKS_PER_BAR
  const qBeat = tickInBar / ppq
  const beat = Math.round((1 + Math.min(3.875, qBeat)) * 1000) / 1000
  return { measure, beat, absQuarter: (measure - 1) * 4 + qBeat }
}

function quantizeDurationBeats(rawBeats, ioiBeats, hand) {
  // MuseScore exports staccato notes at ~50% gate length!
  // Recover the true engraved rhythmic notation + isStaccato flag cleanly.
  // NOTE: Only promote 0.50->1.00 on Left Hand bass/chord quarters (RH 0.50 before Beat-1 rest is a true eighth note!).
  let isStaccato = false
  let targetBeats = rawBeats

  if (rawBeats <= 0.30 && ioiBeats >= 0.45 && ioiBeats <= 0.60) {
    // 0.25 gate on 0.50 grid = staccato eighth note
    targetBeats = 0.5
    isStaccato = true
  } else if (hand === 'left' && rawBeats >= 0.70 && rawBeats <= 0.85 && ioiBeats >= 1.35) {
    // 0.75 gate on 1.50 dotted-quarter grid = staccato dotted-quarter
    targetBeats = 1.5
    isStaccato = true
  } else if (hand === 'left' && rawBeats >= 0.45 && rawBeats <= 0.60 && ioiBeats >= 0.90) {
    // 0.50 gate on 1.00 quarter grid = staccato quarter
    targetBeats = 1.0
    isStaccato = true
  } else {
    const candidates = [0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0]
    let best = 0.5
    let bestErr = Infinity
    for (const c of candidates) {
      const err = Math.abs(rawBeats - c)
      if (err < bestErr) {
        bestErr = err
        best = c
      }
    }
    targetBeats = best
  }

  return { durationBeats: targetBeats, isStaccato }
}

const rawNotes = []
const pedalEvents = []

midi.tracks.forEach((track, trackIdx) => {
  const hand = trackIdx === 0 ? 'right' : 'left'
  const sorted = [...track.notes].sort((a, b) => a.ticks - b.ticks || a.midi - b.midi)

  // Group onset ticks per track to compute clean IOI (next onset in this hand)
  const uniqueOnsets = []
  for (const n of sorted) {
    const tSnap = Math.round(n.ticks / (ppq / 8)) * (ppq / 8)
    if (!uniqueOnsets.length || tSnap - uniqueOnsets[uniqueOnsets.length - 1] > 20) {
      uniqueOnsets.push(tSnap)
    }
  }

  sorted.forEach((n, idx) => {
    const tSnap = Math.round(n.ticks / (ppq / 8)) * (ppq / 8)
    const onsetIdx = uniqueOnsets.findIndex((o) => Math.abs(o - tSnap) <= 20)
    const nextOnset = onsetIdx >= 0 && onsetIdx + 1 < uniqueOnsets.length ? uniqueOnsets[onsetIdx + 1] : tSnap + ppq
    const ioiBeats = Math.max(0.25, (nextOnset - tSnap) / ppq)

    const mb = ticksToMeasureAndBeat(n.ticks)
    const rawBeats = n.durationTicks / ppq
    const { durationBeats, isStaccato } = quantizeDurationBeats(rawBeats, ioiBeats, hand)

    // Sheet Image 3 M.9-16 (expanded MIDI M.17-32) carries marked Beat 2.5 & Beat 4 accents on RH chords
    const isAccent =
      hand === 'right' &&
      mb.measure >= 17 &&
      mb.measure <= 32 &&
      (Math.abs(mb.beat - 2.5) < 0.08 || Math.abs(mb.beat - 4.0) < 0.08)

    rawNotes.push({
      id: `cc-mp-${hand}-${idx}`,
      midi: n.midi,
      noteName: spellDMajor(n.midi),
      startTime: Math.round(n.time * 1000) / 1000,
      duration: Math.max(0.08, Math.round(n.duration * 1000) / 1000),
      durationBeats,
      hand,
      measure: mb.measure,
      beat: mb.beat,
      velocity: Math.max(45, Math.min(125, Math.round(n.velocity * 127) || 85)),
      isStaccato: isStaccato || undefined,
      isAccent: isAccent || undefined,
    })
  })

  // Extract authentic CC64 pedal events (58 events on Track 1!)
  const cc64 = [...(track.controlChanges[64] || [])].sort((a, b) => a.ticks - b.ticks)
  let downEv = null
  for (const ev of cc64) {
    if (ev.value >= 0.45 && !downEv) {
      downEv = ev
    } else if (ev.value < 0.45 && downEv) {
      const dur = Math.max(0.15, ev.time - downEv.time)
      const mb = ticksToMeasureAndBeat(downEv.ticks)
      pedalEvents.push({
        startTime: Math.round(downEv.time * 1000) / 1000,
        duration: Math.round(dur * 1000) / 1000,
        depth: Math.round(downEv.value * 127),
        type: downEv.value >= 0.7 ? 'sustain' : 'half',
        measure: mb.measure,
      })
      downEv = null
    }
  }
  if (downEv) {
    const mb = ticksToMeasureAndBeat(downEv.ticks)
    pedalEvents.push({
      startTime: Math.round(downEv.time * 1000) / 1000,
      duration: Math.max(0.5, Math.round((midi.duration - downEv.time) * 1000) / 1000),
      depth: Math.round(downEv.value * 127),
      type: 'sustain',
      measure: mb.measure,
    })
  }
})

rawNotes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
pedalEvents.sort((a, b) => a.startTime - b.startTime)

const maxMeasure = Math.max(...rawNotes.map((n) => n.measure))
const totalDuration = Math.round(midi.duration * 100) / 100

const scoreData = {
  id: 'blood-orange-champagne-coast',
  title: 'Champagne Coast',
  composer: 'Blood Orange (Arr. Matei Panaite)',
  opus: 'Coastal Grooves • Official Arrangement',
  difficulty: 5,
  key: 'D Major',
  tempoBpm: bpm,
  timeSignature: [4, 4],
  duration: totalDuration,
  notes: rawNotes,
  pedalEvents,
  sections: [
    { id: 'sec-1', name: 'Intro Ostinato (M.1–8)', startMeasure: 1, endMeasure: 8, startTime: 0, endTime: rawNotes.find((n) => n.measure >= 9)?.startTime || 12 },
    { id: 'sec-2', name: 'Octave Theme (M.9–16)', startMeasure: 9, endMeasure: 16, startTime: rawNotes.find((n) => n.measure >= 9)?.startTime || 12, endTime: rawNotes.find((n) => n.measure >= 17)?.startTime || 25 },
    { id: 'sec-3', name: 'Syncopated Groove (M.17–32)', startMeasure: 17, endMeasure: 32, startTime: rawNotes.find((n) => n.measure >= 17)?.startTime || 25, endTime: rawNotes.find((n) => n.measure >= 33)?.startTime || 50 },
    { id: 'sec-4', name: 'High Cantabile Arp Bridge (M.33–40)', startMeasure: 33, endMeasure: 40, startTime: rawNotes.find((n) => n.measure >= 33)?.startTime || 50, endTime: rawNotes.find((n) => n.measure >= 41)?.startTime || 64 },
    { id: 'sec-5', name: 'Soaring Climax & Finale (M.41–57)', startMeasure: 41, endMeasure: maxMeasure, startTime: rawNotes.find((n) => n.measure >= 41)?.startTime || 64, endTime: totalDuration },
  ],
  measureMarkings: {
    1: { tempo: 'Allegro', dynamic: 'mf', expression: 'staccato e leggiero' },
    9: { dynamic: 'f', expression: 'octaves espress.' },
    17: { dynamic: 'f', expression: 'marcato groove' },
    33: { dynamic: 'mf', expression: 'soaring treble' },
    41: { dynamic: 'ff', expression: 'brillante' },
    56: { expression: 'rit.' },
  },
}

fs.writeFileSync('src/data/scores/blood-orange-champagne-coast.json', JSON.stringify(scoreData, null, 2))
fs.writeFileSync('public/scores/blood-orange-champagne-coast.json', JSON.stringify(scoreData, null, 2))

console.log(`Built Matei Panaite Champagne Coast: ${rawNotes.length} notes, ${maxMeasure} measures, ${pedalEvents.length} pedal spans, key=${scoreData.key}, bpm=${bpm}, dur=${totalDuration}s`)
