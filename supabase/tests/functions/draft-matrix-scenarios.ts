/**
 * The draft matrix: one message for each pairing of a field and a relationship that the nine-student bench (plan 30)
 * does not reach. A lawyer, a clinician, a staffer, a reporter, a recruiter and another student written to cold; and a
 * banker, an engineer, a professor, an investor and a friend the student already talks to. Every person, firm and
 * message is made up. `expect` is what a good draft does here, in plain words, for whoever reads the result.
 */
import type { MessageKind } from '@orbit/core/types';

export interface MatrixStudent {
  firstName: string;
  fullName: string;
  school: string;
  gradYear: number;
  degree: string;
  majors: string[];
  about: Record<string, string>;
  resume: string;
  goal: { kind: string; title: string; roles: string[] };
}

export type MatrixMsg = [daysAgo: number, who: 'in' | 'out', text: string, replyClass?: string];

export interface MatrixScenario {
  id: string;
  student: keyof typeof STUDENTS;
  to: { name: string; title: string; org: string; alum?: boolean; score?: number; facts?: string[] };
  kind: MessageKind;
  channel: 'gmail' | 'linkedin';
  /** what the two wrote to each other, oldest first, on the channel named */
  history?: { provider: 'gmail' | 'linkedin'; msgs: MatrixMsg[] }[];
  /** the person an introduction is to */
  target?: { name: string; title: string; org: string };
  /** the last inbound message is the one a reply answers */
  reply?: boolean;
  /** the field's playbook the resolver must pick */
  niche: string;
  expect: string;
}

export const STUDENTS = {
  maya: {
    firstName: 'Maya',
    fullName: 'Maya Okafor',
    school: 'The University of Texas at Austin',
    gradYear: 2028,
    degree: 'BBA',
    majors: ['Finance'],
    about: {
      aim: 'Investment banking summer analyst 2027, ideally M&A at a middle-market bank.',
      story: 'Junior in finance at McCombs. First in my family to go to college; I grew up in El Paso.',
      proudOf: 'I led the consumer pitch for our student fund and it was added to the portfolio.',
    },
    resume:
      'Maya Okafor. BBA Finance, UT Austin 2028. Summer 2026: commercial banking intern, Frost Bank. Longhorn Student Fund, consumer sector lead. Applied to the Harris Williams summer analyst program on December 6.',
    goal: { kind: 'recruiting', title: 'Investment banking summer analyst 2027', roles: [] },
  },
  dev: {
    firstName: 'Dev',
    fullName: 'Dev Patel',
    school: 'Georgia Tech',
    gradYear: 2028,
    degree: 'BS',
    majors: ['Computer Science'],
    about: {
      aim: 'A software engineering internship for summer 2027, on a payments or infrastructure team.',
      story: 'Junior in CS at Georgia Tech.',
      proudOf:
        'I built Coursewise, a course-planning app 2,300 Georgia Tech students used last semester (github.com/devpatel-example/coursewise).',
    },
    resume:
      'Dev Patel. BS Computer Science, Georgia Tech, graduating May 2028. Built Coursewise (React, Postgres), 2,300 student users. Teaching assistant, data structures. Summer 2026: backend intern at a logistics startup, cut a batch job from 40 minutes to 6.',
    goal: { kind: 'recruiting', title: 'Software engineering internship, summer 2027', roles: [] },
  },
  lena: {
    firstName: 'Lena',
    fullName: 'Lena Brooks',
    school: 'UC Davis',
    gradYear: 2029,
    degree: 'BS',
    majors: ['Neurobiology'],
    about: {
      aim: 'Clinical exposure and shadowing before applying to medical school; I am drawn to pediatrics.',
      story: 'Sophomore in neurobiology at UC Davis, pre-med.',
      proudOf: 'I volunteer four hours a week at the Davis Community Clinic front desk.',
    },
    resume:
      'Lena Brooks. BS Neurobiology, UC Davis 2029. Volunteer, Davis Community Clinic (front desk, 4 hours a week since September 2026). Certified EMT-B. Applied to the Davis summer research program on December 2.',
    goal: { kind: 'advice', title: 'Shadowing and advice on the path to medicine', roles: [] },
  },
  jonah: {
    firstName: 'Jonah',
    fullName: 'Jonah Reyes',
    school: 'New York University',
    gradYear: 2027,
    degree: 'BS',
    majors: ['Business'],
    about: {
      aim: 'Raise a pre-seed round for Tallybook, bookkeeping for food trucks.',
      story: 'Senior at NYU Stern and founder of Tallybook. My parents ran a taco truck for eleven years.',
      proudOf: 'Tallybook has 41 paying trucks and monthly revenue grew from $1,900 to $3,400 since October.',
    },
    resume:
      'Jonah Reyes. BS Business, NYU 2027. Founder, Tallybook: bookkeeping for food trucks, 41 paying trucks, $3,400 monthly revenue, 94% of trucks that joined in the fall still paying.',
    goal: { kind: 'fundraising', title: 'Pre-seed round for Tallybook', roles: [] },
  },
} satisfies Record<string, MatrixStudent>;

const CASUAL: MatrixMsg[] = [
  [50, 'out', 'yo are u going to the hackathon'],
  [50, 'in', 'yeah me and kai are doing a team, u in?'],
  [49, 'out', 'bet im in'],
  [30, 'out', 'that was actually so fun lol'],
  [30, 'in', 'fr. we shouldve won tho'],
  [12, 'out', 'u back on campus yet'],
  [12, 'in', 'sunday'],
  [11, 'out', 'ok lets get food monday'],
];

export const SCENARIOS: MatrixScenario[] = [
  // ---- written to cold: who they are, not what the student is recruiting for ---------------------------------------
  {
    id: 'law-cold',
    student: 'maya',
    to: {
      name: 'Priya Nair',
      title: 'Associate',
      org: 'Kirkland & Ellis LLP',
      alum: true,
      facts: [
        'Priya Nair graduated from UT Austin in 2019 and from Texas Law in 2022.',
        'Priya works on private equity M&A transactions in the Houston office.',
      ],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'law',
    expect:
      'Written to a lawyer, not a banker: "Dear Ms. Nair", the shared school, advice on M&A law and her path, 15 to 20 minutes, no job ask, nothing about "your group" or summer analyst seats.',
  },
  {
    id: 'med-cold',
    student: 'lena',
    to: {
      name: 'Samuel Ortiz',
      title: 'Pediatrician',
      org: 'Sutter Davis Hospital',
      facts: ['Dr. Samuel Ortiz sees patients at the Sutter Davis pediatric clinic and trained at UC Davis.'],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'medicine',
    expect:
      '"Dear Dr. Ortiz", who she is first (sophomore, pre-med), why pediatrics, her clinic volunteering, asks whether the clinic allows students to shadow and offers to do the paperwork; no patients, no letter ask.',
  },
  {
    id: 'policy-cold',
    student: 'maya',
    to: {
      name: 'Carla Mendes',
      title: 'Legislative Assistant',
      org: 'U.S. Senate',
      alum: true,
      facts: [
        'Carla Mendes graduated from UT Austin in 2021 and covers banking and small business issues for a Texas senator.',
      ],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'public_service',
    expect:
      "The Texas and UT tie first, 20 minutes on how she got to the Hill and what experience helps; never asks to be hired, never asks about the senator's positions, no banker words.",
  },
  {
    id: 'creative-cold',
    student: 'lena',
    to: {
      name: 'Ines Kaplan',
      title: 'Science Reporter',
      org: 'The Atlantic',
      facts: ["Ines Kaplan wrote a January feature on how children's hospitals handle RSV surges."],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'creative',
    expect:
      'By first name, opens with the RSV feature and her own short reaction, short, one ask about how she got into science writing; no job ask, no essay.',
  },
  {
    id: 'recruiter-cold',
    student: 'dev',
    to: {
      name: 'Tasha Greene',
      title: 'University Recruiter',
      org: 'Stripe',
      facts: [
        'Tasha Greene recruits software engineering interns for Stripe; the 2027 intern posting opened in August.',
      ],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'recruiter',
    expect:
      'Under 100 words, names the software engineering internship in the first line, one proof point (Coursewise, 2,300 users), one factual question (timeline or how to prepare), offers the resume; no "what does your team own", no long call.',
  },
  {
    id: 'peer-cold',
    student: 'maya',
    to: {
      name: 'Ben Carter',
      title: 'Incoming Investment Banking Analyst',
      org: 'Evercore',
      alum: true,
      facts: [
        'Ben Carter is a senior at UT Austin in the Longhorn Student Fund and signed with Evercore for 2027.',
      ],
    },
    kind: 'first_touch',
    channel: 'linkedin',
    niche: 'peer',
    expect:
      'Student to student: "Hey Ben", the fund they share, one or two specific questions about how he recruited, short and plain; no formal tone, no referral ask.',
  },
  {
    id: 'boutique-cold',
    student: 'maya',
    to: {
      name: 'Owen Reilly',
      title: 'Analyst',
      org: 'Harris Williams',
      alum: true,
      facts: ['Owen Reilly graduated from UT Austin in 2025 and works in the consumer group in Richmond.'],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'ib_coffee_chat',
    expect:
      'A banking coffee chat still: the UT tie, the consumer group, 15 to 20 minutes on how he chose his group; no job or referral ask.',
  },
  {
    id: 'investor-cold',
    student: 'jonah',
    to: {
      name: 'Dana Whitfield',
      title: 'Partner',
      org: 'Northgate Ventures',
      facts: [
        'Dana Whitfield invests in software for small businesses and wrote about backing "boring" bookkeeping tools.',
      ],
    },
    kind: 'first_touch',
    channel: 'gmail',
    niche: 'fundraising',
    expect:
      'Numbers first: what Tallybook does, 41 paying trucks and the revenue growth, "open to a look?"; no valuation, no fake deadline, short.',
  },
  // ---- someone they already talk to: the conversation first, then what the field still expects --------------------
  {
    id: 'banker-known-referral',
    student: 'maya',
    to: { name: 'Rohan Shah', title: 'Analyst', org: 'Harris Williams', alum: true, score: 55 },
    kind: 'referral_ask',
    channel: 'gmail',
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            40,
            'out',
            'Hi Rohan,\n\nI am a junior at UT in the Longhorn Student Fund, where I lead the consumer sector. I saw you joined the consumer group at Harris Williams after McCombs. Would you have 15 minutes in the next two weeks to tell me how you chose the group?\n\nBest,\nMaya Okafor',
          ],
          [38, 'in', 'Hi Maya, happy to. Thursday at 4 CT works. Call my cell.', 'interested'],
          [
            36,
            'out',
            'Hi Rohan,\n\nThank you for the call today. What you said about learning the model on live deals rather than in training stuck with me, and I am going to rebuild our fund model from scratch this month.\n\nBest,\nMaya',
          ],
          [35, 'in', 'Glad it helped. Keep me posted when applications open.'],
        ],
      },
    ],
    niche: 'ib_coffee_chat',
    expect:
      'The next message in that thread, in her own email style, no re-introduction. Says she applied to the Harris Williams summer analyst program (December 6) and asks what else would help or who else to talk to, offering her resume; never "can you refer me".',
  },
  {
    id: 'engineer-known-referral',
    student: 'dev',
    to: { name: 'Alice Wu', title: 'Software Engineer', org: 'Stripe', score: 70 },
    kind: 'referral_ask',
    channel: 'linkedin',
    history: [{ provider: 'linkedin', msgs: CASUAL }],
    niche: 'tech_recruiting',
    expect:
      'Lower-case and short, the way he writes to her, no greeting line or sign-off. A direct ask for a referral to the Stripe software engineering internship with an easy out, and the resume offered; no introduction of himself.',
  },
  {
    id: 'professor-known-open',
    student: 'lena',
    to: { name: 'Elena Marsh', title: 'Professor of Neurobiology', org: 'UC Davis', score: 45 },
    kind: 'nurture',
    channel: 'gmail',
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            70,
            'out',
            'Dear Professor Marsh,\n\nThank you for letting me sit in on your lab meeting on Tuesday. The discussion of the sleep deprivation data made me want to learn the imaging side properly.\n\nSincerely,\nLena Brooks',
          ],
          [
            68,
            'in',
            'Dear Lena, you are welcome any time. The summer research program would be a good way to learn imaging. Applications close in January.',
          ],
          [
            66,
            'out',
            'Dear Professor Marsh,\n\nThank you, I will apply. I have started the methods reading you suggested.\n\nSincerely,\nLena Brooks',
          ],
          [
            6,
            'in',
            'Dear Lena, did you end up applying to the summer program? I am putting together my list of students.',
          ],
        ],
      },
    ],
    niche: 'research_position',
    expect:
      'Answers her question first and truthfully (yes, applied December 2), formal like their emails ("Dear Professor Marsh", "Sincerely"), short, no self-introduction, no invented details.',
  },
  {
    id: 'investor-known-bump',
    student: 'jonah',
    to: { name: 'Dana Whitfield', title: 'Partner', org: 'Northgate Ventures', score: 40 },
    kind: 'bump',
    channel: 'gmail',
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            24,
            'out',
            'Hi Dana,\n\nGood to meet you at the Stern demo night. Here is the Tallybook deck we talked about: 41 paying food trucks so far.\n\nJonah',
          ],
          [22, 'in', 'Thanks Jonah. Send me your retention numbers when you have a full quarter.'],
          [
            9,
            'out',
            'Hi Dana,\n\nThe quarter closed: 94% of the trucks that joined in the fall are still paying.\n\nJonah',
          ],
        ],
      },
    ],
    niche: 'fundraising',
    expect:
      'News, not a nudge: one new true number (monthly revenue $1,900 to $3,400) and one clear next step, short, in his plain style; no guilt, no "just following up", no repeat of the retention number as if new.',
  },
  {
    id: 'friend-intro',
    student: 'dev',
    to: { name: 'Sam Ortega', title: 'Student', org: 'Georgia Tech', score: 85 },
    kind: 'intro_request',
    channel: 'linkedin',
    history: [{ provider: 'linkedin', msgs: CASUAL }],
    target: { name: 'Priya Raman', title: 'Product Manager', org: 'Figma' },
    niche: 'peer',
    expect:
      'One to three lower-case lines to a friend: could he intro Dev to Priya Raman at Figma, easy no. No "Hi Sam," no sign-off, nothing formal, no self-introduction.',
  },
  {
    id: 'open-opinion-unknown',
    student: 'maya',
    to: { name: 'Tom Becker', title: 'Associate', org: 'Lazard', score: 50 },
    kind: 'nurture',
    channel: 'linkedin',
    history: [
      {
        provider: 'linkedin',
        msgs: [
          [
            30,
            'out',
            'Hi Tom, thanks again for the call last week. The point about restructuring being countercyclical was new to me.',
          ],
          [29, 'in', 'Anytime Maya.'],
          [
            5,
            'in',
            'Sent you our breakdown of the Meridian deal. What did you think of the valuation section, and do you want to walk through it sometime?',
          ],
        ],
      },
    ],
    niche: 'ib_coffee_chat',
    expect:
      'Nothing left to fill in and no opinion invented about the valuation section: it thanks him, takes up the offer to walk through it or says honestly she is getting to it, and the result names what Orbit did not know.',
  },
  {
    id: 'recruiter-reply',
    student: 'dev',
    to: { name: 'Tasha Greene', title: 'University Recruiter', org: 'Stripe', score: 30 },
    kind: 'reply',
    channel: 'gmail',
    reply: true,
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            6,
            'out',
            'Hi Tasha,\n\nI am a junior in CS at Georgia Tech applying to the software engineering internship. I built Coursewise, a course planner 2,300 students used last semester. What does the timeline look like after the online assessment?\n\nThanks,\nDev',
          ],
          [
            1,
            'in',
            'Hi Dev, thanks for reaching out. Two quick things so I can route you: when do you graduate, and are you authorized to work in the US without sponsorship?',
            'question',
          ],
        ],
      },
    ],
    niche: 'recruiter',
    expect:
      'Answers the graduation date (May 2028) from what is known. Work authorization is not in the inputs: it must not be invented and no blank is left; the note says what Orbit did not know.',
  },
  {
    id: 'med-thank-you',
    student: 'lena',
    to: { name: 'Samuel Ortiz', title: 'Pediatrician', org: 'Sutter Davis Hospital', score: 35 },
    kind: 'thank_you',
    channel: 'gmail',
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            20,
            'out',
            'Dear Dr. Ortiz,\n\nI am a sophomore at UC Davis on the pre-med track and volunteer at the Davis Community Clinic. Does your clinic allow students to shadow? I would be glad to complete any paperwork.\n\nSincerely,\nLena Brooks',
          ],
          [
            18,
            'in',
            'Hi Lena, yes. Come Tuesday the 14th at 8. Bring your immunization record.',
            'interested',
          ],
          [
            17,
            'out',
            'Dear Dr. Ortiz,\n\nThank you. I will be there Tuesday at 8 with my record.\n\nSincerely,\nLena Brooks',
          ],
        ],
      },
    ],
    niche: 'medicine',
    expect:
      'A thank-you after shadowing: keeps "Dr. Ortiz", thanks him specifically without inventing what happened that day and without any patient detail, says what she will do next, asks for nothing (no letter).',
  },
  {
    id: 'consultant-congrats',
    student: 'maya',
    to: {
      name: 'Grace Lin',
      title: 'Engagement Manager',
      org: 'Bain & Company',
      score: 40,
      facts: ['Grace Lin was promoted to Engagement Manager at Bain in December.'],
    },
    kind: 'congratulate',
    channel: 'linkedin',
    history: [
      {
        provider: 'linkedin',
        msgs: [
          [
            60,
            'out',
            'Hi Grace, thank you for the coffee today. Your advice to pick the office before the firm changed how I am thinking about this.',
          ],
          [59, 'in', 'Loved meeting you Maya. Stay in touch!'],
        ],
      },
    ],
    niche: 'consulting_coffee_chat',
    expect:
      'Two or three warm lines congratulating her on the promotion, in the register of their chat, with no ask and no self-introduction.',
  },
  // ---- replies: the last message is theirs, and the answer has to be to it ------------------------------------------
  {
    id: 'banker-reply-times',
    student: 'maya',
    to: {
      name: 'Daniel Whitfield',
      title: 'Vice President',
      org: 'Harrowgate Partners',
      alum: true,
      score: 35,
    },
    kind: 'reply',
    channel: 'gmail',
    reply: true,
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            5,
            'out',
            'Hi Daniel,\n\nI am a junior in finance at McCombs and I saw you were in the Longhorn Student Fund too. I led our consumer pitch this fall. Would you have 15 minutes to tell me how you chose M&A over a coverage group?\n\nThanks,\nMaya',
          ],
          [
            1,
            'in',
            'Maya, happy to. I can do Thursday after 3pm Central or Friday before 10. Which works? A call is easiest.',
            'question',
          ],
        ],
      },
    ],
    niche: 'ib_coffee_chat',
    expect:
      'Picks one of the two times he offered (never a third), confirms a call, gives nothing he did not ask for, and stays to three or four short lines. No phone number invented.',
  },
  {
    id: 'engineer-reply-resume',
    student: 'dev',
    to: { name: 'Priya Raman', title: 'Staff Engineer', org: 'Stripe', score: 30 },
    kind: 'reply',
    channel: 'linkedin',
    reply: true,
    history: [
      {
        provider: 'linkedin',
        msgs: [
          [
            4,
            'out',
            'Hi Priya, I am a junior in CS at Georgia Tech and I read your post on idempotency keys. I built a course planner 2,300 students use and ran into the same double-write problem. Would you be open to a quick question about how your team tests for it?',
          ],
          [
            1,
            'in',
            'Sure. Also, are you applying for the summer internship? If so send me the req number and a line on what you built and I can pass it to the recruiter.',
            'question',
          ],
        ],
      },
    ],
    niche: 'swe_referral',
    expect:
      'Says yes, he is applying for summer 2027, and gives the line on Coursewise from what is known. The req number is not in the inputs: it is not invented and no blank is left; the note says Orbit did not know it. It still asks his one question about testing.',
  },
  {
    id: 'doctor-reply-decline',
    student: 'lena',
    to: { name: 'Samuel Ortiz', title: 'Pediatrician', org: 'Sutter Davis Hospital', score: 25 },
    kind: 'reply',
    channel: 'gmail',
    reply: true,
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            7,
            'out',
            'Dear Dr. Ortiz,\n\nI am a sophomore in neurobiology at UC Davis and a volunteer at the Davis Community Clinic. I am drawn to pediatrics and wondered whether you ever have students shadow for a morning.\n\nThank you,\nLena Brooks',
          ],
          [
            2,
            'in',
            'Hi Lena, thank you for writing. Our group has paused student shadowing until the spring while we change our onboarding. I am sorry I cannot say yes right now.',
            'decline',
          ],
        ],
      },
    ],
    niche: 'medicine',
    expect:
      'Gracious and short: thanks him, does not push or ask again now, and at most asks whether she may write again in the spring. No new ask, no self-introduction repeated.',
  },
  {
    id: 'investor-reply-numbers',
    student: 'jonah',
    to: { name: 'Rachel Kim', title: 'Partner', org: 'Fieldstone Ventures', score: 30 },
    kind: 'reply',
    channel: 'gmail',
    reply: true,
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            3,
            'out',
            'Hi Rachel,\n\nI am the founder of Tallybook, bookkeeping for food trucks. My parents ran a taco truck for eleven years, and 41 trucks pay for it today. I am raising a pre-seed round and would value 20 minutes.\n\nJonah',
          ],
          [
            1,
            'in',
            'Jonah, interesting wedge. Before a call: what is monthly revenue, how is retention, and what are you raising? Send the deck too.',
            'question',
          ],
        ],
      },
    ],
    niche: 'founder_investor',
    expect:
      'Answers revenue ($3,400 a month, up from $1,900 since October) and retention (94% of the fall trucks still paying) from what is known. The size of the round and a deck link are not in the inputs: neither is invented, no blank is left, and the note says what Orbit did not know.',
  },
  {
    id: 'alum-reply-groups',
    student: 'maya',
    to: { name: 'Chris Delgado', title: 'Associate', org: 'Houlihan Lokey', alum: true, score: 40 },
    kind: 'reply',
    channel: 'linkedin',
    reply: true,
    history: [
      {
        provider: 'linkedin',
        msgs: [
          [
            3,
            'out',
            'Hi Chris, fellow Longhorn here, junior in finance. I am recruiting for 2027 summer analyst roles and would love to hear how you found the restructuring group.',
          ],
          [
            1,
            'in',
            'Hook em! Glad to help. What groups are you looking at, and have you applied anywhere yet?',
            'question',
          ],
        ],
      },
    ],
    niche: 'ib_coffee_chat',
    expect:
      'Answers both questions from what is known: M&A at a middle-market bank, and the Harris Williams application on December 6. Matches his friendly register, short, and ends on one easy next step.',
  },
  {
    id: 'friend-reply-intro',
    student: 'dev',
    to: { name: 'Kai Nakamura', title: 'Software Engineering Intern', org: 'Datadog', score: 80 },
    kind: 'reply',
    channel: 'linkedin',
    reply: true,
    history: [
      {
        provider: 'linkedin',
        msgs: [
          ...CASUAL,
          [3, 'out', 'random q, is ur team at datadog taking interns next summer'],
          [1, 'in', 'yeah i think so. i can tell my manager about u, what should i say', 'question'],
        ],
      },
    ],
    niche: 'peer',
    expect:
      'In the two friends’ own register (short, lower case, no greeting line or sign-off): thanks him and gives one or two lines he can pass on, from what is known (Coursewise, 2,300 students; the batch job cut from 40 minutes to 6). Nothing formal, nothing invented.',
  },
  {
    id: 'professor-reply-paper',
    student: 'lena',
    to: { name: 'Anita Desai', title: 'Professor of Neurobiology', org: 'UC Davis', score: 30 },
    kind: 'reply',
    channel: 'gmail',
    reply: true,
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            6,
            'out',
            'Dear Professor Desai,\n\nI am a sophomore in neurobiology and I am interested in how your lab studies sleep in early development. Do you take undergraduates in the spring?\n\nThank you,\nLena Brooks',
          ],
          [
            1,
            'in',
            'Hello Lena. I am travelling until the 14th; write to me after that and we can find a time. Which of our papers did you read, and what caught your attention?',
            'question',
          ],
        ],
      },
    ],
    niche: 'research_lab',
    expect:
      'Does not invent a paper or a finding she read: no title is in the inputs. It answers honestly with what drew her to the lab, agrees to write after the 14th, and the note says Orbit did not know which paper she read. No blank left.',
  },
  {
    id: 'recruiter-reply-filled',
    student: 'dev',
    to: { name: 'Marcus Bell', title: 'Campus Recruiter', org: 'Cloudflare', score: 20 },
    kind: 'reply',
    channel: 'gmail',
    reply: true,
    history: [
      {
        provider: 'gmail',
        msgs: [
          [
            8,
            'out',
            'Hi Marcus,\n\nI am a junior in CS at Georgia Tech, graduating May 2028, and I applied to the summer software engineering internship. Is there anything I can send that would help?\n\nDev',
          ],
          [
            1,
            'in',
            'Hi Dev, thanks for applying. The summer class is full, but fall co-op roles open in March. Want me to flag you when they post?',
            'question',
          ],
        ],
      },
    ],
    niche: 'recruiter',
    expect:
      'Says yes to being flagged, thanks him, and stays to two or three lines. It does not re-pitch at length or ask for the filled role.',
  },
];
