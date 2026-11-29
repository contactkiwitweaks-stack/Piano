import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Midi } = require('@tonejs/midi')

const midiPath = path.resolve('scripts/moonlight_extracted/moonlight1.mid')
const destMidi = path.resolve('public/songs/beethoven-moonlight-sonata.mid')

if (!fs.existsSync(midiPath)) {
  throw new Error(`Mutopia Moonlight 1 MIDI not found at ${midiPath}`)
}

fs.mkdirSync(path.dirname(destMidi), { recursive: true })
fs.copyFileSync(midiPath, destMidi)

const midi = new Midi(fs.readFileSync(midiPath))
const ppq = midi.header.ppq || 384 // 384 ticks per quarter note
const bpm = 54 // Classical Adagio sostenuto
const secPerQuarter = 60 / bpm
const secPerTick = secPerQuarter / ppq

// C# minor authentic pitch-class enharmonic spelling
// Key signature: 4 sharps (F#, C#, G#, D#)
function spellCSharpMinor(midiNote, measure) {
  const pc = ((midiNote % 12) + 12) % 12
  const oct = Math.floor(midiNote / 12) - 1

  switch (pc) {
    case 0:
      // B# leading tone in C# minor dominant harmonies (G# - B# - D#)
      return `B#${oct - 1}`
    case 1:
      return `C#${oct}`
    case 2:
      return `D${oct}`
    case 3:
      return `D#${oct}`
    case 4:
      return `E${oct}`
    case 5:
      return `E#${oct}`
    case 6:
      return `F#${oct}`
    case 7:
      return measure >= 32 && measure <= 35 ? `F##${oct}` : `G${oct}`
    case 8:
      return `G#${oct}`
    case 9:
      return `A${oct}`
    case 10:
      return `A#${oct}`
    case 11:
      return `B${oct}`
    default:
      return `C#${oct}`
  }
}

const TICKS_PER_BAR = ppq * 4
const TICKS_PER_TRIPLET = ppq / 3 // 128 ticks

function ticksToMeasureAndBeat(ticks) {
  const measure = Math.floor(ticks / TICKS_PER_BAR) + 1
  const tickInBar = ticks % TICKS_PER_BAR
  const totalQuarterBeats = tickInBar / ppq
  const beat = Math.round((1 + totalQuarterBeats) * 1000) / 1000
  return { measure, beat }
}

const rawNotes = []
const pedalEvents = []

// Track 0: Right hand (undulating triplets + singing soprano melody)
// Track 1: Left hand (deep bass octaves and grounding chords)
midi.tracks.forEach((track, trackIdx) => {
  const hand = trackIdx === 0 ? 'right' : 'left'
  // Pre-scan RH slots to distinguish upper soprano melody (Voice 1) vs triplet accompaniment (Voice 2)
  const sorted = [...track.notes].sort((a, b) => a.ticks - b.ticks || a.midi - b.midi)

  sorted.forEach((n, idx) => {
    const mb = ticksToMeasureAndBeat(n.ticks)
    const durBeatsRaw = n.durationTicks / ppq

    // Triplets are strictly 1/3 beat (~128 ticks) or 2/3 beat (~256 ticks), NEVER true 16th-note melody pickups (96 ticks = 0.25)!
    const isOneThirdTriplet = Math.abs(n.durationTicks - TICKS_PER_TRIPLET) <= 20
    const isTwoThirdTriplet = Math.abs(n.durationTicks - TICKS_PER_TRIPLET * 2) <= 22
    const isSixteenthPickup = Math.abs(durBeatsRaw - 0.25) <= 0.04
    const isTriplet = (isOneThirdTriplet || isTwoThirdTriplet) && !isSixteenthPickup

    let quantizedBeats = 1.0
    if (isOneThirdTriplet) {
      quantizedBeats = 0.3333
    } else if (isTwoThirdTriplet) {
      quantizedBeats = 0.6667
    } else if (n.durationTicks >= ppq * 3.5) {
      quantizedBeats = 4.0
    } else if (n.durationTicks >= ppq * 2.5) {
      quantizedBeats = 3.0
    } else if (n.durationTicks >= ppq * 1.7) {
      quantizedBeats = 2.0
    } else if (n.durationTicks >= ppq * 1.2) {
      quantizedBeats = 1.5
    } else if (n.durationTicks >= ppq * 0.88) {
      quantizedBeats = 1.0
    } else if (n.durationTicks >= ppq * 0.66) {
      quantizedBeats = 0.75 // Dotted 8th cantabile melody (e.g. M.5 beat 4 G#4!)
    } else if (n.durationTicks >= ppq * 0.42) {
      quantizedBeats = 0.5
    } else {
      quantizedBeats = 0.25 // 16th pickup (e.g. M.5 beat 4.75 G#4!)
    }

    // Separate RH polyphony cleanly after M.4:
    // Upper melody notes (long dotted-8th/quarter/half/dotted-half OR 16th pickup) = voice 1; triplets = voice 2
    let voice
    if (hand === 'right' && mb.measure >= 5) {
      voice = !isTriplet ? 1 : 2
    }

    const noteName = spellCSharpMinor(n.midi, mb.measure)
    const startTime = Math.round(n.ticks * secPerTick * 1000) / 1000
    const duration = Math.max(0.12, Math.round(n.durationTicks * secPerTick * 1000) / 1000)

    rawNotes.push({
      id: `beethoven-moonlight-1-${hand}-${mb.measure}-${idx}`,
      midi: n.midi,
      noteName,
      startTime,
      duration,
      durationBeats: quantizedBeats,
      hand,
      measure: mb.measure,
      beat: mb.beat,
      velocity: hand === 'right' ? (!isTriplet ? 88 : 54) : 60,
      isTriplet: isTriplet || undefined,
      voice,
    })
  })
})

rawNotes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)

const maxMeasure = Math.max(...rawNotes.map((n) => n.measure))
const totalDuration = Math.round(maxMeasure * 4 * secPerQuarter * 100) / 100

for (let m = 1; m <= maxMeasure; m++) {
  const mStartTime = (m - 1) * 4 * secPerQuarter
  const mDuration = 4 * secPerQuarter - 0.1
  pedalEvents.push({
    startTime: Math.round(mStartTime * 1000) / 1000,
    duration: Math.round(mDuration * 1000) / 1000,
    depth: 127,
    type: 'sustain',
    measure: m,
  })
}

const scoreData = {
  id: 'beethoven-moonlight-1',
  title: 'Moonlight Sonata (1st Mvt - Adagio sostenuto)',
  composer: 'Ludwig van Beethoven',
  opus: 'Op. 27 No. 2',
  difficulty: 6,
  key: 'C# minor',
  tempoBpm: bpm,
  timeSignature: [4, 4],
  duration: totalDuration,
  notes: rawNotes,
  pedalEvents,
  sections: [
    { id: 'sec-1', name: 'Opening Undulation', startMeasure: 1, endMeasure: 4, startTime: 0, endTime: 4 * 4 * secPerQuarter },
    { id: 'sec-2', name: 'Main Cantabile Theme', startMeasure: 5, endMeasure: 15, startTime: 4 * 4 * secPerQuarter, endTime: 15 * 4 * secPerQuarter },
    { id: 'sec-3', name: 'Development & Modulations', startMeasure: 16, endMeasure: 41, startTime: 15 * 4 * secPerQuarter, endTime: 41 * 4 * secPerQuarter },
    { id: 'sec-4', name: 'Recapitulation', startMeasure: 42, endMeasure: 59, startTime: 41 * 4 * secPerQuarter, endTime: 59 * 4 * secPerQuarter },
    { id: 'sec-5', name: 'Coda & Arpeggio Descents', startMeasure: 60, endMeasure: maxMeasure, startTime: 59 * 4 * secPerQuarter, endTime: totalDuration },
  ],
  measureMarkings: {
    1: { tempo: 'Adagio sostenuto', dynamic: 'pp', expression: 'sempre pp e senza sordini' },
    5: { dynamic: 'p', expression: 'cantabile e legato' },
    15: { dynamic: 'cresc.' },
    16: { dynamic: 'mf', expression: 'espressivo' },
    28: { dynamic: 'p', expression: 'delicatissimamente' },
    32: { dynamic: 'cresc.' },
    36: { dynamic: 'f', expression: 'tenuto' },
    42: { dynamic: 'pp', expression: 'tempo I' },
    60: { tempo: 'Coda', dynamic: 'p', expression: 'calando' },
    68: { dynamic: 'pp', expression: 'rallentando' },
  },
}

fs.writeFileSync('src/data/scores/beethoven-moonlight-1.json', JSON.stringify(scoreData, null, 2))
fs.writeFileSync('public/scores/beethoven-moonlight-1.json', JSON.stringify(scoreData, null, 2))

console.log(`Built Canonical Moonlight Sonata: ${rawNotes.length} notes, ${maxMeasure} measures, M.5 beats=${rawNotes.filter(n=>n.measure===5).map(n=>n.noteName+'@'+n.beat+'(d='+n.durationBeats+(n.isTriplet?',3':'')+')').join(' ')}`)
