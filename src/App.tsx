import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import type { Piece, PracticeVariant, MidiInputState, NoteEvent } from './types/music'
import type { MasterEditionId, LibraryPieceSummary } from './types/edition'
import { LibraryRepository } from './library/LibraryRepository'
import { PracticeVariantEngine } from './engine/PracticeVariantEngine'
import { PianoAudioEngine } from './audio/PianoAudioEngine'
import { MidiManager } from './midi/MidiManager'
import { FlowkeyPlayerView } from './components/FlowkeyPlayerView'
import { FlowkeyHomeView } from './components/FlowkeyHomeView'
import { FlowkeyTabBar, type TabId } from './components/FlowkeyTabBar'
import { CoursesView } from './components/CoursesView'
import { NoteReadingTrainer } from './components/NoteReadingTrainer'
import { RolandLX9Modal } from './components/RolandLX9Modal'
import { ImportModal } from './components/ImportModal'
import { LibraryModal } from './components/LibraryModal'
import { WarmupsModal } from './components/WarmupsModal'
import { AudioSettingsModal } from './components/AudioSettingsModal'
import { TutorialsView } from './components/TutorialsView'
import { CompetitionReportModal, type CompetitionResults } from './components/CompetitionReportModal'
import {
  PianoTeacherSession,
  generateBalladeM1To26DemoReport,
  type LiveTouchFeedback,
} from './engine/PianoTeacherEngine'
import { ConcertLoadingScreen } from './components/ConcertLoadingScreen'
import { PracticeCoachModal } from './components/PracticeCoachModal'
import { PassivePracticeCoach } from './engine/PassivePracticeCoach'
import { SongStorageManager } from './library/SongStorageManager'
import { AcousticNoteRecognizer } from './engine/AcousticNoteRecognizer'
import { translations, type LanguageCode } from './i18n/translations'
import {
  Volume2,
  VolumeX,
  Bluetooth,
  Music2,
  BookOpen,
  X,
  Sliders,
  Flame,
  GraduationCap,
  Globe,
  ChevronDown,
} from 'lucide-react'

export function App() {
  // Navigation Tabs: 'songs' | 'search' | 'mySongs' | 'courses' | 'player'
  const [activeTab, setActiveTab] = useState<TabId>('songs')

  // Localization & Piece State (persisted in localStorage)
  const [language, setLanguageState] = useState<LanguageCode>(() => {
    const saved = localStorage.getItem('virtuoso_language') as LanguageCode | null
    if (saved && ['en', 'de', 'fr', 'ja', 'zh'].includes(saved)) return saved
    return 'en'
  })
  const setLanguage = useCallback((lang: LanguageCode) => {
    setLanguageState(lang)
    localStorage.setItem('virtuoso_language', lang)
  }, [])
  const [langMenuOpen, setLangMenuOpen] = useState<boolean>(false)
  const langMenuRef = useRef<HTMLDivElement>(null)
  const [currentPieceId, setCurrentPieceId] = useState<string>(() => SongStorageManager.getLastOpenedPieceId())
  const [edition, setEdition] = useState<MasterEditionId>('urtext')

  // Dynamic piece data loaded from LibraryRepository / ScoreEngine
  const [piece, setPiece] = useState<Piece | null>(null)
  const [isAppBootSplashOpen, setIsAppBootSplashOpen] = useState<boolean>(true)
  const [loadingPieceSummary, setLoadingPieceSummary] = useState<LibraryPieceSummary | null>(null)
  const [isPracticeCoachOpen, setIsPracticeCoachOpen] = useState<boolean>(false)
  const [coachRefreshKey, setCoachRefreshKey] = useState<number>(0)

  // Practice, Competition & Playback states
  const [practiceVariant, setPracticeVariant] = useState<PracticeVariant>('original')
  const [handMode, setHandMode] = useState<'both' | 'right' | 'left'>('both')
  const [playMode, setPlayMode] = useState<'flow' | 'practice' | 'competition'>('practice')
  const [showHands, setShowHands] = useState<boolean>(true)
  const [currentTime, setCurrentTime] = useState<number>(0.0)
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [playbackRate, setPlaybackRate] = useState<number>(1.0)
  const [isMuted, setIsMuted] = useState<boolean>(false)

  // Competition & Roland LX-9 Bluetooth Piano Teacher state
  const [competitionScore, setCompetitionScore] = useState<number>(0)
  const [competitionCombo, setCompetitionCombo] = useState<number>(0)
  const [competitionLastJudgment, setCompetitionLastJudgment] = useState<{ text: string; color: string; offsetMs?: number } | null>(null)
  const [liveTouchFeedback, setLiveTouchFeedback] = useState<LiveTouchFeedback | null>(null)
  const [competitionExamRange, setCompetitionExamRange] = useState<[number, number]>([1, 26])
  const [isCompetitionReportOpen, setIsCompetitionReportOpen] = useState<boolean>(false)
  const [competitionResults, setCompetitionResults] = useState<CompetitionResults | null>(null)

  const teacherSessionRef = useRef<PianoTeacherSession>(new PianoTeacherSession())
  const competitionExamRangeRef = useRef<[number, number]>(competitionExamRange)
  competitionExamRangeRef.current = competitionExamRange
  const processedNoteIdsRef = useRef<Set<string>>(new Set())

  // Adaptive Performance Buffer (empowers playing faster than tempo without getting stuck)
  const performanceBufferRef = useRef<{ midi: number; timestampMs: number; velocity: number; matched: boolean }[]>([])

  // Looping controls
  const [isLooping, setIsLooping] = useState<boolean>(false)
  const [loopRange, setLoopRange] = useState<[number, number]>([1, 4])

  // User-chosen Start Takt / Measure (starts practice every time from here)
  const [startMeasure, setStartMeasure] = useState<number>(() => {
    const saved = localStorage.getItem(`virtuoso_start_measure_${currentPieceId}`)
    return saved ? Math.max(1, parseInt(saved, 10)) : 1
  })

  // Hardware MIDI State
  const [midiState, setMidiState] = useState<MidiInputState>(MidiManager.getInstance().getState())
  const [wrongNoteMidi, setWrongNoteMidi] = useState<number | null>(null)
  const [activeWaitMidis, setActiveWaitMidis] = useState<number[]>([])

  // Metronome & Speed Ramp state
  const [isMetronomeOn, setIsMetronomeOn] = useState<boolean>(false)
  const [isSpeedRamp, setIsSpeedRamp] = useState<boolean>(false)
  const [accuracyPercent, setAccuracyPercent] = useState<number>(100)
  const lastMetronomeBeatRef = useRef<number>(-1)
  const notesHitCountRef = useRef<number>(0)
  const notesWrongCountRef = useRef<number>(0)

  // Real-time input tracking for Wait Mode from all input sources (on-screen keyboard, MIDI)
  const screenActiveNotesRef = useRef<Set<number>>(new Set())
  const lastNoteStrikeTimeRef = useRef<Map<number, number>>(new Map())
  const consumedNoteStrikeTimeRef = useRef<Map<number, number>>(new Map())
  const expectedWaitMidisRef = useRef<number[]>([])

  // Count-in / Pre-roll (1-measure countdown before playback starts)
  const [countInBeat, setCountInBeat] = useState<number | null>(null)
  const [isCountInEnabled, setIsCountInEnabled] = useState<boolean>(() => {
    return localStorage.getItem('virtuoso_count_in') !== 'false'
  })
  const countInTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Modals
  const [isRolandModalOpen, setIsRolandModalOpen] = useState<boolean>(false)
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false)
  const [isLibraryModalOpen, setIsLibraryModalOpen] = useState<boolean>(false)
  const [isWarmupsModalOpen, setIsWarmupsModalOpen] = useState<boolean>(false)
  const [isSightReadingOpen, setIsSightReadingOpen] = useState<boolean>(false)
  const [isAudioSettingsOpen, setIsAudioSettingsOpen] = useState<boolean>(false)
  const [isTutorialsOpen, setIsTutorialsOpen] = useState<boolean>(false)

  const t = translations[language]
  const skipNextEffectLoadRef = useRef<boolean>(false)

  // Global Escape key + outside-click handler for language dropdown (immune to backdrop-filter containing blocks)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setLangMenuOpen(false)
      setIsSightReadingOpen(false)
      setIsTutorialsOpen(false)
      setIsRolandModalOpen(false)
      setIsImportModalOpen(false)
      setIsLibraryModalOpen(false)
      setIsWarmupsModalOpen(false)
      setIsAudioSettingsOpen(false)
      setIsCompetitionReportOpen(false)
      setIsPracticeCoachOpen(false)
    }
    const onPointerDown = (e: PointerEvent) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target as Node)) {
        setLangMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [])

  // Load initial piece dynamically based on pieceId and edition (without clobbering direct selections)
  useEffect(() => {
    if (skipNextEffectLoadRef.current) {
      skipNextEffectLoadRef.current = false
      return
    }
    let cancelled = false
    LibraryRepository.loadPiece(currentPieceId, edition).then((loadedPiece) => {
      if (cancelled) return
      setPiece(loadedPiece)
      const savedStart = localStorage.getItem(`virtuoso_start_measure_${currentPieceId}`)
      const parsedStart = savedStart ? Math.max(1, parseInt(savedStart, 10)) : 1
      setStartMeasure(parsedStart)
      const pieceMaxM = Math.max(1, ...loadedPiece.notes.map((n) => n.measure))
      const defaultExamEnd = loadedPiece.id === 'chopin-ballade-1' ? Math.min(26, pieceMaxM) : pieceMaxM
      setCompetitionExamRange([1, defaultExamEnd])
      teacherSessionRef.current.reset([1, defaultExamEnd])
      const startNote = loadedPiece.notes.find((n) => n.measure >= parsedStart)
      const initTime = startNote ? startNote.startTime : 0
      setCurrentTime(initTime)
      currentTimeRef.current = initTime
      let idx = 0
      while (idx < loadedPiece.notes.length && loadedPiece.notes[idx].startTime < initTime) {
        idx++
      }
      nextNoteIndexRef.current = idx
      setIsPlaying(false)
    })
    return () => {
      cancelled = true
    }
  }, [currentPieceId, edition])

  // Transformed notes based on practice variant (e.g. right hand only, left hand only)
  const activePiece = useMemo<Piece | null>(() => {
    if (!piece) return null
    const transformedNotes = PracticeVariantEngine.transformNotes(piece.notes, practiceVariant)
    return {
      ...piece,
      notes: transformedNotes,
    }
  }, [piece, practiceVariant])

  const currentTimeRef = useRef<number>(0)
  const nextNoteIndexRef = useRef<number>(0)
  const lastTimeRef = useRef<number>(performance.now())

  const isWaitMode = playMode === 'practice'
  const setIsWaitMode = useCallback((val: boolean) => setPlayMode(val ? 'practice' : 'flow'), [])
  const isWaitModeRef = useRef<boolean>(isWaitMode)
  isWaitModeRef.current = isWaitMode
  const playModeRef = useRef<'flow' | 'practice' | 'competition'>(playMode)
  playModeRef.current = playMode

  // Fast stable refs to prevent listener teardown and recreation during 120 FPS playback
  const activePieceRef = useRef<Piece | null>(null)
  activePieceRef.current = activePiece
  const activeTabRef = useRef<TabId>(activeTab)
  activeTabRef.current = activeTab
  const handModeRef = useRef<'both' | 'right' | 'left'>(handMode)
  handModeRef.current = handMode
  const hitWaitNotesRef = useRef<Set<number>>(new Set())
  const manualPedalDepthRef = useRef<number>(0)

  const cancelCountIn = useCallback(() => {
    if (countInTimerRef.current) {
      clearInterval(countInTimerRef.current)
      countInTimerRef.current = null
    }
    setCountInBeat(null)
  }, [])

  // Stop all ringing voices and jump playback cursor to target time & index
  const resetPlaybackToIndex = useCallback((targetTime: number, notes: typeof activePiece extends null ? [] : NonNullable<typeof activePiece>['notes']) => {
    cancelCountIn()
    currentTimeRef.current = targetTime
    PianoAudioEngine.getInstance().stopAllVoices()
    hitWaitNotesRef.current.clear()
    screenActiveNotesRef.current.clear()
    consumedNoteStrikeTimeRef.current.clear()
    lastNoteStrikeTimeRef.current.clear()
    expectedWaitMidisRef.current = []
    setActiveWaitMidis((prev) => (prev.length === 0 ? prev : []))
    AcousticNoteRecognizer.getInstance().clearTargetNotes()
    performanceBufferRef.current = []
    lastMetronomeBeatRef.current = -1
    processedNoteIdsRef.current.clear()

    teacherSessionRef.current.reset(competitionExamRangeRef.current)
    setCompetitionScore(0)
    setCompetitionCombo(0)
    setCompetitionLastJudgment(null)
    setLiveTouchFeedback(null)

    let idx = 0
    while (idx < notes.length && notes[idx].startTime < targetTime) {
      idx++
    }
    nextNoteIndexRef.current = idx
  }, [])

  // Calculate upcoming expected notes for Wait-for-Note Mode target highlight
  const expectedNotes = useMemo<number[]>(() => {
    if (!isWaitMode || !activePiece) return []
    if (activeWaitMidis.length > 0) {
      return activeWaitMidis
    }
    const matchingHandNotes = activePiece.notes.filter((n) => {
      if (handMode === 'right') return n.hand === 'right'
      if (handMode === 'left') return n.hand === 'left'
      return true
    })
    if (matchingHandNotes.length === 0) return []
    // Pick the single active/upcoming chord slot (prevents grabbing 2-3 sequential 16ths in fast pieces!)
    const leader =
      matchingHandNotes.find((n) => n.startTime >= currentTime - 0.045) ||
      matchingHandNotes[matchingHandNotes.length - 1]
    const chordSlot = matchingHandNotes.filter((n) => Math.abs(n.startTime - leader.startTime) <= 0.04)
    return Array.from(new Set(chordSlot.map((n) => n.midi)))
  }, [isWaitMode, activePiece, activeWaitMidis, currentTime, handMode])

  const triggerWrongNoteAlert = useCallback((midi: number) => {
    setWrongNoteMidi(midi)
    notesWrongCountRef.current++
    const total = notesHitCountRef.current + notesWrongCountRef.current
    if (total > 0) {
      setAccuracyPercent(Math.max(0, Math.min(100, Math.round((notesHitCountRef.current / total) * 100))))
    }
    setTimeout(() => {
      setWrongNoteMidi(null)
    }, 1200)
  }, [])

  // Unified Performance Note Handler
  // NOTE: Deep Competition Piano Teacher scoring is STRICTLY gated to real Roland LX-9 Bluetooth MIDI!
  const handlePerformanceNoteInput = useCallback(
    (midi: number, velocity: number = 80, source: 'ble-midi' | 'usb-midi' | 'screen' | 'mic' = 'screen') => {
      PianoAudioEngine.getInstance().noteOn(midi, velocity)
      hitWaitNotesRef.current.add(midi)

      const now = performance.now()
      lastNoteStrikeTimeRef.current.set(midi, now)
      performanceBufferRef.current.push({
        midi,
        timestampMs: now,
        velocity,
        matched: false,
      })
      performanceBufferRef.current = performanceBufferRef.current.filter((e) => now - e.timestampMs < 3000)

      const currentPiece = activePieceRef.current
      const currentPlayMode = playModeRef.current
      const curTime = currentTimeRef.current
      const currentHand = handModeRef.current

      if (!currentPiece || activeTabRef.current !== 'player') return

      // 1. PRACTICE MODE (Adaptive Elastic Performance Follower)
      if (currentPlayMode === 'practice') {
        const currentExpected = expectedWaitMidisRef.current
        if (currentExpected.length > 0 && !currentExpected.includes(midi)) {
          const lookaheadNotes = currentPiece.notes
            .slice(nextNoteIndexRef.current, nextNoteIndexRef.current + 20)
            .filter((n) => {
              if (currentHand === 'right') return n.hand === 'right'
              if (currentHand === 'left') return n.hand === 'left'
              return true
            })
          const isUpcomingValidNote = lookaheadNotes.some((n) => n.midi === midi)

          if (!isUpcomingValidNote) {
            triggerWrongNoteAlert(midi)
            const curMeas = currentPiece.notes[nextNoteIndexRef.current]?.measure || 1
            PassivePracticeCoach.getInstance().recordWrongKey(
              currentPiece.id,
              curMeas,
              midi,
              currentExpected,
              currentHand
            )
          }
        }
        return
      }

      // 2. COMPETITION PIANO TEACHER MODE (Strictly Roland LX-9 Bluetooth MIDI Exclusive!)
      if (currentPlayMode === 'competition') {
        if (source !== 'ble-midi' || !MidiManager.getInstance().isRolandBluetoothConnected()) {
          return
        }

        const [examStartM, examEndM] = competitionExamRangeRef.current
        const eligibleNotes = currentPiece.notes.filter((n) => {
          if (n.measure < examStartM || n.measure > examEndM) return false
          if (processedNoteIdsRef.current.has(n.id)) return false
          if (currentHand === 'right' && n.hand !== 'right') return false
          if (currentHand === 'left' && n.hand !== 'left') return false
          return Math.abs(n.startTime - curTime) < 0.25
        })

        // Prefer closest note in time matching MIDI pitch
        const matchedNote =
          eligibleNotes
            .filter((n) => n.midi === midi)
            .sort((a, b) => Math.abs(a.startTime - curTime) - Math.abs(b.startTime - curTime))[0] || null

        if (matchedNote) {
          processedNoteIdsRef.current.add(matchedNote.id)
        }

        // Determine current measure for fallback extra keys
        let fallbackMeas = examStartM
        for (let i = currentPiece.notes.length - 1; i >= 0; i--) {
          if (curTime >= currentPiece.notes[i].startTime) {
            fallbackMeas = currentPiece.notes[i].measure
            break
          }
        }

        const evalStep = teacherSessionRef.current.recordNoteOn(
          midi,
          velocity,
          curTime,
          matchedNote,
          fallbackMeas,
          language
        )

        setCompetitionScore(evalStep.score)
        setCompetitionCombo(evalStep.combo)
        setCompetitionLastJudgment(evalStep.judgment)
        setLiveTouchFeedback(evalStep.liveTouch)
      }
    },
    [triggerWrongNoteAlert, language]
  )

  const finishCompetition = useCallback(() => {
    setIsPlaying(false)
    const currentPiece = activePieceRef.current
    if (!currentPiece) return

    const midiMgr = MidiManager.getInstance()
    const isBle = midiMgr.isRolandBluetoothConnected()
    const deviceName = midiMgr.getState().deviceName || 'Roland LX-9'

    if (!isBle) {
      // Strictly never generate fake measurements for non-BLE sources: show demo preview clearly marked as preview
      setCompetitionResults(generateBalladeM1To26DemoReport(language))
      setIsCompetitionReportOpen(true)
      return
    }

    const report = teacherSessionRef.current.evaluate(
      currentPiece,
      deviceName,
      true,
      language,
      handModeRef.current
    )

    setCompetitionResults(report)
    SongStorageManager.saveCompetitionScore({
      pieceId: currentPiece.id,
      score: report.score,
      accuracyPercent: report.accuracyPercent,
      grade: report.grade,
      date: new Date().toLocaleDateString(),
      timingErrorMs: report.averageTimingErrorMs,
      extraNotesCount: report.extraNotesCount,
      missedNotesCount: report.notesMissed,
    })
    setIsCompetitionReportOpen(true)
  }, [language])

  const handleOpenDemoTeacherReport = useCallback(() => {
    setIsPlaying(false)
    setCompetitionResults(generateBalladeM1To26DemoReport(language))
    setIsCompetitionReportOpen(true)
  }, [language])

  // iOS Safari & WKWebView Audio Lifecycle Recovery (handles app exit, backgrounding, re-entry & touch unlocks)
  useEffect(() => {
    const handleResume = () => {
      PianoAudioEngine.getInstance().handleAppResume().catch(() => {})
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleResume()
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pageshow', handleResume)
    window.addEventListener('focus', handleResume)

    // Touch / gesture recovery: If user touches screen after app was backgrounded/suspended, revive context
    const onUserTouch = () => {
      const engine = PianoAudioEngine.getInstance()
      if (engine.isAudioSuspended()) {
        engine.handleAppResume().catch(() => {})
      }
    }
    window.addEventListener('touchstart', onUserTouch, { passive: true })
    window.addEventListener('pointerdown', onUserTouch, { passive: true })
    window.addEventListener('click', onUserTouch, { passive: true })

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pageshow', handleResume)
      window.removeEventListener('focus', handleResume)
      window.removeEventListener('touchstart', onUserTouch)
      window.removeEventListener('pointerdown', onUserTouch)
      window.removeEventListener('click', onUserTouch)
    }
  }, [])

  // Subscribe to Roland LX-9 Bluetooth & Web MIDI events (with Note-Off release velocity, hold depth & CC64/CC67!)
  useEffect(() => {
    const getCurMeasure = () => {
      const p = activePieceRef.current
      if (!p) return 1
      const t = currentTimeRef.current
      for (let i = p.notes.length - 1; i >= 0; i--) {
        if (t >= p.notes[i].startTime) return Math.max(1, p.notes[i].measure)
      }
      return 1
    }

    const unsubscribe = MidiManager.getInstance().subscribe(
      (midi, velocity, origin) => {
        const midiSource =
          origin === 'hardware-ble'
            ? 'ble-midi'
            : origin === 'acoustic-mic'
            ? 'mic'
            : origin === 'hardware-usb'
            ? 'usb-midi'
            : 'screen'
        handlePerformanceNoteInput(midi, velocity, midiSource)
      },
      (midi, releaseVelocity, holdDurationMs, origin) => {
        PianoAudioEngine.getInstance().noteOff(midi)
        if (
          origin === 'hardware-ble' &&
          playModeRef.current === 'competition' &&
          MidiManager.getInstance().isRolandBluetoothConnected()
        ) {
          teacherSessionRef.current.recordNoteOff(midi, releaseVelocity ?? 40, holdDurationMs)
        }
      },
      (pedalVal, origin) => {
        manualPedalDepthRef.current = pedalVal
        PianoAudioEngine.getInstance().setDamperPedal(pedalVal)
        if (
          origin === 'hardware-ble' &&
          playModeRef.current === 'competition' &&
          MidiManager.getInstance().isRolandBluetoothConnected()
        ) {
          teacherSessionRef.current.recordPedal(64, pedalVal, currentTimeRef.current, getCurMeasure())
        }
      },
      (updatedState) => {
        setMidiState(updatedState)
      },
      (softPedalVal, origin) => {
        if (
          origin === 'hardware-ble' &&
          playModeRef.current === 'competition' &&
          MidiManager.getInstance().isRolandBluetoothConnected()
        ) {
          teacherSessionRef.current.recordPedal(67, softPedalVal, currentTimeRef.current, getCurMeasure())
        }
      }
    )

    MidiManager.getInstance().connectWebMidi().catch(() => {})

    return () => {
      unsubscribe()
    }
  }, [handlePerformanceNoteInput])

  const handleScreenKeyPress = useCallback((midi: number) => {
    screenActiveNotesRef.current.add(midi)
    handlePerformanceNoteInput(midi, 85)

    // Safety timeout in case pointerup is lost on mobile touch gestures
    setTimeout(() => {
      if (screenActiveNotesRef.current.has(midi)) {
        screenActiveNotesRef.current.delete(midi)
        PianoAudioEngine.getInstance().noteOff(midi)
      }
    }, 450)
  }, [handlePerformanceNoteInput])

  const handleScreenKeyRelease = useCallback((midi: number) => {
    screenActiveNotesRef.current.delete(midi)
    PianoAudioEngine.getInstance().noteOff(midi)
  }, [])

  const handleTogglePedal = useCallback(() => {
    const curDepth = manualPedalDepthRef.current
    const newDepth = curDepth > 30 ? 0 : 127
    manualPedalDepthRef.current = newDepth
    PianoAudioEngine.getInstance().setDamperPedal(newDepth)
  }, [])

  // Helper to find exact start time of a measure
  const getMeasureStartTime = useCallback(
    (meas: number): number => {
      if (!activePiece) return 0
      const note = activePiece.notes.find((n) => n.measure >= meas)
      return note ? note.startTime : 0
    },
    [activePiece]
  )

  const handleStartMeasureChange = useCallback(
    (meas: number) => {
      const clamped = Math.max(1, meas)
      setStartMeasure(clamped)
      localStorage.setItem(`virtuoso_start_measure_${currentPieceId}`, clamped.toString())
      if (activePiece) {
        const note = activePiece.notes.find((n) => n.measure >= clamped)
        const targetTime = note ? note.startTime : 0
        resetPlaybackToIndex(targetTime, activePiece.notes)
        setCurrentTime(targetTime)
      }
    },
    [currentPieceId, activePiece, resetPlaybackToIndex]
  )

  // Calculate loop time bounds in seconds
  const loopTimeBounds = useMemo<[number, number]>(() => {
    if (!isLooping || !activePiece) return [0, activePiece?.duration || 12]
    const notesInStart = activePiece.notes.filter((n) => n.measure >= loopRange[0])
    const notesInEnd = activePiece.notes.filter((n) => n.measure <= loopRange[1])
    const startSec = notesInStart[0]?.startTime || 0
    const lastNote = notesInEnd.length > 0 ? notesInEnd[notesInEnd.length - 1] : null
    const endSec = lastNote ? lastNote.startTime + Math.max(1.0, lastNote.duration) : activePiece.duration
    return [startSec, endSec]
  }, [isLooping, loopRange, activePiece])

  // Fast live refs so 120fps tick loop never reads stale closures when toggling settings mid-song
  const isMetronomeOnRef = useRef<boolean>(isMetronomeOn)
  isMetronomeOnRef.current = isMetronomeOn
  const isSpeedRampRef = useRef<boolean>(isSpeedRamp)
  isSpeedRampRef.current = isSpeedRamp
  const startMeasureRef = useRef<number>(startMeasure)
  startMeasureRef.current = startMeasure
  const loopRangeRef = useRef<[number, number]>(loopRange)
  loopRangeRef.current = loopRange
  const getMeasureStartTimeRef = useRef(getMeasureStartTime)
  getMeasureStartTimeRef.current = getMeasureStartTime
  const finishCompetitionRef = useRef(finishCompetition)
  finishCompetitionRef.current = finishCompetition

  // Main playback tick loop with hardware-accurate audio timeline scheduling & Wait-for-Note Mode
  useEffect(() => {
    let animId: number

    const tick = (now: number) => {
      const deltaSec = Math.min(0.1, (now - lastTimeRef.current) / 1000)
      lastTimeRef.current = now

      if (isPlaying && activePiece) {
        const isInPlayer = activeTab === 'player'
        const currentPlayMode = isInPlayer ? playModeRef.current : 'flow'
        const curLoopRange = loopRangeRef.current
        const curStartMeasure = startMeasureRef.current
        const prevTime = currentTimeRef.current
        let nextTime = prevTime + deltaSec * playbackRate

        // 1. PRACTICE MODE (Adaptive Elastic Performance Follower - leaps forward when playing faster!)
        if (currentPlayMode === 'practice') {
          let keepCheckingChords = true
          while (keepCheckingChords && nextNoteIndexRef.current < activePiece.notes.length) {
            const upcomingLeader = activePiece.notes[nextNoteIndexRef.current]
            if (!upcomingLeader) break

            // Section / Loop boundary enforcement in Practice Mode:
            // If practicing within loopRange and we've reached a measure beyond loopRange[1], loop back!
            if (isLooping && upcomingLeader.measure > curLoopRange[1]) {
              const loopStart = loopTimeBounds[0]
              resetPlaybackToIndex(loopStart, activePiece.notes)
              setCurrentTime(loopStart)

              if (isSpeedRampRef.current) {
                setPlaybackRate((prevRate) => Math.min(1.25, Math.round((prevRate + 0.05) * 100) / 100))
              }
              animId = requestAnimationFrame(tick)
              return
            }

            // Collect all simultaneous notes in this chord cluster (within 85ms for expressive rolled arpeggios)
            const chordNotes: NoteEvent[] = []
            let cIdx = nextNoteIndexRef.current
            while (
              cIdx < activePiece.notes.length &&
              Math.abs(activePiece.notes[cIdx].startTime - upcomingLeader.startTime) < 0.085
            ) {
              chordNotes.push(activePiece.notes[cIdx])
              cIdx++
            }

            const targetChordNotes = chordNotes.filter((n) => {
              if (handMode === 'both') return true
              if (handMode === 'right') return n.hand === 'right'
              if (handMode === 'left') return n.hand === 'left'
              return true
            })

            if (targetChordNotes.length > 0) {
              const expectedMidis = targetChordNotes.map((n) => n.midi)

              // Check if player has already struck or is holding these notes
              // Pair each expected MIDI with an unmatched strike token from performanceBuffer or fresh active hold
              const matchedTokens: Array<{ midi: number; token: { matched: boolean; timestampMs: number } | null; strikeTime: number }> = []

              const allHit = expectedMidis.every((m) => {
                const lastConsumed = consumedNoteStrikeTimeRef.current.get(m) || 0

                // 1. Look for earliest unconsumed fresh strike in performance buffer (FIFO strike queue)
                const bufMatch = performanceBufferRef.current.find(
                  (b) => !b.matched && b.midi === m && b.timestampMs > lastConsumed
                )
                if (bufMatch) {
                  matchedTokens.push({ midi: m, token: bufMatch, strikeTime: bufMatch.timestampMs })
                  return true
                }

                // 2. Look for active key hold struck AFTER the last consumption
                const strikeTime = lastNoteStrikeTimeRef.current.get(m) || 0
                const isCurrentlyActive =
                  midiState.activeNotes.has(m) ||
                  screenActiveNotesRef.current.has(m) ||
                  hitWaitNotesRef.current.has(m)

                if (isCurrentlyActive && strikeTime > lastConsumed) {
                  matchedTokens.push({ midi: m, token: null, strikeTime })
                  return true
                }

                return false
              })

              // If chord is not yet struck and upcoming chord is further in the future, let playhead advance naturally
              if (!allHit && upcomingLeader.startTime > nextTime + 0.085 && nextNoteIndexRef.current !== 0) {
                break
              }

              if (!allHit) {
                // Snap time onto the active awaited chord so barlines & slow Adagio tempos stay 100% locked!
                if (upcomingLeader.startTime > prevTime && upcomingLeader.startTime - prevTime <= 0.14) {
                  currentTimeRef.current = upcomingLeader.startTime
                  setCurrentTime(upcomingLeader.startTime)
                }
                // Playhead is at the chord, hold and wait for player's fingers!
                expectedWaitMidisRef.current = expectedMidis
                setActiveWaitMidis((prev) =>
                  prev.length === expectedMidis.length && prev.every((m, idx) => m === expectedMidis[idx])
                    ? prev
                    : [...expectedMidis]
                )
                AcousticNoteRecognizer.getInstance().setTargetNotes(expectedMidis)
                PassivePracticeCoach.getInstance().markWaitingForChord(
                  activePiece.id,
                  upcomingLeader.measure,
                  expectedMidis.join(',')
                )
                keepCheckingChords = false
                animId = requestAnimationFrame(tick)
                return
              }

              // Chord satisfied! Record passive practice progress & consume strikes
              PassivePracticeCoach.getInstance().recordCorrectChord(
                activePiece.id,
                upcomingLeader.measure,
                targetChordNotes.length
              )
              matchedTokens.forEach(({ midi: m, token, strikeTime }) => {
                if (token) {
                  token.matched = true
                }
                // Record the actual performance strike timestamp as consumed, so subsequent strikes
                // in the queue (e.g. repeated chords or played-ahead chords) are preserved and recognized!
                consumedNoteStrikeTimeRef.current.set(m, strikeTime)
                hitWaitNotesRef.current.delete(m)
                screenActiveNotesRef.current.delete(m)
              })

              notesHitCountRef.current += targetChordNotes.length
              const total = notesHitCountRef.current + notesWrongCountRef.current
              if (total > 0) {
                setAccuracyPercent(Math.max(0, Math.min(100, Math.round((notesHitCountRef.current / total) * 100))))
              }
              hitWaitNotesRef.current.clear()
              expectedWaitMidisRef.current = []
              setActiveWaitMidis((prev) => (prev.length === 0 ? prev : []))
              AcousticNoteRecognizer.getInstance().clearTargetNotes()

              // Elastic forward leap: sync cursor with player's performance
              nextTime = Math.max(nextTime, upcomingLeader.startTime + 0.005)
              nextNoteIndexRef.current = cIdx

              // Schedule accompaniment audio if practicing single hands
              chordNotes.forEach((note) => {
                const isAccompaniment =
                  (handMode === 'right' && note.hand === 'left') ||
                  (handMode === 'left' && note.hand === 'right')
                if (isAccompaniment) {
                  PianoAudioEngine.getInstance().scheduleNote(
                    note.midi,
                    note.velocity || 80,
                    note.duration / playbackRate,
                    0
                  )
                }
              })
              // The while-loop automatically checks the next chord! If the player played ahead, it leaps again!
            } else {
              nextNoteIndexRef.current = cIdx
            }
          }

          // If practice mode reached the end of the piece:
          if (nextNoteIndexRef.current >= activePiece.notes.length) {
            if (isLooping) {
              const loopStart = loopTimeBounds[0]
              resetPlaybackToIndex(loopStart, activePiece.notes)
              setCurrentTime(loopStart)
              if (isSpeedRampRef.current) {
                setPlaybackRate((prevRate) => Math.min(1.25, Math.round((prevRate + 0.05) * 100) / 100))
              }
              animId = requestAnimationFrame(tick)
              return
            } else {
              setIsPlaying(false)
              const targetMeas = curStartMeasure > 1 ? curStartMeasure : 1
              const startTarget = getMeasureStartTimeRef.current(targetMeas)
              resetPlaybackToIndex(startTarget, activePiece.notes)
              setCurrentTime(startTarget)
              animId = requestAnimationFrame(tick)
              return
            }
          }
        }

        // 2. COMPETITION PIANO TEACHER MODE (Roland LX-9 Bluetooth Exclusive: missed notes & Section Exam completion!)
        if (currentPlayMode === 'competition' && MidiManager.getInstance().isRolandBluetoothConnected()) {
          const [examStartM, examEndM] = competitionExamRangeRef.current
          for (let i = 0; i < activePiece.notes.length; i++) {
            const note = activePiece.notes[i]
            if (note.measure < examStartM || note.measure > examEndM) continue
            if (note.startTime < nextTime - 0.25 && !processedNoteIdsRef.current.has(note.id)) {
              const matchesHand =
                handMode === 'both' ||
                (handMode === 'right' && note.hand === 'right') ||
                (handMode === 'left' && note.hand === 'left')
              if (matchesHand) {
                processedNoteIdsRef.current.add(note.id)
                teacherSessionRef.current.recordMissedNote(note)
                setCompetitionCombo(0)
                setCompetitionLastJudgment({ text: 'MISSED', color: 'text-rose-500' })
              }
            }
            if (note.startTime > nextTime) break
          }

          // Auto-finish Competition Exam when reaching end of exam measure range (e.g. Takt 26 in Ballade No. 1!)
          const examScopeNotes = activePiece.notes.filter((n) => n.measure <= examEndM)
          const lastExamNote = examScopeNotes[examScopeNotes.length - 1]
          const examEndTimeSec = lastExamNote
            ? lastExamNote.startTime + Math.max(1.1, lastExamNote.duration)
            : activePiece.duration
          if (nextTime >= examEndTimeSec) {
            finishCompetitionRef.current()
            animId = requestAnimationFrame(tick)
            return
          }
        }

        // Metronome Click Timing
        if (isMetronomeOnRef.current && activePiece && isInPlayer) {
          const beatsPerSec = (activePiece.tempoBpm * playbackRate) / 60
          const currentBeatExact = nextTime * beatsPerSec
          const currentBeatIndex = Math.floor(currentBeatExact)

          if (currentBeatIndex > lastMetronomeBeatRef.current) {
            lastMetronomeBeatRef.current = currentBeatIndex
            const beatsInMeasure = activePiece.timeSignature ? activePiece.timeSignature[0] : 4
            const isDownbeat = currentBeatIndex % beatsInMeasure === 0
            PianoAudioEngine.getInstance().playMetronomeClick(isDownbeat)
          }
        }

        // Loop handling with optional Speed Ramp (+5% on successful loop completion)
        if (isLooping && isInPlayer && nextTime >= loopTimeBounds[1]) {
          const loopStart = loopTimeBounds[0]
          resetPlaybackToIndex(loopStart, activePiece.notes)
          setCurrentTime(loopStart)

          if (isSpeedRampRef.current) {
            setPlaybackRate((prevRate) => Math.min(1.25, Math.round((prevRate + 0.05) * 100) / 100))
          }

          animId = requestAnimationFrame(tick)
          return
        }

        // End of piece handling
        if (nextTime >= activePiece.duration) {
          if (currentPlayMode === 'competition') {
            finishCompetitionRef.current()
          } else {
            setIsPlaying(false)
            const targetMeas = isLooping && isInPlayer ? curLoopRange[0] : (curStartMeasure > 1 ? curStartMeasure : 1)
            const startTarget = getMeasureStartTimeRef.current(targetMeas)
            resetPlaybackToIndex(startTarget, activePiece.notes)
            setCurrentTime(startTarget)
          }
          animId = requestAnimationFrame(tick)
          return
        }

        // Schedule all notes occurring between prevTime and nextTime
        while (
          nextNoteIndexRef.current < activePiece.notes.length &&
          activePiece.notes[nextNoteIndexRef.current].startTime <= nextTime
        ) {
          const note = activePiece.notes[nextNoteIndexRef.current]
          const isAccompaniment =
            (handMode === 'right' && note.hand === 'left') ||
            (handMode === 'left' && note.hand === 'right')
          const shouldPlayAudio = currentPlayMode !== 'practice' || isAccompaniment

          if (shouldPlayAudio) {
            const leadTimeSec = Math.max(0, note.startTime - prevTime)
            PianoAudioEngine.getInstance().scheduleNote(
              note.midi,
              note.velocity || 80,
              note.duration / playbackRate,
              leadTimeSec / playbackRate
            )
          }
          nextNoteIndexRef.current++
        }

        // Continuous Damper Pedal Handling: blends recorded Urtext score pedals with live user pedal
        // Incorporates 60ms acoustic clearing window at end of pedal stroke for clean harmonic pedal changes
        const activePedal = activePiece.pedalEvents.find(
          (pedal) =>
            nextTime >= pedal.startTime &&
            nextTime < pedal.startTime + Math.max(0.1, pedal.duration - 0.06)
        )
        const scorePedalDepth = activePedal ? activePedal.depth : 0
        const effectivePedal = Math.max(manualPedalDepthRef.current, scorePedalDepth)
        PianoAudioEngine.getInstance().setDamperPedal(effectivePedal)

        currentTimeRef.current = nextTime
        setCurrentTime(nextTime)
      }

      animId = requestAnimationFrame(tick)
    }

    lastTimeRef.current = performance.now()
    animId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animId)
  }, [
    isPlaying,
    playbackRate,
    isLooping,
    loopTimeBounds,
    isWaitMode,
    handMode,
    activePiece,
    midiState.activeNotes,
    activeTab,
    resetPlaybackToIndex,
  ])

  const handleTogglePlay = async () => {
    await PianoAudioEngine.getInstance().unlockAudio()
    if (!activePiece) return

    // If currently running count-in, cancel it and stay paused
    if (countInBeat !== null) {
      cancelCountIn()
      return
    }

    if (isPlaying) {
      PianoAudioEngine.getInstance().stopAllVoices()
      setIsPlaying(false)
      return
    }

    if (currentTimeRef.current >= activePiece.duration - 0.5) {
      const targetMeas = isLooping ? loopRange[0] : (startMeasure > 1 ? startMeasure : 1)
      const startTime = getMeasureStartTime(targetMeas)
      resetPlaybackToIndex(startTime, activePiece.notes)
      setCurrentTime(startTime)
    }

    // Trigger count-in pre-roll only when inside the player view and enabled
    if (isCountInEnabled && activeTab === 'player') {
      const beatsInMeasure = activePiece.timeSignature ? activePiece.timeSignature[0] : 4
      const bpm = activePiece.tempoBpm || 100
      const beatIntervalMs = Math.round((60 / bpm) * 1000)

      let remaining = beatsInMeasure
      setCountInBeat(remaining)
      PianoAudioEngine.getInstance().playMetronomeClick(true)

      countInTimerRef.current = setInterval(() => {
        remaining--
        if (remaining > 0) {
          setCountInBeat(remaining)
          PianoAudioEngine.getInstance().playMetronomeClick(false)
        } else {
          cancelCountIn()
          setIsPlaying(true)
        }
      }, beatIntervalMs)
    } else {
      setIsPlaying(true)
    }
  }

  const handleToggleCountIn = useCallback(() => {
    setIsCountInEnabled((prev) => {
      const next = !prev
      localStorage.setItem('virtuoso_count_in', next ? 'true' : 'false')
      return next
    })
  }, [])

  const handleRewind = () => {
    cancelCountIn()
    if (!activePiece) return
    const targetMeas = isLooping ? loopRange[0] : (startMeasure > 1 ? startMeasure : 1)
    const target = getMeasureStartTime(targetMeas)
    resetPlaybackToIndex(target, activePiece.notes)
    setCurrentTime(target)
  }

  const handleSeek = (time: number) => {
    cancelCountIn()
    if (!activePiece) return
    resetPlaybackToIndex(time, activePiece.notes)
    setCurrentTime(time)
  }

  const handleToggleMute = () => {
    PianoAudioEngine.getInstance().toggleMute()
    setIsMuted(!isMuted)
  }

  const handleHandModeChange = useCallback((mode: 'both' | 'right' | 'left') => {
    setHandMode(mode)
    if (mode === 'right') {
      setPracticeVariant('hands-separate-right')
    } else if (mode === 'left') {
      setPracticeVariant('hands-separate-left')
    } else {
      setPracticeVariant('original')
    }
  }, [])

  const handleSelectPieceAndEdition = (
    pieceId: string,
    editionId: MasterEditionId,
    variant?: PracticeVariant,
    loopRangeCustom?: [number, number]
  ) => {
    const summary = LibraryRepository.getCatalog().find((p) => p.id === pieceId)
    SongStorageManager.setLastOpenedPieceId(pieceId)
    if (summary && !PianoAudioEngine.getInstance().getTelemetry().isMainEngineActive) {
      setLoadingPieceSummary(summary)
    }

    LibraryRepository.loadPiece(pieceId, editionId).then((loadedPiece) => {
      const isSwitchingEditionSamePiece = pieceId === currentPieceId && editionId !== edition
      const currentMeasBeforeSwitch =
        isSwitchingEditionSamePiece && piece
          ? (piece.notes.find((n) => n.startTime >= currentTimeRef.current - 0.05)?.measure ?? startMeasure)
          : null

      if (pieceId !== currentPieceId || editionId !== edition) {
        skipNextEffectLoadRef.current = true
      }
      setPiece(loadedPiece)
      setCurrentPieceId(pieceId)
      setEdition(editionId)
      if (variant) {
        setPracticeVariant(variant)
        if (variant === 'hands-separate-right') setHandMode('right')
        else if (variant === 'hands-separate-left') setHandMode('left')
        else setHandMode('both')

        if (variant === 'wait-for-note') setIsWaitMode(true)
        if (variant === 'slow-practice') setPlaybackRate(0.75)
      } else {
        setPracticeVariant('original')
        setHandMode('both')
      }
      if (loopRangeCustom) {
        setLoopRange(loopRangeCustom)
        setIsLooping(true)
      } else {
        setIsLooping(false)
      }

      const savedStart = localStorage.getItem(`virtuoso_start_measure_${pieceId}`)
      const parsedStart = savedStart ? Math.max(1, parseInt(savedStart, 10)) : 1
      setStartMeasure(parsedStart)
      const pieceMaxM = Math.max(1, ...loadedPiece.notes.map((n) => n.measure))
      const defaultExamEnd = pieceId === 'chopin-ballade-1' ? Math.min(26, pieceMaxM) : pieceMaxM
      const initExamRange: [number, number] = loopRangeCustom ? loopRangeCustom : [1, defaultExamEnd]
      setCompetitionExamRange(initExamRange)
      competitionExamRangeRef.current = initExamRange

      const targetStartMeas =
        currentMeasBeforeSwitch && currentMeasBeforeSwitch > 1
          ? currentMeasBeforeSwitch
          : loopRangeCustom
            ? loopRangeCustom[0]
            : parsedStart
      const startNote = loadedPiece.notes.find((n) => n.measure >= targetStartMeas)
      const initTime = startNote ? startNote.startTime : 0

      setCurrentTime(initTime)
      setIsPlaying(false)
      resetPlaybackToIndex(initTime, loadedPiece.notes)
      setActiveTab('player')
    })
  }

  const handleSelectCustomPiece = (customPiece: Piece) => {
    SongStorageManager.savePiece(customPiece)
    SongStorageManager.setPieceShelf(customPiece.id, 'studying')
    SongStorageManager.setLastOpenedPieceId(customPiece.id)
    skipNextEffectLoadRef.current = true
    setPiece(customPiece)
    setCurrentPieceId(customPiece.id)
    setEdition('urtext')

    const savedStart = localStorage.getItem(`virtuoso_start_measure_${customPiece.id}`)
    const parsedStart = savedStart ? Math.max(1, parseInt(savedStart, 10)) : 1
    setStartMeasure(parsedStart)

    const startNote = customPiece.notes.find((n) => n.measure >= parsedStart)
    const initTime = startNote ? startNote.startTime : 0

    setCurrentTime(initTime)
    setIsPlaying(false)
    resetPlaybackToIndex(initTime, customPiece.notes)
    setActiveTab('player')
  }

  if (!activePiece) {
    return (
      <div className="w-screen h-screen flex items-center justify-center bg-[#09090d] text-orange-400 font-mono text-sm">
        Loading Flowkey & Virtuoso Engine...
      </div>
    )
  }

  return (
    <div className="w-full h-full min-h-[100dvh] max-h-[100dvh] flex flex-col bg-[#09090d] text-zinc-100 overflow-hidden font-sans select-none relative">
      {/* Top Header Bar (Only visible outside the Player view) */}
      {activeTab !== 'player' && (
        <header className="min-h-14 landscape:min-h-11 bg-zinc-950/90 backdrop-blur-xl border-b border-white/[0.08] px-2.5 sm:px-8 pl-[max(0.625rem,env(safe-area-inset-left))] pr-[max(0.625rem,env(safe-area-inset-right))] flex items-center justify-between gap-1.5 z-30 select-none pt-[var(--sat)] shadow-md flex-shrink-0">
          {/* Logo */}
          <button
            type="button"
            onClick={() => setActiveTab('songs')}
            className="flex items-center gap-1.5 sm:gap-2 cursor-pointer group flex-shrink-0"
          >
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-gradient-to-tr from-orange-500 via-orange-400 to-amber-500 flex items-center justify-center text-white shadow-[0_0_15px_rgba(249,115,22,0.5)] group-hover:scale-105 transition-transform">
              <Music2 className="w-4 h-4 fill-current" />
            </div>
            <span className="font-bold text-xs sm:text-base tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-orange-400 to-amber-200">
              VIRTUOSO
            </span>
          </button>

          {/* Right Action Controls (Guaranteed fit inside 360px+ iPhone portrait with zero clipping) */}
          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
            {/* Compact Language Dropdown Switcher (Mobile) & Inline Strip (Desktop) */}
            <div ref={langMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setLangMenuOpen((prev) => !prev)}
                className="flex md:hidden items-center gap-0.5 h-8 px-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 text-[10px] font-mono font-bold uppercase active:scale-95 transition-all"
                aria-label={language === 'de' ? 'Sprache ändern' : 'Change language'}
              >
                <Globe className="w-3.5 h-3.5 text-orange-400" />
                <span>{language}</span>
                <ChevronDown className="w-2.5 h-2.5 text-zinc-500" />
              </button>

              {langMenuOpen && (
                <div className="absolute right-0 top-full mt-2 w-40 bg-zinc-900/95 backdrop-blur-2xl border border-white/15 rounded-2xl shadow-2xl p-1.5 z-50 flex flex-col gap-1">
                  {(
                    [
                      { code: 'en', label: 'English' },
                      { code: 'de', label: 'Deutsch' },
                      { code: 'fr', label: 'Français' },
                      { code: 'ja', label: '日本語' },
                      { code: 'zh', label: '中文' },
                    ] as { code: LanguageCode; label: string }[]
                  ).map((item) => (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => {
                        setLanguage(item.code)
                        setLangMenuOpen(false)
                      }}
                      className={`flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition-colors ${
                        language === item.code
                          ? 'bg-orange-500 text-zinc-950 font-bold'
                          : 'text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      <span>{item.label}</span>
                      <span className="font-mono text-[10px] uppercase opacity-75">{item.code}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Desktop inline pills */}
              <div className="hidden md:flex items-center bg-zinc-900 border border-white/10 rounded-xl p-0.5 text-[10px] font-bold">
                {(['en', 'de', 'fr', 'ja', 'zh'] as LanguageCode[]).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => setLanguage(lang)}
                    className={`px-2 py-1 rounded-lg transition-colors uppercase font-mono ${
                      language === lang
                        ? 'bg-orange-500 text-zinc-950 font-extrabold shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {lang}
                  </button>
                ))}
              </div>
            </div>

            {/* Library / Catalog */}
            <button
              type="button"
              onClick={() => setIsLibraryModalOpen(true)}
              className="flex items-center justify-center gap-1.5 w-8 h-8 sm:w-auto sm:h-9 sm:px-3 rounded-xl border border-white/10 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-orange-400 text-xs font-semibold transition-colors active:scale-95"
              title={t.ui.library}
              aria-label={t.ui.library}
            >
              <BookOpen className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-400" />
              <span className="hidden lg:inline">{t.ui.library}</span>
            </button>

            {/* Warm-Ups */}
            <button
              type="button"
              onClick={() => setIsWarmupsModalOpen(true)}
              className="flex items-center justify-center gap-1.5 w-8 h-8 sm:w-auto sm:h-9 sm:px-3 rounded-xl border border-white/10 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-orange-400 text-xs font-semibold transition-colors active:scale-95"
              title="Pianist Warm-Ups & Finger Drills"
              aria-label="Warm-Ups"
            >
              <Flame className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-400" />
              <span className="hidden lg:inline">Warm-Ups</span>
            </button>

            {/* Audio Acoustics */}
            <button
              type="button"
              onClick={() => setIsAudioSettingsOpen(true)}
              className="flex items-center justify-center gap-1.5 w-8 h-8 sm:w-auto sm:h-9 sm:px-3 rounded-xl border border-white/10 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-orange-400 text-xs font-semibold transition-colors active:scale-95"
              title="Concert Hall Reverb & Touch Settings"
              aria-label="Acoustics"
            >
              <Sliders className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
              <span className="hidden lg:inline">Acoustics</span>
            </button>

            {/* Roland LX-9 Bluetooth Status */}
            <button
              type="button"
              onClick={() => setIsRolandModalOpen(true)}
              className={`flex items-center justify-center gap-1.5 w-8 h-8 sm:w-auto sm:h-9 sm:px-3 rounded-xl border text-xs font-semibold transition-all active:scale-95 ${
                midiState.isConnected
                  ? 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                  : 'bg-zinc-900 hover:bg-zinc-800 border-white/10 text-zinc-400 hover:text-zinc-200'
              }`}
              title={t.pairPiano}
              aria-label={t.pairPiano}
            >
              <Bluetooth className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${midiState.isConnected ? 'text-blue-400 animate-pulse' : ''}`} />
              <span className="hidden lg:inline">
                {midiState.isConnected ? `Roland (${midiState.damperPedal})` : t.pairPiano}
              </span>
            </button>

            {/* Mute Toggle */}
            <button
              type="button"
              onClick={handleToggleMute}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 flex items-center justify-center text-zinc-400 hover:text-white active:scale-95 transition-all"
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-red-400" /> : <Volume2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
            </button>
          </div>
        </header>
      )}

      {/* Main View Router */}
      <main className="flex-1 overflow-hidden relative">
        {activeTab === 'player' ? (
          /* FLOWKEY PLAYER VIEW (Screenshot 1: Overhead 2D Keys, Middle Controls, Engraved Parchment Sheet) */
          <FlowkeyPlayerView
            piece={activePiece}
            currentTime={currentTime}
            isPlaying={isPlaying}
            playbackRate={playbackRate}
            handMode={handMode}
            isWaitMode={isWaitMode}
            playMode={playMode}
            onChangePlayMode={setPlayMode}
            competitionScore={competitionScore}
            competitionCombo={competitionCombo}
            competitionLastJudgment={competitionLastJudgment}
            competitionExamRange={competitionExamRange}
            onChangeCompetitionExamRange={(rng) => {
              setCompetitionExamRange(rng)
              competitionExamRangeRef.current = rng
              teacherSessionRef.current.reset(rng)
              const targetSec = getMeasureStartTime(rng[0])
              resetPlaybackToIndex(targetSec, activePiece.notes)
              setCurrentTime(targetSec)
            }}
            liveTouchFeedback={liveTouchFeedback}
            onOpenDemoTeacherReport={handleOpenDemoTeacherReport}
            onOpenCompetitionReport={finishCompetition}
            showHands={showHands}
            isLooping={isLooping}
            loopRange={loopRange}
            startMeasure={startMeasure}
            onStartMeasureChange={handleStartMeasureChange}
            activeNotes={midiState.activeNotes}
            damperPedal={PianoAudioEngine.getInstance().getPedalDepth() || midiState.damperPedal}
            edition={edition}
            language={language}
            isConnectedLX9={midiState.isConnected}
            isRolandBluetooth={midiState.isConnected && midiState.connectionType === 'ble'}
            midiDeviceName={midiState.deviceName}
            wrongNoteMidi={wrongNoteMidi}
            expectedNotes={expectedNotes}
            isMetronomeOn={isMetronomeOn}
            isSpeedRamp={isSpeedRamp}
            accuracyPercent={accuracyPercent}
            onToggleMetronome={() => setIsMetronomeOn((prev) => !prev)}
            onToggleSpeedRamp={() => setIsSpeedRamp((prev) => !prev)}
            onOpenAudioSettings={() => setIsAudioSettingsOpen(true)}
            onEditionChange={(newEd) => handleSelectPieceAndEdition(currentPieceId, newEd, practiceVariant, isLooping ? loopRange : undefined)}
            onTogglePlay={handleTogglePlay}
            onRewind={handleRewind}
            onSeek={handleSeek}
            onRateChange={setPlaybackRate}
            onHandModeChange={handleHandModeChange}
            onToggleWaitMode={() => setIsWaitMode(!isWaitMode)}
            onToggleHands={() => setShowHands(!showHands)}
            onToggleLoop={() => setIsLooping(!isLooping)}
            onLoopRangeChange={setLoopRange}
            onOpenBluetoothModal={() => setIsRolandModalOpen(true)}
            onOpenTutorials={() => setIsTutorialsOpen(true)}
            onOpenPracticeCoach={() => {
              setCoachRefreshKey((k) => k + 1)
              setIsPracticeCoachOpen(true)
            }}
            onBackToDiscovery={() => {
              cancelCountIn()
              PianoAudioEngine.getInstance().stopAllVoices()
              setIsPlaying(false)
              setActiveTab('songs')
            }}
            onScreenKeyPress={handleScreenKeyPress}
            onScreenKeyRelease={handleScreenKeyRelease}
            onTogglePedal={handleTogglePedal}
            countInBeat={countInBeat}
            isCountInEnabled={isCountInEnabled}
            onToggleCountIn={handleToggleCountIn}
          />
        ) : activeTab === 'courses' ? (
          /* FLOWKEY COURSES VIEW (Screenshot 5: Beginner Courses, Scales & Exercises, Chords) */
          <CoursesView
            language={language}
            onSelectCourseLesson={(targetPieceId, variant) => {
              handleSelectPieceAndEdition(targetPieceId, 'urtext', variant)
            }}
            onOpenSightReading={() => setIsSightReadingOpen(true)}
            onOpenWarmups={() => setIsWarmupsModalOpen(true)}
            onOpenTutorials={() => setIsTutorialsOpen(true)}
          />
        ) : (
          /* FLOWKEY DISCOVERY / SONGS VIEW (Screenshot 2: "Für dich empfohlen", "Februar Favoriten", Search) */
          <FlowkeyHomeView
            language={language}
            viewTab={activeTab}
            onSelectPieceAndEdition={handleSelectPieceAndEdition}
            onOpenPlayer={() => setActiveTab('player')}
            onOpenImportModal={() => setIsImportModalOpen(true)}
          />
        )}
      </main>

      {/* Flowkey Bottom Navigation Bar & Persistent Mini-Player (Hidden when playing full piano) */}
      <FlowkeyTabBar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab)
        }}
        currentPiece={activePiece}
        currentEdition={edition}
        currentTime={currentTime}
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        damperPedal={midiState.damperPedal}
        language={language}
      />

      {/* Interactive Sight Reading Note Trainer Modal */}
      {isSightReadingOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xl flex flex-col pt-[max(1rem,var(--sat))] pb-[max(1rem,var(--sab))] pl-[max(1rem,var(--sal))] pr-[max(1rem,var(--sar))] sm:p-6 overflow-hidden"
        >
          <div className="flex justify-between items-center mb-3 max-w-4xl mx-auto w-full flex-shrink-0">
            <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
              <Music2 className="w-5 h-5 text-orange-400" />
              <span>{t.sightReading.title}</span>
            </h2>
            <button
              type="button"
              onClick={() => setIsSightReadingOpen(false)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 hover:text-white font-bold text-xs transition-colors active:scale-95"
            >
              <X className="w-4 h-4" />
              <span>{t.ui.close}</span>
            </button>
          </div>
          <div className="flex-1 min-h-0 max-w-4xl mx-auto w-full overflow-hidden rounded-2xl border border-white/10">
            <NoteReadingTrainer
              language={language}
            />
          </div>
        </div>
      )}

      {/* Roland LX-9 Bluetooth & Simulator Modal */}
      <RolandLX9Modal
        isOpen={isRolandModalOpen}
        onClose={() => setIsRolandModalOpen(false)}
        isConnected={midiState.isConnected}
        deviceName={midiState.deviceName}
        connectionType={midiState.connectionType}
        damperPedal={midiState.damperPedal}
        latencyMs={midiState.latencyMs}
        language={language}
      />

      {/* Score & MIDI Import Modal */}
      <ImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onSelectPiece={handleSelectCustomPiece}
        language={language}
      />

      {/* Repertoire Library & Master Edition Chooser Modal */}
      <LibraryModal
        isOpen={isLibraryModalOpen}
        onClose={() => setIsLibraryModalOpen(false)}
        currentPieceId={currentPieceId}
        currentEdition={edition}
        language={language}
        onSelectPieceAndEdition={(p, ed) => {
          handleSelectPieceAndEdition(p.id, ed)
          setIsLibraryModalOpen(false)
        }}
      />

      {/* Warm-Ups Modal */}
      <WarmupsModal
        isOpen={isWarmupsModalOpen}
        onClose={() => setIsWarmupsModalOpen(false)}
        language={language}
        onSelectWarmupPiece={(warmupPiece) => {
          handleSelectCustomPiece(warmupPiece)
          setIsWarmupsModalOpen(false)
        }}
      />

      {/* Acoustics & Reverb Modal */}
      <AudioSettingsModal
        isOpen={isAudioSettingsOpen}
        onClose={() => setIsAudioSettingsOpen(false)}
        language={language}
      />

      {/* Video Masterclasses / Tutorials Modal */}
      {isTutorialsOpen && activePiece && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xl flex flex-col pt-[max(1rem,var(--sat))] pb-[max(1rem,var(--sab))] pl-[max(1rem,var(--sal))] pr-[max(1rem,var(--sar))] sm:p-6 overflow-hidden">
          <div className="flex justify-between items-center mb-3 max-w-5xl mx-auto w-full flex-shrink-0">
            <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-orange-400" />
              <span>{language === 'de' ? 'Meisterkurse & Pädagogik' : 'Masterclasses & Pedagogy'}</span>
            </h2>
            <button
              type="button"
              onClick={() => setIsTutorialsOpen(false)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 hover:text-white font-bold text-xs transition-colors active:scale-95"
            >
              <X className="w-4 h-4" />
              <span>{t.ui.close}</span>
            </button>
          </div>
          <div className="flex-1 min-h-0 max-w-5xl mx-auto w-full overflow-hidden rounded-2xl border border-white/10">
            <TutorialsView
              piece={activePiece}
              language={language}
              onClose={() => setIsTutorialsOpen(false)}
              onLaunchPracticePassage={(targetStartMeasure, targetEndMeasure, tempoRate) => {
                setIsTutorialsOpen(false)
                setActiveTab('player')
                setIsLooping(true)
                setLoopRange([targetStartMeasure, targetEndMeasure])
                setPlaybackRate(tempoRate)
                const targetNote = activePiece.notes.find((n) => n.measure >= targetStartMeasure)
                const targetSec = targetNote ? targetNote.startTime : 0
                resetPlaybackToIndex(targetSec, activePiece.notes)
                setCurrentTime(targetSec)
              }}
              onSwitchToSightReading={() => {
                setIsTutorialsOpen(false)
                setIsSightReadingOpen(true)
              }}
              onSwitchToWarmups={() => {
                setIsTutorialsOpen(false)
                setIsWarmupsModalOpen(true)
              }}
            />
          </div>
        </div>
      )}

      {/* Grand Competition Piano Teacher & Mistake Auditor Modal */}
      {activePiece && (
        <CompetitionReportModal
          isOpen={isCompetitionReportOpen}
          onClose={() => setIsCompetitionReportOpen(false)}
          onRetry={() => {
            setIsCompetitionReportOpen(false)
            const startMeas = competitionExamRange[0] || 1
            const startSec = getMeasureStartTime(startMeas)
            resetPlaybackToIndex(startSec, activePiece.notes)
            setCurrentTime(startSec)
            setPlayMode('competition')
            setIsPlaying(true)
          }}
          onOpenBluetoothModal={() => setIsRolandModalOpen(true)}
          onPracticeProblemMeasures={(range) => {
            setIsCompetitionReportOpen(false)
            setLoopRange(range)
            setIsLooping(true)
            setPlayMode('practice')
            const startNote = activePiece.notes.find((n) => n.measure >= range[0])
            const startTime = startNote ? startNote.startTime : 0
            resetPlaybackToIndex(startTime, activePiece.notes)
            setCurrentTime(startTime)
            setIsPlaying(true)
          }}
          results={competitionResults}
          activePiece={activePiece}
          language={language}
        />
      )}
      {/* Passive Practice Coach Modal (Works in Wait Mode & Flow Mode across all inputs!) */}
      {activePiece && (
        <PracticeCoachModal
          isOpen={isPracticeCoachOpen}
          onClose={() => setIsPracticeCoachOpen(false)}
          piece={activePiece}
          language={language}
          refreshKey={coachRefreshKey}
          onPracticeLoop={(range, targetHand) => {
            setIsPracticeCoachOpen(false)
            setLoopRange(range)
            setIsLooping(true)
            setPlayMode('practice')
            if (targetHand) handleHandModeChange(targetHand)
            const startNote = activePiece.notes.find((n) => n.measure >= range[0])
            const startSec = startNote ? startNote.startTime : 0
            resetPlaybackToIndex(startSec, activePiece.notes)
            setCurrentTime(startSec)
          }}
          onResetStats={() => setCoachRefreshKey((k) => k + 1)}
        />
      )}

      {/* Branded Studio Startup Splash (Cold Boot — never falsely displays Für Elise!) */}
      {isAppBootSplashOpen && (
        <ConcertLoadingScreen
          mode="app-boot"
          onReady={() => setIsAppBootSplashOpen(false)}
        />
      )}

      {/* Specific Song Preloading Screen (Only shown if audio engine still loading when opening a song) */}
      {!isAppBootSplashOpen && loadingPieceSummary && (
        <ConcertLoadingScreen
          mode="song-load"
          pieceSummary={loadingPieceSummary}
          onReady={() => setLoadingPieceSummary(null)}
        />
      )}
    </div>
  )
}

export default App
