# LuthiersPen

<!-- site-summary:start -->
<!-- This section is this project's card on https://patmendus.com and is copied there daily.
     Keep it true of what's on main: one plain-text summary line (max 160 characters), then 1-6 short bullets.
     See CLAUDE.md ("Site summary"). -->
Turn a solo guitar recording into classical guitar sheet music you can play back, check against the original and edit, all in the browser.

- Transcribe an audio or MP4 video file (all of it or a chosen part), a YouTube video played in the page, or your microphone into classical guitar notation.
- When a video shows tablature or the player's hands, they are read and joined with the sound, so strings, frets and fingerings follow them.
- Scores are engraved like a published edition, with notation over tablature, two voices, fingerings, barres and chord names.
- Select a measure to see the fretting hand on the fingerboard, and play the score with a cursor, tempo control and looping, or in step with the recording.
- Check every written note against the recording, and compare the arrangement with the composer's original score to find missing melody notes and stray ones.
- Edit any note, rhythm or fingering, write a new score, or import MusicXML or Guitar Pro; sign in to save scores and export to PDF, MIDI or Guitar Pro.
<!-- site-summary:end -->

<!-- site-screenshot: docs/screenshot.jpg -->
![Screenshot of LuthiersPen](docs/screenshot.jpg)

**Open the app: https://patmendus.com/LuthiersPen/**

## How it works

Everything runs in the browser; the site is static and hosted on GitHub Pages.

| Step | What happens | Where |
| --- | --- | --- |
| Listen | Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch) model (TensorFlow.js), with its final layers retrained on the guitar lesson videos below, proposes candidate notes, more of them than it is sure of. A small model of decision trees, fitted on those videos and 52 more lessons from the same channel, then decides which were really played, from how the detector rated each candidate, how its partials rise in the recording at its onset, and the candidates around it. Each candidate is then judged again against the same spot in passages that repeat, so a phrase that comes back is written the same way where the playing allows. This keeps soft and re-plucked notes while leaving out strings that are merely still ringing, overtones, and one pluck heard twice. | `src/transcribe/detect.ts`, `features.ts`, `filter.ts`, `note-model.json`, `repeats.ts` |
| Find the beat | A dynamic-programming beat tracker finds the pulse, and the meter is heard from how often the bass returns (4/4, 3/4 or 3/8). | `src/transcribe/tempo.ts` |
| Find the bars | The barlines are then found bar by bar rather than beat by beat: a bar-sized template is fitted along the performance, scoring each possible downbeat with a small model learned from the lesson videos below (bass and chord changes, the lowest note around, longer notes, a breath before it) and the notes inside the bar by how evenly they fall on its beats. Bars may stretch and shrink from one to the next, so a player who lingers or presses on keeps the barlines in place, and a pause is picked up again after it. A bar two or three beats short (a 2/4 bar inside 4/4) is allowed at a cost, and printed with its own time signature. Swung eighths are heard and written straight under a *Swing* mark. | `src/transcribe/bars.ts`, `downbeat-model.json` |
| Write it down | Notes are quantized and split into two voices as an edition prints them: the bass voice holds only the notes that carry the harmony and lets them ring to the next one or the barline, while everything above runs on in the upper voice. | `src/transcribe/quantize.ts` |
| Finger it | A search over left-hand positions chooses a string and fret for every note, then adds fingerings, string numbers, and barre and position marks where an edition would print them. | `src/transcribe/fingering.ts` |
| Watch the hands | In a video, the neck is found and followed at any camera angle, the fretting hand is read off it, and the picking hand's fingertips are followed. See *Hands shown in a video*. | `src/hands/` |
| Engrave and play | [alphaTab](https://alphatab.net) draws the notation and plays it with a nylon-guitar soundfont. | `src/model/toAlphaTab.ts`, `src/components/ScoreView.tsx` |
| Check | Each note the score will play is looked up in the recording at that moment (its partials must stand clear of the neighbouring semitones), and each note heard must be in the score. | `src/verify/` |
| Import | MusicXML (.musicxml, .xml, .mxl) and Guitar Pro files are read with alphaTab and turned into LuthiersPen's own score, with repeats written out. A guitar part keeps its strings, frets, fingerings and barres; any other part (piano, voice, violin) is moved into the guitar's range and fingered like a transcription. | `src/import/` |
| Compare | The original score is lined up with the arrangement by the pitch classes sounding in each sixteenth (dynamic time warping, any key, note values halved or doubled, rubato), then its melody and bass are looked for in the arrangement and every arranged note is looked for in the original. | `src/compare/` |

### Video files

An MP4 (or MOV/WebM) video can be chosen like an audio file. *From* and *To* limit the transcription to part of the recording, for example the performance at the start of a lesson video without the slow walkthrough and its metronome.

### Tablature shown in a video

Many lesson videos show the tab on screen, often only in the slow walkthrough after the performance. When a video file is transcribed, LuthiersPen first looks at a dozen frames spread through the whole video for a six-line tab staff (dark on light or light on dark). If it finds one, it reads a frame every two seconds (`src/tabread/`):

- the six lines are found as evenly spaced thin strokes across the picture, and lifted off where nothing crosses them;
- each mark on a line is compared with digit shapes taken from lesson videos and from common fonts; a 1 or 2 just left of another digit makes a fret from 10 to 24, and < > round a number make it a natural harmonic;
- a line of tab stays on screen for several frames, so each number is taken where most of those frames see it (a cursor or a hand covers a different digit in each); lines are joined in the order shown, a tab shown twice is taken once, and a tab strip that carries the last notes of the previous page over is not doubled.

The sound is then lined up with the tab by dynamic programming: each pluck plays the next chord of the tab, a chord a little further on, the first chord of another bar (a repeat), or none. The tuning (standard, drop D, double drop D or DADGAD) is the one under which the two agree best. What is written:

- every tab chord the player is heard playing, with the tab's notes, strings and frets, at the time it was heard, even where the note filter alone would have thought a note too faint;
- notes the tab does not have only when they were heard very clearly;
- barlines where the tab's bars were heard to begin, and the meter from how many beats a bar lasts.

If the tab does not match the recording (another piece, or a part not transcribed), the notes are written as heard and a note says so. *Follow the tablature shown in the video* in the Transcribe panel switches between the two readings. A video that shows only tab still gets standard notation over it, as for any recording.

Over the 18 test recordings (17 with tab on screen), reading the tab and joining it with the sound changed the scores like this (tab notes compared with the written score in order of pitch; a bar is right when all its notes land in one measure of their own):

| | Notes found | Written notes correct | Bars right |
|---|---|---|---|
| Sound only | 90.6% | 97.4% | 66.1% |
| Sound and on-screen tab | 93.0% | 97.6% | 94.7% |

The tab reader finds 99.5% of the chords of the tabs read for these tests by the earlier offline reader. These figures come from the same videos the digit shapes were taken from, so they are an upper guide for videos drawn in other styles; the one video in another style (white tab on black) reads 100% of its chords.

### Hands shown in a video

Most videos show the player's hands even when they show no tab. LuthiersPen reads them at every note it hears (`src/hands/`). The networks run in the browser on the user's own computer: no AI service is called and no part of the video is uploaded.

- **The neck** (`neck.ts`, `track.ts`): a small network (464 thousand weights) marks frets, strings, board and nut in the picture, and a perspective mapping from the picture to the fingerboard is fitted to them and followed from frame to frame. The camera may be anywhere in front of the player, may move, and need not show the headstock.
- **The fretting hand** (`board.ts`, `nets.ts`): the fingerboard is laid out level and a second network (345 thousand weights) says for each string and fret whether a finger stops it, and which.
- **Which fret is which** (`number.ts`): with the headstock out of view the frets can only be counted from an unknown start, so the count is settled by the sound: only the right one keeps the fingers standing where the notes heard are. The end of the fingerboard ties the shots of a video together.
- **The picking hand** (`seen.ts`): Google's MediaPipe hand model (Apache 2.0, shipped with the site; version 0.10.21, because later ones report usage to Google) gives the fingertips just before each note. Which finger played is the one whose tip was at the string; how the strings lie under the hand is worked out from the piece itself.

What was seen weighs in when strings and frets are chosen (`src/transcribe/fingering.ts`); where the video also shows tab, the tab decides. An overtone heard as a note is dropped when no finger was at any place that could give it. A hand that can be made out for fewer than 30% of the notes is left out, and the Transcribe panel says so; notes for which a hand was out of the picture are fingered by rule. *Follow the player's hands in the video* switches all of it off.

On four lesson videos that were kept out of the fretting-hand network's training, with the on-screen tab used only to mark the result (string and fret chosen for each note of the tab):

| | By rule only | With the hands |
|---|---|---|
| La Catedral, 3rd movement (1,154 notes) | 65.3% | 93.9% |
| The Sound of Silence (590) | 84.1% | 99.0% |
| Passacaglia (227) | 93.0% | 96.5% |
| Zelda (270) | 92.2% | 90.4% |

What remains is mostly an open string against the same pitch stopped, when a finger hovers over the place. The left-hand finger agrees with MediaPipe's own reading of the same frames for 85% to 98% of the notes. No video at hand has its picking fingers printed; on the four-note chords of one video, which can only be p-i-m-a, 86% of the notes are given the right finger when each is judged on its own.

The networks were trained for this app on 10,000 drawn pictures of necks, and on frames of the lesson videos whose tab gives the fingers' places, bent and relit to look like other cameras.

### YouTube

A static website cannot download the audio of a YouTube video. Instead the video plays inside the page and the browser records the tab's sound, with your permission: choose *this tab* and keep *Also share tab audio* on. This takes as long as the video and needs Chrome or Edge on a computer.

### Importing sheet music

*Import* in the top bar opens a MusicXML or Guitar Pro file as a new piece that can be edited, played, checked and saved to the library like a transcription. The title, composer, key, time signatures (including pick-up bars), tempo and two voices come across; repeats are written out. With several parts in the file, the guitar part is chosen if there is one, otherwise the part with the most notes, and another can be picked from the bar above the score. Grace notes, a third voice, dynamics and slurs are left out, and the bar says what was dropped.

### Comparing with the original

Guitar arrangements of classical pieces are interpretations: they change key, thin the accompaniment and sometimes leave passages out. *Compare* reads the composer's original score (MusicXML, .mxl or Guitar Pro, for example a MuseScore or IMSLP export), finds the key, the note values and the passages the arrangement covers, and lists:

- melody notes of the original that the arrangement doesn't play, each with an *Add* button that writes it into the score in the arrangement's key and octave;
- notes of the arrangement that nothing in the original supports at that moment, which are often transcription errors or slips in the recording, each with a *Remove* button;
- bass notes left out, kept apart because arrangements often thin the bass.

On a transcription of a guitar recording of Für Elise against Beethoven's piano score, it finds the same key, 92% of the melody and 27 notes (3%) the original doesn't have. Repeats in the original are written out. If the original is a single line (a melody or lead sheet), only the melody is compared.

### Measured accuracy

Checked against the tablature shown in 15 guitar lesson videos, whole performances at full speed, 9,452 notes in all. The tablature is read from the video automatically and the written pitches are compared with it in order.

| | Notes found | Written notes correct |
|---|---|---|
| Note model also fitted on 52 more lesson videos, with the repeat check (as shipped) | 94.5% | 96.9% |
| Guitar-trained detector, note model and repeat check | 94.5% | 96.6% |
| The same without the repeat check | 94.5% | 96.1% |
| Original detector with the previous note model | 94.2% | 95.9% |
| First note model, fitted on the opening bars of four videos | 93.6% | 92.0% |

Each video is scored by a detector and a note model that never heard it (the 52 extra lessons are used only for fitting, never for scoring), so these figures are a fair guide to a new recording; on the 15 videos themselves the shipped app does better. Accuracy varies by piece, from about 87% of notes found in dense strummed chords and fast repeated notes to 98% in clear arpeggios. About 2% of the notes are never proposed by the detector at all, so no filter can recover them. Rhythm, voices and fingering are not part of these figures.

### Limits worth knowing

- Transcription is a draft, not an edition. Expect to correct rhythms, voices and fingerings, especially in fast or dense passages.
- Only 4/4, 3/4 and 3/8 are recognised by ear; pick any other time signature from the list (6/8 and 12/8 are followed bar by bar once chosen). Repeats are written out.
- Without tab on screen, barlines land where the tablature has them in about two measures out of three over the lesson videos (66%, up from 50%, each video judged by a downbeat model that never heard it). Slow pieces felt in eighths (a quarter near 60) often come out in half-length measures; choose *Beat: Half as fast* to fix them. A bar of another length inside a piece (a 2/4 bar in 4/4) is written with its own time signature where the tracker is confident, which is seldom; any measure's time signature can be changed by hand in *Edit*.
- The smallest note value is a sixteenth; triplets are not detected automatically (they can be entered by hand).
- The check confirms that the written pitches are in the recording at the right time. It cannot tell a ringing string from one plucked again, or an octave doubling from an overtone.
- The hands are read from video files only, not from a YouTube video recorded in the page, and the player is taken to be right-handed and not mirrored. From a low or slanted camera the fretting hand is read less often and the count of frets can be one off, which still gives the right string. Reading the hands takes a few minutes for a whole piece.
- The original recording stays in the browser session; only the score is saved to your library.

## Firebase setup

Sign-in and the score library use the `luthierspen` Firebase project (`src/firebase.ts`). In the Firebase console:

1. Authentication, Sign-in method: enable **Google** and **Email/Password**.
2. Authentication, Settings, Authorized domains: add `patmendus.com`.
3. Firestore Database: create a database and publish the rules in [`firestore.rules`](firestore.rules), which give each signed-in user access to their own scores only.

## Development

```sh
npm install
npm run dev      # http://localhost:5173/LuthiersPen/
npm test         # pipeline tests
npm run build    # production build in dist/
```

Pushing to `main` builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`). The repository's Pages source must be set to **GitHub Actions**.
