/**
 * What the landing page says about connecting and about privacy, for the two ways Orbit runs. With Google sign-in set up
 * (`google`, an Orbit account) LinkedIn, Gmail and Calendar connect through their own sign-ins. Without it (the browser
 * alone) Orbit signs in to nothing: the student uploads the LinkedIn connections file, everything is saved in this
 * browser, and every message is sent by the student. The page tells one story for each, never the one for the other.
 */
import { claudeFaqAnswer } from '../components/settings/claudeAvailability';

/** The questions students ask before starting, with answers that fit how this copy of Orbit runs. */
export function faqItems(google: boolean): [string, string][] {
  const linkedinSafe: [string, string] = google
    ? [
        'Is it safe for my LinkedIn account?',
        'Orbit keeps to LinkedIn limits: at most 10 LinkedIn messages a day, three days between messages to one person, and nothing goes until you press Send.',
      ]
    : [
        'Is it safe for my LinkedIn account?',
        'Orbit never signs in to your LinkedIn. You download your connections file from LinkedIn and upload it here, and you send each message yourself.',
      ];
  const linkedinData: [string, string] = google
    ? [
        'What happens to my LinkedIn data?',
        "You connect your LinkedIn account. Your connections are only used to find people worth meeting. If you turn on public search, Orbit's home page can also show the job titles and companies of people you know, never a name.",
      ]
    : [
        'What happens to my LinkedIn data?',
        'You upload your connections file. It is saved in this browser and only used to find people worth meeting.',
      ];
  const vsClaude: [string, string] = [
    'Why would I use this when I have Claude?',
    google
      ? 'Claude starts every chat knowing nothing about you. Orbit reads your LinkedIn, and Gmail and Calendar if you connect them, so it knows who you actually know and how well. It finds the warmest way in to the person you want to meet, writes from your real history with them, and remembers every follow-up.'
      : 'Claude starts every chat knowing nothing about you. Orbit reads your LinkedIn connections, so it knows who you actually know. It finds the warmest way in to the person you want to meet, writes from what you know about them, and remembers every follow-up.',
  ];
  return [
    [
      'Does Orbit send messages for me?',
      'Never on its own. Orbit writes the draft; you read, change what you like, and send it from your own account.',
    ],
    [
      'Who should I reach out to first?',
      'Orbit ranks people by how well their role and company fit your goals and how easy they are to reach: alumni, people you already know, and people one introduction away.',
    ],
    linkedinSafe,
    linkedinData,
    [
      'Can I look around before connecting anything?',
      "Yes. Try the demo opens Orbit on a made-up student's season: their network, drafts, board and prep, with nothing real in it.",
    ],
    ['Do I need an AI key?', claudeFaqAnswer()],
    vsClaude,
  ];
}
