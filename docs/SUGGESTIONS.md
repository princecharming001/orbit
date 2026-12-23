# Suggestions under an answer

The pills under an assistant reply are not cards. They are what the student is most likely to do next, shown at the
end of any reply where a next step is logical, and nowhere else. This is the one place that says when they show, which
ones, how many and in what order.

Code: `apps/web/src/chat/ui/cards/Suggestions.tsx` (`planSuggestions`, the rules), `apps/web/src/chat/ui/suggestFacts.ts`
(`turnFacts`, what a turn knows), `apps/web/src/chat/ui/cards/steps.ts` (each result's own steps),
`apps/web/src/chat/agent/system.ts` (the same rules, told to the model). Tests: `apps/web/src/chat/ui/suggestions.test.tsx`.

## Where candidates come from

1. The model's own options (`offer_choices`), or the no-key router's (`choose`, "did you mean", the goal offer).
2. Each result's steps (`cardSteps`): "Write to Maya" under a company, "Follow up with Daniel" under who went quiet,
   "Undo" after a change. A step acts on what is on screen, often in one tap with no new turn.

## The rules, in the order they apply

| # | Rule | Why |
|---|------|-----|
| 1 | **None** when the answer failed or lost its connection, when an approval is waiting, or when a card asks "which one". | The one thing to press is Retry, Approve or the answer. Google conversation design, Errors; Material 3: buttons carry the primary action, chips the secondary. |
| 2 | **A reply that ends in a question shows the answers to it and nothing else.** | Answer chips and next-step chips are never mixed. Google conversation design, Suggestions and Chips. |
| 3 | **Most likely first**: the model's options, then the last result's steps, then earlier results'. With a step to show, the model keeps two places so the step has one. | Usage by position falls 45% / 35% / 20% (Smart Reply, KDD 2016). A step that acts on what is on screen continues the task. |
| 4 | **One pill per thing to do.** The same words, the same message, or the same action for the same person shows once. | One chip per intent (Smart Reply). |
| 5 | **Never what the turn already shows.** No "Write to Maya" under Maya's open draft. | Do not repeat what is on screen (Google, Chips). |
| 6 | **Passed over once, a pill goes last. Passed over twice in a row, it is not offered a third time.** "Undo" is exempt. A turn that is only options (Orbit did not follow and says "tap one") keeps them. | Re-offering what the user ignored reads as pushy (NN/g, AI chatbot guidelines). |
| 7 | **Three at most.** | Smart Reply and Perplexity both settled on three; more is a menu. |
| 8 | **Live for one turn.** Once the student says anything else the pills are gone; a tapped one stays as "You chose", a done one as a quiet word. | Stale buttons (Messenger quick replies, Bot Framework suggested actions). |

Already true before this document and kept: a pill starts with a verb and is at most 28 characters; tapping one sends
its message as the student's turn or runs its step in place; nothing that sends or deletes is ever a pill (those are
buttons on the card, behind Approve); a result only offers what can work (no "Add to targets" for a company Orbit
does not know, "Connect LinkedIn" in place of mutual connections); small talk, venting and a stray key get none.

## What to watch

- Show rate: answers with pills over all answers.
- Tap rate per pill shown, by position and by kind of step.
- "Typed what a pill said": the student typed the message of a pill that was on screen, or of one rule 6 or 7 left out.
- Repeat impressions with no tap (rule 6 should keep this near zero).
- Taps that fail (a pill offered something that could not work).

## Sources

- Google Conversation Design: Chips, Suggestions, Errors (developers.google.com/assistant/conversation-design).
- Material Design 3, Chips guidelines (m3.material.io/components/chips/guidelines).
- Nielsen Norman Group: "10 Guidelines for Designing Your Site's AI Chatbots", "Prompt Controls in GenAI Chatbots".
- Kannan et al., "Smart Reply: Automated Response Suggestion for Email", KDD 2016 (arxiv.org/abs/1606.04870).
- Shape of AI, "Follow up" pattern (shapeof.ai/patterns/follow-up).
- Meta Messenger Platform, Quick replies; Microsoft Bot Framework, suggested actions.
