#!/usr/bin/env python3
"""ResoPulse analysis: reads MongoDB and prints one JSON object (summary + one chart) to stdout.

Usage (normally run by the server for the admin page):
    python3 analysis/analyze.py --group all --category colour --metric families
Env:
    MONGO_URL (default mongodb://127.0.0.1:27017), DB_NAME (default resopulse)

Collections read:
    userResponses  latest answer per participant and track (main numbers and the chart)
    trials         every save, used only for re-test consistency
    participants   impairments, phenotype, musical background, chromesthesia, screening
                   (names and emails are not read)
    tracks         clip metadata (MIDI pitch, velocity)
Nothing is written to disk.
"""
import argparse
import io
import json
import math
import os
import statistics
import warnings
from collections import defaultdict
from datetime import datetime, timezone

import matplotlib

matplotlib.use("Agg")  # no display needed
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import Patch  # noqa: E402
from pymongo import MongoClient  # noqa: E402
from scipy import stats  # noqa: E402
from scipy.optimize import minimize  # noqa: E402
from scipy.special import logsumexp, roots_hermitenorm  # noqa: E402
import numpy as np  # noqa: E402

# Hue ranges in degrees; red wraps around 0. Low-saturation or very dark/light colours are "neutral".
FAMILIES = [("red", 345, 15), ("orange", 15, 45), ("yellow", 45, 70), ("green", 70, 160),
            ("cyan", 160, 200), ("blue", 200, 250), ("violet", 250, 290), ("magenta", 290, 345)]
FAMILY_ORDER = [name for name, _, _ in FAMILIES] + ["neutral"]
AGE_BANDS = [("under 18", 0, 17), ("18-29", 18, 29), ("30-44", 30, 44), ("45+", 45, 200)]
GROUP_LABELS = {
    "all": "all participants",
    "screened": "participants who passed both screens",
    "visual": "participants with a visual impairment",
    "hearing": "participants with a hearing impairment",
    "none": "participants with no impairment",
}
# Chart grouping -> axis label. Each key is also the name of the row field it groups by.
CATEGORY_TITLES = {
    "colour": "colour family",
    "track": "track",
    "age_band": "age band",
    "visual_impairment": "visual impairment",
    "hearing_impairment": "hearing impairment",
    "phenotype": "self-reported phenotype",
    "musical_training": "musical training",
    "absolute_pitch": "absolute pitch",
    "chromesthesia": "chromesthesia",
    "shape": "shape",
    "colour_vision": "colour screen",
    "headphones": "headphone check",
    "cohort": "cohort",
}
METRIC_TITLES = {
    "families": "responses split into colour families",
    "count": "number of responses",
    "mean_lightness": "mean lightness (0-100)",
    "mean_saturation": "mean saturation (0-100)",
}
COHORT_LABELS = {
    "verified_chromesthete": "Verified chromesthete",
    "declared_unverified": "Declared, not verified",
    "control": "Control",
}
NOT_IMPAIRED = ("none", "unknown", "prefer not to say")
# Mean re-test colour distance (CIELUV, ΔE*uv) at or below this counts as consistent.
# Provisional: it is not taken from the literature for this task; calibrate it on pilot data.
DEFAULT_RETEST_THRESHOLD = 40.0


# ---------- statistics ----------

def mean(xs):
    return round(sum(xs) / len(xs), 3) if xs else None


def sig(p):
    """p-value to 3 significant figures, so very small values do not round to 0."""
    return float(f"{p:.3g}")


def circular_mean_deg(hues):
    """Average of hue angles. A plain mean of 350 and 10 would give 180, which is wrong."""
    if not hues:
        return None
    s = sum(math.sin(math.radians(h)) for h in hues)
    c = sum(math.cos(math.radians(h)) for h in hues)
    return round(math.degrees(math.atan2(s, c)) % 360, 1)


def vector_length(hues):
    """Mean resultant length (0-1): 1 = everyone chose the same hue, near 0 = hues spread around the wheel."""
    s = sum(math.sin(math.radians(h)) for h in hues)
    c = sum(math.cos(math.radians(h)) for h in hues)
    return math.hypot(s, c) / len(hues)


def rayleigh(hues):
    """Rayleigh test against uniform hue (p-value approximation from Zar, as implemented in CircStat)."""
    n = len(hues)
    r_bar = vector_length(hues)
    big_r = n * r_bar
    p = math.exp(math.sqrt(1 + 4 * n + 4 * (n * n - big_r * big_r)) - (1 + 2 * n))
    return {"n": n, "agreement": round(r_bar, 3), "p": sig(min(1.0, p))}


def holm(pvalues):
    """Holm-Bonferroni adjusted p-values; None entries are skipped and stay None."""
    order = sorted((i for i, p in enumerate(pvalues) if p is not None), key=lambda i: pvalues[i])
    adjusted = [None] * len(pvalues)
    running = 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (len(order) - rank) * pvalues[i]))
        adjusted[i] = sig(running)
    return adjusted


def pearson(xs, ys):
    """Pearson r with an exact p-value and a 95% confidence interval (Fisher z, needs 4+ pairs)."""
    if len(xs) < 4 or len(set(xs)) < 2 or len(set(ys)) < 2:
        return None
    result = stats.pearsonr(xs, ys)
    ci = result.confidence_interval(0.95)
    return {"r": round(result.statistic, 3), "ci": [round(ci.low, 3), round(ci.high, 3)],
            "p": sig(result.pvalue), "n": len(xs)}


def welch(a, b):
    """Welch's t-test (exact p-value) with Hedges' g as the effect size."""
    if len(a) < 2 or len(b) < 2:
        return None
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        result = stats.ttest_ind(a, b, equal_var=False)
    if not math.isfinite(result.statistic):
        return None
    na, nb = len(a), len(b)
    pooled = math.sqrt(((na - 1) * statistics.variance(a) + (nb - 1) * statistics.variance(b)) / (na + nb - 2))
    diff = sum(a) / na - sum(b) / nb
    g = diff / pooled * (1 - 3 / (4 * (na + nb) - 9)) if pooled else None
    return {"difference": round(diff, 3), "t": round(result.statistic, 3), "df": round(result.df, 1),
            "p": sig(result.pvalue), "hedges_g": None if g is None else round(g, 3), "n_a": na, "n_b": nb,
            "unreliable": bool(caught)}  # scipy warns when values are nearly identical


HESSIAN_STEP = 1e-3                 # finite-difference step for standard errors
BOOTSTRAP_DRAWS = 100               # participant resamples for the reported intervals
GH_X, GH_W = roots_hermitenorm(20)  # Gauss-Hermite nodes for N(0,1); weights sum to sqrt(2*pi)
DEFAULT_SLIDER = (10, 90)           # answers saved before the slider range was recorded


def _arrays(rows, outcome, lo_key, hi_key):
    ids = sorted({r["participant_id"] for r in rows})
    index = {pid: i for i, pid in enumerate(ids)}
    return {
        "group": np.array([index[r["participant_id"]] for r in rows]),
        "X": np.array([[1.0, r["midi"], r["velocity"]] for r in rows]),
        "y": np.array([r[outcome] for r in rows], dtype=float),
        "lo": np.array([r[lo_key] for r in rows], dtype=float),
        "hi": np.array([r[hi_key] for r in rows], dtype=float),
        "n_people": len(ids),
    }


def _neg_loglik(theta, d):
    """Negative log-likelihood of the censored random-intercept model, random intercept integrated out."""
    X, y, lo, hi, group = d["X"], d["y"], d["lo"], d["hi"], d["group"]
    beta, su, se = theta[:3], np.exp(theta[3]), np.exp(theta[4])
    mu = (X @ beta)[:, None] + su * GH_X[None, :]                  # (observations, nodes)
    left, right = y <= lo + 1e-9, y >= hi - 1e-9
    free = ~(left | right)
    ll = np.empty_like(mu)
    ll[free] = stats.norm.logpdf(y[free, None], mu[free], se)
    ll[left] = stats.norm.logcdf((lo[left, None] - mu[left]) / se)
    ll[right] = stats.norm.logsf((hi[right, None] - mu[right]) / se)
    per_person = np.zeros((d["n_people"], len(GH_X)))
    np.add.at(per_person, group, ll)
    return -logsumexp(per_person + np.log(GH_W / np.sqrt(2 * np.pi)), axis=1).sum()


def _fit(d, start):
    return minimize(_neg_loglik, start, args=(d,), method="L-BFGS-B")


def _subset(d, people):
    """The same data restricted to a resample of participants (repeats allowed)."""
    pieces = [np.where(d["group"] == i)[0] for i in people]
    idx = np.concatenate(pieces)
    remap = {old: new for new, old in enumerate(people)}
    groups = np.concatenate([np.full(len(p), remap[d["group"][p[0]]]) for p in pieces])
    return {**{k: d[k][idx] for k in ("X", "y", "lo", "hi")}, "group": groups, "n_people": len(people)}


def censored_mixed(rows, outcome, lo_key, hi_key, bootstrap=0, seed=0):
    """Censored (Tobit) mixed model: outcome = b0 + b1*MIDI + b2*velocity + u_participant + e.
    An answer at a slider end is censored: the true value is at or beyond that end.
    The random intercept is integrated out with 20-point Gauss-Hermite quadrature.
    Standard errors come from a numerical Hessian. With bootstrap > 0, the 95% CI and p-value come from
    resampling whole participants, which is the more reliable choice when participants differ little."""
    d = _arrays(rows, outcome, lo_key, hi_key)
    X, y = d["X"], d["y"]
    left, right = y <= d["lo"] + 1e-9, y >= d["hi"] - 1e-9

    beta0 = np.linalg.lstsq(X, y, rcond=None)[0]
    spread = max(float(np.std(y - X @ beta0)), 1.0)
    fit = _fit(d, np.r_[beta0, np.log(spread / 2), np.log(spread / 2)])
    theta = fit.x

    # Numerical Hessian at the optimum (central differences)
    k, h = len(theta), HESSIAN_STEP
    hess = np.empty((k, k))
    for i in range(k):
        for j in range(k):
            di, dj = np.eye(k)[i] * h, np.eye(k)[j] * h
            hess[i, j] = (_neg_loglik(theta + di + dj, d) - _neg_loglik(theta + di - dj, d)
                          - _neg_loglik(theta - di + dj, d) + _neg_loglik(theta - di - dj, d)) / (4 * h * h)
    try:
        variances = np.diag(np.linalg.inv(hess))[:3]
        se_beta = np.sqrt(variances) if np.all(variances > 0) else np.full(3, np.nan)
    except np.linalg.LinAlgError:
        se_beta = np.full(3, np.nan)  # singular Hessian: no interval, reported as "-"

    boot = None
    if bootstrap:
        rng = np.random.default_rng(seed)
        draws = []
        for _ in range(bootstrap):
            people = rng.integers(0, d["n_people"], d["n_people"])
            refit = _fit(_subset(d, people), theta)
            if refit.success:
                draws.append(refit.x[:3])
        boot = np.array(draws) if len(draws) >= bootstrap // 2 else None

    out = {}
    for j, term in enumerate(("intercept", "midi", "velocity")):
        est = float(theta[j])
        if boot is not None:
            lo_ci, hi_ci = np.percentile(boot[:, j], [2.5, 97.5])
            share_below = (boot[:, j] <= 0).mean()
            p = min(1.0, 2 * min(share_below, 1 - share_below))
            ci = [round(float(lo_ci), 3), round(float(hi_ci), 3)]
            p_value = sig(max(p, 1 / len(boot)))
        else:
            se_j = float(se_beta[j])
            ci = [round(est - 1.96 * se_j, 3), round(est + 1.96 * se_j, 3)] if np.isfinite(se_j) else None
            z = est / se_j if np.isfinite(se_j) and se_j else np.nan
            p_value = sig(2 * (1 - stats.norm.cdf(abs(z)))) if np.isfinite(z) else None
        out[term] = {"estimate": round(est, 3), "ci": ci, "p": p_value}
    out["ci_method"] = "participant bootstrap" if boot is not None else "Wald (model-based)"
    out["bootstrap_draws"] = 0 if boot is None else len(boot)
    out["participant_sd"] = round(float(np.exp(theta[3])), 3)
    out["residual_sd"] = round(float(np.exp(theta[4])), 3)
    out["observations"] = len(rows)
    out["censored_at_bounds"] = int(left.sum() + right.sum())
    out["participants"] = d["n_people"]
    out["converged"] = bool(fit.success)
    return out


def mixed_models(rows):
    """Censored mixed models for lightness and saturation (both sliders have bounds)."""
    usable = [r for r in rows if r["midi"] is not None and r["velocity"] is not None]
    if len({r["participant_id"] for r in usable}) < 3 or len(usable) < 10:
        return {"message": "Needs at least 3 participants and 10 answers."}
    results = {}
    for outcome, lo_key, hi_key in (("lightness", "lightness_min", "lightness_max"),
                                    ("saturation", "sat_min", "sat_max")):
        try:
            results[outcome] = censored_mixed(usable, outcome, lo_key, hi_key, bootstrap=BOOTSTRAP_DRAWS)
        except Exception as err:  # e.g. too little variation to fit
            results[outcome] = {"message": f"Model could not be fitted ({type(err).__name__})."}
    return results


# ---------- colour ----------

def hsl_to_rgb(h, s, l):
    """HSL (degrees, %, %) to sRGB channels in 0-1, the same formula as the player."""
    s, l = s / 100, l / 100
    a = s * min(l, 1 - l)

    def channel(n):
        k = (n + h / 30) % 12
        return min(1.0, max(0.0, l - a * max(-1, min(k - 3, 9 - k, 1))))

    return channel(0), channel(8), channel(4)


def hsl_to_hex(h, s, l):
    return "#" + "".join(f"{round(255 * c):02x}" for c in hsl_to_rgb(h, s, l))


# D65 reference white for sRGB, as u' v' chromaticity
_XN, _YN, _ZN = 0.95047, 1.0, 1.08883
_UN = 4 * _XN / (_XN + 15 * _YN + 3 * _ZN)
_VN = 9 * _YN / (_XN + 15 * _YN + 3 * _ZN)


def hsl_to_luv(h, s, l):
    """HSL -> CIELUV (sRGB, D65), a near perceptually uniform space used for synaesthesia consistency."""
    r, g, b = (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in hsl_to_rgb(h, s, l))
    x = 0.4124 * r + 0.3576 * g + 0.1805 * b
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z = 0.0193 * r + 0.1192 * g + 0.9505 * b
    yr = y / _YN
    lightness = 116 * yr ** (1 / 3) - 16 if yr > (6 / 29) ** 3 else (29 / 3) ** 3 * yr
    d = x + 15 * y + 3 * z
    if d == 0:
        return 0.0, 0.0, 0.0
    return lightness, 13 * lightness * (4 * x / d - _UN), 13 * lightness * (9 * y / d - _VN)


def colour_distance(a, b):
    """ΔE*uv: Euclidean distance between two answers in CIELUV."""
    return math.dist(hsl_to_luv(a["hue"], a["saturation"], a["lightness"]),
                     hsl_to_luv(b["hue"], b["saturation"], b["lightness"]))


def mean_colour(items):
    """Average colour of a set of answers: circular hue, mean saturation and mean lightness."""
    return hsl_to_hex(circular_mean_deg([r["hue"] for r in items]),
                      mean([r["saturation"] for r in items]),
                      mean([r["lightness"] for r in items]))


# ---------- classification ----------

def color_family(h, s, l):
    if s < 15 or l < 10 or l > 92:
        return "neutral"
    h %= 360
    for name, lo, hi in FAMILIES:
        if (lo > hi and (h >= lo or h < hi)) or lo <= h < hi:
            return name
    return "red"


def age_band(age):
    for label, lo, hi in AGE_BANDS:
        if age is not None and lo <= age <= hi:
            return label
    return "unknown"


def in_group(person, group):
    """visual / hearing = that impairment reported; none = both answered "none"; screened = passed both screens.
    "Prefer not to say" and missing answers count in neither impairment group."""
    visual, hearing = person["visual_impairment"], person["hearing_impairment"]
    return {"visual": visual not in NOT_IMPAIRED,
            "hearing": hearing not in NOT_IMPAIRED,
            "none": visual == "none" and hearing == "none",
            "screened": person["colour_vision"] == "pass" and person["headphones"] == "pass"}.get(group, True)


def category_label(field, value):
    if value == "unknown":
        return "Not recorded"
    if field == "cohort":
        return COHORT_LABELS.get(value, str(value))
    return str(value).capitalize()


# ---------- loading ----------

def load_people(db, group):
    """Participants in the chosen group, keyed by id. Names and emails are never read."""
    people = {}
    for p in db.participants.find({}, {"name": 0, "email": 0}):
        screening = p.get("screening")
        person = {
            "age_band": age_band(p.get("age")),
            "visual_impairment": p.get("visualImpairment", "unknown"),
            "hearing_impairment": p.get("hearingImpairment", "unknown"),
            "phenotype": p.get("phenotype", "unknown"),
            "musical_training": p.get("musicalTraining", "unknown"),
            "absolute_pitch": p.get("absolutePitch", "unknown"),
            "chromesthesia": p.get("chromesthesia", "unknown"),
            "colour_vision": ("pass" if screening["colourVision"]["passed"] else "possible deficiency")
            if screening else "unknown",
            "headphones": ("pass" if screening["headphones"]["passed"] else "fail") if screening else "unknown",
        }
        if in_group(person, group):
            people[str(p["_id"])] = person
    return people


def load_rows(db, people):
    """One row per latest answer (the unique index keeps one per participant and track)."""
    tracks = {t["trackId"]: t for t in db.tracks.find({}, {"_id": 0})}
    rows = []
    for r in db.userResponses.find():
        pid = str(r.get("participantId"))
        if pid not in people:
            continue
        track = tracks.get(r.get("trackId"), {})
        rows.append({
            **people[pid],
            "participant_id": pid,
            "track_id": r.get("trackId"),
            "track": track.get("title", r.get("trackId")),
            "midi": track.get("midi"),
            "velocity": track.get("velocity"),
            "hue": r["hue"],
            "saturation": r["saturation"],
            "lightness": r["lightness"],
            "speed": r["speed"],
            "shape": r.get("shape", "unknown"),
            "colour": color_family(r["hue"], r["saturation"], r["lightness"]),
            "lightness_min": r.get("lightnessMin", DEFAULT_SLIDER[0]),
            "lightness_max": r.get("lightnessMax", DEFAULT_SLIDER[1]),
            "sat_min": 0,
            "sat_max": 100,
        })
    return rows


def retest_distances(db, people):
    """For each participant and track saved more than once: ΔE*uv between the first and latest save.
    Also returns the number of saves considered."""
    saves = defaultdict(list)
    fields = {"participantId": 1, "trackId": 1, "hue": 1, "saturation": 1, "lightness": 1}
    for t in db.trials.find({}, fields).sort("savedAt", 1):
        pid = str(t.get("participantId"))
        if pid in people:
            saves[(pid, t["trackId"])].append(t)
    retests = [{"participant_id": pid, "distance": colour_distance(items[0], items[-1])}
               for (pid, _), items in saves.items() if len(items) >= 2]
    return retests, sum(len(v) for v in saves.values())


def assign_cohorts(people, retests, threshold):
    """Self-report plus re-test: only declared associators/projectors can be verified as chromesthetes."""
    distances = defaultdict(list)
    for r in retests:
        distances[r["participant_id"]].append(r["distance"])
    cohorts = {}
    for pid, person in people.items():
        declared = person["phenotype"] in ("associator", "projector")
        consistent = distances[pid] and mean(distances[pid]) <= threshold
        if declared:
            cohorts[pid] = "verified_chromesthete" if consistent else "declared_unverified"
        else:
            cohorts[pid] = "control" if person["phenotype"] == "control" else "unknown"
    return cohorts


def hue_agreement_per_track(rows):
    """Per track with 2+ answers: how strongly the answers agree on hue (mean resultant length)."""
    by_track = defaultdict(list)
    for r in rows:
        by_track[r["track_id"]].append(r["hue"])
    return [vector_length(h) for h in by_track.values() if len(h) >= 2]


# ---------- chart (built in memory) ----------

def make_chart(rows, category, metric):
    """Return {title, svg, table} for one grouping and measure. Bars use the colour each group chose."""
    title = f"{METRIC_TITLES[metric]}, grouped by {CATEGORY_TITLES[category]}"
    if not rows:
        return {"title": title, "svg": None, "table": None, "message": "No responses for this filter yet."}

    values = sorted({r[category] for r in rows}, key=lambda v: (v == "unknown", str(v)))
    groups = {v: [r for r in rows if r[category] == v] for v in values}
    bar_hex = {v: mean_colour(groups[v]) for v in values}
    # Each group's name carries its colour's hex, so the colour can be read from the chart itself
    names = [f"{category_label(category, v)}   {bar_hex[v]}" for v in values]

    fig, ax = plt.subplots(figsize=(10, max(3, 0.55 * len(values) + 2)))
    if metric == "families":  # each segment is the average colour of that family within the group
        left = [0] * len(values)
        legend = []
        for fam in FAMILY_ORDER:
            members = {v: [r for r in groups[v] if r["colour"] == fam] for v in values}
            counts = [len(members[v]) for v in values]
            if not any(counts):
                continue
            colours = [mean_colour(members[v]) if members[v] else "#cccccc" for v in values]
            # Outline only segments that have answers (empty segments would draw a stray line)
            ax.barh(names, counts, left=left, color=colours, edgecolor="#333333",
                    linewidth=[0.5 if c else 0 for c in counts])
            left = [a + b for a, b in zip(left, counts)]
            everyone = [r for r in rows if r["colour"] == fam]
            legend.append(Patch(facecolor=mean_colour(everyone), edgecolor="#333333", label=f"{fam} ({len(everyone)})"))
        values_shown = left
        # Legend outside the plot so it never covers a bar or its value
        ax.legend(handles=legend, loc="upper left", bbox_to_anchor=(1.01, 1), fontsize=8, title="colour family")
        ax.set_xlabel("Responses")
    else:
        if metric == "count":
            values_shown = [len(groups[v]) for v in values]
            ax.set_xlabel("Responses")
        else:
            key = "lightness" if metric == "mean_lightness" else "saturation"
            values_shown = [mean([r[key] for r in groups[v]]) for v in values]
            ax.set_xlim(0, 100)
            ax.set_xlabel(METRIC_TITLES[metric])
        ax.barh(names, values_shown, color=[bar_hex[v] for v in values], edgecolor="#333333", linewidth=0.6)
    if metric in ("families", "count"):
        ax.set_xlim(0, max(values_shown) * 1.12)  # headroom so the longest bar's value stays inside the plot
    for i, value in enumerate(values_shown):
        ax.text(value, i, f" {value}", va="center", fontsize=9)
    ax.set_title(title)
    ax.invert_yaxis()

    buf = io.StringIO()
    fig.savefig(buf, format="svg", bbox_inches="tight")
    plt.close(fig)

    table = {
        "headers": ["Group", "Colour (mean hex)", "Responses", "Participants", "Hue (circ. mean)",
                    "Mean saturation", "Mean lightness"] + [f"{fam} responses" for fam in FAMILY_ORDER],
        "rows": [[category_label(category, v), bar_hex[v], len(groups[v]),
                  len({r["participant_id"] for r in groups[v]}),
                  circular_mean_deg([r["hue"] for r in groups[v]]),
                  mean([r["saturation"] for r in groups[v]]),
                  mean([r["lightness"] for r in groups[v]])]
                 + [sum(1 for r in groups[v] if r["colour"] == fam) for fam in FAMILY_ORDER] for v in values],
    }
    return {"title": title, "svg": buf.getvalue(), "table": table}


# ---------- main ----------

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--group", default="all", choices=list(GROUP_LABELS))
    parser.add_argument("--category", default="colour", choices=list(CATEGORY_TITLES))
    parser.add_argument("--metric", default="families", choices=list(METRIC_TITLES))
    parser.add_argument("--retest-threshold", type=float, default=DEFAULT_RETEST_THRESHOLD)
    args = parser.parse_args()

    client = MongoClient(os.environ.get("MONGO_URL", "mongodb://127.0.0.1:27017"), serverSelectionTimeoutMS=5000)
    db = client[os.environ.get("DB_NAME", "resopulse")]

    people = load_people(db, args.group)
    rows = load_rows(db, people)
    retests, trial_count = retest_distances(db, people)
    cohort_of = assign_cohorts(people, retests, args.retest_threshold)
    for r in rows:
        r["cohort"] = cohort_of[r["participant_id"]]

    per_track = defaultdict(list)
    for r in rows:
        per_track[r["track"]].append(r)

    verified = [r for r in rows if r["cohort"] == "verified_chromesthete"]
    control = [r for r in rows if r["cohort"] == "control"]
    with_midi = [r for r in rows if r["midi"] is not None]
    with_velocity = [r for r in rows if r["velocity"] is not None]

    correlations = {
        "pitch_vs_lightness": pearson([r["midi"] for r in with_midi], [r["lightness"] for r in with_midi]),
        "pitch_vs_saturation": pearson([r["midi"] for r in with_midi], [r["saturation"] for r in with_midi]),
        "velocity_vs_lightness": pearson([r["velocity"] for r in with_velocity], [r["lightness"] for r in with_velocity]),
        "velocity_vs_saturation": pearson([r["velocity"] for r in with_velocity], [r["saturation"] for r in with_velocity]),
    }
    adjusted = holm([c["p"] if c else None for c in correlations.values()])
    for c, p_holm in zip(correlations.values(), adjusted):
        if c:
            c["p_holm"] = p_holm

    hue_tests = [{"track": title, **rayleigh([r["hue"] for r in items])}
                 for title, items in per_track.items() if len(items) >= 3]
    for test, p_holm in zip(hue_tests, holm([t["p"] for t in hue_tests])):
        test["p_holm"] = p_holm
    hue_tests.sort(key=lambda t: t["p"])

    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "filter": {"group": args.group, "label": GROUP_LABELS[args.group]},
        "totals": {
            "responses": len(rows),
            "participants": len({r["participant_id"] for r in rows}),
            "trials": trial_count,
            "tracks_with_responses": len(per_track),
        },
        "overall": {
            "mean_hue_circular": circular_mean_deg([r["hue"] for r in rows]),
            "mean_lightness": mean([r["lightness"] for r in rows]),
        },
        "screening": {
            "screened": sum(1 for p in people.values() if p["colour_vision"] != "unknown"),
            "colour_pass": sum(1 for p in people.values() if p["colour_vision"] == "pass"),
            "headphones_pass": sum(1 for p in people.values() if p["headphones"] == "pass"),
        },
        "per_track": {
            title: {
                "responses": len(items),
                "participants": len({r["participant_id"] for r in items}),
                "hue_circular_mean": circular_mean_deg([r["hue"] for r in items]),
                "mean_saturation": mean([r["saturation"] for r in items]),
                "mean_lightness": mean([r["lightness"] for r in items]),
                "mean_speed": mean([r["speed"] for r in items]),
            }
            for title, items in sorted(per_track.items())
        },
        "retest": {
            "participants_with_retest": len({r["participant_id"] for r in retests}),
            "retest_pairs": len(retests),
            "mean_distance": mean([r["distance"] for r in retests]),
            "threshold": args.retest_threshold,
        },
        "divergence": {  # verified chromesthetes minus controls
            "lightness": welch([r["lightness"] for r in verified], [r["lightness"] for r in control]),
            "saturation": welch([r["saturation"] for r in verified], [r["saturation"] for r in control]),
            "hue_consensus_per_track": welch(hue_agreement_per_track(verified), hue_agreement_per_track(control)),
        },
        "correlations": correlations,
        "hue_uniformity": hue_tests,
        "mixed_models": mixed_models(rows),
        "notes": [
            "Each participant has one answer per track (the latest); re-test compares the first and latest save.",
            "Re-test distance is ΔE*uv in CIELUV (sRGB, D65). The consistency threshold is provisional; "
            "calibrate it on pilot data.",
            "Headphone check after Woods et al. (2017), pass = 5 of 6. The colour screen is a quick "
            "pseudo-isochromatic screen, not a diagnosis.",
            "Welch's t-test with Hedges' g; Pearson correlations with 95% CI and Holm correction; Rayleigh test "
            "per track (Zar approximation) with Holm correction.",
            "Censored mixed models: lightness and saturation ~ MIDI pitch + velocity, random intercept per "
            "participant, values at a slider end treated as censored (Tobit). 95% CIs and p-values from a "
            "participant bootstrap (100 resamples of whole participants).",
            "Shapes are offered only to participants who report chromesthesia; everyone else's shape is None.",
            "Bar colours are each group's average colour; widely spread hues average towards grey.",
        ],
    }

    print(json.dumps({"summary": summary, "chart": make_chart(rows, args.category, args.metric)}))


if __name__ == "__main__":
    main()
