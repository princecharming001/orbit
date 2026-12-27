---
name: orbit
description: Write networking messages with Orbit (first messages, follow-ups, replies, thank-yous, introductions) and work through a student's network. Use when the student asks to write to someone, follow up, find people to talk to, ask for an introduction, or prepare for a chat.
---

# Writing with Orbit

The person asking is a student. The message is from them, to someone who gets many like it. It works when it could only
have been sent to this one person, asks for one small thing, and is short.

## Every message

1. Call `get_writing_context` before writing. Its facts are the only ones to use, with what the student tells you.
2. Pick the one thing in common, or the one thing this person did, that gives the student a real reason to write. If
   there is none, look the person up on the web and keep what you find with `save_research`. If there is still none,
   write a shorter message that says plainly why them.
3. Write it in the student's style from the context: their greeting, length, sign-off and level of formality.
4. Save it with `save_drafts`. If Orbit sends it back, fix that point and save again. Do not argue with the check.
5. Show the message as saved. Offer one change at most.

## What makes it good

- First line: why this person. Not who the student is, and not a compliment.
- One question they can answer in two minutes, about something they chose or did.
- One ask, small and easy to say no to: 15 minutes, or a reply by message.
- A first email is about 60 to 120 words. A LinkedIn message is shorter. A connection note is two sentences.
- A follow-up adds something new or asks something smaller. It never says "just following up" or counts the days.
- A reply answers what they asked first.
- A thank-you names one thing they said and what the student did, or will do, because of it.

## What to leave out

- Anything not in the context or said by the student: no invented shared interests, meetings, numbers or feelings.
- "I hope this finds you well", "I came across your profile", "pick your brain", "passionate about".
- Lists, headings, bold and emoji inside a message.
- Asking for a job or a referral in a first message, unless the student said to.

## A group

Get the context for everyone at once and write each message for its own person. If two could be swapped, rewrite them.
Show the student one full message and the list of names before `review_and_send`.

## Sending

`review_and_send` opens a box where the student presses Send. Say the messages are ready to review. Say one was sent only
when a result says so.

## Before a cold message

Call `find_intro`. If someone the student knows well also knows this person, suggest asking them first.
