import fs from 'node:fs'

for (const p of ['public/scores/chopin-ballade-1.json', 'src/data/scores/chopin-ballade-1.json']) {
  const s = JSON.parse(fs.readFileSync(p, 'utf8'))

  for (const n of s.notes) {
    // 1. M.1: Keep single unison voice so Half (2.0) + tied Eighth (0.5) beams cleanly with Eb-Ab-Bb
    if (n.measure === 1 && n.voice === 2) {
      n.voice = 1
    }

    // 2. M.7 RH Bb4: True 4/4 (M.7) + 3 beats dotted-half into M.8 (total 7 beats!)
    if (n.measure === 7 && n.hand === 'right' && n.midi === 70) {
      n.durationBeats = 7
    }

    // 3. M.8, 10, 12, 16, 18, 20 Beat 4..6 RH: Un-invert Voice 1 (upper beamed 8th melody) vs Voice 2 (held C4 bass-of-RH anchor)
    if ([8, 10, 12, 16, 18, 20].includes(n.measure) && n.hand === 'right' && n.beat >= 4) {
      if (n.midi <= 60 && n.beat >= 4.4 && n.beat <= 4.6) {
        n.voice = 2
        n.durationBeats = 2.0
      } else {
        n.voice = 1
        n.durationBeats = 0.5
      }
    }

    // 4. M.14 Beat 4..6 RH: Upper melody Eb5-D5-C#5 = Voice 1 (up), lower Eb4-A4 = Voice 2 (down)
    if (n.measure === 14 && n.hand === 'right' && n.beat >= 4) {
      if (n.midi >= 72 || Math.abs(n.beat - 4.5) < 0.08) {
        n.voice = 1
      } else {
        n.voice = 2
      }
    }

    // 5. M.42-43 upper melody beat-2/5 voice fix
    if (n.measure === 42 && n.hand === 'right' && n.beat >= 4.9) {
      if (n.beat >= 5.4) n.voice = 1
      else n.voice = 2
    }
    if (n.measure === 43 && n.hand === 'right') {
      if (Math.abs(n.beat - 2) < 0.1 || Math.abs(n.beat - 5) < 0.1) n.voice = 2
      else n.voice = 1
    }
  }

  fs.writeFileSync(p, JSON.stringify(s, null, 2))
}

console.log('Fixed Chopin Ballade No. 1 voice inversions and M.7->8 tie in both score JSON copies.')
