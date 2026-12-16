# ResoPulse

A browser-based study of crossmodal correspondence: participants listen to single-note clips and set
the colour (hue, saturation, lightness), motion speed and, if they report chromesthesia, a shape until the
display matches what they hear. Answers are stored in MongoDB and analysed in Python.

Web side: HTML, CSS, JavaScript, Node.js, Express, MongoDB. Analysis: Python (pymongo, matplotlib, scipy, numpy).

## Screenshots

| Sign in | Before you start |
|---|---|
| ![Sign-in page](screenshots/index.png) | ![Screening, volume set-up](screenshots/screening.png) |
| **Player** (track selected, spectrum and frequency rows) | **Admin analysis** |
| ![Player page](screenshots/player.png) | ![Admin analysis page](screenshots/analysis.png) |

The admin screenshot uses demo data (five made-up participants), not real responses.

## Project layout

| Folder | Contents |
|---|---|
| `frontend/` | Browser pages, scripts and styles: `index.html`, `screening.html`, `player.html`, `analysis.html`, `common.js`, `landing.js`, `screening.js`, `app.js`, `admin.js`, `style.css`, `favicon.png` |
| `backend/` | Node.js and Express server (`server.js`): routes, validation, admin login, MongoDB access |
| `database/` | `tracks.json`, the track list copied into the `tracks` collection on every start |
| `analysis/` | Python analysis (`analyze.py`), model check (`validate_model.py`) and `requirements.txt` |
| `audio/` | The 100 NSynth clips and their credit |

The root holds only `package.json`, `package-lock.json`, `README.md` and `.gitignore`.

## Pages

| Page | Who | What |
|---|---|---|
| `index.html` | everyone | Sign in as participant (email) or admin (password) |
| `screening.html` | participant | Volume set-up, headphone check and colour screen, once, before the first trial |
| `player.html` | participant | Pick a track, adjust colour, speed and shape, save the answer |
| `analysis.html` | admin | One chart and summary statistics, filtered by participant group; individual responses |

New participants give name, age, email, visual and hearing impairment ("other" asks for a description;
"prefer not to say" is allowed and counts in neither the impaired nor the no-impairment group),
chromesthesia (yes / no / not sure), how they experience sound (control / associator / projector),
musical training and absolute pitch, then accept the user agreement. A returning participant goes
straight to the player on later visits in the same browser.

## Screening

Every participant completes three checks once, before any answer can be saved:

1. **Volume set-up:** two seconds of white noise at a fixed level; the participant sets a comfortable volume
   and keeps it for the study.
2. **Headphone check** (Woods, Siegel, Traer & McDermott, 2017, *Attention, Perception & Psychophysics* 79,
   2064–2072): six sets of three 200 Hz tones; one is 6 dB quieter (the answer) and one is played in
   antiphase between the ears, which sounds quieter over loudspeakers but not over headphones. Pass = 5 of 6,
   as the authors recommend. Tone length (1 s), ramps (0.1 s) and gaps (0.5 s) are this project's choice.
3. **Colour screen:** one control plate (lightness contrast, readable by everyone) and five plates where a
   digit is hidden by red-orange vs yellow-green dots of matched lightness. Pass = control read and at most
   one miss. This is a quick screen for red-green deficiency, not a validated diagnostic test.

Results are saved once and cannot be retaken. Browser and display details (user agent, screen size, pixel
ratio, colour depth, colour gamut, audio sample rate) are stored with the screening and with every answer.

Shapes (circle, square, triangle, star, other) are offered only to participants who answered **yes** to
chromesthesia; for everyone else the shape is locked to None. The shape is drawn at the loudest point of
each frequency row, and its frequency and loudness are saved with the answer.

## Setup

1. Start MongoDB locally (default `mongodb://127.0.0.1:27017`).
2. `npm install`
3. `pip install -r analysis/requirements.txt`
4. Start the server with an admin password (12+ characters, with a lowercase letter, an uppercase letter,
   a digit and a symbol; a weaker password disables the admin login):
   ```
   ADMIN_PASSWORD='your-strong-password' npm start
   ```
   Open http://localhost:3000

| Variable | Default | Purpose |
|---|---|---|
| `ADMIN_PASSWORD` | none | Admin login; must match `^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$` |
| `PORT` | `3000` | Web port |
| `MONGO_URL` | `mongodb://127.0.0.1:27017` | MongoDB connection |
| `DB_NAME` | `resopulse` | Database name |
| `PYTHON` | `python3` | Python used for the analysis |

## Data

| Collection | Contents |
|---|---|
| `participants` | Registration answers, consent (version and time) and screening results |
| `userResponses` | Latest answer per participant and track (a new save overwrites the old one) |
| `trials` | Every save, kept for re-test consistency |
| `tracks` | Copy of `database/tracks.json`, refreshed on every start |

## Player display

- **Frequency rows:** 12 band-pass filters, log-spaced from 60 Hz to 12 kHz; each row draws that band's
  real waveform.
- **Spectrum curve:** FFT of 4096 samples (about 10.8 Hz per bin at 44.1 kHz), log axis 30 Hz to 16 kHz.
- **Lightness slider:** 0–100. Each answer stores the slider range it was made on; answers saved before
  that change were made on 10–90 and are read with those bounds.
- **Pitch:** fundamental frequency from the waveform period (YIN method, threshold 0.1), median of recent
  readings; shown as "unclear" when the signal has no steady period.
- **Strongest component:** the loudest FFT bin, refined to sub-bin precision with parabolic interpolation.

## Analysis

The admin page runs `analyze.py` with the chosen participant group, grouping and measure. Python prints the
summary and one chart (SVG) as JSON; nothing is written to disk. The chart's data can be downloaded as CSV
and the chart as SVG from the browser.

- **Groups:** all, passed both screens, visual impairment, hearing impairment, no impairment.
- **Group by:** colour family, track, age band, impairments, phenotype, musical training, absolute pitch,
  chromesthesia, shape, colour screen, headphone check, cohort.
- **Measures:** responses split by colour family, number of responses, mean lightness, mean saturation.
- Hue is averaged circularly (350° and 10° average to 0°, not 180°). Bars use each group's average colour.
- **Re-test consistency:** colour distance ΔE\*uv in CIELUV (sRGB, D65) between the first and latest save of
  the same track. CIELUV and CIELAB distances diagnose synaesthesia better than RGB or HSV (Rothen et al., 2013).
- **Cohorts:** a participant who declares associator or projector is a *verified chromesthete* when their
  mean re-test distance is at or below 40 ΔE\*uv. This threshold is provisional, not from the literature;
  calibrate it on pilot data (`--retest-threshold`).
- **Statistics:** Welch's t-test with exact p-values and Hedges' g (verified vs control); Pearson correlations
  of MIDI pitch and velocity with lightness and saturation, with 95% CIs and Holm correction; Rayleigh test of
  hue agreement per track (Zar's approximation) with Holm correction; censored (Tobit) mixed models
  (lightness and saturation ~ MIDI pitch + velocity, random intercept per participant). A value at a slider
  end is treated as censored (the true value is at or beyond that end), so the model is not biased by the
  slider limits. Fitted by maximum likelihood with Gauss-Hermite quadrature. 95% CIs and p-values come from a
  participant bootstrap (100 resamples of whole participants), because Wald intervals are unreliable when
  participants differ little. Needs 3+ participants and 10+ answers. `validate_model.py` checks the fit
  against simulated data with a known slope.

Run directly: `python3 analysis/analyze.py --group all --category colour --metric families`

## API

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/api/participants/lookup` | public | Sign in by email (`registered: false` for a new email) |
| POST | `/api/participants` | public | Register with consent (409 if the email exists) |
| GET | `/api/participants/:id` | public | Confirm a stored participant id |
| POST | `/api/participants/:id/screening` | participant | Save screening results (once) |
| GET | `/api/tracks` | public | Track list |
| POST | `/api/responses` | participant | Save an answer (needs screening; overwrites the earlier one for that track) |
| POST | `/api/admin/login` | public | Admin login, returns a token (5 failed attempts lock for 15 minutes) |
| POST | `/api/admin/logout` | admin | End the admin session |
| GET | `/api/admin/responses` | admin | Latest answers with participant details |
| DELETE | `/api/admin/responses/:id` | admin | Delete an answer and its trial history |
| POST | `/api/admin/analysis` | admin | Run the analysis: `{ group, category, metric }` |

## Audio and citation

100 clips (`audio/c001.wav` to `c100.wav`) from the NSynth test split, 10 instrument families (the test
split has no synth_lead). Each clip is a 4-second, 16 kHz note; metadata is in `database/tracks.json`.

The NSynth Dataset is made available by Google Inc. under a
[Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)
license. Clips are unmodified; only the file names were changed. Cite:

> Jesse Engel, Cinjon Resnick, Adam Roberts, Sander Dieleman, Douglas Eck, Karen Simonyan and Mohammad
> Norouzi. "Neural Audio Synthesis of Musical Notes with WaveNet Autoencoders." 2017. arXiv:1704.01279.

## Licences

Code: MIT (`package.json`). Audio: CC BY 4.0 (NSynth, above); the audio is not covered by the MIT licence.

## Contact

Researcher: vvimochini@gmail.com (participants use this address to withdraw their data).

## Limitations

- Sign-in is by email only, so anyone who knows a participant's email can sign in as them. Suitable for a
  supervised study with consent, not for sensitive data.
- Admin sessions live in server memory (8 hours); restarting the server signs the admin out.
- The participant id is kept in the browser's localStorage; clearing site data signs the participant out.
