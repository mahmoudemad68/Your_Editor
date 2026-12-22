# Skill search evidence, 2026-12-22

This appendix holds the full results behind the 2026-12-22 rows of the [skill registry search log](skill-registry.md#search-log). The registry keeps the decisions. This file keeps every result and says what was done with it.

## Correction note

The orchestrator's original searches on 2026-12-22 were piped through `head`, so only the first few results of each query were ever seen. The CLI does not sort all results by install count. In `github actions security`, for example, results 1–8 have fewer than 100 installs each and results 9–21 all have at least 1K. Several relevant candidates were therefore missed, and the original log made claims about results nobody had read. QA reported this as QA-FUQA135-4 and QA-FUQA135B-1.

All 18 queries were run again in full, labelled **Re-run 2026-12-22 for QA**. The re-run shows coverage at that time only. It does not change the original decisions, dates or approvals, and it does not correct the original counts. Each section keeps the original decision and the candidates logged then, with the counts seen then. The full original wording is in the registry at commit `d610595456cca57c37030d79609f250af4a2d5ca`.

## Method

- **Command:** `npx -y skills@1.12.1 find <query>`, run from `/tmp`, outside the repository.
- **Time:** the batch is stamped 2026-12-22T13:03:14Z and ran within about 2 minutes. Times were not recorded per query.
- **Exit status:** the batch did not record exit statuses. Each query was run once more between 13:08:43Z and 13:09:12Z to observe them. All 18 exited 0, and each output was identical to its capture. Each section gives the time and exit status of that check run.
- **Extract:** each block lists every printed result in order as number, identifier, displayed count and URL. Colour codes, blank lines and the `Install with npx skills add <owner/repo@skill>` header were removed, each URL was moved onto its result's line, and numbers were added. “Partial matches” notices are kept.
- **Limit:** ten queries printed exactly 100 results, which is probably the CLI's or index's maximum. Later results, if any, were not seen.
- **Source checks:** the GitHub API was queried for all source repositories of results at or above 1K installs between 13:05:06Z and 13:05:59Z, except one checked at 13:16:47Z. See [Source evidence](#source-evidence).
- **Totals:** 1,348 results, of which 187 show at least 1K installs. The same skill can appear under more than one query.

### Dispositions

Every result has exactly one disposition, keyed by query and result number. This is screening, not vetting: for a reachable candidate at or above 1K installs, the `SKILL.md` description was read, plus more of the file where the reason relies on it. Only the two selected skills had every shipped file reviewed and were installed.

- **selected:** chosen for the task.
- **already installed:** a repeat hit of a skill that is already installed.
- **below threshold:** fewer than 1K installs displayed, which fails the first vetting gate; no further check was made.
- **source unavailable:** the source could not be read; HTTP 404 on the date shown.
- **license unverified:** no license file was found for the repository or skill. A license named only in the SKILL.md is noted in the reason.
- **reputation insufficient:** the source's identity or track record does not support trust.
- **scope mismatch:** the skill does not cover what the task needs.
- **policy conflict:** the skill conflicts with project policy, for example offensive content.
- **pending review:** may be useful but is not vetted; it is not installed.

## Issue 79: sign-out revocation

**Original decision (2026-12-22):** Installed `nestjs-expert`. Candidates logged: `Jeffallan/claude-skills@nestjs-expert` (6.7K), `giuseppe-trisciuoglio/developer-kit@nestjs` (4.7K), `sickn33/agentic-awesome-skills@nestjs-expert` (2.7K), `elementalsouls/claude-bughunter@hunt-session` (886, offensive).

**Corrections:**

- The original log rejected the Developer Kit NestJS skill because its repository was under 500 stars. That is a historical screen only. The current policy does not use a star count as a gate. The dated assessment below replaces it.
- The original log did not mention `typescript-security-review` from the same repository, or `mrgoonie/claudekit-skills@backend-development`.

### Query: jwt session revocation

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:02Z, exit status 0. 25 results.

```text
$ npx -y skills@1.12.1 find jwt session revocation
  1  elementalsouls/claude-bughunter@hunt-session 886 installs  https://skills.sh/elementalsouls/claude-bughunter/hunt-session
  2  mrt0x/bug-bounty-agent-skills@hunt-session 44 installs  https://skills.sh/mrt0x/bug-bounty-agent-skills/hunt-session
  3  aloc999/exploitninja@hunt-session 8 installs  https://skills.sh/aloc999/exploitninja/hunt-session
  4  thevishalkumar369/collet-skills@jwt-session-auditor 1 install  https://skills.sh/thevishalkumar369/collet-skills/jwt-session-auditor
  5  vesviet/agent-skills@implement-auth 7 installs  https://skills.sh/vesviet/agent-skills/implement-auth
  6  scaledockhq/scaledock-skills@shared-signals 7 installs  https://skills.sh/scaledockhq/scaledock-skills/shared-signals
  7  rennixx/missing-piece@missing-piece-auth 5 installs  https://skills.sh/rennixx/missing-piece/missing-piece-auth
  8  entrovyx/hermes-agent-offsec@hunt-session 3 installs  https://skills.sh/entrovyx/hermes-agent-offsec/hunt-session
  9  wh4l3x/claude-code-pentest-arsenal@hunt-session 2 installs  https://skills.sh/wh4l3x/claude-code-pentest-arsenal/hunt-session
 10  ikziriv/rustq-skills@rust-auth 2 installs  https://skills.sh/ikziriv/rustq-skills/rust-auth
 11  zyrexnn/cybermes@hunt-session 1 install  https://skills.sh/zyrexnn/cybermes/hunt-session
 12  skobyn/talon@hunt-session 1 install  https://skills.sh/skobyn/talon/hunt-session
 13  ionix2727/claude-bughunter@hunt-session 1 install  https://skills.sh/ionix2727/claude-bughunter/hunt-session
 14  gsfsss/claude-bughunter@hunt-session 1 install  https://skills.sh/gsfsss/claude-bughunter/hunt-session
 15  buanakeling12/bug-bounty-agent-skills@hunt-session 1 install  https://skills.sh/buanakeling12/bug-bounty-agent-skills/hunt-session
 16  ajtazer/heckit@hunt-session 1 install  https://skills.sh/ajtazer/heckit/hunt-session
 17  0xvandex/x-or-agent@hunt-session 1 install  https://skills.sh/0xvandex/x-or-agent/hunt-session
 18  thomaslimited/chrome-extension-skills@chrome-extension-auth 1 install  https://skills.sh/thomaslimited/chrome-extension-skills/chrome-extension-auth
 19  tamasbege/staff-engineer-skills@auth-flow-architect 1 install  https://skills.sh/tamasbege/staff-engineer-skills/auth-flow-architect
 20  caglarbaranbora/apple-agent-kit@authenticationservices 1 install  https://skills.sh/caglarbaranbora/apple-agent-kit/authenticationservices
 21  0xbb2b/bb-spec@auth-constraints 1 install  https://skills.sh/0xbb2b/bb-spec/auth-constraints
 22  suchetkumbar/essential-dev-skills@oauth-passkeys-and-session 1 install  https://skills.sh/suchetkumbar/essential-dev-skills/oauth-passkeys-and-session
 23  vanara-agents/skills@secure-auth 1 install  https://skills.sh/vanara-agents/skills/secure-auth
 24  ardurai/god-skill-suite@god-auth-protocols 1 install  https://skills.sh/ardurai/god-skill-suite/god-auth-protocols
 25  uphiago/recon-skills@hunt-session 73 installs  https://skills.sh/uphiago/recon-skills/hunt-session
```

| Result | Candidate  | Disposition     | Reason                               |
| ------ | ---------- | --------------- | ------------------------------------ |
| 1–25   | 25 results | below threshold | Displayed install count is under 1K. |

### Query: nestjs authentication

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:03Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find nestjs authentication
  1  diegosouzapw/awesome-omni-skill@nestjs-authentication 6 installs  https://skills.sh/diegosouzapw/awesome-omni-skill/nestjs-authentication
  2  smithery.ai@nestjs-authentication 1 install  https://skills.sh/smithery.ai/nestjs-authentication
  3  allenlin90/eridu-services@authentication-authorization-nestjs 1 install  https://skills.sh/allenlin90/eridu-services/authentication-authorization-nestjs
  4  jeffallan/claude-skills@nestjs-expert 6.7K installs  https://skills.sh/jeffallan/claude-skills/nestjs-expert
  5  giuseppe-trisciuoglio/developer-kit@nestjs 4.7K installs  https://skills.sh/giuseppe-trisciuoglio/developer-kit/nestjs
  6  sickn33/agentic-awesome-skills@nestjs-expert 2.7K installs  https://skills.sh/sickn33/agentic-awesome-skills/nestjs-expert
  7  giuseppe-trisciuoglio/developer-kit@typescript-security-review 4.5K installs  https://skills.sh/giuseppe-trisciuoglio/developer-kit/typescript-security-review
  8  mrgoonie/claudekit-skills@backend-development 2.5K installs  https://skills.sh/mrgoonie/claudekit-skills/backend-development
  9  davila7/claude-code-templates@nestjs-expert 674 installs  https://skills.sh/davila7/claude-code-templates/nestjs-expert
 10  amirtaherkhani/nestjs-skills@nestjs-features-performance 671 installs  https://skills.sh/amirtaherkhani/nestjs-skills/nestjs-features-performance
 11  nestjs/agent-skills@nestjs-auth 554 installs  https://skills.sh/nestjs/agent-skills/nestjs-auth
 12  ejirocodes/agent-skills@nestjs-best-practices 480 installs  https://skills.sh/ejirocodes/agent-skills/nestjs-best-practices
 13  xirothedev/agent-skills@nestjs-best-practices 307 installs  https://skills.sh/xirothedev/agent-skills/nestjs-best-practices
 14  siviter-xyz/dot-agent@backend-engineer 373 installs  https://skills.sh/siviter-xyz/dot-agent/backend-engineer
 15  shipshitdev/skills@security-expert 172 installs  https://skills.sh/shipshitdev/skills/security-expert
 16  alexander-danilenko/cortex-claude-code-plugins@nestjs 82 installs  https://skills.sh/alexander-danilenko/cortex-claude-code-plugins/nestjs
 17  furqanistic/aura-skills@audit-backend-security 88 installs  https://skills.sh/furqanistic/aura-skills/audit-backend-security
 18  samhvw8/dot-claude@backend-development 82 installs  https://skills.sh/samhvw8/dot-claude/backend-development
 19  duck4nh/antigravity-kit@nestjs-expert 32 installs  https://skills.sh/duck4nh/antigravity-kit/nestjs-expert
 20  hoangnguyen0403/agent-skills-standard@nestjs-security 30 installs  https://skills.sh/hoangnguyen0403/agent-skills-standard/nestjs-security
 21  cin12211/orca-q@nestjs-expert 26 installs  https://skills.sh/cin12211/orca-q/nestjs-expert
 22  samhvw8/dotfiles@backend-development 46 installs  https://skills.sh/samhvw8/dotfiles/backend-development
 23  ahmustufa/nestjs-best-practices-skill@nestjs-best-practices 20 installs  https://skills.sh/ahmustufa/nestjs-best-practices-skill/nestjs-best-practices
 24  smithery.ai@nestjs-expert 19 installs  https://skills.sh/smithery.ai/nestjs-expert
 25  vuralserhat86/antigravity-agentic-skills@nestjs_specialist 15 installs  https://skills.sh/vuralserhat86/antigravity-agentic-skills/nestjs-specialist
 26  jacarrara/skills@nestjs-openapi-docs 13 installs  https://skills.sh/jacarrara/skills/nestjs-openapi-docs
 27  tea-x-random/unity-game-skills@unity-ios-secure-backend 23 installs  https://skills.sh/tea-x-random/unity-game-skills/unity-ios-secure-backend
 28  emersonbraun/skills@senior-backend 23 installs  https://skills.sh/emersonbraun/skills/senior-backend
 29  binjuhor/shadcn-lar@backend-development 21 installs  https://skills.sh/binjuhor/shadcn-lar/backend-development
 30  binhmuc/autobot-review@backend-development 21 installs  https://skills.sh/binhmuc/autobot-review/backend-development
 31  ahtishamshahzad/backend-security-audit-skill@backend-security-audit 20 installs  https://skills.sh/ahtishamshahzad/backend-security-audit-skill/backend-security-audit
 32  odjaramillo/custom-rules@nestjs-expert 9 installs  https://skills.sh/odjaramillo/custom-rules/nestjs-expert
 33  polip/opencode-skills@nestjs-expert 9 installs  https://skills.sh/polip/opencode-skills/nestjs-expert
 34  mohammedashraf140122/gemini-antigravity-skills@nestjs-expert 9 installs  https://skills.sh/mohammedashraf140122/gemini-antigravity-skills/nestjs-expert
 35  hosseinmirzapur/opencode-skills@nestjs-expert 8 installs  https://skills.sh/hosseinmirzapur/opencode-skills/nestjs-expert
 36  the1studio/theone-training-skills@backend-development 15 installs  https://skills.sh/the1studio/theone-training-skills/backend-development
 37  neg0diay/opencode-skills@nestjs-expert 7 installs  https://skills.sh/neg0diay/opencode-skills/nestjs-expert
 38  xfstudio/skills@nestjs-expert 6 installs  https://skills.sh/xfstudio/skills/nestjs-expert
 39  aver005/agent-skills@nestjs-expert 6 installs  https://skills.sh/aver005/agent-skills/nestjs-expert
 40  sebas-aikon-intelligence/antigravity-awesome-skills@nestjs-expert 6 installs  https://skills.sh/sebas-aikon-intelligence/antigravity-awesome-skills/nestjs-expert
 41  nilecui/skillsbase@backend-development 11 installs  https://skills.sh/nilecui/skillsbase/backend-development
 42  veracity/veracity-agent-skills@veracity-auth-node 10 installs  https://skills.sh/veracity/veracity-agent-skills/veracity-auth-node
 43  wollfoo/setup-factory@backend-development 10 installs  https://skills.sh/wollfoo/setup-factory/backend-development
 44  hainamchung/agent-assistant@nestjs-expert 5 installs  https://skills.sh/hainamchung/agent-assistant/nestjs-expert
 45  carlosrbta/nestjs-starter-tenant@nestjs-starter-tenant 5 installs  https://skills.sh/carlosrbta/nestjs-starter-tenant/nestjs-starter-tenant
 46  neonetz/opencode-skills@nestjs-expert 5 installs  https://skills.sh/neonetz/opencode-skills/nestjs-expert
 47  diya73/nestjs-skills@nestjs-auth 5 installs  https://skills.sh/diya73/nestjs-skills/nestjs-auth
 48  skills.volces.com@senior-backend 9 installs  https://skills.sh/skills.volces.com/eb-senior-backend
 49  vodailocz/kilo-kit-mcp@backend-development 9 installs  https://skills.sh/vodailocz/kilo-kit-mcp/backend-development
 50  zircote-plugins/agents@backend-development 8 installs  https://skills.sh/zircote-plugins/agents/backend-development
 51  mamba-mental/agent-skill-manager@backend-development 8 installs  https://skills.sh/mamba-mental/agent-skill-manager/backend-development
 52  ramziddin/ccplugins@authentication 4 installs  https://skills.sh/ramziddin/ccplugins/authentication
 53  automindtechnologie-jpg/ultimate-skill.md@nestjs-expert 4 installs  https://skills.sh/automindtechnologie-jpg/ultimate-skill.md/nestjs-expert
 54  sjinks/ai-skills@nestjs-code-review 4 installs  https://skills.sh/sjinks/ai-skills/nestjs-code-review
 55  sellernote/sellernote-vibecode-plugin@nestjs-api-dev 4 installs  https://skills.sh/sellernote/sellernote-vibecode-plugin/nestjs-api-dev
 56  lee-huydev/awesome-skills@nestjs-expert 3 installs  https://skills.sh/lee-huydev/awesome-skills/nestjs-expert
 57  foraefactory/antigravity-skills@nestjs-expert 3 installs  https://skills.sh/foraefactory/antigravity-skills/nestjs-expert
 58  cleodin/antigravity-awesome-skills@nestjs-expert 3 installs  https://skills.sh/cleodin/antigravity-awesome-skills/nestjs-expert
 59  claudiodearaujo/therapist-platform@nestjs-expert 3 installs  https://skills.sh/claudiodearaujo/therapist-platform/nestjs-expert
 60  modelscope.cn@nestjs-expert 3 installs  https://skills.sh/modelscope.cn/nestjs-expert-axelmrak-ai
 61  sadamkhan7679/agent-ops@nestjs-auth-rbac 3 installs  https://skills.sh/sadamkhan7679/agent-ops/nestjs-auth-rbac
 62  ansaal/agent-nestjs-skills@nestjs-best-practices 3 installs  https://skills.sh/ansaal/agent-nestjs-skills/nestjs-best-practices
 63  alpha018/alpha-skills@nestjs-iam-patterns 3 installs  https://skills.sh/alpha018/alpha-skills/nestjs-iam-patterns
 64  ramziddin/ccplugins@nestjs 3 installs  https://skills.sh/ramziddin/ccplugins/nestjs
 65  cindovahq/security-skills@nestjs-security 3 installs  https://skills.sh/cindovahq/security-skills/nestjs-security
 66  yogndrr/engineering-standards@nestjs-security-and-authorization 3 installs  https://skills.sh/yogndrr/engineering-standards/nestjs-security-and-authorization
 67  gamaroff/agent-skills@nestjs-patterns 3 installs  https://skills.sh/gamaroff/agent-skills/nestjs-patterns
 68  ma1orek/replay@nestjs 2 installs  https://skills.sh/ma1orek/replay/nestjs
 69  yunaamelia/mcp-agent-memory-pro@nestjs-expert 2 installs  https://skills.sh/yunaamelia/mcp-agent-memory-pro/nestjs-expert
 70  violabg/dev-recruit@nestjs-expert 2 installs  https://skills.sh/violabg/dev-recruit/nestjs-expert
 71  schoi80/antigravity-awesome-skills@nestjs-expert 2 installs  https://skills.sh/schoi80/antigravity-awesome-skills/nestjs-expert
 72  rudmer-io/antigravity-awesome-skills@nestjs-expert 2 installs  https://skills.sh/rudmer-io/antigravity-awesome-skills/nestjs-expert
 73  pauloviccs/viccs_antigravity_skillscreator@nestjs-expert 2 installs  https://skills.sh/pauloviccs/viccs_antigravity_skillscreator/nestjs-expert
 74  chrissargent48/antigravity-awesome-skills@nestjs-expert 2 installs  https://skills.sh/chrissargent48/antigravity-awesome-skills/nestjs-expert
 75  anorbert-cmyk/agentic-kit@nestjs-expert 2 installs  https://skills.sh/anorbert-cmyk/agentic-kit/nestjs-expert
 76  kianibound/nestjs-playbook-skill@nestjs-playbook 2 installs  https://skills.sh/kianibound/nestjs-playbook-skill/nestjs-playbook
 77  sodiqabdulwaris/waris-skill-library@nestjs-expert 2 installs  https://skills.sh/sodiqabdulwaris/waris-skill-library/nestjs-expert
 78  krypton-kr36/claude-code-skills@nestjs-expert 2 installs  https://skills.sh/krypton-kr36/claude-code-skills/nestjs-expert
 79  ervet/opencode-skills@nestjs-expert 2 installs  https://skills.sh/ervet/opencode-skills/nestjs-expert
 80  alismx/claude-skills@nestjs-expert 2 installs  https://skills.sh/alismx/claude-skills/nestjs-expert
 81  grzywn/skills@nestjs-auth-deny-by-default 1 install  https://skills.sh/grzywn/skills/nestjs-auth-deny-by-default
 82  nestjs/typescript-starter@nestjs-auth 1 install  https://skills.sh/nestjs/typescript-starter/nestjs-auth
 83  opzero1/op1@nestjs-master 1 install  https://skills.sh/opzero1/op1/nestjs-master
 84  namds29/nestjs-skills-for-antigravity@nestjs-security 1 install  https://skills.sh/namds29/nestjs-skills-for-antigravity/nestjs-security
 85  nityes/backend-engineering-skills@nestjs-production 1 install  https://skills.sh/nityes/backend-engineering-skills/nestjs-production
 86  smithery.ai@nestjs_specialist 1 install  https://skills.sh/smithery.ai/nestjs-specialist
 87  vudovn/ag-kit@nestjs-expert 1 install  https://skills.sh/vudovn/ag-kit/nestjs-expert
 88  new-career-begin/queryweaver@nestjs-expert 1 install  https://skills.sh/new-career-begin/queryweaver/nestjs-expert
 89  luongnv89/awesome-skills@nestjs-expert 1 install  https://skills.sh/luongnv89/awesome-skills/nestjs-expert
 90  juchanhwang/missionary@nestjs-expert 1 install  https://skills.sh/juchanhwang/missionary/nestjs-expert
 91  igunublue/awesome-ai-skills@nestjs-expert 1 install  https://skills.sh/igunublue/awesome-ai-skills/nestjs-expert
 92  grupous/projeto-convex@nestjs-expert 1 install  https://skills.sh/grupous/projeto-convex/nestjs-expert
 93  grupous/gpus@nestjs-expert 1 install  https://skills.sh/grupous/gpus/nestjs-expert
 94  googyosoo/antigravity-skills@nestjs-expert 1 install  https://skills.sh/googyosoo/antigravity-skills/nestjs-expert
 95  congdon1207/agents.md@nestjs-expert 1 install  https://skills.sh/congdon1207/agents.md/nestjs-expert
 96  bhaumikgohel/antigravity-skills@nestjs-expert 1 install  https://skills.sh/bhaumikgohel/antigravity-skills/nestjs-expert
 97  andrewhaward2310/.agents@nestjs-expert 1 install  https://skills.sh/andrewhaward2310/.agents/nestjs-expert
 98  smithery.ai@NestJS Security 1 install  https://skills.sh/smithery.ai/nestjs-security
 99  filippodesilva/skills@nestjs-security 1 install  https://skills.sh/filippodesilva/skills/nestjs-security
100  walthergl66/mis-skills@nestjs-features-performance 1 install  https://skills.sh/walthergl66/mis-skills/nestjs-features-performance
```

| Result     | Candidate                                                        | Disposition        | Reason                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4          | `jeffallan/claude-skills@nestjs-expert`                          | selected           | Chosen in the original search and already installed when this re-run was made. Vetting, installation and Owner approval are recorded in the [registry entry](skill-registry.md#nestjs-expert). |
| 5          | `giuseppe-trisciuoglio/developer-kit@nestjs`                     | scope mismatch     | Assessed 2026-12-22: NestJS patterns built around Drizzle ORM. `apps/api` uses `pg` directly and has no Drizzle dependency.                                                                    |
| 6          | `sickn33/agentic-awesome-skills@nestjs-expert`                   | scope mismatch     | Its own “When to Use” is limited to debugging dependency injection, module boundaries, controllers and provider tests, not session revocation.                                                 |
| 7          | `giuseppe-trisciuoglio/developer-kit@typescript-security-review` | pending review     | TypeScript security review that covers JWT and NestJS (MIT). Relevant to reviewing #79, but its reputation and shipped files are not vetted.                                                   |
| 8          | `mrgoonie/claudekit-skills@backend-development`                  | license unverified | The SKILL.md says MIT, but neither the repository root nor the skill's folder has a license file. It is a general backend guide.                                                               |
| 1–3, 9–100 | 95 results                                                       | below threshold    | Displayed install count is under 1K.                                                                                                                                                           |

## US-206: shot and scene boundaries

**Original decision (2026-12-22):** None installed. Candidates logged: `hotfixgrafana55/tailwind-v4-tokens-kit@video-scene-detection` (3.4K), `schultz24/react-compiler-kit@ffmpeg-video-concat` (10K), `pebblelantern49/…-ffmpeg-video-concat-kit` (4.8K), `betty4631/ai-agents-mcp-kit` (4.3K), `oscarjennings32/…-sqlite-kit` (4.2K), `angeljohnston11743/…-code-review-kit@video-ffmpeg-transcoding` (4.2K), `fabriqaai/ffmpeg-analyse-video-skill` (2.5K), `sundial-org/awesome-openclaw-skills@ffmpeg-video-editor` (1.9K).

**Corrections:**

- The original log omitted `kajisho5/ffmpeg-skill` (MIT). Its [`scripts/scenes.py`](https://github.com/kajisho5/ffmpeg-skill/blob/6e452fe4f3f1d15787a02c061e4a7736bf1fa2b6/scripts/scenes.py) finds scene cuts with FFmpeg's `scdet` filter, so it is technically relevant.
- It is not selected because the roadmap prescribes a different detector: [US-206-T1](../../roadmap/phases/phase-2-perception-editing-core.md) requires an `ISceneDetector` with a PySceneDetect adapter (content and adaptive detectors), configurable per analysis request. No reachable SKILL.md read for this appendix mentions PySceneDetect.
- Several other video skills include a short FFmpeg scene-filter command. The tables below name them where they appear.

### Query: scene detection

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:10Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find scene detection
  1  betty4631/ai-agents-mcp-kit@video-scene-detection 13K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/video-scene-detection
  2  hotfixgrafana55/tailwind-v4-tokens-kit@video-scene-detection 13K installs  https://skills.sh/hotfixgrafana55/tailwind-v4-tokens-kit/video-scene-detection
  3  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@video-scene-detection 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/video-scene-detection
  4  vasquez763/cloudflare-durable-objects-cloudflare-queues-consumer-kit@video-scene-detection 4.2K installs  https://skills.sh/vasquez763/cloudflare-durable-objects-cloudflare-queues-consumer-kit/video-scene-detection
  5  nvidia/skills@tao-train-ocdnet 1.6K installs  https://skills.sh/nvidia/skills/tao-train-ocdnet
  6  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@stripe-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/stripe-optimization
  7  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@golang-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/golang-optimization
  8  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@rust-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/rust-optimization
  9  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@auth-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/auth-optimization
 10  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@nodejs-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/nodejs-optimization
 11  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@youtube-shorts-crop 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/youtube-shorts-crop
 12  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@typescript-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/typescript-optimization
 13  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@trpc-optimization 4.7K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/trpc-optimization
 14  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@python-optimization 3.3K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/python-optimization
 15  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@tailwind-optimization 3.3K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/tailwind-optimization
 16  rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@react-optimization 3.3K installs  https://skills.sh/rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit/react-optimization
 17  mugnimaestra/video-frames-skill@video-frames 276 installs  https://skills.sh/mugnimaestra/video-frames-skill/video-frames
 18  appariciojunior/video-editor-skills@vlog-pacing 208 installs  https://skills.sh/appariciojunior/video-editor-skills/vlog-pacing
 19  bmad-labs/skills@ai-multimodal 176 installs  https://skills.sh/bmad-labs/skills/ai-multimodal
 20  posthog/posthog@building-product-empty-states 29 installs  https://skills.sh/posthog/posthog/building-product-empty-states
 21  dcl-regenesislabs/opendcl@scene-runtime 38 installs  https://skills.sh/dcl-regenesislabs/opendcl/scene-runtime
 22  samhvw8/dot-claude@ai-multimodal 69 installs  https://skills.sh/samhvw8/dot-claude/ai-multimodal
 23  danielmiessler/lifeos@Interceptor 65 installs  https://skills.sh/danielmiessler/lifeos/interceptor
 24  alphaonedev/openclaw-graph@video-frames 64 installs  https://skills.sh/alphaonedev/openclaw-graph/video-frames
 25  visualxintelligence/motion-tools-and-skills@blender-video-editing 51 installs  https://skills.sh/visualxintelligence/motion-tools-and-skills/blender-video-editing
 26  openakita/openakita@openakita/skills@baidu-paddleocr-text 50 installs  https://skills.sh/openakita/openakita/openakitaskillsbaidu-paddleocr-text
 27  jackspace/claudeskillz@ai-multimodal 47 installs  https://skills.sh/jackspace/claudeskillz/ai-multimodal
 28  timelapsetech/mediaskills@shots 41 installs  https://skills.sh/timelapsetech/mediaskills/shots
 29  promptingcompany/nv-skills@tao-train-ocdnet 40 installs  https://skills.sh/promptingcompany/nv-skills/tao-train-ocdnet
 30  wu-yc/labclaw@gaussian_splatting_scene_description 38 installs  https://skills.sh/wu-yc/labclaw/gaussian-splatting-scene-description
 31  alca259/monogame-skills@monogame-3d 31 installs  https://skills.sh/alca259/monogame-skills/monogame-3d
 32  davepoon/buildwithclaude@ecommerce-material-studio 27 installs  https://skills.sh/davepoon/buildwithclaude/ecommerce-material-studio
 33  chenxplorer/youtube-video-analyzer-skill@youtube-video-analyzer 25 installs  https://skills.sh/chenxplorer/youtube-video-analyzer-skill/youtube-video-analyzer
 34  rafaatxyz/video-processing-skill@video-processing 23 installs  https://skills.sh/rafaatxyz/video-processing-skill/video-processing
 35  binhmuc/autobot-review@ai-multimodal 23 installs  https://skills.sh/binhmuc/autobot-review/ai-multimodal
 36  gooseworks-ai/goose-skills@beat-sync-reel 21 installs  https://skills.sh/gooseworks-ai/goose-skills/beat-sync-reel
 37  posthog/posthog-foss@building-product-empty-states 1 install  https://skills.sh/posthog/posthog-foss/building-product-empty-states
 38  binjuhor/shadcn-lar@ai-multimodal 19 installs  https://skills.sh/binjuhor/shadcn-lar/ai-multimodal
 39  damionrashford/media-os@workflow-analysis-quality 19 installs  https://skills.sh/damionrashford/media-os/workflow-analysis-quality
 40  talissonvitorino/kmp-ios-skills@mobile-session-security 19 installs  https://skills.sh/talissonvitorino/kmp-ios-skills/mobile-session-security
 41  argus-metis/hermes-video-editing@video-editing 16 installs  https://skills.sh/argus-metis/hermes-video-editing/video-editing
 42  the1studio/theone-training-skills@ai-multimodal 16 installs  https://skills.sh/the1studio/theone-training-skills/ai-multimodal
 43  avnehsbhatia/ultraui@three-audio-visualizer-3d 16 installs  https://skills.sh/avnehsbhatia/ultraui/three-audio-visualizer-3d
 44  oaustegard/claude-skills@parsing-video 14 installs  https://skills.sh/oaustegard/claude-skills/parsing-video
 45  rolandsmeenk/lensstudioagents@lens-studio-world-query 14 installs  https://skills.sh/rolandsmeenk/lensstudioagents/lens-studio-world-query
 46  avnehsbhatia/ultraui@three-mobile-fallback-strategy 12 installs  https://skills.sh/avnehsbhatia/ultraui/three-mobile-fallback-strategy
 47  vladzima/video-debug@video-debug 10 installs  https://skills.sh/vladzima/video-debug/video-debug
 48  microck/ordinary-claude-skills@ai-multimodal 10 installs  https://skills.sh/microck/ordinary-claude-skills/ai-multimodal
 49  docsor1212/aesthete-agent@aesthete-agent 9 installs  https://skills.sh/docsor1212/aesthete-agent/aesthete-agent
 50  vodailocz/kilo-kit-mcp@ai-multimodal 8 installs  https://skills.sh/vodailocz/kilo-kit-mcp/ai-multimodal
 51  nicolasgfx/photon_path_tracer@scene-analysis 2 installs  https://skills.sh/nicolasgfx/photon_path_tracer/scene-analysis
 52  akrindev/trimer-clip@scene-detector 2 installs  https://skills.sh/akrindev/trimer-clip/scene-detector
 53  mamba-mental/agent-skill-manager@ai-multimodal 7 installs  https://skills.sh/mamba-mental/agent-skill-manager/ai-multimodal
 54  aia-11-hn-mib/mib-mockinterviewaibot@ai-multimodal 7 installs  https://skills.sh/aia-11-hn-mib/mib-mockinterviewaibot/ai-multimodal
 55  duonglx/chanmayfoods@ai-multimodal 7 installs  https://skills.sh/duonglx/chanmayfoods/ai-multimodal
 56  jiawood2006/hermes-skills@ecommerce-material-studio 7 installs  https://skills.sh/jiawood2006/hermes-skills/ecommerce-material-studio
 57  jdrodriguez/legal-toolkit@analyze-video 6 installs  https://skills.sh/jdrodriguez/legal-toolkit/analyze-video
 58  vibery-studio/templates@ai-multimodal 6 installs  https://skills.sh/vibery-studio/templates/ai-multimodal
 59  ggprompts/my-plugins@ai-multimodal 6 installs  https://skills.sh/ggprompts/my-plugins/ai-multimodal
 60  smithery.ai@ai-multimodal 6 installs  https://skills.sh/smithery.ai/ai-multimodal
 61  nvidia-tao/tao-skill-bank@tao-train-ocdnet 5 installs  https://skills.sh/nvidia-tao/tao-skill-bank/tao-train-ocdnet
 62  rwijngaarden/blender_skills@blender-video-editing 5 installs  https://skills.sh/rwijngaarden/blender_skills/blender-video-editing
 63  samhvw8/dotfiles@ai-multimodal 4 installs  https://skills.sh/samhvw8/dotfiles/ai-multimodal
 64  gsfsss/blender-skills@blender-video-editing 4 installs  https://skills.sh/gsfsss/blender-skills/blender-video-editing
 65  tianchengli135/godot3d-harness@godot-signals 4 installs  https://skills.sh/tianchengli135/godot3d-harness/godot-signals
 66  incrhst/video-skills@frame-and-explain 4 installs  https://skills.sh/incrhst/video-skills/frame-and-explain
 67  zircote/.claude@ai-multimodal 3 installs  https://skills.sh/zircote/.claude/ai-multimodal
 68  congdon1207/agents.md@ai-multimodal 3 installs  https://skills.sh/congdon1207/agents.md/ai-multimodal
 69  ildrm/ffmpeg-skill@ffmpeg-skill 3 installs  https://skills.sh/ildrm/ffmpeg-skill/ffmpeg-skill
 70  sales-skills/sales@sales-youscan 3 installs  https://skills.sh/sales-skills/sales/sales-youscan
 71  benchflow-ai/skillsbench@gemini-video-understanding 3 installs  https://skills.sh/benchflow-ai/skillsbench/gemini-video-understanding
 72  patch-gg/cloud-blender-skills@blender-video-editing 3 installs  https://skills.sh/patch-gg/cloud-blender-skills/blender-video-editing
 73  mirzaaghazadeh/unity-meta-quest-skills@hz-unity-meta-mixed-reality-utility-kit 3 installs  https://skills.sh/mirzaaghazadeh/unity-meta-quest-skills/hz-unity-meta-mixed-reality-utility-kit
 74  skills.volces.com@video-ad-analyzer 3 installs  https://skills.sh/skills.volces.com/video-ad-analyzer
 75  ipfred/aiwen-cli@aw-cli-query 3 installs  https://skills.sh/ipfred/aiwen-cli/aw-cli-query
 76  wenext-limited/playbook-cocos@cocos-code-review 3 installs  https://skills.sh/wenext-limited/playbook-cocos/cocos-code-review
 77  framerslab/agentos-skills@video-generation 2 installs  https://skills.sh/framerslab/agentos-skills/video-generation
 78  qianleigood/crawclaw@transnetv2-scene-detect 2 installs  https://skills.sh/qianleigood/crawclaw/transnetv2-scene-detect
 79  jperrello/c0balt_cut@visual-cadence 2 installs  https://skills.sh/jperrello/c0balt_cut/visual-cadence
 80  anton-abyzov/vskill@hyperframes-best-practices 2 installs  https://skills.sh/anton-abyzov/vskill/hyperframes-best-practices
 81  rafaelcalleja/claude-market-place@ai-multimodal 2 installs  https://skills.sh/rafaelcalleja/claude-market-place/ai-multimodal
 82  khang61/data-crawler-bot@ai-multimodal 2 installs  https://skills.sh/khang61/data-crawler-bot/ai-multimodal
 83  huytran1120/vie-agentic-skills@blender-video-editing 2 installs  https://skills.sh/huytran1120/vie-agentic-skills/blender-video-editing
 84  gamerytzombie306-alt/devcore@blender-video-editing 2 installs  https://skills.sh/gamerytzombie306-alt/devcore/blender-video-editing
 85  erlendtregde/snufkin-game@godot-gdscript 2 installs  https://skills.sh/erlendtregde/snufkin-game/godot-gdscript
 86  gang-of-beads/video-understanding-skill@video-understanding 2 installs  https://skills.sh/gang-of-beads/video-understanding-skill/video-understanding
 87  simbastack-hq/framedex@framedex 2 installs  https://skills.sh/simbastack-hq/framedex/framedex
 88  binyamineden/letmewatch@letmewatch 1 install  https://skills.sh/binyamineden/letmewatch/letmewatch
 89  editframe.com@editframe-pipelines 1 install  https://skills.sh/editframe.com/editframe-pipelines
 90  unemployedzoxy/expert-skills@video-analysis 1 install  https://skills.sh/unemployedzoxy/expert-skills/video-analysis
 91  smitmartijn/claude-skills@thumbnail-video 1 install  https://skills.sh/smitmartijn/claude-skills/thumbnail-video
 92  runeweaverstudios/auto-clipper@auto-clipper 1 install  https://skills.sh/runeweaverstudios/auto-clipper/auto-clipper
 93  everyai-com/video-studio@video-edit 1 install  https://skills.sh/everyai-com/video-studio/video-edit
 94  zircote-plugins/agents@ai-multimodal 1 install  https://skills.sh/zircote-plugins/agents/ai-multimodal
 95  wollfoo/setup-opencode@ai-multimodal 1 install  https://skills.sh/wollfoo/setup-opencode/ai-multimodal
 96  wollfoo/codex-cli@ai-multimodal 1 install  https://skills.sh/wollfoo/codex-cli/ai-multimodal
 97  truongtv22/theone-training-skills@ai-multimodal 1 install  https://skills.sh/truongtv22/theone-training-skills/ai-multimodal
 98  tntdev21/3d@ai-multimodal 1 install  https://skills.sh/tntdev21/3d/ai-multimodal
 99  thucpru/fontkit@ai-multimodal 1 install  https://skills.sh/thucpru/fontkit/ai-multimodal
100  malibujack/claudekit-skills@ai-multimodal 1 install  https://skills.sh/malibujack/claudekit-skills/ai-multimodal
```

| Result | Candidate                                                                                    | Disposition        | Reason                                                                              |
| ------ | -------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------- |
| 1      | `betty4631/ai-agents-mcp-kit@video-scene-detection`                                          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 2      | `hotfixgrafana55/tailwind-v4-tokens-kit@video-scene-detection`                               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 3      | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@video-scene-detection`           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 4      | `vasquez763/cloudflare-durable-objects-cloudflare-queues-consumer-kit@video-scene-detection` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 5      | `nvidia/skills@tao-train-ocdnet`                                                             | scope mismatch     | Trains OCDNet, a scene text detector. It finds text in images, not shot boundaries. |
| 6      | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@stripe-optimization`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 7      | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@golang-optimization`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 8      | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@rust-optimization`               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 9      | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@auth-optimization`               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 10     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@nodejs-optimization`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 11     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@youtube-shorts-crop`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 12     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@typescript-optimization`         | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 13     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@trpc-optimization`               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 14     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@python-optimization`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 15     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@tailwind-optimization`           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 16     | `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit@react-optimization`              | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                              |
| 17–100 | 84 results                                                                                   | below threshold    | Displayed install count is under 1K.                                                |

### Query: ffmpeg video

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:54Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find ffmpeg video
  1  schultz24/react-compiler-kit@ffmpeg-video-concat 10K installs  https://skills.sh/schultz24/react-compiler-kit/ffmpeg-video-concat
  2  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ffmpeg-video-concat 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/ffmpeg-video-concat
  3  betty4631/ai-agents-mcp-kit@ffmpeg-video-concat 4.3K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/ffmpeg-video-concat
  4  oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-video-concat 4.2K installs  https://skills.sh/oscarjennings32/nuget-cloudflare-d1-sqlite-kit/ffmpeg-video-concat
  5  angeljohnston11743/nextjs-code-review-shadcn-code-review-kit@video-ffmpeg-transcoding 4.2K installs  https://skills.sh/angeljohnston11743/nextjs-code-review-shadcn-code-review-kit/video-ffmpeg-transcoding
  6  sundial-org/awesome-openclaw-skills@ffmpeg-video-editor 1.9K installs  https://skills.sh/sundial-org/awesome-openclaw-skills/ffmpeg-video-editor
  7  fabriqaai/ffmpeg-analyse-video-skill@ffmpeg-analyse-video 2.5K installs  https://skills.sh/fabriqaai/ffmpeg-analyse-video-skill/ffmpeg-analyse-video
  8  bryanwhl/ffmpeg-video-editor@ffmpeg-video-editor 976 installs  https://skills.sh/bryanwhl/ffmpeg-video-editor/ffmpeg-video-editor
  9  chunpu/agent-skills@ffmpeg-video-processing 189 installs  https://skills.sh/chunpu/agent-skills/ffmpeg-video-processing
 10  josiahsiegel/claude-plugin-marketplace@ffmpeg-video-analysis 168 installs  https://skills.sh/josiahsiegel/claude-plugin-marketplace/ffmpeg-video-analysis
 11  heygen-com/hyperframes@hyperframes 2M installs  https://skills.sh/heygen-com/hyperframes/hyperframes
 12  heygen-com/hyperframes@media-use 1.9M installs  https://skills.sh/heygen-com/hyperframes/media-use
 13  affaan-m/ecc@video-editing 24.3K installs  https://skills.sh/affaan-m/ecc/video-editing
 14  digitalsamba/agent-video-toolkit@ffmpeg 23.4K installs  https://skills.sh/digitalsamba/agent-video-toolkit/ffmpeg
 15  betty4631/ai-agents-mcp-kit@video 13K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/video
 16  google-gemini/gemini-skills@gemini-omni-flash-api 3.9K installs  https://skills.sh/google-gemini/gemini-skills/gemini-omni-flash-api
 17  kajisho5/ffmpeg-skill@ffmpeg-skill 6.6K installs  https://skills.sh/kajisho5/ffmpeg-skill/ffmpeg-skill
 18  rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit@ffmpeg-subtitle-burn 4.8K installs  https://skills.sh/rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit/ffmpeg-subtitle-burn
 19  rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit@ffmpeg-audio-muxing 4.8K installs  https://skills.sh/rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit/ffmpeg-audio-muxing
 20  spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit@ffmpeg-hls-transcode 4.8K installs  https://skills.sh/spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit/ffmpeg-hls-transcode
 21  wander171/video-ios-kit@video 4.7K installs  https://skills.sh/wander171/video-ios-kit/video
 22  betty4631/ai-agents-mcp-kit@ffmpeg-subtitle-burn 4.3K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/ffmpeg-subtitle-burn
 23  betty4631/ai-agents-mcp-kit@ffmpeg-hls-transcode 4.3K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/ffmpeg-hls-transcode
 24  betty4631/ai-agents-mcp-kit@ffmpeg-frame-extract 4.3K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/ffmpeg-frame-extract
 25  betty4631/ai-agents-mcp-kit@ffmpeg-audio-muxing 4.3K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/ffmpeg-audio-muxing
 26  oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-frame-extract 4.2K installs  https://skills.sh/oscarjennings32/nuget-cloudflare-d1-sqlite-kit/ffmpeg-frame-extract
 27  oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-hls-transcode 4.2K installs  https://skills.sh/oscarjennings32/nuget-cloudflare-d1-sqlite-kit/ffmpeg-hls-transcode
 28  oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-audio-muxing 4.2K installs  https://skills.sh/oscarjennings32/nuget-cloudflare-d1-sqlite-kit/ffmpeg-audio-muxing
 29  oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-subtitle-burn 4.2K installs  https://skills.sh/oscarjennings32/nuget-cloudflare-d1-sqlite-kit/ffmpeg-subtitle-burn
 30  flint480/edge-nextjs-on-cloudflare-kit@video 4.2K installs  https://skills.sh/flint480/edge-nextjs-on-cloudflare-kit/video
 31  gardensignal8250/cursor-deployment-shadcn-deployment-kit@video 4K installs  https://skills.sh/gardensignal8250/cursor-deployment-shadcn-deployment-kit/video
 32  spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit@ffmpeg-frame-extract 3.8K installs  https://skills.sh/spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit/ffmpeg-frame-extract
 33  openclaw/openclaw@video-frames 3.6K installs  https://skills.sh/openclaw/openclaw/video-frames
 34  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@codex-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/codex-migration-guide
 35  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@windsurf-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/windsurf-migration-guide
 36  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@cogvideox-inference 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/cogvideox-inference
 37  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@python-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/python-migration-guide
 38  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ai-image-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/ai-image-migration-guide
 39  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@browser-agent-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/browser-agent-migration-guide
 40  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@prisma-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/prisma-migration-guide
 41  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@vercel-ai-migration-guide 4.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/vercel-ai-migration-guide
 42  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ai-agent-migration-guide 3.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/ai-agent-migration-guide
 43  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@fastapi-migration-guide 3.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/fastapi-migration-guide
 44  pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ai-video-migration-guide 3.8K installs  https://skills.sh/pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit/ai-video-migration-guide
 45  melvynx/video-agent-skills@short-editing 4.8K installs  https://skills.sh/melvynx/video-agent-skills/short-editing
 46  lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit@background-removal-rembg 4.7K installs  https://skills.sh/lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit/background-removal-rembg
 47  zc277584121/marketing-skills@raw-video-processing 4K installs  https://skills.sh/zc277584121/marketing-skills/raw-video-processing
 48  melvynx/video-agent-skills@broll 3.9K installs  https://skills.sh/melvynx/video-agent-skills/broll
 49  melvynx/video-agent-skills@studio-setup 3.8K installs  https://skills.sh/melvynx/video-agent-skills/studio-setup
 50  melvynx/video-agent-skills@steal 3.8K installs  https://skills.sh/melvynx/video-agent-skills/steal
 51  lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit@lut-color-grading-ffmpeg 3.7K installs  https://skills.sh/lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit/lut-color-grading-ffmpeg
 52  doorlessai/stickman-video-director@directing-stickman-videos 3.4K installs  https://skills.sh/doorlessai/stickman-video-director/directing-stickman-videos
 53  orville95/cloudflare-ai-workers-cloudflare-vectorize-rag-kit@lut-color-grading-ffmpeg 3.3K installs  https://skills.sh/orville95/cloudflare-ai-workers-cloudflare-vectorize-rag-kit/lut-color-grading-ffmpeg
 54  curiositech/some_claude_skills@video-processing-editing 1.6K installs  https://skills.sh/curiositech/some_claude_skills/video-processing-editing
 55  varnan-tech/opendirectory@openverse-sfx 2.6K installs  https://skills.sh/varnan-tech/opendirectory/openverse-sfx
 56  coreyhaines31/makerskills@watch-video 2K installs  https://skills.sh/coreyhaines31/makerskills/watch-video
 57  ecliptic-ai/skills@beat-sync-video-editing 1.9K installs  https://skills.sh/ecliptic-ai/skills/beat-sync-video-editing
 58  abubakrchan/product-launch-motion@product-launch-motion 1.7K installs  https://skills.sh/abubakrchan/product-launch-motion/product-launch-motion
 59  scenario-labs/skills@scenario-seedance-music-video 1.6K installs  https://skills.sh/scenario-labs/skills/scenario-seedance-music-video
 60  oxbshw/watch-skill@recovering-from-errors 1.3K installs  https://skills.sh/oxbshw/watch-skill/recovering-from-errors
 61  liang121/video-summarizer@video-summarizer 556 installs  https://skills.sh/liang121/video-summarizer/video-summarizer
 62  n0an/ffmpeg-skill@ffmpeg 530 installs  https://skills.sh/n0an/ffmpeg-skill/ffmpeg
 63  mckruz/comfyui-expert@video-assembly 516 installs  https://skills.sh/mckruz/comfyui-expert/video-assembly
 64  calesthio/generative-media-skills@ffmpeg-media-finishing 507 installs  https://skills.sh/calesthio/generative-media-skills/ffmpeg-media-finishing
 65  gitethanwoo/video-editing@video-editing 506 installs  https://skills.sh/gitethanwoo/video-editing/video-editing
 66  makemyclip/editor@editor 1K installs  https://skills.sh/makemyclip/editor/editor
 67  nateherkai/herk-edit-kit@cut-silences 944 installs  https://skills.sh/nateherkai/herk-edit-kit/cut-silences
 68  iamaanahmad/agents-video-editing-skills@ffmpeg-essentials 469 installs  https://skills.sh/iamaanahmad/agents-video-editing-skills/ffmpeg-essentials
 69  nateherkai/herk-edit-kit@cut-mistakes 928 installs  https://skills.sh/nateherkai/herk-edit-kit/cut-mistakes
 70  alirezarezvani/claude-skills@demo-video 825 installs  https://skills.sh/alirezarezvani/claude-skills/demo-video
 71  microsoft/hve-core@video-to-gif 82 installs  https://skills.sh/microsoft/hve-core/video-to-gif
 72  insane0777/awwwards-skills@awwwards-motion-study 788 installs  https://skills.sh/insane0777/awwwards-skills/awwwards-motion-study
 73  guia-matthieu/clawfu-skills@video-processing 386 installs  https://skills.sh/guia-matthieu/clawfu-skills/video-processing
 74  upload-post/upload-post-skill@upload-post 726 installs  https://skills.sh/upload-post/upload-post-skill/upload-post
 75  mindmorass/reflex@ffmpeg-patterns 347 installs  https://skills.sh/mindmorass/reflex/ffmpeg-patterns
 76  zrt-ai-lab/opencode-skills@videocut-clip 322 installs  https://skills.sh/zrt-ai-lab/opencode-skills/videocut-clip
 77  frankxai/awesome-motion-design-agent-skills@generative-media-director 639 installs  https://skills.sh/frankxai/awesome-motion-design-agent-skills/generative-media-director
 78  mugnimaestra/video-frames-skill@video-frames 276 installs  https://skills.sh/mugnimaestra/video-frames-skill/video-frames
 79  iamzhihuix/happy-claude-skills@video-processor 256 installs  https://skills.sh/iamzhihuix/happy-claude-skills/video-processor
 80  ckorhonen/claude-skills@video-editor 241 installs  https://skills.sh/ckorhonen/claude-skills/video-editor
 81  jaycheng1103/chatgpt-video-editing-skills@chatgpt-video-editing-setup 457 installs  https://skills.sh/jaycheng1103/chatgpt-video-editing-skills/chatgpt-video-editing-setup
 82  iamaanahmad/agents-video-editing-skills@thumbnails 422 installs  https://skills.sh/iamaanahmad/agents-video-editing-skills/thumbnails
 83  jasonjgardner/blockbench-mcp-project@blockbench-new-model 420 installs  https://skills.sh/jasonjgardner/blockbench-mcp-project/blockbench-new-model
 84  josiahsiegel/claude-plugin-marketplace@ffmpeg-stabilization-360 180 installs  https://skills.sh/josiahsiegel/claude-plugin-marketplace/ffmpeg-stabilization-360
 85  tryflask/video-feedback-collaboration@flask-review 352 installs  https://skills.sh/tryflask/video-feedback-collaboration/flask-review
 86  buildwithhanif/claude-animation-skill@claude-animation 349 installs  https://skills.sh/buildwithhanif/claude-animation-skill/claude-animation
 87  matt-j-penny/rough-cut@rough-cut 326 installs  https://skills.sh/matt-j-penny/rough-cut/rough-cut
 88  vibegameengine/video-motion-craft@video-motion-craft 143 installs  https://skills.sh/vibegameengine/video-motion-craft/video-motion-craft
 89  chaiwithjai/davinci-resolve-claude-skills@davinci-resolve-social-editor 283 installs  https://skills.sh/chaiwithjai/davinci-resolve-claude-skills/davinci-resolve-social-editor
 90  tuzhechen2005/opus-video-skills@painted-animation 281 installs  https://skills.sh/tuzhechen2005/opus-video-skills/painted-animation
 91  zenstory-ai/video-recap-skills@video-recap 136 installs  https://skills.sh/zenstory-ai/video-recap-skills/video-recap
 92  pixel-point/skills@compress-video 251 installs  https://skills.sh/pixel-point/skills/compress-video
 93  cowork-os/cowork-os@video-frames 124 installs  https://skills.sh/cowork-os/cowork-os/video-frames
 94  clawhub.ai@video-frames 122 installs  https://skills.sh/clawhub.ai/video-frames
 95  jianshuo/claude-skills@wjs-burning-subtitles 242 installs  https://skills.sh/jianshuo/claude-skills/wjs-burning-subtitles
 96  404kidwiz/claude-supercode-skills@video-engineer 119 installs  https://skills.sh/404kidwiz/claude-supercode-skills/video-engineer
 97  xianyu110/ecommerce-video-skills@ffmpeg-auto-assemble 116 installs  https://skills.sh/xianyu110/ecommerce-video-skills/ffmpeg-auto-assemble
 98  ck42bb/vox-explainer-skill@vox-explainer 225 installs  https://skills.sh/ck42bb/vox-explainer-skill/vox-explainer
 99  varghq/skills@ecommerce-video-edit 220 installs  https://skills.sh/varghq/skills/ecommerce-video-edit
100  yutto-dev/yutto@bilibili-video-download 216 installs  https://skills.sh/yutto-dev/yutto/bilibili-video-download
```

| Result              | Candidate                                                                                        | Disposition        | Reason                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1                   | `schultz24/react-compiler-kit@ffmpeg-video-concat`                                               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 2                   | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ffmpeg-video-concat`                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 3                   | `betty4631/ai-agents-mcp-kit@ffmpeg-video-concat`                                                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 4                   | `oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-video-concat`                             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 5                   | `angeljohnston11743/nextjs-code-review-shadcn-code-review-kit@video-ffmpeg-transcoding`          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 6                   | `sundial-org/awesome-openclaw-skills@ffmpeg-video-editor`                                        | license unverified | No repository license detected and none in the skill's folder. It turns editing requests into FFmpeg commands.                                            |
| 7                   | `fabriqaai/ffmpeg-analyse-video-skill@ffmpeg-analyse-video`                                      | license unverified | No license file in the repository. It samples frames with an FFmpeg scene filter so a model can summarise a video.                                        |
| 11                  | `heygen-com/hyperframes@hyperframes`                                                             | scope mismatch     | Builds and renders HTML-based videos. Its SKILL.md has no shot-boundary detection.                                                                        |
| 12                  | `heygen-com/hyperframes@media-use`                                                               | scope mismatch     | Creates or sources media for HyperFrames videos.                                                                                                          |
| 13                  | `affaan-m/ecc@video-editing`                                                                     | scope mismatch     | Editing workflow from raw footage to final polish. It includes an FFmpeg `gt(scene,…)` command, not the PySceneDetect adapter US-206 requires.            |
| 14                  | `digitalsamba/agent-video-toolkit@ffmpeg`                                                        | scope mismatch     | Converts, resizes and compresses media assets. Its SKILL.md has no shot-boundary detection.                                                               |
| 15                  | `betty4631/ai-agents-mcp-kit@video`                                                              | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 16                  | `google-gemini/gemini-skills@gemini-omni-flash-api`                                              | scope mismatch     | Generates and edits video through the Gemini API. Its SKILL.md has no shot-boundary detection.                                                            |
| 17                  | `kajisho5/ffmpeg-skill@ffmpeg-skill`                                                             | scope mismatch     | Relevant scene-cut detector in `scripts/scenes.py`, but built on FFmpeg `scdet`. US-206 requires a PySceneDetect adapter.                                 |
| 18                  | `rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit@ffmpeg-subtitle-burn`                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 19                  | `rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit@ffmpeg-audio-muxing`                   | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 20                  | `spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit@ffmpeg-hls-transcode`                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 21                  | `wander171/video-ios-kit@video`                                                                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 22                  | `betty4631/ai-agents-mcp-kit@ffmpeg-subtitle-burn`                                               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 23                  | `betty4631/ai-agents-mcp-kit@ffmpeg-hls-transcode`                                               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 24                  | `betty4631/ai-agents-mcp-kit@ffmpeg-frame-extract`                                               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 25                  | `betty4631/ai-agents-mcp-kit@ffmpeg-audio-muxing`                                                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 26                  | `oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-frame-extract`                            | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 27                  | `oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-hls-transcode`                            | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 28                  | `oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-audio-muxing`                             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 29                  | `oscarjennings32/nuget-cloudflare-d1-sqlite-kit@ffmpeg-subtitle-burn`                            | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 30                  | `flint480/edge-nextjs-on-cloudflare-kit@video`                                                   | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 31                  | `gardensignal8250/cursor-deployment-shadcn-deployment-kit@video`                                 | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 32                  | `spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit@ffmpeg-frame-extract`                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 33                  | `openclaw/openclaw@video-frames`                                                                 | source unavailable | The repository exists, but `skills/video-frames/SKILL.md` returned HTTP 404 at 13:12Z and `skills/` does not list it.                                     |
| 34                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@codex-migration-guide`              | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 35                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@windsurf-migration-guide`           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 36                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@cogvideox-inference`                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 37                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@python-migration-guide`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 38                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ai-image-migration-guide`           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 39                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@browser-agent-migration-guide`      | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 40                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@prisma-migration-guide`             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 41                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@vercel-ai-migration-guide`          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 42                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ai-agent-migration-guide`           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 43                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@fastapi-migration-guide`            | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 44                  | `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit@ai-video-migration-guide`           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 45                  | `melvynx/video-agent-skills@short-editing`                                                       | scope mismatch     | Turns talking-head takes into motion-design shorts.                                                                                                       |
| 46                  | `lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit@background-removal-rembg` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 47                  | `zc277584121/marketing-skills@raw-video-processing`                                              | scope mismatch     | Removes silence and changes speed in screen recordings. Its SKILL.md has no shot-boundary detection.                                                      |
| 48                  | `melvynx/video-agent-skills@broll`                                                               | scope mismatch     | Catalogues a creator's B-roll and places it in shorts.                                                                                                    |
| 49                  | `melvynx/video-agent-skills@studio-setup`                                                        | scope mismatch     | Sets up a creator's editing tools and project folder.                                                                                                     |
| 50                  | `melvynx/video-agent-skills@steal`                                                               | scope mismatch     | Copies the editing style of a downloaded reel. It runs one FFmpeg `scdet` command, not the PySceneDetect adapter US-206 requires.                         |
| 51                  | `lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit@lut-color-grading-ffmpeg` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 52                  | `doorlessai/stickman-video-director@directing-stickman-videos`                                   | scope mismatch     | Generates stickman and whiteboard animations.                                                                                                             |
| 53                  | `orville95/cloudflare-ai-workers-cloudflare-vectorize-rag-kit@lut-color-grading-ffmpeg`          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                    |
| 54                  | `curiositech/some_claude_skills@video-processing-editing`                                        | scope mismatch     | General FFmpeg trimming, joining, transitions and export. Its SKILL.md has no scene detection.                                                            |
| 55                  | `varnan-tech/opendirectory@openverse-sfx`                                                        | scope mismatch     | Adds licensed music and sound effects to a video.                                                                                                         |
| 56                  | `coreyhaines31/makerskills@watch-video`                                                          | scope mismatch     | Extracts content from videos for an agent to read. It uses an FFmpeg `gt(scene,…)` command to pick frames, not the PySceneDetect adapter US-206 requires. |
| 57                  | `ecliptic-ai/skills@beat-sync-video-editing`                                                     | scope mismatch     | Cuts video to music beats and builds `filter_complex` graphs. Its SKILL.md has no shot-boundary detection.                                                |
| 58                  | `abubakrchan/product-launch-motion@product-launch-motion`                                        | scope mismatch     | Renders product launch videos from HTML.                                                                                                                  |
| 59                  | `scenario-labs/skills@scenario-seedance-music-video`                                             | scope mismatch     | Generates music videos with the Scenario and Seedance services.                                                                                           |
| 60                  | `oxbshw/watch-skill@recovering-from-errors`                                                      | scope mismatch     | Repairs failed Watch Skill commands.                                                                                                                      |
| 66                  | `makemyclip/editor@editor`                                                                       | scope mismatch     | End-user video editor: silence removal, captions, reframing and clips.                                                                                    |
| 8–10, 61–65, 67–100 | 42 results                                                                                       | below threshold    | Displayed install count is under 1K.                                                                                                                      |

## Issue 51: tool budget reservation recovery

**Original decision (2026-12-22):** None installed. Candidates logged: `samber/developer-platform-skills@api-idempotency-retry` (10.5K), `woh51/…-wav2lip-kit@stripe-idempotency-keys` (3.5K), `crontap/skills` (2.2K), `vtex/skills@payment-idempotency` (1.2K), `prisma/prisma-next` (2.1K), `planetscale/database-skills` (1.9K), `github/awesome-copilot@reviewing-oracle-to-postgres-migration` (1.8K), `encoredev/skills` (941).

**Corrections:**

- The original log omitted Inngest's `inngest-durable-functions` and `inngest-events`. Durable recovery after a crash is relevant to #51, but both skills teach the Inngest platform. This project runs its jobs on BullMQ and settles reservations in PostgreSQL, so they are a stack mismatch.
- Other results at or above 1K that the original log did not name have their own dispositions in the tables below.

### Query: idempotency

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:59Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find idempotency
  1  samber/developer-platform-skills@api-idempotency-retry 10.5K installs  https://skills.sh/samber/developer-platform-skills/api-idempotency-retry
  2  woh51/ip-adapter-face-swap-lip-sync-wav2lip-kit@stripe-idempotency-keys 3.5K installs  https://skills.sh/woh51/ip-adapter-face-swap-lip-sync-wav2lip-kit/stripe-idempotency-keys
  3  crontap/skills@crontap-retries-and-idempotency 2.2K installs  https://skills.sh/crontap/skills/crontap-retries-and-idempotency
  4  vtex/skills@payment-idempotency 1.2K installs  https://skills.sh/vtex/skills/payment-idempotency
  5  aj-geddes/useful-ai-prompts@idempotency-handling 474 installs  https://skills.sh/aj-geddes/useful-ai-prompts/idempotency-handling
  6  secondsky/claude-skills@idempotency-handling 450 installs  https://skills.sh/secondsky/claude-skills/idempotency-handling
  7  alpacahq/alpaca-skills@alpaca-broker-reconciliation-idempotency 175 installs  https://skills.sh/alpacahq/alpaca-skills/alpaca-broker-reconciliation-idempotency
  8  josiahsiegel/claude-plugin-marketplace@stripe-webhook-idempotency 91 installs  https://skills.sh/josiahsiegel/claude-plugin-marketplace/stripe-webhook-idempotency
  9  rrezartprebreza/spring-boot-skills@idempotency-patterns 82 installs  https://skills.sh/rrezartprebreza/spring-boot-skills/idempotency-patterns
 10  yanko-belov/code-craft@idempotency 41 installs  https://skills.sh/yanko-belov/code-craft/idempotency
 11  naodeng/awesome-qa-skills@api-idempotency-testing 65 installs  https://skills.sh/naodeng/awesome-qa-skills/api-idempotency-testing
 12  dadbodgeoff/drift@idempotency 28 installs  https://skills.sh/dadbodgeoff/drift/idempotency
 13  diagridio/diagrid-ai@catalyst-activity-idempotency 42 installs  https://skills.sh/diagridio/diagrid-ai/catalyst-activity-idempotency
 14  basher83/lunar-claude@ansible-idempotency 28 installs  https://skills.sh/basher83/lunar-claude/ansible-idempotency
 15  sheitabrk/backend-design@idempotency-and-side-effects 22 installs  https://skills.sh/sheitabrk/backend-design/idempotency-and-side-effects
 16  yonatangross/orchestkit@idempotency-patterns 20 installs  https://skills.sh/yonatangross/orchestkit/idempotency-patterns
 17  resend/resend-skills@resend 26.5K installs  https://skills.sh/resend/resend-skills/resend
 18  github/awesome-copilot@bigquery-pipeline-audit 8.8K installs  https://skills.sh/github/awesome-copilot/bigquery-pipeline-audit
 19  vercel/vercel-plugin@queues 276 installs  https://skills.sh/vercel/vercel-plugin/queues
 20  n8n-io/skills@n8n-data-tables-official 2.7K installs  https://skills.sh/n8n-io/skills/n8n-data-tables-official
 21  samber/developer-platform-skills@webhook-platform-design 10.5K installs  https://skills.sh/samber/developer-platform-skills/webhook-platform-design
 22  samber/developer-platform-skills@mcp-server-offering 10.4K installs  https://skills.sh/samber/developer-platform-skills/mcp-server-offering
 23  samber/developer-platform-skills@api-error-design 10.2K installs  https://skills.sh/samber/developer-platform-skills/api-error-design
 24  tmux833/stripe-webhooks-kit@resend 5.8K installs  https://skills.sh/tmux833/stripe-webhooks-kit/resend
 25  encoredev/skills@encore-code-review 959 installs  https://skills.sh/encoredev/skills/encore-code-review
 26  cerulean755/openapi-mobile-app-design-kit@windsurf-webhooks 4.7K installs  https://skills.sh/cerulean755/openapi-mobile-app-design-kit/windsurf-webhooks
 27  cerulean755/openapi-mobile-app-design-kit@vercel-ai-webhooks 4.7K installs  https://skills.sh/cerulean755/openapi-mobile-app-design-kit/vercel-ai-webhooks
 28  cerulean755/openapi-mobile-app-design-kit@ai-agent-webhooks 4.7K installs  https://skills.sh/cerulean755/openapi-mobile-app-design-kit/ai-agent-webhooks
 29  vault8849/agents-animation-kit@typescript-webhooks 4.6K installs  https://skills.sh/vault8849/agents-animation-kit/typescript-webhooks
 30  vault8849/agents-animation-kit@shadcn-webhooks 4.6K installs  https://skills.sh/vault8849/agents-animation-kit/shadcn-webhooks
 31  vault8849/agents-animation-kit@claude-code-webhooks 4.6K installs  https://skills.sh/vault8849/agents-animation-kit/claude-code-webhooks
 32  zgupta424/markdown-clerk-kit@tailwind-webhooks 4.6K installs  https://skills.sh/zgupta424/markdown-clerk-kit/tailwind-webhooks
 33  cerulean755/openapi-mobile-app-design-kit@cursor-webhooks 4.3K installs  https://skills.sh/cerulean755/openapi-mobile-app-design-kit/cursor-webhooks
 34  vault8849/agents-animation-kit@codex-webhooks 4.3K installs  https://skills.sh/vault8849/agents-animation-kit/codex-webhooks
 35  inngest/inngest-skills@inngest-durable-functions 4.2K installs  https://skills.sh/inngest/inngest-skills/inngest-durable-functions
 36  inngest/inngest-skills@inngest-events 4.1K installs  https://skills.sh/inngest/inngest-skills/inngest-events
 37  developer.paddle.com@paddle-webhooks 3.2K installs  https://skills.sh/developer.paddle.com/paddle-webhooks
 38  vault8849/agents-animation-kit@langchain-webhooks 3K installs  https://skills.sh/vault8849/agents-animation-kit/langchain-webhooks
 39  vault8849/agents-animation-kit@mcp-webhooks 2.5K installs  https://skills.sh/vault8849/agents-animation-kit/mcp-webhooks
 40  zgupta424/markdown-clerk-kit@opencode-webhooks 2.5K installs  https://skills.sh/zgupta424/markdown-clerk-kit/opencode-webhooks
 41  zgupta424/markdown-clerk-kit@nextjs-webhooks 2.5K installs  https://skills.sh/zgupta424/markdown-clerk-kit/nextjs-webhooks
 42  cerulean755/openapi-mobile-app-design-kit@rag-webhooks 1.9K installs  https://skills.sh/cerulean755/openapi-mobile-app-design-kit/rag-webhooks
 43  zgupta424/markdown-clerk-kit@react-webhooks 1.9K installs  https://skills.sh/zgupta424/markdown-clerk-kit/react-webhooks
 44  n8n-io/skills@n8n-data-tables 354 installs  https://skills.sh/n8n-io/skills/n8n-data-tables
 45  nonlooped/roblox-suite@roblox-gamepasses 1.6K installs  https://skills.sh/nonlooped/roblox-suite/roblox-gamepasses
 46  vtex/skills@vtex-io-events-and-workers 1.2K installs  https://skills.sh/vtex/skills/vtex-io-events-and-workers
 47  forcedotcom/sf-skills@service-itsm-agentic-setup-employee-agent-configure 1.2K installs  https://skills.sh/forcedotcom/sf-skills/service-itsm-agentic-setup-employee-agent-configure
 48  forcedotcom/sf-skills@service-itsm-agentic-setup-fulfiller-agent-configure 1.2K installs  https://skills.sh/forcedotcom/sf-skills/service-itsm-agentic-setup-fulfiller-agent-configure
 49  dodopayments/skills@webhook-integration 1.1K installs  https://skills.sh/dodopayments/skills/webhook-integration
 50  revenuecat/ai-toolkit@rc-webhooks 967 installs  https://skills.sh/revenuecat/ai-toolkit/rc-webhooks
 51  asyrafhussin/agent-skills@laravel-queues 870 installs  https://skills.sh/asyrafhussin/agent-skills/laravel-queues
 52  elementalsouls/claude-bughunter@hunt-fintech-graphql 777 installs  https://skills.sh/elementalsouls/claude-bughunter/hunt-fintech-graphql
 53  joellewis/finance_skills@integration-patterns 768 installs  https://skills.sh/joellewis/finance_skills/integration-patterns
 54  amirtaherkhani/nestjs-skills@nestjs-features-performance 671 installs  https://skills.sh/amirtaherkhani/nestjs-skills/nestjs-features-performance
 55  proyecto26/system-design-skills@api-design 602 installs  https://skills.sh/proyecto26/system-design-skills/api-design
 56  alexander-zuev/agent-skills@cloudflare-backend 584 installs  https://skills.sh/alexander-zuev/agent-skills/cloudflare-backend
 57  spree/agent-skills@spree-api-v3 491 installs  https://skills.sh/spree/agent-skills/spree-api-v3
 58  spree/agent-skills@spree-checkout 488 installs  https://skills.sh/spree/agent-skills/spree-checkout
 59  jabrena/plinth@302-frameworks-spring-boot-rest 447 installs  https://skills.sh/jabrena/plinth/302-frameworks-spring-boot-rest
 60  davila7/claude-code-templates@stripe-integration 392 installs  https://skills.sh/davila7/claude-code-templates/stripe-integration
 61  alexandre-machado/ai-stuffs@mikrotik-routeros-rsc 386 installs  https://skills.sh/alexandre-machado/ai-stuffs/mikrotik-routeros-rsc
 62  jabrena/plinth@402-frameworks-quarkus-rest 379 installs  https://skills.sh/jabrena/plinth/402-frameworks-quarkus-rest
 63  dfinity/icskills@https-outcalls 372 installs  https://skills.sh/dfinity/icskills/https-outcalls
 64  jabrena/plinth@502-frameworks-micronaut-rest 346 installs  https://skills.sh/jabrena/plinth/502-frameworks-micronaut-rest
 65  snailsploit/claude-red@offensive-toctou 342 installs  https://skills.sh/snailsploit/claude-red/offensive-toctou
 66  jabrena/plinth@126-java-exception-handling 339 installs  https://skills.sh/jabrena/plinth/126-java-exception-handling
 67  jabrena/plinth@314-frameworks-spring-kafka 322 installs  https://skills.sh/jabrena/plinth/314-frameworks-spring-kafka
 68  yonatangross/orchestkit@distributed-systems 314 installs  https://skills.sh/yonatangross/orchestkit/distributed-systems
 69  jabrena/plinth@414-frameworks-quarkus-kafka 303 installs  https://skills.sh/jabrena/plinth/414-frameworks-quarkus-kafka
 70  patricio0312rev/skills@webhook-receiver-hardener 295 installs  https://skills.sh/patricio0312rev/skills/webhook-receiver-hardener
 71  woocommerce/woocommerce@woocommerce-store-api 295 installs  https://skills.sh/woocommerce/woocommerce/woocommerce-store-api
 72  sundial-org/awesome-openclaw-skills@n8n-workflow-automation 284 installs  https://skills.sh/sundial-org/awesome-openclaw-skills/n8n-workflow-automation
 73  patricio0312rev/skills@etl-sync-job-builder 280 installs  https://skills.sh/patricio0312rev/skills/etl-sync-job-builder
 74  pproenca/dot-skills@cli-for-agents 258 installs  https://skills.sh/pproenca/dot-skills/cli-for-agents
 75  flatbedj/roblox-skills@roblox-monetization 231 installs  https://skills.sh/flatbedj/roblox-skills/roblox-monetization
 76  briiirussell/cybersecurity-skills@business-logic-testing 223 installs  https://skills.sh/briiirussell/cybersecurity-skills/business-logic-testing
 77  citypaul/.dotfiles@api-design 213 installs  https://skills.sh/citypaul/.dotfiles/api-design
 78  levnikolaevich/claude-code-skills@ln-636-manual-test-auditor 198 installs  https://skills.sh/levnikolaevich/claude-code-skills/ln-636-manual-test-auditor
 79  jpcaparas/superpowers-laravel@laravel:transactions-and-consistency 182 installs  https://skills.sh/jpcaparas/superpowers-laravel/laraveltransactions-and-consistency
 80  getsentry/junior@vercel-queues 35 installs  https://skills.sh/getsentry/junior/vercel-queues
 81  seb1n/awesome-ai-agent-skills@tool-schema-design 173 installs  https://skills.sh/seb1n/awesome-ai-agent-skills/tool-schema-design
 82  full-stack-skills/ddd-skills@ddd-cqrs-architecture 170 installs  https://skills.sh/full-stack-skills/ddd-skills/ddd-cqrs-architecture
 83  paddlehq/paddle-agent-skills@paddle-webhooks 163 installs  https://skills.sh/paddlehq/paddle-agent-skills/paddle-webhooks
 84  veniceai/skills@venice-crypto-rpc 159 installs  https://skills.sh/veniceai/skills/venice-crypto-rpc
 85  pproenca/dot-skills@inngest-nextjs-patterns 155 installs  https://skills.sh/pproenca/dot-skills/inngest-nextjs-patterns
 86  neurotech-hq/skills@snippe-integration 151 installs  https://skills.sh/neurotech-hq/skills/snippe-integration
 87  pproenca/dot-skills@stripe-inspired-api-design-rules 149 installs  https://skills.sh/pproenca/dot-skills/stripe-inspired-api-design-rules
 88  alpacahq/alpaca-skills@alpaca-broker-journals 146 installs  https://skills.sh/alpacahq/alpaca-skills/alpaca-broker-journals
 89  wshaddix/dotnet-skills@dotnet-architecture-patterns 144 installs  https://skills.sh/wshaddix/dotnet-skills/dotnet-architecture-patterns
 90  amazingang/old-coder@old-coder-api 142 installs  https://skills.sh/amazingang/old-coder/old-coder-api
 91  stiggio/skills@stigg-api 137 installs  https://skills.sh/stiggio/skills/stigg-api
 92  forcedotcom/sf-skills@service-omni-queue-members-assign 130 installs  https://skills.sh/forcedotcom/sf-skills/service-omni-queue-members-assign
 93  fugazi/test-automation-skills-agents@api-testing 128 installs  https://skills.sh/fugazi/test-automation-skills-agents/api-testing
 94  biomejs/biome@formatter-development 127 installs  https://skills.sh/biomejs/biome/formatter-development
 95  forcedotcom/sf-skills@service-omni-supervisor-users-create 126 installs  https://skills.sh/forcedotcom/sf-skills/service-omni-supervisor-users-create
 96  zhaoxuya520/reverse-skill@competition-race-condition-state-drift 125 installs  https://skills.sh/zhaoxuya520/reverse-skill/competition-race-condition-state-drift
 97  tech-leads-club/agent-skills@evolutionary-modular-architecture 120 installs  https://skills.sh/tech-leads-club/agent-skills/evolutionary-modular-architecture
 98  jabrena/plinth@123-java-exception-handling 117 installs  https://skills.sh/jabrena/plinth/123-java-exception-handling
 99  khasky/awesome-agent-skills@awesome-api-design 115 installs  https://skills.sh/khasky/awesome-agent-skills/awesome-api-design
100  kestra-io/agent-skills@kestra-flow-hardening 104 installs  https://skills.sh/kestra-io/agent-skills/kestra-flow-hardening
```

| Result                   | Candidate                                                                    | Disposition        | Reason                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1                        | `samber/developer-platform-skills@api-idempotency-retry`                     | scope mismatch     | Designs idempotency keys and client retries for public HTTP APIs. #51 needs durable reservation settlement after queue denials and crashes.           |
| 2                        | `woh51/ip-adapter-face-swap-lip-sync-wav2lip-kit@stripe-idempotency-keys`    | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 3                        | `crontap/skills@crontap-retries-and-idempotency`                             | scope mismatch     | Configures retries in the Crontap scheduling service, which this project does not use.                                                                |
| 4                        | `vtex/skills@payment-idempotency`                                            | scope mismatch     | Handles duplicate requests in VTEX payment connectors.                                                                                                |
| 17                       | `resend/resend-skills@resend`                                                | scope mismatch     | Sends and receives email through the Resend API.                                                                                                      |
| 18                       | `github/awesome-copilot@bigquery-pipeline-audit`                             | scope mismatch     | Audits Python and BigQuery pipelines.                                                                                                                 |
| 20                       | `n8n-io/skills@n8n-data-tables-official`                                     | scope mismatch     | Designs n8n Data Tables.                                                                                                                              |
| 21                       | `samber/developer-platform-skills@webhook-platform-design`                   | scope mismatch     | Designs an outbound webhook platform.                                                                                                                 |
| 22                       | `samber/developer-platform-skills@mcp-server-offering`                       | scope mismatch     | Designs an MCP server as a product.                                                                                                                   |
| 23                       | `samber/developer-platform-skills@api-error-design`                          | scope mismatch     | Designs public API error responses.                                                                                                                   |
| 24                       | `tmux833/stripe-webhooks-kit@resend`                                         | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 26                       | `cerulean755/openapi-mobile-app-design-kit@windsurf-webhooks`                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 27                       | `cerulean755/openapi-mobile-app-design-kit@vercel-ai-webhooks`               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 28                       | `cerulean755/openapi-mobile-app-design-kit@ai-agent-webhooks`                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 29                       | `vault8849/agents-animation-kit@typescript-webhooks`                         | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 30                       | `vault8849/agents-animation-kit@shadcn-webhooks`                             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 31                       | `vault8849/agents-animation-kit@claude-code-webhooks`                        | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 32                       | `zgupta424/markdown-clerk-kit@tailwind-webhooks`                             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 33                       | `cerulean755/openapi-mobile-app-design-kit@cursor-webhooks`                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 34                       | `vault8849/agents-animation-kit@codex-webhooks`                              | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 35                       | `inngest/inngest-skills@inngest-durable-functions`                           | scope mismatch     | Stack mismatch: durable functions on the Inngest platform. This project uses BullMQ and PostgreSQL.                                                   |
| 36                       | `inngest/inngest-skills@inngest-events`                                      | scope mismatch     | Stack mismatch: event design on the Inngest platform. This project uses BullMQ and PostgreSQL.                                                        |
| 37                       | `developer.paddle.com@paddle-webhooks`                                       | source unavailable | The identifier names a host, not a GitHub repository. Its skills.sh page returned HTTP 404 at 13:12Z.                                                 |
| 38                       | `vault8849/agents-animation-kit@langchain-webhooks`                          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 39                       | `vault8849/agents-animation-kit@mcp-webhooks`                                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 40                       | `zgupta424/markdown-clerk-kit@opencode-webhooks`                             | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 41                       | `zgupta424/markdown-clerk-kit@nextjs-webhooks`                               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 42                       | `cerulean755/openapi-mobile-app-design-kit@rag-webhooks`                     | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 43                       | `zgupta424/markdown-clerk-kit@react-webhooks`                                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                |
| 45                       | `nonlooped/roblox-suite@roblox-gamepasses`                                   | scope mismatch     | Implements Roblox purchases.                                                                                                                          |
| 46                       | `vtex/skills@vtex-io-events-and-workers`                                     | scope mismatch     | Builds event workers on the VTEX IO platform.                                                                                                         |
| 47                       | `forcedotcom/sf-skills@service-itsm-agentic-setup-employee-agent-configure`  | scope mismatch     | Configures a Salesforce IT Service employee agent.                                                                                                    |
| 48                       | `forcedotcom/sf-skills@service-itsm-agentic-setup-fulfiller-agent-configure` | scope mismatch     | Configures a Salesforce IT Service fulfiller agent.                                                                                                   |
| 49                       | `dodopayments/skills@webhook-integration`                                    | scope mismatch     | Integrates Dodo Payments webhooks, per its skills.sh listing. At the commit checked, the repository ships one combined `dodo-payments` skill instead. |
| 5–16, 19, 25, 44, 50–100 | 66 results                                                                   | below threshold    | Displayed install count is under 1K.                                                                                                                  |

### Query: postgres transactions

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:06Z, exit status 0. 54 results.

```text
$ npx -y skills@1.12.1 find postgres transactions
  1  prisma/prisma-next@prisma-next-runtime 2.1K installs  https://skills.sh/prisma/prisma-next/prisma-next-runtime
  2  planetscale/database-skills@neki 1.9K installs  https://skills.sh/planetscale/database-skills/neki
  3  github/awesome-copilot@reviewing-oracle-to-postgres-migration 1.8K installs  https://skills.sh/github/awesome-copilot/reviewing-oracle-to-postgres-migration
  4  encoredev/skills@encore-database 941 installs  https://skills.sh/encoredev/skills/encore-database
  5  zenstackhq/skills@zenstack-querying 503 installs  https://skills.sh/zenstackhq/skills/zenstack-querying
  6  daiki48/dotfiles@sqlx-postgres 124 installs  https://skills.sh/daiki48/dotfiles/sqlx-postgres
  7  pproenca/dot-skills@drizzle-nextjs-postgres 104 installs  https://skills.sh/pproenca/dot-skills/drizzle-nextjs-postgres
  8  damusix/skills@postgres 46 installs  https://skills.sh/damusix/skills/postgres
  9  avbel/ai-skills@postgres-js 43 installs  https://skills.sh/avbel/ai-skills/postgres-js
 10  lvtd-llc/skills@rust-sqlx-postgres-service 73 installs  https://skills.sh/lvtd-llc/skills/rust-sqlx-postgres-service
 11  agents-inc/skills@api-database-postgresql 69 installs  https://skills.sh/agents-inc/skills/api-database-postgresql
 12  quegenx/agent-skills@postgres 31 installs  https://skills.sh/quegenx/agent-skills/postgres
 13  sayem7456/opencode-engineering-skills@sqlalchemy-postgres 48 installs  https://skills.sh/sayem7456/opencode-engineering-skills/sqlalchemy-postgres
 14  jssblck/agents@database-craft 42 installs  https://skills.sh/jssblck/agents/database-craft
 15  envoydev/alfred-code@personal-database-conventions 25 installs  https://skills.sh/envoydev/alfred-code/personal-database-conventions
 16  victorzhuk/skills@z-go-database 23 installs  https://skills.sh/victorzhuk/skills/z-go-database
 17  ed3dai/ed3d-plugins@howto-develop-with-postgres 20 installs  https://skills.sh/ed3dai/ed3d-plugins/howto-develop-with-postgres
 18  bateau84/skills@postgresql 10 installs  https://skills.sh/bateau84/skills/postgresql
 19  qwexs/kysely-postgres-skill@kysely-postgres 17 installs  https://skills.sh/qwexs/kysely-postgres-skill/kysely-postgres
 20  envoydev/alfred-code@database-conventions 12 installs  https://skills.sh/envoydev/alfred-code/database-conventions
 21  sonofbytes/skills-postgres@postgres 6 installs  https://skills.sh/sonofbytes/skills-postgres/postgres
 22  dobroslavradosavljevic/skills@postgres 6 installs  https://skills.sh/dobroslavradosavljevic/skills/postgres
 23  shipengqi/skills@database-postgres 10 installs  https://skills.sh/shipengqi/skills/database-postgres
 24  filipebraida/adonisjs-starter-kit@testing 9 installs  https://skills.sh/filipebraida/adonisjs-starter-kit/testing
 25  eduardov-dev/skills@ev-postgres 9 installs  https://skills.sh/eduardov-dev/skills/ev-postgres
 26  rahul-3-real/skills@database 8 installs  https://skills.sh/rahul-3-real/skills/database
 27  zacharygcook/agent-skills@postgres-queue-health 4 installs  https://skills.sh/zacharygcook/agent-skills/postgres-queue-health
 28  anthonyc-dev/senior-engineering-skills@postgres 3 installs  https://skills.sh/anthonyc-dev/senior-engineering-skills/postgres
 29  eshu-hq/eshu-agent-kit@postgres-rigor 1 install  https://skills.sh/eshu-hq/eshu-agent-kit/postgres-rigor
 30  alexandretrotel/skills@postgres-best-practices 1 install  https://skills.sh/alexandretrotel/skills/postgres-best-practices
 31  rugved1652/skills@postgres-standard-practices 1 install  https://skills.sh/rugved1652/skills/postgres-standard-practices
 32  arc-open-governance/arc-standard-library@postgres-query-safety-guard 1 install  https://skills.sh/arc-open-governance/arc-standard-library/postgres-query-safety-guard
 33  leif-sync/pragmatic-ddd@repositories 6 installs  https://skills.sh/leif-sync/pragmatic-ddd/repositories
 34  chris-graffagnino/database-design@database-design 6 installs  https://skills.sh/chris-graffagnino/database-design/database-design
 35  jesusgraterol/jg-skills@jg-postgres 3 installs  https://skills.sh/jesusgraterol/jg-skills/jg-postgres
 36  reylosql/database-deslop@database-deslop 3 installs  https://skills.sh/reylosql/database-deslop/database-deslop
 37  miaoge-ge/coding-agent-skills@sql-expert 2 installs  https://skills.sh/miaoge-ge/coding-agent-skills/sql-expert
 38  hoangnguyen0403/agent-skills-standard@python-database 2 installs  https://skills.sh/hoangnguyen0403/agent-skills-standard/python-database
 39  tidemann/st44-home@agent-database 2 installs  https://skills.sh/tidemann/st44-home/agent-database
 40  velimirmueller/ai-development-skills@set-up-database 2 installs  https://skills.sh/velimirmueller/ai-development-skills/set-up-database
 41  kin9zeus/senior-engineer-skills@database-engineering 2 installs  https://skills.sh/kin9zeus/senior-engineer-skills/database-engineering
 42  drewdestar/discord-py-skills@economy-database 2 installs  https://skills.sh/drewdestar/discord-py-skills/economy-database
 43  dimaeff/bun-agent-skills@bun-sql 2 installs  https://skills.sh/dimaeff/bun-agent-skills/bun-sql
 44  leif-sync/next-bound-stack-skills@repositories 1 install  https://skills.sh/leif-sync/next-bound-stack-skills/repositories
 45  smithery.ai@agent-database 1 install  https://skills.sh/smithery.ai/agent-database
 46  ohad6k/viberaven@real-postgres 1 install  https://skills.sh/ohad6k/viberaven/real-postgres
 47  rizalkr/agy-setup@drizzle-orm-postgres 1 install  https://skills.sh/rizalkr/agy-setup/drizzle-orm-postgres
 48  smithery.ai@howto-develop-with-postgres 1 install  https://skills.sh/smithery.ai/howto-develop-with-postgres
 49  conradmaker/copilot-cockpit@be-drizzle 1 install  https://skills.sh/conradmaker/copilot-cockpit/be-drizzle
 50  sifatali008/web-dev-skill@backend-data 1 install  https://skills.sh/sifatali008/web-dev-skill/backend-data
 51  rodolfochicone/rc-project@rc-sqlx 1 install  https://skills.sh/rodolfochicone/rc-project/rc-sqlx
 52  majorabdullah/fastapi-pro-toolkit@fastapi-async-database 1 install  https://skills.sh/majorabdullah/fastapi-pro-toolkit/fastapi-async-database
 53  minswap/skills@typescript-sdk 1 install  https://skills.sh/minswap/skills/typescript-sdk
 54  prisma/orm@prisma-next-runtime 62 installs  https://skills.sh/prisma/orm/prisma-next-runtime
```

| Result | Candidate                                                       | Disposition     | Reason                                                                                           |
| ------ | --------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------ |
| 1      | `prisma/prisma-next@prisma-next-runtime`                        | scope mismatch  | Wires the Prisma Next runtime, which this project does not use. The repository is also archived. |
| 2      | `planetscale/database-skills@neki`                              | scope mismatch  | Covers Neki, PlanetScale's sharded Postgres. This project runs standard PostgreSQL.              |
| 3      | `github/awesome-copilot@reviewing-oracle-to-postgres-migration` | scope mismatch  | Reviews Oracle-to-PostgreSQL migrations.                                                         |
| 4–54   | 51 results                                                      | below threshold | Displayed install count is under 1K.                                                             |

## Issue 50: render executor seccomp hardening

**Original decision (2026-12-22):** None installed. Candidates logged: `ljagiello/ctf-skills@ctf-pwn` (11K, offensive), `backtrack68/…@docker-security-audit` (3.2K, repository 404), `RedHatProductSecurity/prodsec-skills@container-hardening` (9), `mohitmishra786/low-level-dev-skills` (up to 672), `bagelhole/devops-security-agent-skills` (572). The Red Hat skill fits best but is below the 1K-install gate. It was not put to the Owner, and the #50 work (PR #136) finished without it.

**Corrections:**

- The original log omitted two more Docker kits above 1K: `kathleenoh639/…@docker-security-audit` and `qusaqehiv50/agent-skills-kit@docker`. Both source repositories return HTTP 404.

### Query: seccomp

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:12Z, exit status 0. 78 results.

```text
$ npx -y skills@1.12.1 find seccomp
  1  aeondave/malskill@seccomp-tools 16 installs  https://skills.sh/aeondave/malskill/seccomp-tools
  2  ljagiello/ctf-skills@ctf-pwn 11K installs  https://skills.sh/ljagiello/ctf-skills/ctf-pwn
  3  mohitmishra786/low-level-dev-skills@binary-hardening 675 installs  https://skills.sh/mohitmishra786/low-level-dev-skills/binary-hardening
  4  mohitmishra786/low-level-dev-skills@kernel-security 479 installs  https://skills.sh/mohitmishra786/low-level-dev-skills/kernel-security
  5  mohitmishra786/low-level-dev-skills@containers-internals 448 installs  https://skills.sh/mohitmishra786/low-level-dev-skills/containers-internals
  6  full-stack-skills/docker-skills@docker-security 138 installs  https://skills.sh/full-stack-skills/docker-skills/docker-security
  7  trilwu/secskills@escaping-hardened-containers 100 installs  https://skills.sh/trilwu/secskills/escaping-hardened-containers
  8  smartworldarafath/rea_skill@offensive-container-escape 92 installs  https://skills.sh/smartworldarafath/rea_skill/offensive-container-escape
  9  wgpsec/aboutsecurity@ctf-pwn 69 installs  https://skills.sh/wgpsec/aboutsecurity/ctf-pwn
 10  dtsong/agentic-council@isolation-review 50 installs  https://skills.sh/dtsong/agentic-council/isolation-review
 11  dtsong/agentic-council@kernel-hardening 50 installs  https://skills.sh/dtsong/agentic-council/kernel-hardening
 12  gmh5225/awesome-game-security@linux-platform-security 38 installs  https://skills.sh/gmh5225/awesome-game-security/linux-platform-security
 13  aeondave/malskill@pwn-ctf 17 installs  https://skills.sh/aeondave/malskill/pwn-ctf
 14  naravid19/claude-ctf-skills@ctf-pwn 17 installs  https://skills.sh/naravid19/claude-ctf-skills/ctf-pwn
 15  nssctf.cn@ctf-pwn 14 installs  https://skills.sh/nssctf.cn/ctf-pwn
 16  rightcodehere/skills@rc-docker 13 installs  https://skills.sh/rightcodehere/skills/rc-docker
 17  full-statck-skills/docker-skills@docker-security 11 installs  https://skills.sh/full-statck-skills/docker-skills/docker-security
 18  opentidehq/agenttide@linux-internals 7 installs  https://skills.sh/opentidehq/agenttide/linux-internals
 19  yuzu-octopus/ctf-skills@ctf-pwn 7 installs  https://skills.sh/yuzu-octopus/ctf-skills/ctf-pwn
 20  specterops/skills@linux-process-injection 6 installs  https://skills.sh/specterops/skills/linux-process-injection
 21  skills.volces.com@phy-k8s-security-audit 5 installs  https://skills.sh/skills.volces.com/phy-k8s-security-audit
 22  martinholovsky/sota-skills@sota-sandboxing 5 installs  https://skills.sh/martinholovsky/sota-skills/sota-sandboxing
 23  eliasoulkadi/shokunin@docker 4 installs  https://skills.sh/eliasoulkadi/shokunin/docker
 24  eliasoulkadi/shokunin@kubernetes 4 installs  https://skills.sh/eliasoulkadi/shokunin/kubernetes
 25  roodlicht/accans-sec-skills@container-hardening 4 installs  https://skills.sh/roodlicht/accans-sec-skills/container-hardening
 26  takechan-0/ctf-skills-mirror@ctf-pwn 4 installs  https://skills.sh/takechan-0/ctf-skills-mirror/ctf-pwn
 27  cejamesw/ctf-skills-zh@ctf-pwn 4 installs  https://skills.sh/cejamesw/ctf-skills-zh/ctf-pwn
 28  salmanabdurrahman/pi-pentest-agent@ctf-pwn-heap 3 installs  https://skills.sh/salmanabdurrahman/pi-pentest-agent/ctf-pwn-heap
 29  joogy06/agent-foundry@docker-security 3 installs  https://skills.sh/joogy06/agent-foundry/docker-security
 30  clubmediterranee/ai-core@container-security-hardening 3 installs  https://skills.sh/clubmediterranee/ai-core/container-security-hardening
 31  cristallin2006/ghidra-skill-for-dsh@pwn-exploit 3 installs  https://skills.sh/cristallin2006/ghidra-skill-for-dsh/pwn-exploit
 32  salmanabdurrahman/pi-pentest-agent@tech-docker 3 installs  https://skills.sh/salmanabdurrahman/pi-pentest-agent/tech-docker
 33  basitalisandhu/claude-skills@k8s-manifest-review 3 installs  https://skills.sh/basitalisandhu/claude-skills/k8s-manifest-review
 34  sceace/ctf-skills@ctf-pwn 3 installs  https://skills.sh/sceace/ctf-skills/ctf-pwn
 35  chi111i/ctf-skills@ctf-pwn 3 installs  https://skills.sh/chi111i/ctf-skills/ctf-pwn
 36  bcpx/ctf-skills@ctf-pwn 3 installs  https://skills.sh/bcpx/ctf-skills/ctf-pwn
 37  opentidehq/skills@linux-internals 3 installs  https://skills.sh/opentidehq/skills/linux-internals
 38  isloverhatwhite/ctf-skills@ctf-pwn 3 installs  https://skills.sh/isloverhatwhite/ctf-skills/ctf-pwn
 39  0x6c7879/aegissec@ctf-pwn 3 installs  https://skills.sh/0x6c7879/aegissec/ctf-pwn
 40  ferr079/claude-code-cybersec-skills@docker-hardening 2 installs  https://skills.sh/ferr079/claude-code-cybersec-skills/docker-hardening
 41  zen1th53/codex-red@offensive-mitigations 2 installs  https://skills.sh/zen1th53/codex-red/offensive-mitigations
 42  njones17/ai-agent-master-cyber-skills-list@ctf-pwn 2 installs  https://skills.sh/njones17/ai-agent-master-cyber-skills-list/ctf-pwn
 43  izentenosmith/skills@container-hardening 2 installs  https://skills.sh/izentenosmith/skills/container-hardening
 44  hyunsoo-ds/ctf-skills@ctf-pwn 2 installs  https://skills.sh/hyunsoo-ds/ctf-skills/ctf-pwn
 45  cesarbqz/platform-skills@container-security 2 installs  https://skills.sh/cesarbqz/platform-skills/container-security
 46  gztes/security-for-platforms@escaping-hardened-containers 1 install  https://skills.sh/gztes/security-for-platforms/escaping-hardened-containers
 47  axelofwar/shml-platform@openshell-skill 1 install  https://skills.sh/axelofwar/shml-platform/openshell-skill
 48  riparino/claude-cyber@offensive-mitigations 1 install  https://skills.sh/riparino/claude-cyber/offensive-mitigations
 49  ajtazer/heckit@offensive-mitigations 1 install  https://skills.sh/ajtazer/heckit/offensive-mitigations
 50  26zl/cybersec-toolkit@offensive-mitigations 1 install  https://skills.sh/26zl/cybersec-toolkit/offensive-mitigations
 51  tsirysndr/cvisor@cvisor-cli 1 install  https://skills.sh/tsirysndr/cvisor/cvisor-cli
 52  0xaldolim/skills@ctf-pwn 1 install  https://skills.sh/0xaldolim/skills/ctf-pwn
 53  ghosteken/agent-harness@container-security-hardening 1 install  https://skills.sh/ghosteken/agent-harness/container-security-hardening
 54  aibot88/sec_skill_store@binary-hardening 1 install  https://skills.sh/aibot88/sec_skill_store/binary-hardening
 55  basitalisandhu/claude-dev-skills@k8s-manifest-review 1 install  https://skills.sh/basitalisandhu/claude-dev-skills/k8s-manifest-review
 56  killvxk/low-level-dev-skills-zh@binary-hardening 1 install  https://skills.sh/killvxk/low-level-dev-skills-zh/binary-hardening
 57  skills.volces.com@ctf-pwn 1 install  https://skills.sh/skills.volces.com/ctf-pwn
 58  motxx/ctf-skills@ctf-pwn 1 install  https://skills.sh/motxx/ctf-skills/ctf-pwn
 59  isloverhatwhite/ctf-skills-new@ctf-pwn 1 install  https://skills.sh/isloverhatwhite/ctf-skills-new/ctf-pwn
 60  clawhub.ai@ctf-pwn 1 install  https://skills.sh/clawhub.ai/ctf-pwn
 61  stegg200/mysysconfig@ctf-pwn 1 install  https://skills.sh/stegg200/mysysconfig/ctf-pwn
 62  n1majne3/strix@ctf-pwn 1 install  https://skills.sh/n1majne3/strix/ctf-pwn
 63  luantq0/ctf-skills@ctf-pwn 1 install  https://skills.sh/luantq0/ctf-skills/ctf-pwn
 64  keeslient/codex-ctf-skills-@ctf-pwn 1 install  https://skills.sh/keeslient/codex-ctf-skills-/ctf-pwn
 65  kamohelomokhethi137/ctf-skills@ctf-pwn 1 install  https://skills.sh/kamohelomokhethi137/ctf-skills/ctf-pwn
 66  huanghunr/local-skill@ctf-pwn 1 install  https://skills.sh/huanghunr/local-skill/ctf-pwn
 67  grandoou/ctf-skills20260416@ctf-pwn 1 install  https://skills.sh/grandoou/ctf-skills20260416/ctf-pwn
 68  gole1982/ctf-skills@ctf-pwn 1 install  https://skills.sh/gole1982/ctf-skills/ctf-pwn
 69  ctf-team-abcd/ctf-skills@ctf-pwn 1 install  https://skills.sh/ctf-team-abcd/ctf-skills/ctf-pwn
 70  arch-err/ctf-skills@ctf-pwn 1 install  https://skills.sh/arch-err/ctf-skills/ctf-pwn
 71  alpetgexha/ctf-agent-skills@ctf-pwn 1 install  https://skills.sh/alpetgexha/ctf-agent-skills/ctf-pwn
 72  tomkabel/sodo-sota@sota-sandboxing 1 install  https://skills.sh/tomkabel/sodo-sota/sota-sandboxing
 73  ardurai/god-skill-suite@god-containers-advanced 1 install  https://skills.sh/ardurai/god-skill-suite/god-containers-advanced
 74  saizul/docker-container-skills@container-runtime-security 1 install  https://skills.sh/saizul/docker-container-skills/container-runtime-security
 75  steven1565528/autohackeragent@ctf-pwn 1 install  https://skills.sh/steven1565528/autohackeragent/ctf-pwn
 76  hibber/hackseek-dsh@ctf-pwn 1 install  https://skills.sh/hibber/hackseek-dsh/ctf-pwn
 77  serejaris/cyber@host-pentest 1 install  https://skills.sh/serejaris/cyber/host-pentest
 78  snailsploit/claude-red@offensive-mitigations 102 installs  https://skills.sh/snailsploit/claude-red/offensive-mitigations
```

| Result  | Candidate                      | Disposition     | Reason                                                                                                   |
| ------- | ------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------- |
| 2       | `ljagiello/ctf-skills@ctf-pwn` | policy conflict | Offensive: teaches binary exploitation, including seccomp bypass and sandbox escape, for CTF challenges. |
| 1, 3–78 | 77 results                     | below threshold | Displayed install count is under 1K.                                                                     |

### Query: container hardening

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:43Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find container hardening
  1  bagelhole/devops-security-agent-skills@container-hardening 572 installs  https://skills.sh/bagelhole/devops-security-agent-skills/container-hardening
  2  masriyan/claude-code-cybersecurity-skill@Cloud Security & Container Hardening 139 installs  https://skills.sh/masriyan/claude-code-cybersecurity-skill/cloud-security-container-hardening
  3  securityskills/skills@container-image-hardening 257 installs  https://skills.sh/securityskills/skills/container-image-hardening
  4  mukul975/anthropic-cybersecurity-skills@performing-container-image-hardening 129 installs  https://skills.sh/mukul975/anthropic-cybersecurity-skills/performing-container-image-hardening
  5  sickn33/agentic-awesome-skills@container-security-hardening 52 installs  https://skills.sh/sickn33/agentic-awesome-skills/container-security-hardening
  6  redhatproductsecurity/prodsec-skills@container-hardening 9 installs  https://skills.sh/redhatproductsecurity/prodsec-skills/container-hardening
  7  sickn33/agentic-awesome-skills@container-hardening 5 installs  https://skills.sh/sickn33/agentic-awesome-skills/container-hardening
  8  unboundcompute/security-agent-skills@auditing-container-image-build-hardening 16 installs  https://skills.sh/unboundcompute/security-agent-skills/auditing-container-image-build-hardening
  9  roodlicht/accans-sec-skills@container-hardening 4 installs  https://skills.sh/roodlicht/accans-sec-skills/container-hardening
 10  sawrus/agent-guides@container-hardening 2 installs  https://skills.sh/sawrus/agent-guides/container-hardening
 11  izentenosmith/skills@container-hardening 2 installs  https://skills.sh/izentenosmith/skills/container-hardening
 12  sulthonkaf/devops-security-agent-skills@container-hardening 1 install  https://skills.sh/sulthonkaf/devops-security-agent-skills/container-hardening
 13  iacavd/devops-security-agent-skills@container-hardening 1 install  https://skills.sh/iacavd/devops-security-agent-skills/container-hardening
 14  drvoss/everything-copilot-cli@container-hardening 1 install  https://skills.sh/drvoss/everything-copilot-cli/container-hardening
 15  maithreshvaddi-27/open-skillbook@cicd-and-container-hardening 2 installs  https://skills.sh/maithreshvaddi-27/open-skillbook/cicd-and-container-hardening
 16  rafat1999/claude-cyber-security-skills@Cloud Security & Container Hardening 2 installs  https://skills.sh/rafat1999/claude-cyber-security-skills/cloud-security-container-hardening
 17  s00rin/claude-code-cyber-security-skills@Cloud Security & Container Hardening 1 install  https://skills.sh/s00rin/claude-code-cyber-security-skills/cloud-security-container-hardening
 18  clubmediterranee/ai-core@container-security-hardening 3 installs  https://skills.sh/clubmediterranee/ai-core/container-security-hardening
 19  ghosteken/agent-harness@container-security-hardening 1 install  https://skills.sh/ghosteken/agent-harness/container-security-hardening
 20  selvarajmurugesan90/ops-engineering-skills@container-image-hardening 1 install  https://skills.sh/selvarajmurugesan90/ops-engineering-skills/container-image-hardening
 21  1abcdefggs/antigravity-agent-lifecycle@container-security-hardening 1 install  https://skills.sh/1abcdefggs/antigravity-agent-lifecycle/container-security-hardening
 22  deyvi-dev/agent-skillmap@performing-container-image-hardening 1 install  https://skills.sh/deyvi-dev/agent-skillmap/performing-container-image-hardening
 23  killvxk/cybersecurity-skills-zh@performing-container-image-hardening 1 install  https://skills.sh/killvxk/cybersecurity-skills-zh/performing-container-image-hardening
 24  qusaqehiv50/agent-skills-kit@docker 5.8K installs  https://skills.sh/qusaqehiv50/agent-skills-kit/docker
 25  nvidia/skills@nemoclaw-user-deploy-remote 811 installs  https://skills.sh/nvidia/skills/nemoclaw-user-deploy-remote
 26  briiirussell/cybersecurity-skills@container-audit 573 installs  https://skills.sh/briiirussell/cybersecurity-skills/container-audit
 27  bagelhole/devops-security-agent-skills@openclaw-deployment-hardening 387 installs  https://skills.sh/bagelhole/devops-security-agent-skills/openclaw-deployment-hardening
 28  pproenca/dot-skills@dockerfile-optimise 382 installs  https://skills.sh/pproenca/dot-skills/dockerfile-optimise
 29  ancoleman/ai-design-components@security-hardening 184 installs  https://skills.sh/ancoleman/ai-design-components/security-hardening
 30  julianobarbosa/claude-code-skills@container-security 67 installs  https://skills.sh/julianobarbosa/claude-code-skills/container-security
 31  full-stack-skills/docker-skills@docker-production 130 installs  https://skills.sh/full-stack-skills/docker-skills/docker-production
 32  laurigates/claude-plugins@container-development 60 installs  https://skills.sh/laurigates/claude-plugins/container-development
 33  tony363/superclaude@agent-kubernetes-specialist 101 installs  https://skills.sh/tony363/superclaude/agent-kubernetes-specialist
 34  smartworldarafath/rea_skill@offensive-container-escape 92 installs  https://skills.sh/smartworldarafath/rea_skill/offensive-container-escape
 35  masriyan/claude-code-cybersecurity-skill@10-cloud-security 70 installs  https://skills.sh/masriyan/claude-code-cybersecurity-skill/10-cloud-security
 36  melodic-software/claude-code-plugins@container-security 33 installs  https://skills.sh/melodic-software/claude-code-plugins/container-security
 37  alphaonedev/openclaw-graph@linux-docker 57 installs  https://skills.sh/alphaonedev/openclaw-graph/linux-docker
 38  vinayaklatthe/microsoft-security-skills@defender-for-containers 54 installs  https://skills.sh/vinayaklatthe/microsoft-security-skills/defender-for-containers
 39  vinayaklatthe/microsoft-security-skills@iac-security 54 installs  https://skills.sh/vinayaklatthe/microsoft-security-skills/iac-security
 40  duck4nh/antigravity-kit@docker-expert 46 installs  https://skills.sh/duck4nh/antigravity-kit/docker-expert
 41  samber/developer-platform-skills@github-action-offering 45 installs  https://skills.sh/samber/developer-platform-skills/github-action-offering
 42  promptingcompany/nv-skills@nemoclaw-user-deploy-remote 39 installs  https://skills.sh/promptingcompany/nv-skills/nemoclaw-user-deploy-remote
 43  olehsvyrydov/ai-development-team@secops-engineer 34 installs  https://skills.sh/olehsvyrydov/ai-development-team/secops-engineer
 44  peterbamuhigire/linux-skills@linux-container-engine 34 installs  https://skills.sh/peterbamuhigire/linux-skills/linux-container-engine
 45  emmraan/agent-skills@security 34 installs  https://skills.sh/emmraan/agent-skills/security
 46  cosmix/loom@loom-docker 32 installs  https://skills.sh/cosmix/loom/loom-docker
 47  reddygopalkrishna/developer-agent-skills@dockerfiles 32 installs  https://skills.sh/reddygopalkrishna/developer-agent-skills/dockerfiles
 48  kalshamsi/claude-security-skills@docker-scout-scanner 30 installs  https://skills.sh/kalshamsi/claude-security-skills/docker-scout-scanner
 49  melumuccu/ai@docker-expert 30 installs  https://skills.sh/melumuccu/ai/docker-expert
 50  jgamaraalv/ts-dev-kit@docker 29 installs  https://skills.sh/jgamaraalv/ts-dev-kit/docker
 51  cin12211/orca-q@docker-expert 27 installs  https://skills.sh/cin12211/orca-q/docker-expert
 52  jpeetz/agent-skills@clean-pro-review-gates 26 installs  https://skills.sh/jpeetz/agent-skills/clean-pro-review-gates
 53  omer-metin/skills-for-antigravity@docker-containerization 24 installs  https://skills.sh/omer-metin/skills-for-antigravity/docker-containerization
 54  hack23/riksdagsmonitor@Containerization for Agentic Workflows 11 installs  https://skills.sh/hack23/riksdagsmonitor/containerization-for-agentic-workflows
 55  alvinpaul76/agent-skills-by-cre8orlab@fastapi-docker 20 installs  https://skills.sh/alvinpaul76/agent-skills-by-cre8orlab/fastapi-docker
 56  julianobarbosa/claude-code-skills@container-security-skill 10 installs  https://skills.sh/julianobarbosa/claude-code-skills/container-security-skill
 57  nvidia/nemoclaw@nemoclaw-user-deploy-remote 2 installs  https://skills.sh/nvidia/nemoclaw/nemoclaw-user-deploy-remote
 58  nvidia/nemoclaw@nemoclaw-deploy-remote 2 installs  https://skills.sh/nvidia/nemoclaw/nemoclaw-deploy-remote
 59  obeone/claude-skills@dockerfile-best-practices 18 installs  https://skills.sh/obeone/claude-skills/dockerfile-best-practices
 60  1mangesh1/dev-skills-collection@containerization-best-practices 9 installs  https://skills.sh/1mangesh1/dev-skills-collection/containerization-best-practices
 61  joyboy-dy/felicio-ai-skills@container-compose-ghcr-deployment 9 installs  https://skills.sh/joyboy-dy/felicio-ai-skills/container-compose-ghcr-deployment
 62  smithery.ai@docker-expert 17 installs  https://skills.sh/smithery.ai/docker-expert
 63  founderjourney/claude-skills@devops-pathfinders 17 installs  https://skills.sh/founderjourney/claude-skills/devops-pathfinders
 64  jayrha/agent-skills@dockerfile-pro 16 installs  https://skills.sh/jayrha/agent-skills/dockerfile-pro
 65  cornjebus/security-analyzer@security-analyzer 15 installs  https://skills.sh/cornjebus/security-analyzer/security-analyzer
 66  kmshihab7878/claude-code-setup@container-security 7 installs  https://skills.sh/kmshihab7878/claude-code-setup/container-security
 67  rubencr14/agent-skills@cybersecurity 13 installs  https://skills.sh/rubencr14/agent-skills/cybersecurity
 68  rightcodehere/skills@rc-docker 13 installs  https://skills.sh/rightcodehere/skills/rc-docker
 69  adarsh0044321/core-agent-skills@docker-expert 12 installs  https://skills.sh/adarsh0044321/core-agent-skills/docker-expert
 70  dancan254/spring-boot-skills@security-hardening 12 installs  https://skills.sh/dancan254/spring-boot-skills/security-hardening
 71  travisjneuman/.claude@agent-devsecops-engineer 12 installs  https://skills.sh/travisjneuman/.claude/agent-devsecops-engineer
 72  skills.volces.com@docker-development 11 installs  https://skills.sh/skills.volces.com/docker-development
 73  hainamchung/agent-assistant@docker-expert 11 installs  https://skills.sh/hainamchung/agent-assistant/docker-expert
 74  bateau84/skills@github-action 11 installs  https://skills.sh/bateau84/skills/github-action
 75  0avi/skills@ci-cd-developer 11 installs  https://skills.sh/0avi/skills/ci-cd-developer
 76  full-statck-skills/docker-skills@docker-production 11 installs  https://skills.sh/full-statck-skills/docker-skills/docker-production
 77  1mangesh1/dev-skills-collection@docker-helper 10 installs  https://skills.sh/1mangesh1/dev-skills-collection/docker-helper
 78  matteocervelli/llms@docker-audit 10 installs  https://skills.sh/matteocervelli/llms/docker-audit
 79  masriyan/gemini-security-skills@kubernetes-security 9 installs  https://skills.sh/masriyan/gemini-security-skills/kubernetes-security
 80  brianpumarica/monorepo-skill@docker-hardening 9 installs  https://skills.sh/brianpumarica/monorepo-skill/docker-hardening
 81  ericrisco/rsc-harness@docker 8 installs  https://skills.sh/ericrisco/rsc-harness/docker
 82  agent-skills-hub/agent-skills-hub@docker-expert 8 installs  https://skills.sh/agent-skills-hub/agent-skills-hub/docker-expert
 83  nikoxkx/agent-skills@security-hardening 8 installs  https://skills.sh/nikoxkx/agent-skills/security-hardening
 84  petrovicistefan/claude-code-plugins@dockerfile-optimizer 8 installs  https://skills.sh/petrovicistefan/claude-code-plugins/dockerfile-optimizer
 85  spardutti/claude-skills@docker-best-practices 8 installs  https://skills.sh/spardutti/claude-skills/docker-best-practices
 86  ericrisco/rsc-harness@aws-essentials 8 installs  https://skills.sh/ericrisco/rsc-harness/aws-essentials
 87  ashrafiucse/security-audit-skills@security-audit 8 installs  https://skills.sh/ashrafiucse/security-audit-skills/security-audit
 88  bastienteissier/skills@dependencies-management-audit 8 installs  https://skills.sh/bastienteissier/skills/dependencies-management-audit
 89  kentoshimizu/sw-agent-skills@dockerfile-best-practices 8 installs  https://skills.sh/kentoshimizu/sw-agent-skills/dockerfile-best-practices
 90  levonk/skills-releases@container-service-deploy 4 installs  https://skills.sh/levonk/skills-releases/container-service-deploy
 91  amaredev2k/security-skills@container-security 3 installs  https://skills.sh/amaredev2k/security-skills/container-security
 92  qiujianben/cybersecurity-skills@container-audit 3 installs  https://skills.sh/qiujianben/cybersecurity-skills/container-audit
 93  pavlov-pablo/cybersecurity-skills@container-audit 2 installs  https://skills.sh/pavlov-pablo/cybersecurity-skills/container-audit
 94  gamerytzombie306-alt/devcore@container-audit 2 installs  https://skills.sh/gamerytzombie306-alt/devcore/container-audit
 95  cesarbqz/platform-skills@container-security 2 installs  https://skills.sh/cesarbqz/platform-skills/container-security
 96  0xzahed/antigravity-skills@container-security 2 installs  https://skills.sh/0xzahed/antigravity-skills/container-security
 97  harmitx7/tribunal-kit@containerization-pro 2 installs  https://skills.sh/harmitx7/tribunal-kit/containerization-pro
 98  akarazhev/crypto-scout-mq@container-security 1 install  https://skills.sh/akarazhev/crypto-scout-mq/container-security
 99  magh97/opencode-skills@infrastructure-security 7 installs  https://skills.sh/magh97/opencode-skills/infrastructure-security
100  aws-samples/sample-apex-skills@ecs-modernize 7 installs  https://skills.sh/aws-samples/sample-apex-skills/ecs-modernize
```

| Result       | Candidate                             | Disposition        | Reason                                                 |
| ------------ | ------------------------------------- | ------------------ | ------------------------------------------------------ |
| 24           | `qusaqehiv50/agent-skills-kit@docker` | source unavailable | The source repository returned HTTP 404 on 2026-12-22. |
| 1–23, 25–100 | 99 results                            | below threshold    | Displayed install count is under 1K.                   |

### Query: docker security hardening

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:46Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find docker security hardening
  1  authegg/agent-skills@docker-security-hardening 4 installs  https://skills.sh/authegg/agent-skills/docker-security-hardening
  2  skills.volces.com@Docker Security Hardening Tool 1 install  https://skills.sh/skills.volces.com/toolweb-docker-hardening
  3  jcorpac/ai-skills-library@ops-docker-security-hardening 1 install  https://skills.sh/jcorpac/ai-skills-library/ops-docker-security-hardening
  4  kathleenoh639/docker-security-audit-mcp-code-review-kit@docker-security-audit 4.3K installs  https://skills.sh/kathleenoh639/docker-security-audit-mcp-code-review-kit/docker-security-audit
  5  backtrack68/cloudflare-custom-hostnames-cloudflare-ssl-saas-kit@docker-security-audit 3.2K installs  https://skills.sh/backtrack68/cloudflare-custom-hostnames-cloudflare-ssl-saas-kit/docker-security-audit
  6  nvidia/skills@nemoclaw-user-deploy-remote 811 installs  https://skills.sh/nvidia/skills/nemoclaw-user-deploy-remote
  7  patricio0312rev/skills@dockerfile-optimizer 575 installs  https://skills.sh/patricio0312rev/skills/dockerfile-optimizer
  8  thebushidocollective/han@docker-compose-production 499 installs  https://skills.sh/thebushidocollective/han/docker-compose-production
  9  pproenca/dot-skills@dockerfile-optimise 382 installs  https://skills.sh/pproenca/dot-skills/dockerfile-optimise
 10  briiirussell/cybersecurity-skills@container-audit 573 installs  https://skills.sh/briiirussell/cybersecurity-skills/container-audit
 11  bagelhole/devops-security-agent-skills@container-hardening 572 installs  https://skills.sh/bagelhole/devops-security-agent-skills/container-hardening
 12  jahrome907/minecraft-agent-skills@minecraft-server-admin 408 installs  https://skills.sh/jahrome907/minecraft-agent-skills/minecraft-server-admin
 13  bagelhole/devops-security-agent-skills@openclaw-deployment-hardening 387 installs  https://skills.sh/bagelhole/devops-security-agent-skills/openclaw-deployment-hardening
 14  full-stack-skills/docker-skills@docker-security 138 installs  https://skills.sh/full-stack-skills/docker-skills/docker-security
 15  duck4nh/antigravity-kit@docker-expert 46 installs  https://skills.sh/duck4nh/antigravity-kit/docker-expert
 16  weisser-dev/awesome-opencode@docker-optimize 36 installs  https://skills.sh/weisser-dev/awesome-opencode/docker-optimize
 17  pluginagentmarketplace/custom-plugin-docker@docker-security 34 installs  https://skills.sh/pluginagentmarketplace/custom-plugin-docker/docker-security
 18  julianobarbosa/claude-code-skills@container-security 67 installs  https://skills.sh/julianobarbosa/claude-code-skills/container-security
 19  laurigates/claude-plugins@container-development 60 installs  https://skills.sh/laurigates/claude-plugins/container-development
 20  melumuccu/ai@docker-expert 30 installs  https://skills.sh/melumuccu/ai/docker-expert
 21  kalshamsi/claude-security-skills@docker-scout-scanner 30 installs  https://skills.sh/kalshamsi/claude-security-skills/docker-scout-scanner
 22  jgamaraalv/ts-dev-kit@docker 29 installs  https://skills.sh/jgamaraalv/ts-dev-kit/docker
 23  alphaonedev/openclaw-graph@linux-docker 57 installs  https://skills.sh/alphaonedev/openclaw-graph/linux-docker
 24  cin12211/orca-q@docker-expert 27 installs  https://skills.sh/cin12211/orca-q/docker-expert
 25  omer-metin/skills-for-antigravity@docker-containerization 24 installs  https://skills.sh/omer-metin/skills-for-antigravity/docker-containerization
 26  cosmicstack-labs/mercury-agent-skills@docker-patterns 22 installs  https://skills.sh/cosmicstack-labs/mercury-agent-skills/docker-patterns
 27  promovaweb/specsfy@specsfy-specialist-delivery 42 installs  https://skills.sh/promovaweb/specsfy/specsfy-specialist-delivery
 28  yldgio/codereview-skills@docker 20 installs  https://skills.sh/yldgio/codereview-skills/docker
 29  promptingcompany/nv-skills@nemoclaw-user-deploy-remote 39 installs  https://skills.sh/promptingcompany/nv-skills/nemoclaw-user-deploy-remote
 30  mountain-beaver/vps-forge@vps-forge 37 installs  https://skills.sh/mountain-beaver/vps-forge/vps-forge
 31  mgiovani/ai-arsenal@docker-init 18 installs  https://skills.sh/mgiovani/ai-arsenal/docker-init
 32  obeone/claude-skills@dockerfile-best-practices 18 installs  https://skills.sh/obeone/claude-skills/dockerfile-best-practices
 33  vstorm-co/production-stack-skills@production-docker 35 installs  https://skills.sh/vstorm-co/production-stack-skills/production-docker
 34  jinsyin/skills@devops-best-practices 34 installs  https://skills.sh/jinsyin/skills/devops-best-practices
 35  smithery.ai@docker-expert 17 installs  https://skills.sh/smithery.ai/docker-expert
 36  melodic-software/claude-code-plugins@container-security 33 installs  https://skills.sh/melodic-software/claude-code-plugins/container-security
 37  cosmix/loom@loom-docker 32 installs  https://skills.sh/cosmix/loom/loom-docker
 38  cornjebus/security-analyzer@security-analyzer 15 installs  https://skills.sh/cornjebus/security-analyzer/security-analyzer
 39  aikusan/minecraft-agent-skills-bundle@minecraft-server-admin 27 installs  https://skills.sh/aikusan/minecraft-agent-skills-bundle/minecraft-server-admin
 40  adarsh0044321/core-agent-skills@docker-expert 12 installs  https://skills.sh/adarsh0044321/core-agent-skills/docker-expert
 41  full-statck-skills/docker-skills@docker-security 11 installs  https://skills.sh/full-statck-skills/docker-skills/docker-security
 42  1mangesh1/dev-skills-collection@security-hardening 11 installs  https://skills.sh/1mangesh1/dev-skills-collection/security-hardening
 43  hainamchung/agent-assistant@docker-expert 11 installs  https://skills.sh/hainamchung/agent-assistant/docker-expert
 44  skills.volces.com@docker-development 11 installs  https://skills.sh/skills.volces.com/docker-development
 45  1mangesh1/dev-skills-collection@docker-helper 10 installs  https://skills.sh/1mangesh1/dev-skills-collection/docker-helper
 46  matteocervelli/llms@docker-audit 10 installs  https://skills.sh/matteocervelli/llms/docker-audit
 47  nvidia/nemoclaw@nemoclaw-user-deploy-remote 2 installs  https://skills.sh/nvidia/nemoclaw/nemoclaw-user-deploy-remote
 48  nvidia/nemoclaw@nemoclaw-deploy-remote 2 installs  https://skills.sh/nvidia/nemoclaw/nemoclaw-deploy-remote
 49  brianpumarica/monorepo-skill@docker-hardening 9 installs  https://skills.sh/brianpumarica/monorepo-skill/docker-hardening
 50  founderjourney/claude-skills@devops-pathfinders 17 installs  https://skills.sh/founderjourney/claude-skills/devops-pathfinders
 51  agent-skills-hub/agent-skills-hub@docker-expert 8 installs  https://skills.sh/agent-skills-hub/agent-skills-hub/docker-expert
 52  spardutti/claude-skills@docker-best-practices 8 installs  https://skills.sh/spardutti/claude-skills/docker-best-practices
 53  monkey1sai/openai-cli@dockerfile-optimizer 8 installs  https://skills.sh/monkey1sai/openai-cli/dockerfile-optimizer
 54  ericrisco/rsc-harness@docker 8 installs  https://skills.sh/ericrisco/rsc-harness/docker
 55  dancan254/spring-boot-skills@devops-scaffold 14 installs  https://skills.sh/dancan254/spring-boot-skills/devops-scaffold
 56  rightcodehere/skills@rc-docker 13 installs  https://skills.sh/rightcodehere/skills/rc-docker
 57  rubencr14/agent-skills@cybersecurity 13 installs  https://skills.sh/rubencr14/agent-skills/cybersecurity
 58  dokhacgiakhoa/agent-skills-4-vibe-coding-cli@docker-expert 6 installs  https://skills.sh/dokhacgiakhoa/agent-skills-4-vibe-coding-cli/docker-expert
 59  claudiodearaujo/therapist-platform@docker-expert 6 installs  https://skills.sh/claudiodearaujo/therapist-platform/docker-expert
 60  hack23/riksdagsmonitor@Containerization for Agentic Workflows 11 installs  https://skills.sh/hack23/riksdagsmonitor/containerization-for-agentic-workflows
 61  armanzeroeight/fastagent-plugins@image-security-scanner 11 installs  https://skills.sh/armanzeroeight/fastagent-plugins/image-security-scanner
 62  julianobarbosa/claude-code-skills@container-security-skill 10 installs  https://skills.sh/julianobarbosa/claude-code-skills/container-security-skill
 63  joabgonzalez/ai-agents-skills@docker 5 installs  https://skills.sh/joabgonzalez/ai-agents-skills/docker
 64  dykyi-roman/awesome-claude-code@docker-security-knowledge 5 installs  https://skills.sh/dykyi-roman/awesome-claude-code/docker-security-knowledge
 65  bigpapicb/universal-claude-skills@docker-setup 5 installs  https://skills.sh/bigpapicb/universal-claude-skills/docker-setup
 66  xfstudio/skills@docker-expert 5 installs  https://skills.sh/xfstudio/skills/docker-expert
 67  vicmuchina/opencode-windows-setup@docker-expert 5 installs  https://skills.sh/vicmuchina/opencode-windows-setup/docker-expert
 68  lev-os/agents@docker-expert 5 installs  https://skills.sh/lev-os/agents/docker-expert
 69  sebas-aikon-intelligence/antigravity-awesome-skills@docker-expert 5 installs  https://skills.sh/sebas-aikon-intelligence/antigravity-awesome-skills/docker-expert
 70  applied-artificial-intelligence/claude-code-toolkit@docker-optimization 5 installs  https://skills.sh/applied-artificial-intelligence/claude-code-toolkit/docker-optimization
 71  jakesterns/agent-skills@docker-hardening 5 installs  https://skills.sh/jakesterns/agent-skills/docker-hardening
 72  thelobbi/claude@ubuntu-deployment 9 installs  https://skills.sh/thelobbi/claude/ubuntu-deployment
 73  1mangesh1/dev-skills-collection@containerization-best-practices 9 installs  https://skills.sh/1mangesh1/dev-skills-collection/containerization-best-practices
 74  1mangesh1/dev-skills-collection@nginx 8 installs  https://skills.sh/1mangesh1/dev-skills-collection/nginx
 75  daaain/skills@devcontainer-security 8 installs  https://skills.sh/daaain/skills/devcontainer-security
 76  removal-suites-usc-looked.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/removal-suites-usc-looked.trycloudflare.com/docker-security-audit
 77  mysterious-deborah-sunshine-barn.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/mysterious-deborah-sunshine-barn.trycloudflare.com/docker-security-audit
 78  positions-camping-capitol-helping.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/positions-camping-capitol-helping.trycloudflare.com/docker-security-audit
 79  tomato-remaining-production-chips.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/tomato-remaining-production-chips.trycloudflare.com/docker-security-audit
 80  chancellor-charter-youth-western.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/chancellor-charter-youth-western.trycloudflare.com/docker-security-audit
 81  accommodate-titanium-managing-consistent.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/accommodate-titanium-managing-consistent.trycloudflare.com/docker-security-audit
 82  valves-harbour-skip-innovative.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/valves-harbour-skip-innovative.trycloudflare.com/docker-security-audit
 83  camel-introduced-newman-institutional.trycloudflare.com@docker-security-audit 4 installs  https://skills.sh/camel-introduced-newman-institutional.trycloudflare.com/docker-security-audit
 84  lgbarn/shipyard@security-audit 4 installs  https://skills.sh/lgbarn/shipyard/security-audit
 85  san-npm/skills-ws@docker-production 4 installs  https://skills.sh/san-npm/skills-ws/docker-production
 86  yldgio/anomalyco@docker 4 installs  https://skills.sh/yldgio/anomalyco/docker
 87  eliasoulkadi/shokunin@docker 4 installs  https://skills.sh/eliasoulkadi/shokunin/docker
 88  odjaramillo/custom-rules@docker-expert 4 installs  https://skills.sh/odjaramillo/custom-rules/docker-expert
 89  jarmen423/skills@docker-expert 4 installs  https://skills.sh/jarmen423/skills/docker-expert
 90  automindtechnologie-jpg/ultimate-skill.md@docker-expert 4 installs  https://skills.sh/automindtechnologie-jpg/ultimate-skill.md/docker-expert
 91  sagargupta16/claude-skills@docker-deploy 4 installs  https://skills.sh/sagargupta16/claude-skills/docker-deploy
 92  smithery.ai@docker-containerization 4 installs  https://skills.sh/smithery.ai/docker-containerization
 93  openclaw/skills@security-monitor 4 installs  https://skills.sh/openclaw/skills/security-monitor
 94  clawhub.ai@docker 4 installs  https://skills.sh/clawhub.ai/docker
 95  dongju93/skills@docker-authoring 3 installs  https://skills.sh/dongju93/skills/docker-authoring
 96  atc-net/atc-agentic-toolkit@docker-conventions 3 installs  https://skills.sh/atc-net/atc-agentic-toolkit/docker-conventions
 97  joogy06/agent-foundry@docker-security 3 installs  https://skills.sh/joogy06/agent-foundry/docker-security
 98  luissambrano/antigravity-config@docker-pro 3 installs  https://skills.sh/luissambrano/antigravity-config/docker-pro
 99  adrj/agents-ai-skills-for-opencode@docker-optimize 3 installs  https://skills.sh/adrj/agents-ai-skills-for-opencode/docker-optimize
100  aiskillstore/marketplace@docker-k8s 3 installs  https://skills.sh/aiskillstore/marketplace/docker-k8s
```

| Result     | Candidate                                                                               | Disposition        | Reason                                                 |
| ---------- | --------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------ |
| 4          | `kathleenoh639/docker-security-audit-mcp-code-review-kit@docker-security-audit`         | source unavailable | The source repository returned HTTP 404 on 2026-12-22. |
| 5          | `backtrack68/cloudflare-custom-hostnames-cloudflare-ssl-saas-kit@docker-security-audit` | source unavailable | The source repository returned HTTP 404 on 2026-12-22. |
| 1–3, 6–100 | 98 results                                                                              | below threshold    | Displayed install count is under 1K.                   |

## PR 55: GitHub Actions bumps and workflow reviews

**Original decision (2026-12-22):** Installed `github-actions-hardening`, chosen from the second query, which was run after QA-FUQA135-4. Candidates logged: `goldenwing-360/claude-security-skills` (26), `dayanruben/agent-skills` (21), `securityfortech/hacking-skills` (46, offensive), `github/awesome-copilot@github-actions-hardening` (4.1K), `guadalupedelacruz2748/ux-resend-kit@github-actions-hardening` (3.7K).

**Corrections:**

- The original log said the first query surfaced nothing above the gate. That was wrong. Both queries return `github/awesome-copilot@github-actions-hardening`, the installed skill.
- The first query also returns Sentry's `gha-security-review`, assessed separately below on its scope.
- Both queries return `superagent-ai/skills@ci-cd-security`, a defensive workflow scanner that the original log did not mention. It is pending review and not installed.

### Query: github actions security

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:58Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find github actions security
  1  goldenwing-360/claude-security-skills@github-actions-security 26 installs  https://skills.sh/goldenwing-360/claude-security-skills/github-actions-security
  2  dayanruben/agent-skills@github-actions-security 21 installs  https://skills.sh/dayanruben/agent-skills/github-actions-security
  3  securityfortech/hacking-skills@github-actions-script-injection 46 installs  https://skills.sh/securityfortech/hacking-skills/github-actions-script-injection
  4  securityfortech/hacking-skills@github-actions-cache-poisoning 46 installs  https://skills.sh/securityfortech/hacking-skills/github-actions-cache-poisoning
  5  konstruktoid/agent-instructions-skills@github-actions-security 5 installs  https://skills.sh/konstruktoid/agent-instructions-skills/github-actions-security
  6  agentpatterns-ai/skills@audit-github-actions-security 4 installs  https://skills.sh/agentpatterns-ai/skills/audit-github-actions-security
  7  security-talent/bugskill-ai@github-actions-script-injection 5 installs  https://skills.sh/security-talent/bugskill-ai/github-actions-script-injection
  8  security-talent/bugskill-ai@github-actions-cache-poisoning 5 installs  https://skills.sh/security-talent/bugskill-ai/github-actions-cache-poisoning
  9  microsoft/azure-skills@azure-compliance 933K installs  https://skills.sh/microsoft/azure-skills/azure-compliance
 10  open.feishu.cn@lark-shared 1M installs  https://skills.sh/open.feishu.cn/lark-shared
 11  mattpocock/skills@git-guardrails-claude-code 643.2K installs  https://skills.sh/mattpocock/skills/git-guardrails-claude-code
 12  superagent-ai/skills@ci-cd-security 47.9K installs  https://skills.sh/superagent-ai/skills/ci-cd-security
 13  samber/cc-skills-golang@golang-continuous-integration 43.2K installs  https://skills.sh/samber/cc-skills-golang/golang-continuous-integration
 14  github/awesome-copilot@github-actions-hardening 4.1K installs  https://skills.sh/github/awesome-copilot/github-actions-hardening
 15  getsentry/skills@gha-security-review 5.5K installs  https://skills.sh/getsentry/skills/gha-security-review
 16  usestrix/strix@ci-security-scanning-with-strix 24.3K installs  https://skills.sh/usestrix/strix/ci-security-scanning-with-strix
 17  semgrep/skills@code-security 3.3K installs  https://skills.sh/semgrep/skills/code-security
 18  yogurtharbour7092/mcp-claude-kit@claude-code-review 13K installs  https://skills.sh/yogurtharbour7092/mcp-claude-kit/claude-code-review
 19  github/awesome-copilot@codeql 2K installs  https://skills.sh/github/awesome-copilot/codeql
 20  trailofbits/skills@agentic-actions-auditor 8.9K installs  https://skills.sh/trailofbits/skills/agentic-actions-auditor
 21  mcollina/skills@octocat 1.5K installs  https://skills.sh/mcollina/skills/octocat
 22  alirezarezvani/claude-skills@security-guidance 613 installs  https://skills.sh/alirezarezvani/claude-skills/security-guidance
 23  webmaxru/web-ai-agent-skills@github-agentic-workflows 550 installs  https://skills.sh/webmaxru/web-ai-agent-skills/github-agentic-workflows
 24  google-gemini/gemini-cli@critique 196 installs  https://skills.sh/google-gemini/gemini-cli/critique
 25  superagent-ai/skills@repo-security-posture 897 installs  https://skills.sh/superagent-ai/skills/repo-security-posture
 26  elementalsouls/claude-bughunter@hunt-cicd 867 installs  https://skills.sh/elementalsouls/claude-bughunter/hunt-cicd
 27  ilteoood/harness@codeql 692 installs  https://skills.sh/ilteoood/harness/codeql
 28  martinholovsky/claude-skills-generator@cicd-expert 657 installs  https://skills.sh/martinholovsky/claude-skills-generator/cicd-expert
 29  davila7/claude-code-templates@github-actions-creator 211 installs  https://skills.sh/davila7/claude-code-templates/github-actions-creator
 30  curiositech/some_claude_skills@github-actions-pipeline-builder 209 installs  https://skills.sh/curiositech/some_claude_skills/github-actions-pipeline-builder
 31  uinaf/agent-skills@gh-setup 412 installs  https://skills.sh/uinaf/agent-skills/gh-setup
 32  ahmedasmar/devops-claude-skills@ci-cd 375 installs  https://skills.sh/ahmedasmar/devops-claude-skills/ci-cd
 33  sickn33/agentic-awesome-skills@cicd-automation-workflow-automate 332 installs  https://skills.sh/sickn33/agentic-awesome-skills/cicd-automation-workflow-automate
 34  cin12211/orca-q@github-actions-expert 147 installs  https://skills.sh/cin12211/orca-q/github-actions-expert
 35  hack23/homepage@github-actions-cicd 142 installs  https://skills.sh/hack23/homepage/github-actions-cicd
 36  microsoftdocs/agent-skills@azure-artifacts 228 installs  https://skills.sh/microsoftdocs/agent-skills/azure-artifacts
 37  microsoftdocs/agent-skills@azure-container-instances 225 installs  https://skills.sh/microsoftdocs/agent-skills/azure-container-instances
 38  briiirussell/cybersecurity-skills@cicd-security 202 installs  https://skills.sh/briiirussell/cybersecurity-skills/cicd-security
 39  bretfisher/skills@github-actions-workflow-pro 100 installs  https://skills.sh/bretfisher/skills/github-actions-workflow-pro
 40  mukul975/anthropic-cybersecurity-skills@integrating-sast-into-github-actions-pipeline 183 installs  https://skills.sh/mukul975/anthropic-cybersecurity-skills/integrating-sast-into-github-actions-pipeline
 41  oimiragieo/agent-studio@github-mcp 84 installs  https://skills.sh/oimiragieo/agent-studio/github-mcp
 42  usestrix/strix@strix-ci-setup 137 installs  https://skills.sh/usestrix/strix/strix-ci-setup
 43  vtmocanu/skills@cicd-expert 136 installs  https://skills.sh/vtmocanu/skills/cicd-expert
 44  lee-to/ai-factory@aif-ci 122 installs  https://skills.sh/lee-to/ai-factory/aif-ci
 45  full-stack-skills/docker-skills@docker-scout 119 installs  https://skills.sh/full-stack-skills/docker-skills/docker-scout
 46  julianobarbosa/claude-code-skills@managing-infra 117 installs  https://skills.sh/julianobarbosa/claude-code-skills/managing-infra
 47  ariga/atlas@atlas-action 116 installs  https://skills.sh/ariga/atlas/atlas-action
 48  anmolnagpal/devops-skills@github-actions 58 installs  https://skills.sh/anmolnagpal/devops-skills/github-actions
 49  trilwu/secskills@auditing-supply-chain 114 installs  https://skills.sh/trilwu/secskills/auditing-supply-chain
 50  shipshitdev/skills@github-actions-author 56 installs  https://skills.sh/shipshitdev/skills/github-actions-author
 51  community-access/accessibility-agents@github-hub 54 installs  https://skills.sh/community-access/accessibility-agents/github-hub
 52  trilwu/secskills@abusing-ci-cd-oidc 99 installs  https://skills.sh/trilwu/secskills/abusing-ci-cd-oidc
 53  dhanesh/agent-skills@security-posture-audit 48 installs  https://skills.sh/dhanesh/agent-skills/security-posture-audit
 54  smartworldarafath/rea_skill@offensive-cicd-pipeline 90 installs  https://skills.sh/smartworldarafath/rea_skill/offensive-cicd-pipeline
 55  ancoleman/ai-design-components@writing-github-actions 90 installs  https://skills.sh/ancoleman/ai-design-components/writing-github-actions
 56  gadievron/raptor@github-archive 44 installs  https://skills.sh/gadievron/raptor/github-archive
 57  sickn33/agentic-awesome-skills@gha-security-review 84 installs  https://skills.sh/sickn33/agentic-awesome-skills/gha-security-review
 58  cedanl/.github@actions-ci 40 installs  https://skills.sh/cedanl/.github/actions-ci
 59  luisurrutia/skills@github-actions 38 installs  https://skills.sh/luisurrutia/skills/github-actions
 60  ancoleman/ai-design-components@building-ci-pipelines 75 installs  https://skills.sh/ancoleman/ai-design-components/building-ci-pipelines
 61  nesnilnehc/ai-cortex@generate-github-workflow 73 installs  https://skills.sh/nesnilnehc/ai-cortex/generate-github-workflow
 62  samhvw8/dot-claude@infra-engineer 73 installs  https://skills.sh/samhvw8/dot-claude/infra-engineer
 63  giuseppe-trisciuoglio/developer-kit@aws-cloudformation-task-ecs-deploy-gh 68 installs  https://skills.sh/giuseppe-trisciuoglio/developer-kit/aws-cloudformation-task-ecs-deploy-gh
 64  bretfisher/skills@gha-audit 67 installs  https://skills.sh/bretfisher/skills/gha-audit
 65  github/actions-migrations-via-copilot@reusable-workflow-patterns 13 installs  https://skills.sh/github/actions-migrations-via-copilot/reusable-workflow-patterns
 66  duck4nh/antigravity-kit@github-actions-expert 31 installs  https://skills.sh/duck4nh/antigravity-kit/github-actions-expert
 67  antfu/skills@antfu-repo-security 59 installs  https://skills.sh/antfu/skills/antfu-repo-security
 68  vinayaklatthe/microsoft-security-skills@entra-workload-identity 59 installs  https://skills.sh/vinayaklatthe/microsoft-security-skills/entra-workload-identity
 69  laurigates/claude-plugins@configure-reusable-workflows 57 installs  https://skills.sh/laurigates/claude-plugins/configure-reusable-workflows
 70  notharshhaa/devops-skills@pipeline-review 57 installs  https://skills.sh/notharshhaa/devops-skills/pipeline-review
 71  zebbern/claude-code-guide@playwright-skill 55 installs  https://skills.sh/zebbern/claude-code-guide/playwright-skill
 72  github/actions-migrations-via-copilot@migration-core 11 installs  https://skills.sh/github/actions-migrations-via-copilot/migration-core
 73  vinayaklatthe/microsoft-security-skills@iac-security 54 installs  https://skills.sh/vinayaklatthe/microsoft-security-skills/iac-security
 74  el-feo/ai-context@github-actions 26 installs  https://skills.sh/el-feo/ai-context/github-actions
 75  cosmix/loom@loom-ci-cd 46 installs  https://skills.sh/cosmix/loom/loom-ci-cd
 76  simota/agent-skills@pipe 46 installs  https://skills.sh/simota/agent-skills/pipe
 77  mrt0x/bug-bounty-agent-skills@hunt-cicd 45 installs  https://skills.sh/mrt0x/bug-bounty-agent-skills/hunt-cicd
 78  promovaweb/specsfy@specsfy-specialist-delivery 42 installs  https://skills.sh/promovaweb/specsfy/specsfy-specialist-delivery
 79  iron-ham/claude-deep-review@deep-review 38 installs  https://skills.sh/iron-ham/claude-deep-review/deep-review
 80  vamseeachanta/workspace-hub@github-workflow 19 installs  https://skills.sh/vamseeachanta/workspace-hub/github-workflow
 81  arjunprabhulal/devops-skills@ci-pipelines 35 installs  https://skills.sh/arjunprabhulal/devops-skills/ci-pipelines
 82  awarexone/agentic-bug-hunter@cicd-security 34 installs  https://skills.sh/awarexone/agentic-bug-hunter/cicd-security
 83  rmyndharis/antigravity-skills@cicd-automation-workflow-automate 34 installs  https://skills.sh/rmyndharis/antigravity-skills/cicd-automation-workflow-automate
 84  jeffabailey/skills@review-security 33 installs  https://skills.sh/jeffabailey/skills/review-security
 85  nvidia/elements@agent-dependencies 6 installs  https://skills.sh/nvidia/elements/agent-dependencies
 86  kalshamsi/claude-security-skills@devsecops-pipeline 29 installs  https://skills.sh/kalshamsi/claude-security-skills/devsecops-pipeline
 87  deepspacecartel/skills@github-actions 14 installs  https://skills.sh/deepspacecartel/skills/github-actions
 88  jeffabailey/skills-architecture@review-security 27 installs  https://skills.sh/jeffabailey/skills-architecture/review-security
 89  xixu-me/skills@github-actions-docs 13 installs  https://skills.sh/xixu-me/skills/github-actions-docs
 90  jeremylongshore/tons-of-skills-marketplace@gh-actions-validator 26 installs  https://skills.sh/jeremylongshore/tons-of-skills-marketplace/gh-actions-validator
 91  mralaminahamed/wp-dev-skills@wp-coding-standards 25 installs  https://skills.sh/mralaminahamed/wp-dev-skills/wp-coding-standards
 92  dancan254/spring-boot-skills@security-hardening 12 installs  https://skills.sh/dancan254/spring-boot-skills/security-hardening
 93  hack23/riksdagsmonitor@github-actions-workflows 12 installs  https://skills.sh/hack23/riksdagsmonitor/github-actions-workflows
 94  enuno/claude-command-and-control@github-actions-reference 12 installs  https://skills.sh/enuno/claude-command-and-control/github-actions-reference
 95  afu-it/security-for-vibecoders@ci-security-gates 22 installs  https://skills.sh/afu-it/security-for-vibecoders/ci-security-gates
 96  yuwen-cool/actions-speedup@actions-speedup 11 installs  https://skills.sh/yuwen-cool/actions-speedup/actions-speedup
 97  ghosttypes/ff-5mp-api-ts@github-actions 11 installs  https://skills.sh/ghosttypes/ff-5mp-api-ts/github-actions
 98  retlehs/gh-actions@gh-actions 21 installs  https://skills.sh/retlehs/gh-actions/gh-actions
 99  solanabr/auditor-skill@auditor-skill 20 installs  https://skills.sh/solanabr/auditor-skill/auditor-skill
100  meisijiya/skills@gha-security-review 20 installs  https://skills.sh/meisijiya/skills/gha-security-review
```

| Result      | Candidate                                               | Disposition        | Reason                                                                                                                                                                               |
| ----------- | ------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 9           | `microsoft/azure-skills@azure-compliance`               | scope mismatch     | Audits Azure resources with `azqr`. It does not review workflow files.                                                                                                               |
| 10          | `open.feishu.cn@lark-shared`                            | source unavailable | The identifier names a host, not a GitHub repository. Its skills.sh page returned HTTP 404 at 13:12Z.                                                                                |
| 11          | `mattpocock/skills@git-guardrails-claude-code`          | scope mismatch     | Installs local Claude Code hooks that block risky Git commands. It does not review workflow files.                                                                                   |
| 12          | `superagent-ai/skills@ci-cd-security`                   | pending review     | Defensive scanner for workflow YAML (MIT). Directly relevant, but its reputation and shipped files are not vetted. The installed `github-actions-hardening` covers the current need. |
| 13          | `samber/cc-skills-golang@golang-continuous-integration` | scope mismatch     | Configures CI for Go projects. It does not review this repository's workflows.                                                                                                       |
| 14          | `github/awesome-copilot@github-actions-hardening`       | already installed  | Selected from `github actions hardening` #1 and installed before this re-run. See the [registry entry](skill-registry.md#github-actions-hardening).                                  |
| 15          | `getsentry/skills@gha-security-review`                  | scope mismatch     | Reports only flaws that an outside attacker without write access can exploit, and says not to flag first-party action tags. PR #55 needed a broader hardening review.                |
| 16          | `usestrix/strix@ci-security-scanning-with-strix`        | scope mismatch     | Adds the Strix AI penetration test to CI. It does not review existing workflow files.                                                                                                |
| 17          | `semgrep/skills@code-security`                          | scope mismatch     | General secure-coding rules. One of its 28 rule categories covers Actions script injection and version pinning, which is narrower than the workflow review PR #55 needed.            |
| 18          | `yogurtharbour7092/mcp-claude-kit@claude-code-review`   | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                                               |
| 19          | `github/awesome-copilot@codeql`                         | scope mismatch     | Sets up CodeQL code scanning. It does not review other workflows or action bumps.                                                                                                    |
| 20          | `trailofbits/skills@agentic-actions-auditor`            | scope mismatch     | Audits workflows that run AI agents. No file under `.github/` in this repository names Claude, Gemini, Codex or OpenAI.                                                              |
| 21          | `mcollina/skills@octocat`                               | scope mismatch     | Runs Git and GitHub operations through `gh`. It does not review workflow security.                                                                                                   |
| 1–8, 22–100 | 87 results                                              | below threshold    | Displayed install count is under 1K.                                                                                                                                                 |

### Query: github actions hardening

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:55Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find github actions hardening
  1  github/awesome-copilot@github-actions-hardening 4.1K installs  https://skills.sh/github/awesome-copilot/github-actions-hardening
  2  guadalupedelacruz2748/ux-resend-kit@github-actions-hardening 3.7K installs  https://skills.sh/guadalupedelacruz2748/ux-resend-kit/github-actions-hardening
  3  sb-dev/narrative-production-skills@github-actions-hardening 6 installs  https://skills.sh/sb-dev/narrative-production-skills/github-actions-hardening
  4  sentenz/skills@github-actions-hardening 2 installs  https://skills.sh/sentenz/skills/github-actions-hardening
  5  rjstone/github-ninja-plugin@github-actions-hardening 2 installs  https://skills.sh/rjstone/github-ninja-plugin/github-actions-hardening
  6  kasuken/dotcraft@github-actions-hardening 2 installs  https://skills.sh/kasuken/dotcraft/github-actions-hardening
  7  skillmarkdown-net/skills@github-actions-hardening 1 install  https://skills.sh/skillmarkdown-net/skills/github-actions-hardening
  8  skills.volces.com@github-actions-workflow-hardening-audit 3 installs  https://skills.sh/skills.volces.com/github-actions-workflow-hardening-audit
  9  aibot88/sec_skill_store@github-actions-security-hardening 1 install  https://skills.sh/aibot88/sec_skill_store/github-actions-security-hardening
 10  skills.volces.com@github-actions-oidc-hardening-audit 1 install  https://skills.sh/skills.volces.com/github-actions-oidc-hardening-audit
 11  skills.volces.com@github-actions-cache-hardening-audit 1 install  https://skills.sh/skills.volces.com/github-actions-cache-hardening-audit
 12  rsclarke/amp-skills@hardening-github-actions 1 install  https://skills.sh/rsclarke/amp-skills/hardening-github-actions
 13  superagent-ai/skills@ci-cd-security 47.9K installs  https://skills.sh/superagent-ai/skills/ci-cd-security
 14  superagent-ai/skills@repo-security-posture 897 installs  https://skills.sh/superagent-ai/skills/repo-security-posture
 15  uinaf/agent-skills@gh-setup 412 installs  https://skills.sh/uinaf/agent-skills/gh-setup
 16  mukul975/anthropic-cybersecurity-skills@securing-github-actions-workflows 257 installs  https://skills.sh/mukul975/anthropic-cybersecurity-skills/securing-github-actions-workflows
 17  mukul975/anthropic-cybersecurity-skills@detecting-supply-chain-attacks-in-ci-cd 167 installs  https://skills.sh/mukul975/anthropic-cybersecurity-skills/detecting-supply-chain-attacks-in-ci-cd
 18  vtmocanu/skills@cicd-expert 136 installs  https://skills.sh/vtmocanu/skills/cicd-expert
 19  anmolnagpal/devops-skills@github-actions 58 installs  https://skills.sh/anmolnagpal/devops-skills/github-actions
 20  trilwu/secskills@auditing-supply-chain 114 installs  https://skills.sh/trilwu/secskills/auditing-supply-chain
 21  paldom/python-skills@python-ci 102 installs  https://skills.sh/paldom/python-skills/python-ci
 22  samber/developer-platform-skills@github-action-offering 45 installs  https://skills.sh/samber/developer-platform-skills/github-action-offering
 23  alterlab-ieu/alterlab-academic-skills@alterlab-link-health 69 installs  https://skills.sh/alterlab-ieu/alterlab-academic-skills/alterlab-link-health
 24  vinayaklatthe/microsoft-security-skills@entra-workload-identity 59 installs  https://skills.sh/vinayaklatthe/microsoft-security-skills/entra-workload-identity
 25  vinayaklatthe/microsoft-security-skills@iac-security 54 installs  https://skills.sh/vinayaklatthe/microsoft-security-skills/iac-security
 26  faqndo97/ai-skills@kamal-deployment 51 installs  https://skills.sh/faqndo97/ai-skills/kamal-deployment
 27  simota/agent-skills@pipe 46 installs  https://skills.sh/simota/agent-skills/pipe
 28  promovaweb/specsfy@specsfy-specialist-delivery 42 installs  https://skills.sh/promovaweb/specsfy/specsfy-specialist-delivery
 29  dayanruben/agent-skills@github-actions-security 21 installs  https://skills.sh/dayanruben/agent-skills/github-actions-security
 30  deepspacecartel/skills@github-actions 14 installs  https://skills.sh/deepspacecartel/skills/github-actions
 31  afu-it/security-for-vibecoders@ci-security-gates 22 installs  https://skills.sh/afu-it/security-for-vibecoders/ci-security-gates
 32  bateau84/skills@github-workflow 11 installs  https://skills.sh/bateau84/skills/github-workflow
 33  bateau84/skills@github-action 11 installs  https://skills.sh/bateau84/skills/github-action
 34  habitat-thinking/ai-literacy-superpowers@github-actions-supply-chain 9 installs  https://skills.sh/habitat-thinking/ai-literacy-superpowers/github-actions-supply-chain
 35  nick2bad4u/codex-skills@github-actions-workflow-maintenance 9 installs  https://skills.sh/nick2bad4u/codex-skills/github-actions-workflow-maintenance
 36  dancan254/spring-boot-skills@devops-scaffold 14 installs  https://skills.sh/dancan254/spring-boot-skills/devops-scaffold
 37  dancan254/spring-boot-skills@security-hardening 12 installs  https://skills.sh/dancan254/spring-boot-skills/security-hardening
 38  arash77/github-actions-skill@github-actions-hardened 6 installs  https://skills.sh/arash77/github-actions-skill/github-actions-hardened
 39  0avi/skills@ci-cd-developer 11 installs  https://skills.sh/0avi/skills/ci-cd-developer
 40  amritmalla/claude-full-stack-2.0@github-actions-pipeline-hardened 5 installs  https://skills.sh/amritmalla/claude-full-stack-2.0/github-actions-pipeline-hardened
 41  thelobbi/claude@actions-authoring 5 installs  https://skills.sh/thelobbi/claude/actions-authoring
 42  ericrisco/rsc-harness@bash-scripting 9 installs  https://skills.sh/ericrisco/rsc-harness/bash-scripting
 43  paldom/github-skills@repo-protections 8 installs  https://skills.sh/paldom/github-skills/repo-protections
 44  bcgov/agent-skills@github-actions 4 installs  https://skills.sh/bcgov/agent-skills/github-actions
 45  amjadjibon/skills@github-actions 3 installs  https://skills.sh/amjadjibon/skills/github-actions
 46  prulloac/agent-skills@github-workflows 3 installs  https://skills.sh/prulloac/agent-skills/github-workflows
 47  anilcancakir/claude-code-plugin@github-actions 2 installs  https://skills.sh/anilcancakir/claude-code-plugin/github-actions
 48  atc-net/atc-agentic-toolkit@github-actions-conventions 2 installs  https://skills.sh/atc-net/atc-agentic-toolkit/github-actions-conventions
 49  ssiumha/dots@github-action 2 installs  https://skills.sh/ssiumha/dots/github-action
 50  hlsitechio/claude-skills-security@github-supply-chain 1 install  https://skills.sh/hlsitechio/claude-skills-security/github-supply-chain
 51  richarddowsett/github-actions-skill@github-actions 1 install  https://skills.sh/richarddowsett/github-actions-skill/github-actions
 52  pomazanbohdan/vida-stack@github-actions 1 install  https://skills.sh/pomazanbohdan/vida-stack/github-actions
 53  gokhanamal/skills@github-actions 1 install  https://skills.sh/gokhanamal/skills/github-actions
 54  gokhanamal/ai-context@github-actions 1 install  https://skills.sh/gokhanamal/ai-context/github-actions
 55  abhisheksharma-17/skills-graph@github-actions 1 install  https://skills.sh/abhisheksharma-17/skills-graph/github-actions
 56  skills.volces.com@github-actions-self-hosted-risk-audit 1 install  https://skills.sh/skills.volces.com/github-actions-self-hosted-risk-audit
 57  trancee/dealscout@github-actions-expert 1 install  https://skills.sh/trancee/dealscout/github-actions-expert
 58  maheshawasare/claude-skills-pro@github-actions-ci 1 install  https://skills.sh/maheshawasare/claude-skills-pro/github-actions-ci
 59  adapt/skills@pin-github-actions 7 installs  https://skills.sh/adapt/skills/pin-github-actions
 60  magh97/opencode-skills@aspnet-deployment 7 installs  https://skills.sh/magh97/opencode-skills/aspnet-deployment
 61  rileyhilliard/claude-essentials@managing-pipelines 6 installs  https://skills.sh/rileyhilliard/claude-essentials/managing-pipelines
 62  dnyoussef/ai-chrome-extension@when-automating-github-actions-use-workflow-automation 6 installs  https://skills.sh/dnyoussef/ai-chrome-extension/when-automating-github-actions-use-workflow-automation
 63  fluxonlab/skillry@ci-cd-pipeline-review 5 installs  https://skills.sh/fluxonlab/skillry/ci-cd-pipeline-review
 64  seaworld008/commonly-used-high-value-skills@pipe 5 installs  https://skills.sh/seaworld008/commonly-used-high-value-skills/pipe
 65  ashrafiucse/security-audit-skills@config-hardening 5 installs  https://skills.sh/ashrafiucse/security-audit-skills/config-hardening
 66  appimagecommunity/appimagepackaging@build-appimage-ci 5 installs  https://skills.sh/appimagecommunity/appimagepackaging/build-appimage-ci
 67  trefeon/zero-slop@zeroslop-audit-config 5 installs  https://skills.sh/trefeon/zero-slop/zeroslop-audit-config
 68  shikari00007/security-test-automation@security-ci-cd-integration 5 installs  https://skills.sh/shikari00007/security-test-automation/security-ci-cd-integration
 69  abdelrahman-abied/flutter-pro-skills@flutter-release 5 installs  https://skills.sh/abdelrahman-abied/flutter-pro-skills/flutter-release
 70  laststance/skills@ci-hardening 4 installs  https://skills.sh/laststance/skills/ci-hardening
 71  roodlicht/accans-sec-skills@cicd-hardening 4 installs  https://skills.sh/roodlicht/accans-sec-skills/cicd-hardening
 72  agentpatterns-ai/skills@audit-github-actions-security 4 installs  https://skills.sh/agentpatterns-ai/skills/audit-github-actions-security
 73  scandium-labs/assai-agent-skills@repository-security-audit 4 installs  https://skills.sh/scandium-labs/assai-agent-skills/repository-security-audit
 74  kerryhatcher/rusty-dev@rust-dev 4 installs  https://skills.sh/kerryhatcher/rusty-dev/rust-dev
 75  kentoshimizu/sw-agent-skills@debug-root-cause 4 installs  https://skills.sh/kentoshimizu/sw-agent-skills/debug-root-cause
 76  lordtyberias/skills@repo-security-hardening 4 installs  https://skills.sh/lordtyberias/skills/repo-security-hardening
 77  montcao/ghostcto-profiles@ghostcto-cicd-infrastructure 3 installs  https://skills.sh/montcao/ghostcto-profiles/ghostcto-cicd-infrastructure
 78  amaredev2k/security-skills@cicd-security 3 installs  https://skills.sh/amaredev2k/security-skills/cicd-security
 79  hexsis-llc/skills@claude-pr-review 3 installs  https://skills.sh/hexsis-llc/skills/claude-pr-review
 80  ivanshamaev/de-agent-skills@docker-data-environments 3 installs  https://skills.sh/ivanshamaev/de-agent-skills/docker-data-environments
 81  bberka/skills@ci-optimize 3 installs  https://skills.sh/bberka/skills/ci-optimize
 82  rnobre1/xp-stack@optimizing-github-actions 2 installs  https://skills.sh/rnobre1/xp-stack/optimizing-github-actions
 83  maithreshvaddi-27/open-skillbook@cicd-and-container-hardening 2 installs  https://skills.sh/maithreshvaddi-27/open-skillbook/cicd-and-container-hardening
 84  zeyuzhangzyz/open-source-hardening-skills@oss-ci 2 installs  https://skills.sh/zeyuzhangzyz/open-source-hardening-skills/oss-ci
 85  rjstone/github-ninja-plugin@repo-security-posture 2 installs  https://skills.sh/rjstone/github-ninja-plugin/repo-security-posture
 86  lamberto15/turboship@npm-release 2 installs  https://skills.sh/lamberto15/turboship/npm-release
 87  neplich/dev-agent-skills@devops-agent 2 installs  https://skills.sh/neplich/dev-agent-skills/devops-agent
 88  agentpatterns-ai/skills@audit-secret-exposure 2 installs  https://skills.sh/agentpatterns-ai/skills/audit-secret-exposure
 89  cardinalconseils/claude-starter@ciso 1 install  https://skills.sh/cardinalconseils/claude-starter/ciso
 90  iapro-community/orquestrador-maestro@skill-security-hooks 1 install  https://skills.sh/iapro-community/orquestrador-maestro/skill-security-hooks
 91  nyanko-vn/secure-ai-toolkit@devsecops 1 install  https://skills.sh/nyanko-vn/secure-ai-toolkit/devsecops
 92  trebaud/skills@gha-audit 1 install  https://skills.sh/trebaud/skills/gha-audit
 93  stelewis/tq@security-audit 1 install  https://skills.sh/stelewis/tq/security-audit
 94  swiftpostlabs/agentic-tools@ref-sp-dev-github-actions-ci 1 install  https://skills.sh/swiftpostlabs/agentic-tools/ref-sp-dev-github-actions-ci
 95  the-open-agent/oss-skills@supply-chain-security 1 install  https://skills.sh/the-open-agent/oss-skills/supply-chain-security
 96  weijunswj/ai-agent-toolkit@secure-ci-cd 1 install  https://skills.sh/weijunswj/ai-agent-toolkit/secure-ci-cd
 97  san-npm/skills-ws@aws-production-deploy 1 install  https://skills.sh/san-npm/skills-ws/aws-production-deploy
 98  askaret/codex-skills@gha-workflow-hardening 1 install  https://skills.sh/askaret/codex-skills/gha-workflow-hardening
 99  broderick-westrope/claude-essentials@managing-pipelines 1 install  https://skills.sh/broderick-westrope/claude-essentials/managing-pipelines
100  freelygive/drupalforge-devpanel-ai-skills@manage-devpanel 1 install  https://skills.sh/freelygive/drupalforge-devpanel-ai-skills/manage-devpanel
```

| Result       | Candidate                                                      | Disposition        | Reason                                                                                                                                                                                    |
| ------------ | -------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1            | `github/awesome-copilot@github-actions-hardening`              | selected           | Chosen in the original search and already installed when this re-run was made. Vetting and installation are recorded in the [registry entry](skill-registry.md#github-actions-hardening). |
| 2            | `guadalupedelacruz2748/ux-resend-kit@github-actions-hardening` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                                                    |
| 13           | `superagent-ai/skills@ci-cd-security`                          | pending review     | Same decision as `github actions security` #12.                                                                                                                                           |
| 3–12, 14–100 | 97 results                                                     | below threshold    | Displayed install count is under 1K.                                                                                                                                                      |

## PRs 109 and 131: dependency bumps

**Original decision (2026-12-22):** None installed. Candidates logged: `equinor/fusion-skills@fusion-dependency-review` (2K, repository 404), `souliane/skills@ac-reviewing-codebase` (1.2K).

**Corrections:**

- No omission above 1K installs found.

### Query: dependency upgrade review

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:45Z, exit status 0. 91 results.

```text
$ npx -y skills@1.12.1 find dependency upgrade review
  1  equinor/fusion-skills@fusion-dependency-review 2K installs  https://skills.sh/equinor/fusion-skills/fusion-dependency-review
  2  souliane/skills@ac-reviewing-codebase 1.2K installs  https://skills.sh/souliane/skills/ac-reviewing-codebase
  3  oh-my-dsh/dsh-plugin-upgrade-skill@plugin-upgrade 261 installs  https://skills.sh/oh-my-dsh/dsh-plugin-upgrade-skill/plugin-upgrade
  4  zakariaf/reactnative-skills@dependency-management 39 installs  https://skills.sh/zakariaf/reactnative-skills/dependency-management
  5  arjunprabhulal/agent-skills@dependency-audit 34 installs  https://skills.sh/arjunprabhulal/agent-skills/dependency-audit
  6  dralgorhythm/claude-agentic-framework@dependency-upgrade 30 installs  https://skills.sh/dralgorhythm/claude-agentic-framework/dependency-upgrade
  7  reddygopalkrishna/developer-agent-skills@dependency-upgrades 28 installs  https://skills.sh/reddygopalkrishna/developer-agent-skills/dependency-upgrades
  8  shino369/kyoten-skills@dependency-update 22 installs  https://skills.sh/shino369/kyoten-skills/dependency-update
  9  oliver-kriska/claude-elixir-phoenix@deps-audit 39 installs  https://skills.sh/oliver-kriska/claude-elixir-phoenix/deps-audit
 10  oliver-kriska/claude-elixir-phoenix@deps-update 37 installs  https://skills.sh/oliver-kriska/claude-elixir-phoenix/deps-update
 11  jayrha/agent-skills@dependency-upgrader 15 installs  https://skills.sh/jayrha/agent-skills/dependency-upgrader
 12  bambu-developers/skills@bambu-snyk-dependency-hardening 29 installs  https://skills.sh/bambu-developers/skills/bambu-snyk-dependency-hardening
 13  arvindand/agent-skills@maven-tools 29 installs  https://skills.sh/arvindand/agent-skills/maven-tools
 14  jacob-balslev/skills@dependency-architecture 14 installs  https://skills.sh/jacob-balslev/skills/dependency-architecture
 15  glapsfun/cnative-skills@helm 20 installs  https://skills.sh/glapsfun/cnative-skills/helm
 16  nvidia/nemoclaw@nemoclaw-contributor-update-hermes 1 install  https://skills.sh/nvidia/nemoclaw/nemoclaw-contributor-update-hermes
 17  jacob-balslev/skill-graph@dependency-architecture 8 installs  https://skills.sh/jacob-balslev/skill-graph/dependency-architecture
 18  andabove/skills@upgrading-dependencies 15 installs  https://skills.sh/andabove/skills/upgrading-dependencies
 19  fortify/skills@fortify-remediate 14 installs  https://skills.sh/fortify/skills/fortify-remediate
 20  emiliodominguez/flow-skills@flow-deps 14 installs  https://skills.sh/emiliodominguez/flow-skills/flow-deps
 21  ragnarok22/agent-skills@dependency-risk-audit 7 installs  https://skills.sh/ragnarok22/agent-skills/dependency-risk-audit
 22  thoughtbot/dependabot-review-skill-thoughtbot@dependabot-review 11 installs  https://skills.sh/thoughtbot/dependabot-review-skill-thoughtbot/dependabot-review
 23  oliver-kriska/claude-elixir-phoenix@phx:deps-audit 11 installs  https://skills.sh/oliver-kriska/claude-elixir-phoenix/phxdeps-audit
 24  codenamev/claude_memory@upgrade-dependencies 4 installs  https://skills.sh/codenamev/claude_memory/upgrade-dependencies
 25  jaskirat1616/grok-skills@dependency-upgrader 3 installs  https://skills.sh/jaskirat1616/grok-skills/dependency-upgrader
 26  korcekj/skills@upgrade-review 2 installs  https://skills.sh/korcekj/skills/upgrade-review
 27  ethan826/skills@dependency-intake 2 installs  https://skills.sh/ethan826/skills/dependency-intake
 28  ciciliaeth/claude-skills@dependency-auditor 2 installs  https://skills.sh/ciciliaeth/claude-skills/dependency-auditor
 29  wolfmarktools/wolfmark-lab@upgrade-pilot 2 installs  https://skills.sh/wolfmarktools/wolfmark-lab/upgrade-pilot
 30  react-cosmos/react-cosmos@review-dep-upgrade 1 install  https://skills.sh/react-cosmos/react-cosmos/review-dep-upgrade
 31  ahmed-g-gad/apothem@dependency-upgrade 1 install  https://skills.sh/ahmed-g-gad/apothem/dependency-upgrade
 32  guillaume-lombardo/skills@dependency-upgrade 1 install  https://skills.sh/guillaume-lombardo/skills/dependency-upgrade
 33  dimagi/dimagi-claude-workflows@dependency-upgrade 1 install  https://skills.sh/dimagi/dimagi-claude-workflows/dependency-upgrade
 34  cybernative-ai/upgrade-xray-action@review-dependency-update 1 install  https://skills.sh/cybernative-ai/upgrade-xray-action/review-dependency-update
 35  fkesheh/fmk-plugins@upgrade-dependency 1 install  https://skills.sh/fkesheh/fmk-plugins/upgrade-dependency
 36  aclyx/alexleung.ca@dependency-framework-upgrade-planner 1 install  https://skills.sh/aclyx/alexleung.ca/dependency-framework-upgrade-planner
 37  rkoeze/dotfiles@upgrade-dependency 1 install  https://skills.sh/rkoeze/dotfiles/upgrade-dependency
 38  klauern/skills@dependency-upgrader 1 install  https://skills.sh/klauern/skills/dependency-upgrader
 39  jars-demo/jars-skills@dependency-update 1 install  https://skills.sh/jars-demo/jars-skills/dependency-update
 40  wormeyman/wormeyman-skills@dependency-audit 1 install  https://skills.sh/wormeyman/wormeyman-skills/dependency-audit
 41  ryanlhuber/depot@dependency-audit 1 install  https://skills.sh/ryanlhuber/depot/dependency-audit
 42  bras-ensures-cool-pale.trycloudflare.com@upgrade-v2-to-v3 1 install  https://skills.sh/bras-ensures-cool-pale.trycloudflare.com/upgrade-v2-to-v3
 43  khasky/awesome-agent-skills@dependency-updates 1 install  https://skills.sh/khasky/awesome-agent-skills/dependency-updates
 44  leek/agent-skills@weekly-npm-dependency-audit 7 installs  https://skills.sh/leek/agent-skills/weekly-npm-dependency-audit
 45  leek/agent-skills@weekly-composer-dependency-audit 7 installs  https://skills.sh/leek/agent-skills/weekly-composer-dependency-audit
 46  oliver-kriska/claude-elixir-phoenix@phx:deps-update 7 installs  https://skills.sh/oliver-kriska/claude-elixir-phoenix/phxdeps-update
 47  bovinphang/frontend-craft@fec-dependency-upgrade 5 installs  https://skills.sh/bovinphang/frontend-craft/fec-dependency-upgrade
 48  meritozh/skills@to-implement-spec 5 installs  https://skills.sh/meritozh/skills/to-implement-spec
 49  updatecli/skills@updatecli 5 installs  https://skills.sh/updatecli/skills/updatecli
 50  arabelatso/skills-4-se@cve-watchlist-action-recommendation-generator 5 installs  https://skills.sh/arabelatso/skills-4-se/cve-watchlist-action-recommendation-generator
 51  udecode/plate@verify 4 installs  https://skills.sh/udecode/plate/verify
 52  redduckteam/redduck-solana-audit@auditing-solana-programs 4 installs  https://skills.sh/redduckteam/redduck-solana-audit/auditing-solana-programs
 53  skills.volces.com@360Guard 4 installs  https://skills.sh/skills.volces.com/360guard-skillvetter-upgrade-version
 54  justsml/skills@eval-doctor 3 installs  https://skills.sh/justsml/skills/eval-doctor
 55  patriksimms/skills@renovate-review 3 installs  https://skills.sh/patriksimms/skills/renovate-review
 56  sajidisrar/ios-claude-skills@ios-dependency-assessment 3 installs  https://skills.sh/sajidisrar/ios-claude-skills/ios-dependency-assessment
 57  eugenelim/agent-ready-repo@work-loop 3 installs  https://skills.sh/eugenelim/agent-ready-repo/work-loop
 58  nanmicoder/dsh-agent-teams@plugin-upgrade 3 installs  https://skills.sh/nanmicoder/dsh-agent-teams/plugin-upgrade
 59  arjunprabhulal/reverse-engineer-skills@reverse-engineer 3 installs  https://skills.sh/arjunprabhulal/reverse-engineer-skills/reverse-engineer
 60  salmanabdurrahman/pi-pentest-agent@supply-chain-dependencies 3 installs  https://skills.sh/salmanabdurrahman/pi-pentest-agent/supply-chain-dependencies
 61  dss-time/repo-doctor-skills@change-impact-analysis 2 installs  https://skills.sh/dss-time/repo-doctor-skills/change-impact-analysis
 62  dss-time/repo-doctor-skills@project-health-check 2 installs  https://skills.sh/dss-time/repo-doctor-skills/project-health-check
 63  semikdev/devrig@devrig-arch-review 2 installs  https://skills.sh/semikdev/devrig/devrig-arch-review
 64  dalmia/skills@explainer-course 2 installs  https://skills.sh/dalmia/skills/explainer-course
 65  meritozh/skills@rpi 2 installs  https://skills.sh/meritozh/skills/rpi
 66  abhattacherjee/claude-code-skills@context-shield 2 installs  https://skills.sh/abhattacherjee/claude-code-skills/context-shield
 67  carlosbonetti/code-health@code-health 2 installs  https://skills.sh/carlosbonetti/code-health/code-health
 68  pinguapps/skills@handle-renovate-prs 2 installs  https://skills.sh/pinguapps/skills/handle-renovate-prs
 69  commercetools/ui-kit@renovate-review 1 install  https://skills.sh/commercetools/ui-kit/renovate-review
 70  commercetools/merchant-center-application-kit@renovate-review 1 install  https://skills.sh/commercetools/merchant-center-application-kit/renovate-review
 71  aclyx/alexleung.ca@unused-code-auditor 1 install  https://skills.sh/aclyx/alexleung.ca/unused-code-auditor
 72  clawhub.ai@developer 1 install  https://skills.sh/clawhub.ai/developer
 73  aclyx/alexleung.ca@ai-code-simplicity-review 1 install  https://skills.sh/aclyx/alexleung.ca/ai-code-simplicity-review
 74  sungurerdim/dev-skills@ds-deps 1 install  https://skills.sh/sungurerdim/dev-skills/ds-deps
 75  erluxman/skills_router@skill-router 1 install  https://skills.sh/erluxman/skills_router/skill-router
 76  lightdash/lightdash@renovate-pr 1 install  https://skills.sh/lightdash/lightdash/renovate-pr
 77  skytalelabs/skytale@skytale 1 install  https://skills.sh/skytalelabs/skytale/skytale
 78  abhattacherjee/claude-code-skills@shield 1 install  https://skills.sh/abhattacherjee/claude-code-skills/shield
 79  wisdom-dosoo/dev-agent-skills@web-app-development 1 install  https://skills.sh/wisdom-dosoo/dev-agent-skills/web-app-development
 80  destynova2/cli-code-skills@cli-forge-infra 1 install  https://skills.sh/destynova2/cli-code-skills/cli-forge-infra
 81  hzeroxium/cursorkit@java-dependency-audit 1 install  https://skills.sh/hzeroxium/cursorkit/java-dependency-audit
 82  skrylexx/breachradar@senior-webapp-cyber-auditor 1 install  https://skills.sh/skrylexx/breachradar/senior-webapp-cyber-auditor
 83  tahabakhit/skills@triage-dependency-updates 1 install  https://skills.sh/tahabakhit/skills/triage-dependency-updates
 84  stanislavussov/skills@infra-review 1 install  https://skills.sh/stanislavussov/skills/infra-review
 85  chernser/clickhouse_java_skills@clickhouse-client-upgrade 1 install  https://skills.sh/chernser/clickhouse_java_skills/clickhouse-client-upgrade
 86  saizul/nodejs-backend-skills@package-json-audit 1 install  https://skills.sh/saizul/nodejs-backend-skills/package-json-audit
 87  kodiii/maquettekit@studio-setup 1 install  https://skills.sh/kodiii/maquettekit/studio-setup
 88  anoscranel/agent-skills-subskills@ac-software-supply-chain 1 install  https://skills.sh/anoscranel/agent-skills-subskills/ac-software-supply-chain
 89  jwhector/scaffold-agentic-repo@scaffold-agentic-repo 1 install  https://skills.sh/jwhector/scaffold-agentic-repo/scaffold-agentic-repo
 90  mendixlabs/mxcli@report-dependencies 1 install  https://skills.sh/mendixlabs/mxcli/report-dependencies
 91  jelome265/rustacean@rust-enterprise-frameworks 1 install  https://skills.sh/jelome265/rustacean/rust-enterprise-frameworks
```

| Result | Candidate                                        | Disposition        | Reason                                                                                                  |
| ------ | ------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------- |
| 1      | `equinor/fusion-skills@fusion-dependency-review` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                  |
| 2      | `souliane/skills@ac-reviewing-codebase`          | scope mismatch     | Reviews code health across a portfolio of repositories. It does not review individual dependency bumps. |
| 3–91   | 89 results                                       | below threshold    | Displayed install count is under 1K.                                                                    |

## PR 65: Docker image bumps

**Original decision (2026-12-22):** None installed. Candidates logged: `akin-ozer/cc-devops-skills@dockerfile-validator` (921), `alirezarezvani/claude-skills@docker-development` (765), `briiirussell/cybersecurity-skills@container-audit` (573). The Trivy and Syft steps in `supply-chain-security` already cover image scanning.

**Corrections:**

- The original log did not name the one result above 1K, `tencentcloudbase/cloudbase-skills@cloudbase`. It is out of scope.

### Query: dockerfile security

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:47Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find dockerfile security
  1  tencentcloudbase/cloudbase-skills@cloudbase 16K installs  https://skills.sh/tencentcloudbase/cloudbase-skills/cloudbase
  2  nvidia/skills@nemoclaw-user-deploy-remote 811 installs  https://skills.sh/nvidia/skills/nemoclaw-user-deploy-remote
  3  akin-ozer/cc-devops-skills@dockerfile-validator 921 installs  https://skills.sh/akin-ozer/cc-devops-skills/dockerfile-validator
  4  patricio0312rev/skills@dockerfile-optimizer 575 installs  https://skills.sh/patricio0312rev/skills/dockerfile-optimizer
  5  alirezarezvani/claude-skills@docker-development 765 installs  https://skills.sh/alirezarezvani/claude-skills/docker-development
  6  pproenca/dot-skills@dockerfile-optimise 382 installs  https://skills.sh/pproenca/dot-skills/dockerfile-optimise
  7  briiirussell/cybersecurity-skills@container-audit 573 installs  https://skills.sh/briiirussell/cybersecurity-skills/container-audit
  8  lufox-digital/docker-development-skill@docker-development 412 installs  https://skills.sh/lufox-digital/docker-development-skill/docker-development
  9  promovaweb/specsfy@specsfy-specialist-docker 367 installs  https://skills.sh/promovaweb/specsfy/specsfy-specialist-docker
 10  pluginagentmarketplace/custom-plugin-java@java-docker 273 installs  https://skills.sh/pluginagentmarketplace/custom-plugin-java/java-docker
 11  jabrena/plinth@706-technologies-containers-docker 200 installs  https://skills.sh/jabrena/plinth/706-technologies-containers-docker
 12  dhanesh/agent-skills@security-posture-audit 48 installs  https://skills.sh/dhanesh/agent-skills/security-posture-audit
 13  superagent-ai/skills@infra-security 89 installs  https://skills.sh/superagent-ai/skills/infra-security
 14  julianobarbosa/claude-code-skills@container-security 67 installs  https://skills.sh/julianobarbosa/claude-code-skills/container-security
 15  laurigates/claude-plugins@configure-dockerfile 63 installs  https://skills.sh/laurigates/claude-plugins/configure-dockerfile
 16  openai/codex-security@optimize-container 12 installs  https://skills.sh/openai/codex-security/optimize-container
 17  alphaonedev/openclaw-graph@linux-docker 57 installs  https://skills.sh/alphaonedev/openclaw-graph/linux-docker
 18  agentsecops/secopsagentkit@container-hadolint 47 installs  https://skills.sh/agentsecops/secopsagentkit/container-hadolint
 19  duck4nh/antigravity-kit@docker-expert 46 installs  https://skills.sh/duck4nh/antigravity-kit/docker-expert
 20  promptingcompany/nv-skills@nemoclaw-user-deploy-remote 39 installs  https://skills.sh/promptingcompany/nv-skills/nemoclaw-user-deploy-remote
 21  weisser-dev/awesome-opencode@docker-optimize 36 installs  https://skills.sh/weisser-dev/awesome-opencode/docker-optimize
 22  obeone/claude-skills@dockerfile-best-practices 18 installs  https://skills.sh/obeone/claude-skills/dockerfile-best-practices
 23  vstorm-co/production-stack-skills@production-docker 35 installs  https://skills.sh/vstorm-co/production-stack-skills/production-docker
 24  jinsyin/skills@devops-best-practices 34 installs  https://skills.sh/jinsyin/skills/devops-best-practices
 25  inbharatai/claude-skills@dockerfile-builder 17 installs  https://skills.sh/inbharatai/claude-skills/dockerfile-builder
 26  jeffabailey/skills@review-security 33 installs  https://skills.sh/jeffabailey/skills/review-security
 27  cin12211/orca-q@docker-expert 27 installs  https://skills.sh/cin12211/orca-q/docker-expert
 28  jeffabailey/skills-architecture@review-security 27 installs  https://skills.sh/jeffabailey/skills-architecture/review-security
 29  goldenwing-360/claude-security-skills@docker-container-security 26 installs  https://skills.sh/goldenwing-360/claude-security-skills/docker-container-security
 30  rand/cc-polymath@discover-containers 25 installs  https://skills.sh/rand/cc-polymath/discover-containers
 31  omer-metin/skills-for-antigravity@docker-containerization 24 installs  https://skills.sh/omer-metin/skills-for-antigravity/docker-containerization
 32  cosmicstack-labs/mercury-agent-skills@docker-patterns 22 installs  https://skills.sh/cosmicstack-labs/mercury-agent-skills/docker-patterns
 33  armanzeroeight/fastagent-plugins@dockerfile-optimizer 11 installs  https://skills.sh/armanzeroeight/fastagent-plugins/dockerfile-optimizer
 34  yldgio/codereview-skills@docker 20 installs  https://skills.sh/yldgio/codereview-skills/docker
 35  evandervecht/killchain@security-audit 10 installs  https://skills.sh/evandervecht/killchain/security-audit
 36  nvidia/nemoclaw@nemoclaw-user-deploy-remote 2 installs  https://skills.sh/nvidia/nemoclaw/nemoclaw-user-deploy-remote
 37  victorzhuk/skills@z-k8s-deploy 19 installs  https://skills.sh/victorzhuk/skills/z-k8s-deploy
 38  mgiovani/ai-arsenal@docker-init 18 installs  https://skills.sh/mgiovani/ai-arsenal/docker-init
 39  novacode37/claude-security-skills@dockerfile-scan 9 installs  https://skills.sh/novacode37/claude-security-skills/dockerfile-scan
 40  smithery.ai@docker-expert 17 installs  https://skills.sh/smithery.ai/docker-expert
 41  monkey1sai/openai-cli@dockerfile-optimizer 8 installs  https://skills.sh/monkey1sai/openai-cli/dockerfile-optimizer
 42  karchtho/my-claude-marketplace@dockerfile-generator 8 installs  https://skills.sh/karchtho/my-claude-marketplace/dockerfile-generator
 43  igbuend/grimbard@kics 15 installs  https://skills.sh/igbuend/grimbard/kics
 44  tencentcloudbase/cloudbase-ai-toolkit@cloudbase 15 installs  https://skills.sh/tencentcloudbase/cloudbase-ai-toolkit/cloudbase
 45  dancan254/spring-boot-skills@devops-scaffold 14 installs  https://skills.sh/dancan254/spring-boot-skills/devops-scaffold
 46  dexploarer/claudius-skills@dockerfile-generator 7 installs  https://skills.sh/dexploarer/claudius-skills/dockerfile-generator
 47  rightcodehere/skills@rc-docker 13 installs  https://skills.sh/rightcodehere/skills/rc-docker
 48  jfrog/ai-agent-examples@JFrog CLI 12 installs  https://skills.sh/jfrog/ai-agent-examples/jfrog-cli
 49  xwtro0tk1t-cloud/harness@security-review-skill-for-docker 6 installs  https://skills.sh/xwtro0tk1t-cloud/harness/security-review-skill-for-docker
 50  vchirrav-eng/product-security-ai-skills@container-scan-hadolint 11 installs  https://skills.sh/vchirrav-eng/product-security-ai-skills/container-scan-hadolint
 51  skills.volces.com@docker-development 11 installs  https://skills.sh/skills.volces.com/docker-development
 52  julianobarbosa/claude-code-skills@container-security-skill 10 installs  https://skills.sh/julianobarbosa/claude-code-skills/container-security-skill
 53  1mangesh1/dev-skills-collection@docker-helper 10 installs  https://skills.sh/1mangesh1/dev-skills-collection/docker-helper
 54  matteocervelli/llms@docker-audit 10 installs  https://skills.sh/matteocervelli/llms/docker-audit
 55  hamzafarooq/claude-code-starter@dockerfile-generator 5 installs  https://skills.sh/hamzafarooq/claude-code-starter/dockerfile-generator
 56  1mangesh1/dev-skills-collection@containerization-best-practices 9 installs  https://skills.sh/1mangesh1/dev-skills-collection/containerization-best-practices
 57  ericrisco/rsc-harness@go 8 installs  https://skills.sh/ericrisco/rsc-harness/go
 58  agent-skills-hub/agent-skills-hub@docker-expert 8 installs  https://skills.sh/agent-skills-hub/agent-skills-hub/docker-expert
 59  shikari00007/security-test-automation@supply-chain-security 8 installs  https://skills.sh/shikari00007/security-test-automation/supply-chain-security
 60  orcasecurity/orca-skills@run 8 installs  https://skills.sh/orcasecurity/orca-skills/run
 61  ericrisco/rsc-harness@docker 8 installs  https://skills.sh/ericrisco/rsc-harness/docker
 62  envoydev/alfred-code@devops 8 installs  https://skills.sh/envoydev/alfred-code/devops
 63  eferro/skill-factory@dockerfile-review 4 installs  https://skills.sh/eferro/skill-factory/dockerfile-review
 64  gitjfmd/ansible-skills@dockerfile-validator 3 installs  https://skills.sh/gitjfmd/ansible-skills/dockerfile-validator
 65  kevinweisl/claude-skills-cicd@security-scan 3 installs  https://skills.sh/kevinweisl/claude-skills-cicd/security-scan
 66  brpaz/agent-skills@dockerfile 3 installs  https://skills.sh/brpaz/agent-skills/dockerfile
 67  00prabalk00/claude-skills@dockerfile-hardener 3 installs  https://skills.sh/00prabalk00/claude-skills/dockerfile-hardener
 68  dtsong/my-claude-setup@dockerfile-generation 3 installs  https://skills.sh/dtsong/my-claude-setup/dockerfile-generation
 69  tmhsdigital/docker-developer-tools@dockerfile-best-practices 3 installs  https://skills.sh/tmhsdigital/docker-developer-tools/dockerfile-best-practices
 70  sethdford/claude-skills@dockerfile-best-practices 3 installs  https://skills.sh/sethdford/claude-skills/dockerfile-best-practices
 71  pantheon-org/tekhne@dockerfile-validator 2 installs  https://skills.sh/pantheon-org/tekhne/dockerfile-validator
 72  patricio0312rev/skillset@dockerfile-optimizer 2 installs  https://skills.sh/patricio0312rev/skillset/dockerfile-optimizer
 73  codebygarv/ai-skills@dockerfile-optimizer 2 installs  https://skills.sh/codebygarv/ai-skills/dockerfile-optimizer
 74  kakarot-oncloud/claude-dev-skills@dockerfile-doctor 2 installs  https://skills.sh/kakarot-oncloud/claude-dev-skills/dockerfile-doctor
 75  sarpit/agent-skills@dockerfile-best-practices 2 installs  https://skills.sh/sarpit/agent-skills/dockerfile-best-practices
 76  smithery.ai@dockerfile-validator 1 install  https://skills.sh/smithery.ai/dockerfile-validator
 77  devkeni/skills@dockerfile-validator 1 install  https://skills.sh/devkeni/skills/dockerfile-validator
 78  leo-atienza/atlas-claude@dockerfile-validator 1 install  https://skills.sh/leo-atienza/atlas-claude/dockerfile-validator
 79  ice-limited/security-skill@security-review 1 install  https://skills.sh/ice-limited/security-skill/security-review
 80  projectious-work/aibox@dockerfile-review 1 install  https://skills.sh/projectious-work/aibox/dockerfile-review
 81  skillmarkdown-net/skills@dockerfile-hardening-audit 1 install  https://skills.sh/skillmarkdown-net/skills/dockerfile-hardening-audit
 82  dykyi-roman/awesome-claude-code@docker-knowledge 6 installs  https://skills.sh/dykyi-roman/awesome-claude-code/docker-knowledge
 83  lerianstudio/ring@ring:hardening-dockerfiles 6 installs  https://skills.sh/lerianstudio/ring/ringhardening-dockerfiles
 84  dokhacgiakhoa/agent-skills-4-vibe-coding-cli@docker-expert 6 installs  https://skills.sh/dokhacgiakhoa/agent-skills-4-vibe-coding-cli/docker-expert
 85  claudiodearaujo/therapist-platform@docker-expert 6 installs  https://skills.sh/claudiodearaujo/therapist-platform/docker-expert
 86  evandervecht/killchain@killchain 6 installs  https://skills.sh/evandervecht/killchain/killchain
 87  ilude/claude-code-config@container-workflow 6 installs  https://skills.sh/ilude/claude-code-config/container-workflow
 88  jim60105/copilot-prompt@containerfile-creator 6 installs  https://skills.sh/jim60105/copilot-prompt/containerfile-creator
 89  xfstudio/skills@docker-expert 5 installs  https://skills.sh/xfstudio/skills/docker-expert
 90  vicmuchina/opencode-windows-setup@docker-expert 5 installs  https://skills.sh/vicmuchina/opencode-windows-setup/docker-expert
 91  lev-os/agents@docker-expert 5 installs  https://skills.sh/lev-os/agents/docker-expert
 92  sebas-aikon-intelligence/antigravity-awesome-skills@docker-expert 5 installs  https://skills.sh/sebas-aikon-intelligence/antigravity-awesome-skills/docker-expert
 93  bigpapicb/universal-claude-skills@docker-setup 5 installs  https://skills.sh/bigpapicb/universal-claude-skills/docker-setup
 94  webdev70/hosting-google@docker-containerization-expert 5 installs  https://skills.sh/webdev70/hosting-google/docker-containerization-expert
 95  tonone-ai/tonone@relay-docker 5 installs  https://skills.sh/tonone-ai/tonone/relay-docker
 96  kaynetik/skills@podmaster 5 installs  https://skills.sh/kaynetik/skills/podmaster
 97  bgluis/skills@github-actions 5 installs  https://skills.sh/bgluis/skills/github-actions
 98  khaledghallab/clean-pro-skills@clean-infra-pro 5 installs  https://skills.sh/khaledghallab/clean-pro-skills/clean-infra-pro
 99  yldgio/anomalyco@docker 4 installs  https://skills.sh/yldgio/anomalyco/docker
100  ersinkoc/security-check@sc-iac 4 installs  https://skills.sh/ersinkoc/security-check/sc-iac
```

| Result | Candidate                                     | Disposition     | Reason                                                                      |
| ------ | --------------------------------------------- | --------------- | --------------------------------------------------------------------------- |
| 1      | `tencentcloudbase/cloudbase-skills@cloudbase` | scope mismatch  | Builds Tencent CloudBase applications. This project does not use CloudBase. |
| 2–100  | 99 results                                    | below threshold | Displayed install count is under 1K.                                        |

## PR 134: React test fixes

**Original decision (2026-12-22):** None installed. Candidates logged: `ulyssesc56/claude-md-best-practices-claude-code-hooks-kit` (3.2K, repository 404), `itechmeat/llm-code` (1.4K, 24 stars), `pproenca/dot-skills` (454).

**Corrections:**

- The original log also used a 500-star screen for this row. That is historical only, as for #79.
- The original log omitted `affaan-m/ecc@react-testing` and other results above 1K. That skill covers React Testing Library directly. It is pending review and not installed.

### Query: react testing library

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:07Z, exit status 0. 100 results.

```text
$ npx -y skills@1.12.1 find react testing library
  1  ulyssesc56/claude-md-best-practices-claude-code-hooks-kit@react-testing-library 3.2K installs  https://skills.sh/ulyssesc56/claude-md-best-practices-claude-code-hooks-kit/react-testing-library
  2  itechmeat/llm-code@react-testing-library 1.4K installs  https://skills.sh/itechmeat/llm-code/react-testing-library
  3  pproenca/dot-skills@react-testing-library 454 installs  https://skills.sh/pproenca/dot-skills/react-testing-library
  4  shipshitdev/skills@react-testing-library 90 installs  https://skills.sh/shipshitdev/skills/react-testing-library
  5  agents-inc/skills@web-testing-react-testing-library 80 installs  https://skills.sh/agents-inc/skills/web-testing-react-testing-library
  6  pluginagentmarketplace/custom-plugin-react@react-testing-library 20 installs  https://skills.sh/pluginagentmarketplace/custom-plugin-react/react-testing-library
  7  pproenca/dot-skills@react-testing-library-best-practices 23 installs  https://skills.sh/pproenca/dot-skills/react-testing-library-best-practices
  8  freecodecamp-universe/marketplace@react-testing-library 5 installs  https://skills.sh/freecodecamp-universe/marketplace/react-testing-library
  9  joabgonzalez/ai-agents-skills@react-testing-library 4 installs  https://skills.sh/joabgonzalez/ai-agents-skills/react-testing-library
 10  smithery.ai@react-testing-library 2 installs  https://skills.sh/smithery.ai/react-testing-library
 11  davegomez/skills@react-testing-library 2 installs  https://skills.sh/davegomez/skills/react-testing-library
 12  dariopalminio/agile-sddf-extension@test-react-testing-library 2 installs  https://skills.sh/dariopalminio/agile-sddf-extension/test-react-testing-library
 13  joabgonzalez/ai-agents-skills@react-native-testing-library 5 installs  https://skills.sh/joabgonzalez/ai-agents-skills/react-native-testing-library
 14  affaan-m/ecc@react-testing 10.3K installs  https://skills.sh/affaan-m/ecc/react-testing
 15  callstack/react-native-testing-library@react-native-testing 6K installs  https://skills.sh/callstack/react-native-testing-library/react-native-testing
 16  github/awesome-copilot@react18-enzyme-to-rtl 747 installs  https://skills.sh/github/awesome-copilot/react18-enzyme-to-rtl
 17  langgenius/dify@frontend-testing 3.8K installs  https://skills.sh/langgenius/dify/frontend-testing
 18  margelo/react-native-skills@build-nitro-modules 2.9K installs  https://skills.sh/margelo/react-native-skills/build-nitro-modules
 19  jezweb/claude-skills@vitest 1.8K installs  https://skills.sh/jezweb/claude-skills/vitest
 20  alirezarezvani/claude-skills@senior-qa 1.3K installs  https://skills.sh/alirezarezvani/claude-skills/senior-qa
 21  manutej/luxor-claude-marketplace@jest-react-testing 1.2K installs  https://skills.sh/manutej/luxor-claude-marketplace/jest-react-testing
 22  next-safe-action/skills@safe-action-testing 1.2K installs  https://skills.sh/next-safe-action/skills/safe-action-testing
 23  mindrally/skills@zustand-state-management 1.1K installs  https://skills.sh/mindrally/skills/zustand-state-management
 24  dalestudy/skills@testing 501 installs  https://skills.sh/dalestudy/skills/testing
 25  thebushidocollective/han@react-native-web-testing 237 installs  https://skills.sh/thebushidocollective/han/react-native-web-testing
 26  citypaul/.dotfiles@react-testing 237 installs  https://skills.sh/citypaul/.dotfiles/react-testing
 27  jmsktm/claude-settings@testing-qa 206 installs  https://skills.sh/jmsktm/claude-settings/testing-qa
 28  jezweb/claude-skills@testing-library 203 installs  https://skills.sh/jezweb/claude-skills/testing-library
 29  curiositech/some_claude_skills@vitest-testing-patterns 382 installs  https://skills.sh/curiositech/some_claude_skills/vitest-testing-patterns
 30  bobmatnyc/claude-mpm-skills@jest-typescript 354 installs  https://skills.sh/bobmatnyc/claude-mpm-skills/jest-typescript
 31  gohypergiant/agent-skills@accelint-react-testing 290 installs  https://skills.sh/gohypergiant/agent-skills/accelint-react-testing
 32  bobmatnyc/claude-mpm-skills@jest 251 installs  https://skills.sh/bobmatnyc/claude-mpm-skills/jest
 33  citypaul/.dotfiles@front-end-testing 249 installs  https://skills.sh/citypaul/.dotfiles/front-end-testing
 34  pluginagentmarketplace/custom-plugin-react-native@react-native-testing 114 installs  https://skills.sh/pluginagentmarketplace/custom-plugin-react-native/react-native-testing
 35  near/agent-skills@near-kit 227 installs  https://skills.sh/near/agent-skills/near-kit
 36  langgenius/dify@e2e-cucumber-playwright 163 installs  https://skills.sh/langgenius/dify/e2e-cucumber-playwright
 37  pproenca/dot-skills@storybook 161 installs  https://skills.sh/pproenca/dot-skills/storybook
 38  majesticlabs-dev/majestic-abilities@react-testing 74 installs  https://skills.sh/majesticlabs-dev/majestic-abilities/react-testing
 39  maikotrindade/awesome-react-native-skills@react-native-testing 61 installs  https://skills.sh/maikotrindade/awesome-react-native-skills/react-native-testing
 40  eddiebe147/claude-settings@testing-qa 59 installs  https://skills.sh/eddiebe147/claude-settings/testing-qa
 41  mgd34msu/goodvibes-plugin@testing-strategy 57 installs  https://skills.sh/mgd34msu/goodvibes-plugin/testing-strategy
 42  getsentry/sentry@react-testing 11 installs  https://skills.sh/getsentry/sentry/react-testing
 43  fusengine/claude-plugins@react-testing 48 installs  https://skills.sh/fusengine/claude-plugins/react-testing
 44  paldom/node-skills@node-testing 92 installs  https://skills.sh/paldom/node-skills/node-testing
 45  hopeoverture/worldbuilding-app-skills@testing-next-stack 44 installs  https://skills.sh/hopeoverture/worldbuilding-app-skills/testing-next-stack
 46  0xdarkmatter/claude-mods@react-ops 42 installs  https://skills.sh/0xdarkmatter/claude-mods/react-ops
 47  pageai-pro/ralph-loop@frontend-testing 81 installs  https://skills.sh/pageai-pro/ralph-loop/frontend-testing
 48  srstomp/pokayokay@testing-strategy 35 installs  https://skills.sh/srstomp/pokayokay/testing-strategy
 49  rutpshah/skills@react-testing-best-practices 34 installs  https://skills.sh/rutpshah/skills/react-testing-best-practices
 50  reddygopalkrishna/developer-agent-skills@react-patterns 33 installs  https://skills.sh/reddygopalkrishna/developer-agent-skills/react-patterns
 51  chrislacey89/skills@ts-audit 64 installs  https://skills.sh/chrislacey89/skills/ts-audit
 52  mmncit/skills@react-state 32 installs  https://skills.sh/mmncit/skills/react-state
 53  mintuz/skills@react-testing 30 installs  https://skills.sh/mintuz/skills/react-testing
 54  magiksoft/aider-desk@writing-tests 56 installs  https://skills.sh/magiksoft/aider-desk/writing-tests
 55  promovaweb/specsfy@specsfy-specialist-testing 45 installs  https://skills.sh/promovaweb/specsfy/specsfy-specialist-testing
 56  ms0223900/agent-skills@react-integration-test 22 installs  https://skills.sh/ms0223900/agent-skills/react-integration-test
 57  olehsvyrydov/ai-development-team@frontend-tester 42 installs  https://skills.sh/olehsvyrydov/ai-development-team/frontend-tester
 58  fefogarcia/approved-skills@testing-library 19 installs  https://skills.sh/fefogarcia/approved-skills/testing-library
 59  jinsyin/skills@frontend-ui-best-practices 34 installs  https://skills.sh/jinsyin/skills/frontend-ui-best-practices
 60  henryxv/study-platform@nextjs-frontend-testing 29 installs  https://skills.sh/henryxv/study-platform/nextjs-frontend-testing
 61  gosukiwi/clean-code-skills@clean-react-tests 29 installs  https://skills.sh/gosukiwi/clean-code-skills/clean-react-tests
 62  g1joshi/agent-skills@testing-library 14 installs  https://skills.sh/g1joshi/agent-skills/testing-library
 63  code-visionary/react-router-skills@testing-helper 12 installs  https://skills.sh/code-visionary/react-router-skills/testing-helper
 64  bh611627/skillcodex@testing-agent 12 installs  https://skills.sh/bh611627/skillcodex/testing-agent
 65  bcmyguest/personal-skills@react-ts-setup 12 installs  https://skills.sh/bcmyguest/personal-skills/react-ts-setup
 66  saizul/nextjs-react-skills@react-testing 11 installs  https://skills.sh/saizul/nextjs-react-skills/react-testing
 67  masanao-ohba/claude-manifests@react-testing-standards 11 installs  https://skills.sh/masanao-ohba/claude-manifests/react-testing-standards
 68  iulspop/aidd-skills@happy-dom-tests 21 installs  https://skills.sh/iulspop/aidd-skills/happy-dom-tests
 69  qf-studio/navigator@frontend-test 20 installs  https://skills.sh/qf-studio/navigator/frontend-test
 70  callstack/react-native-testing-library@humanizer 13 installs  https://skills.sh/callstack/react-native-testing-library/humanizer
 71  codingthailand/my-agent-skills@setup-vitest-nextjs 19 installs  https://skills.sh/codingthailand/my-agent-skills/setup-vitest-nextjs
 72  oriolrius/pki-manager-web@Vitest 19 installs  https://skills.sh/oriolrius/pki-manager-web/vitest
 73  frankxai/claude-skills-library@remotion-to-hyperframes 19 installs  https://skills.sh/frankxai/claude-skills-library/remotion-to-hyperframes
 74  skills.volces.com@senior-qa 18 installs  https://skills.sh/skills.volces.com/senior-qa
 75  callstack/react-native-testing-library@code-review-excellence 12 installs  https://skills.sh/callstack/react-native-testing-library/code-review-excellence
 76  defuj/opencode-agent-kit@react-testing 9 installs  https://skills.sh/defuj/opencode-agent-kit/react-testing
 77  openclaw/skills@senior-qa 16 installs  https://skills.sh/openclaw/skills/senior-qa
 78  anton-abyzov/specweave@device-testing 16 installs  https://skills.sh/anton-abyzov/specweave/device-testing
 79  vguedz/skills@react-testing 8 installs  https://skills.sh/vguedz/skills/react-testing
 80  iamkhan21/skills@react-testing 8 installs  https://skills.sh/iamkhan21/skills/react-testing
 81  shinpr/claude-code-workflows@typescript-testing 14 installs  https://skills.sh/shinpr/claude-code-workflows/typescript-testing
 82  eugene-ee/affaan-m-ecc@react-testing 7 installs  https://skills.sh/eugene-ee/affaan-m-ecc/react-testing
 83  grishaangelovgh/gemini-cli-agent-skills@react-test-engineer 7 installs  https://skills.sh/grishaangelovgh/gemini-cli-agent-skills/react-test-engineer
 84  magh97/opencode-skills@react-testing 7 installs  https://skills.sh/magh97/opencode-skills/react-testing
 85  manutej/crush-mcp-server@jest-react-testing 13 installs  https://skills.sh/manutej/crush-mcp-server/jest-react-testing
 86  smithery.ai@frontend-testing 13 installs  https://skills.sh/smithery.ai/frontend-testing
 87  nilecui/skillsbase@frontend-testing 12 installs  https://skills.sh/nilecui/skillsbase/frontend-testing
 88  smithery.ai@Vitest 12 installs  https://skills.sh/smithery.ai/vitest
 89  cometchat/cometchat-skills@cometchat-react-testing 12 installs  https://skills.sh/cometchat/cometchat-skills/cometchat-react-testing
 90  rubencr14/agent-skills@web-testing 12 installs  https://skills.sh/rubencr14/agent-skills/web-testing
 91  callstack/react-native-testing-library@doc-coauthoring 8 installs  https://skills.sh/callstack/react-native-testing-library/doc-coauthoring
 92  n6mnguyen/frontend-agent-skills@react-testing 6 installs  https://skills.sh/n6mnguyen/frontend-agent-skills/react-testing
 93  smithery.ai@react-testing 6 installs  https://skills.sh/smithery.ai/react-testing
 94  profinda/ai-skills@profinda-write-a-test 11 installs  https://skills.sh/profinda/ai-skills/profinda-write-a-test
 95  realdreamer/agent-skills@unit-testing-js-ts-react-nextjs 10 installs  https://skills.sh/realdreamer/agent-skills/unit-testing-js-ts-react-nextjs
 96  djankies/claude-configs@testing-components 5 installs  https://skills.sh/djankies/claude-configs/testing-components
 97  cjharmath/claude-agents-skills@react-testing 5 installs  https://skills.sh/cjharmath/claude-agents-skills/react-testing
 98  djankies/claude-configs@testing-hooks 5 installs  https://skills.sh/djankies/claude-configs/testing-hooks
 99  tassosgomes/my-skills@react-testing 5 installs  https://skills.sh/tassosgomes/my-skills/react-testing
100  hkarpinen/agent-skills@react-testing 5 installs  https://skills.sh/hkarpinen/agent-skills/react-testing
```

| Result           | Candidate                                                                         | Disposition             | Reason                                                                                                                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1                | `ulyssesc56/claude-md-best-practices-claude-code-hooks-kit@react-testing-library` | source unavailable      | The source repository returned HTTP 404 on 2026-12-22.                                                                                                                                                                   |
| 2                | `itechmeat/llm-code@react-testing-library`                                        | reputation insufficient | Relevant and MIT-licensed, but an individual's repository with 24 stars. The owner had 30 GitHub followers when checked.                                                                                                 |
| 14               | `affaan-m/ecc@react-testing`                                                      | pending review          | Covers React Testing Library queries, `userEvent` and hooks (MIT). Directly relevant, but its reputation and shipped files are not vetted. Its runner advice targets Vitest and Jest, while `apps/web` uses `node:test`. |
| 15               | `callstack/react-native-testing-library@react-native-testing`                     | scope mismatch          | Tests React Native components. This project has no React Native app.                                                                                                                                                     |
| 17               | `langgenius/dify@frontend-testing`                                                | scope mismatch          | Written for the Dify repository's own `web/` and `packages/dify-ui/` tests.                                                                                                                                              |
| 18               | `margelo/react-native-skills@build-nitro-modules`                                 | scope mismatch          | Builds React Native Nitro Modules.                                                                                                                                                                                       |
| 19               | `jezweb/claude-skills@vitest`                                                     | scope mismatch          | Sets up Vitest in a project. The `apps/web` component tests run on `node:test`.                                                                                                                                          |
| 20               | `alirezarezvani/claude-skills@senior-qa`                                          | scope mismatch          | Generates Jest test stubs and coverage reports with bundled scripts. The `apps/web` component tests run on `node:test`.                                                                                                  |
| 21               | `manutej/luxor-claude-marketplace@jest-react-testing`                             | license unverified      | No license file in the repository. It covers Jest with React Testing Library.                                                                                                                                            |
| 22               | `next-safe-action/skills@safe-action-testing`                                     | scope mismatch          | Tests the `next-safe-action` library, which this project does not use.                                                                                                                                                   |
| 23               | `mindrally/skills@zustand-state-management`                                       | scope mismatch          | Covers Zustand state stores, not component tests.                                                                                                                                                                        |
| 3–13, 16, 24–100 | 89 results                                                                        | below threshold         | Displayed install count is under 1K.                                                                                                                                                                                     |

## Issue 44: FFmpeg filter-option and path validators

**Original decision (2026-12-22):** None installed. Candidates logged: `heygen-com/hyperframes@media-use` (1.9M), `josiahsiegel/claude-plugin-marketplace@ffmpeg-filter-complex-patterns` (173), `spinlock31/…-frame-extract-kit@security-migration-guide` (4.8K), `beverlyk87/ffmpeg-media-pipeline-kit@fastapi-security-headers` (5.9K), `cloudflare/security-audit-skill@security-audit` (157K).

**Corrections:**

- `josiahsiegel/claude-plugin-marketplace@ffmpeg-filter-complex-patterns` (173 installs when logged) is the closest FFmpeg filter result, but not the only one. It is below the 1K-install gate. `ffmpeg filter injection` lists the others.
- The original log omitted the general security skills and FFmpeg tools above 1K that the second query returns.

### Query: ffmpeg filter injection

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:51Z, exit status 0. 25 results.

```text
$ npx -y skills@1.12.1 find ffmpeg filter injection
  1  heygen-com/hyperframes@media-use 1.9M installs  https://skills.sh/heygen-com/hyperframes/media-use
  2  anthonyyp/ai-skills@ffmpeg 1 install  https://skills.sh/anthonyyp/ai-skills/ffmpeg
Partial matches (some terms of "ffmpeg filter injection"):
  3  elementalsouls/claude-bughunter@hunt-ldap 861 installs  https://skills.sh/elementalsouls/claude-bughunter/hunt-ldap
  4  josiahsiegel/claude-plugin-marketplace@ffmpeg-filter-complex-patterns 173 installs  https://skills.sh/josiahsiegel/claude-plugin-marketplace/ffmpeg-filter-complex-patterns
  5  snailsploit/claude-red@offensive-ssti 395 installs  https://skills.sh/snailsploit/claude-red/offensive-ssti
  6  kajisho5/ffmpeg-skill@building-python-mcp-servers 86 installs  https://skills.sh/kajisho5/ffmpeg-skill/building-python-mcp-servers
  7  damionrashford/media-os@ffmpeg-audio-filter 25 installs  https://skills.sh/damionrashford/media-os/ffmpeg-audio-filter
  8  likweitan/abap-skills@badi-enhancement 332 installs  https://skills.sh/likweitan/abap-skills/badi-enhancement
  9  kajisho5/ffmpeg-skill@writing-defect-reports 84 installs  https://skills.sh/kajisho5/ffmpeg-skill/writing-defect-reports
 10  damionrashford/media-os@ffmpeg-video-filter 24 installs  https://skills.sh/damionrashford/media-os/ffmpeg-video-filter
 11  patricio0312rev/skills@guardrails-safety-filter-builder 306 installs  https://skills.sh/patricio0312rev/skills/guardrails-safety-filter-builder
 12  inference-sh/skills@ai-video-generation 14 installs  https://skills.sh/inference-sh/skills/ai-video-generation
 13  benchflow-ai/skillsbench@ffmpeg-video-filters 4 installs  https://skills.sh/benchflow-ai/skillsbench/ffmpeg-video-filters
 14  snailsploit/claude-red@offensive-xss 155 installs  https://skills.sh/snailsploit/claude-red/offensive-xss
 15  galact-byte/galact-skills@hunt-command-injection 4 installs  https://skills.sh/galact-byte/galact-skills/hunt-command-injection
 16  smithery.ai@FFmpeg Video Filters 1 install  https://skills.sh/smithery.ai/ffmpeg-video-filters
 17  snailsploit/claude-red@offensive-xxe 149 installs  https://skills.sh/snailsploit/claude-red/offensive-xxe
 18  lxcxjxhx/hos_skill_workflow@web-rce-001 1 install  https://skills.sh/lxcxjxhx/hos_skill_workflow/web-rce-001
 19  skills.volces.com@FFmpeg Video Filters 1 install  https://skills.sh/skills.volces.com/multilingual-video-dubbing-ffmpeg-video-filters
 20  ecliptic-ai/skills@beat-sync-video-editing 1.9K installs  https://skills.sh/ecliptic-ai/skills/beat-sync-video-editing
 21  mrt0x/bug-bounty-agent-skills@hunt-ldap 44 installs  https://skills.sh/mrt0x/bug-bounty-agent-skills/hunt-ldap
 22  ruizrica/ffmpeg-skill@writing-defect-reports 1 install  https://skills.sh/ruizrica/ffmpeg-skill/writing-defect-reports
 23  n0an/ffmpeg-skill@ffmpeg 530 installs  https://skills.sh/n0an/ffmpeg-skill/ffmpeg
 24  awarexone/agentic-bug-hunter@web2-vuln-classes 41 installs  https://skills.sh/awarexone/agentic-bug-hunter/web2-vuln-classes
 25  ruizrica/ffmpeg-skill@building-python-mcp-servers 1 install  https://skills.sh/ruizrica/ffmpeg-skill/building-python-mcp-servers
```

| Result      | Candidate                                    | Disposition     | Reason                                                                                               |
| ----------- | -------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------- |
| 1           | `heygen-com/hyperframes@media-use`           | scope mismatch  | Creates or sources media for HyperFrames videos. It does not validate filter options.                |
| 20          | `ecliptic-ai/skills@beat-sync-video-editing` | scope mismatch  | Builds `filter_complex` graphs for beat-synced edits. It does not validate untrusted filter options. |
| 2–19, 21–25 | 23 results                                   | below threshold | Displayed install count is under 1K.                                                                 |

### Query: ffmpeg security

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:52Z, exit status 0. 25 results.

```text
$ npx -y skills@1.12.1 find ffmpeg security
  1  spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit@security-migration-guide 4.8K installs  https://skills.sh/spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit/security-migration-guide
  2  beverlyk87/ffmpeg-media-pipeline-kit@fastapi-security-headers 5.9K installs  https://skills.sh/beverlyk87/ffmpeg-media-pipeline-kit/fastapi-security-headers
  3  madmeira/system-optimizer@system-optimizer 6 installs  https://skills.sh/madmeira/system-optimizer/system-optimizer
  4  corvo007/miosub@electron-dev 5 installs  https://skills.sh/corvo007/miosub/electron-dev
  5  ar9av/framesmith@devtool-launch-video 4 installs  https://skills.sh/ar9av/framesmith/devtool-launch-video
  6  anoscranel/agent-skills-subskills@ac-media-pipelines 1 install  https://skills.sh/anoscranel/agent-skills-subskills/ac-media-pipelines
Partial matches (some terms of "ffmpeg security"):
  7  cloudflare/security-audit-skill@security-audit 157.5K installs  https://skills.sh/cloudflare/security-audit-skill/security-audit
  8  digitalsamba/agent-video-toolkit@ffmpeg 23.4K installs  https://skills.sh/digitalsamba/agent-video-toolkit/ffmpeg
  9  firebase/agent-skills@firebase-security-rules-auditor 165.2K installs  https://skills.sh/firebase/agent-skills/firebase-security-rules-auditor
 10  bobbylawrence721/kafka-event-driven-kit@ffmpeg 5.9K installs  https://skills.sh/bobbylawrence721/kafka-event-driven-kit/ffmpeg
 11  better-auth/skills@better-auth-security-best-practices 56.1K installs  https://skills.sh/better-auth/skills/better-auth-security-best-practices
 12  schultz24/react-compiler-kit@ffmpeg-video-concat 10K installs  https://skills.sh/schultz24/react-compiler-kit/ffmpeg-video-concat
 13  getsentry/skills@security-review 27.4K installs  https://skills.sh/getsentry/skills/security-review
 14  schultz24/react-compiler-kit@ffmpeg-subtitle-burn 10K installs  https://skills.sh/schultz24/react-compiler-kit/ffmpeg-subtitle-burn
 15  addyosmani/agent-skills@security-and-hardening 107.6K installs  https://skills.sh/addyosmani/agent-skills/security-and-hardening
 16  schultz24/react-compiler-kit@ffmpeg-hls-transcode 10K installs  https://skills.sh/schultz24/react-compiler-kit/ffmpeg-hls-transcode
 17  firebase/agent-skills@firestore-security-rules-auditor 20.4K installs  https://skills.sh/firebase/agent-skills/firestore-security-rules-auditor
 18  schultz24/react-compiler-kit@ffmpeg-frame-extract 10K installs  https://skills.sh/schultz24/react-compiler-kit/ffmpeg-frame-extract
 19  openai/skills@security-best-practices 15.4K installs  https://skills.sh/openai/skills/security-best-practices
 20  schultz24/react-compiler-kit@ffmpeg-audio-muxing 10K installs  https://skills.sh/schultz24/react-compiler-kit/ffmpeg-audio-muxing
 21  openai/skills@security-threat-model 11.2K installs  https://skills.sh/openai/skills/security-threat-model
 22  kajisho5/ffmpeg-skill@ffmpeg-skill 6.6K installs  https://skills.sh/kajisho5/ffmpeg-skill/ffmpeg-skill
 23  superagent-ai/skills@skill-security 48.6K installs  https://skills.sh/superagent-ai/skills/skill-security
 24  betty4631/ai-agents-mcp-kit@ffmpeg 4.3K installs  https://skills.sh/betty4631/ai-agents-mcp-kit/ffmpeg
 25  superagent-ai/skills@ci-cd-security 47.9K installs  https://skills.sh/superagent-ai/skills/ci-cd-security
```

| Result | Candidate                                                                           | Disposition        | Reason                                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1      | `spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit@security-migration-guide` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 2      | `beverlyk87/ffmpeg-media-pipeline-kit@fastapi-security-headers`                     | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 7      | `cloudflare/security-audit-skill@security-audit`                                    | scope mismatch     | General multi-phase codebase audit. Its SKILL.md has no FFmpeg guidance.                                                                                 |
| 8      | `digitalsamba/agent-video-toolkit@ffmpeg`                                           | scope mismatch     | Converts, resizes and compresses media assets. It does not validate filter options or paths.                                                             |
| 9      | `firebase/agent-skills@firebase-security-rules-auditor`                             | scope mismatch     | Audits Firebase security rules. This project does not use Firebase.                                                                                      |
| 10     | `bobbylawrence721/kafka-event-driven-kit@ffmpeg`                                    | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 11     | `better-auth/skills@better-auth-security-best-practices`                            | scope mismatch     | Hardens the Better Auth library. This project does not use it.                                                                                           |
| 12     | `schultz24/react-compiler-kit@ffmpeg-video-concat`                                  | source unavailable | Same decision as `ffmpeg video` #1.                                                                                                                      |
| 13     | `getsentry/skills@security-review`                                                  | scope mismatch     | General application code review. Its SKILL.md has no FFmpeg guidance.                                                                                    |
| 14     | `schultz24/react-compiler-kit@ffmpeg-subtitle-burn`                                 | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 15     | `addyosmani/agent-skills@security-and-hardening`                                    | scope mismatch     | General OWASP-style hardening. Its SKILL.md has no FFmpeg guidance.                                                                                      |
| 16     | `schultz24/react-compiler-kit@ffmpeg-hls-transcode`                                 | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 17     | `firebase/agent-skills@firestore-security-rules-auditor`                            | scope mismatch     | Audits Firestore rules, per its skills.sh listing. This project does not use Firestore. The skill is no longer in the source tree at the commit checked. |
| 18     | `schultz24/react-compiler-kit@ffmpeg-frame-extract`                                 | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 19     | `openai/skills@security-best-practices`                                             | scope mismatch     | General secure-coding review for Python, JavaScript/TypeScript and Go. Its SKILL.md has no FFmpeg guidance.                                              |
| 20     | `schultz24/react-compiler-kit@ffmpeg-audio-muxing`                                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 21     | `openai/skills@security-threat-model`                                               | scope mismatch     | Writes a threat model for a repository. It does not cover validator design.                                                                              |
| 22     | `kajisho5/ffmpeg-skill@ffmpeg-skill`                                                | scope mismatch     | A video-editing toolkit. #44 needs option allowlists inside this project's own validators.                                                               |
| 23     | `superagent-ai/skills@skill-security`                                               | scope mismatch     | Audits AI agent skills before they are installed. It does not cover media validators.                                                                    |
| 24     | `betty4631/ai-agents-mcp-kit@ffmpeg`                                                | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                                   |
| 25     | `superagent-ai/skills@ci-cd-security`                                               | scope mismatch     | Scans GitHub Actions workflows. It does not cover FFmpeg validators.                                                                                     |
| 3–6    | 4 results                                                                           | below threshold    | Displayed install count is under 1K.                                                                                                                     |

## Issues 81 and 82: API body limits and PostgreSQL pool timeouts

**Original decision (2026-12-22):** None installed. `nestjs-expert` covers the NestJS side. Candidates logged: `supabase/agent-skills@supabase-postgres-best-practices` (527K), `prisma/skills@prisma-postgres*` (480K), `agents-inc/skills@api-database-postgresql` (69), `jacob-balslev/skills@connection-pooling` (8), `dolphinllc/…@express-security-scan` (11), `arcjet/skills@protect-route` (7), and one offensive WAF-bypass skill (93).

**Corrections:**

- The original log said the Supabase skill covers only schema, SQL and RLS on Supabase. That was wrong. The skill covers Postgres anywhere, including [connection pooling](https://github.com/supabase/agent-skills/blob/c9be0e931b7930f7d02126d04774d904c381e7d7/skills/supabase-postgres-best-practices/references/conn-pooling.md), [idle timeouts](https://github.com/supabase/agent-skills/blob/c9be0e931b7930f7d02126d04774d904c381e7d7/skills/supabase-postgres-best-practices/references/conn-idle-timeout.md) and a [`statement_timeout` example](https://github.com/supabase/agent-skills/blob/c9be0e931b7930f7d02126d04774d904c381e7d7/skills/supabase-postgres-best-practices/references/lock-short-transactions.md).
- Issue #82 needs something narrower: the node-postgres `Pool` client options `connectionTimeoutMillis`, `query_timeout` and `statement_timeout`, and how the API behaves when the database stops answering. The Supabase guidance is server-side and pooler-side SQL and configuration.
- The original log also omitted several pooling kits above 1K. Their source repositories return HTTP 404.

### Query: node-postgres pool

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:09:04Z, exit status 0. 25 results.

```text
$ npx -y skills@1.12.1 find node-postgres pool
  1  supabase/agent-skills@supabase-postgres-best-practices 528.1K installs  https://skills.sh/supabase/agent-skills/supabase-postgres-best-practices
  2  prisma/skills@prisma-postgres 480.8K installs  https://skills.sh/prisma/skills/prisma-postgres
  3  prisma/skills@prisma-postgres-setup 475.7K installs  https://skills.sh/prisma/skills/prisma-postgres-setup
  4  agents-inc/skills@api-database-postgresql 69 installs  https://skills.sh/agents-inc/skills/api-database-postgresql
  5  jacob-balslev/skills@connection-pooling 8 installs  https://skills.sh/jacob-balslev/skills/connection-pooling
  6  jacob-balslev/skill-graph@connection-pooling 2 installs  https://skills.sh/jacob-balslev/skill-graph/connection-pooling
  7  grzywn/skills@nestjs-connection-pool 1 install  https://skills.sh/grzywn/skills/nestjs-connection-pool
Partial matches (some terms of "node-postgres pool"):
  8  statorturret13/github-actions-cicd-kit@postgres-pgbouncer-pooling 12.6K installs  https://skills.sh/statorturret13/github-actions-cicd-kit/postgres-pgbouncer-pooling
  9  shubhamtaywade82/node-agent-skills@node-postgresql-persistence 1 install  https://skills.sh/shubhamtaywade82/node-agent-skills/node-postgresql-persistence
 10  bass590/angular-signals-kit@drizzle-connection-pooling 9.6K installs  https://skills.sh/bass590/angular-signals-kit/drizzle-connection-pooling
 11  kubernetes75/windsurf-cascade-kit@cloudflare-vitest-pool-workers 8.9K installs  https://skills.sh/kubernetes75/windsurf-cascade-kit/cloudflare-vitest-pool-workers
 12  sickn33/agentic-awesome-skills@azure-postgres-ts 72 installs  https://skills.sh/sickn33/agentic-awesome-skills/azure-postgres-ts
 13  harbor403/cloudflare-vitest-pool-workers-cloudflare-miniflare-local-kit@cloudflare-vitest-pool-workers 4.1K installs  https://skills.sh/harbor403/cloudflare-vitest-pool-workers-cloudflare-miniflare-local-kit/cloudflare-vitest-pool-workers
 14  bass590/angular-signals-kit@prisma-accelerate-pooling 5.3K installs  https://skills.sh/bass590/angular-signals-kit/prisma-accelerate-pooling
 15  microsoft/skills@azure-postgres-ts 1 install  https://skills.sh/microsoft/skills/azure-postgres-ts
 16  wyattlevine1414/ai-broll-generator-ai-image-architecture-kit@supabase-connection-pooling 4.7K installs  https://skills.sh/wyattlevine1414/ai-broll-generator-ai-image-architecture-kit/supabase-connection-pooling
 17  qwexs/kysely-postgres-skill@kysely-postgres 17 installs  https://skills.sh/qwexs/kysely-postgres-skill/kysely-postgres
 18  charliehenderson60484/image-to-video-unreal-engine-kit@solidity-uniswap-v4-pool 3.6K installs  https://skills.sh/charliehenderson60484/image-to-video-unreal-engine-kit/solidity-uniswap-v4-pool
 19  andrewsrigom/agent-skills@drizzle-orm-drivers-and-runtimes 16 installs  https://skills.sh/andrewsrigom/agent-skills/drizzle-orm-drivers-and-runtimes
 20  handshakedaemon9590/qdrant-rojo-wally-workflow-kit@drizzle-connection-pooling 3.6K installs  https://skills.sh/handshakedaemon9590/qdrant-rojo-wally-workflow-kit/drizzle-connection-pooling
 21  getcolors/postgres-ha@package-postgres-ha-green 8 installs  https://skills.sh/getcolors/postgres-ha/package-postgres-ha-green
 22  handshakedaemon9590/qdrant-rojo-wally-workflow-kit@prisma-accelerate-pooling 3.6K installs  https://skills.sh/handshakedaemon9590/qdrant-rojo-wally-workflow-kit/prisma-accelerate-pooling
 23  openapisable25081/react-native-api-design-react-deployment-kit@cloudflare-vitest-pool-workers 3.4K installs  https://skills.sh/openapisable25081/react-native-api-design-react-deployment-kit/cloudflare-vitest-pool-workers
 24  cipherstash/stack@stash-postgres 7 installs  https://skills.sh/cipherstash/stack/stash-postgres
 25  santosc550/tracy-frame-profiler-tradingview-pine-script-kit@postgres-pgbouncer-pooling 2.9K installs  https://skills.sh/santosc550/tracy-frame-profiler-tradingview-pine-script-kit/postgres-pgbouncer-pooling
```

| Result                         | Candidate                                                                                                | Disposition        | Reason                                                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1                              | `supabase/agent-skills@supabase-postgres-best-practices`                                                 | scope mismatch     | Covers Postgres pooling, idle timeouts and `statement_timeout` in general. It does not cover the node-postgres `Pool` client options #82 needs. |
| 2                              | `prisma/skills@prisma-postgres`                                                                          | scope mismatch     | Deprecated alias for `prisma-postgres-setup`, which provisions a hosted Prisma Postgres database.                                               |
| 3                              | `prisma/skills@prisma-postgres-setup`                                                                    | scope mismatch     | Provisions a hosted Prisma Postgres database. This project does not use Prisma.                                                                 |
| 8                              | `statorturret13/github-actions-cicd-kit@postgres-pgbouncer-pooling`                                      | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 10                             | `bass590/angular-signals-kit@drizzle-connection-pooling`                                                 | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 11                             | `kubernetes75/windsurf-cascade-kit@cloudflare-vitest-pool-workers`                                       | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 13                             | `harbor403/cloudflare-vitest-pool-workers-cloudflare-miniflare-local-kit@cloudflare-vitest-pool-workers` | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 14                             | `bass590/angular-signals-kit@prisma-accelerate-pooling`                                                  | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 16                             | `wyattlevine1414/ai-broll-generator-ai-image-architecture-kit@supabase-connection-pooling`               | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 18                             | `charliehenderson60484/image-to-video-unreal-engine-kit@solidity-uniswap-v4-pool`                        | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 20                             | `handshakedaemon9590/qdrant-rojo-wally-workflow-kit@drizzle-connection-pooling`                          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 22                             | `handshakedaemon9590/qdrant-rojo-wally-workflow-kit@prisma-accelerate-pooling`                           | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 23                             | `openapisable25081/react-native-api-design-react-deployment-kit@cloudflare-vitest-pool-workers`          | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 25                             | `santosc550/tracy-frame-profiler-tradingview-pine-script-kit@postgres-pgbouncer-pooling`                 | source unavailable | The source repository returned HTTP 404 on 2026-12-22.                                                                                          |
| 4–7, 9, 12, 15, 17, 19, 21, 24 | 11 results                                                                                               | below threshold    | Displayed install count is under 1K.                                                                                                            |

### Query: express body size limit

Re-run 2026-12-22 for QA. Batch time 2026-12-22T13:03:14Z. Check run 2026-12-22T13:08:49Z, exit status 0. 25 results.

```text
$ npx -y skills@1.12.1 find express body size limit
No skills matched every term in "express body size limit". Partial matches:
  1  smartworldarafath/rea_skill@offensive-waf-bypass 93 installs  https://skills.sh/smartworldarafath/rea_skill/offensive-waf-bypass
  2  dolphinllc/claude-security-skills@express-security-scan 11 installs  https://skills.sh/dolphinllc/claude-security-skills/express-security-scan
  3  arcjet/skills@protect-route 7 installs  https://skills.sh/arcjet/skills/protect-route
  4  michaelmontano/hoffman-tools@dark-side-stomp 1 install  https://skills.sh/michaelmontano/hoffman-tools/dark-side-stomp
  5  wenerme/ai@orpc-docs 6 installs  https://skills.sh/wenerme/ai/orpc-docs
  6  medusajs/medusa@fixing-bugs 4 installs  https://skills.sh/medusajs/medusa/fixing-bugs
  7  sanmanchekar/skills-library@api-design-node-express 1 install  https://skills.sh/sanmanchekar/skills-library/api-design-node-express
  8  ali-master/skills@oRPC Body Limit Plugin 9 installs  https://skills.sh/ali-master/skills/orpc-body-limit-plugin
  9  hironow/skills@add-request-protection 5 installs  https://skills.sh/hironow/skills/add-request-protection
 10  dreadnode/capabilities@h2-waf-bypass 5 installs  https://skills.sh/dreadnode/capabilities/h2-waf-bypass
 11  whobat/ai-agent-skills@retail-pos-fleet-health 3 installs  https://skills.sh/whobat/ai-agent-skills/retail-pos-fleet-health
 12  outofcoffee/skills@github-attach-images 3 installs  https://skills.sh/outofcoffee/skills/github-attach-images
 13  sarbash1994/qa-automation-skills@qa-api-tests 2 installs  https://skills.sh/sarbash1994/qa-automation-skills/qa-api-tests
 14  xsymbiose/roblox-esp-skills@roblox-esp-chams 3 installs  https://skills.sh/xsymbiose/roblox-esp-skills/roblox-esp-chams
 15  nandhu-44/secure-vibe-coding@secure-web 1 install  https://skills.sh/nandhu-44/secure-vibe-coding/secure-web
 16  rexo77/axiomui@axiomui-typography 2 installs  https://skills.sh/rexo77/axiomui/axiomui-typography
 17  iv01di21/agent-skills@backend-development 1 install  https://skills.sh/iv01di21/agent-skills/backend-development
 18  skillsmithhq/skills@payload-size-check 2 installs  https://skills.sh/skillsmithhq/skills/payload-size-check
 19  george11642/george-plugins@backend-data 1 install  https://skills.sh/george11642/george-plugins/backend-data
 20  drmxrcy/secaudit@auth 1 install  https://skills.sh/drmxrcy/secaudit/auth
 21  qala.lol@backend-hardening 1 install  https://skills.sh/qala.lol/backend-hardening
 22  firmansyahn/startechnica-agents@nextjs-data 1 install  https://skills.sh/firmansyahn/startechnica-agents/nextjs-data
 23  nuu-maan/skill@backend-hardening 1 install  https://skills.sh/nuu-maan/skill/backend-hardening
 24  elixir-piloting/r2-skill@r2-uploads 1 install  https://skills.sh/elixir-piloting/r2-skill/r2-uploads
 25  dantaspaulo/check-pre-lancamento@check-pre-lancamento 1 install  https://skills.sh/dantaspaulo/check-pre-lancamento/check-pre-lancamento
```

| Result | Candidate  | Disposition     | Reason                               |
| ------ | ---------- | --------------- | ------------------------------------ |
| 1–25   | 25 results | below threshold | Displayed install count is under 1K. |

## Source evidence

Checked with `gh api repos/<owner>/<repo>` on 2026-12-22 between 13:05:06Z and 13:05:59Z, except `zgupta424/markdown-clerk-kit` at 13:16:47Z. The list covers every GitHub source of a result at or above 1K installs. “No license detected” means GitHub reported none for the repository. “Unrecognised license” means a license file exists but GitHub could not classify it. Stars are context, not a gate.

### Reachable repositories

- `AbubakrChan/product-launch-motion`: individual, MIT, 638 stars, not archived. SKILL.md read: [product-launch-motion](https://github.com/AbubakrChan/product-launch-motion/blob/edbfb105382f21507bad895d8b5f6e0faa67487c/SKILL.md).
- `addyosmani/agent-skills`: individual, MIT, 126,193 stars, not archived. SKILL.md read: [security-and-hardening](https://github.com/addyosmani/agent-skills/blob/6d9652ef3c1d10676d2bd61284e66c86cd3c6b41/skills/security-and-hardening/SKILL.md).
- `affaan-m/ECC`: individual, MIT, 326,604 stars, not archived. SKILL.md read: [react-testing](https://github.com/affaan-m/ECC/blob/40de59afeb0e345d880c9847ee7e4abaf77a918e/.kiro/skills/react-testing/SKILL.md), [video-editing](https://github.com/affaan-m/ECC/blob/40de59afeb0e345d880c9847ee7e4abaf77a918e/.agents/skills/video-editing/SKILL.md).
- `alirezarezvani/claude-skills`: individual, MIT, 31,535 stars, not archived. SKILL.md read: [senior-qa](https://github.com/alirezarezvani/claude-skills/blob/40b19f35dbeb989f87fae219f700cbc7af635a61/engineering-team/skills/senior-qa/SKILL.md).
- `better-auth/skills`: organisation, no license detected, 236 stars, not archived. SKILL.md read: [better-auth-security-best-practices](https://github.com/better-auth/skills/blob/20c9e88a5c007461a703f1c213572b073196113e/security/SKILL.md).
- `callstack/react-native-testing-library`: organisation, MIT, 3,437 stars, not archived. SKILL.md read: [react-native-testing](https://github.com/callstack/react-native-testing-library/blob/e2d987e3a7bdd16ce906efb9173b415ab06fcaa1/skills/react-native-testing/SKILL.md).
- `cloudflare/security-audit-skill`: organisation, MIT, 89,533 stars, not archived. SKILL.md read: [security-audit](https://github.com/cloudflare/security-audit-skill/blob/ff8913ca900023b4b50b7d0db54fb9c321d7d29f/skills/security-audit/SKILL.md).
- `coreyhaines31/makerskills`: individual, MIT, 999 stars, not archived. SKILL.md read: [watch-video](https://github.com/coreyhaines31/makerskills/blob/d1ca17e61d017b2c68570e7b5261546efcda88d2/skills/watch-video/SKILL.md).
- `Crontap/skills`: organisation, MIT, 1 star, not archived. SKILL.md read: [crontap-retries-and-idempotency](https://github.com/Crontap/skills/blob/c1184007ff8b43f36c75a962bc397890401dfd8d/skills/crontap-retries-and-idempotency/SKILL.md).
- `curiositech/some_claude_skills`: organisation, MIT, 299 stars, not archived. SKILL.md read: [video-processing-editing](https://github.com/curiositech/some_claude_skills/blob/f3688811a5be25896a1522bb3161532728d2db30/.claude/skills/video-processing-editing/SKILL.md).
- `digitalsamba/agent-video-toolkit`: organisation, MIT, 3,123 stars, not archived. SKILL.md read: [ffmpeg](https://github.com/digitalsamba/agent-video-toolkit/blob/b8e01af0c2bfd58ee8a6000d306573b12f11bc52/.claude/skills/ffmpeg/SKILL.md).
- `dodopayments/skills`: organisation, MIT, 15 stars, not archived. SKILL.md read: [dodo-payments](https://github.com/dodopayments/skills/blob/4ca80e80663fc9eb2bec0da0eaa52ad2b4545eb4/dodo-payments/dodo-payments/SKILL.md).
- `doorlessai/stickman-video-director`: organisation, MIT, 13,134 stars, not archived. SKILL.md read: [directing-stickman-videos](https://github.com/doorlessai/stickman-video-director/blob/fe587eb7ffb79d36af65e1d264fb1878eefe3f0a/skills/directing-stickman-videos/SKILL.md).
- `ecliptic-ai/skills`: organisation, MIT, 1 star, not archived. SKILL.md read: [beat-sync-video-editing](https://github.com/ecliptic-ai/skills/blob/c96bd2c75be8d6e131784248bfb089fd4af1df94/plugins/ecliptic/skills/beat-sync-video-editing/SKILL.md).
- `fabriqaai/ffmpeg-analyse-video-skill`: organisation, no license detected, 40 stars, not archived. SKILL.md read: [ffmpeg-analyse-video](https://github.com/fabriqaai/ffmpeg-analyse-video-skill/blob/8d2e377419e34cece9b11213a711d57fdf109f06/SKILL.md).
- `firebase/agent-skills`: organisation, Apache-2.0, 553 stars, not archived. SKILL.md read: [firebase-security-rules-auditor](https://github.com/firebase/agent-skills/blob/6bacac67107360520b53232f54c1cd44e373a813/skills/firebase-security-rules-auditor/SKILL.md).
- `forcedotcom/sf-skills`: organisation, Apache-2.0, 1,790 stars, not archived. SKILL.md read: [service-itsm-agentic-setup-employee-agent-configure](https://github.com/forcedotcom/sf-skills/blob/fab973be4785b7f18d776479b74636c62490bb04/plugins/builder/service-itsm/skills/service-itsm-agentic-setup-employee-agent-configure/SKILL.md), [service-itsm-agentic-setup-fulfiller-agent-configure](https://github.com/forcedotcom/sf-skills/blob/fab973be4785b7f18d776479b74636c62490bb04/plugins/builder/service-itsm/skills/service-itsm-agentic-setup-fulfiller-agent-configure/SKILL.md).
- `getsentry/skills`: organisation, Apache-2.0, 1,267 stars, not archived. SKILL.md read: [gha-security-review](https://github.com/getsentry/skills/blob/c6bfe453920f579a497019f3b03e8adbf182c32d/skills/gha-security-review/SKILL.md), [security-review](https://github.com/getsentry/skills/blob/c6bfe453920f579a497019f3b03e8adbf182c32d/skills/security-review/SKILL.md).
- `github/awesome-copilot`: organisation, MIT, 42,347 stars, not archived. SKILL.md read: [bigquery-pipeline-audit](https://github.com/github/awesome-copilot/blob/162f673bfd07588d9b5ae48517b5327cbe93dc54/skills/bigquery-pipeline-audit/SKILL.md), [codeql](https://github.com/github/awesome-copilot/blob/162f673bfd07588d9b5ae48517b5327cbe93dc54/skills/codeql/SKILL.md), [github-actions-hardening](https://github.com/github/awesome-copilot/blob/162f673bfd07588d9b5ae48517b5327cbe93dc54/skills/github-actions-hardening/SKILL.md), [reviewing-oracle-to-postgres-migration](https://github.com/github/awesome-copilot/blob/162f673bfd07588d9b5ae48517b5327cbe93dc54/skills/reviewing-oracle-to-postgres-migration/SKILL.md).
- `giuseppe-trisciuoglio/developer-kit`: individual, MIT, 384 stars, not archived. SKILL.md read: [nestjs](https://github.com/giuseppe-trisciuoglio/developer-kit/blob/fe73fb33a09ee6562eeec7415a3f9a3bcf795177/plugins/developer-kit-typescript/skills/nestjs/SKILL.md), [typescript-security-review](https://github.com/giuseppe-trisciuoglio/developer-kit/blob/fe73fb33a09ee6562eeec7415a3f9a3bcf795177/plugins/developer-kit-typescript/skills/typescript-security-review/SKILL.md).
- `google-gemini/gemini-skills`: organisation, Apache-2.0, 7,696 stars, not archived. SKILL.md read: [gemini-omni-flash-api](https://github.com/google-gemini/gemini-skills/blob/f4f25e3c8b55af599231b0a00f97dfd56d031cb2/skills/gemini-omni-flash-api/SKILL.md).
- `heygen-com/hyperframes`: organisation, Apache-2.0, 111,872 stars, not archived. SKILL.md read: [hyperframes](https://github.com/heygen-com/hyperframes/blob/063345f08853e9d28a6d1e3d73d2e439258ff0f0/skills/hyperframes/SKILL.md), [media-use](https://github.com/heygen-com/hyperframes/blob/063345f08853e9d28a6d1e3d73d2e439258ff0f0/skills/media-use/SKILL.md).
- `inngest/inngest-skills`: organisation, unrecognised license, 31 stars, not archived. SKILL.md read: [inngest-durable-functions](https://github.com/inngest/inngest-skills/blob/082798a627bbe9c3ed3a6638a9f56116a035f122/skills/inngest-durable-functions/SKILL.md), [inngest-events](https://github.com/inngest/inngest-skills/blob/082798a627bbe9c3ed3a6638a9f56116a035f122/skills/inngest-events/SKILL.md).
- `itechmeat/llm-code`: individual, MIT, 24 stars, not archived. SKILL.md read: [react-testing-library](https://github.com/itechmeat/llm-code/blob/509c4e00400e83eced7a4313cd34de87698e63c2/skills/react-testing-library/SKILL.md).
- `Jeffallan/claude-skills`: individual, MIT, 12,766 stars, not archived. SKILL.md read: [nestjs-expert](https://github.com/Jeffallan/claude-skills/blob/2a775921812cc1621a104c29adc2a72d0d243b9d/plugin/skills/nestjs-expert/SKILL.md).
- `jezweb/claude-skills`: individual, MIT, 1,158 stars, not archived. SKILL.md read: [vitest](https://github.com/jezweb/claude-skills/blob/1260fa7439b36b18dbf16648ccc7fb44783f6c23/plugins/dev-tools/skills/vitest/SKILL.md).
- `kajisho5/ffmpeg-skill`: individual, MIT, 18,486 stars, not archived. SKILL.md read: [ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill/blob/6e452fe4f3f1d15787a02c061e4a7736bf1fa2b6/skills/ffmpeg-skill/SKILL.md).
- `langgenius/dify`: organisation, unrecognised license, 163,534 stars, not archived. SKILL.md read: [frontend-testing](https://github.com/langgenius/dify/blob/29472d4e84cb642741e7fc6512a07556f6af293a/.agents/skills/frontend-testing/SKILL.md).
- `ljagiello/ctf-skills`: individual, MIT, 3,912 stars, not archived. SKILL.md read: [ctf-pwn](https://github.com/ljagiello/ctf-skills/blob/64e914a66e4496963723918c0ad254b4e390e258/ctf-pwn/SKILL.md).
- `MakeMyClip/editor`: organisation, MIT, 135 stars, not archived. SKILL.md read: [editor](https://github.com/MakeMyClip/editor/blob/c1873ff7c2737f5a90311c73d1d63085acde40b4/skills/editor/SKILL.md).
- `manutej/luxor-claude-marketplace`: individual, no license detected, 65 stars, not archived. SKILL.md read: [jest-react-testing](https://github.com/manutej/luxor-claude-marketplace/blob/1861cc9720d5656410415e5c19b06bef3e4609e8/plugins/luxor-frontend-essentials/skills/jest-react-testing/SKILL.md).
- `margelo/react-native-skills`: organisation, no license detected, 188 stars, not archived. SKILL.md read: [build-nitro-modules](https://github.com/margelo/react-native-skills/blob/d774c5108c38ecf33dd9ecef5c55ee699ce268d0/skills/build-nitro-modules/SKILL.md).
- `mattpocock/skills`: individual, MIT, 355,118 stars, not archived. SKILL.md read: [git-guardrails-claude-code](https://github.com/mattpocock/skills/blob/6634aff3416b6cd9cc6ac825ab68349096ff35eb/skills/misc/git-guardrails-claude-code/SKILL.md).
- `mcollina/skills`: individual, MIT, 2,004 stars, not archived. SKILL.md read: [octocat](https://github.com/mcollina/skills/blob/80b0da77af6efaed18e8741d9905cac5b95ead08/skills/octocat/SKILL.md).
- `Melvynx/video-agent-skills`: individual, MIT, 338 stars, not archived. SKILL.md read: [broll](https://github.com/Melvynx/video-agent-skills/blob/537c354e2429210a93b0dba8128624556362465a/skills/broll/SKILL.md), [short-editing](https://github.com/Melvynx/video-agent-skills/blob/537c354e2429210a93b0dba8128624556362465a/skills/short-editing/SKILL.md), [steal](https://github.com/Melvynx/video-agent-skills/blob/537c354e2429210a93b0dba8128624556362465a/skills/steal/SKILL.md), [studio-setup](https://github.com/Melvynx/video-agent-skills/blob/537c354e2429210a93b0dba8128624556362465a/skills/studio-setup/SKILL.md).
- `microsoft/azure-skills`: organisation, MIT, 1,726 stars, not archived. SKILL.md read: [azure-compliance](https://github.com/microsoft/azure-skills/blob/c1ec25e7d32522928a97abf20247435bb4773378/.github/plugins/azure-skills/skills/azure-compliance/SKILL.md).
- `Mindrally/skills`: organisation, Apache-2.0, 338 stars, not archived. SKILL.md read: [zustand-state-management](https://github.com/Mindrally/skills/blob/7682ca77710e0971eab4e0ae5dddfa281aea0ba5/zustand-state-management/SKILL.md).
- `mrgoonie/claudekit-skills`: individual, no license detected, 2,265 stars, not archived. SKILL.md read: [backend-development](https://github.com/mrgoonie/claudekit-skills/blob/80113d86bc4407f105af40a2c4ea58194f7c370a/.claude/skills/backend-development/SKILL.md).
- `n8n-io/skills`: organisation, Apache-2.0, 681 stars, not archived. SKILL.md read: [n8n-data-tables-official](https://github.com/n8n-io/skills/blob/626f50fdf2934116eea2c5469339e03d2d524e83/skills/n8n-data-tables-official/SKILL.md).
- `next-safe-action/skills`: organisation, no license detected, 1 star, not archived. SKILL.md read: [safe-action-testing](https://github.com/next-safe-action/skills/blob/552724c9b3fd2add5852367ed7107874dd69f44e/skills/safe-action-testing/SKILL.md).
- `nonlooped/roblox-suite`: individual, MIT, 53 stars, not archived. SKILL.md read: [roblox-gamepasses](https://github.com/nonlooped/roblox-suite/blob/dd9a1daa24519385a028c28784d264f1e92bd10a/roblox-gamepasses/SKILL.md).
- `NVIDIA/skills`: organisation, Apache-2.0, 4,582 stars, not archived. SKILL.md read: [tao-train-ocdnet](https://github.com/NVIDIA/skills/blob/6082b69f5fc93f713e7a5a59f6a54708e34bb82d/plugins/nvidia-tao-toolkit/skills/tao-train-ocdnet/SKILL.md).
- `openai/skills`: organisation, no license detected, 30,697 stars, not archived. SKILL.md read: [security-best-practices](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/security-best-practices/SKILL.md), [security-threat-model](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/security-threat-model/SKILL.md).
- `openclaw/openclaw`: organisation, MIT, 396,612 stars, not archived. The listed skill was not found, so no SKILL.md was read.
- `oxbshw/watch-skill`: individual, MIT, 697 stars, not archived. SKILL.md read: [recovering-from-errors](https://github.com/oxbshw/watch-skill/blob/f1317c8fe64744a606c31867b05fbbe3144268c6/skills/recovering-from-errors/SKILL.md).
- `planetscale/database-skills`: organisation, MIT, 760 stars, not archived. SKILL.md read: [neki](https://github.com/planetscale/database-skills/blob/f6ed002d03084cb39c01d1d58904d47a36f5322a/skills/neki/SKILL.md).
- `prisma/prisma-next`: organisation, Apache-2.0, 405 stars, archived. SKILL.md read: [prisma-next-runtime](https://github.com/prisma/prisma-next/blob/55458c441d2cf452028c22eed21370447720840a/skills/prisma-next-runtime/SKILL.md).
- `prisma/skills`: organisation, MIT, 87 stars, not archived. SKILL.md read: [prisma-postgres](https://github.com/prisma/skills/blob/92986ad575a33dfb0ed511d7d8a388598d34e2c0/prisma-postgres/SKILL.md), [prisma-postgres-setup](https://github.com/prisma/skills/blob/92986ad575a33dfb0ed511d7d8a388598d34e2c0/prisma-postgres-setup/SKILL.md).
- `resend/resend-skills`: organisation, MIT, 226 stars, not archived. SKILL.md read: [resend](https://github.com/resend/resend-skills/blob/4cecb12d6cd1ccf7764688bba9104e261ac21a89/skills/resend/SKILL.md).
- `samber/cc-skills-golang`: individual, MIT, 4,189 stars, not archived. SKILL.md read: [golang-continuous-integration](https://github.com/samber/cc-skills-golang/blob/545e9d9aaf00df6a5ac8ff6c7bb3f977a6621bbf/skills/golang-continuous-integration/SKILL.md).
- `samber/developer-platform-skills`: individual, MIT, 16 stars, not archived. SKILL.md read: [api-error-design](https://github.com/samber/developer-platform-skills/blob/0c4e206b1b5967619f9dfe47ca1a6b5e3182d0f9/skills/api-error-design/SKILL.md), [api-idempotency-retry](https://github.com/samber/developer-platform-skills/blob/0c4e206b1b5967619f9dfe47ca1a6b5e3182d0f9/skills/api-idempotency-retry/SKILL.md), [mcp-server-offering](https://github.com/samber/developer-platform-skills/blob/0c4e206b1b5967619f9dfe47ca1a6b5e3182d0f9/skills/mcp-server-offering/SKILL.md), [webhook-platform-design](https://github.com/samber/developer-platform-skills/blob/0c4e206b1b5967619f9dfe47ca1a6b5e3182d0f9/skills/webhook-platform-design/SKILL.md).
- `scenario-labs/skills`: organisation, MIT, 5,934 stars, not archived. SKILL.md read: [scenario-seedance-music-video](https://github.com/scenario-labs/skills/blob/208936255772598e9e64f83a5f6873ea882c474f/skills/scenario-seedance-music-video/SKILL.md).
- `semgrep/skills`: organisation, unrecognised license, 365 stars, not archived. SKILL.md read: [code-security](https://github.com/semgrep/skills/blob/68177b8830f96cd9d10dacbb14dde2566360503d/skills/code-security/SKILL.md).
- `sickn33/agentic-awesome-skills`: individual, MIT, 54,015 stars, not archived. SKILL.md read: [nestjs-expert](https://github.com/sickn33/agentic-awesome-skills/blob/9eec135898e50bdebebd8239a5ef102c23ead813/plugins/agentic-awesome-skills-claude/skills/nestjs-expert/SKILL.md).
- `souliane/skills`: individual, MIT, 1 star, not archived. SKILL.md read: [ac-reviewing-codebase](https://github.com/souliane/skills/blob/f31a3169267293c2be587c4dd8642b06523770db/ac-reviewing-codebase/SKILL.md).
- `sundial-org/awesome-openclaw-skills`: organisation, no license detected, 677 stars, not archived. SKILL.md read: [ffmpeg-video-editor](https://github.com/sundial-org/awesome-openclaw-skills/blob/b80cde2ef85241dd4fd54a1b934f5e22835f78ba/skills/ffmpeg-video-editor/SKILL.md).
- `supabase/agent-skills`: organisation, MIT, 3,268 stars, not archived. SKILL.md read: [supabase-postgres-best-practices](https://github.com/supabase/agent-skills/blob/c9be0e931b7930f7d02126d04774d904c381e7d7/skills/supabase-postgres-best-practices/SKILL.md).
- `superagent-ai/skills`: organisation, MIT, 81 stars, not archived. SKILL.md read: [ci-cd-security](https://github.com/superagent-ai/skills/blob/cec5c9d99a86ae81041a89eee60f72ecb4d9cb1e/skills/ci-cd-security/SKILL.md), [skill-security](https://github.com/superagent-ai/skills/blob/cec5c9d99a86ae81041a89eee60f72ecb4d9cb1e/skills/skill-security/SKILL.md).
- `TencentCloudBase/cloudbase-skills`: organisation, MIT, 40 stars, not archived. SKILL.md read: [cloudbase](https://github.com/TencentCloudBase/cloudbase-skills/blob/006a04ab61a37ef5540f68b50040156d060bf392/skills/cloudbase/SKILL.md).
- `trailofbits/skills`: organisation, CC-BY-SA-4.0, 9,090 stars, not archived. SKILL.md read: [agentic-actions-auditor](https://github.com/trailofbits/skills/blob/c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5/plugins/agentic-actions-auditor/skills/agentic-actions-auditor/SKILL.md).
- `usestrix/strix`: organisation, Apache-2.0, 81,648 stars, not archived. SKILL.md read: [ci-security-scanning-with-strix](https://github.com/usestrix/strix/blob/40703ea6764a21757b37d1083561e8ac45367553/skills/ci-security-scanning-with-strix/SKILL.md).
- `Varnan-Tech/opendirectory`: organisation, MIT, 729 stars, not archived. SKILL.md read: [openverse-sfx](https://github.com/Varnan-Tech/opendirectory/blob/caac7cda5621e289591e4e74b400e66ac72ad25b/skills/openverse-sfx/SKILL.md).
- `vtex/skills`: organisation, no license detected, 48 stars, not archived. SKILL.md read: [payment-idempotency](https://github.com/vtex/skills/blob/4d64850af3dc09e258591bf43bc0b79119242d8a/exports/opencode/payment-idempotency/SKILL.md), [vtex-io-events-and-workers](https://github.com/vtex/skills/blob/4d64850af3dc09e258591bf43bc0b79119242d8a/exports/opencode/vtex-io-events-and-workers/SKILL.md).
- `zc277584121/marketing-skills`: individual, no license detected, 0 stars, not archived. SKILL.md read: [raw-video-processing](https://github.com/zc277584121/marketing-skills/blob/959680e17acfa4474639c7a9abf77340399ebfb6/skills/raw-video-processing/SKILL.md).

### Repositories that returned HTTP 404

A 404 means GitHub did not expose the repository to an authenticated request at that time. It does not say why.

- `angeljohnston11743/nextjs-code-review-shadcn-code-review-kit`
- `backtrack68/cloudflare-custom-hostnames-cloudflare-ssl-saas-kit`
- `bass590/angular-signals-kit`
- `betty4631/ai-agents-mcp-kit`
- `beverlyk87/ffmpeg-media-pipeline-kit`
- `bobbylawrence721/kafka-event-driven-kit`
- `cerulean755/openapi-mobile-app-design-kit`
- `charliehenderson60484/image-to-video-unreal-engine-kit`
- `equinor/fusion-skills`
- `flint480/edge-nextjs-on-cloudflare-kit`
- `gardensignal8250/cursor-deployment-shadcn-deployment-kit`
- `guadalupedelacruz2748/ux-resend-kit`
- `handshakedaemon9590/qdrant-rojo-wally-workflow-kit`
- `harbor403/cloudflare-vitest-pool-workers-cloudflare-miniflare-local-kit`
- `hotfixgrafana55/tailwind-v4-tokens-kit`
- `kathleenoh639/docker-security-audit-mcp-code-review-kit`
- `kubernetes75/windsurf-cascade-kit`
- `lockgraphql8717/lut-color-grading-ffmpeg-background-removal-rembg-kit`
- `openapisable25081/react-native-api-design-react-deployment-kit`
- `orville95/cloudflare-ai-workers-cloudflare-vectorize-rag-kit`
- `oscarjennings32/nuget-cloudflare-d1-sqlite-kit`
- `pebblelantern49/cogvideox-inference-ffmpeg-video-concat-kit`
- `qusaqehiv50/agent-skills-kit`
- `rabbitmq2912/video-scene-detection-youtube-shorts-crop-kit`
- `rollback220/ffmpeg-audio-muxing-ffmpeg-subtitle-burn-kit`
- `santosc550/tracy-frame-profiler-tradingview-pine-script-kit`
- `schultz24/react-compiler-kit`
- `spinlock31/ffmpeg-hls-transcode-ffmpeg-frame-extract-kit`
- `statorturret13/github-actions-cicd-kit`
- `tmux833/stripe-webhooks-kit`
- `ulyssesc56/claude-md-best-practices-claude-code-hooks-kit`
- `vasquez763/cloudflare-durable-objects-cloudflare-queues-consumer-kit`
- `vault8849/agents-animation-kit`
- `wander171/video-ios-kit`
- `woh51/ip-adapter-face-swap-lip-sync-wav2lip-kit`
- `wyattlevine1414/ai-broll-generator-ai-image-architecture-kit`
- `yogurtharbour7092/mcp-claude-kit`
- `zgupta424/markdown-clerk-kit`
