# Phase 0 — Primary-Source DuckDB Oracle vs v1 Engine Report

Generated: 2026-12-08T23:48:41.447Z
Dataset: Local California replica (`project_id = 4`, 32 active draft tables)

| Case | Oracle Sites | v1 Sites | Exact | Value Diffs | Only Oracle | Only v1 | Max Diff | Oracle ms | v1 ms |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fish-v2-spul` | 393 | 393 | 393 | 0 | 0 | 0 | 0.000000 | 407 | 9373 |
| `fish-v2-spul-male` | 393 | 393 | 393 | 0 | 0 | 0 | 0.000000 | 452 | 8819 |
| `fish-v2-all-rockfish` | 393 | 393 | 393 | 0 | 0 | 0 | 0.000000 | 452 | 11374 |
| `fish-v2-all-fish` | 393 | 393 | 393 | 0 | 0 | 0 | 0.000000 | 380 | 17127 |
| `fish-v2-spul-2020` | 153 | 153 | 153 | 0 | 0 | 0 | 0.000000 | 538 | 4122 |
| `benthic-swath-strpurad` | 367 | 367 | 367 | 0 | 0 | 0 | 0.000000 | 307 | 2479 |
| `benthic-swath-urchins` | 367 | 367 | 367 | 0 | 0 | 0 | 0.000000 | 408 | 2485 |
| `benthic-upc-bedrk` | 361 | 361 | 361 | 0 | 0 | 0 | 0.000000 | 227 | 1412 |
| `kelp-inv-size-strpur` | 216 | 216 | 216 | 0 | 0 | 0 | 0.000000 | 98 | 87 |
| `estuaries-fish-abund-topsmelt` | 20 | 20 | 20 | 0 | 0 | 0 | 0.000000 | 66 | 13 |
| `estuaries-fish-len-topsmelt` | 18 | 18 | 18 | 0 | 0 | 0 | 0.000000 | 60 | 6 |
| `hook-line-mpa-gopher-cpue` | 33 | 33 | 33 | 0 | 0 | 0 | 0.000000 | 112 | 235 |
| `hook-line-mpa-gopher-bpue` | 33 | 33 | 33 | 0 | 0 | 0 | 0.000000 | 116 | 263 |
| `human-use-total` | 238 | 238 | 238 | 0 | 0 | 0 | 0.000000 | 69 | 22 |
| `bull-kelp-algal-habitat` | 19 | 19 | 19 | 0 | 0 | 0 | 0.000000 | 60 | 3 |
| `reef-check-fish-black-perch` | 142 | 142 | 142 | 0 | 0 | 0 | 0.000000 | 62 | 12 |

## Discrepancy Details (v1 vs Primary-Source Oracle)

