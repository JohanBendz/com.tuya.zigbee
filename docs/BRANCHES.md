# Branches and Homey release channels

Updated 2026-12-25. The maintainer confirmed 0.4.3 Test publication. 0.4.1 remains Live. This is the active policy. Earlier documents are historical snapshots.

| Branch | Role | Source |
| --- | --- | --- |
| `main` | Live 0.4.1 | `67c25a6d3ff14fa33bad951218ecc909333724da` (tree equals `v0.4.1`) |
| `dev` | Test 0.4.3 | `66cdb242a905fefaefcb8312db9784bc27dc84e7` |
| `develop-0.4.2` | Frozen published Test 0.4.2 | `6a720be663d4abc2750d682a9b57b93cbe5b2637` |
| `develop-0.4.3` | Frozen published Test 0.4.3 | `66cdb242a905fefaefcb8312db9784bc27dc84e7` (#1579, #1666) |
| `develop-0.4.4` | Frozen candidate for Test 0.4.4 | `594118b7719e857a448931eefd5057ab0fa35245` (#1591, #1673) |
| `develop-0.4.5` | Active development | Starts from `a92b848` (#1612) |
| `develop-0.4.1` | Frozen published Test source | `46a4a6b` |
| `develop-0.4` | Frozen unpublished 0.4.0 | `f4af3d4` |
| `archive/dev-0.4.0-2026-11-24` | Prior dev history | `8706d6b` |

0.3.3 (published anchor `130854f4c6d1b5a3537e956d941eb2e3caec9a9a`) was superseded by 0.4.1. 0.3.4 (published anchor `21b60ce07d91421aeba08357960c8fc910d87593`) was superseded; 0.4.0 never published. Source anchors are not cryptographic Store package comparisons. Keep `main` and `dev` aligned with actual Store channels. Prepare changes on dedicated branches; promote only after actual publication. Preserve unique history before any non-fast-forward promotion. Preserve the published 0.4.3 source. The feature set for 0.4.4 is frozen. Only necessary pre-Test fixes target that branch. The #1665 and #1666 artwork was carried forward in #1671 and #1672. Track further feature work on `develop-0.4.5` (#1612). Keep SDK3 for history per maintainer decision; preserve other legacy and experimental branches pending independent review. The three merged Cursor branches were removed by maintainer. No further branch deletion authorized.

- [#1579](https://github.com/JohanBendz/com.tuya.zigbee/issues/1579): 0.4.3 public Test and hardware acceptance.
- [#1557](https://github.com/JohanBendz/com.tuya.zigbee/issues/1557): 0.4.1 Live release record and links to device checks.
- [#1562](https://github.com/JohanBendz/com.tuya.zigbee/issues/1562): 0.4.2 former Test, superseded by 0.4.3.
- [#1591](https://github.com/JohanBendz/com.tuya.zigbee/issues/1591): 0.4.4 freeze and physical acceptance.
- [#1612](https://github.com/JohanBendz/com.tuya.zigbee/issues/1612): 0.4.5 active development and release readiness.
- Annotated tags `v0.4.1` and `v0.4.2` verified at the published SHAs `46a4a6b` and `6a720be`.
- CI and publish validation are not physical acceptance. Keep existing compatibility fixtures and device/Flow contracts intact. Physical verification occurs in public Test, before Live promotion.
- README and Homey changelog remain user-facing and channel-neutral. Do not publish branch or rollout plans in Store metadata.

## Test and Live decisions

Route every release-bound change through public Test. For Live, review the exact candidate against field reports, regressions and stability on the affected devices. Record the version, fingerprint, checks performed and outstanding risks in the release tracker. A passing build or a quiet issue queue alone does not establish stability. Keep the current Live version when evidence is insufficient. A later Test build may supersede an earlier one without an intervening Live release.

Historical branch audit (2026-10-26): [original policy at the published source](https://github.com/JohanBendz/com.tuya.zigbee/blob/46a4a6b8ac8806d65530667e7c8341d57ca7491c/docs/BRANCHES.md).
