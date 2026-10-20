#!/usr/bin/env python3
"""Checks the censored mixed model against data with a known answer.

Simulates participants whose true lightness rises by 0.8 per MIDI step and 0.02 per velocity step,
clips the answers at the lightness slider limits, then fits (a) a naive linear fit on the clipped values
and (b) the censored mixed model in analyze.py. Reports bias and 95% CI coverage over repeated datasets.

Usage: python3 validate_model.py [replications]   (each dataset takes about 30 s with the bootstrap)
"""
import json
import os
import random
import statistics
import sys

import numpy as np

from analyze import censored_mixed

TRUE = {"midi": 0.8, "velocity": 0.02}
BOOTSTRAP = 100  # participant resamples per dataset, as used for the reported intervals
PARTICIPANTS, CLIPS_EACH = 30, 30
PERSON_SD, NOISE_SD = 5.0, 8.0
TRACKS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "database", "tracks.json")))


def simulate(seed, lo, hi, person_sd=PERSON_SD):
    rng = random.Random(seed)
    rows = []
    for p in range(PARTICIPANTS):
        offset = rng.gauss(0, person_sd)
        for t in rng.sample(TRACKS, CLIPS_EACH):
            true = 15 + TRUE["midi"] * t["midi"] + TRUE["velocity"] * t["velocity"] + offset + rng.gauss(0, NOISE_SD)
            rows.append({"participant_id": f"p{p}", "midi": t["midi"], "velocity": t["velocity"],
                         "lightness": min(hi, max(lo, true)), "saturation": 50,
                         "lightness_min": lo, "lightness_max": hi, "sat_min": 0, "sat_max": 100})
    return rows


def naive_slope(rows):
    """Ordinary least squares on the clipped values, ignoring participants."""
    X = np.array([[1.0, r["midi"], r["velocity"]] for r in rows])
    y = np.array([r["lightness"] for r in rows])
    return float(np.linalg.lstsq(X, y, rcond=None)[0][1])


def run(lo, hi, reps, person_sd):
    naive, cens, cover, censored = [], [], 0, []
    for seed in range(reps):
        rows = simulate(seed, lo, hi, person_sd)
        naive.append(naive_slope(rows))
        fit = censored_mixed(rows, "lightness", "lightness_min", "lightness_max", bootstrap=BOOTSTRAP)
        cens.append(fit["midi"]["estimate"])
        censored.append(fit["censored_at_bounds"] / fit["observations"])
        if fit["midi"]["ci"] and fit["midi"]["ci"][0] <= TRUE["midi"] <= fit["midi"]["ci"][1]:
            cover += 1
    return naive, cens, cover / reps, statistics.mean(censored)


if __name__ == "__main__":
    reps = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    print(f"{reps} simulated datasets per setting; true MIDI slope {TRUE['midi']}; {PARTICIPANTS} participants x {CLIPS_EACH} clips")
    print(f"{'slider':8s} {'person SD':>9s} {'at limit':>8s} {'method':15s} {'mean slope':>10s} {'bias':>8s} {'sd':>7s} {'CI covers':>10s}")
    settings = [("0-100", 0, 100, PERSON_SD), ("0-100", 0, 100, 0.0)]
    for label, lo, hi, person_sd in settings:
        naive, cens, coverage, frac_censored = run(lo, hi, reps, person_sd)
        for method, est, cov in (("naive OLS", naive, None), ("censored mixed", cens, coverage)):
            cov_text = "-" if cov is None else f"{100 * cov:.0f}%"
            print(f"{label:8s} {person_sd:9.1f} {100 * frac_censored:7.0f}% {method:15s} {statistics.mean(est):10.3f} "
                  f"{statistics.mean(est) - TRUE['midi']:+8.3f} {statistics.stdev(est):7.3f} {cov_text:>10s}")
