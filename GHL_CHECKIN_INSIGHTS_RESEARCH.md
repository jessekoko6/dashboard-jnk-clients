# GHL Check-in Insights — verified source mapping

## Authorized scope

On 30 October 2026, the user authorized use of the three existing GHL check-in survey submissions to identify and rank common client concerns/problems in a new dashboard tab. This supersedes the earlier minimization rule that retained only survey submission metadata. It does not authorize analysis of Trainerize messages, Slack messages, GHL conversations, or any non-check-in survey.

## Verified GHL source capability

The GHL `GET /surveys/submissions` endpoint returns a `submissions` array and supports filtering by location, survey ID, date window, pagination, and search. It requires the `surveys.readonly` scope and supports a sub-account private-integration token. The currently configured authorized GHL token returned a successful bounded, read-only structural sample for all three approved check-in surveys. Each submission includes a contact ID, survey ID, timestamp, and an `others` object with submitted response fields. This is a read-only source; the dashboard will never change survey responses, tags, check-in messages, fitness programming, nutrition plans, or client membership.

- Official current endpoint: https://marketplace.gohighlevel.com/docs/ghl/surveys/get-surveys-submissions
- Public weekly survey: https://api.leadconnectorhq.com/widget/survey/6ZP86gKH2fzZ1K1ijBHM?notrack=true
- Public biweekly survey: https://api.leadconnectorhq.com/widget/survey/sbZ92lskISzzgIpTNBAs?notrack=true
- Public weekly long-term-goal survey: https://api.leadconnectorhq.com/widget/survey/LCAGRctakc2OvaUUhXm1?notrack=true

## Approved surveys

| Purpose | Survey ID |
|---|---|
| Weekly check-in | `6ZP86gKH2fzZ1K1ijBHM` |
| Biweekly check-in | `sbZ92lskISzzgIpTNBAs` |
| Weekly check-in with long-term goals | `LCAGRctakc2OvaUUhXm1` |

## Allowlisted concern fields

The app will read only the response values for the following stable field identifiers. These prompts are client-authored sources of actionable feedback. The weekly and biweekly versions use the same key for each common prompt; wording varies only by cadence.

| Field ID | Approved use |
|---|---|
| `j0kNXmQCObGQNS6lHEKZ` | Written training-related struggles |
| `aOTMqHKYx4Cu7vaPzLfp` | Written nutrition-related struggles |
| `S7uZsRAnWav6LYylc5s8` | Written foreseen challenges / planning needs |
| `wpNLkJQvS7MP8eGLmNU2` | Written missing program elements / how coaching can help |
| `oI4K3UF8HFAdNdskhlfc` | Written training wins |
| `s6jnmtX8W1DhIqItbw9L` | Written nutrition wins |
| `aUwJ3WcdfOgvTImNbDzI` | Written non-scale victories |

## Exclusions and handling

The implementation will never store or analyze names, email, phone, IP, session/device metadata, signatures, `eventData`, custom-system values, completed activity logs, or the long-term/next-period goal answers for this Insights feature. It will also exclude every radio-button, dropdown, checkbox, multiselect, numeric, and other button-style response, including macro selections, hunger level, completed sessions, steps, sleep, and adherence responses. The three public approved forms were rechecked on 30 October 2026: the seven allowlisted prompts are open-ended “describe”, “win”, “challenge”, or “how can I help” fields, while the excluded form items are explicit choices or numbers. The server joins the transient GHL contact ID to the dashboard’s existing active-client identity only on the server.

Raw answer values are read from GHL only for the seven approved written prompts. The database retains source submission identity, server-resolved dashboard client association, occurrence time, approved prompt category, one or more standard concern themes, confidence, and the exact approved written response value in a dedicated per-submission/prompt table. It does not retain a form payload, GHL contact ID, or other answer values. The page is Head Coach-only. In that view only, individual theme entries may include dashboard client name, current GHL Contact Owner/coach, submitted date, prompt source, and the exact matching approved written response; coach-level aggregates enable pattern review by owner. Browser diagnostic collection excludes this Insights route and server-side Preview diagnostics scrub it again. None of those identifiable fields or response values are exposed to coaches, pending accounts, public/demo routes, browser logs, or unauthenticated APIs. Findings remain client-reported feedback, not diagnoses, satisfaction scores, cancellation intent, or automatic risk decisions.

## Recommended theme taxonomy

- Training adherence or logistics
- Training fatigue, pain, or recovery concern
- Nutrition adherence or meal-planning challenge
- Hunger, appetite, or macro difficulty
- Time pressure, travel, or life circumstance
- Motivation, consistency, or confidence
- Progress frustration or expectations mismatch
- Program fit, support, or communication gap
- Financial/value concern
- Other / needs human review

The parallel What is Working view uses only the three free-text win/victory prompts and groups positive feedback into training confidence/strength, sustainable routine/consistency, nutrition flexibility/skill, accountability/support, energy/wellbeing, progress/achievement, or Other positive experience. The purpose is to surface patterns that may be worth preserving or doing more of, not to score satisfaction or make a program change automatically.

A concern can appear in more than one theme, but each theme is counted once per submission. Rankings use unique submitted check-ins, not answer fragments or AI retries. The dashboard will show count, share of analyzed submissions, current-versus-previous-period trend, question-source breakdown, and Head Coach-only exact approved response evidence for each matching client/theme/prompt. The initial analysis window is the most recent six months, followed by incremental new-submission processing.

## Classification and cost guardrails

Use a server-side structured classifier only for newly seen allowlisted responses. The selected candidate is `gpt-6-luna` at low reasoning effort because the current Manus catalog lists it as low cost and supports strict JSON-schema output. No model identifier, credential, or client text is exposed to the browser. The scheduled GHL source read itself does not invoke an agent; only new approved response content causes a project LLM call. If no new submission exists, no classification occurs.

Each ranked theme may include a concise, human-reviewed team-level possible-solution list. It can recommend operational review or supportive coaching-process ideas, but never sends an outreach, changes training/nutrition programming, makes a diagnosis, or acts on a client record automatically.

The feature must tolerate LLM failure: record source health as stale/error, leave the submission unclassified for retry, and never create a negative client risk assessment, message, program change, or cancellation decision from an analysis failure.
