# ResoPulse

A browser-based study of crossmodal correspondence. Participants listen to single-note clips and set the colour (hue, saturation, lightness), motion speed and, if they report chromesthesia, a shape until the display matches what they hear. Responses are stored in MongoDB and analysed in Python.

**Stack.** Web application: HTML, CSS, JavaScript, Node.js, Express and MongoDB. Analysis: Python (pymongo, matplotlib, scipy, numpy).

## Walkthrough

The screenshots below follow one session from sign-in to the administrator analysis. All names and email addresses are fictitious. The analysis screenshots use demonstration data (five synthetic participants plus the walkthrough participant), not study responses.

### Participant

**1. Sign-in.** The start page offers two entry points: participant and administrator.

![Sign-in page](screenshots/steps/01-sign-in.png)

**2. Email entry.** The email address identifies new and returning participants. A returning participant proceeds directly to the player; a new address leads to the registration form.

![Email entry](screenshots/steps/02-enter-email.png)

**3. Registration.** The participant provides name and age, answers questions on impairments, sound experience, musical training and absolute pitch, reads the user agreement and gives consent. The chromesthesia answer (yes / no / not sure) determines whether shape selection is available later.

![Registration form](screenshots/steps/03-registration-form.png)

**4. Volume set-up.** With headphones on, the participant presses **Play noise** and sets the device volume so that the noise is clearly audible but comfortable. This volume is kept for the whole study, confirmed with **The volume is set**.

![Volume set-up](screenshots/steps/04-volume-check.png)

![Noise playing](screenshots/steps/04b-volume-playing.png)

**5. Headphone check.** **Play the three tones** plays three tones, and the participant selects the quietest. Six sets are presented. The check confirms headphone use; it is not a hearing assessment.

![Headphone check](screenshots/steps/05-headphone-check.png)

**6. Colour check.** Up to six dot plates are shown. The participant types the digit in each plate or selects **I can't see a number**. The first plate is a control that every participant should be able to read.

![Colour check](screenshots/steps/06-colour-check.png)

**7. Screening complete.** The three checks are saved once and cannot be retaken. **Start listening** opens the player.

![Screening complete](screenshots/steps/07-all-done.png)

**8. Track selection.** The left column lists the 100 clips grouped by instrument family. The search box filters by title, family, pitch or loudness.

![Track list](screenshots/steps/08-player-tracks.png)

**9. Playback.** During playback the frequency rows and the spectrum follow the sound, and the readout shows the detected pitch and the strongest frequency component.

![Track playing](screenshots/steps/09-track-playing.png)

**10. Visual matching.** The participant adjusts **hue**, **saturation**, **lightness** and **speed** until the display matches the sound. Participants who answered yes to chromesthesia also select a **shape**; for all others the shape remains fixed at None. The swatch and hex code show the selected colour.

![Adjusting colour, speed and shape](screenshots/steps/10-adjust-colour-speed-shape.png)

**11. Save.** **Save Harmony** stores the response for the current track. Saving the same track again replaces the earlier response; the full history is retained for re-test analysis.

![Saved](screenshots/steps/11-saved.png)

### Administrator

**12. Administrator login.** **Log in as admin** accepts the password configured in `ADMIN_PASSWORD`.

![Admin login](screenshots/steps/12-admin-login.png)

**13. Analysis set-up.** The administrator selects the participant group, the grouping (for example colour family, track or chromesthesia) and the measure, then runs the analysis.

![Analysis options](screenshots/steps/13-analysis-options.png)

**14. Results.** Totals, the chart and the summary statistics are produced by Python. The chart data can be exported as CSV and the chart as SVG.

![Analysis chart and summary](screenshots/steps/14-analysis-chart.png)

**15. Individual responses.** The table lists each saved response with the participant's screening results, colour, speed and shape. Responses can be deleted from this view.

![Individual responses](screenshots/steps/15-analysis-responses.png)

The walkthrough participant's screening is recorded as "colour failed, headphones failed" because the walkthrough answers were not chosen to pass. A failed screen is recorded as is and does not prevent the participant from saving responses.

## Project layout

| Folder | Contents |
|---|---|
| `frontend/` | Browser pages, scripts and styles that form the participant and administrator interface: `index.html`, `screening.html`, `player.html`, `analysis.html`, `common.js`, `landing.js`, `screening.js`, `app.js`, `admin.js`, `style.css`, `favicon.png` |
| `backend/` | Node.js and Express server (`server.js`) that handles routing, input validation, administrator login and MongoDB access |
| `database/` | `tracks.json`, the track list loaded into the `tracks` collection at every start |
| `analysis/` | Python analysis (`analyze.py`), model validation (`validate_model.py`) and `requirements.txt` |
| `audio/` | The 100 NSynth clips used as stimuli, with their credit |

The repository root contains only `package.json`, `package-lock.json`, `README.md` and `.gitignore`.

## Pages

| Page | User | Purpose |
|---|---|---|
| `index.html` | all | Sign-in as participant (email) or administrator (password) |
| `screening.html` | participant | Volume set-up, headphone check and colour screen, completed once before the first trial |
| `player.html` | participant | Track selection, colour, speed and shape adjustment, and saving the response |
| `analysis.html` | administrator | Chart and summary statistics filtered by participant group, and individual responses |

New participants provide name, age, email, visual and hearing impairment ("other" requests a description; "prefer not to say" is accepted and is counted in neither the impaired nor the unimpaired group), chromesthesia (yes / no / not sure), sound experience (control / associator / projector), musical training and absolute pitch, and then accept the user agreement. On later visits in the same browser a returning participant proceeds directly to the player.

## Screening

Each participant completes three checks once, before any response can be saved. Together they confirm that the listening and viewing conditions are adequate for the task.

1. **Volume set-up:** two seconds of white noise at a fixed level. The participant sets a comfortable volume and keeps it for the study, so that loudness is comparable across clips.
2. **Headphone check** (Woods, Siegel, Traer & McDermott, 2017, *Attention, Perception & Psychophysics* 79, 2064–2072): six sets of three 200 Hz tones. One tone is 6 dB quieter (the correct answer) and one is played in antiphase between the ears, which sounds quieter over loudspeakers but not over headphones; loudspeaker listeners therefore tend to fail. Pass criterion: 5 of 6, as recommended by the authors. Tone length (1 s), ramps (0.1 s) and gaps (0.5 s) were chosen for this project.
3. **Colour screen:** one control plate (lightness contrast, readable by all) and five plates in which a digit is hidden by red-orange and yellow-green dots of matched lightness, so that only hue separates digit from background. Pass criterion: control plate read correctly and at most one miss. This is a brief screen for red-green colour vision deficiency, not a validated diagnostic test.

Results are saved once and cannot be retaken. Browser and display details (user agent, screen size, pixel ratio, colour depth, colour gamut and audio sample rate) are stored with the screening and with every response, so that differences in equipment can be examined in the analysis.

Shapes (circle, square, triangle, star, other) are offered only to participants who answered **yes** to chromesthesia; for all others the shape is fixed at None. The shape is drawn at the loudest point of each frequency row, and its frequency and loudness are saved with the response.

## Setup

1. Start MongoDB locally (default `mongodb://127.0.0.1:27017`).
2. `npm install`
3. `pip install -r analysis/requirements.txt`
4. Start the server with an administrator password of at least 12 characters, containing a lowercase letter, an uppercase letter, a digit and a symbol. A weaker password disables the administrator login.
   ```
   ADMIN_PASSWORD='your-strong-password' npm start
   ```
   Then open http://localhost:3000.

| Variable | Default | Purpose |
|---|---|---|
| `ADMIN_PASSWORD` | none | Administrator login; must match `^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$` |
| `PORT` | `3000` | Web server port |
| `MONGO_URL` | `mongodb://127.0.0.1:27017` | MongoDB connection string |
| `DB_NAME` | `resopulse` | Database name |
| `PYTHON` | `python3` | Python interpreter used for the analysis |

## Data

| Collection | Contents |
|---|---|
| `participants` | Registration answers, consent (version and time) and screening results |
| `userResponses` | Latest response per participant and track; a new save overwrites the previous one |
| `trials` | Every save, retained to measure re-test consistency |
| `tracks` | Copy of `database/tracks.json`, refreshed at every start |

## Player display

- **Frequency rows:** 12 band-pass filters, log-spaced from 60 Hz to 12 kHz. Each row draws the waveform of its band, showing where the energy of the note lies.
- **Spectrum curve:** FFT of 4096 samples (approximately 10.8 Hz per bin at 44.1 kHz) with smoothing 0.5, on a logarithmic axis from 30 Hz to 16 kHz.
- **Lightness slider:** 0–100. Each response stores the slider range it was made on; responses saved before this change used 10–90 and are read with those bounds.
- **Pitch:** fundamental frequency estimated from the waveform period (YIN method, threshold 0.1), taken as the median of recent readings to suppress jitter. It is shown as "unclear" when the signal has no steady period.
- **Strongest component:** the loudest FFT bin, refined to sub-bin precision by parabolic interpolation.

## Analysis

The administrator page runs `analyze.py` with the selected participant group, grouping and measure. Python returns the summary and one chart (SVG) as JSON; nothing is written to disk. The chart data can be exported as CSV and the chart as SVG from the browser.

- **Groups:** all, passed both screens, visual impairment, hearing impairment, no impairment.
- **Group by:** colour family, track, age band, impairments, phenotype, musical training, absolute pitch, chromesthesia, shape, colour screen, headphone check, cohort.
- **Measures:** responses by colour family, number of responses, mean lightness, mean saturation.
- **Hue averaging:** hue is averaged circularly, so 350° and 10° average to 0°, not 180°. Bars are drawn in each group's average colour.
- **Re-test consistency:** colour distance ΔE\*uv in CIELUV (sRGB, D65) between the first and the latest save of the same track. CIELUV and CIELAB distances identify synaesthesia more reliably than RGB or HSV distances (Rothen et al., 2013).
- **Cohorts:** a participant who reports associator or projector experience is classed as a *verified chromesthete* when their mean re-test distance is at or below 40 ΔE\*uv. This threshold is provisional and not taken from the literature; it should be calibrated on pilot data (`--retest-threshold`).
- **Group comparison:** Welch's t-test with exact p-values and Hedges' g, comparing verified chromesthetes with controls without assuming equal variances.
- **Pitch and loudness effects:** Pearson correlations of MIDI pitch and velocity with lightness and saturation, with 95 % confidence intervals and Holm correction for multiple tests.
- **Hue agreement:** Rayleigh test per track (Zar's approximation) with Holm correction, testing whether participants choose similar hues for the same note.
- **Mixed models:** censored (Tobit) mixed models of lightness and saturation on MIDI pitch and velocity, with a random intercept per participant to account for individual baselines. A value at a slider end is treated as censored (the true value lies at or beyond that end), so the slider limits do not bias the estimates. The models are fitted by maximum likelihood with Gauss-Hermite quadrature. 95 % confidence intervals and p-values come from a participant bootstrap (100 resamples of whole participants), because Wald intervals are unreliable when between-participant variation is small. At least 3 participants and 10 responses are required. `validate_model.py` checks the fit against simulated data with a known slope.

Direct use: `python3 analysis/analyze.py --group all --category colour --metric families`

## API

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/api/participants/lookup` | public | Sign-in by email (`registered: false` for a new email) |
| POST | `/api/participants` | public | Registration with consent (409 if the email exists) |
| GET | `/api/participants/:id` | public | Confirms a stored participant id |
| POST | `/api/participants/:id/screening` | participant | Saves screening results (once) |
| GET | `/api/tracks` | public | Track list |
| POST | `/api/responses` | participant | Saves a response (requires screening; replaces the earlier response for that track) |
| POST | `/api/admin/login` | public | Administrator login; returns a 32-byte random token. Five failed attempts lock the login for 15 minutes |
| POST | `/api/admin/logout` | administrator | Ends the administrator session |
| GET | `/api/admin/responses` | administrator | Latest responses with participant details |
| DELETE | `/api/admin/responses/:id` | administrator | Deletes a response and its trial history |
| POST | `/api/admin/analysis` | administrator | Runs the analysis: `{ group, category, metric }` |

Request bodies are limited to 10 kB, and the administrator password is compared in constant time to prevent timing attacks.

## Audio and citation

The stimuli are 100 clips (`audio/c001.wav` to `c100.wav`) from the NSynth test split, covering 10 instrument families (the test split contains no synth_lead). Each clip is a 4-second note sampled at 16 kHz; metadata is in `database/tracks.json`.

The NSynth Dataset is made available by Google Inc. under a [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/) license. The clips are unmodified; only the file names were changed. Citation:

> Jesse Engel, Cinjon Resnick, Adam Roberts, Sander Dieleman, Douglas Eck, Karen Simonyan and Mohammad Norouzi. "Neural Audio Synthesis of Musical Notes with WaveNet Autoencoders." 2017. arXiv:1704.01279.

## Licences

Code: MIT (`package.json`). Audio: CC BY 4.0 (NSynth, above); the audio is not covered by the MIT licence.

## Contact

Researcher: vvimochini@gmail.com. Participants may use this address to withdraw their data.

## Limitations

- Sign-in uses the email address only, so anyone who knows a participant's email can sign in as that participant. The design suits a supervised study with consent, not sensitive data.
- Administrator sessions are held in server memory for 8 hours; restarting the server ends them.
- The participant id is stored in the browser's localStorage; clearing site data signs the participant out.
