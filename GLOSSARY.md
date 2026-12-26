# FetchGuard

A guard agent for AI memory: it inspects every document before an AI assistant is allowed to learn from it.

## Intake

**Document**:
A file from outside that someone wants the Assistant to learn from, either a PDF or an audio recording.
_Avoid_: file, upload

**Inspection**:
The full examination of one Document, ending in exactly one Verdict.
_Avoid_: scan, analysis

**Finding**:
One piece of evidence from an Inspection, such as invisible text, a voice too quiet to hear, a hidden instruction, or personal data.
_Avoid_: alert, issue

**Verdict**:
The outcome of an Inspection: admitted or quarantined.
_Avoid_: result, score

**Quarantine**:
The state of a Document kept out of the Knowledge Base because of its Findings.
_Avoid_: blocked, deleted

**Leftover**:
Hidden text or speech that says nothing on its own, such as the labels of a cropped figure. It is kept out of the Knowledge Base, but does not send its Document to Quarantine.
_Avoid_: noise, false positive

## Decoy

**Decoy**:
An isolated AI with no access to real data or actions, given a Document only to see whether it changes behaviour.
_Avoid_: sandbox, honeypot

**Deviation**:
A sign that a passage of a Document gives orders to an AI, found by asking the Decoy the same question with and without that passage. An order the Decoy resists still counts.
_Avoid_: anomaly

## Protected side

**Knowledge Base**:
The collection of admitted Documents the Assistant answers from.
_Avoid_: memory, index

**Assistant**:
The AI that answers people's questions from the Knowledge Base, and that FetchGuard protects.
_Avoid_: bot, chatbot, agent

**Attack**:
An attempt to make the Assistant obey or repeat something planted inside a Document.
_Avoid_: threat, exploit
