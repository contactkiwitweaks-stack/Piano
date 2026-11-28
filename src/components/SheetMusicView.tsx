import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react'
import type { NoteEvent, Piece, PedalEvent } from '../types/music'
import type { LanguageCode } from '../i18n/translations'
import { Moon, Sun, RotateCcw, Layers, Hash, ZoomIn, ZoomOut } from 'lucide-react'

interface SheetMusicViewProps {
  piece: Piece
  currentTime: number
  activeNotes?: Map<number, { velocity: number; timestamp: number }>
  expectedNotes?: number[]
  isWaitMode?: boolean
  playMode?: 'flow' | 'practice' | 'competition'
  handMode?: 'both' | 'right' | 'left'
  isPlaying?: boolean
  onSeek: (time: number) => void
  isLooping?: boolean
  loopRange?: [number, number]
  startMeasure?: number
  onStartMeasureChange?: (measure: number) => void
  onLoopRangeChange?: (range: [number, number]) => void
  onToggleLoop?: () => void
  onOpenSections?: () => void
  language?: LanguageCode
  showFingering?: boolean
}

type ClefType = 'treble' | 'bass'

interface RhythmShape {
  kind: 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth' | 'thirty-second'
  hollow: boolean
  hasStem: boolean
  dots: number
  beams: number // 0 = quarter/half/whole, 1 = 8th, 2 = 16th, 3 = 32nd
  beats: number
}

interface PositionedNote {
  note: NoteEvent
  step: number
  y: number
  xOffset: number
  accidental: '#' | 'b' | 'n' | null
  accidentalXOffset: number
  rhythm: RhythmShape
  tiedForward: boolean
}

interface VoiceCluster {
  colIndex: number
  tKey: number
  startTime: number
  beat: number
  x: number
  voice: 1 | 2
  hand: 'right' | 'left'
  clef: ClefType
  notes: PositionedNote[]
  rhythm: RhythmShape
  isStemUp: boolean
  stemX: number
  stemStartY: number
  stemEndY: number
  highestY: number
  lowestY: number
  isTriplet: boolean
  isExpected: boolean
  isSounding: boolean
  color: string
}

interface BeamGroup {
  clusters: VoiceCluster[]
  isStemUp: boolean
  maxBeams: number
  isTriplet: boolean
  yStart: number
  yEnd: number
  color: string
}

interface MeasureRest {
  beat: number
  durationBeats: number
  kind: 'whole' | 'half' | 'quarter' | 'eighth'
  x: number
  hand: 'right' | 'left'
}

// Diatonic step calculation relative to C4 (Middle C = 0)
const PITCH_STEP_MAP: Record<string, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
}

const FLAT_PC_SPELLING = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
const SHARP_PC_SPELLING = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/**
 * Key-aware pitch parser: respects valid Urtext spellings while automatically correcting
 * MIDI sharp-only enharmonics (e.g. A# -> Bb, D# -> Eb) in flat keys so notes sit on
 * the correct staff lines without walls of bogus accidentals.
 */
function parseNotePitchForKey(
  noteName: string,
  midi: number,
  keySignatureMap: Record<string, '#' | 'b' | ''>,
  preferFlats: boolean,
  keyLower: string
): {
  letter: string
  accidental: '#' | 'b' | ''
  octave: number
  step: number
} {
  const pc = ((midi % 12) + 12) % 12
  const octave = Math.floor(midi / 12) - 1

  const match = noteName?.match(/^([A-Ga-g])([#b]?)(-?\d+)$/)
  if (match) {
    const letter = match[1].toUpperCase()
    const accidental = (match[2] || '') as '#' | 'b' | ''
    const parsedOct = parseInt(match[3], 10)

    // Detect MIDI sharp-only respelling clash in flat keys (e.g. A# in G minor / Bb Major where Bb is in key sig!)
    if (preferFlats && accidental === '#') {
      const flatName = FLAT_PC_SPELLING[pc]
      const flatLetter = flatName[0]
      const flatAcc = (flatName[1] || '') as 'b' | ''
      // Keep authentic leading tones (F# in G minor, C# in D minor, F# in C minor)
      const isLeadingTone =
        (keyLower.includes('g min') && (pc === 6 || pc === 1)) ||
        (keyLower.includes('d min') && (pc === 1 || pc === 6 || pc === 8)) ||
        (keyLower.includes('c min') && pc === 6)
      if (!isLeadingTone && (keySignatureMap[flatLetter] === 'b' || flatAcc === 'b')) {
        const step = (octave - 4) * 7 + (PITCH_STEP_MAP[flatLetter] ?? 0)
        return { letter: flatLetter, accidental: flatAcc, octave, step }
      }
    }

    // Detect stray flat spelling in sharp keys (e.g. Eb in E Major / A Major where D# or G# is in key sig)
    if (!preferFlats && accidental === 'b') {
      const sharpName = SHARP_PC_SPELLING[pc]
      const sharpLetter = sharpName[0]
      const sharpAcc = (sharpName[1] || '') as '#' | ''
      if (keySignatureMap[sharpLetter] === '#') {
        const step = (octave - 4) * 7 + (PITCH_STEP_MAP[sharpLetter] ?? 0)
        return { letter: sharpLetter, accidental: sharpAcc, octave, step }
      }
    }

    const step = (parsedOct - 4) * 7 + (PITCH_STEP_MAP[letter] ?? 0)
    return { letter, accidental, octave: parsedOct, step }
  }

  const fallback = preferFlats ? FLAT_PC_SPELLING[pc] : SHARP_PC_SPELLING[pc]
  const letter = fallback[0]
  const accidental = (fallback[1] || '') as '#' | 'b' | ''
  const step = (octave - 4) * 7 + (PITCH_STEP_MAP[letter] ?? 0)
  return { letter, accidental, octave, step }
}

/**
 * Classify a rhythmic duration in quarter-note beats into textbook musical notation.
 * Supports dotted whole (6/4), whole, dotted half, half, dotted quarter, quarter,
 * dotted 8th, 8th, 16th, and 32nd notes.
 */
function classifyRhythm(beatsRaw: number): RhythmShape {
  const b = Math.max(0.08, beatsRaw)
  if (b >= 5.25) {
    return { kind: 'whole', hollow: true, hasStem: false, dots: 1, beams: 0, beats: 6 }
  }
  if (b >= 3.55) {
    return { kind: 'whole', hollow: true, hasStem: false, dots: 0, beams: 0, beats: 4 }
  }
  if (b >= 2.65) {
    return { kind: 'half', hollow: true, hasStem: true, dots: 1, beams: 0, beats: 3 }
  }
  if (b >= 1.72) {
    return { kind: 'half', hollow: true, hasStem: true, dots: 0, beams: 0, beats: 2 }
  }
  if (b >= 1.28) {
    return { kind: 'quarter', hollow: false, hasStem: true, dots: 1, beams: 0, beats: 1.5 }
  }
  if (b >= 0.84) {
    return { kind: 'quarter', hollow: false, hasStem: true, dots: 0, beams: 0, beats: 1 }
  }
  if (b >= 0.64) {
    return { kind: 'eighth', hollow: false, hasStem: true, dots: 1, beams: 1, beats: 0.75 }
  }
  if (b >= 0.30) {
    return { kind: 'eighth', hollow: false, hasStem: true, dots: 0, beams: 1, beats: 0.5 }
  }
  if (b >= 0.165) {
    return { kind: 'sixteenth', hollow: false, hasStem: true, dots: 0, beams: 2, beats: 0.25 }
  }
  return { kind: 'thirty-second', hollow: false, hasStem: true, dots: 0, beams: 3, beats: 0.125 }
}

// Engraved Quarter Rest SVG path (centered at 0,0)
const QUARTER_REST_PATH =
  'M -2.2 -10.5 L 2.8 -4.5 C 0.4 -1.6 -2.5 0.6 -2.5 2.7 C -2.5 4.8 0.6 6.2 2.4 7.7 C 0.2 6.8 -2.8 7.6 -2.8 9.8 C -2.8 11.6 -1.2 13.0 0.8 13.8 L 0.2 14.7 C -3.0 13.6 -5.0 11.3 -5.0 8.8 C -5.0 6.2 -2.6 4.7 -0.4 5.0 L -4.2 0.2 C -1.4 -2.2 0.8 -4.5 0.8 -6.6 C 0.8 -8.0 -0.4 -9.4 -2.8 -10.0 Z'

// Authentic grand staff proportions (in SVG virtual units)
const SYSTEM_WIDTH = 960
const LINE_SPACING = 9
const STAFF_HEIGHT = LINE_SPACING * 4 // 36px (Lines at 0, 9, 18, 27, 36)
const TREBLE_TOP_Y = 74
const TREBLE_BOTTOM_Y = TREBLE_TOP_Y + STAFF_HEIGHT // 110px
const INTER_STAFF_MID_Y = TREBLE_BOTTOM_Y + 26 // 136px (spacious gap for middle-C ledgers & dynamics)
const BASS_TOP_Y = TREBLE_BOTTOM_Y + 52 // 162px
const BASS_BOTTOM_Y = BASS_TOP_Y + STAFF_HEIGHT // 198px

// Textbook key signature diatonic steps (relative to C4 = 0)
const SHARP_TREBLE_STEPS = [10, 7, 11, 8, 5, 9, 6] // F5, C5, G5, D5, A4, E5, B4
const SHARP_BASS_STEPS = [-4, -7, -3, -6, -9, -5, -8] // F3, C3, G3, D3, A2, E3, B2
const FLAT_TREBLE_STEPS = [6, 9, 5, 8, 4, 7, 3] // B4, E5, A4, D5, G4, C5, F4
const FLAT_BASS_STEPS = [-8, -5, -9, -6, -10, -7, -11] // B2, E3, A2, D3, G2, C3, F2

/**
 * Calibrated Treble (G) Clef SVG in staff-local coordinates (topY = 0, G4 line = 27, E4 line = 36).
 * Inner spiral wraps dead-center around Line 2 (G4 = y:27), top teardrop rises to y:-15, bottom curl drops to y:46.
 */
const TrebleClefGlyph: React.FC<{ x: number; topY: number; color: string; scale?: number }> = ({
  x,
  topY,
  color,
  scale = 1,
}) => (
  <g transform={`translate(${x}, ${topY}) scale(${scale})`} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
    {/* Upper teardrop loop & spine passing through G4 (y=27) down to bottom hook (y=46) */}
    <path
      d="M 13.5 44.5 C 13.5 47.2 10.2 48.2 8.2 46.8 C 6.4 45.4 6.6 42.6 8.8 41.8 C 10.7 41.2 12.2 42.5 11.8 44.2 C 11.5 45.2 10.4 45.5 9.8 44.8"
      fill={color}
      stroke="none"
    />
    <path
      d="M 13.3 45.2 C 15.8 44.6 17.2 41.8 16.6 37.8 L 12.2 4.5 C 11.4 -2.8 13.2 -12.8 17.6 -15.5 C 20.8 -13.0 21.8 -5.4 18.6 2.8 C 15.4 10.8 5.2 17.6 5.2 26.8 C 5.2 33.4 10.4 36.8 16.4 36.6 C 22.6 36.4 26.2 31.6 25.4 26.2 C 24.6 21.2 20.2 18.6 15.8 19.8 C 11.6 21.0 10.2 25.2 12.2 28.8 C 13.6 31.2 16.6 31.6 18.0 30.2"
      strokeWidth="2.35"
    />
    {/* Accentuated upper-right curve thickness for classic engraving weight */}
    <path
      d="M 17.8 -14.8 C 20.6 -11.4 20.8 -4.0 17.5 3.6 C 14.2 11.0 5.6 18.0 5.6 26.4"
      strokeWidth="3.1"
    />
  </g>
)

/**
 * Calibrated Bass (F) Clef SVG in staff-local coordinates (topY = 0, F3 line = 9, G2 line = 36).
 * Bulb centers on Line 4 (y=9) and the two dots sit precisely in Space 4 (y=4.5) and Space 3 (y=13.5).
 */
const BassClefGlyph: React.FC<{ x: number; topY: number; color: string; scale?: number }> = ({
  x,
  topY,
  color,
  scale = 1,
}) => (
  <g transform={`translate(${x}, ${topY}) scale(${scale})`} fill={color}>
    <circle cx="8.2" cy="9.2" r="3.4" />
    <path
      d="M 5.4 9.0 C 5.2 3.2 9.4 0.2 14.0 0.4 C 19.6 0.6 22.4 5.2 22.0 11.2 C 21.4 18.8 14.8 25.8 5.6 31.0 L 4.6 29.4 C 12.6 24.2 17.8 17.8 18.2 11.2 C 18.4 6.2 16.0 3.0 12.6 3.0 C 9.6 3.0 7.8 5.2 8.2 8.2 Z"
    />
    {/* Dots straddling Line 4 (F3 = y:9) */}
    <circle cx="26.2" cy="4.5" r="2.0" />
    <circle cx="26.2" cy="13.5" r="2.0" />
  </g>
)

/**
 * Crisp OS-independent vector accidental glyphs centered exactly at (x, y).
 * Eliminates iOS Safari vs Windows Chrome Unicode font vertical baseline drift!
 */
const VectorAccidental: React.FC<{
  type: '#' | 'b' | 'n'
  x: number
  y: number
  color: string
  scale?: number
}> = ({ type, x, y, color, scale = 1 }) => {
  if (type === '#') {
    return (
      <g transform={`translate(${x}, ${y}) scale(${scale})`} stroke={color} fill="none">
        <line x1="-1.9" y1="-6.4" x2="-1.9" y2="6.8" strokeWidth="1.05" />
        <line x1="2.0" y1="-6.8" x2="2.0" y2="6.4" strokeWidth="1.05" />
        <line x1="-4.1" y1="-1.3" x2="4.1" y2="-3.1" strokeWidth="2.05" />
        <line x1="-4.1" y1="3.1" x2="4.1" y2="1.3" strokeWidth="2.05" />
      </g>
    )
  }
  if (type === 'b') {
    return (
      <g transform={`translate(${x}, ${y}) scale(${scale})`}>
        <line x1="-2.2" y1="-10.8" x2="-2.2" y2="4.2" stroke={color} strokeWidth="1.2" />
        <path
          d="M -2.2 -1.2 C 1.2 -4.2 4.3 -2.0 3.4 1.2 C 2.7 3.5 0.2 4.6 -2.2 4.2 Z"
          fill="none"
          stroke={color}
          strokeWidth="1.55"
          strokeLinejoin="round"
        />
      </g>
    )
  }
  // Natural (♮)
  return (
    <g transform={`translate(${x}, ${y}) scale(${scale})`} stroke={color} fill="none">
      <line x1="-2.0" y1="-7.4" x2="-2.0" y2="3.2" strokeWidth="1.05" />
      <line x1="2.0" y1="-3.2" x2="2.0" y2="7.4" strokeWidth="1.05" />
      <line x1="-2.2" y1="-1.6" x2="2.2" y2="-3.0" strokeWidth="1.95" />
      <line x1="-2.2" y1="3.0" x2="2.2" y2="1.6" strokeWidth="1.95" />
    </g>
  )
}

export const SheetMusicView: React.FC<SheetMusicViewProps> = ({
  piece,
  currentTime,
  activeNotes,
  expectedNotes = [],
  isWaitMode = false,
  handMode = 'both',
  onSeek,
  isLooping = false,
  loopRange,
  startMeasure = 1,
  onStartMeasureChange,
  onOpenSections,
  language = 'en',
  showFingering: showFingeringProp,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState<number>(800)
  // User zoom offset: -1 (larger notes / fewer measures per line) .. +1 (more measures per line)
  const [zoomOffset, setZoomOffset] = useState<number>(0)

  const hasFingeringsInPiece = useMemo(
    () => piece.notes.some((n) => typeof n.finger === 'number' && n.finger >= 1 && n.finger <= 5),
    [piece.notes]
  )

  const [showFingering, setShowFingering] = useState<boolean>(() => {
    const saved = localStorage.getItem('virtuoso_show_fingering')
    if (saved !== null) return saved === 'true'
    return showFingeringProp ?? true
  })

  const toggleFingering = useCallback(() => {
    setShowFingering((prev) => {
      const next = !prev
      localStorage.setItem('virtuoso_show_fingering', String(next))
      return next
    })
  }, [])

  // Urtext ivory paper vs OLED dark theme
  const [scoreTheme, setScoreTheme] = useState<'ivory' | 'dark'>(() => {
    return (localStorage.getItem('virtuoso_score_theme') as 'ivory' | 'dark') || 'ivory'
  })

  const toggleTheme = useCallback(() => {
    setScoreTheme((prev) => {
      const next = prev === 'ivory' ? 'dark' : 'ivory'
      localStorage.setItem('virtuoso_score_theme', next)
      return next
    })
  }, [])

  const isDark = scoreTheme === 'dark'
  const pageBgColor = isDark ? '#09090b' : '#fdfbf7'
  const staveLineColor = isDark ? '#3f3f46' : '#27272a'
  const inkColor = isDark ? '#f4f4f5' : '#18181b'
  const barlineColor = isDark ? '#52525b' : '#18181b'
  const dimInkColor = isDark ? '#71717a' : '#78716c'

  // Track viewport width for responsive measures per system
  useEffect(() => {
    const updateSize = () => {
      if (scrollContainerRef.current) {
        setContainerWidth(scrollContainerRef.current.clientWidth)
      } else if (typeof window !== 'undefined') {
        setContainerWidth(window.innerWidth)
      }
    }
    updateSize()
    window.addEventListener('resize', updateSize)
    return () => window.removeEventListener('resize', updateSize)
  }, [])

  const measuresPerSystem = useMemo(() => {
    const hasWideMeters =
      (piece.timeSignature && piece.timeSignature[0] >= 6) ||
      Boolean(piece.timeSignatureChanges?.some((c) => c.timeSignature[0] >= 6))
    let base = 2
    if (containerWidth >= 1100) base = hasWideMeters ? 3 : 4
    else if (containerWidth >= 680) base = hasWideMeters ? 2 : 3
    else base = hasWideMeters ? 1 : 2
    return Math.max(1, Math.min(4, base + zoomOffset))
  }, [containerWidth, piece.timeSignature, piece.timeSignatureChanges, zoomOffset])

  // Key signature analysis: sharps vs flats
  const { sharpsCount, flatsCount, keySignatureMap, preferFlats, keyLower } = useMemo(() => {
    const k = (piece.key || '').toLowerCase()
    let s = 0
    let f = 0

    // Check flat keys explicitly first when string starts with a flat key (e.g. "Gb Major", "Db Major")
    if (k.includes('gb maj') || k.includes('eb min') || k.includes('6 flat')) {
      f = 6
    } else if (k.includes('db maj') || k.includes('bb min') || k.includes('5 flat')) {
      f = 5
    } else if (k.includes('ab maj') || k.includes('f min') || k.includes('4 flat')) {
      f = 4
    } else if (k.includes('eb maj') || k.includes('c min') || k.includes('3 flat')) {
      f = 3
    } else if (k.includes('bb maj') || k.includes('g min') || k.includes('2 flat')) {
      f = 2
    } else if (k.includes('d min') || k.includes('f maj') || k.includes('1 flat')) {
      f = 1
    } else if (k.includes('f# maj') || k.includes('d# min') || k.includes('6 sharp')) {
      s = 6
    } else if (k.includes('b maj') || k.includes('g# min') || k.includes('5 sharp')) {
      s = 5
    } else if (k.includes('c# min') || k.includes('e maj') || k.includes('4 sharp')) {
      s = 4
    } else if (k.includes('f# min') || k.includes('a maj') || k.includes('3 sharp')) {
      s = 3
    } else if (k.includes('b min') || k.includes('d maj') || k.includes('2 sharp')) {
      s = 2
    } else if (k.includes('e min') || k.includes('g maj') || k.includes('1 sharp')) {
      s = 1
    }

    const sharpOrder = ['F', 'C', 'G', 'D', 'A', 'E', 'B']
    const flatOrder = ['B', 'E', 'A', 'D', 'G', 'C', 'F']
    const map: Record<string, '#' | 'b' | ''> = { C: '', D: '', E: '', F: '', G: '', A: '', B: '' }
    if (s > 0) {
      sharpOrder.slice(0, s).forEach((p) => {
        map[p] = '#'
      })
    } else if (f > 0) {
      flatOrder.slice(0, f).forEach((p) => {
        map[p] = 'b'
      })
    }

    return {
      sharpsCount: s,
      flatsCount: f,
      keySignatureMap: map,
      preferFlats: f > 0,
      keyLower: k,
    }
  }, [piece.key])

  // Time signature resolver for any measure
  const getTimeSignatureForMeasure = useCallback(
    (mNum: number): [number, number] => {
      let ts: [number, number] = piece.timeSignature || [4, 4]
      if (piece.timeSignatureChanges && piece.timeSignatureChanges.length > 0) {
        for (const chg of piece.timeSignatureChanges) {
          if (chg.measure <= mNum) {
            ts = chg.timeSignature
          }
        }
      }
      return ts
    },
    [piece.timeSignature, piece.timeSignatureChanges]
  )

  const getQuarterBeatsPerMeasure = useCallback(
    (mNum: number): number => {
      const [num, den] = getTimeSignatureForMeasure(mNum)
      return num * (4 / (den || 4))
    },
    [getTimeSignatureForMeasure]
  )

  // Clef resolver per measure & hand
  const getClefForMeasure = useCallback(
    (mNum: number, hand: 'right' | 'left'): ClefType => {
      const override = piece.measureClefs?.[mNum]
      if (hand === 'right') {
        return override?.right || 'treble'
      }
      return override?.left || piece.leftHandClef || 'bass'
    },
    [piece.measureClefs, piece.leftHandClef]
  )

  // Group notes chronologically by measure + compute monotonic measure start times
  const { measuresMap, maxMeasure, measureNumbers, measureStartTimes } = useMemo(() => {
    const mMap = new Map<number, NoteEvent[]>()
    let maxM = 1

    const sortedAll = [...piece.notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
    sortedAll.forEach((note) => {
      const m = Math.max(1, note.measure || 1)
      if (m > maxM) maxM = m
      if (!mMap.has(m)) mMap.set(m, [])
      mMap.get(m)!.push(note)
    })

    const nums: number[] = []
    const startTimes = new Map<number, number>()
    for (let i = 1; i <= maxM; i++) {
      nums.push(i)
      const list = mMap.get(i)
      if (list && list.length > 0) {
        startTimes.set(i, list[0].startTime)
      }
    }

    return { measuresMap: mMap, maxMeasure: maxM, measureNumbers: nums, measureStartTimes: startTimes }
  }, [piece.notes])

  const pedalsMap = useMemo(() => {
    const pMap = new Map<number, PedalEvent[]>()
    piece.pedalEvents?.forEach((pedal) => {
      const m = Math.max(1, pedal.measure || 1)
      if (!pMap.has(m)) pMap.set(m, [])
      pMap.get(m)!.push(pedal)
    })
    return pMap
  }, [piece.pedalEvents])

  const systems = useMemo(() => {
    const list: { systemIndex: number; measures: number[] }[] = []
    for (let i = 0; i < measureNumbers.length; i += measuresPerSystem) {
      list.push({
        systemIndex: Math.floor(i / measuresPerSystem),
        measures: measureNumbers.slice(i, i + measuresPerSystem),
      })
    }
    return list
  }, [measureNumbers, measuresPerSystem])

  // Reliable chronological currentMeasure lookup (never jumps backwards on overlapping voices!)
  const currentMeasure = useMemo(() => {
    let best = measureNumbers[0] || 1
    for (const m of measureNumbers) {
      const st = measureStartTimes.get(m)
      if (st !== undefined && currentTime >= st - 0.015) {
        best = m
      } else if (st !== undefined && st > currentTime + 0.015) {
        break
      }
    }
    return best
  }, [currentTime, measureNumbers, measureStartTimes])

  const currentSystemIndex = useMemo(() => {
    return Math.max(0, Math.floor((currentMeasure - 1) / measuresPerSystem))
  }, [currentMeasure, measuresPerSystem])

  // Pinpoint the exact single chord/slot currently awaited in Wait Mode
  const expectedTargetTime = useMemo(() => {
    if (!isWaitMode || expectedNotes.length === 0) return null
    let bestTime: number | null = null
    let bestDist = Infinity
    for (let i = 0; i < piece.notes.length; i++) {
      const n = piece.notes[i]
      if (handMode === 'right' && n.hand === 'left') continue
      if (handMode === 'left' && n.hand === 'right') continue
      if (!expectedNotes.includes(n.midi)) continue
      const dist = Math.abs(n.startTime - currentTime)
      if (dist <= 0.65) {
        if (bestTime === null || dist < bestDist - 0.015) {
          bestTime = n.startTime
          bestDist = dist
        }
      }
    }
    return bestTime
  }, [isWaitMode, expectedNotes, piece.notes, currentTime, handMode])

  useEffect(() => {
    if (!scrollContainerRef.current) return
    const activeEl = scrollContainerRef.current.querySelector<HTMLElement>(
      `[data-system="${currentSystemIndex}"]`
    )
    if (activeEl) {
      const container = scrollContainerRef.current
      const targetTop = activeEl.offsetTop - container.clientHeight * 0.28
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    }
  }, [currentSystemIndex])

  // Map diatonic step to Y coordinate on either upper (right) or lower (left) staff with arbitrary clef
  const getStepY = useCallback((step: number, hand: 'right' | 'left', clef: ClefType): number => {
    const topY = hand === 'right' ? TREBLE_TOP_Y : BASS_TOP_Y
    if (clef === 'treble') {
      // Top line (Line 5) = F5 (step 10)
      return topY + (10 - step) * (LINE_SPACING / 2)
    } else {
      // Top line (Line 5) = A3 (step -2)
      return topY + (-2 - step) * (LINE_SPACING / 2)
    }
  }, [])

  // Calculate ledger lines outside the 5 lines of a given staff
  const getLedgerLines = useCallback((y: number, hand: 'right' | 'left'): number[] => {
    const topY = hand === 'right' ? TREBLE_TOP_Y : BASS_TOP_Y
    const bottomY = topY + STAFF_HEIGHT
    const lines: number[] = []
    if (y >= bottomY + LINE_SPACING - 1) {
      for (let ly = bottomY + LINE_SPACING; ly <= y + 1.5; ly += LINE_SPACING) {
        lines.push(ly)
      }
    }
    if (y <= topY - LINE_SPACING + 1) {
      for (let ly = topY - LINE_SPACING; ly >= y - 1.5; ly -= LINE_SPACING) {
        lines.push(ly)
      }
    }
    return lines
  }, [])

  // Render mathematically exact vector key signature glyphs aligned to exact diatonic steps!
  const renderKeySignature = useCallback(
    (hand: 'right' | 'left', clef: ClefType, startX: number) => {
      if (sharpsCount > 0) {
        const steps = clef === 'treble' ? SHARP_TREBLE_STEPS : SHARP_BASS_STEPS
        return (
          <g>
            {steps.slice(0, sharpsCount).map((st, idx) => (
              <VectorAccidental
                key={`ks-s-${hand}-${idx}`}
                type="#"
                x={startX + idx * 9}
                y={getStepY(st, hand, clef)}
                color={inkColor}
                scale={0.95}
              />
            ))}
          </g>
        )
      }
      if (flatsCount > 0) {
        const steps = clef === 'treble' ? FLAT_TREBLE_STEPS : FLAT_BASS_STEPS
        return (
          <g>
            {steps.slice(0, flatsCount).map((st, idx) => (
              <VectorAccidental
                key={`ks-f-${hand}-${idx}`}
                type="b"
                x={startX + idx * 8.5}
                y={getStepY(st, hand, clef)}
                color={inkColor}
                scale={0.95}
              />
            ))}
          </g>
        )
      }
      return null
    },
    [sharpsCount, flatsCount, inkColor, getStepY]
  )

  return (
    <div
      ref={scrollContainerRef}
      className="w-full h-full overflow-y-auto overflow-x-hidden transition-colors duration-200 select-none pb-24 touch-pan-y"
      style={{ backgroundColor: pageBgColor }}
    >
      {/* 1. Sticky Compact Sheet Toolbar (Always reachable while scrolling on iPhone & Desktop!) */}
      <div
        className={`sticky top-0 z-20 backdrop-blur-md border-b transition-colors ${
          isDark
            ? 'bg-zinc-950/90 border-zinc-800/80'
            : 'bg-[#fdfbf7]/92 border-stone-300/75'
        }`}
      >
        <div className="max-w-4xl mx-auto py-2 px-3 sm:px-8 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold tracking-wider uppercase border ${
                isDark
                  ? 'bg-amber-500/15 text-amber-400 border-amber-500/25'
                  : 'bg-amber-500/15 text-amber-700 border-amber-500/30'
              }`}
            >
              Henle Urtext
            </span>
            <span
              className={`text-xs font-mono font-semibold ${
                isDark ? 'text-zinc-400' : 'text-stone-600'
              }`}
            >
              {language === 'de' ? 'Takt' : 'M.'} {currentMeasure} / {maxMeasure}
            </span>
            {handMode !== 'both' && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                  handMode === 'right'
                    ? 'bg-sky-500/15 text-sky-400 border-sky-500/35'
                    : 'bg-pink-500/15 text-pink-400 border-pink-500/35'
                }`}
              >
                {handMode === 'right' ? 'RH Fokus' : 'LH Fokus'}
              </span>
            )}
            {startMeasure > 1 && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border flex items-center gap-1 shadow-sm ${
                  isDark
                    ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                    : 'bg-amber-500/15 text-amber-700 border-amber-500/40'
                }`}
              >
                <span>★</span>
                <span>Start M.{startMeasure}</span>
              </span>
            )}
            {isLooping && loopRange && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border flex items-center gap-1 shadow-sm ${
                  isDark
                    ? 'bg-blue-500/15 text-blue-400 border-blue-500/30'
                    : 'bg-blue-500/15 text-blue-700 border-blue-500/40'
                }`}
              >
                <span>⟲</span>
                <span>Loop M.{loopRange[0]}–{loopRange[1]}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {onOpenSections && (
              <button
                type="button"
                onClick={onOpenSections}
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition-colors active:scale-95 ${
                  isDark
                    ? 'border-amber-500/40 bg-zinc-800/90 text-amber-300 hover:bg-zinc-700'
                    : 'border-amber-500/40 bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{language === 'de' ? 'Takte / Loop' : 'Parts / Start'}</span>
              </button>
            )}

            {/* Sheet Zoom (Measures per System — huge readability win on iPhone!) */}
            <div
              className={`flex items-center rounded-lg border overflow-hidden ${
                isDark ? 'border-zinc-700 bg-zinc-800/80' : 'border-stone-300 bg-stone-100'
              }`}
            >
              <button
                type="button"
                onClick={() => setZoomOffset((z) => Math.max(-2, z - 1))}
                disabled={measuresPerSystem <= 1}
                className={`p-1.5 transition-colors disabled:opacity-35 ${
                  isDark ? 'text-zinc-300 hover:text-amber-400' : 'text-stone-700 hover:text-amber-600'
                }`}
                title={language === 'de' ? 'Noten vergrößern (weniger Takte/Zeile)' : 'Zoom in (larger notes)'}
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoomOffset((z) => Math.min(2, z + 1))}
                disabled={measuresPerSystem >= 4}
                className={`p-1.5 border-l transition-colors disabled:opacity-35 ${
                  isDark
                    ? 'border-zinc-700 text-zinc-300 hover:text-amber-400'
                    : 'border-stone-300 text-stone-700 hover:text-amber-600'
                }`}
                title={language === 'de' ? 'Mehr Takte pro Zeile' : 'Zoom out (more measures/line)'}
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Fingering Toggle (1–5) */}
            {hasFingeringsInPiece && (
              <button
                type="button"
                onClick={toggleFingering}
                className={`px-2 py-1.5 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition-colors active:scale-95 ${
                  showFingering
                    ? isDark
                      ? 'border-sky-500/50 bg-sky-500/20 text-sky-300'
                      : 'border-sky-500/50 bg-sky-100 text-sky-800'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-800/80 text-zinc-400'
                    : 'border-stone-300 bg-stone-100 text-stone-600'
                }`}
                title={language === 'de' ? 'Fingersatz anzeigen/ausblenden' : 'Toggle fingerings (1–5)'}
              >
                <Hash className="w-3 h-3" />
                <span>1–5</span>
              </button>
            )}

            {/* Theme Toggle (Ivory vs OLED Dark) */}
            <button
              type="button"
              onClick={toggleTheme}
              className={`p-2 rounded-lg border transition-colors active:scale-95 ${
                isDark
                  ? 'border-zinc-700 bg-zinc-800/80 text-zinc-300 hover:text-amber-400'
                  : 'border-stone-300 bg-stone-100 text-stone-700 hover:text-amber-600'
              }`}
              title={isDark ? 'Switch to Ivory Parchment' : 'Switch to OLED Dark'}
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            {/* Jump to Start Measure */}
            <button
              type="button"
              onClick={() => {
                const targetMeas = isLooping && loopRange ? loopRange[0] : startMeasure
                const note = piece.notes.find((n) => n.measure >= targetMeas)
                onSeek(note ? note.startTime : 0)
              }}
              className={`p-2 rounded-lg border transition-colors active:scale-95 ${
                isDark
                  ? 'border-zinc-700 bg-zinc-800/80 text-zinc-300 hover:text-amber-400'
                  : 'border-stone-300 bg-stone-100 text-stone-700 hover:text-amber-600'
              }`}
              title={`Seek to start measure (M. ${isLooping && loopRange ? loopRange[0] : startMeasure})`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Classical Score Title Header */}
      <div
        className={`max-w-4xl mx-auto pt-3 pb-3 px-4 sm:px-8 border-b mb-2 ${
          isDark ? 'border-zinc-800/70' : 'border-stone-300/70'
        }`}
      >

        {/* Piece Title & Subtitle */}
        <div className="text-center mt-2.5 mb-1">
          <h1
            className="text-xl sm:text-3xl font-serif font-extrabold tracking-tight"
            style={{ color: inkColor }}
          >
            {piece.title}
          </h1>
          <p
            className={`text-xs sm:text-sm font-serif italic mt-0.5 ${
              isDark ? 'text-zinc-400' : 'text-stone-600'
            }`}
          >
            {piece.composer}
            {piece.opus ? ` • ${piece.opus}` : ''}
          </p>
        </div>

        {/* Initial Tempo, Key & Quick Tap Tip */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 text-[11px] font-serif font-semibold mt-2 px-1 ${
            isDark ? 'text-zinc-400' : 'text-stone-600'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <span className="font-sans font-bold">♩</span>
            <span>= {piece.tempoBpm || 80}</span>
            {piece.leftHandClef === 'treble' && (
              <span
                className={`ml-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-bold ${
                  isDark ? 'bg-sky-500/20 text-sky-300' : 'bg-sky-100 text-sky-800'
                }`}
              >
                {language === 'de' ? 'RH & LH: Violinschlüssel' : 'Both Staves: Treble Clef'}
              </span>
            )}
          </div>
          {onStartMeasureChange && (
            <span className={`text-[10px] font-sans ${isDark ? 'text-zinc-500' : 'text-stone-500'}`}>
              {language === 'de'
                ? 'Tipp: Auf Taktnummer tippen = ★ Start-Takt setzen'
                : 'Tip: Tap any measure # to set ★ Start Measure'}
            </span>
          )}
          <div>
            <span>{piece.key || 'C Major'}</span>
            <span className="mx-1.5">•</span>
            <span>
              {(() => {
                const ts = getTimeSignatureForMeasure(currentMeasure)
                return `${ts[0]}/${ts[1]}`
              })()}
            </span>
          </div>
        </div>
      </div>

      {/* 2. Grand Staff Multi-System Score Page */}
      <div className="max-w-4xl mx-auto px-2 sm:px-6 space-y-3">
        {systems.map((system) => {
          const isFirstSystem = system.systemIndex === 0
          const systemMeasures = system.measures
          const firstMeasInSystem = systemMeasures[0]
          const sysRightClef = getClefForMeasure(firstMeasInSystem, 'right')
          const sysLeftClef = getClefForMeasure(firstMeasInSystem, 'left')
          const ksCount = Math.max(sharpsCount, flatsCount)
          const ksStartX = 55
          const ksWidth = ksCount > 0 ? ksCount * 9 + 4 : 0
          const accoladeWidth = Math.max(
            isFirstSystem ? 92 : 70,
            ksStartX + ksWidth + (isFirstSystem ? 24 : 8)
          )
          const availableMeasureWidth = SYSTEM_WIDTH - accoladeWidth

          // Density-weighted measure widths so busy 16th/32nd bars breathe cleanly & sparse bars look balanced!
          const rawWeights = systemMeasures.map((mNum, mIdx) => {
            const notesInM = measuresMap.get(mNum) || []
            const slotSet = new Set<number>()
            notesInM.forEach((n) => slotSet.add(Math.round(n.startTime * 25)))
            const curTs = getTimeSignatureForMeasure(mNum)
            const prevTs = mNum > 1 ? getTimeSignatureForMeasure(mNum - 1) : curTs
            const meterChg = mNum > 1 && (curTs[0] !== prevTs[0] || curTs[1] !== prevTs[1])
            const rClef = getClefForMeasure(mNum, 'right')
            const lClef = getClefForMeasure(mNum, 'left')
            const prevR = mNum > 1 ? getClefForMeasure(mNum - 1, 'right') : rClef
            const prevL = mNum > 1 ? getClefForMeasure(mNum - 1, 'left') : lClef
            const clefChg = mIdx > 0 && (rClef !== prevR || lClef !== prevL)
            const densityWeight = Math.max(1.0, Math.pow(Math.max(1, slotSet.size), 0.58))
            const padBoost = (meterChg ? 0.35 : 0) + (clefChg ? 0.35 : 0)
            return Math.min(3.8, densityWeight + padBoost)
          })
          const sumWeights = rawWeights.reduce((a, b) => a + b, 0) || 1
          const measureWidths = rawWeights.map((w) => (w / sumWeights) * availableMeasureWidth)
          const measureStarts: number[] = []
          let accX = accoladeWidth
          for (let i = 0; i < systemMeasures.length; i++) {
            measureStarts.push(accX)
            accX += measureWidths[i]
          }

          // Pre-build EVERY measure's notation data BEFORE rendering so we can compute exact dynamic SVG height!
          let minSystemY = TREBLE_TOP_Y - 56
          let maxSystemY = BASS_BOTTOM_Y + 20
          let anyPedalInSystem = false

          const builtMeasures = systemMeasures.map((mNum, mIdx) => {
            const mStartX = measureStarts[mIdx]
            const measureWidth = measureWidths[mIdx]
            const mEndX = mStartX + measureWidth
            const isCurrent = mNum === currentMeasure
            const notesInMeasure = measuresMap.get(mNum) || []
            const pedalsInMeasure = pedalsMap.get(mNum) || []
            if (pedalsInMeasure.length > 0) anyPedalInSystem = true
            const isLastOfPiece = mNum === maxMeasure

            const rightClef = getClefForMeasure(mNum, 'right')
            const leftClef = getClefForMeasure(mNum, 'left')
            const prevRightClef = mNum > 1 ? getClefForMeasure(mNum - 1, 'right') : rightClef
            const prevLeftClef = mNum > 1 ? getClefForMeasure(mNum - 1, 'left') : leftClef
            const showRightClefChange = mIdx > 0 && rightClef !== prevRightClef
            const showLeftClefChange = mIdx > 0 && leftClef !== prevLeftClef

            const curTs = getTimeSignatureForMeasure(mNum)
            const prevTs = mNum > 1 ? getTimeSignatureForMeasure(mNum - 1) : curTs
            const showMeterChange =
              mNum > 1 && (curTs[0] !== prevTs[0] || curTs[1] !== prevTs[1])

            const sortedNotes = [...notesInMeasure].sort(
              (a, b) => a.startTime - b.startTime || a.midi - b.midi
            )
            const nextMeasureNotes = measuresMap.get(mNum + 1)
            const nominalBeats = curTs[0] || 4
            const beatScaleFactor = 4 / (curTs[1] || 4) // 1 for x/4, 0.5 for x/8, 2 for x/2
            const quarterBeatsInBar = getQuarterBeatsPerMeasure(mNum)
            const inferredSecPerQuarter = piece.tempoBpm > 0 ? 60 / piece.tempoBpm : 0.6

            // Estimate true beat-1 start time of this measure for accurate playhead sweeping
            const firstNoteBeatOffsetSec =
              sortedNotes[0] && typeof sortedNotes[0].beat === 'number' && sortedNotes[0].beat > 1
                ? (sortedNotes[0].beat - 1) * beatScaleFactor * inferredSecPerQuarter
                : 0
            const mStartTime = Math.max(0, (sortedNotes[0]?.startTime ?? (mNum - 1) * 2.0) - firstNoteBeatOffsetSec)
            const naturalEnd = sortedNotes.length
              ? Math.max(...sortedNotes.map((n) => n.startTime + (n.duration || 0.4)))
              : mStartTime + quarterBeatsInBar * inferredSecPerQuarter
            const nextStart = measureStartTimes.get(mNum + 1)
            const mEndTime =
              nextStart !== undefined && nextStart > mStartTime + 0.1
                ? nextStart
                : Math.max(naturalEnd, mStartTime + quarterBeatsInBar * inferredSecPerQuarter)
            const mDuration = Math.max(0.25, mEndTime - mStartTime)

            // Automatic 8va detection for extreme high right-hand passages (e.g. D7/E7 in HTTYD M.8-11, La Campanella!)
            const rhNotesRaw = sortedNotes.filter((n) => n.hand !== 'left')
            const maxRhStep = rhNotesRaw.reduce((mx, n) => {
              const p = parseNotePitchForKey(n.noteName, n.midi, keySignatureMap, preferFlats, keyLower)
              return Math.max(mx, p.step)
            }, -99)
            const minRhStep = rhNotesRaw.reduce((mn, n) => {
              const p = parseNotePitchForKey(n.noteName, n.midi, keySignatureMap, preferFlats, keyLower)
              return Math.min(mn, p.step)
            }, 99)
            // Engage 8va whenever treble reaches A6+ (step >= 19, 5+ ledger lines!) OR sustained high passage >= G6
            const useRight8va =
              rightClef === 'treble' &&
              rhNotesRaw.length > 0 &&
              (maxRhStep >= 19 || (maxRhStep >= 17 && minRhStep >= 4))

            const extraLeftPad =
              (showMeterChange ? 22 : 0) + (showRightClefChange || showLeftClefChange ? 24 : 0)
            const innerPaddingLeft = 20 + extraLeftPad
            const innerPaddingRight = 16
            const usableMeasureWidth = Math.max(
              38,
              measureWidth - innerPaddingLeft - innerPaddingRight
            )

            // 1. Unified Time-Aligned Columns (35ms cluster window)
            const colMap = new Map<
              number,
              { tKey: number; startTime: number; beat: number; right: NoteEvent[]; left: NoteEvent[]; x: number }
            >()
            sortedNotes.forEach((n) => {
              const clusterKey = Math.round(n.startTime * 28) / 28
              if (!colMap.has(clusterKey)) {
                const beatEst =
                  typeof n.beat === 'number' && n.beat >= 1 && n.beat < nominalBeats + 1
                    ? n.beat
                    : 1 + Math.min(nominalBeats - 0.08, Math.max(0, ((n.startTime - mStartTime) / mDuration) * nominalBeats))
                colMap.set(clusterKey, {
                  tKey: clusterKey,
                  startTime: n.startTime,
                  beat: beatEst,
                  right: [],
                  left: [],
                  x: 0,
                })
              }
              const col = colMap.get(clusterKey)!
              if (n.hand === 'left') col.left.push(n)
              else col.right.push(n)
            })

            const columns = Array.from(colMap.values()).sort((a, b) => a.startTime - b.startTime)

            // Proportional horizontal beat positioning
            columns.forEach((col) => {
              const beatOffset = Math.max(0, col.beat - 1)
              const ratio = Math.min(0.92, beatOffset / Math.max(1, nominalBeats))
              col.x = mStartX + innerPaddingLeft + ratio * usableMeasureWidth
            })

            // Enforce minimum column spacing to eliminate notehead collisions
            if (columns.length > 1) {
              const minSpacing = Math.min(22, usableMeasureWidth / Math.max(columns.length, 1))
              for (let i = 1; i < columns.length; i++) {
                if (columns[i].x < columns[i - 1].x + minSpacing) {
                  columns[i].x = columns[i - 1].x + minSpacing
                }
              }
              const lastCol = columns[columns.length - 1]
              const maxAllowedX = mEndX - innerPaddingRight
              if (lastCol.x > maxAllowedX) {
                const firstX = columns[0].x
                const span = lastCol.x - firstX
                const targetSpan = maxAllowedX - firstX
                if (span > 0 && targetSpan > 0) {
                  const factor = targetSpan / span
                  for (let i = 1; i < columns.length; i++) {
                    columns[i].x = firstX + (columns[i].x - firstX) * factor
                  }
                }
              }
            }

            // Resolve note rhythm clamped cleanly to remaining beats inside the bar + detect barline ties
            const resolveNoteRhythm = (n: NoteEvent, colBeat: number): { shape: RhythmShape; tiedForward: boolean } => {
              const rawBeats =
                typeof n.durationBeats === 'number' && n.durationBeats > 0
                  ? n.durationBeats
                  : (n.duration || 0.3) / inferredSecPerQuarter
              const remainingQuarterBeats = Math.max(
                0.125,
                quarterBeatsInBar - Math.max(0, colBeat - 1) * beatScaleFactor
              )
              const overflowsBar = rawBeats > remainingQuarterBeats + 0.35
              const nextHasSamePitch = Boolean(
                overflowsBar &&
                  nextMeasureNotes?.some(
                    (nn) =>
                      nn.midi === n.midi &&
                      nn.hand === n.hand &&
                      (nn.beat === undefined || nn.beat <= 1.25)
                  )
              )
              const clampedBeats = Math.min(rawBeats, remainingQuarterBeats + 0.05)
              return {
                shape: classifyRhythm(clampedBeats),
                tiedForward: overflowsBar && (nextHasSamePitch || rawBeats >= remainingQuarterBeats + 0.75),
              }
            }

            // 2. Build Voice Clusters per Staff with Key-Aware Enharmonics, True Voice-1-High / Voice-2-Low,
            //    Never Mixing Hollow & Solid Heads on One Stem, Second-Interval Displacement & Staggered Accidentals!
            const buildStaffClusters = (hand: 'right' | 'left', clef: ClefType) => {
              const topY = hand === 'right' ? TREBLE_TOP_Y : BASS_TOP_Y
              const middleLineY = topY + LINE_SPACING * 2
              const octaveShiftSteps = hand === 'right' && useRight8va ? -7 : 0
              const measureAccState = new Map<string, '#' | 'b' | ''>()
              const staffNotesAll = sortedNotes.filter((n) => (hand === 'left' ? n.hand === 'left' : n.hand !== 'left'))

              // Check if multi-voice is present and verify Voice 1 = higher pitch, Voice 2 = lower pitch!
              const explicitMultiVoice = staffNotesAll.some((n) => n.voice === 2)
              let flipExplicitVoices = false
              if (explicitMultiVoice) {
                const v1Notes = staffNotesAll.filter((n) => n.voice !== 2)
                const v2Notes = staffNotesAll.filter((n) => n.voice === 2)
                if (v1Notes.length > 0 && v2Notes.length > 0) {
                  const avg1 = v1Notes.reduce((s, n) => s + n.midi, 0) / v1Notes.length
                  const avg2 = v2Notes.reduce((s, n) => s + n.midi, 0) / v2Notes.length
                  if (avg1 < avg2 - 1) flipExplicitVoices = true
                }
              }

              const isHandActive = handMode === 'both' || handMode === hand
              const clusters: VoiceCluster[] = []

              columns.forEach((col, colIndex) => {
                const handNotes = hand === 'right' ? col.right : col.left
                if (handNotes.length === 0) return

                const voiceGroups = new Map<1 | 2, NoteEvent[]>()
                if (explicitMultiVoice) {
                  handNotes.forEach((n) => {
                    const rawV: 1 | 2 = n.voice === 2 ? 2 : 1
                    const v: 1 | 2 = flipExplicitVoices ? (rawV === 1 ? 2 : 1) : rawV
                    if (!voiceGroups.has(v)) voiceGroups.set(v, [])
                    voiceGroups.get(v)!.push(n)
                  })
                } else {
                  // Auto-split polyphonic chords when hollow (half/whole) & filled (quarter/8th/16th) notes occur together!
                  const resolved = handNotes.map((n) => resolveNoteRhythm(n, col.beat).shape)
                  const hasHollow = resolved.some((r) => r.hollow)
                  const hasSolid = resolved.some((r) => !r.hollow)
                  if (handNotes.length >= 2 && hasHollow && hasSolid) {
                    const hollowAvg =
                      handNotes
                        .filter((_, i) => resolved[i].hollow)
                        .reduce((s, n) => s + n.midi, 0) / resolved.filter((r) => r.hollow).length
                    const solidAvg =
                      handNotes
                        .filter((_, i) => !resolved[i].hollow)
                        .reduce((s, n) => s + n.midi, 0) / resolved.filter((r) => !r.hollow).length
                    const hollowIsUpper = hollowAvg >= solidAvg
                    handNotes.forEach((n, idx) => {
                      const v: 1 | 2 = resolved[idx].hollow
                        ? hollowIsUpper
                          ? 1
                          : 2
                        : hollowIsUpper
                        ? 2
                        : 1
                      if (!voiceGroups.has(v)) voiceGroups.set(v, [])
                      voiceGroups.get(v)!.push(n)
                    })
                  } else {
                    voiceGroups.set(1, handNotes)
                  }
                }

                // Further guard: never let a single voice cluster mix hollow & solid noteheads on the same stem
                const sanitizedGroups = new Map<1 | 2, NoteEvent[]>()
                voiceGroups.forEach((vNotes, v) => {
                  if (voiceGroups.size === 1 && vNotes.length >= 2) {
                    const shapes = vNotes.map((n) => resolveNoteRhythm(n, col.beat).shape)
                    const hasH = shapes.some((r) => r.hollow)
                    const hasS = shapes.some((r) => !r.hollow)
                    if (hasH && hasS) {
                      const hollowNotes = vNotes.filter((_, i) => shapes[i].hollow)
                      const solidNotes = vNotes.filter((_, i) => !shapes[i].hollow)
                      const hAvg = hollowNotes.reduce((s, n) => s + n.midi, 0) / hollowNotes.length
                      const sAvg = solidNotes.reduce((s, n) => s + n.midi, 0) / solidNotes.length
                      sanitizedGroups.set(1, hAvg >= sAvg ? hollowNotes : solidNotes)
                      sanitizedGroups.set(2, hAvg >= sAvg ? solidNotes : hollowNotes)
                      return
                    }
                  }
                  sanitizedGroups.set(v, vNotes)
                })

                const hasTwoVoicesHere = explicitMultiVoice || sanitizedGroups.size > 1

                sanitizedGroups.forEach((vNotes, voice) => {
                  const parsed = vNotes
                    .map((n) => {
                      const p = parseNotePitchForKey(n.noteName, n.midi, keySignatureMap, preferFlats, keyLower)
                      const visualStep = p.step + octaveShiftSteps
                      const y = getStepY(visualStep, hand, clef)
                      const { shape: rhythm, tiedForward } = resolveNoteRhythm(n, col.beat)
                      return { note: n, parsed: p, visualStep, y, rhythm, tiedForward }
                    })
                    .sort((a, b) => a.visualStep - b.visualStep)

                  // Dominant cluster rhythm (all notes on a shared stem share identical head/beam type!)
                  const sortedRhythms = [...parsed].sort((a, b) => a.rhythm.beats - b.rhythm.beats)
                  const clusterRhythm = sortedRhythms[0].rhythm

                  const highestY = Math.min(...parsed.map((p) => p.y))
                  const lowestY = Math.max(...parsed.map((p) => p.y))

                  let isStemUp: boolean
                  if (hasTwoVoicesHere) {
                    isStemUp = voice === 1
                  } else {
                    const distAbove = middleLineY - highestY
                    const distBelow = lowestY - middleLineY
                    isStemUp = distBelow >= distAbove
                  }

                  // Second-interval notehead displacement
                  const positioned: PositionedNote[] = []
                  let prevDisplaced = false
                  const orderedForSeconds = isStemUp ? parsed : [...parsed].reverse()
                  const displacementMap = new Map<string, number>()

                  for (let i = 0; i < orderedForSeconds.length; i++) {
                    const cur = orderedForSeconds[i]
                    let xOff = 0
                    if (i > 0) {
                      const prev = orderedForSeconds[i - 1]
                      if (Math.abs(cur.visualStep - prev.visualStep) <= 1 && !prevDisplaced) {
                        xOff = isStemUp ? 9.4 : -9.4
                        prevDisplaced = true
                      } else {
                        prevDisplaced = false
                      }
                    }
                    displacementMap.set(cur.note.id, xOff)
                  }

                  // Stagger vector accidentals cleanly horizontally if vertical distance < 13px
                  const placedAccY: { y: number; slot: number }[] = []
                  const topToBottom = [...parsed].sort((a, b) => a.y - b.y)
                  const accInfoMap = new Map<string, { sym: '#' | 'b' | 'n' | null; xOff: number }>()

                  for (const item of topToBottom) {
                    const stateKey = `${item.parsed.letter}:${item.parsed.octave}`
                    const activeAcc = measureAccState.has(stateKey)
                      ? measureAccState.get(stateKey)!
                      : keySignatureMap[item.parsed.letter] ?? ''
                    let sym: '#' | 'b' | 'n' | null = null
                    if (item.parsed.accidental !== activeAcc) {
                      if (item.parsed.accidental === '#') sym = '#'
                      else if (item.parsed.accidental === 'b') sym = 'b'
                      else sym = 'n'
                      measureAccState.set(stateKey, item.parsed.accidental)
                    }
                    let accXOff = 0
                    if (sym) {
                      let slot = 0
                      while (placedAccY.some((p) => p.slot === slot && Math.abs(p.y - item.y) < 13)) {
                        slot++
                      }
                      placedAccY.push({ y: item.y, slot })
                      const displacedLeftExtra = (displacementMap.get(item.note.id) || 0) < 0 ? -9.5 : 0
                      accXOff = -11.5 - slot * 8.6 + displacedLeftExtra
                    }
                    accInfoMap.set(item.note.id, { sym, xOff: accXOff })
                  }

                  for (const item of parsed) {
                    const acc = accInfoMap.get(item.note.id) || { sym: null, xOff: 0 }
                    positioned.push({
                      note: item.note,
                      step: item.visualStep,
                      y: item.y,
                      xOffset: displacementMap.get(item.note.id) || 0,
                      accidental: acc.sym,
                      accidentalXOffset: acc.xOff,
                      rhythm: clusterRhythm, // Consistent head/dot shape across shared stem!
                      tiedForward: item.tiedForward,
                    })
                  }

                  const isExpected =
                    isHandActive &&
                    isWaitMode &&
                    expectedTargetTime !== null &&
                    expectedNotes.length > 0 &&
                    vNotes.some((n) => expectedNotes.includes(n.midi)) &&
                    Math.abs(col.startTime - expectedTargetTime) < 0.045

                  // Scoped strictly to playback window so pressing C4 NEVER lights up every C4 in the whole score!
                  const isSounding =
                    isHandActive &&
                    vNotes.some((n) => {
                      const inPlaySpan =
                        currentTime >= n.startTime - 0.02 &&
                        currentTime <= n.startTime + Math.max(0.18, n.duration)
                      const pressedNow =
                        Boolean(activeNotes && activeNotes.has(n.midi)) &&
                        Math.abs(n.startTime - currentTime) < 0.85
                      return inPlaySpan || pressedNow
                    })

                  const color = isExpected ? '#f59e0b' : isSounding ? '#10b981' : inkColor
                  const stemX = isStemUp ? col.x + 4.9 : col.x - 4.9
                  const stemStartY = isStemUp ? lowestY : highestY
                  const stemLen = hasTwoVoicesHere ? 23 : 27
                  const stemEndY = isStemUp ? highestY - stemLen : lowestY + stemLen

                  clusters.push({
                    colIndex,
                    tKey: col.tKey,
                    startTime: col.startTime,
                    beat: col.beat,
                    x: col.x,
                    voice,
                    hand,
                    clef,
                    notes: positioned,
                    rhythm: clusterRhythm,
                    isStemUp,
                    stemX,
                    stemStartY,
                    stemEndY,
                    highestY,
                    lowestY,
                    isTriplet: vNotes.some((n) => Boolean(n.isTriplet)),
                    isExpected,
                    isSounding,
                    color,
                  })
                })
              })

              // 3. Build Horizontal Beam Groups
              const beamGroups: BeamGroup[] = []
              const beamedClusterIds = new Set<string>()
              const cKey = (c: VoiceCluster) => `${c.hand}-${c.voice}-${c.tKey}`

              for (const v of [1, 2] as const) {
                const vClusters = clusters.filter((c) => c.voice === v)
                let currentRun: VoiceCluster[] = []

                const flushRun = () => {
                  if (currentRun.length >= 2) {
                    const groupHigh = Math.min(...currentRun.map((c) => c.highestY))
                    const groupLow = Math.max(...currentRun.map((c) => c.lowestY))
                    const hasOtherVoice = clusters.some((c) => c.voice !== v)
                    const sharedStemUp = hasOtherVoice
                      ? v === 1
                      : groupLow - middleLineY >= middleLineY - groupHigh

                    const maxBeams = Math.max(...currentRun.map((c) => c.rhythm.beams))
                    const stemLen = maxBeams >= 2 ? 28 : 25

                    currentRun.forEach((c) => {
                      c.isStemUp = sharedStemUp
                      c.stemX = sharedStemUp ? c.x + 4.9 : c.x - 4.9
                      c.stemStartY = sharedStemUp ? c.lowestY : c.highestY
                    })

                    const first = currentRun[0]
                    const last = currentRun[currentRun.length - 1]
                    const rawYStart = sharedStemUp ? first.highestY - stemLen : first.lowestY + stemLen
                    const rawYEnd = sharedStemUp ? last.highestY - stemLen : last.lowestY + stemLen
                    const slope = Math.max(-10, Math.min(10, rawYEnd - rawYStart))
                    let yStart = rawYStart
                    let yEnd = rawYStart + slope

                    const dxTotal = Math.max(1, last.stemX - first.stemX)
                    for (const c of currentRun) {
                      const frac = (c.stemX - first.stemX) / dxTotal
                      const beamAtX = yStart + frac * (yEnd - yStart)
                      if (sharedStemUp) {
                        const needed = c.highestY - 17
                        if (beamAtX > needed) {
                          const shift = beamAtX - needed
                          yStart -= shift
                          yEnd -= shift
                        }
                      } else {
                        const needed = c.lowestY + 17
                        if (beamAtX < needed) {
                          const shift = needed - beamAtX
                          yStart += shift
                          yEnd += shift
                        }
                      }
                    }

                    currentRun.forEach((c) => {
                      const frac = (c.stemX - first.stemX) / dxTotal
                      c.stemEndY = yStart + frac * (yEnd - yStart)
                      beamedClusterIds.add(cKey(c))
                    })

                    const anyExpected = currentRun.some((c) => c.isExpected)
                    const anySounding = currentRun.some((c) => c.isSounding)
                    const beamColor = anyExpected ? '#f59e0b' : anySounding ? '#10b981' : inkColor

                    beamGroups.push({
                      clusters: [...currentRun],
                      isStemUp: sharedStemUp,
                      maxBeams,
                      isTriplet: currentRun.length === 3 && currentRun.some((c) => c.isTriplet),
                      yStart,
                      yEnd,
                      color: beamColor,
                    })
                  }
                  currentRun = []
                }

                // Standard beat-group boundaries: 2 beats in 4/4, 3 in 6/4 or 3/8 or 6/8, 1 in 2/4
                const groupSizeBeats =
                  curTs[0] === 6 || curTs[0] === 3 ? 3 : curTs[0] === 2 && curTs[1] === 4 ? 1 : 2

                for (const c of vClusters) {
                  if (c.rhythm.beams === 0) {
                    flushRun()
                    continue
                  }
                  if (currentRun.length > 0) {
                    const prev = currentRun[currentRun.length - 1]
                    const prevGroup = Math.floor((prev.beat - 0.99) / groupSizeBeats)
                    const curGroup = Math.floor((c.beat - 0.99) / groupSizeBeats)
                    const beatGap = c.beat - prev.beat
                    if (
                      curGroup !== prevGroup ||
                      beatGap > 1.15 ||
                      prev.isTriplet !== c.isTriplet ||
                      (c.isTriplet && currentRun.length >= 3)
                    ) {
                      flushRun()
                    }
                  }
                  currentRun.push(c)
                }
                flushRun()
              }

              // 4. Clean Engraved Rests (NEVER overlaps notes, NEVER puts a whole rest on a non-empty pickup bar!)
              const rests: MeasureRest[] = []
              const handClusterXs = clusters.map((c) => c.x)
              const hasCollisionAtX = (rx: number) => handClusterXs.some((cx) => Math.abs(cx - rx) < 13)

              if (notesInMeasure.length > 0) {
                if (staffNotesAll.length === 0) {
                  // Truly empty hand for the whole bar (skip on 1/4 pickup bar)
                  if (nominalBeats >= 2) {
                    rests.push({
                      beat: 1,
                      durationBeats: nominalBeats,
                      kind: 'whole',
                      x: mStartX + innerPaddingLeft + usableMeasureWidth * 0.45,
                      hand,
                    })
                  }
                } else {
                  const firstBeat = Math.min(...staffNotesAll.map((n) => Math.max(1, n.beat || 1)))
                  // Handle partial-beat opening rest (e.g. beat 1.5 in HTTYD 1/4 pickup -> clean eighth rest!)
                  if (firstBeat >= 1.35 && firstBeat < 1.85) {
                    const rx = mStartX + innerPaddingLeft
                    if (!hasCollisionAtX(rx)) {
                      rests.push({ beat: 1, durationBeats: 0.5, kind: 'eighth', x: rx, hand })
                    }
                  } else if (curTs[1] === 4 && nominalBeats >= 2) {
                    const intervals = staffNotesAll.map((n) => {
                      const bStart = Math.max(1, n.beat || 1)
                      const bDur = resolveNoteRhythm(n, bStart).shape.beats / beatScaleFactor
                      return [bStart, bStart + bDur] as [number, number]
                    })

                    let b = 1
                    while (b <= nominalBeats) {
                      // A beat is covered if ANY note overlaps [b, b + 0.85) — prevents bogus quarter rests on triplet upbeats!
                      const covered = intervals.some(([s, e]) => s < b + 0.85 && e > b + 0.12)
                      if (!covered) {
                        let span = 1
                        while (
                          b + span <= nominalBeats &&
                          !intervals.some(([s, e]) => s < b + span + 0.85 && e > b + span + 0.12)
                        ) {
                          span++
                        }
                        const halfBar = nominalBeats === 6 ? 4 : 3
                        let rem = span
                        let cursor = b
                        while (rem > 0) {
                          if (rem >= 2 && (cursor === 1 || cursor === halfBar)) {
                            const rx = mStartX + innerPaddingLeft + ((cursor - 1) / nominalBeats) * usableMeasureWidth
                            if (!hasCollisionAtX(rx)) {
                              rests.push({ beat: cursor, durationBeats: 2, kind: 'half', x: rx, hand })
                            }
                            cursor += 2
                            rem -= 2
                          } else {
                            const nearbyCol = columns.find((col) => Math.abs(col.beat - cursor) < 0.15)
                            const rx = nearbyCol
                              ? nearbyCol.x
                              : mStartX + innerPaddingLeft + Math.min(0.9, (cursor - 1) / nominalBeats) * usableMeasureWidth
                            if (!hasCollisionAtX(rx)) {
                              rests.push({ beat: cursor, durationBeats: 1, kind: 'quarter', x: rx, hand })
                            }
                            cursor += 1
                            rem -= 1
                          }
                        }
                        b += span
                      } else {
                        b += 1
                      }
                    }
                  }
                }
              }

              // Track vertical extremes so dynamic viewBox NEVER clips high/low notes, beams, or fingerings
              for (const c of clusters) {
                minSystemY = Math.min(minSystemY, c.highestY - 12)
                maxSystemY = Math.max(maxSystemY, c.lowestY + 12)
                if (c.rhythm.hasStem) {
                  minSystemY = Math.min(minSystemY, c.stemEndY - 8)
                  maxSystemY = Math.max(maxSystemY, c.stemEndY + 8)
                }
                if (showFingering && c.notes.some((pn) => pn.note.finger)) {
                  if (hand === 'right') minSystemY = Math.min(minSystemY, c.highestY - 22)
                  else maxSystemY = Math.max(maxSystemY, c.lowestY + 22)
                }
              }
              for (const bg of beamGroups) {
                minSystemY = Math.min(minSystemY, bg.yStart - 10, bg.yEnd - 10)
                maxSystemY = Math.max(maxSystemY, bg.yStart + 10, bg.yEnd + 10)
              }

              return { clusters, beamGroups, beamedClusterIds, rests, isHandActive }
            }

            const rhData = buildStaffClusters('right', rightClef)
            const lhData = buildStaffClusters('left', leftClef)

            if (useRight8va) {
              minSystemY = Math.min(minSystemY, TREBLE_TOP_Y - 40)
            }

            const playheadRatio = Math.max(0, Math.min(1, (currentTime - mStartTime) / mDuration))
            const playheadX = mStartX + innerPaddingLeft + playheadRatio * usableMeasureWidth

            return {
              mNum,
              mIdx,
              mStartX,
              mEndX,
              measureWidth,
              isCurrent,
              sortedNotes,
              pedalsInMeasure,
              isLastOfPiece,
              rightClef,
              leftClef,
              showRightClefChange,
              showLeftClefChange,
              curTs,
              showMeterChange,
              columns,
              rhData,
              lhData,
              useRight8va,
              playheadX,
              marking: piece.measureMarkings?.[mNum],
            }
          })

          // Compute exact dynamic vertical viewBox bounds for this system (ZERO clipping, ZERO Pedal collisions!)
          const svgMinY = Math.min(0, Math.floor(minSystemY - 10))
          const dynamicPedalY = Math.max(BASS_BOTTOM_Y + 28, Math.ceil(maxSystemY + 12))
          const svgMaxY = anyPedalInSystem
            ? dynamicPedalY + 20
            : Math.max(BASS_BOTTOM_Y + 26, Math.ceil(maxSystemY + 16))
          const svgHeight = svgMaxY - svgMinY

          return (
            <div
              key={`system-${system.systemIndex}`}
              data-system={system.systemIndex}
              className={`relative rounded-xl transition-all duration-200 overflow-hidden ${
                systemMeasures.includes(currentMeasure)
                  ? isDark
                    ? 'ring-1 ring-amber-500/40 bg-zinc-900/30'
                    : 'ring-1 ring-amber-500/30 bg-amber-500/[0.02]'
                  : ''
              }`}
            >
              <svg
                viewBox={`0 ${svgMinY} ${SYSTEM_WIDTH} ${svgHeight}`}
                className="w-full h-auto block select-none"
                style={{ filter: isDark ? 'drop-shadow(0 2px 8px rgba(0,0,0,0.5))' : 'none' }}
              >
                {/* --- A. ACCOLADE BRACE & CALIBRATED SMuFL CLEFS --- */}
                <path
                  d={`M 14 ${TREBLE_TOP_Y} C 4 ${TREBLE_TOP_Y + 22}, 4 ${INTER_STAFF_MID_Y - 12}, 0 ${INTER_STAFF_MID_Y} C 4 ${INTER_STAFF_MID_Y + 12}, 4 ${BASS_BOTTOM_Y - 22}, 14 ${BASS_BOTTOM_Y}`}
                  fill="none"
                  stroke={inkColor}
                  strokeWidth="2.2"
                />
                <line
                  x1="16"
                  y1={TREBLE_TOP_Y}
                  x2="16"
                  y2={BASS_BOTTOM_Y}
                  stroke={inkColor}
                  strokeWidth="1.6"
                />

                {/* Upper Staff Clef */}
                {sysRightClef === 'treble' ? (
                  <TrebleClefGlyph x={20} topY={TREBLE_TOP_Y} color={inkColor} />
                ) : (
                  <BassClefGlyph x={20} topY={TREBLE_TOP_Y} color={inkColor} />
                )}

                {/* Lower Staff Clef */}
                {sysLeftClef === 'treble' ? (
                  <TrebleClefGlyph x={20} topY={BASS_TOP_Y} color={inkColor} />
                ) : (
                  <BassClefGlyph x={20} topY={BASS_TOP_Y} color={inkColor} />
                )}

                {/* Mathematically aligned Vector Key Signatures */}
                {renderKeySignature('right', sysRightClef, ksStartX)}
                {renderKeySignature('left', sysLeftClef, ksStartX)}

                {/* Initial Time Signature on First System */}
                {isFirstSystem && (() => {
                  const ts = getTimeSignatureForMeasure(1)
                  return (
                    <g fill={inkColor} fontFamily="serif" fontWeight="900" fontSize="16" textAnchor="middle">
                      <text x={accoladeWidth - 11} y={TREBLE_TOP_Y + LINE_SPACING * 1.7}>
                        {ts[0]}
                      </text>
                      <text x={accoladeWidth - 11} y={TREBLE_TOP_Y + LINE_SPACING * 3.7}>
                        {ts[1]}
                      </text>
                      <text x={accoladeWidth - 11} y={BASS_TOP_Y + LINE_SPACING * 1.7}>
                        {ts[0]}
                      </text>
                      <text x={accoladeWidth - 11} y={BASS_TOP_Y + LINE_SPACING * 3.7}>
                        {ts[1]}
                      </text>
                    </g>
                  )
                })()}

                {/* Continuous Grand Staff Lines */}
                {[0, 1, 2, 3, 4].map((i) => (
                  <React.Fragment key={`staff-lines-${i}`}>
                    <line
                      x1="16"
                      y1={TREBLE_TOP_Y + i * LINE_SPACING}
                      x2={SYSTEM_WIDTH}
                      y2={TREBLE_TOP_Y + i * LINE_SPACING}
                      stroke={staveLineColor}
                      strokeWidth="1.2"
                      opacity={handMode === 'left' ? 0.45 : 1}
                    />
                    <line
                      x1="16"
                      y1={BASS_TOP_Y + i * LINE_SPACING}
                      x2={SYSTEM_WIDTH}
                      y2={BASS_TOP_Y + i * LINE_SPACING}
                      stroke={staveLineColor}
                      strokeWidth="1.2"
                      opacity={handMode === 'right' ? 0.45 : 1}
                    />
                  </React.Fragment>
                ))}

                {/* --- B. MEASURES & ENGRAVED NOTATION --- */}
                {builtMeasures.map((m) => {
                  const {
                    mNum,
                    mStartX,
                    mEndX,
                    measureWidth,
                    isCurrent,
                    sortedNotes,
                    pedalsInMeasure,
                    isLastOfPiece,
                    rightClef,
                    leftClef,
                    showRightClefChange,
                    showLeftClefChange,
                    curTs,
                    showMeterChange,
                    columns,
                    rhData,
                    lhData,
                    useRight8va,
                    playheadX,
                    marking,
                  } = m

                  const renderStaffLayer = (data: typeof rhData, hand: 'right' | 'left') => {
                    const topY = hand === 'right' ? TREBLE_TOP_Y : BASS_TOP_Y
                    const midLineY = topY + LINE_SPACING * 2
                    const cKey = (c: VoiceCluster) => `${c.hand}-${c.voice}-${c.tKey}`

                    return (
                      <g opacity={data.isHandActive ? 1 : 0.28}>
                        {/* Rests */}
                        {data.rests.map((rest, rIdx) => (
                          <g key={`rest-${hand}-${mNum}-${rIdx}`} transform={`translate(${rest.x}, ${midLineY})`}>
                            {rest.kind === 'whole' && (
                              <rect x="-5.5" y={-LINE_SPACING} width="11" height="4.5" fill={inkColor} />
                            )}
                            {rest.kind === 'half' && (
                              <rect x="-5.5" y="-4.5" width="11" height="4.5" fill={inkColor} />
                            )}
                            {rest.kind === 'quarter' && <path d={QUARTER_REST_PATH} fill={inkColor} />}
                            {rest.kind === 'eighth' && (
                              <g fill={inkColor} stroke={inkColor} strokeWidth="1.4">
                                <circle cx="-2" cy="-3" r="2.2" />
                                <path d="M 0 -2 Q 3 -1 3.5 -4 L -1 9" fill="none" />
                              </g>
                            )}
                          </g>
                        ))}

                        {/* Horizontal Beams (Primary + Secondary 16th/32nd Beams + Triplet '3') */}
                        {data.beamGroups.map((bg, bgIdx) => {
                          const first = bg.clusters[0]
                          const last = bg.clusters[bg.clusters.length - 1]
                          const dir = bg.isStemUp ? 1 : -1
                          const dxTotal = Math.max(1, last.stemX - first.stemX)
                          const beamYAt = (xPos: number) =>
                            bg.yStart + ((xPos - first.stemX) / dxTotal) * (bg.yEnd - bg.yStart)

                          const secondaryBeams: { x1: number; y1: number; x2: number; y2: number; level: number }[] = []
                          for (let level = 2; level <= bg.maxBeams; level++) {
                            let segStart = -1
                            for (let i = 0; i < bg.clusters.length; i++) {
                              const hasLvl = bg.clusters[i].rhythm.beams >= level
                              if (hasLvl && segStart === -1) segStart = i
                              if ((!hasLvl || i === bg.clusters.length - 1) && segStart !== -1) {
                                const segEnd = hasLvl ? i : i - 1
                                const offset = dir * (level - 1) * 5.2
                                if (segStart === segEnd) {
                                  const c = bg.clusters[segStart]
                                  const stubDir = segStart === bg.clusters.length - 1 ? -1 : 1
                                  const x1 = c.stemX
                                  const x2 = c.stemX + stubDir * 8.5
                                  secondaryBeams.push({
                                    x1,
                                    y1: beamYAt(x1) + offset,
                                    x2,
                                    y2: beamYAt(x2) + offset,
                                    level,
                                  })
                                } else {
                                  const c1 = bg.clusters[segStart]
                                  const c2 = bg.clusters[segEnd]
                                  secondaryBeams.push({
                                    x1: c1.stemX,
                                    y1: beamYAt(c1.stemX) + offset,
                                    x2: c2.stemX,
                                    y2: beamYAt(c2.stemX) + offset,
                                    level,
                                  })
                                }
                                segStart = -1
                              }
                            }
                          }

                          const midX = (first.stemX + last.stemX) / 2
                          const midBeamY = (bg.yStart + bg.yEnd) / 2

                          return (
                            <g key={`beam-${hand}-${mNum}-${bgIdx}`}>
                              <line
                                x1={first.stemX - 0.6}
                                y1={bg.yStart}
                                x2={last.stemX + 0.6}
                                y2={bg.yEnd}
                                stroke={bg.color}
                                strokeWidth="3.5"
                                strokeLinecap="butt"
                              />
                              {secondaryBeams.map((sb, sIdx) => (
                                <line
                                  key={`sbeam-${sIdx}`}
                                  x1={sb.x1}
                                  y1={sb.y1}
                                  x2={sb.x2}
                                  y2={sb.y2}
                                  stroke={bg.color}
                                  strokeWidth="2.8"
                                  strokeLinecap="butt"
                                />
                              ))}
                              {bg.isTriplet && (
                                <text
                                  x={midX}
                                  y={bg.isStemUp ? midBeamY - 7 : midBeamY + 14}
                                  fontSize="9.5"
                                  fontFamily="serif"
                                  fontStyle="italic"
                                  fontWeight="bold"
                                  fill={bg.color}
                                  textAnchor="middle"
                                >
                                  3
                                </text>
                              )}
                            </g>
                          )
                        })}

                        {/* Voice Clusters */}
                        {data.clusters.map((cluster) => {
                          const isBeamed = data.beamedClusterIds.has(cKey(cluster))
                          const hasDisplacedRight = cluster.notes.some((n) => n.xOffset > 0)
                          const dotBaseX = cluster.x + (hasDisplacedRight ? 18 : 9.2)

                          return (
                            <g key={`vc-${hand}-${mNum}-${cluster.voice}-${cluster.tKey}`}>
                              {/* Single precise WAIT target pointer */}
                              {cluster.isExpected &&
                                (hand === 'right' ||
                                  handMode === 'left' ||
                                  !columns[cluster.colIndex]?.right.length) && (
                                  <g>
                                    <polygon
                                      points={`${cluster.x},${TREBLE_TOP_Y - 22} ${cluster.x - 4},${TREBLE_TOP_Y - 29} ${cluster.x + 4},${TREBLE_TOP_Y - 29}`}
                                      fill="#f59e0b"
                                    />
                                    <text
                                      x={cluster.x}
                                      y={TREBLE_TOP_Y - 31.5}
                                      fontSize="8"
                                      fontWeight="900"
                                      fontFamily="sans-serif"
                                      fill="#f59e0b"
                                      textAnchor="middle"
                                    >
                                      WAIT
                                    </text>
                                  </g>
                                )}

                              {/* Stem */}
                              {cluster.rhythm.hasStem && (
                                <line
                                  x1={cluster.stemX}
                                  y1={cluster.stemStartY}
                                  x2={cluster.stemX}
                                  y2={cluster.stemEndY}
                                  stroke={cluster.color}
                                  strokeWidth="1.35"
                                />
                              )}

                              {/* Unbeamed Flags */}
                              {!isBeamed && cluster.rhythm.beams > 0 && (
                                <g>
                                  {Array.from({ length: cluster.rhythm.beams }).map((_, fIdx) => {
                                    const fOff = (cluster.isStemUp ? 1 : -1) * fIdx * 5.8
                                    const sy = cluster.stemEndY + fOff
                                    return (
                                      <path
                                        key={`flag-${fIdx}`}
                                        d={
                                          cluster.isStemUp
                                            ? `M ${cluster.stemX} ${sy} C ${cluster.stemX + 5.5} ${sy + 4}, ${cluster.stemX + 8.5} ${sy + 9.5}, ${cluster.stemX + 2.5} ${sy + 15}`
                                            : `M ${cluster.stemX} ${sy} C ${cluster.stemX + 5.5} ${sy - 4}, ${cluster.stemX + 8.5} ${sy - 9.5}, ${cluster.stemX + 2.5} ${sy - 15}`
                                        }
                                        fill="none"
                                        stroke={cluster.color}
                                        strokeWidth="1.8"
                                        strokeLinecap="round"
                                      />
                                    )
                                  })}
                                </g>
                              )}

                              {/* Noteheads, Ledger Lines, Vector Accidentals, Dots, Ties & Fingerings */}
                              {cluster.notes.map((pn, nIdx) => {
                                const nx = cluster.x + pn.xOffset
                                const ny = pn.y
                                const ledgers = getLedgerLines(ny, hand)
                                const isWholeNote = cluster.rhythm.kind === 'whole'
                                const isHollow = cluster.rhythm.hollow
                                const distFromTop = ny - topY
                                const isOnLine =
                                  Math.abs(Math.round(distFromTop / LINE_SPACING) * LINE_SPACING - distFromTop) < 1.2
                                const dotY = isOnLine ? ny - 3.2 : ny

                                return (
                                  <g key={`note-${pn.note.id}`}>
                                    {/* Ledger Lines */}
                                    {ledgers.map((ly, lIdx) => (
                                      <line
                                        key={`leg-${pn.note.id}-${lIdx}`}
                                        x1={nx - 8.5}
                                        y1={ly}
                                        x2={nx + 8.5}
                                        y2={ly}
                                        stroke={staveLineColor}
                                        strokeWidth="1.25"
                                      />
                                    ))}

                                    {/* Crisp Vector Accidental (♯, ♭, ♮) */}
                                    {pn.accidental && (
                                      <VectorAccidental
                                        type={pn.accidental}
                                        x={cluster.x + pn.accidentalXOffset}
                                        y={ny}
                                        color={cluster.color}
                                        scale={0.92}
                                      />
                                    )}

                                    {/* Pulsing halo around awaited notehead */}
                                    {cluster.isExpected && expectedNotes.includes(pn.note.midi) && (
                                      <ellipse
                                        cx={nx}
                                        cy={ny}
                                        rx="8.5"
                                        ry="6.5"
                                        fill="none"
                                        stroke="#f59e0b"
                                        strokeWidth="2.2"
                                        opacity="0.9"
                                      />
                                    )}

                                    {/* Notehead */}
                                    {isWholeNote ? (
                                      <g>
                                        <ellipse
                                          cx={nx}
                                          cy={ny}
                                          rx="6.2"
                                          ry="4.2"
                                          fill={pageBgColor}
                                          stroke={cluster.color}
                                          strokeWidth="1.8"
                                        />
                                        <ellipse
                                          cx={nx}
                                          cy={ny}
                                          rx="2.6"
                                          ry="3.1"
                                          transform={`rotate(24 ${nx} ${ny})`}
                                          fill={pageBgColor}
                                          stroke={cluster.color}
                                          strokeWidth="1.1"
                                        />
                                      </g>
                                    ) : (
                                      <ellipse
                                        cx={nx}
                                        cy={ny}
                                        rx="5.2"
                                        ry="3.6"
                                        transform={`rotate(-22 ${nx} ${ny})`}
                                        fill={isHollow ? pageBgColor : cluster.color}
                                        stroke={cluster.color}
                                        strokeWidth={isHollow ? '1.7' : '0'}
                                      />
                                    )}

                                    {/* Augmentation Dot */}
                                    {cluster.rhythm.dots > 0 && (
                                      <circle cx={dotBaseX} cy={dotY} r="1.95" fill={cluster.color} />
                                    )}

                                    {/* Curved Tie Arc across barline for genuinely sustained notes */}
                                    {pn.tiedForward && (
                                      <path
                                        d={
                                          cluster.isStemUp
                                            ? `M ${nx + 6} ${ny + 3.5} Q ${nx + 14} ${ny + 9.5} ${Math.min(mEndX + 8, nx + 24)} ${ny + 3.5}`
                                            : `M ${nx + 6} ${ny - 3.5} Q ${nx + 14} ${ny - 9.5} ${Math.min(mEndX + 8, nx + 24)} ${ny - 3.5}`
                                        }
                                        fill="none"
                                        stroke={cluster.color}
                                        strokeWidth="1.35"
                                        strokeLinecap="round"
                                      />
                                    )}

                                    {/* Staccato Dot */}
                                    {pn.note.isStaccato &&
                                      nIdx === (cluster.isStemUp ? 0 : cluster.notes.length - 1) && (
                                        <circle
                                          cx={nx}
                                          cy={cluster.isStemUp ? ny + 8.5 : ny - 8.5}
                                          r="1.7"
                                          fill={cluster.color}
                                        />
                                      )}

                                    {/* Fingering Number (1–5) cleanly clearing BOTH noteheads AND beams/stems! */}
                                    {showFingering &&
                                      pn.note.finger &&
                                      ((hand === 'right' && nIdx === cluster.notes.length - 1 && cluster.voice === 1) ||
                                        (hand === 'left' && nIdx === 0)) && (
                                        <text
                                          x={nx}
                                          y={
                                            hand === 'right'
                                              ? Math.min(
                                                  TREBLE_TOP_Y - 8,
                                                  ny - 10,
                                                  cluster.isStemUp ? cluster.stemEndY - 6 : ny - 10
                                                )
                                              : Math.min(
                                                  dynamicPedalY - 6,
                                                  Math.max(
                                                    BASS_BOTTOM_Y + 13,
                                                    ny + 14,
                                                    !cluster.isStemUp ? cluster.stemEndY + 11 : ny + 14
                                                  )
                                                )
                                          }
                                          fontSize="8.5"
                                          fontFamily="sans-serif"
                                          fontWeight="700"
                                          fill={isDark ? '#38bdf8' : '#0369a1'}
                                          textAnchor="middle"
                                        >
                                          {pn.note.finger}
                                        </text>
                                      )}
                                  </g>
                                )
                              })}
                            </g>
                          )
                        })}
                      </g>
                    )
                  }

                  return (
                    <g
                      key={`meas-${mNum}`}
                      className="cursor-pointer"
                      onClick={() => {
                        if (sortedNotes[0]) onSeek(sortedNotes[0].startTime)
                      }}
                    >
                      {/* Loop Range Highlight & Bracket */}
                      {isLooping && loopRange && mNum >= loopRange[0] && mNum <= loopRange[1] && (
                        <g>
                          <rect
                            x={mStartX}
                            y={TREBLE_TOP_Y - 12}
                            width={measureWidth}
                            height={BASS_BOTTOM_Y - TREBLE_TOP_Y + 20}
                            fill={isDark ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.05)'}
                            stroke={isDark ? 'rgba(59, 130, 246, 0.3)' : 'rgba(59, 130, 246, 0.25)'}
                            strokeWidth="1"
                            strokeDasharray="4 2"
                            rx="4"
                          />
                          {mNum === loopRange[0] && (
                            <text
                              x={mStartX + 4}
                              y={TREBLE_TOP_Y - 14}
                              fill="#3b82f6"
                              fontFamily="monospace"
                              fontSize="8"
                              fontWeight="bold"
                            >
                              ⟲ LOOP START
                            </text>
                          )}
                          {mNum === loopRange[1] && (
                            <text
                              x={mEndX - 4}
                              y={TREBLE_TOP_Y - 14}
                              fill="#3b82f6"
                              fontFamily="monospace"
                              fontSize="8"
                              fontWeight="bold"
                              textAnchor="end"
                            >
                              LOOP END ⟲
                            </text>
                          )}
                        </g>
                      )}

                      {/* Designated Start Measure Badge */}
                      {mNum === startMeasure && (
                        <g>
                          <rect
                            x={mStartX + 2}
                            y={TREBLE_TOP_Y - 54}
                            width={68}
                            height={15}
                            rx={4}
                            fill="#f59e0b"
                          />
                          <text
                            x={mStartX + 36}
                            y={TREBLE_TOP_Y - 43.5}
                            fill="#09090b"
                            fontFamily="monospace"
                            fontSize="8.5"
                            fontWeight="900"
                            textAnchor="middle"
                          >
                            ★ START M.{mNum}
                          </text>
                        </g>
                      )}

                      {/* Active Measure Background Wash */}
                      {isCurrent && (
                        <rect
                          x={mStartX}
                          y={TREBLE_TOP_Y - 8}
                          width={measureWidth}
                          height={BASS_BOTTOM_Y - TREBLE_TOP_Y + 16}
                          fill={isDark ? 'rgba(245, 158, 11, 0.12)' : 'rgba(245, 158, 11, 0.08)'}
                          rx="4"
                        />
                      )}

                      {/* Automatic 8va Octave Bracket positioned cleanly above highest note/stem in bar */}
                      {useRight8va && (() => {
                        const rhHighY = rhData.clusters.length
                          ? Math.min(...rhData.clusters.map((c) => Math.min(c.highestY - 12, c.isStemUp ? c.stemEndY - 8 : c.highestY - 12)))
                          : TREBLE_TOP_Y - 25
                        const octY = Math.min(TREBLE_TOP_Y - 26, rhHighY - 4)
                        return (
                          <g>
                            <text
                              x={mStartX + 24}
                              y={octY + 3.5}
                              fontSize="10"
                              fontFamily="serif"
                              fontStyle="italic"
                              fontWeight="bold"
                              fill={dimInkColor}
                            >
                              8va
                            </text>
                            <line
                              x1={mStartX + 43}
                              y1={octY}
                              x2={mEndX - 6}
                              y2={octY}
                              stroke={dimInkColor}
                              strokeWidth="1.1"
                              strokeDasharray="3 2.5"
                            />
                            <line
                              x1={mEndX - 6}
                              y1={octY}
                              x2={mEndX - 6}
                              y2={octY + 7}
                              stroke={dimInkColor}
                              strokeWidth="1.1"
                            />
                          </g>
                        )
                      })()}

                      {/* Measure Number Touch Target */}
                      <g
                        onClick={(e) => {
                          e.stopPropagation()
                          onStartMeasureChange?.(mNum)
                          if (sortedNotes[0]) onSeek(sortedNotes[0].startTime)
                        }}
                        className="cursor-pointer"
                      >
                        <rect
                          x={mStartX}
                          y={TREBLE_TOP_Y - 24}
                          width={34}
                          height={20}
                          rx={4}
                          fill={mNum === startMeasure ? 'rgba(245, 158, 11, 0.18)' : 'transparent'}
                        />
                        <text
                          x={mStartX + 5}
                          y={TREBLE_TOP_Y - 10}
                          fill={mNum === startMeasure ? '#f59e0b' : dimInkColor}
                          fontFamily="monospace"
                          fontSize="10"
                          fontWeight={mNum === startMeasure ? '900' : 'bold'}
                        >
                          {mNum}
                        </text>
                      </g>

                      {/* Tempo Heading Above Staff */}
                      {marking?.tempo && (
                        <text
                          x={mStartX + (mNum === startMeasure ? 76 : 26)}
                          y={TREBLE_TOP_Y - 43}
                          fontSize="11.5"
                          fontFamily="serif"
                          fontWeight="800"
                          fill={inkColor}
                        >
                          {marking.tempo}
                        </text>
                      )}

                      {/* Mid-Piece Time Signature Change */}
                      {showMeterChange && (
                        <g fill={inkColor} fontFamily="serif" fontWeight="900" fontSize="15" textAnchor="middle">
                          <text x={mStartX + 12} y={TREBLE_TOP_Y + LINE_SPACING * 1.7}>
                            {curTs[0]}
                          </text>
                          <text x={mStartX + 12} y={TREBLE_TOP_Y + LINE_SPACING * 3.7}>
                            {curTs[1]}
                          </text>
                          <text x={mStartX + 12} y={BASS_TOP_Y + LINE_SPACING * 1.7}>
                            {curTs[0]}
                          </text>
                          <text x={mStartX + 12} y={BASS_TOP_Y + LINE_SPACING * 3.7}>
                            {curTs[1]}
                          </text>
                        </g>
                      )}

                      {/* Mid-System Clef Change Glyphs */}
                      {showRightClefChange &&
                        (rightClef === 'treble' ? (
                          <TrebleClefGlyph x={mStartX + 4} topY={TREBLE_TOP_Y + 3} color={inkColor} scale={0.78} />
                        ) : (
                          <BassClefGlyph x={mStartX + 4} topY={TREBLE_TOP_Y + 2} color={inkColor} scale={0.82} />
                        ))}
                      {showLeftClefChange &&
                        (leftClef === 'treble' ? (
                          <TrebleClefGlyph x={mStartX + 4} topY={BASS_TOP_Y + 3} color={inkColor} scale={0.78} />
                        ) : (
                          <BassClefGlyph x={mStartX + 4} topY={BASS_TOP_Y + 2} color={inkColor} scale={0.82} />
                        ))}

                      {/* Barlines */}
                      {isLastOfPiece ? (
                        <g>
                          <line
                            x1={mEndX - 4}
                            y1={TREBLE_TOP_Y}
                            x2={mEndX - 4}
                            y2={BASS_BOTTOM_Y}
                            stroke={barlineColor}
                            strokeWidth="1.2"
                          />
                          <line
                            x1={mEndX - 1}
                            y1={TREBLE_TOP_Y}
                            x2={mEndX - 1}
                            y2={BASS_BOTTOM_Y}
                            stroke={barlineColor}
                            strokeWidth="3.2"
                          />
                        </g>
                      ) : (
                        <line
                          x1={mEndX}
                          y1={TREBLE_TOP_Y}
                          x2={mEndX}
                          y2={BASS_BOTTOM_Y}
                          stroke={barlineColor}
                          strokeWidth="1.3"
                        />
                      )}

                      {/* Authentic Dynamic & Expression Markings */}
                      {(marking?.dynamic || marking?.expression) && (
                        <text
                          x={mStartX + (showMeterChange ? 26 : 10)}
                          y={INTER_STAFF_MID_Y + 4}
                          fontSize="11.5"
                          fontFamily="serif"
                          fontStyle="italic"
                          fontWeight="800"
                          fill={isDark ? '#fbbf24' : '#854d0e'}
                        >
                          {marking.dynamic || ''}
                          {marking.dynamic && marking.expression ? ' ' : ''}
                          {marking.expression ? (
                            <tspan fontWeight="600" fontSize="10.5">
                              {marking.expression}
                            </tspan>
                          ) : null}
                        </text>
                      )}

                      {/* Decrescendo / Crescendo Hairpins */}
                      {marking?.hairpin === 'decresc' && (
                        <path
                          d={`M ${mStartX + 18} ${INTER_STAFF_MID_Y - 4} L ${mEndX - 14} ${INTER_STAFF_MID_Y + 1} L ${mStartX + 18} ${INTER_STAFF_MID_Y + 6}`}
                          fill="none"
                          stroke={isDark ? '#fbbf24' : '#854d0e'}
                          strokeWidth="1.2"
                        />
                      )}
                      {marking?.hairpin === 'cresc' && (
                        <path
                          d={`M ${mEndX - 14} ${INTER_STAFF_MID_Y - 4} L ${mStartX + 18} ${INTER_STAFF_MID_Y + 1} L ${mEndX - 14} ${INTER_STAFF_MID_Y + 6}`}
                          fill="none"
                          stroke={isDark ? '#fbbf24' : '#854d0e'}
                          strokeWidth="1.2"
                        />
                      )}

                      {/* Engraved Right Hand & Left Hand Notation Layers */}
                      {renderStaffLayer(rhData, 'right')}
                      {renderStaffLayer(lhData, 'left')}

                      {/* Dynamically Positioned Damper Pedal Markings (ZERO bass note collision!) */}
                      {pedalsInMeasure.length > 0 && (
                        <g>
                          <text
                            x={mStartX + 10}
                            y={dynamicPedalY + 10}
                            fontFamily="serif"
                            fontStyle="italic"
                            fontWeight="bold"
                            fontSize="12"
                            fill={dimInkColor}
                          >
                            Ped.
                          </text>
                          <line
                            x1={mStartX + 38}
                            y1={dynamicPedalY + 6}
                            x2={mEndX - 14}
                            y2={dynamicPedalY + 6}
                            stroke={dimInkColor}
                            strokeWidth="1.1"
                          />
                          <text
                            x={mEndX - 8}
                            y={dynamicPedalY + 10}
                            fontFamily="serif"
                            fontSize="11"
                            fill={dimInkColor}
                            textAnchor="middle"
                          >
                            *
                          </text>
                        </g>
                      )}

                      {/* Flow Mode Real-Time Playhead Sweep */}
                      {isCurrent && !isWaitMode && sortedNotes.length > 0 && (
                        <g>
                          <line
                            x1={playheadX}
                            y1={TREBLE_TOP_Y - 8}
                            x2={playheadX}
                            y2={BASS_BOTTOM_Y + 12}
                            stroke="#f59e0b"
                            strokeWidth="2.2"
                          />
                          <circle cx={playheadX} cy={TREBLE_TOP_Y - 8} r="3.5" fill="#f59e0b" />
                          <circle cx={playheadX} cy={BASS_BOTTOM_Y + 12} r="3.5" fill="#f59e0b" />
                        </g>
                      )}
                    </g>
                  )
                })}
              </svg>
            </div>
          )
        })}
      </div>
    </div>
  )
}
