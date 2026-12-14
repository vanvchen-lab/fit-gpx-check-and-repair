# FIT / GPX Check & Repair

A field-tested rulebook (agent skill) for checking and repairing cycling
FIT / GPX activity files: find self-contradictory or implausible data,
repair what the evidence supports, and clearly label what cannot be
determined — instead of making the numbers "look nice".

一个在真实骑行文件上反复实测打磨的检查与修复规则集（Agent Skill）：
找出自相矛盾、明显离谱的数据，用有证据、可复核的方法修复，
不能确定的地方如实标注，而不是把数据“做得好看”。

## Principles / 原则

- **Original file untouched** — repairs are written to a new `_checked` file,
  with a report explaining every difference.
- **GPS data is never altered** — latitude/longitude, altitude and course
  points are compared point-by-point before and after repair.
- **No fabricated data** — missing fields are not invented; long gaps are
  not interpolated and passed off as measurements; weather is never made up.
- **Totals are conserved** — automatic repairs do not change total distance,
  total timer time, or overall average speed. If a repair would, it stops
  and asks first.
- **Scan everything first, then repair** — all problem segments are listed
  before any fix; after fixing, the whole file is re-checked, and any fix
  that makes things worse is rolled back.
- **Evidence over adjectives** — every conclusion carries numbers and
  locations (which km, which second, how many samples).
- **Confidence tiers** — high-confidence issues may be auto-repaired;
  medium ones are offered as options; low-confidence / systemic issues are
  only flagged.

## What it checks / 检查范围

- Gradient plausibility, metre by metre (elevation vs. distance, gradient
  integral vs. total ascent, segment extremes)
- Speed–gradient–power consistency (gravity power estimate vs. measured
  power, drafting-aware on flat roads)
- Heart rate, cadence and power completeness; start/restart ramps; pause
  segments (frozen HR, non-zero speed/power during pauses)
- Totals and cross-field consistency (laps vs. session, distance vs.
  speed × time, duplicate same-second samples)
- File structure and platform compatibility (Garmin FIT SDK validation,
  iGPSPORT / Garmin / Strava parsing)
- Time zones, GPS track sanity, elevation spikes, and a long list of
  pitfalls collected from real files (see §12 of the skill)

## How to use / 用法

`SKILL.md` is written for AI coding/agent assistants (Codex, ChatGPT,
Claude, etc.). Drop it into your assistant's skill/project context, then
hand it a `.fit` or `.gpx` file and ask for a check or repair. The
assistant is required to actually parse the file with code (Garmin FIT SDK
or a mature FIT library), produce an evidence-backed report, and re-verify
after any repair.

### Personal calibration / 个人校准

Judgements about power/HR/cadence are calibrated against your own data,
not generic formulas:

1. Keep one real long ride as a reference file (named `参考` / "reference")
   in the project. It is used only to set plausible ranges — its data is
   never copied into other files.
2. Fill in your own parameters:

```yaml
rider_weight_kg: <your weight>
ftp_w: <your FTP>
bike_weight_kg: <your bike weight>
# total mass = rider + bike, used for gravity-power estimates
# FTP zones are derived as percentages of FTP (see SKILL.md §0.5)
```

## Repository layout

- `SKILL.md` — the full rulebook (Chinese, ~430 lines, sections 0–19)
- `LICENSE` — MIT

## Status

Actively maintained by its author and used on real rides every week.
Rules marked with dates come from post-mortems of actual files; when a
new failure mode is found, the rule is added here so it applies to every
future file, not just the one that exposed it.

## License

MIT
