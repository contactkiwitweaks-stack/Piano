import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react'
import type { NoteEvent, Piece } from '../types/music'
import type { MasterEditionId } from '../types/edition'
import type { LanguageCode } from '../i18n/translations'
import { getEditionOptionsForPiece } from '../engine/InterpretationEngine'
import { Moon, Sun, RotateCcw, Layers, Hash, ZoomIn, ZoomOut } from 'lucide-react'

interface SheetMusicViewProps {
  piece: Piece
  edition?: MasterEditionId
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

interface VisualNoteEvent extends NoteEvent {
  isTieContinuation?: boolean
}

interface RhythmShape {
  kind: 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth' | 'thirty-second'
  hollow: boolean
  hasStem: boolean
  dots: number
  beams: number // 0 = quarter/half/whole, 1 = 8th, 2 = 16th, 3 = 32nd
  beats: number
}

interface KeySigInfo {
  keyName: string
  sharpsCount: number
  flatsCount: number
  keySignatureMap: Record<string, '#' | 'b' | ''>
  preferFlats: boolean
  keyLower: string
}

interface PositionedNote {
  note: VisualNoteEvent
  step: number
  y: number
  xOffset: number
  accidental: '#' | 'b' | 'n' | '##' | 'bb' | null
  accidentalXOffset: number
  rhythm: RhythmShape
  tiedForward: boolean
  tiedBackward: boolean
  tieTargetX?: number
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
  isArpeggio: boolean
  isAccent: boolean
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
  kind: 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth'
  x: number
  yOffset?: number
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

function analyzeKeySignature(keyStr: string): KeySigInfo {
  const k = (keyStr || 'C Major').toLowerCase()
  let s = 0
  let f = 0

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
    keyName: keyStr || 'C Major',
    sharpsCount: s,
    flatsCount: f,
    keySignatureMap: map,
    preferFlats: f > 0,
    keyLower: k,
  }
}

/**
 * Key-aware pitch parser: respects authentic Urtext spellings & explicit chromatic flats/sharps
 * while automatically correcting sharp-only MIDI artifacts in flat keys.
 */
function parseNotePitchForKey(
  noteName: string,
  midi: number,
  ks: KeySigInfo
): {
  letter: string
  accidental: '#' | 'b' | '##' | 'bb' | ''
  octave: number
  step: number
} {
  const pc = ((midi % 12) + 12) % 12
  const octave = Math.floor(midi / 12) - 1

  const match = noteName?.match(/^([A-Ga-g])(##|bb|[#b]?)(-?\d+)$/)
  if (match) {
    const letter = match[1].toUpperCase()
    const accidental = (match[2] || '') as '#' | 'b' | '##' | 'bb' | ''
    const parsedOct = parseInt(match[3], 10)

    if (ks.preferFlats && accidental === '#') {
      const flatName = FLAT_PC_SPELLING[pc]
      const flatLetter = flatName[0]
      const flatAcc = (flatName[1] || '') as 'b' | ''
      const isLeadingTone =
        (ks.keyLower.includes('g min') && (pc === 6 || pc === 1)) ||
        (ks.keyLower.includes('d min') && (pc === 1 || pc === 6 || pc === 8)) ||
        (ks.keyLower.includes('c min') && pc === 6)
      if (!isLeadingTone && (ks.keySignatureMap[flatLetter] === 'b' || flatAcc === 'b')) {
        const step = (octave - 4) * 7 + (PITCH_STEP_MAP[flatLetter] ?? 0)
        return { letter: flatLetter, accidental: flatAcc, octave, step }
      }
    }

    if (!ks.preferFlats && accidental === 'b') {
      const sharpName = SHARP_PC_SPELLING[pc]
      const sharpLetter = sharpName[0]
      const sharpAcc = (sharpName[1] || '') as '#' | ''
      // Only rewrite stray flat if that sharp is literally IN the active key signature (preserve deliberate chromatic Bb/Eb!)
      if (ks.keySignatureMap[sharpLetter] === '#') {
        const step = (octave - 4) * 7 + (PITCH_STEP_MAP[sharpLetter] ?? 0)
        return { letter: sharpLetter, accidental: sharpAcc, octave, step }
      }
    }

    const step = (parsedOct - 4) * 7 + (PITCH_STEP_MAP[letter] ?? 0)
    return { letter, accidental, octave: parsedOct, step }
  }

  const fallback = ks.preferFlats ? FLAT_PC_SPELLING[pc] : SHARP_PC_SPELLING[pc]
  const letter = fallback[0]
  const accidental = (fallback[1] || '') as '#' | 'b' | ''
  const step = (octave - 4) * 7 + (PITCH_STEP_MAP[letter] ?? 0)
  return { letter, accidental, octave, step }
}

/**
 * Classify a rhythmic duration in quarter-note beats into textbook musical notation.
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

// Authentic grand staff baseline proportions (in SVG virtual units)
const SYSTEM_WIDTH = 960
const LINE_SPACING = 9
const STAFF_HEIGHT = LINE_SPACING * 4 // 36px (Lines at 0, 9, 18, 27, 36)
const TREBLE_TOP_Y = 74
const TREBLE_BOTTOM_Y = TREBLE_TOP_Y + STAFF_HEIGHT // 110px
const DEFAULT_INTER_STAFF_GAP = 54 // Expands dynamically per system if low treble / high bass notes enter!

// Textbook key signature diatonic steps (relative to C4 = 0)
const SHARP_TREBLE_STEPS = [10, 7, 11, 8, 5, 9, 6] // F5, C5, G5, D5, A4, E5, B4
const SHARP_BASS_STEPS = [-4, -7, -3, -6, -9, -5, -8] // F3, C3, G3, D3, A2, E3, B2
const FLAT_TREBLE_STEPS = [6, 9, 5, 8, 4, 7, 3] // B4, E5, A4, D5, G4, C5, F4
const FLAT_BASS_STEPS = [-8, -5, -9, -6, -10, -7, -11] // B2, E3, A2, D3, G2, C3, F2

const TrebleClefGlyph: React.FC<{ x: number; topY: number; color: string; scale?: number }> = ({
  x,
  topY,
  color,
  scale = 1,
}) => (
  <g transform={`translate(${x}, ${topY}) scale(${scale})`} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
    <path
      d="M 13.5 44.5 C 13.5 47.2 10.2 48.2 8.2 46.8 C 6.4 45.4 6.6 42.6 8.8 41.8 C 10.7 41.2 12.2 42.5 11.8 44.2 C 11.5 45.2 10.4 45.5 9.8 44.8"
      fill={color}
      stroke="none"
    />
    <path
      d="M 13.3 45.2 C 15.8 44.6 17.2 41.8 16.6 37.8 L 12.2 4.5 C 11.4 -2.8 13.2 -12.8 17.6 -15.5 C 20.8 -13.0 21.8 -5.4 18.6 2.8 C 15.4 10.8 5.2 17.6 5.2 26.8 C 5.2 33.4 10.4 36.8 16.4 36.6 C 22.6 36.4 26.2 31.6 25.4 26.2 C 24.6 21.2 20.2 18.6 15.8 19.8 C 11.6 21.0 10.2 25.2 12.2 28.8 C 13.6 31.2 16.6 31.6 18.0 30.2"
      strokeWidth="2.35"
    />
    <path
      d="M 17.8 -14.8 C 20.6 -11.4 20.8 -4.0 17.5 3.6 C 14.2 11.0 5.6 18.0 5.6 26.4"
      strokeWidth="3.1"
    />
  </g>
)

const BassClefGlyph: React.FC<{ x: number; topY: number; color: string; scale?: number }> = ({
  x,
  topY,
  color,
  scale = 1,
}) => (
  <g transform={`translate(${x}, ${topY}) scale(${scale})`} fill={color}>
    <circle cx="8.2" cy="9.2" r="3.4" />
    <path d="M 5.4 9.0 C 5.2 3.2 9.4 0.2 14.0 0.4 C 19.6 0.6 22.4 5.2 22.0 11.2 C 21.4 18.8 14.8 25.8 5.6 31.0 L 4.6 29.4 C 12.6 24.2 17.8 17.8 18.2 11.2 C 18.4 6.2 16.0 3.0 12.6 3.0 C 9.6 3.0 7.8 5.2 8.2 8.2 Z" />
    <circle cx="26.2" cy="4.5" r="2.0" />
    <circle cx="26.2" cy="13.5" r="2.0" />
  </g>
)

const VectorAccidental: React.FC<{
  type: '#' | 'b' | 'n' | '##' | 'bb'
  x: number
  y: number
  color: string
  scale?: number
}> = ({ type, x, y, color, scale = 1 }) => {
  if (type === '##') {
    return (
      <g transform={`translate(${x}, ${y}) scale(${scale})`} fill={color} stroke={color}>
        <line x1="-3.8" y1="-3.8" x2="3.8" y2="3.8" strokeWidth="1.25" />
        <line x1="-3.8" y1="3.8" x2="3.8" y2="-3.8" strokeWidth="1.25" />
        <rect x="-4.4" y="-4.4" width="2.2" height="2.2" stroke="none" />
        <rect x="2.2" y="-4.4" width="2.2" height="2.2" stroke="none" />
        <rect x="-4.4" y="2.2" width="2.2" height="2.2" stroke="none" />
        <rect x="2.2" y="2.2" width="2.2" height="2.2" stroke="none" />
      </g>
    )
  }
  if (type === 'bb') {
    return (
      <g transform={`translate(${x}, ${y}) scale(${scale})`}>
        {[-3.4, 2.2].map((dx) => (
          <g key={dx} transform={`translate(${dx}, 0)`}>
            <line x1="-2.0" y1="-10.5" x2="-2.0" y2="4.0" stroke={color} strokeWidth="1.1" />
            <path
              d="M -2.0 -1.2 C 1.0 -4.0 3.8 -2.0 3.0 1.0 C 2.4 3.2 0.1 4.2 -2.0 4.0 Z"
              fill="none"
              stroke={color}
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </g>
        ))}
      </g>
    )
  }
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
  return (
    <g transform={`translate(${x}, ${y}) scale(${scale})`} stroke={color} fill="none">
      <line x1="-2.0" y1="-7.4" x2="-2.0" y2="3.2" strokeWidth="1.05" />
      <line x1="2.0" y1="-3.2" x2="2.0" y2="7.4" strokeWidth="1.05" />
      <line x1="-2.2" y1="-1.6" x2="2.2" y2="-3.0" strokeWidth="1.95" />
      <line x1="-2.2" y1="3.0" x2="2.2" y2="1.6" strokeWidth="1.95" />
    </g>
  )
}

/**
 * Vertical wavy arpeggio roll glyph (just like MuseScore/Henle rolled chords!)
 */
const ArpeggioSquiggle: React.FC<{ x: number; topY: number; bottomY: number; color: string }> = ({
  x,
  topY,
  bottomY,
  color,
}) => {
  const y0 = topY - 5
  const y1 = bottomY + 5
  const segH = 5.8
  const count = Math.max(3, Math.round((y1 - y0) / segH))
  const step = (y1 - y0) / count
  let d = `M ${x} ${y0}`
  for (let i = 0; i < count; i++) {
    const cy = y0 + i * step + step * 0.5
    const ey = y0 + (i + 1) * step
    const dir = i % 2 === 0 ? -3.0 : 3.0
    d += ` Q ${x + dir} ${cy} ${x} ${ey}`
  }
  return <path d={d} fill="none" stroke={color} strokeWidth="1.85" strokeLinecap="round" />
}

export const SheetMusicView: React.FC<SheetMusicViewProps> = ({
  piece,
  edition = 'urtext',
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
      (piece.timeSignature && piece.timeSignature[0] >= 6 && piece.timeSignature[1] <= 4) ||
      Boolean(piece.timeSignatureChanges?.some((c) => c.timeSignature[0] >= 6 && c.timeSignature[1] <= 4))
    let base = 2
    if (containerWidth >= 1100) base = hasWideMeters ? 3 : 4
    else if (containerWidth >= 680) base = hasWideMeters ? 2 : 3
    else base = hasWideMeters ? 1 : 2
    return Math.max(1, Math.min(5, base + zoomOffset))
  }, [containerWidth, piece.timeSignature, piece.timeSignatureChanges, zoomOffset])

  const activeEditionBadge = useMemo(() => {
    const opts = getEditionOptionsForPiece(piece.id)
    const found = opts.find((e) => e.id === edition) || opts[0]
    return found ? found.name : 'Original Score'
  }, [piece.id, edition])

  // Mid-piece Key Signature resolver (supports modulations like HTTYD D Major -> E Major at M.54!)
  const getKeySigForMeasure = useCallback(
    (mNum: number): KeySigInfo => {
      let keyStr = piece.key || 'C Major'
      if (piece.keySignatureChanges && piece.keySignatureChanges.length > 0) {
        for (const chg of piece.keySignatureChanges) {
          if (chg.measure <= mNum) keyStr = chg.key
        }
      }
      return analyzeKeySignature(keyStr)
    },
    [piece.key, piece.keySignatureChanges]
  )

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

  const getClefForMeasure = useCallback(
    (mNum: number, hand: 'right' | 'left'): ClefType => {
      const override = piece.measureClefs?.[mNum]
      if (hand === 'right') return override?.right || 'treble'
      return override?.left || piece.leftHandClef || 'bass'
    },
    [piece.measureClefs, piece.leftHandClef]
  )

  // Group notes chronologically by measure AND synthesize visual cross-barline tied continuation notes!
  const { measuresMap, maxMeasure, measureNumbers, measureStartTimes } = useMemo(() => {
    const mMap = new Map<number, VisualNoteEvent[]>()
    let maxM = 1

    const sortedAll = [...piece.notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
    sortedAll.forEach((note) => {
      const m = Math.max(1, note.measure || 1)
      if (m > maxM) maxM = m
      if (!mMap.has(m)) mMap.set(m, [])
      mMap.get(m)!.push({ ...note })
    })

    // Decompose intra-bar compound durations (2.5 beats -> Half ⌒ Eighth, 3.5 -> Dotted-Half ⌒ Eighth)
    // Matches authentic Urtext notation (e.g. Chopin Ballade No. 1 M.1 Half C2/C3 tied to Eighth!)
    const inferredSecPerQuarter = piece.tempoBpm > 0 ? 60 / piece.tempoBpm : 0.5
    for (let m = 1; m <= maxM; m++) {
      const curNotes = mMap.get(m)
      if (!curNotes || curNotes.length === 0) continue
      const [tsNum, tsDen] = getTimeSignatureForMeasure(m)
      const beatScale = 4 / (tsDen || 4)
      const qBeatsBar = tsNum * beatScale
      const additions: VisualNoteEvent[] = []

      for (const n of curNotes) {
        if (n.isTieContinuation || n.tieToNext) continue
        const nBeat = typeof n.beat === 'number' && n.beat >= 1 ? n.beat : 1
        const rawBeats =
          typeof n.durationBeats === 'number' && n.durationBeats > 0
            ? n.durationBeats
            : (n.duration || 0.3) / inferredSecPerQuarter
        const remainingQBeats = Math.max(0.125, qBeatsBar - Math.max(0, nBeat - 1) * beatScale)
        if (rawBeats <= remainingQBeats + 0.15) {
          const isTwoAndHalf = Math.abs(rawBeats - 2.5) <= 0.14
          const isThreeAndHalf = Math.abs(rawBeats - 3.5) <= 0.14
          if (isTwoAndHalf || isThreeAndHalf) {
            const firstQ = isThreeAndHalf ? 3.0 : 2.0
            const tailQ = 0.5
            n.durationBeats = firstQ
            n.tieToNext = true
            additions.push({
              ...n,
              id: `${n.id}-split-tie`,
              beat: Math.round((nBeat + firstQ / beatScale) * 1000) / 1000,
              startTime: n.startTime + firstQ * inferredSecPerQuarter,
              duration: tailQ * inferredSecPerQuarter,
              durationBeats: tailQ,
              isArpeggio: false,
              isAccent: false,
              isTieContinuation: true,
            })
          }
        }
      }
      if (additions.length > 0) {
        curNotes.push(...additions)
      }
    }

    // Synthesize visual tied continuation notes across barlines (e.g. Test Drive M.17->18, M.42->43, Ballade M.7->8!)
    for (let m = 1; m < maxM; m++) {
      const curNotes = mMap.get(m)
      if (!curNotes || curNotes.length === 0) continue
      const [tsNum, tsDen] = getTimeSignatureForMeasure(m)
      const beatScale = 4 / (tsDen || 4)
      const qBeatsBar = tsNum * beatScale
      const nextNotes = mMap.get(m + 1) || []
      const nextQBeatsBar = getQuarterBeatsPerMeasure(m + 1)

      for (const n of curNotes) {
        if (n.isTieContinuation) continue
        const beat = typeof n.beat === 'number' && n.beat >= 1 ? n.beat : 1
        const rawBeats =
          typeof n.durationBeats === 'number' && n.durationBeats > 0
            ? n.durationBeats
            : (n.duration || 0.3) / inferredSecPerQuarter
        const remainingQBeats = Math.max(0.125, qBeatsBar - Math.max(0, beat - 1) * beatScale)
        const carryOverBeats = rawBeats - remainingQBeats
        if (carryOverBeats >= 0.42) {
          // Only synthesize if the next measure doesn't already re-strike the exact pitch on beat 1
          const alreadyStruckAtNextBeat1 = nextNotes.some(
            (nn) =>
              nn.midi === n.midi &&
              nn.hand === n.hand &&
              (nn.beat === undefined || nn.beat <= 1.25)
          )
          if (!alreadyStruckAtNextBeat1) {
            if (!mMap.has(m + 1)) mMap.set(m + 1, [])
            const carryClamped = Math.min(carryOverBeats, nextQBeatsBar)
            const nextBeat1Start =
              nextNotes[0]?.startTime !== undefined
                ? nextNotes[0].startTime
                : n.startTime + remainingQBeats * inferredSecPerQuarter
            mMap.get(m + 1)!.push({
              ...n,
              id: `${n.id}-tie-m${m + 1}`,
              measure: m + 1,
              beat: 1,
              startTime: nextBeat1Start,
              duration: carryClamped * inferredSecPerQuarter,
              durationBeats: carryClamped,
              isArpeggio: false,
              isAccent: false,
              isTieContinuation: true,
            })
          }
        }
      }
    }

    const nums: number[] = []
    const startTimes = new Map<number, number>()
    for (let i = 1; i <= maxM; i++) {
      nums.push(i)
      const list = mMap.get(i)
      if (list && list.length > 0) {
        list.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
        startTimes.set(i, list[0].startTime)
      }
    }

    return { measuresMap: mMap, maxMeasure: maxM, measureNumbers: nums, measureStartTimes: startTimes }
  }, [piece.notes, piece.tempoBpm, getTimeSignatureForMeasure, getQuarterBeatsPerMeasure])

  // Content-aware engraving line packer: keeps regular 4-bar lines on normal textures (e.g. Champagne Coast M.1-8)
  // while automatically giving ultra-dense 32nd-note cadenza / polyphonic bars (e.g. Ballade M.32-33) 2-3 bars/line!
  const systems = useMemo(() => {
    const list: { systemIndex: number; measures: number[] }[] = []
    const zoomScale =
      measuresPerSystem >= 5 ? 1.16 : measuresPerSystem === 4 ? 1.0 : measuresPerSystem === 3 ? 0.78 : measuresPerSystem === 2 ? 0.56 : 0.34
    const maxBudget = Math.round(900 * zoomScale)

    let curMeasures: number[] = []
    let curDemand = 0

    for (let i = 0; i < measureNumbers.length; i++) {
      const mNum = measureNumbers[i]
      const notesInM = measuresMap.get(mNum) || []
      const colSlots = new Set<number>()
      notesInM.forEach((n) => colSlots.add(Math.round((n.beat || 1) * 12)))
      const curTs = getTimeSignatureForMeasure(mNum)
      const prevTs = mNum > 1 ? getTimeSignatureForMeasure(mNum - 1) : curTs
      const meterExtra = mNum > 1 && (curTs[0] !== prevTs[0] || curTs[1] !== prevTs[1]) ? 32 : 0
      const needPx = Math.max(155, Math.min(560, 72 + colSlots.size * 20 + meterExtra + (curTs[0] >= 6 && curTs[1] <= 4 ? 32 : 0)))

      if (
        curMeasures.length > 0 &&
        (curMeasures.length >= measuresPerSystem || curDemand + needPx > maxBudget)
      ) {
        list.push({ systemIndex: list.length, measures: curMeasures })
        curMeasures = [mNum]
        curDemand = needPx
      } else {
        curMeasures.push(mNum)
        curDemand += needPx
      }
    }
    if (curMeasures.length > 0) {
      list.push({ systemIndex: list.length, measures: curMeasures })
    }
    return list
  }, [measureNumbers, measuresMap, measuresPerSystem, getTimeSignatureForMeasure])

  // Pinpoint exact awaited slot & measure in Wait Mode (works reliably at ANY tempo & across barlines!)
  const { expectedTargetTime, expectedTargetMeasure } = useMemo(() => {
    if (!isWaitMode || expectedNotes.length === 0) {
      return { expectedTargetTime: null as number | null, expectedTargetMeasure: null as number | null }
    }
    let bestTime: number | null = null
    let bestMeas: number | null = null
    let bestDist = Infinity
    for (let i = 0; i < piece.notes.length; i++) {
      const n = piece.notes[i]
      if (handMode === 'right' && n.hand === 'left') continue
      if (handMode === 'left' && n.hand === 'right') continue
      if (!expectedNotes.includes(n.midi)) continue
      const dist = Math.abs(n.startTime - currentTime)
      if (bestTime === null || dist < bestDist - 0.015) {
        bestTime = n.startTime
        bestMeas = n.measure
        bestDist = dist
      }
    }
    return { expectedTargetTime: bestTime, expectedTargetMeasure: bestMeas }
  }, [isWaitMode, expectedNotes, piece.notes, currentTime, handMode])

  const currentMeasure = useMemo(() => {
    if (isWaitMode && expectedTargetMeasure !== null) {
      return expectedTargetMeasure
    }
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
  }, [isWaitMode, expectedTargetMeasure, currentTime, measureNumbers, measureStartTimes])

  const currentSystemIndex = useMemo(() => {
    const found = systems.findIndex((s) => s.measures.includes(currentMeasure))
    return found >= 0 ? found : 0
  }, [currentMeasure, systems])

  const activeHeaderKey = useMemo(() => getKeySigForMeasure(currentMeasure).keyName, [getKeySigForMeasure, currentMeasure])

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

  // Helper: diatonic step -> Y coordinate for any staffTopY and clef
  const getStepYAt = useCallback((step: number, staffTopY: number, clef: ClefType): number => {
    if (clef === 'treble') {
      return staffTopY + (10 - step) * (LINE_SPACING / 2)
    }
    return staffTopY + (-2 - step) * (LINE_SPACING / 2)
  }, [])

  const getLedgerLinesAt = useCallback((y: number, staffTopY: number): number[] => {
    const bottomY = staffTopY + STAFF_HEIGHT
    const lines: number[] = []
    if (y >= bottomY + LINE_SPACING - 1) {
      for (let ly = bottomY + LINE_SPACING; ly <= y + 1.5; ly += LINE_SPACING) lines.push(ly)
    }
    if (y <= staffTopY - LINE_SPACING + 1) {
      for (let ly = staffTopY - LINE_SPACING; ly >= y - 1.5; ly -= LINE_SPACING) lines.push(ly)
    }
    return lines
  }, [])

  // Render crisp vector key signature aligned mathematically to staffTopY & clef
  const renderKeySignatureAt = useCallback(
    (ks: KeySigInfo, staffTopY: number, clef: ClefType, startX: number, prefix: string) => {
      if (ks.sharpsCount > 0) {
        const steps = clef === 'treble' ? SHARP_TREBLE_STEPS : SHARP_BASS_STEPS
        return (
          <g>
            {steps.slice(0, ks.sharpsCount).map((st, idx) => (
              <VectorAccidental
                key={`${prefix}-s-${idx}`}
                type="#"
                x={startX + idx * 8.5}
                y={getStepYAt(st, staffTopY, clef)}
                color={inkColor}
                scale={0.93}
              />
            ))}
          </g>
        )
      }
      if (ks.flatsCount > 0) {
        const steps = clef === 'treble' ? FLAT_TREBLE_STEPS : FLAT_BASS_STEPS
        return (
          <g>
            {steps.slice(0, ks.flatsCount).map((st, idx) => (
              <VectorAccidental
                key={`${prefix}-f-${idx}`}
                type="b"
                x={startX + idx * 8.2}
                y={getStepYAt(st, staffTopY, clef)}
                color={inkColor}
                scale={0.93}
              />
            ))}
          </g>
        )
      }
      return null
    },
    [inkColor, getStepYAt]
  )

  return (
    <div
      ref={scrollContainerRef}
      className="w-full h-full overflow-y-auto overflow-x-hidden transition-colors duration-200 select-none pb-24 touch-pan-y"
      style={{ backgroundColor: pageBgColor }}
    >
      {/* 1. Sticky Compact Sheet Toolbar */}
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
              {activeEditionBadge}
            </span>
            <span className={`text-xs font-mono font-semibold ${isDark ? 'text-zinc-400' : 'text-stone-600'}`}>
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

            {/* Sheet Zoom */}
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
                disabled={measuresPerSystem >= 5}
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
        <div className="text-center mt-1 mb-1">
          <h1 className="text-xl sm:text-3xl font-serif font-extrabold tracking-tight" style={{ color: inkColor }}>
            {piece.title}
          </h1>
          <p className={`text-xs sm:text-sm font-serif italic mt-0.5 ${isDark ? 'text-zinc-400' : 'text-stone-600'}`}>
            {piece.composer}
            {piece.opus ? ` • ${piece.opus}` : ''}
          </p>
        </div>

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
            <span>{activeHeaderKey}</span>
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
          const sysKeySig = getKeySigForMeasure(firstMeasInSystem)

          const ksCount = Math.max(sysKeySig.sharpsCount, sysKeySig.flatsCount)
          const ksStartX = 55
          const ksWidth = ksCount > 0 ? ksCount * 8.5 + 4 : 0
          const accoladeWidth = Math.max(
            isFirstSystem ? 92 : 70,
            ksStartX + ksWidth + (isFirstSystem ? 24 : 8)
          )
          const availableMeasureWidth = SYSTEM_WIDTH - accoladeWidth

          // Pre-scan vertical inter-staff needs for this system so low treble notes (e.g. Test Drive M.1 D3!)
          // and high bass notes NEVER collide between treble and bass staves!
          let lowestTrebleDipPx = 0
          let highestBassRisePx = 0
          for (const mNum of systemMeasures) {
            const mNotes = measuresMap.get(mNum) || []
            const mKs = getKeySigForMeasure(mNum)
            const rClef = getClefForMeasure(mNum, 'right')
            const lClef = getClefForMeasure(mNum, 'left')
            for (const n of mNotes) {
              const p = parseNotePitchForKey(n.noteName, n.midi, mKs)
              if (n.hand !== 'left') {
                const y = getStepYAt(p.step, TREBLE_TOP_Y, rClef)
                lowestTrebleDipPx = Math.max(lowestTrebleDipPx, y - TREBLE_BOTTOM_Y)
              } else {
                const yRel = getStepYAt(p.step, 0, lClef) // negative if above top bass line!
                highestBassRisePx = Math.max(highestBassRisePx, -yRel)
              }
            }
          }
          const dynamicInterGap = Math.max(
            DEFAULT_INTER_STAFF_GAP,
            Math.ceil(lowestTrebleDipPx + highestBassRisePx + 30)
          )
          const sysBassTopY = TREBLE_BOTTOM_Y + dynamicInterGap
          const sysBassBottomY = sysBassTopY + STAFF_HEIGHT
          const sysInterMidY = TREBLE_BOTTOM_Y + Math.round(dynamicInterGap * 0.5)

          // Density-weighted measure widths inside this system
          const rawWeights = systemMeasures.map((mNum, mIdx) => {
            const notesInM = measuresMap.get(mNum) || []
            const slotSet = new Set<number>()
            notesInM.forEach((n) => slotSet.add(Math.round(n.startTime * 25)))
            const curTs = getTimeSignatureForMeasure(mNum)
            const prevTs = mNum > 1 ? getTimeSignatureForMeasure(mNum - 1) : curTs
            const meterChg = mNum > 1 && (curTs[0] !== prevTs[0] || curTs[1] !== prevTs[1])
            const curKs = getKeySigForMeasure(mNum)
            const prevKs = mNum > 1 ? getKeySigForMeasure(mNum - 1) : curKs
            const keyChg = mIdx > 0 && curKs.keyName !== prevKs.keyName
            const rClef = getClefForMeasure(mNum, 'right')
            const lClef = getClefForMeasure(mNum, 'left')
            const prevR = mNum > 1 ? getClefForMeasure(mNum - 1, 'right') : rClef
            const prevL = mNum > 1 ? getClefForMeasure(mNum - 1, 'left') : lClef
            const clefChg = mIdx > 0 && (rClef !== prevR || lClef !== prevL)
            // Density-weighted measure widths inside this system (scales gracefully even for 20-column cadenzas!)
            const densityWeight = Math.max(1.0, Math.pow(Math.max(1, slotSet.size), 0.62))
            const padBoost = (meterChg ? 0.35 : 0) + (clefChg ? 0.35 : 0) + (keyChg ? 0.5 : 0)
            return Math.min(5.2, densityWeight + padBoost)
          })
          const sumWeights = rawWeights.reduce((a, b) => a + b, 0) || 1
          const measureWidths = rawWeights.map((w) => (w / sumWeights) * availableMeasureWidth)
          const measureStarts: number[] = []
          let accX = accoladeWidth
          for (let i = 0; i < systemMeasures.length; i++) {
            measureStarts.push(accX)
            accX += measureWidths[i]
          }

          let minSystemY = TREBLE_TOP_Y - 56
          let maxSystemY = sysBassBottomY + 20

          // Pre-build every measure in this system
          const builtMeasures = systemMeasures.map((mNum, mIdx) => {
            const mStartX = measureStarts[mIdx]
            const measureWidth = measureWidths[mIdx]
            const mEndX = mStartX + measureWidth
            const isCurrent = mNum === currentMeasure
            const notesInMeasure = measuresMap.get(mNum) || []
            const isLastOfPiece = mNum === maxMeasure

            const rightClef = getClefForMeasure(mNum, 'right')
            const leftClef = getClefForMeasure(mNum, 'left')
            const prevRightClef = mNum > 1 ? getClefForMeasure(mNum - 1, 'right') : rightClef
            const prevLeftClef = mNum > 1 ? getClefForMeasure(mNum - 1, 'left') : leftClef
            const showRightClefChange = mIdx > 0 && rightClef !== prevRightClef
            const showLeftClefChange = mIdx > 0 && leftClef !== prevLeftClef

            const curTs = getTimeSignatureForMeasure(mNum)
            const prevTs = mNum > 1 ? getTimeSignatureForMeasure(mNum - 1) : curTs
            const showMeterChange = mNum > 1 && (curTs[0] !== prevTs[0] || curTs[1] !== prevTs[1])

            const curKs = getKeySigForMeasure(mNum)
            const prevKs = mNum > 1 ? getKeySigForMeasure(mNum - 1) : curKs
            const showKeyChange = mIdx > 0 && curKs.keyName !== prevKs.keyName
            const nextKs = mNum < maxMeasure ? getKeySigForMeasure(mNum + 1) : curKs
            const showEndKeyChangeDoubleBar = mNum < maxMeasure && nextKs.keyName !== curKs.keyName

            const sortedNotes = [...notesInMeasure].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
            const nextMeasureNotes = measuresMap.get(mNum + 1)
            const nominalBeats = curTs[0] || 4
            const beatScaleFactor = 4 / (curTs[1] || 4) // 1 for x/4, 0.5 for x/8, 2 for x/2
            const quarterBeatsInBar = getQuarterBeatsPerMeasure(mNum)
            const inferredSecPerQuarter = piece.tempoBpm > 0 ? 60 / piece.tempoBpm : 0.5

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

            // Automatic 8va detection ONLY for truly extreme passages (step >= 23 = E7+ — 6+ ledger lines!)
            // Prevents jarring 1-bar octave jumps on normal high piano passages (e.g. Test Drive M.29 vs M.30)
            const rhNotesRaw = sortedNotes.filter((n) => n.hand !== 'left')
            const maxRhStep = rhNotesRaw.reduce(
              (mx, n) => Math.max(mx, parseNotePitchForKey(n.noteName, n.midi, curKs).step),
              -99
            )
            const minRhStep = rhNotesRaw.reduce(
              (mn, n) => Math.min(mn, parseNotePitchForKey(n.noteName, n.midi, curKs).step),
              99
            )
            const useRight8va =
              rightClef === 'treble' &&
              rhNotesRaw.length > 0 &&
              maxRhStep >= 23 &&
              minRhStep >= 10

            const keyChgWidth = showKeyChange ? Math.max(curKs.sharpsCount, curKs.flatsCount) * 9.0 + 16 : 0
            const extraLeftPad =
              (showMeterChange ? 22 : 0) +
              (showRightClefChange || showLeftClefChange ? 24 : 0) +
              keyChgWidth
            const innerPaddingLeft = 20 + extraLeftPad
            const innerPaddingRight = 16
            const usableMeasureWidth = Math.max(38, measureWidth - innerPaddingLeft - innerPaddingRight)

            // 1. Unified Time-Aligned Columns (35ms window, plus exact beat matching for rolled chords)
            const colMap = new Map<
              number,
              { tKey: number; startTime: number; beat: number; right: VisualNoteEvent[]; left: VisualNoteEvent[]; x: number }
            >()
            sortedNotes.forEach((n) => {
              const beatEst =
                typeof n.beat === 'number' && n.beat >= 1 && n.beat < nominalBeats + 1
                  ? n.beat
                  : 1 + Math.min(nominalBeats - 0.08, Math.max(0, ((n.startTime - mStartTime) / mDuration) * nominalBeats))
              // Group onto 1/24-beat LCM grid so triplets (1/3 = 8/24) & 16ths (1/4 = 6/24) never collide!
              const clusterKey = Math.round(beatEst * 24) / 24
              if (!colMap.has(clusterKey)) {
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

            const columns = Array.from(colMap.values()).sort((a, b) => a.beat - b.beat || a.startTime - b.startTime)

            if (columns.length > 0) {
              // Reserve leading Beat-1 eighth/quarter rest gap if all active hand notes begin on off-beat >= 1.35 (e.g. Champagne Coast M.9-16!)
              const earliestBeat = columns[0].beat
              const startsWithRestPad = earliestBeat >= 1.35 && earliestBeat < 1.85 ? 16 : 0
              const leftBase = mStartX + innerPaddingLeft + startsWithRestPad
              const maxAllowedX = mEndX - innerPaddingRight
              const spanAvail = Math.max(24, maxAllowedX - leftBase)

              // Estimate minimum accidental/arpeggio left overhang per column
              const colLeftClear = columns.map((col) => {
                const countAccs = (arr: VisualNoteEvent[]) => {
                  const uniquePcs = new Set<string>()
                  let c = 0
                  for (const n of arr) {
                    const p = parseNotePitchForKey(n.noteName, n.midi, curKs)
                    const keySigAcc = curKs.keySignatureMap[p.letter] ?? ''
                    if (p.accidental !== keySigAcc) {
                      const k = `${p.letter}:${p.octave}:${p.accidental}`
                      if (!uniquePcs.has(k)) {
                        uniquePcs.add(k)
                        c++
                      }
                    }
                  }
                  return c
                }
                const maxAcc = Math.max(countAccs(col.right), countAccs(col.left))
                const arpExtra = [...col.right, ...col.left].some((n) => Boolean(n.isArpeggio)) ? 10 : 0
                return (maxAcc > 0 ? 11 + Math.min(2, maxAcc - 1) * 8 : 5) + arpExtra
              })

              // Position column 0 cleanly inside leftBase + clearance
              const firstBeatRatio = Math.min(0.85, Math.max(0, earliestBeat - 1) / Math.max(1, nominalBeats))
              columns[0].x = Math.max(leftBase + Math.max(0, colLeftClear[0] - 6), mStartX + innerPaddingLeft + firstBeatRatio * usableMeasureWidth)

              // Proportional rhythmic spacing blended with strict minimum accidental clearance!
              for (let i = 1; i < columns.length; i++) {
                const beatOffset = Math.max(0, columns[i].beat - 1)
                const propX = mStartX + innerPaddingLeft + Math.min(0.94, beatOffset / Math.max(1, nominalBeats)) * usableMeasureWidth
                const minGap = Math.max(14, 9 + colLeftClear[i])
                columns[i].x = Math.max(propX, columns[i - 1].x + minGap)
              }

              const lastCol = columns[columns.length - 1]
              if (lastCol.x > maxAllowedX && columns.length > 1) {
                const firstX = columns[0].x
                const span = lastCol.x - firstX
                const targetSpan = Math.max(12, maxAllowedX - firstX)
                if (span > 0) {
                  const factor = targetSpan / span
                  for (let i = 1; i < columns.length; i++) {
                    columns[i].x = firstX + (columns[i].x - firstX) * factor
                  }
                }
              } else if (columns.length > 1 && lastCol.x < mEndX - innerPaddingRight - 8 && spanAvail > 60) {
                // Keep exact proportional beat coordinates untouched when already comfortably inside measure
              }
            }

            const resolveNoteRhythm = (
              n: VisualNoteEvent,
              colBeat: number
            ): { shape: RhythmShape; tiedForward: boolean } => {
              const rawBeats =
                typeof n.durationBeats === 'number' && n.durationBeats > 0
                  ? n.durationBeats
                  : (n.duration || 0.3) / inferredSecPerQuarter
              const remainingQuarterBeats = Math.max(
                0.125,
                quarterBeatsInBar - Math.max(0, colBeat - 1) * beatScaleFactor
              )
              const overflowsBar = !n.isTieContinuation && rawBeats > remainingQuarterBeats + 0.38
              const nextHasContinuation = Boolean(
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
                tiedForward: Boolean(n.tieToNext || (overflowsBar && nextHasContinuation)),
              }
            }

            // 2. Build Voice Clusters per Staff
            const buildStaffClusters = (hand: 'right' | 'left', clef: ClefType) => {
              const staffTopY = hand === 'right' ? TREBLE_TOP_Y : sysBassTopY
              const middleLineY = staffTopY + LINE_SPACING * 2
              const octaveShiftSteps = hand === 'right' && useRight8va ? -7 : 0
              const measureAccState = new Map<string, '#' | 'b' | '##' | 'bb' | ''>()
              const staffNotesAll = sortedNotes.filter((n) => (hand === 'left' ? n.hand === 'left' : n.hand !== 'left'))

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

                const voiceGroups = new Map<1 | 2, VisualNoteEvent[]>()
                if (explicitMultiVoice) {
                  handNotes.forEach((n) => {
                    const rawV: 1 | 2 = n.voice === 2 ? 2 : 1
                    const v: 1 | 2 = flipExplicitVoices ? (rawV === 1 ? 2 : 1) : rawV
                    if (!voiceGroups.has(v)) voiceGroups.set(v, [])
                    voiceGroups.get(v)!.push(n)
                  })
                } else {
                  const resolved = handNotes.map((n) => resolveNoteRhythm(n, col.beat).shape)
                  const hasHollow = resolved.some((r) => r.hollow)
                  const hasSolid = resolved.some((r) => !r.hollow)
                  const minBeats = Math.min(...resolved.map((r) => r.beats))
                  const maxBeats = Math.max(...resolved.map((r) => r.beats))
                  const hasDistinctRhythms =
                    handNotes.length >= 2 &&
                    ((hasHollow && hasSolid) ||
                      (maxBeats - minBeats >= 0.45 && resolved.some((r, idx) => resolved.some((r2, j) => idx !== j && r.beams !== r2.beams))))

                  if (hasDistinctRhythms) {
                    const threshold = (minBeats + maxBeats) * 0.5
                    const longNotes = handNotes.filter((_, i) => resolved[i].beats >= threshold)
                    const shortNotes = handNotes.filter((_, i) => resolved[i].beats < threshold)
                    if (longNotes.length > 0 && shortNotes.length > 0) {
                      const longAvg = longNotes.reduce((s, n) => s + n.midi, 0) / longNotes.length
                      const shortAvg = shortNotes.reduce((s, n) => s + n.midi, 0) / shortNotes.length
                      const longIsUpper = longAvg >= shortAvg
                      voiceGroups.set(1, longIsUpper ? longNotes : shortNotes)
                      voiceGroups.set(2, longIsUpper ? shortNotes : longNotes)
                    } else {
                      voiceGroups.set(1, handNotes)
                    }
                  } else {
                    voiceGroups.set(1, handNotes)
                  }
                }

                // Never mix hollow & solid heads on one shared stem
                const sanitizedGroups = new Map<1 | 2, VisualNoteEvent[]>()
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

                const hasTwoVoicesHere = sanitizedGroups.size > 1
                const v1MinStepInCol =
                  hasTwoVoicesHere && sanitizedGroups.has(1)
                    ? Math.min(
                        ...sanitizedGroups
                          .get(1)!
                          .map((n) => parseNotePitchForKey(n.noteName, n.midi, curKs).step + octaveShiftSteps)
                      )
                    : 999
                const v1ShapeInCol =
                  hasTwoVoicesHere && sanitizedGroups.has(1)
                    ? resolveNoteRhythm(sanitizedGroups.get(1)![0], col.beat).shape
                    : null

                sanitizedGroups.forEach((vNotes, voice) => {
                  const parsedAll = vNotes
                    .map((n) => {
                      const p = parseNotePitchForKey(n.noteName, n.midi, curKs)
                      const visualStep = p.step + octaveShiftSteps
                      const y = getStepYAt(visualStep, staffTopY, clef)
                      const { shape: rhythm, tiedForward } = resolveNoteRhythm(n, col.beat)
                      const tieTargetCol =
                        tiedForward && !n.isTieContinuation
                          ? columns.slice(colIndex + 1).find((c2) =>
                              (hand === 'left' ? c2.left : c2.right).some((n2) => n2.midi === n.midi)
                            )
                          : undefined
                      return { note: n, parsed: p, visualStep, y, rhythm, tiedForward, tieTargetX: tieTargetCol?.x }
                    })
                    .sort((a, b) => a.visualStep - b.visualStep)

                  // Deduplicate accidental exact unison duplicates within a single voice cluster
                  const parsed: typeof parsedAll = []
                  const seenPitchInVoice = new Set<string>()
                  for (const item of parsedAll) {
                    const uk = `${item.visualStep}:${item.parsed.accidental}`
                    if (!seenPitchInVoice.has(uk)) {
                      seenPitchInVoice.add(uk)
                      parsed.push(item)
                    }
                  }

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

                  // Second-interval notehead displacement (plus Voice 2 unison/2nd offset if crossing Voice 1!)
                  const positioned: PositionedNote[] = []
                  let prevDisplaced = false
                  const orderedForSeconds = isStemUp ? parsed : [...parsed].reverse()
                  const displacementMap = new Map<string, number>()

                  // Check Voice 2 unison / 2nd collision with Voice 1 in the same column
                  const v2MaxStep = Math.max(...parsed.map((p) => p.visualStep))
                  const voice2WholeOffset =
                    voice === 2 &&
                    hasTwoVoicesHere &&
                    v1MinStepInCol < 999 &&
                    (v2MaxStep === v1MinStepInCol
                      ? v1ShapeInCol?.hollow !== clusterRhythm.hollow
                      : v1MinStepInCol - v2MaxStep === 1)
                      ? 10.2
                      : 0

                  for (let i = 0; i < orderedForSeconds.length; i++) {
                    const cur = orderedForSeconds[i]
                    let xOff = voice2WholeOffset
                    if (i > 0) {
                      const prev = orderedForSeconds[i - 1]
                      if (Math.abs(cur.visualStep - prev.visualStep) <= 1 && !prevDisplaced) {
                        xOff = voice2WholeOffset + (isStemUp ? 9.4 : -9.4)
                        prevDisplaced = true
                      } else {
                        prevDisplaced = false
                      }
                    }
                    displacementMap.set(cur.note.id, xOff)
                  }

                  // Stagger vector accidentals horizontally & clear any left-displaced chord noteheads!
                  const clusterLeftShift = Math.min(0, ...Array.from(displacementMap.values()))
                  const placedAccY: { y: number; slot: number }[] = []
                  const topToBottom = [...parsed].sort((a, b) => a.y - b.y)
                  const accInfoMap = new Map<string, { sym: '#' | 'b' | 'n' | '##' | 'bb' | null; xOff: number }>()

                  for (const item of topToBottom) {
                    if (item.note.isTieContinuation) {
                      accInfoMap.set(item.note.id, { sym: null, xOff: 0 })
                      continue
                    }
                    const stateKey = `${item.parsed.letter}:${item.parsed.octave}`
                    const activeAcc = measureAccState.has(stateKey)
                      ? measureAccState.get(stateKey)!
                      : curKs.keySignatureMap[item.parsed.letter] ?? ''
                    let sym: '#' | 'b' | 'n' | '##' | 'bb' | null = null
                    if (item.parsed.accidental !== activeAcc) {
                      if (item.parsed.accidental === '##') sym = '##'
                      else if (item.parsed.accidental === 'bb') sym = 'bb'
                      else if (item.parsed.accidental === '#') sym = '#'
                      else if (item.parsed.accidental === 'b') sym = 'b'
                      else sym = 'n'
                      measureAccState.set(stateKey, item.parsed.accidental)
                    }
                    let accXOff = 0
                    if (sym) {
                      let slot = 0
                      while (placedAccY.some((p) => p.slot === slot && Math.abs(p.y - item.y) < 16.5)) {
                        slot++
                      }
                      placedAccY.push({ y: item.y, slot })
                      const clearanceWidth = sym === '##' || sym === 'bb' ? 14 : 11.5
                      accXOff = clusterLeftShift - clearanceWidth - slot * 9.8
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
                      rhythm: clusterRhythm,
                      tiedForward: item.tiedForward,
                      tiedBackward: Boolean(item.note.isTieContinuation),
                      tieTargetX: item.tieTargetX,
                    })
                  }

                  const isExpected =
                    isHandActive &&
                    isWaitMode &&
                    expectedTargetTime !== null &&
                    expectedNotes.length > 0 &&
                    vNotes.some((n) => !n.isTieContinuation && expectedNotes.includes(n.midi)) &&
                    Math.abs(col.startTime - expectedTargetTime) < 0.045

                  const isSounding =
                    isHandActive &&
                    vNotes.some((n) => {
                      const inPlaySpan =
                        currentTime >= n.startTime - 0.015 &&
                        currentTime < n.startTime + Math.max(0.18, n.duration) - 0.025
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
                    isArpeggio: vNotes.length >= 2 && vNotes.some((n) => Boolean(n.isArpeggio)),
                    isAccent: vNotes.some((n) => Boolean(n.isAccent)),
                    isExpected,
                    isSounding,
                    color,
                  })
                })
              })

              // 3. Build Horizontal Beam Groups with STRICT MuseScore/Henle 1-Beat 16th Grouping!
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

                // Helper: compute beat-group index matching textbook engraving!
                // - 16th/32nd runs ALWAYS break at every quarter-note beat (4 sixteenths per beat — matches Test Drive PDF M.28-30, 40-41, 71!)
                // - Pure 8th-note runs in 4/4 beam in 2-beat half-bar groups (matches Test Drive PDF M.4-11!)
                // - 7/8 beams in [3+2+2] (beats 1-3, 4-5, 6-7)
                // - 6/4, 6/8, 3/8 beam in 3-beat groups; 2/4 beams per 1 beat when 16ths appear, 2 beats for pure 8ths
                const getBeamBucket = (beat: number, hasFineSubdivision: boolean): number => {
                  const b0 = Math.max(0, beat - 1)
                  if (curTs[0] === 7 && curTs[1] === 8) {
                    if (b0 < 3) return 0
                    if (b0 < 5) return 1
                    return 2
                  }
                  if (curTs[0] === 6 || curTs[0] === 3) {
                    return Math.floor((b0 + 0.01) / (hasFineSubdivision && curTs[1] === 4 ? 1 : 3))
                  }
                  if (hasFineSubdivision) {
                    // Strict 1-quarter-beat grouping for 16th & 32nd runs!
                    return Math.floor(b0 + 0.01)
                  }
                  return Math.floor((b0 + 0.01) / 2)
                }

                for (const c of vClusters) {
                  if (c.rhythm.beams === 0) {
                    flushRun()
                    continue
                  }
                  if (currentRun.length > 0) {
                    const prev = currentRun[currentRun.length - 1]
                    const runHasSixteenths =
                      c.rhythm.beams >= 2 || currentRun.some((x) => x.rhythm.beams >= 2)
                    const prevBucket = getBeamBucket(prev.beat, runHasSixteenths)
                    const curBucket = getBeamBucket(c.beat, runHasSixteenths)
                    const beatGap = c.beat - prev.beat
                    // Break on beat boundary, large rest gap (> 0.65 beat for 16ths, > 1.1 for 8ths), or triplet boundary
                    if (
                      curBucket !== prevBucket ||
                      beatGap > (runHasSixteenths ? 0.65 : 1.12) ||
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

              // 4. Engraved Rests (whole, half, quarter, eighth & sixteenth — handles multi-voice & mid-bar offbeats cleanly!)
              const rests: MeasureRest[] = []
              const voice1Clusters = clusters.filter((c) => c.voice === 1)
              const voice2Clusters = clusters.filter((c) => c.voice === 2)
              const hasRealSecondVoice = voice1Clusters.length > 0 && voice2Clusters.length > 0

              const emitRestsForLane = (
                laneClusters: VoiceCluster[],
                laneNotes: VisualNoteEvent[],
                yOff: number,
                checkBeat1Collision: boolean
              ) => {
                const laneXs = laneClusters.map((c) => c.x)
                const collidesLane = (rx: number) => laneXs.some((cx) => Math.abs(cx - rx) < 11.5)
                const intervals = laneNotes.map((n) => {
                  const bStart = Math.max(1, n.beat || 1)
                  const bDur = resolveNoteRhythm(n, bStart).shape.beats / beatScaleFactor
                  return [bStart, bStart + bDur] as [number, number]
                })

                // Check half-bar offbeat entries (e.g. Beat 1.5 in Champagne Coast M.9-16, Beat 4.5 in Ballade M.8/10/12!)
                const firstBeat = Math.min(...laneNotes.map((n) => Math.max(1, n.beat || 1)))
                if (curTs[1] === 8 && firstBeat >= 2.75) {
                  const rx = mStartX + innerPaddingLeft - 4
                  if (!collidesLane(rx)) rests.push({ beat: 1, durationBeats: 2, kind: 'quarter', x: rx, yOffset: yOff, hand })
                } else if (curTs[1] === 8 && firstBeat >= 1.75) {
                  const rx = mStartX + innerPaddingLeft - 4
                  if (!collidesLane(rx)) rests.push({ beat: 1, durationBeats: 1, kind: 'eighth', x: rx, yOffset: yOff, hand })
                } else if (firstBeat >= 1.35 && firstBeat < 1.85) {
                  const rx = mStartX + innerPaddingLeft - 4
                  if (!collidesLane(rx)) rests.push({ beat: 1, durationBeats: 0.5, kind: 'eighth', x: rx, yOffset: yOff, hand })
                }

                // Check mid-bar eighth rest before second half-bar pickup (e.g. Beat 4.5 in 6/4 Ballade M.8/10/12, Beat 3.5 in 4/4!)
                const halfBarStart = nominalBeats === 6 ? 4 : nominalBeats === 4 ? 3 : -1
                if (halfBarStart > 0) {
                  const halfBeatCovered = intervals.some(([s, e]) => s <= halfBarStart + 0.15 && e > halfBarStart + 0.15)
                  const hasOffbeatPickup = intervals.some(([s]) => s >= halfBarStart + 0.35 && s < halfBarStart + 0.85)
                  if (!halfBeatCovered && hasOffbeatPickup) {
                    const pickupCol = columns.find((col) => col.beat >= halfBarStart + 0.35 && col.beat < halfBarStart + 0.85)
                    const rx = pickupCol
                      ? Math.max(mStartX + innerPaddingLeft + 6, pickupCol.x - 16)
                      : mStartX + innerPaddingLeft + ((halfBarStart - 1) / nominalBeats) * usableMeasureWidth
                    if (!collidesLane(rx)) {
                      rests.push({ beat: halfBarStart, durationBeats: 0.5, kind: 'eighth', x: rx, yOffset: yOff, hand })
                    }
                  }
                }

                if (curTs[1] === 4 && nominalBeats >= 2) {
                  let b = firstBeat >= 1.35 && firstBeat < 1.85 ? 2 : 1
                  while (b <= nominalBeats) {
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
                          if (!checkBeat1Collision || !collidesLane(rx)) {
                            rests.push({ beat: cursor, durationBeats: 2, kind: 'half', x: rx, yOffset: yOff, hand })
                          }
                          cursor += 2
                          rem -= 2
                        } else {
                          const nearbyCol = columns.find((col) => Math.abs(col.beat - cursor) < 0.15)
                          const rx = nearbyCol
                            ? nearbyCol.x
                            : mStartX + innerPaddingLeft + Math.min(0.9, (cursor - 1) / nominalBeats) * usableMeasureWidth
                          if (!checkBeat1Collision || !collidesLane(rx)) {
                            rests.push({ beat: cursor, durationBeats: 1, kind: 'quarter', x: rx, yOffset: yOff, hand })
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

              if (notesInMeasure.length > 0) {
                if (staffNotesAll.length === 0) {
                  if (nominalBeats >= 2) {
                    rests.push({
                      beat: 1,
                      durationBeats: nominalBeats,
                      kind: 'whole',
                      x: mStartX + innerPaddingLeft + usableMeasureWidth * 0.45,
                      hand,
                    })
                  }
                } else if (hasRealSecondVoice) {
                  // Polyphonic multi-voice measure (e.g. Ballade M.9-25 6/4!): emit Voice 2's own rests cleanly underneath Voice 1!
                  // Skip spurious trailing rests if Voice 2 only contains a Beat-1 cross-barline tie resolution (e.g. Ballade M.33 cadenza).
                  const v2NotesAll = voice2Clusters.flatMap((c) => c.notes.map((pn) => pn.note))
                  if (v2NotesAll.length > 0 && !v2NotesAll.every((n) => n.isTieContinuation)) {
                    emitRestsForLane(voice2Clusters, v2NotesAll, 12, false)
                  }
                } else {
                  emitRestsForLane(clusters, staffNotesAll, 0, true)
                }
              }

              for (const c of clusters) {
                minSystemY = Math.min(minSystemY, c.highestY - 12)
                maxSystemY = Math.max(maxSystemY, c.lowestY + 12)
                if (c.rhythm.hasStem) {
                  minSystemY = Math.min(minSystemY, c.stemEndY - 8)
                  maxSystemY = Math.max(maxSystemY, c.stemEndY + 8)
                }
                if (c.isAccent) {
                  minSystemY = Math.min(minSystemY, c.highestY - 20)
                  maxSystemY = Math.max(maxSystemY, c.lowestY + 20)
                }
                if (showFingering && c.notes.some((pn) => pn.note.finger)) {
                  if (hand === 'right') minSystemY = Math.min(minSystemY, Math.min(c.highestY - 20, c.stemEndY - 14))
                  else maxSystemY = Math.max(maxSystemY, Math.max(c.lowestY + 20, c.stemEndY + 18))
                }
              }
              for (const bg of beamGroups) {
                minSystemY = Math.min(minSystemY, bg.yStart - 12, bg.yEnd - 12)
                maxSystemY = Math.max(maxSystemY, bg.yStart + 12, bg.yEnd + 12)
              }

              return { clusters, beamGroups, beamedClusterIds, rests, isHandActive }
            }

            const rhData = buildStaffClusters('right', rightClef)
            const lhData = buildStaffClusters('left', leftClef)

            // Wait Mode Guide Column anchor & dynamic vertical bounds across BOTH staves (encloses low bass & high treble ledger notes!)
            const expectedClustersHere = [...rhData.clusters, ...lhData.clusters].filter((c) => c.isExpected)
            const waitColumnX =
              expectedClustersHere.length > 0 ? expectedClustersHere[0].x : null
            const waitColTopY =
              expectedClustersHere.length > 0
                ? Math.min(TREBLE_TOP_Y - 12, ...expectedClustersHere.map((c) => c.highestY - 10))
                : TREBLE_TOP_Y - 12
            const waitColBottomY =
              expectedClustersHere.length > 0
                ? Math.max(sysBassBottomY + 14, ...expectedClustersHere.map((c) => c.lowestY + 12))
                : sysBassBottomY + 14
            const waitLabelText =
              expectedClustersHere.length > 0
                ? handMode === 'right'
                  ? 'WAIT • RH'
                  : handMode === 'left'
                  ? 'WAIT • LH'
                  : 'WAIT'
                : null

            // Collision-free vertical headroom above treble staff for measure #, ★ START badge, WAIT pointer & tempo text!
            const rhLeftZoneHighY = rhData.clusters
              .filter((c) => c.x < mStartX + innerPaddingLeft + 34)
              .reduce((mn, c) => Math.min(mn, c.highestY - 8, c.isStemUp ? c.stemEndY - 6 : c.highestY - 8), TREBLE_TOP_Y - 4)
            const rhAnyHighY = rhData.clusters.reduce(
              (mn, c) => Math.min(mn, c.highestY - 8, c.isStemUp ? c.stemEndY - 6 : c.highestY - 8),
              TREBLE_TOP_Y - 4
            )
            const measNumY = Math.min(TREBLE_TOP_Y - 12, rhLeftZoneHighY - 8)
            const waitNearMeasNum = waitColumnX !== null && waitColumnX - 24 < mStartX + 34
            const waitArrowY = waitNearMeasNum
              ? Math.min(waitColTopY - 4, measNumY - 14)
              : Math.min(waitColTopY - 4, TREBLE_TOP_Y - 22, rhAnyHighY - 14)
            const startBadgeTopY = Math.min(TREBLE_TOP_Y - 56, measNumY - 36, waitArrowY - 32)
            const tempoTextY = Math.min(TREBLE_TOP_Y - 43, rhAnyHighY - 24)

            minSystemY = Math.min(minSystemY, measNumY - 16)
            if (waitColumnX !== null) {
              minSystemY = Math.min(minSystemY, waitArrowY - 20)
              maxSystemY = Math.max(maxSystemY, waitColBottomY + 6)
            }
            if (mNum === startMeasure) minSystemY = Math.min(minSystemY, startBadgeTopY - 6)
            if (piece.measureMarkings?.[mNum]?.tempo) minSystemY = Math.min(minSystemY, tempoTextY - 14)
            if (useRight8va) {
              minSystemY = Math.min(minSystemY, rhAnyHighY - 26)
            }

            // Pick a clean inter-staff Y for dynamic/expression text that avoids Beat 1 beams/stems (e.g. Moonlight M.5 / BV M.25!)
            const beat1InterCollisions = [...rhData.clusters, ...lhData.clusters].filter(
              (c) => c.x < mStartX + innerPaddingLeft + 85 && c.x >= mStartX
            )
            const lowestBeat1RH = beat1InterCollisions
              .filter((c) => c.hand === 'right')
              .reduce((mx, c) => Math.max(mx, c.lowestY, !c.isStemUp ? c.stemEndY : c.lowestY), TREBLE_BOTTOM_Y)
            const highestBeat1LH = beat1InterCollisions
              .filter((c) => c.hand === 'left')
              .reduce((mn, c) => Math.min(mn, c.highestY - 8, c.isStemUp ? c.stemEndY - 12 : c.highestY - 8), sysBassTopY)
            const expressionY =
              lowestBeat1RH > sysInterMidY - 10 && highestBeat1LH >= sysBassTopY - 8
                ? Math.min(sysBassTopY - 5, Math.max(sysInterMidY + 12, lowestBeat1RH + 11))
                : highestBeat1LH < sysInterMidY + 10 && lowestBeat1RH <= TREBLE_BOTTOM_Y + 8
                ? Math.max(TREBLE_BOTTOM_Y + 12, Math.min(sysInterMidY - 10, highestBeat1LH - 6))
                : sysInterMidY + 4

            const playheadRatio = Math.max(0, Math.min(1, (currentTime - mStartTime) / mDuration))
            const playheadX = mStartX + innerPaddingLeft + playheadRatio * usableMeasureWidth

            return {
              mNum,
              mIdx,
              mStartX,
              mEndX,
              measureWidth,
              mStartTime,
              mEndTime,
              mDuration,
              innerPaddingLeft,
              usableMeasureWidth,
              isCurrent,
              sortedNotes,
              isLastOfPiece,
              rightClef,
              leftClef,
              showRightClefChange,
              showLeftClefChange,
              curTs,
              showMeterChange,
              curKs,
              showKeyChange,
              keyChgWidth,
              showEndKeyChangeDoubleBar,
              columns,
              rhData,
              lhData,
              useRight8va,
              measNumY,
              waitArrowY,
              waitColumnX,
              waitColTopY,
              waitColBottomY,
              waitLabelText,
              startBadgeTopY,
              tempoTextY,
              expressionY,
              playheadX,
              marking: piece.measureMarkings?.[mNum],
            }
          })

          // Build exact multi-span angled Pedal Brackets across this system from real PedalEvents!
          const sysStartTime = builtMeasures[0]?.mStartTime ?? 0
          const sysEndTime = builtMeasures[builtMeasures.length - 1]?.mEndTime ?? sysStartTime + 4
          const timeToSystemX = (t: number): number => {
            for (const bm of builtMeasures) {
              if (t <= bm.mEndTime + 0.02 || bm === builtMeasures[builtMeasures.length - 1]) {
                const frac = Math.max(0, Math.min(1, (t - bm.mStartTime) / bm.mDuration))
                return bm.mStartX + bm.innerPaddingLeft * 0.5 + frac * (bm.measureWidth - bm.innerPaddingLeft * 0.5)
              }
            }
            return accoladeWidth
          }

          const systemPedalBrackets: { x1: number; x2: number; startsHere: boolean; endsHere: boolean; isHalf: boolean; retakeStart?: boolean; retakeEnd?: boolean }[] = []
          if (piece.pedalEvents && piece.pedalEvents.length > 0) {
            for (const p of piece.pedalEvents) {
              const pEnd = p.startTime + Math.max(0.25, p.duration || 1.2)
              if (pEnd < sysStartTime + 0.04 || p.startTime > sysEndTime - 0.04) continue
              const startsHere = p.startTime >= sysStartTime - 0.04
              const endsHere = pEnd <= sysEndTime + 0.04
              const x1 = startsHere ? Math.max(accoladeWidth + 4, timeToSystemX(p.startTime)) : accoladeWidth + 2
              const x2 = endsHere ? Math.min(SYSTEM_WIDTH - 4, timeToSystemX(pEnd)) : SYSTEM_WIDTH - 2
              if (x2 - x1 >= 12) {
                systemPedalBrackets.push({
                  x1,
                  x2,
                  startsHere,
                  endsHere,
                  isHalf: p.type === 'half' || (p.depth > 0 && p.depth <= 75),
                })
              }
            }
            // Merge touching/continuous pedal transitions with crisp ^ retake notches (just like Champagne Coast PDF!)
            for (let i = 0; i + 1 < systemPedalBrackets.length; i++) {
              const cur = systemPedalBrackets[i]
              const nxt = systemPedalBrackets[i + 1]
              if (cur.endsHere && nxt.startsHere && !cur.isHalf && !nxt.isHalf && Math.abs(nxt.x1 - cur.x2) <= 10) {
                const mid = (cur.x2 + nxt.x1) * 0.5
                cur.x2 = mid
                cur.retakeEnd = true
                nxt.x1 = mid
                nxt.retakeStart = true
              }
            }
          }

          const anyPedalInSystem = systemPedalBrackets.length > 0
          const svgMinY = Math.min(0, Math.floor(minSystemY - 10))
          const dynamicPedalY = Math.max(sysBassBottomY + 26, Math.ceil(maxSystemY + 12))
          const svgMaxY = anyPedalInSystem
            ? dynamicPedalY + 18
            : Math.max(sysBassBottomY + 26, Math.ceil(maxSystemY + 16))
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
                  d={`M 14 ${TREBLE_TOP_Y} C 4 ${TREBLE_TOP_Y + 22}, 4 ${sysInterMidY - 12}, 0 ${sysInterMidY} C 4 ${sysInterMidY + 12}, 4 ${sysBassBottomY - 22}, 14 ${sysBassBottomY}`}
                  fill="none"
                  stroke={inkColor}
                  strokeWidth="2.2"
                />
                <line x1="16" y1={TREBLE_TOP_Y} x2="16" y2={sysBassBottomY} stroke={inkColor} strokeWidth="1.6" />

                {sysRightClef === 'treble' ? (
                  <TrebleClefGlyph x={20} topY={TREBLE_TOP_Y} color={inkColor} />
                ) : (
                  <BassClefGlyph x={20} topY={TREBLE_TOP_Y} color={inkColor} />
                )}

                {sysLeftClef === 'treble' ? (
                  <TrebleClefGlyph x={20} topY={sysBassTopY} color={inkColor} />
                ) : (
                  <BassClefGlyph x={20} topY={sysBassTopY} color={inkColor} />
                )}

                {/* Per-System Active Key Signature (handles mid-piece modulations like D Major -> E Major!) */}
                {renderKeySignatureAt(sysKeySig, TREBLE_TOP_Y, sysRightClef, ksStartX, `sys-${system.systemIndex}-r`)}
                {renderKeySignatureAt(sysKeySig, sysBassTopY, sysLeftClef, ksStartX, `sys-${system.systemIndex}-l`)}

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
                      <text x={accoladeWidth - 11} y={sysBassTopY + LINE_SPACING * 1.7}>
                        {ts[0]}
                      </text>
                      <text x={accoladeWidth - 11} y={sysBassTopY + LINE_SPACING * 3.7}>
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
                      y1={sysBassTopY + i * LINE_SPACING}
                      x2={SYSTEM_WIDTH}
                      y2={sysBassTopY + i * LINE_SPACING}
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
                    isLastOfPiece,
                    rightClef,
                    leftClef,
                    showRightClefChange,
                    showLeftClefChange,
                    curTs,
                    showMeterChange,
                    curKs,
                    showKeyChange,
                    keyChgWidth,
                    showEndKeyChangeDoubleBar,
                    rhData,
                    lhData,
                    useRight8va,
                    measNumY,
                    waitArrowY,
                    waitColumnX,
                    waitColTopY,
                    waitColBottomY,
                    waitLabelText,
                    startBadgeTopY,
                    tempoTextY,
                    expressionY,
                    playheadX,
                    marking,
                  } = m

                  const renderStaffLayer = (data: typeof rhData, hand: 'right' | 'left') => {
                    const topY = hand === 'right' ? TREBLE_TOP_Y : sysBassTopY
                    const midLineY = topY + LINE_SPACING * 2
                    const cKey = (c: VoiceCluster) => `${c.hand}-${c.voice}-${c.tKey}`

                    return (
                      <g opacity={data.isHandActive ? 1 : 0.28}>
                        {/* Rests (whole, half, quarter, eighth & sixteenth) */}
                        {data.rests.map((rest, rIdx) => (
                          <g key={`rest-${hand}-${mNum}-${rIdx}`} transform={`translate(${rest.x}, ${midLineY + (rest.yOffset || 0)}) scale(${rest.yOffset ? 0.86 : 1})`}>
                            {rest.kind === 'whole' && (
                              <rect x="-5.5" y={-LINE_SPACING} width="11" height="4.5" fill={inkColor} />
                            )}
                            {rest.kind === 'half' && (
                              <rect x="-5.5" y="-4.5" width="11" height="4.5" fill={inkColor} />
                            )}
                            {rest.kind === 'quarter' && <path d={QUARTER_REST_PATH} fill={inkColor} />}
                            {rest.kind === 'eighth' && (
                              <g fill={inkColor} stroke={inkColor} strokeWidth="1.4">
                                <circle cx="-2" cy="-3" r="2.1" />
                                <path d="M 0 -2 Q 3 -1 3.5 -4 L -1 9" fill="none" />
                              </g>
                            )}
                            {rest.kind === 'sixteenth' && (
                              <g fill={inkColor} stroke={inkColor} strokeWidth="1.35">
                                <circle cx="-2.2" cy="-4" r="1.9" />
                                <circle cx="-3.6" cy="2" r="1.9" />
                                <path d="M -0.2 -3 Q 2.8 -2 3.3 -5 L -2.2 11" fill="none" />
                                <path d="M -1.6 3 Q 1.4 4 1.9 1" fill="none" />
                              </g>
                            )}
                          </g>
                        ))}

                        {/* Horizontal Beams */}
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
                                const offset = dir * (level - 1) * 5.0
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
                          const dotBaseX = cluster.x + (hasDisplacedRight ? 18 : 9.4)
                          const placedDotYs: number[] = []
                          const minAccX = cluster.notes.reduce(
                            (mn, pn) => (pn.accidental ? Math.min(mn, pn.accidentalXOffset) : mn),
                            0
                          )

                          return (
                            <g key={`vc-${hand}-${mNum}-${cluster.voice}-${cluster.tKey}`}>
                              {/* Rolled Arpeggio Wavy Line (e.g. Test Drive M.1!) */}
                              {cluster.isArpeggio && (
                                <ArpeggioSquiggle
                                  x={cluster.x + (minAccX < 0 ? minAccX - 7 : -13)}
                                  topY={cluster.highestY}
                                  bottomY={cluster.lowestY}
                                  color={cluster.color}
                                />
                              )}

                              {/* Articulation Accent Wedge (>) */}
                              {cluster.isAccent && (
                                <path
                                  d={
                                    cluster.isStemUp
                                      ? `M ${cluster.x - 5} ${cluster.lowestY + 11} L ${cluster.x + 5} ${cluster.lowestY + 14} L ${cluster.x - 5} ${cluster.lowestY + 17}`
                                      : `M ${cluster.x - 5} ${cluster.highestY - 19} L ${cluster.x + 5} ${cluster.highestY - 16} L ${cluster.x - 5} ${cluster.highestY - 13}`
                                  }
                                  fill="none"
                                  stroke={cluster.color}
                                  strokeWidth="1.5"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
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

                              {/* Noteheads, Ledger Lines, Accidentals, Dots, Ties & Fingerings */}
                              {cluster.notes.map((pn, nIdx) => {
                                const nx = cluster.x + pn.xOffset
                                const ny = pn.y
                                const ledgers = getLedgerLinesAt(ny, topY)
                                const isWholeNote = cluster.rhythm.kind === 'whole'
                                const isHollow = cluster.rhythm.hollow
                                const distFromTop = ny - topY
                                const isOnLine =
                                  Math.abs(Math.round(distFromTop / LINE_SPACING) * LINE_SPACING - distFromTop) < 1.2
                                let dotY = isOnLine ? ny - 3.4 : ny
                                if (cluster.rhythm.dots > 0 && placedDotYs.some((py) => Math.abs(py - dotY) < 4)) {
                                  dotY = ny + 3.4
                                }
                                if (cluster.rhythm.dots > 0) placedDotYs.push(dotY)
                                // Chord tie direction: upper notes curve UP, bottom note curves DOWN
                                const tieCurvesUp =
                                  cluster.notes.length > 1
                                    ? nIdx >= Math.ceil(cluster.notes.length / 2)
                                    : !cluster.isStemUp

                                const isNoteExpected =
                                  cluster.isExpected &&
                                  !pn.note.isTieContinuation &&
                                  expectedNotes.includes(pn.note.midi)
                                const isNoteHitNow =
                                  isNoteExpected && Boolean(activeNotes && activeNotes.has(pn.note.midi))
                                const noteHeadColor = isNoteHitNow
                                  ? '#10b981'
                                  : isNoteExpected
                                  ? '#f59e0b'
                                  : cluster.isExpected
                                  ? inkColor
                                  : cluster.color
                                const tieEndX = pn.tieTargetX
                                  ? Math.max(nx + 14, pn.tieTargetX - 6)
                                  : Math.min(mEndX + 9, nx + 26)
                                const tieMidX = (nx + 6 + tieEndX) * 0.5

                                return (
                                  <g key={`note-${pn.note.id}`}>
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

                                    {pn.accidental && (
                                      <VectorAccidental
                                        type={pn.accidental}
                                        x={cluster.x + pn.accidentalXOffset}
                                        y={ny}
                                        color={noteHeadColor}
                                        scale={0.92}
                                      />
                                    )}

                                    {isNoteExpected && (
                                      <ellipse
                                        cx={nx}
                                        cy={ny}
                                        rx="7.6"
                                        ry="5.5"
                                        transform={`rotate(-22 ${nx} ${ny})`}
                                        fill={isNoteHitNow ? 'rgba(16, 185, 129, 0.30)' : 'rgba(245, 158, 11, 0.28)'}
                                      />
                                    )}

                                    {isWholeNote ? (
                                      <g>
                                        <ellipse
                                          cx={nx}
                                          cy={ny}
                                          rx="6.2"
                                          ry="4.2"
                                          fill={pageBgColor}
                                          stroke={noteHeadColor}
                                          strokeWidth="1.8"
                                        />
                                        <ellipse
                                          cx={nx}
                                          cy={ny}
                                          rx="2.6"
                                          ry="3.1"
                                          transform={`rotate(24 ${nx} ${ny})`}
                                          fill={pageBgColor}
                                          stroke={noteHeadColor}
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
                                        fill={isHollow ? pageBgColor : noteHeadColor}
                                        stroke={noteHeadColor}
                                        strokeWidth={isHollow ? '1.7' : '0'}
                                      />
                                    )}

                                    {cluster.rhythm.dots > 0 && (
                                      <circle cx={dotBaseX} cy={dotY} r="1.95" fill={noteHeadColor} />
                                    )}

                                    {/* Outgoing Tie Arc (reaches exact intra-bar note or across barline!) */}
                                    {pn.tiedForward && (
                                      <path
                                        d={
                                          tieCurvesUp
                                            ? `M ${nx + 6} ${ny - 3.5} Q ${tieMidX} ${ny - 9.5} ${tieEndX} ${ny - 3.5}`
                                            : `M ${nx + 6} ${ny + 3.5} Q ${tieMidX} ${ny + 9.5} ${tieEndX} ${ny + 3.5}`
                                        }
                                        fill="none"
                                        stroke={cluster.color}
                                        strokeWidth="1.35"
                                        strokeLinecap="round"
                                      />
                                    )}

                                    {/* Incoming Tie Arc from previous barline/system */}
                                    {pn.tiedBackward && (
                                      <path
                                        d={
                                          tieCurvesUp
                                            ? `M ${Math.max(mStartX - 6, nx - 18)} ${ny - 3.5} Q ${nx - 11} ${ny - 9} ${nx - 6} ${ny - 3.5}`
                                            : `M ${Math.max(mStartX - 6, nx - 18)} ${ny + 3.5} Q ${nx - 11} ${ny + 9} ${nx - 6} ${ny + 3.5}`
                                        }
                                        fill="none"
                                        stroke={cluster.color}
                                        strokeWidth="1.35"
                                        strokeLinecap="round"
                                      />
                                    )}

                                    {pn.note.isStaccato &&
                                      nIdx === (cluster.isStemUp ? 0 : cluster.notes.length - 1) && (
                                        <circle
                                          cx={nx}
                                          cy={cluster.isStemUp ? ny + 8.5 : ny - 8.5}
                                          r="1.7"
                                          fill={cluster.color}
                                        />
                                      )}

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
                                                    sysBassBottomY + 13,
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
                      {/* Loop Range Highlight */}
                      {isLooping && loopRange && mNum >= loopRange[0] && mNum <= loopRange[1] && (
                        <g>
                          <rect
                            x={mStartX}
                            y={TREBLE_TOP_Y - 12}
                            width={measureWidth}
                            height={sysBassBottomY - TREBLE_TOP_Y + 20}
                            fill={isDark ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.05)'}
                            stroke={isDark ? 'rgba(59, 130, 246, 0.3)' : 'rgba(59, 130, 246, 0.25)'}
                            strokeWidth="1"
                            strokeDasharray="4 2"
                            rx="4"
                          />
                          {mNum === loopRange[0] && (
                            <text x={mStartX + 4} y={TREBLE_TOP_Y - 14} fill="#3b82f6" fontFamily="monospace" fontSize="8" fontWeight="bold">
                              ⟲ LOOP START
                            </text>
                          )}
                          {mNum === loopRange[1] && (
                            <text x={mEndX - 4} y={TREBLE_TOP_Y - 14} fill="#3b82f6" fontFamily="monospace" fontSize="8" fontWeight="bold" textAnchor="end">
                              LOOP END ⟲
                            </text>
                          )}
                        </g>
                      )}

                      {/* Start Measure Badge (Collision-free above high treble notes & WAIT badge!) */}
                      {mNum === startMeasure && (
                        <g>
                          <rect x={mStartX + 2} y={startBadgeTopY} width={68} height={15} rx={4} fill="#f59e0b" />
                          <text
                            x={mStartX + 36}
                            y={startBadgeTopY + 10.5}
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

                      {/* Active Measure Wash (subtle in Wait Mode so the exact chord guide column pops!) */}
                      {isCurrent && (
                        <rect
                          x={mStartX}
                          y={TREBLE_TOP_Y - 8}
                          width={measureWidth}
                          height={sysBassBottomY - TREBLE_TOP_Y + 16}
                          fill={
                            isWaitMode
                              ? isDark
                                ? 'rgba(245, 158, 11, 0.05)'
                                : 'rgba(245, 158, 11, 0.04)'
                              : isDark
                              ? 'rgba(245, 158, 11, 0.12)'
                              : 'rgba(245, 158, 11, 0.08)'
                          }
                          rx="4"
                        />
                      )}

                      {/* Grand-Staff Luminous Wait Mode Guide Column (unmistakable across BOTH RH & LH staves!) */}
                      {isWaitMode && waitColumnX !== null && (
                        <g>
                          <rect
                            x={waitColumnX - 13}
                            y={waitColTopY}
                            width={26}
                            height={waitColBottomY - waitColTopY}
                            rx={6}
                            fill={isDark ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.12)'}
                            stroke="rgba(245, 158, 11, 0.48)"
                            strokeWidth="1.15"
                            strokeDasharray="3 2"
                          />
                          <line
                            x1={waitColumnX}
                            y1={waitColTopY}
                            x2={waitColumnX}
                            y2={waitColBottomY}
                            stroke="#f59e0b"
                            strokeWidth="1.5"
                            opacity="0.65"
                          />
                        </g>
                      )}

                      {/* Automatic 8va Octave Bracket */}
                      {useRight8va && (() => {
                        const rhHighY = rhData.clusters.length
                          ? Math.min(...rhData.clusters.map((c) => Math.min(c.highestY - 12, c.isStemUp ? c.stemEndY - 8 : c.highestY - 12)))
                          : TREBLE_TOP_Y - 25
                        const octY = Math.min(TREBLE_TOP_Y - 26, rhHighY - 4)
                        return (
                          <g>
                            <text x={mStartX + 24} y={octY + 3.5} fontSize="10" fontFamily="serif" fontStyle="italic" fontWeight="bold" fill={dimInkColor}>
                              8va
                            </text>
                            <line x1={mStartX + 43} y1={octY} x2={mEndX - 6} y2={octY} stroke={dimInkColor} strokeWidth="1.1" strokeDasharray="3 2.5" />
                            <line x1={mEndX - 6} y1={octY} x2={mEndX - 6} y2={octY + 7} stroke={dimInkColor} strokeWidth="1.1" />
                          </g>
                        )
                      })()}

                      {/* Measure Number Touch Target (Dynamically raised above high treble ledger lines!) */}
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
                          y={measNumY - 12}
                          width={34}
                          height={18}
                          rx={4}
                          fill={mNum === startMeasure ? 'rgba(245, 158, 11, 0.18)' : 'transparent'}
                        />
                        <text
                          x={mStartX + 5}
                          y={measNumY}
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
                        <text x={mStartX + (mNum === startMeasure ? 76 : 26)} y={tempoTextY} fontSize="11.5" fontFamily="serif" fontWeight="800" fill={inkColor}>
                          {marking.tempo}
                        </text>
                      )}

                      {/* Mid-System Key Signature Change (e.g. HTTYD M.54 E Major 4 sharps!) */}
                      {showKeyChange && (
                        <g>
                          {renderKeySignatureAt(curKs, TREBLE_TOP_Y, rightClef, mStartX + 8, `m-${mNum}-kr`)}
                          {renderKeySignatureAt(curKs, sysBassTopY, leftClef, mStartX + 8, `m-${mNum}-kl`)}
                        </g>
                      )}

                      {/* Mid-Piece Time Signature Change (e.g. Ballade 6/4, HTTYD 2/4 & 7/8!) */}
                      {showMeterChange && (
                        <g fill={inkColor} fontFamily="serif" fontWeight="900" fontSize="15" textAnchor="middle">
                          <text x={mStartX + 12 + (showKeyChange ? keyChgWidth : 0)} y={TREBLE_TOP_Y + LINE_SPACING * 1.7}>
                            {curTs[0]}
                          </text>
                          <text x={mStartX + 12 + (showKeyChange ? keyChgWidth : 0)} y={TREBLE_TOP_Y + LINE_SPACING * 3.7}>
                            {curTs[1]}
                          </text>
                          <text x={mStartX + 12 + (showKeyChange ? keyChgWidth : 0)} y={sysBassTopY + LINE_SPACING * 1.7}>
                            {curTs[0]}
                          </text>
                          <text x={mStartX + 12 + (showKeyChange ? keyChgWidth : 0)} y={sysBassTopY + LINE_SPACING * 3.7}>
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
                          <TrebleClefGlyph x={mStartX + 4} topY={sysBassTopY + 3} color={inkColor} scale={0.78} />
                        ) : (
                          <BassClefGlyph x={mStartX + 4} topY={sysBassTopY + 2} color={inkColor} scale={0.82} />
                        ))}

                      {/* Barlines (Final thick double, Key-Change double, or single barline) */}
                      {isLastOfPiece ? (
                        <g>
                          <line x1={mEndX - 4} y1={TREBLE_TOP_Y} x2={mEndX - 4} y2={sysBassBottomY} stroke={barlineColor} strokeWidth="1.2" />
                          <line x1={mEndX - 1} y1={TREBLE_TOP_Y} x2={mEndX - 1} y2={sysBassBottomY} stroke={barlineColor} strokeWidth="3.2" />
                        </g>
                      ) : showEndKeyChangeDoubleBar ? (
                        <g>
                          <line x1={mEndX - 3.5} y1={TREBLE_TOP_Y} x2={mEndX - 3.5} y2={sysBassBottomY} stroke={barlineColor} strokeWidth="1.2" />
                          <line x1={mEndX} y1={TREBLE_TOP_Y} x2={mEndX} y2={sysBassBottomY} stroke={barlineColor} strokeWidth="1.4" />
                        </g>
                      ) : (
                        <line x1={mEndX} y1={TREBLE_TOP_Y} x2={mEndX} y2={sysBassBottomY} stroke={barlineColor} strokeWidth="1.3" />
                      )}

                      {/* Dynamics & Expression */}
                      {(marking?.dynamic || marking?.expression) && (
                        <text
                          x={mStartX + (showMeterChange ? 26 : 10)}
                          y={expressionY}
                          fontSize="11.5"
                          fontFamily="serif"
                          fontStyle="italic"
                          fontWeight="800"
                          fill={isDark ? '#fbbf24' : '#854d0e'}
                        >
                          {marking.dynamic || ''}
                          {marking.dynamic && marking.expression ? ' ' : ''}
                          {marking.expression ? (
                            <tspan fontWeight="600" fontSize="10.2">
                              {marking.expression}
                            </tspan>
                          ) : null}
                        </text>
                      )}

                      {marking?.hairpin === 'decresc' && (
                        <path
                          d={`M ${mStartX + 18} ${sysInterMidY - 4} L ${mEndX - 14} ${sysInterMidY + 1} L ${mStartX + 18} ${sysInterMidY + 6}`}
                          fill="none"
                          stroke={isDark ? '#fbbf24' : '#854d0e'}
                          strokeWidth="1.2"
                        />
                      )}
                      {marking?.hairpin === 'cresc' && (
                        <path
                          d={`M ${mEndX - 14} ${sysInterMidY - 4} L ${mStartX + 18} ${sysInterMidY + 1} L ${mEndX - 14} ${sysInterMidY + 6}`}
                          fill="none"
                          stroke={isDark ? '#fbbf24' : '#854d0e'}
                          strokeWidth="1.2"
                        />
                      )}

                      {/* Engraved Right Hand & Left Hand Notation */}
                      {renderStaffLayer(rhData, 'right')}
                      {renderStaffLayer(lhData, 'left')}

                      {/* Flow Mode Real-Time Playhead Sweep vs Wait Mode Top Chord Pill */}
                      {isCurrent && !isWaitMode && sortedNotes.length > 0 && (
                        <g>
                          <line x1={playheadX} y1={TREBLE_TOP_Y - 8} x2={playheadX} y2={sysBassBottomY + 12} stroke="#f59e0b" strokeWidth="2.2" />
                          <circle cx={playheadX} cy={TREBLE_TOP_Y - 8} r="3.5" fill="#f59e0b" />
                          <circle cx={playheadX} cy={sysBassBottomY + 12} r="3.5" fill="#f59e0b" />
                        </g>
                      )}
                      {isWaitMode && waitColumnX !== null && waitLabelText && (
                        <g>
                          <rect
                            x={waitColumnX - (waitLabelText.length > 5 ? 27 : 19)}
                            y={waitArrowY - 15}
                            width={waitLabelText.length > 5 ? 54 : 38}
                            height={14}
                            rx={7}
                            fill="#f59e0b"
                          />
                          <text
                            x={waitColumnX}
                            y={waitArrowY - 5.2}
                            fontSize="8"
                            fontWeight="900"
                            fontFamily="sans-serif"
                            fill="#09090b"
                            textAnchor="middle"
                          >
                            {waitLabelText}
                          </text>
                        </g>
                      )}
                    </g>
                  )
                })}

                {/* Authentic Multi-Span Angled Pedal Brackets & ^ Retake Notches */}
                {systemPedalBrackets.map((pb, pIdx) => (
                  <g key={`ped-b-${system.systemIndex}-${pIdx}`}>
                    <path
                      d={
                        (pb.retakeStart
                          ? `M ${pb.x1} ${dynamicPedalY + 1.5} L ${pb.x1 + 3.5} ${dynamicPedalY + 8}`
                          : pb.startsHere
                          ? `M ${pb.x1} ${dynamicPedalY} L ${pb.x1} ${dynamicPedalY + 8}`
                          : `M ${pb.x1} ${dynamicPedalY + 8}`) +
                        (pb.retakeEnd
                          ? ` L ${pb.x2 - 3.5} ${dynamicPedalY + 8} L ${pb.x2} ${dynamicPedalY + 1.5}`
                          : ` L ${pb.x2} ${dynamicPedalY + 8}` +
                            (pb.endsHere ? ` L ${pb.x2} ${dynamicPedalY}` : ''))
                      }
                      fill="none"
                      stroke={pb.isHalf ? '#0ea5e9' : dimInkColor}
                      strokeWidth="1.15"
                      strokeDasharray={pb.isHalf ? '4 2' : undefined}
                      strokeLinejoin="round"
                    />
                  </g>
                ))}
              </svg>
            </div>
          )
        })}
      </div>
    </div>
  )
}
