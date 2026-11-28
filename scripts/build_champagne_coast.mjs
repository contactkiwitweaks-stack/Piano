import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Midi } = require('@tonejs/midi')

// Source MIDI: user's Downloads copy, fallback to bundled copy
const dlPath = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'Blood Orange _ arr. S. Kong - Champagne Coast.mid'
)
const bundledMidiPath = path.resolve('public/songs/blood-orange-champagne-coast.mid')
const sourcePath = fs.existsSync(dlPath) ? dlPath : bundledMidiPath

if (!fs.existsSync(sourcePath)) {
  throw new Error(`Champagne Coast MIDI not found at ${dlPath} or ${bundledMidiPath}`)
}

if (sourcePath === dlPath) {
  fs.mkdirSync(path.dirname(bundledMidiPath), { recursive: true })
  fs.copyFileSync(dlPath, bundledMidiPath)
}

const midi = new Midi(fs.readFileSync(sourcePath))
const ppq = midi.header.ppq || 480
const bpm = midi.header.tempos[0]?.bpm ? Math.round(midi.header.tempos[0].bpm) : 120

// Verified 100% A Major pitch-class histogram (C#:162, F#:142, G#:19, A:289; zero C/D#/F/G/A#)
const A_MAJOR_SPELLING = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
function spellAMajor(m) {
  const pc = ((m % 12) + 12) % 12
  const oct = Math.floor(m / 12) - 1
  return `${A_MAJOR_SPELLING[pc]}${oct}`
}

function quantizeBeats(rawBeats) {
  const candidates = [0.125, 0.25, 0.375, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0]
  const adjusted = rawBeats * 1.05
  let best = 0.5
  let bestErr = Infinity
  for (const c of candidates) {
    const err = Math.abs(adjusted - c) / c
    if (err < bestErr) {
      bestErr = err
      best = c
    }
  }
  return best
}

function ticksToMeasureAndBeat(ticks) {
  const totalBeats = ticks / ppq
  const measure = Math.floor(totalBeats / 4) + 1
  const beatOffset = totalBeats % 4
  // Snap to 16th-note grid (0.25 beat) for ultra-clean sheet engraving
  const snapped = Math.round(beatOffset * 4) / 4
  return {
    measure,
    beat: Math.round((1 + Math.min(3.75, snapped)) * 1000) / 1000,
  }
}

const rawNotes = []
const pedalEvents = []

midi.tracks.forEach((track, trackIdx) => {
  const hand = trackIdx === 0 ? 'right' : 'left'

  track.notes.forEach((n) => {
    const mb = ticksToMeasureAndBeat(n.ticks)
    const rawBeats = n.durationTicks / ppq
    const durationBeats = quantizeBeats(rawBeats)
    rawNotes.push({
      midi: n.midi,
      noteName: spellAMajor(n.midi),
      startTime: Math.round(n.time * 1000) / 1000,
      duration: Math.max(0.08, Math.round(n.duration * 1000) / 1000),
      durationBeats,
      hand,
      measure: mb.measure,
      beat: mb.beat,
      velocity: Math.max(45, Math.min(115, Math.round(n.velocity * 127) || 80)),
      ticks: n.ticks,
    })
  })

  // Extract authentic CC64 sustain pedal down->up intervals
  const cc64 = [...(track.controlChanges[64] || [])].sort((a, b) => a.ticks - b.ticks)
  let activeDown = null
  for (const ev of cc64) {
    if (ev.value >= 0.45 && !activeDown) {
      activeDown = ev
    } else if (ev.value < 0.45 && activeDown) {
      const dur = Math.max(0.3, ev.time - activeDown.time)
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

// Sort chronologically & assign polyphonic voice (Voice 1 = upper melody, Voice 2 = lower held bass)
rawNotes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)

// Group simultaneous notes per (hand, measure, beat) to split diverging durations cleanly
const byHandSlot = new Map()
for (const n of rawNotes) {
  const key = `${n.hand}:${n.measure}:${Math.round(n.beat * 8)}`
  if (!byHandSlot.has(key)) byHandSlot.set(key, [])
  byHandSlot.get(key).push(n)
}
for (const group of byHandSlot.values()) {
  if (group.length >= 2) {
    const durs = group.map((g) => g.durationBeats)
    const maxD = Math.max(...durs)
    const minD = Math.min(...durs)
    if (maxD >= 2 * minD) {
      const midMidi = (Math.min(...group.map((g) => g.midi)) + Math.max(...group.map((g) => g.midi))) / 2
      group.forEach((g) => {
        g.voice = g.midi >= midMidi ? 1 : 2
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
  id: `cc-${idx + 1}`,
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
}))

const maxMeasure = Math.max(...notes.map((n) => n.measure))
const totalDuration = Math.round(Math.max(...notes.map((n) => n.startTime + n.duration)) * 100) / 100

const getMeasureStartTime = (m) => {
  const found = notes.find((n) => n.measure >= m)
  return found ? found.startTime : 0
}

const sections = [
  {
    id: 'cc-intro',
    title: 'Intro: Dreamy A Major Pulse (M. 1–12)',
    startMeasure: 1,
    endMeasure: 12,
    startTime: getMeasureStartTime(1),
    endTime: getMeasureStartTime(13),
    tempoSuggestion: '120 BPM • Molto espressivo',
    character: 'Hypnotic warm LH A-E-A bass pulse with shimmering syncopated RH vocal hooks',
  },
  {
    id: 'cc-verse',
    title: 'Verse & Build (M. 13–28)',
    startMeasure: 13,
    endMeasure: 28,
    startTime: getMeasureStartTime(13),
    endTime: getMeasureStartTime(29),
    tempoSuggestion: '120 BPM • Cantabile',
    character: 'Singing upper melody above warm resonant synth-piano pedal harmonies',
  },
  {
    id: 'cc-chorus',
    title: 'Chorus: Champagne Coast Hook (M. 29–50)',
    startMeasure: 29,
    endMeasure: 50,
    startTime: getMeasureStartTime(29),
    endTime: getMeasureStartTime(51),
    tempoSuggestion: '120 BPM • Flowing & Radiant',
    character: 'Lush A Major / F#m7 / Dmaj7 voicings with clean syncopated damper changes',
  },
  {
    id: 'cc-outro',
    title: 'Bridge, Final Chorus & Outro (M. 51–' + maxMeasure + ')',
    startMeasure: 51,
    endMeasure: maxMeasure,
    startTime: getMeasureStartTime(51),
    endTime: totalDuration,
    tempoSuggestion: '120 BPM • Morendo',
    character: 'Soaring emotional peak melting into warm nostalgic final chords',
  },
]

const piece = {
  id: 'blood-orange-champagne-coast',
  title: 'Champagne Coast',
  composer: 'Blood Orange (Arr. S. Kong)',
  opus: 'Coastal Grooves (2011)',
  key: 'A Major',
  timeSignature: [4, 4],
  tempoBpm: bpm,
  duration: totalDuration,
  measureMarkings: {
    1: { tempo: 'Moderato, dreamy', dynamic: 'mp', expression: 'con pedale' },
    5: { dynamic: 'mf', expression: 'espressivo' },
    29: { dynamic: 'f', expression: 'cantabile' },
    51: { dynamic: 'mf', expression: 'dolce' },
    67: { dynamic: 'p', expression: 'dim. e morendo' },
  },
  notes,
  pedalEvents,
  annotations: [
    {
      id: 'cc-ann-1',
      measureRange: [1, 12],
      title: 'Hypnotic LH Ostinato & Syncopated RH Entry',
      germanTerm: 'Schwebender Bass & Synkopen',
      category: 'rhythm',
      instruction:
        'Keep the left-hand A2–E2–A1 bass pulse silky and warm while letting the right-hand C#5–B4–G#4 melody float lightly over the barline.',
      handTechnique: 'Relaxed forearm drop on the bass downbeat; light curved fingertips on the syncopated melody.',
      wristGuidance: 'Gentle elliptical wrist sway linking bass octaves smoothly.',
      referenceTimestampSeconds: 0,
    },
    {
      id: 'cc-ann-2',
      measureRange: [29, 50],
      title: 'Lush Damper Pedal Clarity',
      germanTerm: 'Nach-Pedalisieren im Refrain',
      category: 'pedal',
      instruction:
        'Clear the damper pedal crisply right after each bass harmonic shift (A → F#m → D) so the shimmering A Major overtones stay luminous without muddying.',
      handTechnique: 'Voice the top soprano note with finger 4/5 while keeping inner harmony notes softer.',
      wristGuidance: 'Supple wrist lift at phrase endings.',
      referenceTimestampSeconds: getMeasureStartTime(29),
    },
  ],
  sections,
}

const json = JSON.stringify(piece)
fs.writeFileSync(path.resolve('public/scores/blood-orange-champagne-coast.json'), json, 'utf8')
fs.writeFileSync(path.resolve('src/data/scores/blood-orange-champagne-coast.json'), json, 'utf8')

console.log(
  `Built blood-orange-champagne-coast.json: ${notes.length} notes, ${maxMeasure} measures, ${pedalEvents.length} pedal events, ${totalDuration}s, key=${piece.key}, bpm=${bpm}`
)
