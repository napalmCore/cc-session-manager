# 0041: Test on Intel Macs in CI, and on Apple silicon every night

- **Status:** Accepted
- **Date:** 2026-12-31
- **Changes:** NFR-19 in [requirements.md](../requirements.md)
- **Follows:** [0031](0031-iteration-6-requirements.md)

## Context

The owner wants CI to finish within 10 minutes. The tests do: a typical run takes 2 minutes on Linux, 3 on Windows, and 3 on macOS. The delay is GitHub's shortage of Apple silicon Macs, which `macos-latest` uses. Those jobs waited about 0, 5, or 10 minutes, or GitHub dropped them after 15. From 2026-12-28 to 2026-12-31, it dropped 34 of 89 without starting them, and each made its CI run fail.

A temporary workflow ran CI's steps on three kinds of Mac, in four rounds over about an hour on 2026-12-31:

| Machine          | Kind          | Jobs | Longest wait      | Run time       | Longest in all |
| ---------------- | ------------- | ---- | ----------------- | -------------- | -------------- |
| `macos-15-intel` | Intel         | 12   | 1.3 min           | 4.4 to 8.8 min | 8.9 min        |
| `macos-15`       | Apple silicon | 4    | 10.0 min          | 4.0 to 4.8 min | 14.5 min       |
| `macos-latest`   | Apple silicon | 4    | Dropped at 15 min | 2.3 to 5.2 min | Never finished |

Every test step passed in all 19 jobs that started.

## Options considered

- **Intel Macs for every change, Apple silicon every night:** all three systems stay required, and Apple silicon problems show up to a day later.
- **Keep Apple silicon, and re-run dropped jobs:** nothing changes in what's tested, but CI still takes 15 minutes or more.
- **Make macOS optional:** fast, but a change that breaks macOS could be merged.
- **Pay for larger Macs:** costs money for each minute.

## Decision

The owner chose Intel Macs for every pull request and push to `main`, if they stayed under 10 minutes in the test, which they did. Apple silicon is tested on `main` every night and on the release's code before each release, without blocking merges.

## Consequences

- A problem that only affects Apple silicon can reach `main`, and is found the next night or before the release.
- Most Macs in use have Apple silicon, so a release waits for a passing Apple silicon run, however long GitHub takes to start it.
- GitHub can drop a nightly run, too. Such a run shows as failed or cancelled without having tested anything.
- GitHub turns off scheduled workflows in a public repository after 60 days without activity. Starting the run by hand before a release still works once it's turned back on.
- GitHub plans to retire `macos-15-intel` on [2027-11-29](https://github.com/actions/runner-images/issues/15456), with possible longer waits from 2027-08-02 and planned outages in November. CI has to move before then, to `macos-26-intel` if it's still offered, or back to Apple silicon. In 2025, GitHub said it would stop offering Intel Macs in fall 2027, so check its plans first.
- `macos-26-intel` wasn't part of the test, and has an open report of [jobs hanging](https://github.com/actions/runner-images/issues/15596), so CI stays on `macos-15-intel` for now.
- The test was an hour on one day. If Intel Macs become slow to start as well, this needs another look.
