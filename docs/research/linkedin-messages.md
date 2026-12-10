# LinkedIn messages that get answered: research and generator audit

What a college student should send on LinkedIn (and by email) to get informational interviews, coffee chats,
referrals and intros, and what Orbit's message generators did and now do. Written December 2026.

How to read the evidence. Most large numbers come from outreach-tool vendors (Belkins, Expandi, Waalaxy, Lavender,
Gong). Their senders are mostly salespeople, so the absolute rates are lower than a student writing to an alum will
see. The *direction* of each effect (shorter wins, specific wins, a note beats no note for replies) is consistent
across sources and matches career-office advice, so that is what Orbit builds on. Where a claim is anecdote or vendor
reasoning only, it says so.

## The ten findings that matter most

1. **A note costs a little acceptance and buys a lot of replies.** Across 11.5M requests, requests with no note were
   accepted slightly more (27.6% vs 25.3%) but requests with a note got 55% more replies (8.2% vs 5.3%). A student
   wants the conversation, not the connection, so a note is the default.
   ([Belkins 2025](https://belkins.io/blog/linkedin-outreach-study))
2. **Short wins, and 150 to 200 characters is the sweet spot for a note.** Notes of 151 to 200 characters had the best
   reply rate (8.5%); 201 to 300 fell to 5.9%, and 500+ to 5.8%. Orbit's 200 character cap for every generated note is
   right. ([Expandi H2 2026, 13.2M requests](https://expandi.io/state-of-linkedin-outreach-h2-2026/))
3. **Messages under 400 characters get about 22% more replies** (LinkedIn's own InMail data), and emails of 50 to 125
   words get the most responses (Boomerang, 40M emails).
   ([LinkedIn](https://business.linkedin.com/talent-solutions/blog/trends-and-research/2021/these-inmails-get-best-response-rates),
   [Boomerang](https://blog.boomerangapp.com/2016/02/7-tips-for-getting-more-responses-to-your-emails-with-data/))
4. **Write like a person, at a 3rd to 5th grade reading level.** Simple writing got 67% more replies than college
   level writing (Lavender data). Human-written requests had about 12% higher acceptance than AI "hyper
   personalization" (Expandi), and recipients punish text that smells of AI (Adobe found 18% unsubscribed over
   suspected AI copy).
   ([Autobound on Lavender](https://www.autobound.ai/blog/how-writing-style-impacts-sales-email-performance),
   [Expandi](https://expandi.io/state-of-linkedin-outreach-h2-2026/),
   [Adobe](https://www.adobe.com/express/learn/blog/ai-marketing-emails))
5. **The tie goes first, and it has to be specific.** Every career office and Steve Dalton's 5-Point Email say the
   same thing: lead with the connection (same school, a post, a mutual, a career move), keep it under 75 to 100
   words, and never mention jobs in the first message. A request that named a specific post was accepted 61% of the
   time vs 18% for generic ones in one practitioner's 600-request test (anecdote).
   ([SFU on Dalton](https://olc.sfu.ca/blog/how-contact-your-employers),
   [NIH 6-point email](https://www.training.nih.gov/oite-careers-blog/6-point-networking-email),
   [Berkeley Career Center](https://career.berkeley.edu/prepare-for-success/networking/5-tips-for-reaching-out/),
   [Indie Hackers](https://www.indiehackers.com/post/i-wasted-6-weeks-manually-sending-600-linkedin-connection-requests-heres-what-actually-converted-1a3fe13ee6))
6. **Ask one specific question, not "tell me about your work" and never "pick your brain".** A specific question is
   easy to say yes to; "pick your brain" and open-ended asks read as a time sink. One to three questions in a message
   get about 50% more replies than none.
   ([CNBC on Harvard research](https://www.cnbc.com/2019/07/09/stop-asking-can-i-pick-your-brain-harvard-says-this-is-how-successful-people-ask-for-advice.html),
   [Boomerang](https://blog.boomerangapp.com/2016/02/7-tips-for-getting-more-responses-to-your-emails-with-data/))
7. **A soft, interest-based ask beats a hard meeting ask on a true cold message** (30% vs 15% success in Gong's cold
   email data). For a student, "15 min sometime?" or "would love to hear how you made the jump" works better than
   "Would you have 30 minutes on Tuesday at 3pm?".
   ([Gong](https://www.gong.io/resources/labs/this-surprising-cold-email-cta-will-help-you-book-a-lot-more-meetings/))
8. **Follow up, but only once or twice, and add something each time.** The second message has the highest per-send
   reply rate (8.8%), sequences of 3 messages peak (9.8%) and 5+ fall to 5.0%. Dalton's 3B7 rule: if no reply in 3
   business days try someone else at the firm, and bump the first person at 7. A bump that only says "in case it got
   buried" adds nothing.
   ([Expandi](https://expandi.io/state-of-linkedin-outreach-h2-2026/),
   [Belkins follow-ups](https://belkins.io/blog/sales-follow-up-statistics),
   [SFU on 3B7](https://olc.sfu.ca/blog/how-contact-your-employers))
9. **Intro requests work when the student writes the forwardable note for the connector.** Iskold's forwardable
   intro and Fred Wilson's double opt-in: a separate short note addressed to the target, which the connector can
   forward unchanged after checking the target wants it.
   ([AlleyWatch on Iskold](https://alleywatch.com/2015/07/write-forwardable-introduction-email/),
   [Entrepreneur](https://www.entrepreneur.com/article/247692))
10. **Thank within 24 hours, name the advice, then report back.** The thank-you that gets remembered names one thing
    they said and what the student will do with it, and is followed weeks later by an update on how it went. That
    update is what turns a call into a referral.
    ([Dartmouth](https://careerdesign.dartmouth.edu/resources/interview-and-networking-follow-up/),
    [Buffalo](https://careerdesignstudio.buffalo.edu/blog/2021/12/07/thank-you-notes-that-boost-your-network-tips-and-examples/))

## Each message type

### Connection request note

- **Length.** Free accounts get 200 characters, Premium 300. Aim for 150 to 200 either way: it is the best performing
  band ([Expandi](https://expandi.io/state-of-linkedin-outreach-h2-2026/)), and Orbit cannot tell whether the student
  has Premium, so every generated note stays at 200 (`LINKEDIN_NOTE_TARGET`); 300 applies only to a note the student
  types.
- **Shape.** Their first name, the tie, who the student is in under ten words, one small ask. No link (links lower
  acceptance, [Waalaxy](https://blog.waalaxy.com/en/increase-the-acceptance-rate-linkedin-requests)), no thanks line,
  no "I'd love to connect".
- **Good:** "Hey Matthew, I'm a sophomore at Berkeley and saw you went from there to PM at Stripe. Trying to get into
  product, would love to hear how you made the jump. 15 min sometime? Alex"
- **When to send no note.** When the student has nothing specific and true to say (a note that could go to anyone is
  worse than none), or when the free account is out of notes for the month. Then the first message after they accept
  has to carry everything a note would have: the tie, who the student is, and the ask.
- **Hacks.** Send in the morning (about 32% acceptance vs 24% in the evening, Expandi). Monday and Thursday are
  marginally better, Friday and Saturday marginally worse, but the spread is under a point
  ([Belkins](https://belkins.io/blog/linkedin-outreach-study)), so timing never justifies a delay. Viewing their
  profile or liking a post a day or two before is common advice but only vendor reasoning
  ([PhantomBuster](https://phantombuster.com/blog/linkedin-automation/social-warming-increase-connection-acceptance/)).
  Members with "Open to Work" respond 37% more to InMail (LinkedIn), a sign that people in transition answer more.

### The first message after they accept

- Goes within minutes to hours of the accept, while they remember the request (Orbit: 5 to 15 minutes).
- **If a note went:** do not repeat it. Thank them in a few words, then ask the specific question the note set up,
  plus a time ask. "Hey Matthew, thanks for accepting. Would love to hear how you made the jump from Berkeley to PM
  at Stripe, and what you'd tell someone trying to get into product. Any chance you'd have 15 min in the next couple
  weeks?"
- **If no note went:** this is the first thing they read from the student, so it opens with the tie, not with
  "Thanks for connecting": "Hey Matthew, saw you went from Berkeley to PM at Stripe. I'm a sophomore at Berkeley now,
  trying to get into product. Would love to hear how you made the jump. Any chance you'd have 15 min in the next
  couple weeks? No worries if not."
- **Bad (what Orbit used to send):** "Thanks for connecting, Matthew. Would you have 15 minutes in the next couple of
  weeks to tell me about your work? Happy to work around your schedule." It has no tie, no student, a question that
  fits anyone, and a stock closer.

### Cold InMail, or a 1st-degree connection never talked to

- Under 400 characters ([LinkedIn](https://business.linkedin.com/talent-solutions/blog/trends-and-research/2021/these-inmails-get-best-response-rates)).
  Connected contacts reply at about 12.2% vs 7.5% for open InMail
  ([Belkins](https://belkins.io/blog/linkedin-outreach-study)), so connecting first and messaging after usually beats
  paying for InMail.
- A 1st-degree connection the student never talked to is still cold: same shape as above, but the connection itself
  is not a tie ("we're connected" says nothing). Find the real one (school, club, post, employer, hometown).
- Saturday sends do 8 to 16% worse for InMail (LinkedIn data).

### Message to a warm contact

- Someone the student knows: no introduction, no school and year, pick up where they left off ("Hey Priya, hope the
  new role is going well"), then the ask in plain words. Friends can be asked directly; the soft-ask rule is for
  strangers.
- Through a mutual: name the mutual in the first sentence, only if that person really suggested it.
  Shared-school outreach is widely reported to get far higher response (WSO anecdotes put cold emails to alumni
  around 50%), but there is no controlled study
  ([Fuzzy](https://getfuzzy.ai/blog/alumni-linkedin-outreach-templates)).

### The follow-up or bump

- **When:** about a week after the first message (Dalton's 3B7: try someone else at day 3, bump at day 7). On
  LinkedIn, ten to twelve days is fine.
- **How many:** one, at most two. Sequences of 3 total messages peak; 5+ halves the reply rate
  ([Expandi](https://expandi.io/state-of-linkedin-outreach-h2-2026/)).
- **What:** two or three sentences, same thread, one new true thing (news, a narrower question, or an easier ask such
  as "a couple of lines here would help just as much"), the ask again, an easy out. Never "just following up",
  "bumping this", "circling back" or "in case it got buried" as the point.

### The intro request and the forwardable blurb

- To the connector: who the target is, the one reason the student wants to meet them, why this connector (a true
  tie only), an explicit easy no, and "there's a short note below you could forward".
- The blurb: addressed to the target ("Hi Priya,"), the student in the third person, under 90 words, one reason, a
  small ask with an easy way to decline. The connector should be able to forward it untouched
  ([Iskold](https://alleywatch.com/2015/07/write-forwardable-introduction-email/)).

### Thank-you and keep in touch

- Within 24 hours. Name one specific thing they said and what the student will do with it. No new ask.
- Weeks later: a report back ("I talked to Sam on your advice, and..."). Then light, real touches (their news, a
  result) every couple of months. "No reply needed" makes it easy.
  ([Dartmouth](https://careerdesign.dartmouth.edu/resources/interview-and-networking-follow-up/),
  [Buffalo](https://careerdesignstudio.buffalo.edu/blog/2021/12/07/thank-you-notes-that-boost-your-network-tips-and-examples/))

### Comment, then DM

- Leave a real comment on a post first (a question about it or one added point, no praise), then connect or message
  a few days later referring to it. The comment makes the name familiar and gives the later note its tie.
- Evidence is practitioner anecdote (the 61% vs 18% post-specific test above;
  [Taplio](https://taplio.com/blog/how-to-reach-out-on-linkedin)), not a controlled study, but it is consistent with
  findings 2 and 5. The comment must make no sense under any other post.
- Voice notes after connecting are claimed to get 1.5 to 3x the replies, but only by vendors who sell them
  ([PhantomBuster](https://phantombuster.com/blog/outbound-sales/linkedin-voice-messages-vs-text-follow-ups/),
  [lemlist](https://www.lemlist.com/blog/linkedin-voice-messages)). Not used by Orbit.

## What reads as robotic, and what reads as human

| Robotic | Human |
| --- | --- |
| "Thanks for connecting, Matthew." as the opener | "Hey Matthew, saw you went from Berkeley to Stripe." |
| "tell me about your work", "learn more about your experience" | "how you made the jump from Berkeley to PM at Stripe" |
| "Happy to work around your schedule." | "No worries if not." |
| "My name is Alex, a student at..." | "I'm a sophomore at Berkeley trying to get into product" |
| "I hope this finds you well", "I came across your profile" | Start with the tie. |
| "pick your brain", "touch base", "circle back", "reach out" | Say the actual question. |
| "Following up in case this got buried." | "Coming back to my note from last week. A couple of lines here would help just as much." |
| "passionate", "leverage", "delve", "amazing", "inspiring" | Plain words a student would text. |
| Em dashes, semicolons, three exclamation marks | Commas and periods. |
| Same sentence frame in every message | One fact only true of this person. |

About 70% of LinkedIn use is on a phone ([Buffer](https://buffer.com/resources/linkedin-statistics/)): a message
that needs scrolling has already lost.

## Audit of Orbit's message generators

Where a message comes from. Orbit has two template engines and two model prompts:

- **Web template** `generateDraft` (`packages/core/src/drafts/templates.ts`): every draft in the web app, with
  `bodyShort` as the LinkedIn note. Used whenever the model is not available.
- **Server template** `composeFallback` (same file), called by `templateMessage` in
  `supabase/functions/_shared/compose/compose.ts` when the compose model fails or is not configured.
- **After-accept follow-up** `followUpWords` (`packages/core/src/linkedin/afterAccept.ts`), wrapped on the web by
  `defaultFollowUp` and now `writeFollowUp` (`apps/web/src/engine/afterAccept.ts`). It is always a template, even when
  the note came from the model (`betterConnectWords` only asks the model for the note).
- **Web model prompt** `llmDraft` (`apps/web/src/integrations/anthropic.ts`), with the template draft as its floor.
- **Server model prompt** `composeSystem` / `composeUser` (`supabase/functions/_shared/compose/prompts.ts`).
- **Job-post comments** `commentSystem` (`supabase/functions/_shared/comments/write.ts`); warm-up comments are
  `warmupCommentSystem` (`supabase/functions/_shared/warmup/comment.ts`).

How personalization facts reach them. The web passes the whole `DraftContext` (user: school, year, majors, target
functions, own words; person: title, org, headline, school, alumni flag; facts and the connection Orbit found) to
both the template and the model. The server builds `user_context` (profile, own words, goals, resume, memories),
`recipient` (title, org, school, "same school as the user"), `research` (the dossier's openers with source ids),
`via` and `voice`, and the model must cite a research id for its hook. The server template got far less: its
`about` was "a student at {school}", with no year, no shared school and no aim, so it could not write a tie.

The owner's complaint ("Thanks for connecting, Matthew. Would you have 15 minutes in the next couple of weeks to tell
me about your work? Happy to work around your schedule.") was the after-accept follow-up, word for word
`defaultFollowUp` with no company. With an invalid model key it is what every LinkedIn request sent after the accept,
and with no note (a free account out of notes) it was the whole first message.

### After-accept follow-up (core `followUpWords`, web `defaultFollowUp`)

- **Weak:** one fixed sentence for everyone. It used the first name and at most the company; ignored the person's
  title, the shared school, the student's year, school and aim; opened with a stock line; asked "tell me about your
  work"; closed with "Happy to work around your schedule". With no note it never said who the student was. When the
  notes ran out, the note and the follow-up were glued as two messages in one (two greetings, two asks).
- **Changed:** `followUpWords` takes `FollowUpFacts` (title, shared school, the student's year, school and aim, the
  note, the warm-up's post) and writes from whatever is true:
  - with a note: "Hey Matthew, thanks for accepting. Would love to hear how you made the jump from Berkeley to
    product manager at Stripe, and what you'd tell someone trying to get into product management. Any chance you'd
    have 15 min in the next couple weeks?"
  - with no note: "Hey Matthew, saw you went from Berkeley to product manager at Stripe. I'm a sophomore at Berkeley
    now, trying to get into product management. Would love to hear how you made the jump. Any chance you'd have 15
    min in the next couple weeks? No worries if not."
  - with only a name it is still short and honest: "Hey Matthew, thanks for connecting. Would love to hear how you
    got to where you are. Any chance you'd have 15 min in the next couple weeks? No worries if not."
  - New `joinNoteAndFollowUp` makes the kept message one message: one greeting with "thanks for connecting", the
    follow-up's default sentences dropped when the note already asks, the student's own words kept.
  - The web gathers the facts in `followUpFacts` / `writeFollowUp` (person title and school, alumni flag, the
    student's year from `yearLabel`, aim from the first target function, and the "never mention my school" rule) and
    uses them on every path: the connect composer, Do it, the draft editor, send-many, the warm-up, and the
    out-of-notes fallback. When the notes are known to be used up, the follow-up is written as the whole first
    message from the start.

### Web template `generateDraft`

- **Weak:** the LinkedIn note and message ended with "Happy to work around your schedule/calendar"; the note opened
  "I'm a sophomore at Berkeley. Saw you're an alum too, now at Stripe." and asked to "talk about how you ended up
  there"; it never used the student's aim. Bumps leaned on "in case it got buried".
- **Changed:** the stock closer is gone ("No worries if the timing doesn't work." / "No worries if not."). For a
  fellow alum or a career move, to someone new, outside banking and senior titles and not in a formal register, the
  note now leads with the jump, says who is writing and what they are going for, and asks the one question: "Hey
  Matthew, I'm a sophomore at Berkeley and saw you went from there to Stripe. Trying to get into product management,
  would love to hear how you made the jump. 20 min sometime? Alex" (the role is named too when it fits in 200).
  Bumps say what they are ("Coming back to my note from last week...", "Following up on my note from last week.")
  and offer the cheaper answer; "in case it got buried" is gone from first and second bumps for strangers (a friend
  may still be told "bumping this").

### Server template `composeFallback` and `templateMessage`

- **Weak:** "My name is Alex, a student at Stanford." then "Would you have 15 minutes for a call about your path and
  your team?"; the recruiting middle could read "Your team at Stripe works on this, which is the work I want to do";
  formal, no contractions ("I am following up", "It has been a while", "Thank you for taking the time"); the thank-you
  said "I know your time is limited"; `templateMessage` passed no shared school, no year and no aim.
- **Changed:**
  - `templateMessage` passes `sharedSchool` (when the person is an alum and the student has not forbidden mentioning
    school), `about` from the new `studentAbout` ("a sophomore at Berkeley studying Economics", with the role only
    after graduation), and `aim` from the new `aimPhrase` (the first clause of the student's own "what are you going
    for", only when it is short).
  - First touch: a tie when there is no post hook ("I saw you went from Berkeley to Stripe."), "I'm Alex, a sophomore
    at Berkeley..., trying to get into product management.", and for a shared school the ask becomes "Would you have
    15 minutes sometime to tell me how you made that jump?". The recruiting and advice middles say what the student
    is going for and why this person.
  - Intro request, bump, thank-you and re-engage use contractions and plain words ("Would you be open to introducing
    us? There's a short note below you could forward.", "If a call is hard to fit in, a couple of lines by email
    would help just as much.", "Thanks again for taking the time to talk with me.").
  - The reply template's "I'm happy to work around your schedule." became "I'm pretty flexible."
  - The validator's invented-name check no longer joins two sentences into one name ("studying CS. Worth a look?"
    used to flag "CS. Worth").

### Server model prompt `composeSystem` (compose-v3.0 to compose-v3.1)

- **Weak:** good hard rules (one ask, cite a research id, no invented ties, a short banned list) but nothing about
  voice beyond "sound like them", nothing requiring a fact about the student, no list of the phrases that read as a
  bot, and no shape per kind of message.
- **Changed:** a student voice line (casual, contractions, "Hey"/"Hi" and their first name, unless a niche rule asks
  for a formal register); a specificity rule (one concrete fact about them and one about the student, "tell me about
  your work" is a failure); the ask is one specific question plus a small time ask and an easy out; an explicit
  `ROBOTIC_PHRASES` list; a read-it-back-on-a-phone check; and `kindShape`, one line per kind and channel (connection
  note, LinkedIn first message, cold email, warm first touch, bump, intro request, referral ask, thank-you,
  keep-in-touch). The prompt now receives the channel and whether the draft is a connection note.

### Web model prompt `llmDraft`

- **Weak:** a strong numbered playbook, but the banned list missed the phrases in the owner's complaint, the note
  rule said only "the greeting, who the student is or the tie, the ask", and nothing told the model to write like a
  student rather than a careers office.
- **Changed:** a voice and specificity paragraph before the playbook (numbering unchanged, so the niche rules still
  start at 13); rule 5 bans "happy to work around your schedule", "I came across your profile", "tell me about your
  work", "learn more about your experience", "touch base", "delve", "My name is" openers and bare "Thanks for
  connecting"; rule 6 asks a bump for a new true line and an easier ask; rule 7's note is the tie, who the student is
  and one small ask, like a text, with no link.

### Comments writer `commentSystem` (comment-write-v1 to v2)

- **Weak:** already specific to the post and free of flattery, but nothing on voice and nothing on the comment's job
  as the first touch before a message.
- **Changed (prompt text only):** the question should be one the poster would enjoy answering and the post does not
  already answer; the comment sounds like a student typing under a post, not a cover letter, and should be worth
  remembering because a later message points back to it; "this is a great opportunity" and a bare "interested" join
  the stock phrases. The Comments UI and the Instagram and X code are untouched.

### Not changed

- `warmupCommentSystem` (warm-up comments) already follows the comment-then-DM guidance: a real question or one added
  point, no praise, asks for nothing.
- Premium detection: Orbit still writes every note at 200 characters, since it cannot tell a Premium account and 200
  is the best performing band anyway.
- `generateDraft`'s thank-you, schedule and reply templates were already specific and contraction-friendly.
- Friend-register bumps ("Bumping this in case it got buried", "Bumping this one more time in case it slipped by")
  stay: between friends it reads as normal.
