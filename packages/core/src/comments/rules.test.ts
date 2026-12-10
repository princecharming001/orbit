import { describe, expect, it } from 'vitest';
import { allowedToday, COMMENT_CAPS } from './caps';
import { commentProblems, invented, tidyComment } from './checks';
import {
  activityIdOf,
  askOf,
  cleanPostText,
  headlineCompany,
  insiderSummary,
  judgePost,
  planSearches,
  postedAtFromActivityId,
  schoolWord,
  searchesFor,
  spamKeys,
  targetOf,
  textKey,
} from './rules';
import type { CommentCandidate } from './types';

const now = new Date('2026-12-09T15:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const post = (text: string, o: Partial<CommentCandidate> = {}): CommentCandidate => ({
  postId: 'urn:li:activity:1',
  text,
  at: hoursAgo(6),
  comments: 1,
  reactions: 20,
  isRepost: false,
  author: { name: 'Sam Lee', headline: 'Engineering Manager at Netflix', ...(o.author ?? {}) },
  ...o,
});
const judge = (c: CommentCandidate) => judgePost(c, { now });

describe('what is kept', () => {
  it('a manager hiring summer interns and asking for a DM', () => {
    const v = judge(
      post(
        "We're hiring ML research interns for Summer 2027 on my team at Netflix. DM me with your resume and a few lines on your interests.",
      ),
    );
    expect(v.keep).toBe(true);
    expect(v.ask).toBe('dm');
    expect(v.score).toBeGreaterThan(60);
    expect(v.company).toBe('Netflix');
    expect(v.role).toBe('Engineering Manager');
    expect(v.summary).toBe('Hiring summer 2027 machine learning interns. Asks you to DM your resume.');
  });
  it('a referrer', () => {
    const v = judge(
      post(
        'PayPal is hiring Summer 2027 Tech interns, and I can refer you! Comment or DM me with your resume.',
      ),
    );
    expect(v.keep).toBe(true);
    expect(v.ask).toBe('refer');
  });
  it('an apply-link post', () => {
    const v = judge(
      post(
        'We are hiring summer interns for 2027! Apply at the link below and DM me. Hybrid in Chicago, my team is growing.',
      ),
    );
    expect(v.keep).toBe(true);
    expect(['dm', 'apply']).toContain(v.ask);
  });
  it('a founder', () => {
    const v = judge(
      post(
        "We're hiring summer 2027 interns at Brickify. Looking for marketing majors who want to help grow a startup.",
        {
          author: { name: 'Pat', headline: 'Founder and CEO at Brickify' },
        },
      ),
    );
    expect(v.keep).toBe(true);
    expect(v.company).toBe('Brickify');
  });
  it('fresh and quiet scores higher than older and busy', () => {
    const text = "We're hiring software engineering interns for summer 2027. Join my team. DM me.";
    const a = judge(post(text, { at: hoursAgo(3), comments: 0 }));
    const b = judge(post(text, { at: hoursAgo(100), comments: 40 }));
    expect(a.score).toBeGreaterThan(b.score);
  });
  it("the student's focus words add to the score", () => {
    const c = post("We're hiring data science interns for summer 2027. Join my team. DM me.");
    const plain = judgePost(c, { now });
    const focused = judgePost(c, { now, focus: 'data science' });
    expect(focused.score).toBeGreaterThan(plain.score);
  });
});

describe('what is dropped', () => {
  const cases: [string, string, Partial<CommentCandidate>?][] = [
    [
      'candidate',
      "I'm looking for a Summer 2027 internship in software engineering. Open to work, any leads would help.",
    ],
    ['candidate', 'Calling on my network! Who is hiring interns for summer 2027? Please refer me.'],
    ['bait', 'Hiring interns summer 2027! Comment "Topmate" and I will send you the link to apply.'],
    ['bait', "We're hiring interns for 2027. Comment your email and I'll send you the link."],
    ['bait', 'JP Morgan Started Hiring Yesterday | SDE 22 LPA | Even BCom can apply. Hiring interns now.'],
    [
      'advice',
      'How to land a summer 2027 internship: five tips from a recruiter on resumes, networking and interviews.',
    ],
    ['stale', "We're hiring interns for fall 2026. DM me your resume. Join my team in Austin."],
    [
      'no_signal',
      'Our team shipped a new feature this week and the interns presented their demos. So proud of everyone.',
    ],
    [
      'not_early_career',
      "We're hiring a senior staff engineer for my team at Netflix. DM me with your resume and details.",
    ],
    [
      'company_page',
      "We're hiring summer 2027 interns! Visit our careers site for the full list.",
      { author: { name: 'Acme', company: true } },
    ],
    ['old', "We're hiring interns for summer 2027. DM me. My team is growing.", { at: hoursAgo(24 * 9) }],
    ['crowded', "We're hiring interns for summer 2027. DM me. My team is growing.", { comments: 250 }],
    ['repost', "We're hiring interns for summer 2027. DM me. My team is growing.", { isRepost: true }],
    ['short', 'Hiring interns!'],
  ];
  for (const [why, text, o] of cases)
    it(`${why}: ${text.slice(0, 48)}`, () => {
      const v = judge(post(text, o));
      expect(v.keep).toBe(false);
      expect(v.drop).toBe(why);
    });
  it("the student's own post", () => {
    const v = judgePost(
      post("We're hiring interns for summer 2027. DM me. My team is growing.", {
        author: { slug: 'me', name: 'Me' },
      }),
      {
        now,
        ownSlug: 'me',
      },
    );
    expect(v.drop).toBe('own');
  });
});

describe('ids and keys', () => {
  it('reads the activity id from a URL or urn', () => {
    expect(activityIdOf('https://www.linkedin.com/posts/x_foo-activity-7533711151373869056-0Zj8')).toBe(
      '7533711151373869056',
    );
    expect(activityIdOf('urn:li:activity:7533711151373869056')).toBe('7533711151373869056');
    expect(activityIdOf('https://www.linkedin.com/feed/update/urn:li:share:7536482365854900226/')).toBe(
      '7536482365854900226',
    );
    expect(activityIdOf('https://www.linkedin.com/in/someone')).toBeUndefined();
  });
  it('reads when a post was made from its id', () => {
    const d = postedAtFromActivityId('7533711151373869056')!;
    expect(d.getUTCFullYear()).toBe(2026);
  });
  it('copied posts share a key and spam is found across authors', () => {
    const a = textKey('JP Morgan Started Hiring Yesterday 22 LPA https://x.co/1');
    const b = textKey('jp morgan started hiring yesterday - 22 LPA!! https://x.co/2');
    expect(a).toBe(b);
    const spam = spamKeys([
      { text: 'JP Morgan hiring now 22 LPA', authorId: 'a' },
      { text: 'JP Morgan hiring now 22 LPA', authorId: 'b' },
      { text: 'We are hiring interns on my team', authorId: 'c' },
    ]);
    expect(spam.has(textKey('JP Morgan hiring now 22 LPA'))).toBe(true);
    expect(spam.size).toBe(1);
  });
  it('reads a company from a headline', () => {
    expect(headlineCompany('Recruiter @ AWS | Early careers')).toEqual({ role: 'Recruiter', company: 'AWS' });
    expect(headlineCompany('Director of Design Engineering at Texas Instruments')).toEqual({
      role: 'Director of Design Engineering',
      company: 'Texas Instruments',
    });
    expect(headlineCompany('Student at Berkeley seeking internships')).toEqual({});
  });
  it('knows what a post asks', () => {
    expect(askOf('DM me your CV')).toBe('dm');
    expect(askOf('Link in comments')).toBe('apply');
    expect(askOf('I can refer you')).toBe('refer');
    expect(askOf('Comment below if interested')).toBe('comment');
    expect(askOf('We are hiring')).toBe('none');
  });
  it('rotates the searches and puts the focus first', () => {
    const a = searchesFor(0, undefined);
    const b = searchesFor(1, undefined);
    expect(a).toHaveLength(COMMENT_CAPS.searchesPerLook);
    expect(a).not.toEqual(b);
    expect(searchesFor(0, 'robotics')[0]).toContain('robotics');
  });
  it('gives each look one entry of a focus with several, in turn', () => {
    const focus = 'data science, New York, Stripe';
    expect(searchesFor(0, focus)[0]).toBe('hiring intern 2027 data science');
    expect(searchesFor(1, focus)[0]).toBe('hiring intern 2027 New York');
    expect(searchesFor(2, focus)[0]).toBe('hiring intern 2027 Stripe');
    expect(searchesFor(3, focus)[0]).toBe('hiring intern 2027 data science');
  });
});

describe('the comment checks', () => {
  const ok =
    'The perception stack you describe is close to what I built for a lane detection project last spring. Which part of the stack would an intern own first?';
  it('passes a specific comment', () => {
    expect(commentProblems(ok, { ask: 'dm' })).toEqual([]);
  });
  it('finds each problem', () => {
    expect(commentProblems('Interested')).toContain('too short to say anything specific');
    expect(commentProblems(`${ok} Great post!`)).toEqual(
      expect.arrayContaining(['has an exclamation mark', 'uses a stock phrase']),
    );
    expect(commentProblems(`${ok} See https://me.com`)).toContain('has a link');
    expect(commentProblems(`${ok} #hiring`)).toContain('has a hashtag');
    expect(commentProblems(`${ok} I already applied yesterday.`)).toContain(
      'says the student did something they have not done',
    );
    expect(commentProblems(`${ok} I will send you a DM tonight.`, { ask: 'comment' })).toContain(
      'promises a message the post did not ask for',
    );
    expect(commentProblems(`${ok} I will send you a DM tonight.`, { ask: 'dm' })).toEqual([]);
    expect(commentProblems(`${ok} It is a dream company for me.`)).toContain('uses a stock phrase');
  });
  it('tidies dashes, exclamations and quotes', () => {
    expect(tidyComment('"Nice work — I built a similar thing! Which part is first?"')).toBe(
      'Nice work, I built a similar thing. Which part is first?',
    );
  });
  it('finds numbers the writer made up', () => {
    expect(
      invented('I led a team of 12 and raised GPA 3.9 in 2024', 'Berkeley 2028. Built a lane detector.'),
    ).toEqual(['GPA 3.9', '2024']);
    expect(invented('I built it in 2024', 'Built in 2024')).toEqual([]);
  });
});

describe('posts that ask for a comment or an email', () => {
  it('keeps a recruiter naming a live role with a way to apply, and marks the ask', () => {
    const v = judge(
      post(
        "We're hiring software engineering interns for Summer 2027 on our payments team. Apply here: boards.greenhouse.io/acme/123. Comment interested and I'll reach out to everyone.",
        { author: { name: 'Ana Ruiz', headline: 'University Recruiter at Acme' } },
      ),
    );
    expect(v.keep).toBe(true);
    expect(v.ask).toBe('comment');
    expect(v.signals.commentAsk).toBe(true);
  });
  it('drops the same ask with no role or way in, and from someone who does not hire', () => {
    expect(
      judge(post('Comment INTERESTED and I will send you the list of companies hiring interns right now!'))
        .drop,
    ).toBe('bait');
    expect(
      judge(
        post(
          "We're hiring interns for Summer 2027. Drop your email below and I'll send details. Apply here: careers.acme.com",
          { author: { name: 'Jo Park', headline: 'Career coach | Top voice' } },
        ),
      ).drop,
    ).toBe('bait');
  });
  it('keeps a recruiter event for students', () => {
    const v = judge(
      post(
        "I'll be at the Cornell career fair on Tuesday talking to students about our 2027 internships. Stop by our booth and say hi.",
        { author: { name: 'Ana Ruiz', headline: 'Campus Recruiter at Acme' } },
      ),
    );
    expect(v.keep).toBe(true);
    expect(v.signals.event).toBe(true);
    expect(v.summary).toMatch(/^Recruiting event/);
  });
});

describe('the daily allowance', () => {
  it('is 30 by hand, and autopilot stops at the lower of 30 and the student number', () => {
    expect(allowedToday({ settingsCap: 5 })).toBe(30);
    expect(allowedToday({ settingsCap: 5, by: 'user' })).toBe(30);
    expect(allowedToday({ settingsCap: 12, by: 'auto' })).toBe(12);
    expect(allowedToday({ settingsCap: 99, by: 'auto' })).toBe(30);
  });
});

describe('someone at a company the student wants', () => {
  const WORK =
    'Our team just shipped the new payment links dashboard. The hardest call was dropping the old export flow: two weeks of interviews with small sellers changed our minds about what they reconcile by hand.';
  const at = (headline: string, o: Partial<CommentCandidate> = {}) =>
    post(WORK, { author: { name: 'Priya Raman', headline }, ...o });
  const targets = ['Stripe', 'Google DeepMind'];

  it('knows which target an author works at, from the search or the headline, never from a near name', () => {
    expect(targetOf(at('Product Manager at Stripe'), targets)).toBe('Stripe');
    expect(targetOf(at('Research Engineer @ Google DeepMind'), targets)).toBe('Google DeepMind');
    expect(targetOf(at('Founder at Stripes Coffee'), targets)).toBeUndefined();
    expect(targetOf(at('Designer at Triumph Motorcycles'), ['Triumph'])).toBeUndefined();
    expect(targetOf(at('Engineer at Triumph Labs'), ['Triumph'])).toBe('Triumph');
    expect(targetOf(at('GTM @Stripe | Ex-Deel'), targets)).toBe('Stripe');
    expect(targetOf(at('Engineer at Acme', { viaTarget: 'Stripe' }), targets)).toBe('Stripe');
    expect(targetOf(at('Product Manager at Stripe'), undefined)).toBeUndefined();
  });

  it('keeps a post about their work even when nobody is hiring, as an insider post', () => {
    const v = judgePost(at('Product Manager at Stripe'), { now, targets });
    expect(v).toMatchObject({ keep: true, kind: 'insider', company: 'Stripe' });
    expect(v.summary).toBe('Product Manager at Stripe, on something their team shipped.');
    // the same post from someone at no target company is not one to comment on
    expect(judgePost(at('Product Manager at Acme'), { now, targets }).keep).toBe(false);
  });

  it('drops company pages, short posts, bait and anyone asking for a job', () => {
    const j = (c: CommentCandidate) => judgePost(c, { now, targets });
    expect(j(at('Stripe', { author: { name: 'Stripe', headline: 'Stripe', company: true } })).keep).toBe(
      false,
    );
    expect(j(post('Big week for the team.', { author: { name: 'A', headline: 'PM at Stripe' } })).keep).toBe(
      false,
    );
    expect(
      j(
        post(
          "After four great years my last day at the company is Friday. I'm looking for a new role in product, so please refer me if you hear of anything that fits what I have done here.",
          { author: { name: 'B', headline: 'PM at Stripe' } },
        ),
      ).drop,
    ).toBe('candidate');
  });

  it('ranks a hiring post at a target company above the same post elsewhere', () => {
    const hiring =
      "We're hiring product interns for summer 2027 on my team. DM me with a few lines on what you have built.";
    const there = judgePost(post(hiring, { author: { name: 'C', headline: 'PM at Stripe' } }), {
      now,
      targets,
    });
    const elsewhere = judgePost(post(hiring, { author: { name: 'D', headline: 'PM at Acme' } }), {
      now,
      targets,
    });
    expect(there).toMatchObject({ keep: true, kind: 'hiring', company: 'Stripe' });
    expect(there.score).toBeGreaterThan(elsewhere.score);
  });

  it('says what an insider post is about in a few words', () => {
    expect(insiderSummary('Spoke on a panel at the summit today', 'Engineer', 'Stripe')).toBe(
      'Engineer at Stripe, on an event.',
    );
    expect(insiderSummary('Some thoughts on the week', undefined, 'Stripe')).toBe(
      'Works at Stripe, on their work.',
    );
  });
});

describe('the searches a look runs', () => {
  it('searches inside a target company by its id, then whether its teams take interns, then alumni, then hiring', () => {
    const s = planSearches({
      look: 0,
      companies: [{ name: 'Stripe', id: '2135371' }, { name: 'Triumph' }],
      school: 'University of California, Berkeley',
      roles: ['Product Manager'],
    });
    expect(s).toHaveLength(COMMENT_CAPS.searchesPerLook);
    expect(s[0]).toMatchObject({ authorCompany: ['2135371'], target: 'Stripe', label: 'insider' });
    expect(s[0]!.keywords).toMatch(/^product OR /);
    // a company LinkedIn has no id for is searched by name, and nothing it finds is taken as by someone there
    expect(s[1]).toMatchObject({ keywords: '"Triumph" intern', label: 'insider_early' });
    expect(s[1]!.target).toBeUndefined();
    expect(s[2]).toMatchObject({ authorKeywords: 'Berkeley', label: 'alumni' });
    expect(s[3]!.label).toBe('hiring');
  });

  it('turns to the next companies on the next look', () => {
    const companies = [
      { name: 'A', id: '1' },
      { name: 'B', id: '2' },
      { name: 'C', id: '3' },
    ];
    expect(planSearches({ look: 0, companies })[0]!.target).toBe('A');
    expect(planSearches({ look: 1, companies })[0]!.target).toBe('C');
  });

  it('with no targets and no school, runs the hiring searches', () => {
    const s = planSearches({ look: 0, companies: [] });
    expect(s.map((x) => x.label)).toEqual(Array(COMMENT_CAPS.searchesPerLook).fill('hiring'));
  });

  it('knows the word alumni use for their school', () => {
    expect(schoolWord('University of California, Berkeley')).toBe('Berkeley');
    expect(schoolWord('Stanford University')).toBe('Stanford');
    expect(schoolWord('Massachusetts Institute of Technology')).toBe('Massachusetts Technology');
    expect(schoolWord('')).toBeUndefined();
  });
});

describe('what real searches taught', () => {
  const targets = ['Stripe'];
  const long =
    'Our team just shipped the new payment links dashboard. The hardest call was dropping the old export flow after two weeks of interviews with small sellers.';
  const by = (headline: string, name = 'Alex Kim', text = long) => post(text, { author: { name, headline } });
  const j = (c: CommentCandidate) => judgePost(c, { now, targets, roles: ['Product Manager'] });

  it('drops someone the loose company filter let in from elsewhere, and students', () => {
    expect(j({ ...by('B2B SaaS Copywriter at Inkwell'), viaTarget: 'Stripe' }).drop).toBe('not_there');
    expect(j({ ...by('BCom Marketing Student at York University'), viaTarget: 'Stripe' }).drop).toBe(
      'not_there',
    );
    expect(j({ ...by('Product Manager at Stripe'), viaTarget: 'Stripe' }).keep).toBe(true);
  });

  it('drops a post with no author name, and one not in English', () => {
    expect(j({ ...by('PM at Stripe', ''), viaTarget: 'Stripe' }).drop).toBe('no_author');
    const list =
      "We're hiring interns for summer 2027: Figma, Coinbase, Stripe and Databricks are still hiring. DM me for the list.";
    expect(j(post(list, { author: { name: '' } })).drop).toBe('no_author');
    const fr =
      "Ce programme m'a énormément apporté. Cela fait déjà quatre ans que je fais partie du programme, quatre années d'apprentissage et de rencontres.";
    expect(j(by('PM at Stripe', 'Alex Kim', fr)).drop).toBe('not_english');
  });

  it('ranks someone doing the work the student wants above someone in sales', () => {
    const pm = j(by('Head of Product at Stripe'));
    const ae = j(by('Account Executive at Stripe'));
    expect(pm.keep && ae.keep).toBe(true);
    expect(pm.score).toBeGreaterThan(ae.score);
  });

  it('keeps the whole text once when LinkedIn gives the opening twice', () => {
    const t = "I've joined Stripe as a software engineer, building usable UX. That closes thirteen years at";
    const full =
      "I've joined Stripe as a software engineer, building usable UX. That closes thirteen years at Acme.";
    expect(cleanPostText(t + full)).toBe(full);
    expect(cleanPostText(full)).toBe(full);
  });
});
