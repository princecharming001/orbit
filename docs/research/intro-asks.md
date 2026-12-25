# Asking for an introduction: research and what Orbit does

What the advice on asking for intros agrees on, and how Orbit's drafts follow it. Written December 2026.

How to read the evidence. This is practitioner advice (investors, founders, career offices), not measured data. The
sources agree with each other on every point below, which is why Orbit builds on them.

## What the sources agree on

1. **Ask one person for one named introduction.** "Do you know anyone at Stripe?" makes the connector do the work.
   Name the person and the one reason you want to meet them in particular.
   ([Elad Gil](https://blog.eladgil.com/p/how-to-ask-for-introduction),
   [Happenstance](https://happenstance.ai/how-to/ask-for-a-warm-introduction))
2. **Make it a two-minute job: the note to forward goes right under the ask, in the same message.** Written about you
   in the third person, said to the person it is forwarded to, short enough to pass on unchanged. Never leave the
   connector to describe you. ([Alex Iskold](https://www.entrepreneur.com/article/247692),
   [Mike Wilner](https://medium.com/@newmike/how-to-ask-for-introductions-like-a-pro-afd014cbe54f))
3. **Size the ask to the tie.** An intro spends the connector's standing with the other person. To someone you barely
   know, or who may barely know the target, ask first: "Do you know X well enough to introduce us?" and offer the
   note. Sending a ready note to a thin tie presumes a yes.
   ([Happenstance](https://happenstance.ai/how-to/ask-for-a-warm-introduction))
4. **Double opt-in.** The connector asks the target before connecting the two, so the note must make sense to the
   target on its own. ([The Muse](https://www.themuse.com/advice/the-double-optin-intro-an-email-template))
5. **Make no an easy answer.** One line that lets them decline without explaining.
6. **With nobody in mind, ask for advice, not an intro.** "Who would you suggest I talk to?" gets names; an intro ask
   with no name gets silence.
7. **After a first conversation, do not lead with a referral.** Ask for the conversation first; the referral follows a
   real exchange.
   ([Berkeley Career Center](https://www.career.berkeley.edu/prepare-for-success/networking/asking-for-a-job-referral/))
8. **One connector at a time, one intro per message, a fresh thread.** And report back to the connector afterwards.

## What Orbit does (packages/core/src/drafts/introAsk.ts)

| The situation | The ask Orbit writes |
| --- | --- |
| Someone the student knows, who knows the target | The ask with the note to forward quoted under it, one message |
| A thin tie to the person asked, or theirs to the target | "Do you know X well enough to introduce us?", the note offered, not sent |
| They offered the intro earlier | Thanks, and the note at once |
| Nobody named | "Who would you suggest I talk to?", the note offered |
| A LinkedIn connection note (200 characters) | The ask alone, no mention of a note |

One rule sits over all of them: **a message that says a note is in it carries that note, or does not say so.** The
check runs last, on whatever the template, the model or the server wrote: the note is put in where the message points
to it, and a pointer with no note to follow is taken out. An offer to send a note later is not a pointer and stays.

"Thin" is a tie score under 40 of 100 with no call or two-way exchange on record, or a route hop the graph reads as
only "connected" or "unclear" (plan 21 §3.7).
