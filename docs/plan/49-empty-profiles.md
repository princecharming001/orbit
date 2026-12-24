# Plan 49: Empty profiles out of the way

Search results and the network list people whose LinkedIn profile is a shell: no photo, no About, no jobs, a few
connections, no posts. They do not answer outreach and they push real people down the list. This plan gives every
LinkedIn profile one verdict, worked out from what Orbit already holds, and makes search, the network and every
suggestion use it, without spending LinkedIn reads or model calls to do it.

Built 2026-12-24 with Anish's decisions (§11). What changed from the draft while building it is said where it changed. The numbers in §1 were read against `origin/main` at `9b240746`. Counts are from the owner's account, read only.

## 1. What the data says

| Fact | Count |
| --- | --- |
| People in the network | 7,815, of whom 6,403 are LinkedIn connections |
| Connections with no photo | 264 (4%) |
| No headline / no title and no company | 58 / 227 |
| No photo, no headline and no role | 28 |
| Profiles Orbit has read in full | 1,873 |
| Of those: no About / no jobs / neither | 515 / 56 / 45 |
| Connection or follower count kept | 26 people |
| Post activity known | 6 people |
| Outside results saved in 30 days | 1,191: 1,006 from the web people search, 111 from LinkedIn search |
| LinkedIn search results with anything beyond name, headline, place and photo | 0 of 111 |
| Messages sent from Orbit / replies | 15 / 2 |

What follows from it:

1. **Orbit cannot tell a shell from a full profile for most people.** A LinkedIn search result is a name, a headline,
   a place and a photo. Whether the profile behind it is empty is unknown until someone reads it.
2. **Reads are scarce.** One LinkedIn account gets 100 profile reads a day (`LEDGER_TOTAL`,
   `supabase/functions/_shared/search/reading.ts:45`), 30 of them for background reading. Reading 6,403
   connections to check them would take months. The filter has to run on what is already stored.
3. **Orbit throws away the two best signals it already pays for.** Every profile read returns `connections_count`
   and `follower_count` (`providers/unipileResearch.ts:83`). Only one job keeps them (`paths/hopJob.ts:268`); the
   reading job, which made 1,873 reads, does not. That is why 26 people have a count.
4. **Nothing uses any of this.** Ranking has a reply prior (`responsePrior`, `packages/core/src/recommend/
   score.ts:62`, a fifth of the outside rank) that looks at school, title and a past touch, never at the profile.
5. **The thresholds cannot be tuned from Orbit's own replies yet.** 15 sends and 2 replies is not evidence. The
   numbers in §2 are defaults, and §9 says when to measure.

## 2. The verdict

One value per LinkedIn profile: `empty`, `thin`, `fine`, or `unknown` (nobody looked).

A sign counts only when a source that would have shown the thing did not. "Looked at" means the live LinkedIn sync
listed them (they have a member id; 6,777 people do), a search result carried them, or a profile read exists. A
person known only from a CSV import has no "no photo" sign; they are `unknown`.

| Sign | Counts when | Weight |
| --- | --- | --- |
| No photo | LinkedIn listed them without one, and they are a connection | 1 |
| No photo you can see | the same, for someone who is not a connection: they may hide it from strangers | 0.5 |
| No headline | empty, only marks or emoji, or filler ("--", "Student", "LinkedIn Member") | 1, together with No role |
| No role | no title and no company, and a headline under three words | 1, together with No headline |
| No About | a read came back with none | 1 |
| No jobs | a read came back with none | 1 |
| Nothing read | no About and no jobs, in a read LinkedIn did not say was whole | 1 for the two |
| Few connections | under 50; under 150 is half | 1 / 0.5 |
| Silent | nothing posted or reposted in 12 months, where posts were read anyway | 1, only beside another sign |

- `empty`: no photo with no headline or no role; for someone who is not a connection, all three; no About and no jobs
  in a whole read; under 50 connections with one more sign.
- `thin`: signs that add up to 2.
- `fine`: everything else that was looked at. Jobs on the profile cancel a blank headline.

Three things the data changed:

- **The headline and the role are one sign.** They are the same line of the profile read twice.
- **A headline of three words or more is never "no role".** "Prev @ Roblox | CS @ UC Berkeley" has no title Orbit
  can read, and says plenty.
- **A blank read is only believed when LinkedIn said it was whole.** 45 reads show no About and no jobs, and the
  provider often leaves sections out of an answer. `profile_reads.whole` now records it, a cut-short blank is not
  shared with other students, and reads from before that count as one sign and not two.

**Posts alone never remove anyone.** Most people on LinkedIn never post, and that includes people who answer. Not
posting is a reason to doubt a profile that already looks empty, not a reason on its own. D3 offers a stricter
switch for someone who wants it.

**Never touched, whatever the profile looks like:** anyone in a message with the student either way, met on the
calendar, on the pipeline, in a note, tagged, noted or rated; anyone whose relationship is set (family included);
anyone added by hand or warmed up; anyone marked "I've talked to them" (plan 48); anyone the student said is not a cold pitch; anyone with an address that was read
or verified (D2); anyone with an open "same person?" question; anyone the student brought back (`kept`).

## 3. What happens to each verdict

| Verdict | In the student's network | In outside results |
| --- | --- | --- |
| `empty`, `thin` | set aside: hidden everywhere, listed under Hidden with what is missing and "Show again" | dropped before the fit score, counted in one line |
| `fine`, `unknown` | unchanged | unchanged |

Setting aside reuses what exists. `hidden_at` already keeps a person out of the People list
(`apps/web/src/engine/search.ts:132`), network search (`engine/networkSearch/docs.ts:52`), Discover
(`engine/discoverFeed.ts:798`) and a friend's share (`friends/shares.ts:170`), so one write covers every surface. It is the mechanism marketers and non-people use, with the same switch in Settings and the
same way back.

The words are facts, never a forecast: "No photo, nothing under About". Never "won't reply".

## 4. Cost and speed rules

| What could cost | Rule | Result |
| --- | --- | --- |
| LinkedIn reads | No read is made to judge a profile. The verdict uses what is stored | 0 of the 100 a day |
| LinkedIn reads | Every read Orbit makes for any reason keeps the connection and follower counts | the best signal, free from now on |
| LinkedIn reads | The reading queue leaves out anyone set aside | reads go to real people |
| Model calls | `empty` and `thin` candidates are dropped before the fit scorer (Haiku, up to 100 candidates, `sourcing/search.ts:1279`) | fewer tokens per outside search |
| Paid email lookups | They are dropped before `fillEmails` (the top 60) | no paid lookup for a shell |
| Server work | One SQL pass a night beside the other set-asides; a row is written only when its verdict changed | no new job, nothing synced again for unchanged people |
| Browser | The verdict is one stored field on the person | nothing computed per search or per keystroke |
| Chat tokens | One optional parameter, no system prompt line | a few tokens in the cached prefix |

## 5. Where it is computed

**Core** (`packages/core/src/linkedin/substance.ts`, new, pure): `profileSigns(facts)` and
`profileVerdict(signs)`. The server, the browser and both search paths call these two, so they agree.

**Server, the network** (`supabase/functions/_shared/ingest/emptyProfiles.ts`, new, called from `score.user` beside
`setAsideMarketers`, `orbit-worker/handlers/score.ts`):

- One query over `orbit.people` left-joined to `orbit.profile_reads`, for people with a LinkedIn identity.
- Writes `people.linkedin_profile` (`{verdict, signs, at}`) only where it changed.
- Sets aside `empty` and `thin` people who pass the guards of §2: `hidden_at = now()`, `hidden_reason = 'empty_profile'`.
- Someone set aside whose profile is later read as `fine`, or whom the student writes to, comes back by themselves. Someone the student brought
  back becomes `kept` and is never set aside again.
- Behind `settings.hide_empty_profiles`, on by default. Turning it off brings everyone back, as
  `bringMarketersBack` does.

**Server, outside results** (`sourcing/search.ts` `sourcePeople`): after the merge and the unnamed-profile filter,
before `rank`. The verdict comes from what the result carries (photo, headline, role, and for the web people
search its About and job history), or from the stored verdict when the candidate is someone the student already
has. Both are dropped, and the answer carries how many (`emptyProfiles`). The known-person lookup does not look at `hidden_at` today, so someone set aside would come back as an
outside row: a candidate who matches a person set aside for an empty profile is dropped too.

**Ranking**: `responsePrior` gains one term, minus for a marked profile, for the people the guards keep.

**Every profile read keeps the counts**: `search/reading.ts` (background and ask), the Discover visit, research and
`paths/hopJob.ts` write `linkedin_connections_count` and `linkedin_follower_count`. Today only `hopJob` does.
Background reading now reads only people a search asked about in the last 7 days and the 50 closest
(`pickPeople`, `reading.ts:561`), so the counts fill in first for exactly the people who show up in results. The
queue leaves out anyone set aside.

**Browser account and the demo**: the same two functions on the fields the browser holds.

**Migration** (additive): `orbit.people.linkedin_profile jsonb`; `people_hidden_reason_check` widened to allow
`'empty_profile'`, the way `20261225_orbit_not_person.sql` widened it; `orbit.profile_reads.whole boolean`.

**Only people active on LinkedIn** (D3, `sourcing/active.ts`, `POST /source/active`): off by default. When on, a search
reads the posts of the first 20 people listed, four at once and for 15 seconds at most, and leaves out anyone with no
post or repost in a year. One read each, two when only their address is known, out of the search share of the day's
profile allowance. An answer is kept for 30 days and shared between students. Whoever could not be read stays.

## 6. Where it shows

- **Find people and the chat's people search** (`engine/peopleSearch.ts`): "Orbit left out 3 people with an empty
  LinkedIn profile.", and the same for the switch below. The chat reads the same notes.
- **People, network search, Discover, the brief, bulk sends, friends' shares**: nothing new. `hidden_at` already keeps
  a person out of each.
- **People, Hidden**: an "Empty profile" chip, with what is missing on hover; "empty profile" finds them.
- **Person page**: "Empty LinkedIn profile: no photo, no headline", beside "Hidden" and "Show again".
- **Settings, LinkedIn, Profiles**: "Hide empty profiles" (on) and "Only people active on LinkedIn" (off).
- **An account kept in the browser**: the same rule on what the browser holds, before the brief
  (`engine/emptyProfiles.ts`).

There is no "Show" line for thin people: hiding them (D1) replaced it, and Hidden is where they are.

## 7. Where it stands

Everything here is built. §9 waits for enough sent messages.

## 8. Tests

- `packages/core/src/linkedin/substance.test.ts`: profiles to verdicts.
- `supabase/tests/functions/empty-profiles.test.ts`: the guards, a second night that writes nothing, coming back, the
  setting, counts and whole reads, outside results, and the strict switch (who is read, once, and in what order).
- `apps/web/src/server/__tests__/sourcing-search.test.ts`: a dropped candidate never reaches the fit score or the
  address lookups.
- `apps/web/src/engine/emptyProfiles.test.ts`: the browser's own pass.

## 9. Measuring it

When about 200 messages have been sent from Orbit across accounts, one query gives the reply rate by sign and by
verdict. A sign that does not lower the reply rate is dropped; the two connection thresholds move to where the rate
falls off. Until then the defaults stand, and every verdict is reversible by the student.

```sql
with sent as (
  select m.user_id, t.id as person_id, min(m.sent_at) as at
    from orbit.messages m, unnest(m.to_person_ids) as t(id)
   where m.direction = 'out' and m.sent_at > '2026-12-24' group by 1, 2)
select s.sign, count(*) as written_to,
       count(*) filter (where exists (
         select 1 from orbit.messages r where r.user_id = x.user_id and r.from_person_id = x.person_id
            and r.direction = 'in' and r.sent_at > x.at)) as answered
  from sent x join orbit.people p on p.id = x.person_id and p.user_id = x.user_id
  cross join lateral jsonb_array_elements_text(coalesce(p.linkedin_profile->'signs', '["none"]')) as s(sign)
 group by 1 order by 2 desc;
```

## 10. Not in this plan

- Reading profiles in bulk to judge them. It would spend the allowance that search and Discover need.
- Judging people who are not on LinkedIn. Someone known from mail only has no verdict.
- LinkedIn's paid search filters for recent posters. Not looked into.
- Deleting anyone. Set aside is hidden, and comes back in one tap.

## 11. Decisions

- **D1.** Anish, 2026-12-23: thin profiles are hidden too, like empty ones.
- **D2.** The default: someone with an empty profile and a confirmed email stays, since the email reaches them.
- **D3.** "Only people active on LinkedIn" is built and off. It costs LinkedIn reads and leaves out real people who
  answer and simply do not post.
