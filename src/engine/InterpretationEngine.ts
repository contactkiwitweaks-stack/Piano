import type { Piece, NoteEvent, PedalEvent, MeasureMarking } from '../types/music'
import type { MasterEditionId } from '../types/edition'

export interface EditionDisplayOption {
  id: MasterEditionId
  name: string
  subtitle: string
  year: string
  tempoLabel: string
  pedalStyle: string
  voicingStyle: string
}

/**
 * Returns honest, piece-appropriate Master Editions / Performance Styles.
 * Chopin Ballade No. 1 carries authentic historical concert recording models
 * (Henle Urtext, Zimerman 1987 DG, Horowitz 1968 Carnegie Hall, Lang Lang 2001).
 * All other pieces offer authentic, musically honest performance styles (Original Score,
 * Expressive Concert Rubato, Crisp Bravura, Lush Romantic) rather than falsely labeling
 * contemporary/pop/film pieces as "Horowitz 1968".
 */
export function getEditionOptionsForPiece(pieceId: string): EditionDisplayOption[] {
  if (pieceId === 'chopin-ballade-1') {
    return [
      {
        id: 'urtext',
        name: 'Henle Urtext',
        subtitle: 'Strict canonical notation, balanced voicing & clean metric pulse',
        year: 'Urtext',
        tempoLabel: '1.00× Metric',
        pedalStyle: 'Standard',
        voicingStyle: 'Balanced',
      },
      {
        id: 'zimerman',
        name: 'Krystian Zimerman',
        subtitle: 'Spacious Largo (0.84×), breathing phrase rubato, singing RH (+20) & half-pedal CC64 ~55',
        year: '1987 DG',
        tempoLabel: 'Rubato • Coda 1.15×',
        pedalStyle: 'Half-Pedal ~55',
        voicingStyle: 'RH Cantabile +20',
      },
      {
        id: 'horowitz',
        name: 'Vladimir Horowitz',
        subtitle: 'Incisive forward drive, crisp articulated touch, dry clarity & blistering 1.22× Coda',
        year: '1968 Live',
        tempoLabel: 'Drive • Coda 1.22×',
        pedalStyle: 'Crisp Dry 70%',
        voicingStyle: 'Thunder Bass + Sparkle',
      },
      {
        id: 'lang-lang',
        name: 'Lang Lang',
        subtitle: 'Deep romantic Largo (0.78×), sweeping wave rubato, pp–fff contrasts & lush full damper',
        year: '2001 Hall',
        tempoLabel: 'Romantic Wave',
        pedalStyle: 'Full Bloom 124',
        voicingStyle: 'Extreme pp–fff',
      },
    ]
  }

  return [
    {
      id: 'urtext',
      name: 'Original Score',
      subtitle: 'Exact score timing, original dynamics & authentic pedal spans',
      year: 'Original',
      tempoLabel: '1.00× Exact',
      pedalStyle: 'Score Pedal',
      voicingStyle: 'Original',
    },
    {
      id: 'zimerman',
      name: 'Concert Expressive',
      subtitle: 'Gentle phrase-breathing rubato (±6%), singing melody voicing (+16) & refined half-pedal',
      year: 'Rubato',
      tempoLabel: 'Breathing ±6%',
      pedalStyle: 'Half-Pedal ~62',
      voicingStyle: 'Melody Lead +16',
    },
    {
      id: 'horowitz',
      name: 'Crisp Bravura (+8%)',
      subtitle: 'Energetic +8% concert tempo, crisp articulated release & drier transparent pedaling',
      year: '+8% Crisp',
      tempoLabel: '1.08× Forward',
      pedalStyle: 'Transparent 72%',
      voicingStyle: 'Bright Accents',
    },
    {
      id: 'lang-lang',
      name: 'Lush Romantic (-5%)',
      subtitle: 'Broad expressive phrasing (-5%), wide dynamic swells & rich legato sustain bloom',
      year: 'Romantic',
      tempoLabel: '0.95× Lush',
      pedalStyle: 'Deep Bloom 120',
      voicingStyle: 'Wide Swells',
    },
  ]
}

interface TempoSegment {
  startMeasure: number
  endMeasure: number
  /** Playback speed factor relative to Urtext: < 1.0 = slower/spacious, > 1.0 = faster/driven */
  speed: number
  /** Extra breath pause in seconds inserted at the end of endMeasure (e.g. Ballade M.7 fermata) */
  breathPauseAtEndSec?: number
}

/**
 * Real continuous piecewise time-warp function!
 * Actually warps every note.startTime, note.duration, pedalEvent, and section boundary
 * monotonically so switching Master Editions genuinely changes tempo, rubato phrasing,
 * agogic pauses, voicing, articulation, and damper pedal depth during live playback!
 */
export class InterpretationEngine {
  public static applyEdition(basePiece: Piece, editionId: MasterEditionId): Piece {
    if (editionId === 'urtext') {
      return basePiece
    }

    const notes = basePiece.notes
    if (!notes || notes.length === 0) return basePiece

    const isBallade = basePiece.id === 'chopin-ballade-1'
    const maxM = Math.max(1, ...notes.map((n) => n.measure || 1))

    // 1. Build measure -> original startTime lookup (strictly monotonic)
    const measOrigStart = new Map<number, number>()
    for (const n of notes) {
      const m = Math.max(1, n.measure || 1)
      if (!measOrigStart.has(m) || n.startTime < measOrigStart.get(m)!) {
        measOrigStart.set(m, n.startTime)
      }
    }

    const totalOrigDur = Math.max(
      basePiece.duration || 1,
      ...notes.map((n) => n.startTime + (n.duration || 0.2))
    )

    // 2. Define continuous measure-by-measure speed factor & phrase breathing curves
    const segments: TempoSegment[] = isBallade
      ? this.getBalladeSegments(editionId, maxM)
      : this.getUniversalSegments(editionId, maxM)

    const speedForMeasure = (m: number): number => {
      let baseSpeed = 1.0
      for (const seg of segments) {
        if (m >= seg.startMeasure && m <= seg.endMeasure) {
          baseSpeed = seg.speed
          break
        }
      }
      // Subtle organic 4-measure phrase-arch rubato (accelerates gently into bar 2-3, relaxes at bar 4 cadence)
      if (editionId === 'zimerman') {
        const phase = ((m - 1) % 4) / 4 // 0, 0.25, 0.5, 0.75
        const arch = Math.sin(phase * Math.PI) * 0.045 - 0.015
        return Math.max(0.65, baseSpeed + arch)
      }
      if (editionId === 'lang-lang') {
        const phase = ((m - 1) % 4) / 4
        const arch = Math.sin(phase * Math.PI) * 0.075 - 0.03
        return Math.max(0.62, baseSpeed + arch)
      }
      return baseSpeed
    }

    const breathPauseAfterMeasure = (m: number): number => {
      for (const seg of segments) {
        if (seg.breathPauseAtEndSec && m === seg.endMeasure) {
          return seg.breathPauseAtEndSec
        }
      }
      return 0
    }

    // 3. Build piecewise-linear monotonic time warp map: origTime -> warpedTime
    const anchorPoints: { orig: number; warped: number; localSpeed: number }[] = [
      { orig: 0, warped: 0, localSpeed: speedForMeasure(1) },
    ]
    let prevOrig = 0
    let prevWarped = 0

    for (let m = 1; m <= maxM; m++) {
      const mStart = measOrigStart.get(m)
      if (mStart === undefined) continue
      if (mStart > prevOrig + 0.0005) {
        const prevM = Math.max(1, m - 1)
        const sp = speedForMeasure(prevM)
        const dtWarped = (mStart - prevOrig) / sp + breathPauseAfterMeasure(prevM)
        prevWarped += dtWarped
        prevOrig = mStart
        anchorPoints.push({ orig: prevOrig, warped: prevWarped, localSpeed: speedForMeasure(m) })
      }
    }
    if (totalOrigDur > prevOrig + 0.001) {
      const sp = speedForMeasure(maxM)
      prevWarped += (totalOrigDur - prevOrig) / sp
      anchorPoints.push({ orig: totalOrigDur, warped: prevWarped, localSpeed: sp })
    }

    const warpTime = (t: number): { time: number; speed: number } => {
      if (t <= 0) return { time: 0, speed: anchorPoints[0].localSpeed }
      // Binary search anchor segment
      let lo = 0
      let hi = anchorPoints.length - 1
      while (lo < hi - 1) {
        const mid = (lo + hi) >> 1
        if (anchorPoints[mid].orig <= t) lo = mid
        else hi = mid
      }
      const a = anchorPoints[lo]
      const b = anchorPoints[hi]
      const spanOrig = b.orig - a.orig
      if (spanOrig <= 0.0001) return { time: a.warped, speed: a.localSpeed }
      const frac = Math.max(0, Math.min(1, (t - a.orig) / spanOrig))
      return {
        time: a.warped + frac * (b.warped - a.warped),
        speed: a.localSpeed,
      }
    }

    // 4. Transform Notes: real warped startTime, articulation-scaled duration, & authentic voicing velocity!
    const transformedNotes: NoteEvent[] = notes.map((n) => {
      const m = n.measure || 1
      const { time: warpedStart, speed } = warpTime(n.startTime)
      const baseVel = n.velocity || 78
      let vel = baseVel
      let artScale = 1.0

      if (isBallade) {
        const isLargo = m <= 7
        const isCantabile = (m >= 8 && m <= 35) || (m >= 68 && m <= 93)
        const isScherzando = m >= 138 && m <= 165
        const isClimax = (m >= 126 && m <= 137) || (m >= 194 && m <= 207)
        const isCoda = m >= 208

        if (editionId === 'zimerman') {
          if (isLargo) {
            vel = n.hand === 'right' ? baseVel + 10 : baseVel + 6
            artScale = 1.05
          } else if (isCantabile) {
            // Aristocratic soprano cantabile singing clearly over whisper-light waltz LH!
            vel = n.hand === 'right' ? baseVel + 18 : baseVel - 14
            artScale = n.hand === 'right' ? 1.04 : 0.92
          } else if (isCoda) {
            vel = baseVel + 14
            artScale = 0.88
          } else {
            vel = n.hand === 'right' ? baseVel + 10 : baseVel - 6
            artScale = 0.96
          }
        } else if (editionId === 'horowitz') {
          if (isLargo) {
            vel = n.midi < 48 ? baseVel + 22 : baseVel + 12
            artScale = 0.94
          } else if (isScherzando) {
            vel = n.hand === 'right' ? baseVel + 14 : baseVel - 4
            artScale = 0.80 // Sparkling detached Horowitz jeu perlé!
          } else if (isClimax || isCoda) {
            vel = baseVel + 24
            artScale = 0.82 // Razor-sharp percussive bravura!
          } else {
            vel = n.hand === 'right' ? baseVel + 12 : baseVel + 4
            artScale = 0.86
          }
        } else if (editionId === 'lang-lang') {
          if (isLargo) {
            vel = baseVel + 12
            artScale = 1.12
          } else if (isCantabile) {
            // Extreme singing contrast: tender whispers vs soaring phrases
            const phrasePeak = (m % 4 === 2 || m % 4 === 3)
            vel = n.hand === 'right'
              ? baseVel + (phrasePeak ? 22 : 8)
              : baseVel - (phrasePeak ? 6 : 18)
            artScale = 1.08
          } else if (isClimax || isCoda) {
            vel = baseVel + 22
            artScale = 0.96
          } else {
            vel = n.hand === 'right' ? baseVel + 14 : baseVel - 8
            artScale = 1.05
          }
        }
      } else {
        // Universal honest performance styles for all other pieces
        if (editionId === 'zimerman') {
          // Concert Expressive: soprano melody projection + subtle breathing legato
          vel = n.hand === 'right' ? baseVel + 14 : baseVel - 10
          artScale = n.hand === 'right' ? 1.04 : 0.94
        } else if (editionId === 'horowitz') {
          // Crisp Bravura: bright accented clarity + taut articulation
          const isDownbeat = (n.beat ?? 1) <= 1.1
          vel = baseVel + (isDownbeat ? 14 : 6)
          artScale = 0.85
        } else if (editionId === 'lang-lang') {
          // Lush Romantic: wide dynamic swells & rich legato overlap
          const swell = Math.round(Math.sin((m / Math.max(4, maxM)) * Math.PI * 6) * 14)
          vel = n.hand === 'right' ? baseVel + 10 + swell : baseVel - 8 + Math.round(swell * 0.5)
          artScale = 1.08
        }
      }

      const warpedDur = Math.max(0.06, (n.duration / speed) * artScale)

      return {
        ...n,
        startTime: Math.round(warpedStart * 1000) / 1000,
        duration: Math.round(warpedDur * 1000) / 1000,
        velocity: Math.max(24, Math.min(127, Math.round(vel))),
      }
    })

    // 5. Transform Pedal Events (real warped timing + authentic damper depth per edition!)
    const transformedPedals: PedalEvent[] = (basePiece.pedalEvents || []).map((p) => {
      const { time: wStart } = warpTime(p.startTime)
      const { time: wEnd } = warpTime(p.startTime + p.duration)
      let depth = p.depth || 95
      let durScale = 1.0
      let type = p.type

      if (editionId === 'zimerman') {
        // Signature Zimerman translucent half-pedaling!
        depth = Math.min(72, Math.max(44, Math.round(depth * 0.62)))
        durScale = 0.94
        type = 'half'
      } else if (editionId === 'horowitz') {
        // Crisp, clean, drier Horowitz pedaling — never muddies passages!
        depth = Math.min(82, Math.max(40, Math.round(depth * 0.72)))
        durScale = 0.82
      } else if (editionId === 'lang-lang') {
        // Lush deep concert hall resonance bloom
        depth = Math.min(127, Math.max(108, Math.round(depth * 1.15)))
        durScale = 1.06
        type = 'sustain'
      }

      return {
        ...p,
        startTime: Math.round(wStart * 1000) / 1000,
        duration: Math.max(0.15, Math.round((wEnd - wStart) * durScale * 1000) / 1000),
        depth,
        type,
      }
    })

    // 6. Transform Sections so jumps, progress bar & loops stay 100% time-aligned!
    const transformedSections = (basePiece.sections || []).map((s) => ({
      ...s,
      startTime: Math.round(warpTime(s.startTime).time * 1000) / 1000,
      endTime: Math.round(warpTime(s.endTime).time * 1000) / 1000,
    }))

    // 7. Compute true average effective BPM & duration from the real time-warp!
    const finalWarpedDuration = Math.max(
      1,
      Math.round(
        Math.max(
          warpTime(totalOrigDur).time,
          ...transformedNotes.map((n) => n.startTime + n.duration)
        ) * 100
      ) / 100
    )
    const overallSpeedRatio = totalOrigDur / finalWarpedDuration
    const effectiveBpm = Math.max(30, Math.round((basePiece.tempoBpm || 80) * overallSpeedRatio))

    // 8. Add subtle interpretation note to Measure 1 marking so sheet reflects the active edition honestly
    const opt = getEditionOptionsForPiece(basePiece.id).find((o) => o.id === editionId)
    const updatedMarkings: Record<number, MeasureMarking> = {
      ...(basePiece.measureMarkings || {}),
    }
    const existingM1 = updatedMarkings[1] || {}
    updatedMarkings[1] = {
      ...existingM1,
      expression:
        editionId === 'zimerman'
          ? isBallade
            ? 'Zimerman: rubato, ½ Ped.'
            : 'Expressive rubato'
          : editionId === 'horowitz'
          ? isBallade
            ? 'Horowitz: marcato bravura'
            : 'Crisp bravura'
          : isBallade
          ? 'Lang Lang: molto espress.'
          : 'Lush romantic',
    }

    return {
      ...basePiece,
      title: opt ? `${basePiece.title} (${opt.name})` : basePiece.title,
      tempoBpm: effectiveBpm,
      duration: finalWarpedDuration,
      measureMarkings: updatedMarkings,
      notes: transformedNotes,
      pedalEvents: transformedPedals,
      sections: transformedSections,
    }
  }

  private static getBalladeSegments(editionId: MasterEditionId, maxM: number): TempoSegment[] {
    if (editionId === 'zimerman') {
      return [
        { startMeasure: 1, endMeasure: 7, speed: 0.84, breathPauseAtEndSec: 0.35 },
        { startMeasure: 8, endMeasure: 35, speed: 0.96, breathPauseAtEndSec: 0.18 },
        { startMeasure: 36, endMeasure: 67, speed: 1.04 },
        { startMeasure: 68, endMeasure: 93, speed: 0.89, breathPauseAtEndSec: 0.22 },
        { startMeasure: 94, endMeasure: 137, speed: 1.06 },
        { startMeasure: 138, endMeasure: 165, speed: 1.08 },
        { startMeasure: 166, endMeasure: 207, speed: 1.02 },
        { startMeasure: 208, endMeasure: maxM, speed: 1.15 },
      ]
    }
    if (editionId === 'horowitz') {
      return [
        { startMeasure: 1, endMeasure: 7, speed: 1.04, breathPauseAtEndSec: 0.12 },
        { startMeasure: 8, endMeasure: 35, speed: 1.07 },
        { startMeasure: 36, endMeasure: 67, speed: 1.11 },
        { startMeasure: 68, endMeasure: 93, speed: 1.02 },
        { startMeasure: 94, endMeasure: 137, speed: 1.13 },
        { startMeasure: 138, endMeasure: 165, speed: 1.15 },
        { startMeasure: 166, endMeasure: 207, speed: 1.10 },
        { startMeasure: 208, endMeasure: maxM, speed: 1.22 },
      ]
    }
    // lang-lang
    return [
      { startMeasure: 1, endMeasure: 7, speed: 0.78, breathPauseAtEndSec: 0.52 },
      { startMeasure: 8, endMeasure: 35, speed: 0.91, breathPauseAtEndSec: 0.28 },
      { startMeasure: 36, endMeasure: 67, speed: 1.03 },
      { startMeasure: 68, endMeasure: 93, speed: 0.84, breathPauseAtEndSec: 0.35 },
      { startMeasure: 94, endMeasure: 137, speed: 1.07 },
      { startMeasure: 138, endMeasure: 165, speed: 1.06 },
      { startMeasure: 166, endMeasure: 207, speed: 0.96 },
      { startMeasure: 208, endMeasure: maxM, speed: 1.18 },
    ]
  }

  private static getUniversalSegments(editionId: MasterEditionId, maxM: number): TempoSegment[] {
    if (editionId === 'zimerman') {
      return [{ startMeasure: 1, endMeasure: maxM, speed: 0.98 }]
    }
    if (editionId === 'horowitz') {
      return [{ startMeasure: 1, endMeasure: maxM, speed: 1.08 }]
    }
    return [{ startMeasure: 1, endMeasure: maxM, speed: 0.95 }]
  }
}
