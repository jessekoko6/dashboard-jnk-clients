# Safe GHL current-client tag cleanup

## Purpose

Keep the `current client` tag accurate without automatically calling a legitimate delayed start a cancellation. This design uses GHL-native tag, wait, and conditional actions. It does not send a client message and does not change the existing check-in delivery or missed-check-in workflows.

## Do not use workflow absence as the condition

A GHL workflow should not try to infer cancellation simply because a contact is not visibly enrolled in a particular workflow. Instead, add a durable confirmation tag when a client actually enters one of the active weekly, biweekly, or monthly check-in workflows.

### Suggested tags

- `current client` — existing eligibility tag; retained only while a person is genuinely active.
- `checkin setup active` — applied when the person is enrolled in their real weekly, biweekly, or monthly check-in workflow.
- `onboarding pending` — optional operational marker while a new client is awaiting check-in setup.
- `onboarding exception` — optional manual override for approved delayed starts, pauses, or special launches.
- `onboarding not activated` — applied after the grace period if setup was never confirmed. This does not mean the person cancelled.
- `cancelled` or existing cancellation/deactivation tag — use only when a cancellation is actually confirmed.

## Workflow A — confirm active check-in setup

Add this as the first non-message action in **each** existing weekly, biweekly, and monthly check-in enrollment workflow:

1. Add the tag `checkin setup active`.
2. Remove the tag `onboarding pending`, if it is used.
3. Remove the tag `onboarding not activated`, if the client was later properly activated.

This is the reliable signal that the client has genuinely started the coaching check-in process. It does not alter check-in timing, messages, cadence, tags used for submission, or the existing missed-check-in Zapier action.

## Workflow B — current-client setup review and cleanup

**Trigger:** `current client` tag added.

1. Add the tag `onboarding pending`.
2. Wait **14 days** with no client message.
3. Use an If/Else branch:
   - **If** the contact has `checkin setup active`: remove `onboarding pending`, then end. Keep `current client`.
   - **Else if** the contact has `onboarding exception`: add an internal task or review marker for the Contact Owner, then end. Keep `current client`.
   - **Else**: remove `current client`; remove `onboarding pending`; add `onboarding not activated`; optionally create an internal task for the Contact Owner. Do not call the person cancelled and do not send a client message.

Use a clearly labelled action name such as `Remove current client — onboarding not activated after 14 days`.

## Workflow C — confirmed cancellation or deactivation

Keep this separate from Workflow B.

**Trigger:** a confirmed cancellation/deactivation event, stage, tag, or effective CRM deactivation date used in your business process.

1. Remove `current client` immediately.
2. Remove `checkin setup active` and `onboarding pending`.
3. Remove the contact from weekly, biweekly, and monthly check-in workflows if appropriate.
4. Apply the confirmed cancellation/deactivation tag and preserve the reason/date in the established CRM fields.

This prevents a real cancellation from waiting for the onboarding grace period and keeps the dashboard’s source data accurate.

## Guardrails

- Do not use the absence of a completed check-in as the cleanup trigger. New clients may not yet be due.
- Do not remove the tag for contacts with `onboarding exception`; use the exception only for real approved delayed starts or pauses.
- Do not automatically mark a person `cancelled` merely because they were never activated. Use `onboarding not activated` until a human or authoritative cancellation source confirms the status.
- Disable or limit re-entry in Workflow B so an unchanged client is not repeatedly processed. Re-entry should occur only if `current client` is deliberately removed and later re-added.
- Test this first with one clearly marked non-client/internal record, not a real active client.

## Dashboard effect

The dashboard refreshes GHL source data every two hours. A genuine `current client` tag removal stops future active monitoring on the next successful roster refresh while preserving historical records. A GHL Contact Owner update is also reflected on the next successful refresh.

## Supporting GHL capabilities

HighLevel’s native Wait action supports fixed-duration waits and condition-based timing, and its If/Else action can route a contact based on contact-specific conditions. The Remove Contact Tag action removes the selected tag(s); use it to remove only `current client`, never all tags.

- https://help.gohighlevel.com/support/solutions/articles/155000002470-workflow-action-wait
- https://help.gohighlevel.com/support/solutions/articles/155000002471-workflow-action-if-else
- https://help.gohighlevel.com/support/solutions/articles/155000003266-workflow-action-remove-contact-tag
